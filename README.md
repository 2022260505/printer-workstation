# Lab Manager

在 3D 打印机旁的 Windows 电脑上运行。工作站提供运行总览、任务历史、用户状态和管理中心。

```powershell
npm.cmd ci
npm.cmd start
```

执行 `npm.cmd run check` 可检查 JavaScript 语法。任务、用户和角色权限使用演示数据。通过右上角可以切换演示身份，退出后恢复访客状态。

`main.mjs` 管理 Electron 窗口和 IPC，`preload.cjs` 提供界面桥接，`ui/` 存放界面和采集适配器。新增、修改或移除接口时，在同一次提交中更新 [接口文档](docs/interfaces.md)。
