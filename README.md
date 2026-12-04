# Lab Manager

运行在 3D 打印机旁的 Windows 电脑上。当前版本提供运行总览、任务历史、用户状态和管理中心。页面采用左侧导航与圆角卡片布局。

## 本地启动

在项目目录执行：

```powershell
npm.cmd ci
npm.cmd start
```

执行 `npm.cmd run check` 可检查 JavaScript 语法。

运行总览显示实时画面、打印机状态和当前任务。未配置设备时，显示打印机「未配置」和摄像头「未接入」。任务历史、用户和权限使用演示数据。可从右上角切换普通用户或管理员，退出身份后恢复访客权限。演示会话只在当前窗口有效。

## 拓竹官网聊天

在运行总览的「AI 助手」卡片点击「打开拓竹官网聊天」。首次使用时，在右侧官网页面阅读并确认提示，然后就可以从工作站的输入框提问。工作站会把问题发到官网，并将识别到的新文本回复填回聊天框。

工作站默认在本机启动供 Chatbox 使用的 A2A 服务。如果还需要让其他本机 Agent 调用，可以在启动前设置一个至少 24 字符的随机令牌：

```powershell
$env:WORKSTATION_A2A_TOKEN = Read-Host '本机 A2A 令牌' -MaskInput
npm.cmd start
```

Agent Card 地址为 `http://127.0.0.1:7342/.well-known/agent-card.json`，可用 `WORKSTATION_A2A_PORT` 更改端口。客户端使用 A2A 1.0 JSON-RPC 的 `SendMessage` 和 Bearer 鉴权。Chatbox 与持令牌的本机客户端共用同一个官网聊天会话，每次处理一条文本问题。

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
- `ui/` 包含页面、样式、演示数据和摄像头适配器。
- [接口文档](docs/interfaces.md) 记录现有接口和待对接边界。新增、修改或移除接口时，在同一次 Git 提交中更新这份文档。
