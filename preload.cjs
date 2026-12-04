const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workstation', {
  getVersion: () => ipcRenderer.invoke('workstation:get-version'),
  userRisk: (action, payload) => ipcRenderer.invoke('workstation:user-risk', action, payload),
  getPrinterStatus: () => ipcRenderer.invoke('workstation:get-printer-status'),
  getPrinterConnection: () => ipcRenderer.invoke('workstation:get-printer-connection'),
  getStudioPrinter: () => ipcRenderer.invoke('workstation:get-studio-printer'),
  discoverPrinters: () => ipcRenderer.invoke('workstation:discover-printers'),
  connectPrinter: (config) => ipcRenderer.invoke('workstation:connect-printer', config),
  getCameraFrame: (afterFrameId = null) => ipcRenderer.invoke('workstation:get-camera-frame', afterFrameId),
  releaseCamera: () => ipcRenderer.invoke('workstation:release-camera'),
  openBambuRobot: () => ipcRenderer.invoke('workstation:open-bambu-robot'),
  hideBambuRobot: () => ipcRenderer.invoke('workstation:hide-bambu-robot'),
  onBambuRobotVisibility: (callback) =>
    ipcRenderer.on('workstation:bambu-robot-visibility', (_event, visible) => callback(visible)),
  sendAssistantMessage: (text) => ipcRenderer.invoke('workstation:send-assistant-message', text),
});
