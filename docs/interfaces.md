# Lab Manager 接口

工作站通过 Electron IPC 读取单台 H2D 的打印机状态、当前任务和摄像头画面。主进程验证请求来自本应用入口，接入码由主进程使用。

## 打印机管理

| 渲染层调用 | 结果 |
| --- | --- |
| `window.workstation.discoverPrinters()` | 约 5 秒内发送拓竹 SSDP 查询并接收同网段的发现报文，返回 `{ devices, available }`。设备以序列号去重，地址为报文来源 IPv4。每项为 `{ host, serial, name, model }`。 |
| `window.workstation.getStudioPrinter()` | 从 Windows 上的 Bambu Studio 读取最近选择的 `serial` 和本机视频描述文件存在标记 `hasCameraDescriptor`。此标记只表示存在文件。 |
| `window.workstation.getPrinterConnection()` | 当前目标 `{ host, serial }`、`{ mode: 'studio' }` 或 `null`。 |
| `window.workstation.connectPrinter({ host, serial, accessCode })` | 切换到 H2D 局域网直连。 |
| `window.workstation.connectPrinter({ mode: 'studio' })` | 切换到 Studio。任务从当前 Studio 设备状态页读取，视频从本机 Go Live 输出读取。 |

连接请求返回 `{ ok: true, saved, device }` 或 `{ ok: false, reason? }`。连接成功提交后，打印机和摄像头分别更新实时状态。`saved` 表示选择已写入通过 Electron 系统加密保护的本地配置。UI 只显示连接目标，IPC 响应不含接入码。

## 打印机与当前任务

- 渲染层调用：`window.workstation.getPrinterStatus(): Promise<PrinterSnapshot>`，无需入参。应用在局域网模式每 2 秒轮询一次，在 Studio 模式每 4 秒轮询一次，窗口卸载时取消轮询。
- IPC 通道：`workstation:get-printer-status`。
- 采集端：通过 MQTT TLS 连接 8883，订阅 `device/<serial>/report`，连接后发送 `pushall` 请求完整状态，随后合并增量上报。连接中断时清空旧值并自动重连，应用退出时关闭连接。

| 字段 | 类型和含义 |
| --- | --- |
| `source` | 局域网直连为 `h2d-mqtt`，Studio 状态页只读为 `bambu-studio`。 |
| `connection` | `unconfigured` 未配置、`connecting` 等待上报、`online` 有有效上报、`stale` 上报超过 30 秒、`offline` 断开或连接失败。 |
| `reason` | 正常时为 `null`，异常时为 `missing_config`、`awaiting_report`、`report_expired`、`connection_error`、`disconnected`、`invalid_config` 或 `subscription_failed`。 |
| `state` / `rawState` | 归一化设备状态 `idle`、`busy`、`unknown` 和设备原始状态字符串。断线或过期时以 `state: 'unknown'` 为准。故障时同样显示 `unknown`，原始状态为 `FAILED`。 |
| `observedAt` / `expiresAt` | 工作站收到报告和该报告过期的 ISO 8601 时间，尚无报告时为 `null`。 |
| `temperatures` | `nozzle`、`bed`、`chamber`，各含 `currentCelsius` 和 `targetCelsius`。缺字段用 `null`。断开、过期或尚无报告时整项为 `null`。目前采用 MQTT 通用温度字段，H2D 双喷头独立温度待真机核对。 |
| `currentJob` | `{ id, name, status, progress, layer, totalLayers, remainingSeconds }` 或 `null`。状态为 `preparing`、`printing`、`paused`、`completed`、`failed` 或 `cancelled`。进度为 0–100，剩余时长单位为秒。缺失字段用 `null`。 |

`currentJob` 是打印机当前报告中的任务，结束后可显示设备最后一次上报的结果，设备转为空闲后清空。耗材与任务的对应关系、使用人和历史记录需要另有数据来源。若固件只报告 `FAILED`，界面按失败展示。

Studio 模式通过 Windows 可访问性接口读取已打开的 Bambu Studio 设备状态页，沿用 Studio 当前选中的设备。当前支持英语、简体中文和繁体中文。任务名称、状态、进度、层数和剩余时间以状态页显示为准，任务 ID、温度和有效期返回 `null`。页面不可读时清空当前任务，`reason` 为 `studio_closed`、`studio_multiple_windows`、`studio_page_unavailable`、`studio_read_failed` 或 `studio_unsupported_platform`。Go Live 可能仍在转发之前选中的设备，切换 Studio 设备后应在 Studio 确认对应画面。

## 打印机实时画面

- 位置：`ui/camera.mjs`
- 签名：`openPrinterCamera(onStatusChange?, signal?): Promise<CameraConnection>`
- 入参：可选回调和取消信号。已播放后断流时通知 `reconnecting`，收到新画面后通知 `ready`。超过重连时限时释放连接并通知 `error`，同时附失败原因。
- 调用时机：界面启动和点击「重试」时调用。在工作站内切换页面会复用已建立的采集连接。

| 结果 | 字段 | 界面行为 |
| --- | --- | --- |
| `disconnected` | `{ state: 'disconnected' }` | 未配置画面源时显示「未接入」。 |
| `ready` | `{ state: 'ready', stream: MediaStream, release: () => void }` | 将视频流绑定到首页的 `video.srcObject`。窗口关闭或页面卸载时调用 `release`。 |
| Promise 拒绝 | 采集初始化异常 | 显示「连接失败」和重试按钮。 |

主进程按需启动一个 FFmpeg 进程，将视频转换为约 6 帧/秒的 JPEG；渲染层通过 canvas 转成 `MediaStream`。配置优先级为自定义 RTSP(S) URL、本机 SDP、H2D 默认 RTSPS。SDP 方案需要本机上游工具持续推流。`PRINTER-01` 是首页的画面源标签。

