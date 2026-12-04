# Lab Manager 接口

## 摄像头适配器

渲染层从 `ui/camera.mjs` 调用 `openPrinterCamera(): Promise<CameraConnection>`。应用启动后调用一次，切换左侧页面复用同一连接。

| 返回值 | 界面行为 |
| --- | --- |
| `{ state: 'disconnected' }` | 显示未接入。当前项目默认返回这个状态。 |
| `{ state: 'ready', stream: MediaStream, release: () => void }` | 把画面绑定到 `video.srcObject`。窗口关闭或页面卸载时调用 `release`。 |
| Promise 拒绝 | 初始化失败，画面区域显示连接失败。 |

工作站保留一个打印机画面位。传输协议、鉴权和重连策略在对接时补充。

## Electron 应用版本

`window.workstation.getVersion(): Promise<string>` 通过 `workstation:get-version` 查询应用版本。无需入参。主进程校验调用方为应用入口。

## AI 对话

- 渲染层适配器位于 `ui/assistant.mjs`，签名为 `sendAssistantMessage(messages): Promise<string | null>`。
- `messages` 按时间顺序传入本轮会话，末条是待发送的用户消息。每条格式为 `{ role: 'user' | 'assistant', content: string }`。用户输入上限为 4000 字符。
- 待对接的 Electron 桥接方法为 `window.workstation.sendAssistantMessage(messages): Promise<string>`。提供方返回一条非空的纯文本回复，错误通过 Promise 拒绝返回。AI 服务和 IPC 通道待确定。
- 当前桥接方法未实现，适配器返回 `null`。未接入或请求失败时界面保留草稿。切换左侧页面保留本轮对话，切换身份或关闭应用清空对话。

## 待对接能力

当前任务、任务历史、身份识别会话和用户管理以后端设计为准。页面现使用 `ui/demo.mjs` 的演示数据，真实管理权限由可信主进程或后端校验。
