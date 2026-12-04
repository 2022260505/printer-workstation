const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workstation', {
  getVersion: () => ipcRenderer.invoke('workstation:get-version'),
});