- `window.workstation.getCameraFrame(afterFrameId?): Promise<CameraFrame>` 对应 `workstation:get-camera-frame`。省略入参取最新帧，传上次的正整数帧 ID 可跳过重复帧。`ready` 时返回 `{ state, source, frameId, capturedAt, jpeg }`，`jpeg` 是 `Uint8Array`，重复帧为 `null`。`capturedAt` 是工作站接收帧的时间。其余状态为 `disconnected`、`loading`、`error`，附 `source` 和 `reason`。
- `window.workstation.releaseCamera(): Promise<void>` 对应 `workstation:release-camera`。单一播放方释放时调用，由主进程停止 FFmpeg。应用退出或 5 秒无人取帧也会释放采集进程。
- 启动和断流后各有约 26 秒的自动重试窗口。短时断流恢复后继续输出到同一条 `MediaStream`。超时后显示故障提示和重试按钮，并停止取帧。Studio 重试时会重新检查本机 Go Live 描述文件。

## Electron 版本查询

- 渲染层调用：`window.workstation.getVersion(): Promise<string>`
- IPC 通道：`workstation:get-version`
- 入参：无。返回当前 Electron 应用的软件版本，例如 `0.1.0`。
- 主进程校验调用页为本应用入口。

## 工作站助手与拓竹咨询

- `window.workstation.sendAssistantMessage(messages)` 调用 `workstation:send-assistant-message`，返回 `{ reply, notice? }` 或 `{ error }`。最多九条消息，每条格式为 `{ role: 'user' | 'assistant', content: string }`，内容上限为 4000 字符，末条必须是用户消息。
- 工作站助手在主进程读取打印状态和本人风险档案。需要厂商咨询时，通过仅监听回环地址的 A2A 1.0 `SendMessage` 向代查会话提交由技术主题生成的问题。模型配置和 Agent Card 地址见 README。
- `openBambuRobot('direct')` 打开官网直聊，`hideBambuRobot()` 收起弹窗。`onBambuRobotVisibility(callback)` 返回当前会话标识 `direct`、`consult` 或 `null`。两种会话使用独立的 in-memory Electron 分区，切换身份时关闭并重建。

## 本机设置与软件更新

- `getSettings()` 与 `saveSettings({ base, model, apiKey?, removeKey? })` 返回 API 地址、模型和密钥是否已保存。已保存的密钥只在 Electron 主进程解密和使用。配置加密写入用户数据目录下的 `assistant-settings.bin`，安装器和 OTA 保留该目录。
- `getUpdate()` 返回当前更新状态。`checkUpdate()` 核对 GitHub 正式 Release 的签名清单。`installUpdate()` 下载并校验完整安装包。界面用 `onUpdate(callback)` 更新状态和下载进度。

## 用户、风险与任务归属

渲染层通过 `window.workstation.userRisk(action, payload?)` 调用 `workstation:user-risk`。主进程校验调用页面及会话，在返回 `{ value }` 或 `{ error }` 前完成身份验证、授权和持久化。会话与当前窗口关联，退出、窗口关闭或 30 分钟没有会话操作后失效。

| 操作 | 输入和结果 |
| --- | --- |
| `view`、`logout` | 无入参。返回本人档案与最近 40 条记录。只有管理员获得账号列表和各账号完成、失败计数。 |
| `login` | `{ login, pin }`。验证启用账号并替换当前会话。连续提交无效凭据会触发临时限流。 |
| `add-user`、`update-user` | 管理员调用。新增字段为 `{ login, name, pin, role }`，更新字段为 `{ id, active, trained, pin? }`。返回新的会话视图。 |
| `prepare` | `{ material, kind }`。返回评估 ID、分数、风险等级、计分因素、提醒顺序与来源。评估仅在当前会话生效，有效期 10 分钟。 |
| `authorize` | `{ id, checked, reviewerLogin?, reviewerPin? }`。复核设备身份和在线空闲状态，重新计算分数。逐项检查通过且满足复核要求后写入打印登记。 |
| `link`、`withdraw` | 关联传 `{ id, jobId?, jobName? }`。主进程根据当前设备及进行中任务校验编号（LAN）或名称（Studio）。撤回传 `{ id }`，仅可撤回有效且尚未关联的登记。 |
| `studio-result` | `{ id, status, reviewerLogin, reviewerPin }`。另一位启用的管理员现场确认完成、失败、取消或无法核实。 |

规则使用个人培训档案、已完成记录、设备及耗材经验、近 30 天失败次数和本次任务复杂度。分数封顶 100，达到 20 分时提示注意，达到 40 分或未培训时须由另一位管理员复核。设备身份不明、离线、繁忙或故障时暂缓。可选本地模型收到历史汇总、风险因素类型与耗材/任务类型枚举，只能选择已有检查项的顺序。模型故障或输出无法校验时使用规则顺序。

每台设备同一时间只有一条有效登记或已关联待结任务。LAN 模式收到相同设备和相同任务编号的结束状态后保存结果。任务结果无法确认时不计入成功或失败，跟踪最多保留七天。会话结束后个人档案和登记仍在本机持久保存。打印机和 Studio 的现有接口提供状态读取，外部工具的打印权限需在设备或发送端配置。

## 待对接的后端能力

| 能力 | 界面所需数据 |
| --- | --- |
| 当前任务耗材 | 任务与耗材之间的绑定信息。 |
| 外部身份识别 | 现场识别服务需把可信的外部用户标识映射到本机账号，再由主进程建立会话。当前入口使用账号和 PIN。 |

新增接口时，在对应小节记录调用方、入口、输入和输出、错误状态及资源释放责任。接口变更与实现放在同一次提交。
