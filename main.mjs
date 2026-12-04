import { app, BrowserWindow, ipcMain, nativeTheme, safeStorage } from 'electron';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPrinterMonitor } from './backend/printer.mjs';
import { createCameraCapture } from './backend/camera.mjs';
import { discoverPrinters } from './backend/discovery.mjs';
import { readStudioDevice, studioCameraPath } from './backend/studio.mjs';
import { createStudioMonitor } from './backend/studio-job.mjs';
import { startAssistantA2A } from './backend/assistant-a2a.mjs';
import { createBambuRobot } from './backend/bambu-robot.mjs';
import { createUserRisk, openRiskStore } from './backend/user-risk.mjs';
import { createLocalChat, createRiskCoach } from './backend/risk-coach.mjs';
import { createWorkstationAssistant, validateConversation } from './backend/workstation-assistant.mjs';
import { openAssistantSettings } from './backend/assistant-settings.mjs';
import { createUpdater } from './backend/update.mjs';

const uiFile = fileURLToPath(new URL('./ui/index.html', import.meta.url));
let printer;
let camera;
let activeDevice = null;
let discovery;
let officialA2A;
let localAssistant;
let robotPanel;
let userRisk;
let identityRevision = 0;
let settingsStore;
let settings;
let settingsError = '';
let updater;
let updateTimer;

if (process.platform === 'win32') {
  const dataDirectory = join(app.getPath('appData'), 'Lab Manager');
  mkdirSync(dataDirectory, { recursive: true });
  app.setPath('userData', dataDirectory);
}

const configFile = () => join(app.getPath('userData'), 'printer-connection.bin');

function printerConfig(input) {
  if (input?.mode === 'studio') return { mode: 'studio' };
  const host = typeof input?.host === 'string' ? input.host.trim() : '';
  const serial = typeof input?.serial === 'string' ? input.serial.trim() : '';
  const accessCode = typeof input?.accessCode === 'string' ? input.accessCode.trim() : '';
  if (!isIPv4(host) || !/^[a-z\d]{6,32}$/i.test(serial) || !accessCode || accessCode.length > 64) return null;
  return { host, serial, accessCode };
}

function loadPrinterConfig() {
  try {
    return printerConfig(JSON.parse(safeStorage.decryptString(readFileSync(configFile()))));
  } catch {
    return null;
  }
}

function configurePrinter(config) {
  printer?.close();
  camera?.close();
  if (config?.mode === 'studio') {
    activeDevice = { mode: 'studio' };
    printer = createStudioMonitor();
    camera = createCameraCapture(
      { PRINTER_CAMERA_SDP: studioCameraPath(), PRINTER_FFMPEG: process.env.PRINTER_FFMPEG },
      { useArrivalTimestamps: true },
    );
    return;
  }
  const env = config ? {
    ...process.env, BAMBU_HOST: config.host, BAMBU_SERIAL: config.serial, BAMBU_ACCESS_CODE: config.accessCode,
    PRINTER_CAMERA_URL: undefined, PRINTER_CAMERA_SDP: undefined, BAMBU_MQTT_CA_FILE: undefined,
  } : process.env;
  activeDevice = env.BAMBU_HOST && env.BAMBU_SERIAL ? { host: env.BAMBU_HOST, serial: env.BAMBU_SERIAL } : null;
  printer = createPrinterMonitor(env);
  camera = createCameraCapture(env);
}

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
  let websites;
  let activePanel;
  const notify = (mode) => {
    if (!window.webContents.isDestroyed()) window.webContents.send('workstation:bambu-robot-visibility', mode);
  };
  function resetWebsites() {
    identityRevision++;
    for (const website of Object.values(websites ?? {})) website.dispose();
    activePanel = undefined;
    const sessionId = randomUUID();
    websites = Object.fromEntries(['direct', 'consult'].map((mode) => [
      mode, createBambuRobot(window, `bambu-${mode}-${sessionId}`, (visible) => {
        if (visible) {
          if (activePanel && activePanel !== mode) websites[activePanel].hide();
          activePanel = mode;
          notify(mode);
        } else if (activePanel === mode) {
          activePanel = undefined;
          notify(null);
        }
      }),
    ]));
  }
  resetWebsites();
  robotPanel = {
    open: (mode) => websites[mode].open(),
    hide: () => websites[activePanel]?.hide(),
    ask: (text) => websites.consult.ask(text),
    reset: resetWebsites,
  };
  window.webContents.on('render-process-gone', () => {
    userRisk?.resetSession();
    resetWebsites();
  });
  window.on('closed', () => {
    identityRevision++;
    for (const website of Object.values(websites)) website.dispose();
    robotPanel = undefined;
    userRisk?.resetSession();
  });
  return window.loadFile(uiFile);
}

