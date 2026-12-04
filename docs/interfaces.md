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

## 待对接能力

当前任务、任务历史、身份识别会话和用户管理以后端设计为准。页面现使用 `ui/demo.mjs` 的演示数据，真实管理权限由可信主进程或后端校验。
