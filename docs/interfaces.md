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

## AI 对话

- 渲染层适配器位于 `ui/assistant.mjs`，签名为 `sendAssistantMessage(messages): Promise<string | null>`。
- `messages` 按时间顺序传入本轮会话，末条是待发送的用户消息。每条格式为 `{ role: 'user' | 'assistant', content: string }`。用户输入上限为 4000 字符。
- 待对接的 Electron 桥接方法为 `window.workstation.sendAssistantMessage(messages): Promise<string>`。提供方返回一条非空的纯文本回复，错误通过 Promise 拒绝返回。AI 服务和 IPC 通道待确定。
- 当前桥接方法未实现，适配器返回 `null`。未接入或请求失败时界面保留草稿。切换左侧页面保留本轮对话，切换身份或关闭应用清空对话。

## 待对接的后端能力

以下内容是页面所需的数据和状态，目前由 `ui/demo.mjs` 提供本地样例。

| 能力 | 界面所需数据 |
| --- | --- |
| 当前任务耗材 | 任务与耗材之间的绑定信息。 |
| 历史任务 | 任务 ID、名称、使用人、结束时间、用时、结果状态。界面当前支持按已完成、已取消筛选。 |
| 现场身份识别与会话 | 当前用户、识别结果、实际权限、退出会话。原型角色为访客、普通用户和管理员。真实识别接入后，涉及权限的操作由可信的主进程或后端校验。 |
| 管理中心 | 真实用户名称、角色与启用状态，以及身份识别的接入状态。打印机和摄像头状态已接入。 |

新增接口时，在对应小节记录调用方、入口、输入和输出、错误状态及资源释放责任。接口变更与实现放在同一次提交。