function handleWorkstationRequest(channel, handler) {
  ipcMain.handle(`workstation:${channel}`, (event, ...args) => {
    if (event.senderFrame?.url !== pathToFileURL(uiFile).href) {
      throw new Error('Unexpected sender');
    }
    return handler(...args);
  });
}

handleWorkstationRequest('get-version', () => app.getVersion());
async function readRiskPrinter() {
  const monitor = printer;
  const device = activeDevice;
  const studio = device?.mode === 'studio';
  const serial = studio ? readStudioDevice().serial : device?.serial?.trim();
  const snapshot = await monitor.getStatus();
  const sameDevice = monitor === printer && (!studio || readStudioDevice().serial === serial);
  return {
    key: sameDevice && serial ? serial.toUpperCase() : null,
    canTrack: Boolean(sameDevice && serial && !studio),
    snapshot: sameDevice ? snapshot : { connection: 'connecting' },
  };
}

handleWorkstationRequest('get-printer-status', async () => {
  const device = await readRiskPrinter();
  try { userRisk?.observe(device); }
  catch (error) { console.error('Unable to save print result', error.message); }
  return device.snapshot;
});
handleWorkstationRequest('user-risk', async (action, input) => {
  if (!userRisk) return { error: '用户档案不可用，请联系管理员检查本机存储。' };
  try {
    const value = await userRisk.request(action, input);
    if (action === 'login' || action === 'logout') robotPanel?.reset();
    return { value };
  }
  catch (error) { return { error: error.message }; }
});
handleWorkstationRequest('get-printer-connection', () => activeDevice);
handleWorkstationRequest('get-studio-printer', () => {
  const studio = readStudioDevice();
  return { serial: studio.serial, hasCameraDescriptor: Boolean(studio.cameraSdp) };
});
handleWorkstationRequest('discover-printers', () => {
  discovery ??= discoverPrinters().finally(() => { discovery = undefined; });
  return discovery;
});
handleWorkstationRequest('connect-printer', (input) => {
  const config = printerConfig(input);
  if (!config) return { ok: false };
  let saved = false;
  const temporary = `${configFile()}.${process.pid}.tmp`;
  try {
    if (safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')) {
      writeFileSync(temporary, safeStorage.encryptString(JSON.stringify(config)));
      renameSync(temporary, configFile());
      saved = true;
    }
  } catch {
    try { rmSync(temporary, { force: true }); } catch { /* Continue with a session-only connection. */ }
  }
  configurePrinter(config);
  return { ok: true, saved, device: activeDevice };
});
handleWorkstationRequest('get-camera-frame', (afterFrameId) => {
  if (afterFrameId !== null && (!Number.isSafeInteger(afterFrameId) || afterFrameId < 1)) {
    throw new Error('Invalid frame ID');
  }
  return camera.getFrame(afterFrameId);
});
handleWorkstationRequest('release-camera', () => camera.close());
handleWorkstationRequest('open-bambu-robot', async (mode) => {
  try {
    await robotPanel.open(mode === 'consult' ? 'consult' : 'direct');
    return { ok: true };
  } catch {
    return { ok: false };
  }
});
handleWorkstationRequest('hide-bambu-robot', () => robotPanel?.hide());
function settingsView() {
  return {
    base: settings?.base ?? process.env.WORKSTATION_ASSISTANT_LLM_URL ?? process.env.WORKSTATION_RISK_LLM_URL ?? '',
    model: settings?.model ?? process.env.WORKSTATION_ASSISTANT_LLM_MODEL ?? process.env.WORKSTATION_RISK_LLM_MODEL ?? '',
    hasKey: Boolean(settings?.apiKey),
    error: settingsError,
  };
}
handleWorkstationRequest('get-settings', () => settingsView());
handleWorkstationRequest('save-settings', (input) => {
  try {
    settings = settingsStore.write(input, settings);
    settingsError = '';
    configureAssistant();
    return settingsView();
  } catch (error) {
    return { error: error.message };
  }
});
handleWorkstationRequest('get-update', () => updater.status());
handleWorkstationRequest('check-update', () => updater.check());
handleWorkstationRequest('install-update', () => updater.install());
handleWorkstationRequest('send-assistant-message', async (input) => {
  const messages = validateConversation(input);
  if (!messages) return { error: '请输入 1 至 4000 个字符。' };
  const revision = identityRevision;
  try {
    const result = await localAssistant(messages, () => revision === identityRevision);
    return revision === identityRevision ? result : { error: '登录状态已变更，请重新发送。' };
  } catch {
    return { error: '本地助手暂不可用，草稿已保留。' };
  }
});

