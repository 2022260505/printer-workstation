import { app, BrowserWindow, ipcMain, nativeTheme } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';

const uiFile = fileURLToPath(new URL('./ui/index.html', import.meta.url));

function openWindow() {
  const window = new BrowserWindow({
    width: 1360,
    height: 940,
    minWidth: 840,
    minHeight: 640,
    show: false,
    backgroundColor: '#191919',
    autoHideMenuBar: true,
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  return window.loadFile(uiFile);
}

ipcMain.handle('workstation:get-version', (event) => {
  if (event.senderFrame?.url !== pathToFileURL(uiFile).href) {
    throw new Error('Unexpected sender');
  }
  return app.getVersion();
});

function launchWindow() {
  nativeTheme.themeSource = 'dark';
  void openWindow().catch((error) => {
    console.error('Unable to load the workstation', error);
    app.quit();
  });
}

app.whenReady().then(launchWindow);
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) launchWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
