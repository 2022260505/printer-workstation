# Lab Manager

运行在 3D 打印机旁的 Windows 电脑上。当前版本提供运行总览、任务历史、用户状态和管理中心。页面采用左侧导航与圆角卡片布局。

## Windows 安装与设置

从 [GitHub Releases](https://github.com/2022260505/printer-workstation/releases/latest) 下载 `Lab-Manager-Setup-<版本>-x64.exe`，双击安装后从开始菜单打开 **Lab Manager**。

左上角版本号旁的齿轮打开设置。填写兼容 OpenAI `/chat/completions` 的 API 地址和模型名称，有鉴权时填写密钥。回环地址可使用 HTTP，远程地址使用 HTTPS。保存后立即应用到首页助手。更新和重装沿用当前 Windows 账户的 `%APPDATA%\Lab Manager`，其中 API 设置、打印机连接和用户档案均由系统加密保存。密钥字段留空会保留同一 API 地址的旧密钥。

安装版启动时及运行期间每 15 分钟检查一次正式 Release。发现更新时齿轮显示提示，进入设置可下载整个安装包。应用验证 Ed25519 签名、大小及 SHA-256 后才启动安装并重新打开。

## 本地启动

在项目目录执行：

```powershell
npm.cmd ci
npm.cmd start
```

执行 `npm.cmd run check` 检查 JavaScript 语法，执行 `npm.cmd test` 验证风险流程。

## 发布 Windows 版本

更新 `package.json` 与锁文件的正式版本号，提交并推送源码，再在持有发布签名密钥的电脑上执行以下命令。此处以 `0.1.7` 为例。

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd test
npm.cmd run dist:win
npm.cmd run sign:release -- dist/Lab-Manager-Setup-0.1.7-x64.exe
gh release create v0.1.7 dist/Lab-Manager-Setup-0.1.7-x64.exe dist/lab-manager-update.json --repo 2022260505/printer-workstation --title 'Lab Manager v0.1.7' --generate-notes
```

签名时使用发布电脑上保存的私钥，默认位置为 `%LOCALAPPDATA%\LabManagerRelease\ed25519.pem`，也可通过 `LAB_MANAGER_SIGNING_KEY` 指定路径。请保管原私钥并离线备份。客户端只内置公钥，后续 Release 继续使用同一私钥签名。Release 上传完整 EXE 和签名后的 JSON 即可。

运行总览显示实时画面、打印机状态和当前任务。未配置设备时，显示打印机「未配置」和摄像头「未接入」。个人打印记录需要登录后查看。

## 用户管理与打印前检查

首次部署时，在启动前为初始管理员 `print-admin` 设置 6–12 位数字 PIN。可通过 `WORKSTATION_ADMIN_LOGIN` 指定其他账号。初始化只在用户档案为空时执行。

```powershell
$env:WORKSTATION_ADMIN_PIN = Read-Host '初始管理员 PIN' -MaskInput
try { npm.cmd start } finally { Remove-Item Env:WORKSTATION_ADMIN_PIN -ErrorAction SilentlyContinue }
```

1. 从右上角登录，进入「管理中心」创建普通用户和负责复核的管理员账号。管理员可核实培训记录、停用账号或重设 PIN。
2. 操作员登录后，在「用户状态」选择本次耗材和任务类型。系统结合培训、过往成功经验、近期失败和设备状态给出风险分数、原因与检查清单。未培训或高风险任务需要另一位管理员现场复核。设备不可用时暂停登记。
3. 确认登记后，在 Bambu Studio 等工具中发送打印任务。登记有效期为 10 分钟。到「任务历史」选择「关联我的当前任务」并核对任务。LAN 直连根据任务编号记录设备上报的结果。Studio 状态页没有稳定的任务编号，需另一位管理员在打印结束后复核结果。

档案与登记保存在 Electron 本机应用数据目录的 `user-risk.bin`，由系统加密。当前以账号和 PIN 验证现场身份。工作站控制打印前登记，外部工具仍可独立向打印机发送任务。

可选的本地模型按个人历史调整提醒顺序。配置支持 `/chat/completions` 的本机服务后再启动应用，模型不可用时自动使用规则提醒。

```powershell
$env:WORKSTATION_RISK_LLM_URL = 'http://127.0.0.1:11434/v1'
$env:WORKSTATION_RISK_LLM_MODEL = '<已加载的本地模型>'
npm.cmd start
```

## 工作站助手与拓竹官网聊天

首页「工作站助手」可以读取当前打印机状态、任务进度、温度和个人风险记录。需要核对官方校准、耗材、固件或故障流程时，助手会通过本机 A2A 向拓竹客服发送由技术主题生成的问题，并在首页整理回复。首次咨询如果弹出官网提示，确认后在首页重发即可。

右下角「拓竹客服」会打开官网的小窗，可直接与 Bambu Robot 对话。官网直聊与首页代查分别使用各自的网页会话，登录或退出工作站时重置。

首页助手可使用兼容 `/chat/completions` 的本机模型服务：

```powershell
$env:WORKSTATION_ASSISTANT_LLM_URL = 'http://127.0.0.1:11434/v1'
$env:WORKSTATION_ASSISTANT_LLM_MODEL = '<已加载的本地模型>'
npm.cmd start
```

未单独设置时，首页助手也可使用已配置的风险模型。没有可用模型时，基础查询和固定主题咨询仍可通过规则运行，官网回复会摘录到首页。

工作站默认在本机启动供首页助手调用拓竹的 A2A 服务。如果还需要让其他本机 Agent 调用，可以在启动前设置一个至少 24 字符的随机令牌：

```powershell
$env:WORKSTATION_A2A_TOKEN = Read-Host '本机 A2A 令牌' -MaskInput
npm.cmd start
```

Agent Card 地址为 `http://127.0.0.1:7342/.well-known/agent-card.json`，可用 `WORKSTATION_A2A_PORT` 更改端口。客户端使用 A2A 1.0 JSON-RPC 的 `SendMessage` 和 Bearer 鉴权。持令牌的本机客户端和首页助手共用代查会话，每次处理一条文本问题。

## 打印机管理

- **使用 Bambu Studio**：在已登录的 Studio 中选中打印机并打开设备状态页。在 Lab Manager 的「打印机管理」中选择「使用 Studio」。当前任务从 Studio 状态页读取，支持英语、简体中文和繁体中文。需要实时画面时，在同一台打印机的摄像头设置里开启 **Go Live**。切换 Studio 中的打印机后，请检查 Go Live 画面对应的设备。[拓竹 Go Live 说明](https://wiki.bambulab.com/en/software/bambu-studio/virtual-camera)
- **局域网直连**：进入「打印机管理」会自动发现同一网段中响应拓竹 SSDP 的打印机，也可重新扫描。选择设备或手动填入局域网 IP、序列号和接入码，再点击「连接」。运行总览会切换到该设备。Windows 下接入码以系统加密方式保存在应用数据目录，供下次启动使用。[拓竹 SSDP 协议说明](https://portal.bblmw.com/fleet-hub/wb76oog4i8k/files/Fleet%20Hub%20Technical%20White%20Paper%20EN%20v1.0.pdf#page=8)

## 使用 PowerShell 启动 H2D 局域网接入

在工作站上安装 FFmpeg 并加入 PATH，在同一个 PowerShell 会话设置参数后启动。以下地址和序列号为示例，接入码在命令执行时输入。

```powershell
$env:BAMBU_HOST = '192.168.1.50'
$env:BAMBU_SERIAL = '094000000000000'
$env:BAMBU_ACCESS_CODE = Read-Host 'H2D 局域网接入码' -MaskInput
npm.cmd start
```

- `BAMBU_SERIAL` 使用设备显示的序列号（仅字母和数字）。如已取得可信的设备证书或 CA，可配置 `BAMBU_MQTT_CA_FILE` 指向 PEM 文件来启用校验。未配置时，MQTT 接受设备的自签名证书。
- 直连视频使用 H2D 的 LAN Live View。不同固件的菜单和可用性以现场设备为准。可设 `PRINTER_CAMERA_URL` 覆盖为明确的 RTSP(S) 输入，或设 `PRINTER_CAMERA_SDP` 指向已配对并持续推流的 Bambu Studio 等本机上游生成的 SDP 文件。视频输入可独立于 MQTT 配置使用。可通过 `PRINTER_FFMPEG` 指定 FFmpeg 路径。
- H2D 的设备字段来自局域网协议实现，现场需核对固件发送的温度、任务标识和视频端点。[H2D 协议实测记录](https://github.com/voska/bambu/blob/main/docs/protocol.md) · [FFmpeg 协议手册](https://ffmpeg.org/ffmpeg-protocols.html)

## 目录

- `main.mjs` 创建 Electron 窗口并处理 IPC。
- `preload.cjs` 暴露界面可调用的 Electron 方法。
- `backend/` 包含 H2D 状态适配器和 FFmpeg 采集进程。
- `ui/` 包含页面、样式、用户与风险界面和摄像头适配器。
- [接口文档](docs/interfaces.md) 记录现有接口和待对接边界。新增、修改或移除接口时，在同一次 Git 提交中更新这份文档。