app.on('before-quit', () => {
  printer?.close();
  camera?.close();
  officialA2A?.close();
  clearInterval(updateTimer);
});

function launchWindow() {
  nativeTheme.themeSource = 'dark';
  void openWindow().catch((error) => {
    console.error('Unable to load the workstation', error);
    app.quit();
  });
}

function configureAssistant() {
  let chat;
  try {
    const { base, model } = settingsView();
    chat = createLocalChat(base, model, { apiKey: settings?.apiKey, allowRemote: Boolean(settings) });
  } catch (error) { console.error('Unable to configure the local assistant model', error.message); }
  localAssistant = createWorkstationAssistant({
    chat,
    readContext: async () => {
      const [device, profile] = await Promise.allSettled([readRiskPrinter(), userRisk?.request('view')]);
      return { printer: device.value?.snapshot, profile: profile.value };
    },
    consult: (question) => {
      if (!officialA2A) throw new Error('拓竹 A2A 服务暂不可用。');
      return officialA2A.send(question);
    },
  });
}

async function start() {
  const explicit = process.env.BAMBU_HOST && process.env.BAMBU_SERIAL && process.env.BAMBU_ACCESS_CODE;
  configurePrinter(explicit ? null : loadPrinterConfig());
  let coach;
  try { coach = createRiskCoach(process.env.WORKSTATION_RISK_LLM_URL, process.env.WORKSTATION_RISK_LLM_MODEL); }
  catch (error) { console.error('Unable to configure the local risk coach', error.message); }
  settingsStore = openAssistantSettings(join(app.getPath('userData'), 'assistant-settings.bin'), safeStorage);
  try { settings = settingsStore.read(); }
  catch (error) { settingsError = error.message; }
  try {
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('System encryption is unavailable');
    }
    const store = openRiskStore(join(app.getPath('userData'), 'user-risk.bin'), safeStorage);
    const risk = createUserRisk({ store, readPrinter: readRiskPrinter, coach });
    risk.bootstrap(process.env.WORKSTATION_ADMIN_LOGIN || 'print-admin', process.env.WORKSTATION_ADMIN_PIN);
    userRisk = risk;
  } catch (error) {
    console.error('Unable to initialize user risk', error.message);
  } finally {
    delete process.env.WORKSTATION_ADMIN_PIN;
  }
  const ask = (text) => {
    if (!robotPanel) throw new Error('请先打开工作站窗口。');
    return robotPanel.ask(text);
  };
  const port = Number(process.env.WORKSTATION_A2A_PORT ?? 7342);
  const token = process.env.WORKSTATION_A2A_TOKEN;
  try {
    if (token && (token.length < 24 || !/^[\x21-\x7e]+$/.test(token) ||
        !Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new Error('External A2A needs a token of at least 24 printable ASCII characters and a valid port.');
    }
    officialA2A = await startAssistantA2A(token ? { ask, token, port } : { ask });
    if (token) console.info('Local Bambu Robot Agent Card:', officialA2A.cardURL);
  } catch (error) {
    console.error('Unable to expose the configured local A2A endpoint', error.message);
    try { officialA2A = await startAssistantA2A({ ask }); }
    catch (fallbackError) { console.error('Unable to start the private A2A endpoint', fallbackError.message); }
  }
  configureAssistant();
  const channel = JSON.parse(readFileSync(new URL('./release-channel.json', import.meta.url), 'utf8'));
  updater = createUpdater({
    channel,
    version: app.getVersion(),
    enabled: app.isPackaged && process.platform === 'win32' && process.arch === 'x64',
    notify: (state) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.webContents.isDestroyed()) window.webContents.send('workstation:update-state', state);
      }
    },
    quit: () => app.quit(),
  });
  launchWindow();
  void updater.check();
  if (app.isPackaged) updateTimer = setInterval(() => void updater.check(), 15 * 60 * 1000);
}

if (app.requestSingleInstanceLock()) app.whenReady().then(start);
else app.quit();
app.on('second-instance', () => {
  const [window] = BrowserWindow.getAllWindows();
  if (window?.isMinimized()) window.restore();
  window?.focus();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) launchWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
