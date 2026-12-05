import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { randomInt, randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPrinterMonitor } from './backend/printer.mjs';
import { createCameraCapture } from './backend/camera.mjs';
import { discoverPrinters } from './backend/discovery.mjs';
import { readStudioDevice, studioCameraPath } from './backend/studio.mjs';
import { createStudioMonitor } from './backend/studio-job.mjs';
import { startAssistantA2A } from './backend/assistant-a2a.mjs';
import { createBambuRobot } from './backend/bambu-robot.mjs';
import { createUserRisk, openRiskStore } from './backend/user-risk.mjs';
import { openSqliteRiskStore } from './backend/sqlite-risk.mjs';
import { rateMemberWithModel } from './backend/member-rating.mjs';
import { assessWithModel, createLocalChat } from './backend/risk-coach.mjs';
import { generateQuiz } from './backend/training.mjs';
import { createQuickQuiz } from './backend/quick-quiz.mjs';
import { quickQuizContext } from './backend/quick-quiz-content.mjs';
import { simulateDoorController } from './backend/print-risk.mjs';
import { createPresence, enrollFace, inspectDemoScene, removeFace, startIdentityMonitor } from './backend/identity-monitor.mjs';
import { createWorkstationAssistant, validateConversation } from './backend/workstation-assistant.mjs';
import { createAssistantModel } from './backend/assistant-model.mjs';
import { modelFailureMessage } from './backend/assistant-errors.mjs';
import { draftMemberImport, extractMemberEnrollment, validateMemberEnrollment } from './backend/member-admin-agent.mjs';
import { createMemberEnrollment } from './backend/member-enrollment.mjs';
import { createChatFiles } from './backend/chat-files.mjs';
import { openAssistantSettings } from './backend/assistant-settings.mjs';
import { openAssistantHistory } from './backend/assistant-history.mjs';
import { createUpdater } from './backend/update.mjs';
import { fixtureScene } from './backend/demo-fixtures.mjs';
import { capturePrinterReplay, readPrinterReplay, savePrinterReplay } from './backend/printer-replay.mjs';

const edition = !app.isPackaged ? 'development' :
  JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).labManagerEdition === 'demo' ? 'demo' : 'release';
const demoEdition = edition === 'demo';
const formalEdition = edition === 'release';
const uiFile = fileURLToPath(new URL('./ui/index.html', import.meta.url));
let printer;
let camera;
let replayBusy = false;
let replayCapture;
let activeDevice = null;
let discovery;
let officialA2A;
let localAssistant;
const assistantRequests = new Map();
let robotPanel;
let userRisk;
let riskStore;
let ratingTimer;
let identityRevision = 0;
let assistantHistory;
let settingsStore;
let settings;
let settingsError = '';
let updater;
let updateTimer;
let stopIdentity;
let demoScan;
let identityTimer;
let activeUserId = null;
let faceEnrollmentPending = false;
let selectedMemberPhotos;
let memberImportDraft;
const presence = createPresence();
const quickQuiz = createQuickQuiz({ model: configuredChat });
const chatFiles = createChatFiles({ encodeImage(bytes, mime) {
  let image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) {
    if (bytes.length > 3 * 1024 * 1024) throw new Error('图片过大，建议缩小或保存为 JPG 再发送。');
    return `data:${mime};base64,${bytes.toString('base64')}`;
  }
  const { width, height } = image.getSize();
  const longest = Math.max(width, height);
  if (longest > 1600) image = image.resize({ width: Math.max(1, Math.round(width * 1600 / longest)),
    height: Math.max(1, Math.round(height * 1600 / longest)) });
  return `data:image/jpeg;base64,${image.toJPEG(82).toString('base64')}`;
} });
const memberEnrollment = createMemberEnrollment({
  context: () => {
    syncIdentity();
    const view = userRisk?.view();
    if (!['owner', 'admin'].includes(view?.user?.role)) throw new Error('请使用已验证的管理员账号录入成员。');
    return { view, revision: identityRevision };
  },
  model: configuredAssistantModel,
  choosePhotos: chooseFacePhotos,
  verifyPin: (actorId, pin) => userRisk.confirmMemberEditor(actorId, pin),
  async addMember(input, photos) {
    if (faceEnrollmentPending) throw new Error('正在录入其他人脸，请稍候。');
    faceEnrollmentPending = true;
    try {
      const memberPin = String(randomInt(10000000, 100000000));
      const view = await userRisk.request('add-user', { ...input, pin: memberPin }, photos);
      return { view, login: input.login, memberPin };
    } finally { faceEnrollmentPending = false; }
  },
});
const portable = app.isPackaged && process.platform === 'win32' &&
  existsSync(join(process.resourcesPath, 'portable.flag'));
const legacyWindows = portable && existsSync(join(process.resourcesPath, 'win7.flag'));
const portableDirectory = process.env.PORTABLE_EXECUTABLE_DIR || dirname(process.execPath);
const sampleReplayPath = app.isPackaged ? join(process.resourcesPath, 'printer-replay-sample.labdemo')
  : fileURLToPath(new URL('./resources/printer-replay-sample.labdemo', import.meta.url));
const bundledFfmpeg = join(process.resourcesPath ?? '', 'ffmpeg', 'ffmpeg.exe');
const defaultFfmpeg = process.env.PRINTER_FFMPEG || (portable && existsSync(bundledFfmpeg) ? bundledFfmpeg : undefined);

if (process.platform === 'win32') {
  let dataDirectory = demoEdition ? join(app.getPath('appData'), 'Lab Manager Demo') : portable ? join(portableDirectory, legacyWindows ? 'Data-Win7' : 'Data')
    : join(app.getPath('appData'), 'Lab Manager');
  const override = app.commandLine.getSwitchValue('user-data-dir');
  if (override) dataDirectory = resolve(override);
  try { mkdirSync(dataDirectory, { recursive: true }); }
  catch (error) {
    if (!portable) throw error;
    dataDirectory = join(app.getPath('appData'), legacyWindows ? 'Lab Manager Win7' : 'Lab Manager Portable');
    mkdirSync(dataDirectory, { recursive: true });
  }
  app.setPath('userData', dataDirectory);
}

const configFile = () => join(app.getPath('userData'), 'printer-connection.bin');
const visionOptions = () => ({
  python: process.env.WORKSTATION_VISION_PYTHON ||
    (portable ? join(process.resourcesPath, 'python', 'python.exe') : 'python'),
  script: app.isPackaged ? join(process.resourcesPath, 'vision', 'identity_worker.py')
    : fileURLToPath(new URL('./vision/identity_worker.py', import.meta.url)),
  directory: join(app.getPath('userData'), 'vision'),
  models: portable ? join(process.resourcesPath, 'vision', 'models') : undefined,
});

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
      { PRINTER_CAMERA_SDP: studioCameraPath(), PRINTER_FFMPEG: defaultFfmpeg },
      { useArrivalTimestamps: true },
    );
    return;
  }
  const env = { ...(config ? {
    ...process.env, BAMBU_HOST: config.host, BAMBU_SERIAL: config.serial, BAMBU_ACCESS_CODE: config.accessCode,
    PRINTER_CAMERA_URL: undefined, PRINTER_CAMERA_SDP: undefined, BAMBU_MQTT_CA_FILE: undefined,
  } : process.env), PRINTER_FFMPEG: defaultFfmpeg };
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
  if (!demoEdition) resetWebsites();
  robotPanel = demoEdition ? undefined : {
    open: (mode) => websites[mode].open(),
    hide: () => websites[activePanel]?.hide(),
    ask: (text, signal) => websites.consult.ask(text, signal),
    reset: resetWebsites,
  };
  window.webContents.on('render-process-gone', () => {
    userRisk?.resetSession();
    if (!demoEdition) resetWebsites();
  });
  window.on('closed', () => {
    identityRevision++;
    for (const website of Object.values(websites ?? {})) website.dispose();
    robotPanel = undefined;
    userRisk?.resetSession();
  });
  return window.loadFile(uiFile);
}

function handleWorkstationRequest(channel, handler, passSender = false) {
  ipcMain.handle(`workstation:${channel}`, (event, ...args) => {
    if (event.senderFrame?.url !== pathToFileURL(uiFile).href) {
      throw new Error('Unexpected sender');
    }
    return passSender ? handler(event.sender, ...args) : handler(...args);
  });
}

handleWorkstationRequest('get-version', () => app.getVersion());
handleWorkstationRequest('get-edition', () => edition);
handleWorkstationRequest('inspect-demo-scene', async (input) => {
  demoScan?.abort();
  if (!input) return { cancelled: true };
  if (formalEdition) return { error: '虚拟身份场景只在演示版提供。' };
  if (demoEdition) {
    try { return fixtureScene(input); }
    catch (error) { return { error: error.message }; }
  }
  const revision = new AbortController();
  demoScan = revision;
  try {
    return await inspectDemoScene({
      ...visionOptions(),
      images: app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked', 'ui') : fileURLToPath(new URL('./ui', import.meta.url)),
      selection: input.selection,
      portraits: input.portraits,
      signal: revision.signal,
    });
  } catch (error) { return { error: error.message }; }
  finally { if (demoScan === revision) demoScan = undefined; }
});
async function readRiskPrinter() {
  if (demoEdition) return { key: null, canTrack: false, snapshot: { connection: 'unconfigured' } };
  const monitor = printer;
  const device = activeDevice;
  const studio = device?.mode === 'studio';
  const serial = studio ? readStudioDevice().serial : device?.serial?.trim();
  const snapshot = await monitor.getStatus();
  const sameDevice = monitor === printer && (!studio || readStudioDevice().serial === serial);
  const result = {
    key: sameDevice && serial ? serial.toUpperCase() : null,
    canTrack: Boolean(sameDevice && serial && !studio),
    snapshot: sameDevice ? snapshot : { connection: 'connecting' },
  };
  try {
    if (userRisk?.observe(result)) refreshMemberRatings();
  }
  catch (error) { console.error('Unable to save device history', error.message); }
  return result;
}

handleWorkstationRequest('get-printer-status', async () => {
  const result = await readRiskPrinter();
  return { ...result.snapshot, simulatedDoor: userRisk?.simulatedDoor(result) };
});
handleWorkstationRequest('printer-replay', async (action) => {
  const path = join(app.getPath('userData'), 'printer-replay.labdemo');
  const readPreferredReplay = async () => {
    if (demoEdition) return readPrinterReplay(sampleReplayPath);
    try { return await readPrinterReplay(path); }
    catch {
      if (legacyWindows) {
        try { return await readPrinterReplay(join(portableDirectory, 'Data', 'printer-replay.labdemo')); }
        catch { /* Use the built-in recording when the newer app has no local sample. */ }
      }
      return readPrinterReplay(sampleReplayPath);
    }
  };
  if (action === 'available') {
    try { await readPreferredReplay(); return { available: true }; }
    catch { return { available: false }; }
  }
  if (replayBusy) return { error: '正在处理打印机回放包。' };
  replayBusy = true;
  try {
    if (demoEdition && !['play', 'sample'].includes(action)) return { error: '演示版只播放内置模拟素材。' };
    if (formalEdition && action === 'sample') return { error: '内置素材只在演示版提供。' };
    if (action === 'capture') {
      const input = camera;
      const monitor = printer;
      const device = activeDevice;
      const studioSerial = device?.mode === 'studio' ? readStudioDevice().serial : null;
      replayCapture = new AbortController();
      const replay = await capturePrinterReplay({
        readFrame: (afterFrameId) => {
          if (input !== camera) throw new Error('采集期间打印机连接已切换，请重试。');
          return input.getFrame(afterFrameId);
        },
        readStatus: () => monitor.getStatus(),
        signal: replayCapture.signal,
      });
      if (studioSerial && studioSerial !== readStudioDevice().serial) throw new Error('采集期间 Studio 选中了另一台打印机，请重试。');
      await savePrinterReplay(path, replay);
      return { available: true, hasTask: replay.statuses.some(({ value }) => value.currentJob) };
    }
    if (action === 'play') return { replay: await readPreferredReplay() };
    if (action === 'sample') return { replay: await readPrinterReplay(sampleReplayPath) };
    const filters = [{ name: 'Lab Manager 打印机回放包', extensions: ['labdemo'] }];
    const [window] = BrowserWindow.getAllWindows();
    if (action === 'import') {
      const choice = await dialog.showOpenDialog(window, { title: '导入打印机回放', filters, properties: ['openFile'] });
      if (choice.canceled || !choice.filePaths[0]) return { cancelled: true };
      const replay = await readPrinterReplay(choice.filePaths[0]);
      await savePrinterReplay(path, replay);
      return { available: true, replay };
    }
    if (action === 'export') {
      const replay = await readPreferredReplay();
      const choice = await dialog.showSaveDialog(window, {
        title: '导出打印机回放',
        defaultPath: join(app.getPath('documents'), '打印机演示.labdemo'), filters,
      });
      if (choice.canceled || !choice.filePath) return { cancelled: true };
      await savePrinterReplay(choice.filePath, replay);
      return { saved: true };
    }
    return { error: '未知的打印机回放操作。' };
  } catch (error) {
    return { error: error.code === 'ENOENT' ? '还没有保存打印机回放包。'
      : error instanceof SyntaxError ? '回放包格式无效。' : error.message };
  } finally {
    replayCapture?.abort();
    replayCapture = undefined;
    replayBusy = false;
  }
});
async function chooseFacePhotos() {
  const [window] = BrowserWindow.getAllWindows();
  if (!window || window.isDestroyed()) throw new Error('工作站窗口已关闭。');
  const selection = await dialog.showOpenDialog(window, {
    title: '选择成员已同意录入的单人照片',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '照片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
  });
  if (selection.canceled) return null;
  if (selection.filePaths.length < 1 || selection.filePaths.length > 5) throw new Error('请选择 1–5 张单人照片。');
  return selection.filePaths;
}

async function enrollMemberFace(input) {
  if (faceEnrollmentPending) throw new Error('正在录入人脸，请稍候。');
  const enrollment = userRisk.beginFaceEnrollment(input?.id, input);
  faceEnrollmentPending = true;
  try {
    const photos = await chooseFacePhotos();
    if (!photos) return null;
    enrollment.verify();
    const avatar = await enrollFace({ ...visionOptions(), login: enrollment.login, photos });
    return enrollment.finish(avatar);
  } finally {
    faceEnrollmentPending = false;
  }
}

handleWorkstationRequest('user-risk', async (action, input) => {
  if (demoEdition) return action === 'view' ? { value: { user: null, records: [], users: [], organizations: [] } } : { error: '演示版不访问正式成员档案。' };
  if (!userRisk) return { error: '用户档案不可用，请联系管理员检查本机存储。' };
  try {
    syncIdentity();
    if (action === 'pick-member-photos') {
      const actor = userRisk.view().user;
      if (!['owner', 'admin'].includes(actor?.role)) throw new Error('需要管理员权限。');
      const revision = identityRevision;
      const files = await chooseFacePhotos();
      if (!files) return { value: null };
      syncIdentity();
      if (revision !== identityRevision) throw new Error('当前身份已变化，请重新选择照片。');
      const token = randomUUID();
      selectedMemberPhotos = { token, files, expires: Date.now() + 15 * 60 * 1000 };
      return { value: { token, count: files.length } };
    }
    if (action === 'enroll-face') return { value: await enrollMemberFace(input) };
    if (action === 'add-user') {
      const selected = selectedMemberPhotos;
      if (!input?.photoToken) throw new Error('请先选择用于人脸登录的照片。');
      if (!selected || selected.token !== input.photoToken || selected.expires <= Date.now()) {
        throw new Error('照片选择已失效，请重新选择。');
      }
      if (faceEnrollmentPending) throw new Error('正在录入人脸，请稍候。');
      faceEnrollmentPending = true;
      try {
        const value = await userRisk.request(action, input, selected.files);
        if (selectedMemberPhotos === selected) selectedMemberPhotos = undefined;
        return { value, notice: '成员和人脸已录入。' };
      } finally {
        faceEnrollmentPending = false;
      }
    }
    const value = await userRisk.request(action, input);
    if (['bootstrap-owner', 'login', 'logout', 'camera-select'].includes(action)) {
      activeUserId = value.user?.id ?? null;
      resetIdentityContext();
    }
    if (action === 'studio-result' && input?.status !== 'unconfirmed') refreshMemberRatings();
    return { value };
  }
  catch (error) { return { error: error.message }; }
});

function virtualQuizActor(id, trained) {
  const file = join(app.getPath('userData'), 'virtual-quick-quiz.json');
  function read() {
    try { return JSON.parse(readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  }
  return {
    key: `virtual:${id}`,
    isCurrent: () => true,
    profile: () => {
      const data = read();
      return { progress: Object.hasOwn(data, id) ? data[id] : undefined, experience: { trained: trained === true } };
    },
    save(progress) {
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify({ ...read(), [id]: progress }), { flag: 'wx' });
        renameSync(temporary, file);
      } finally { rmSync(temporary, { force: true }); }
    },
  };
}

handleWorkstationRequest('quick-quiz', async (action, input) => {
  try {
    const { mode, actorId, id, focus, questionId, answer, trained } = input ?? {};
    if ((demoEdition && mode !== 'virtual') || (formalEdition && mode === 'virtual')) throw new Error('当前版本不支持该身份。');
    if (!['virtual', 'live'].includes(mode) || typeof actorId !== 'string' || !/^[a-z0-9-]{3,60}$/.test(actorId) ||
        (action !== 'context' && (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)))) {
      throw new Error('快问答会话无效。');
    }
    const key = `${mode}:${actorId}`;
    if (action === 'cancel') { quickQuiz.cancel(key, id); return {}; }
    syncIdentity();
    if (action === 'submit') return { value: await quickQuiz.submit(key, id, questionId, answer) };
    const actor = mode === 'virtual' ? virtualQuizActor(actorId, trained) : userRisk?.quickQuizActor(actorId);
    if (!actor) throw new Error('当前成员档案暂不可用。');
    if (action === 'context') return { value: quickQuizContext(actor.profile().progress) };
    if (action === 'start') return { value: await quickQuiz.start(actor, id, focus) };
    throw new Error('未知的快问答操作。');
  } catch (error) { return { error: error.message }; }
});
function resetIdentityContext() {
  selectedMemberPhotos = undefined;
  memberImportDraft = undefined;
  memberEnrollment.clear();
  identityRevision++;
  robotPanel?.reset();
}

function syncIdentity() {
  const next = userRisk?.syncCamera() ?? null;
  if (next === activeUserId) return;
  activeUserId = next;
  resetIdentityContext();
}
function canConfigureStation() {
  if (!formalEdition) return true;
  syncIdentity();
  return userRisk?.view()?.user?.role === 'owner';
}

handleWorkstationRequest('get-printer-connection', () => canConfigureStation() ? activeDevice : null);
handleWorkstationRequest('get-studio-printer', () => {
  if (demoEdition || !canConfigureStation()) return { serial: null, hasCameraDescriptor: false };
  const studio = readStudioDevice();
  return { serial: studio.serial, hasCameraDescriptor: Boolean(studio.cameraSdp) };
});
handleWorkstationRequest('discover-printers', () => {
  if (demoEdition || !canConfigureStation()) return [];
  discovery ??= discoverPrinters().finally(() => { discovery = undefined; });
  return discovery;
});
handleWorkstationRequest('connect-printer', (input) => {
  if (demoEdition || !canConfigureStation()) return { ok: false };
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
  return demoEdition ? { state: 'unconfigured' } : camera.getFrame(afterFrameId);
});
handleWorkstationRequest('release-camera', () => camera?.close());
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
    base: settings?.base ?? (demoEdition ? '' : process.env.WORKSTATION_ASSISTANT_LLM_URL ?? process.env.WORKSTATION_RISK_LLM_URL ?? ''),
    model: settings?.model ?? (demoEdition ? '' : process.env.WORKSTATION_ASSISTANT_LLM_MODEL ?? process.env.WORKSTATION_RISK_LLM_MODEL ?? ''),
    hasKey: Boolean(settings?.apiKey),
    error: settingsError,
  };
}
const settingsDenied = () => ({ error: '请使用最高管理员账号管理工作站设置。' });
handleWorkstationRequest('get-settings', () => canConfigureStation() ? settingsView() : settingsDenied());
handleWorkstationRequest('test-assistant-model', async () => {
  if (!canConfigureStation()) return settingsDenied();
  if (settingsError) return { error: settingsError };
  try {
    const model = configuredAssistantModel();
    if (!model) return { error: '请先保存 API 地址和模型名称。' };
    await model([{ role: 'user', content: '请只回复 OK。' }], { maxTokens: 32, timeout: 10000 });
    return { ok: true };
  } catch (error) { return { error: modelFailureMessage(error) }; }
});
handleWorkstationRequest('save-settings', (input) => {
  if (!canConfigureStation()) return settingsDenied();
  try {
    settings = settingsStore.write(input, settings);
    settingsError = '';
    configureAssistant();
    refreshMemberRatings();
    return settingsView();
  } catch (error) {
    return { error: error.message };
  }
});
handleWorkstationRequest('get-update', () => updater.status());
handleWorkstationRequest('check-update', () => updater.check());
handleWorkstationRequest('install-update', () => updater.install());
handleWorkstationRequest('assistant-history', (action, expectedOwner, id, messages) => {
  syncIdentity();
  const owner = userRisk?.view()?.user?.id;
  if (!owner || owner !== expectedOwner) return { error: '当前身份已变化。' };
  try {
    assistantHistory ??= openAssistantHistory(join(app.getPath('userData'), 'assistant-history.sqlite3'), safeStorage);
    if (action === 'list') return { threads: assistantHistory.list(owner) };
    if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return { error: '会话编号无效。' };
    if (action === 'read') return { messages: assistantHistory.read(owner, id) };
    if (action === 'append') return { thread: assistantHistory.append(owner, id, messages) };
    return { error: '会话操作无效。' };
  } catch {
    return { error: '无法访问本机聊天历史。' };
  }
});
handleWorkstationRequest('cancel-assistant-message', (sender, id) => {
  if (typeof id === 'string') assistantRequests.get(`${sender.id}:${id}`)?.abort();
  return { ok: true };
}, true);
const enrollmentKey = (sender, threadId) => typeof threadId === 'string' &&
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(threadId) ? `${sender.id}:${threadId}` : null;

handleWorkstationRequest('stage-chat-files', async (sender, threadId, paths) => {
  const key = enrollmentKey(sender, threadId);
  if (!key) return { error: '附件会话无效。' };
  try { return await chatFiles.stage(key, paths); }
  catch (error) { return { error: error.message }; }
}, true);

handleWorkstationRequest('review-virtual-enrollment', async (input) => {
  try {
    if (formalEdition) throw new Error('演示录入只在演示版提供。');
    const view = input?.view;
    if (!['owner', 'admin'].includes(view?.user?.role) || !Array.isArray(view.users) || view.users.length > 100 ||
        !Array.isArray(view.organizations) || view.organizations.length > 50) throw new Error('当前虚拟成员草稿无效。');
    if (input.action === 'details') {
      if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 4000) throw new Error('成员资料为空。');
      try { return { prefill: await extractMemberEnrollment(configuredAssistantModel(), input.text, view) }; }
      catch { return { prefill: {} }; }
    }
    if (!Number.isInteger(input.photoCount) || input.photoCount < 1 || input.photoCount > 5) throw new Error('请先选择人脸照片。');
    const { summary, fields } = validateMemberEnrollment(input.fields, view, input.photoCount, { pendingConsent: input.pendingConsent === true });
    return { ready: true, reply: "资料已准备好，请输入管理员密码录入成员。", fields, summary };
  } catch (error) { return { error: error.message }; }
});

handleWorkstationRequest('member-enrollment', async (sender, action, input) => {
  const key = enrollmentKey(sender, input?.threadId);
  if (!key || !['start', 'photos', 'details', 'review', 'edit', 'dismiss', 'commit'].includes(action)) {
    return { error: '成员录入操作无效。' };
  }
  try {
    syncIdentity();
    if (!input.actorId || input.actorId !== userRisk?.view()?.user?.id) throw new Error('当前身份已变化，请重新发起。');
    const actorId = input.actorId;
    const photos = action === 'photos' && input.attachmentIds ? await chatFiles.photoPaths(key, input.attachmentIds) : undefined;
    syncIdentity();
    if (actorId !== userRisk?.view()?.user?.id) throw new Error('当前身份已变化，请重新发起。');
    if (action === 'details') {
      if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 4000) throw new Error('成员资料为空。');
      return await memberEnrollment.details(key, input.text, () => actorId === userRisk?.view()?.user?.id);
    }
    if (action === 'review') return await memberEnrollment.review(key, input.fields, { pendingConsent: input.pendingConsent === true });
    if (action === 'commit') return await memberEnrollment.commit(key, input.pin, input.consent);
    return await memberEnrollment[action](key, photos);
  } catch (error) { return { error: error.message }; }
}, true);

handleWorkstationRequest('send-assistant-message', async (sender, input) => {
  const messages = validateConversation(Array.isArray(input) ? input : input?.messages);
  if (!messages) return { error: '请输入 1 至 4000 个字符。' };
  const id = typeof input?.id === 'string' && /^[a-f0-9-]{36}$/i.test(input.id) ? input.id : randomUUID();
  const key = `${sender.id}:${id}`;
  if (assistantRequests.has(key)) return { error: '这条消息正在处理。' };
  syncIdentity();
  const controller = new AbortController();
  assistantRequests.set(key, controller);
  const publicOnly = demoEdition || input?.scope === 'public';
  const revision = identityRevision;
  const sameContext = () => {
    syncIdentity();
    return !controller.signal.aborted && (publicOnly || revision === identityRevision);
  };
  const publish = (progress) => {
    if (sameContext() && !sender.isDestroyed()) sender.send('workstation:assistant-progress', { id, ...progress });
  };
  const question = messages.at(-1).content;
  const threadKey = enrollmentKey(sender, input?.threadId);
  try {
    const view = publicOnly ? null : userRisk?.view();
    const manager = ['admin', 'owner'].includes(view?.user?.role);
    let attachments;
    if (input?.attachmentIds?.length) {
      if (!threadKey) return { error: '附件会话无效。' };
      try { attachments = await chatFiles.read(threadKey, input.attachmentIds, { keepImagesLocal: manager || (publicOnly && !formalEdition) }); }
      catch (error) { return { error: error.code ? '附件无法读取，请重新选择。' : error.message }; }
      if (!sameContext()) return { error: '当前会话已变化，请重新发送。' };
    }
    const prepareImport = async () => {
      if (!sameContext()) return { error: '管理员身份已变更，请重新发送。' };
      memberImportDraft = undefined;
      try {
        publish({ phase: 'working' });
        const text = attachments?.documents.length ? JSON.stringify({ request: question, files: attachments.documents }) : question;
        const draft = await draftMemberImport(requireModel(), text, userRisk.view());
        if (!sameContext()) return { error: '管理员身份已变更，请重新发送。' };
        const token = draft.rows.length ? randomUUID() : null;
        if (token) memberImportDraft = { token, actorId: view.user.id, rows: draft.rows, revision, expires: Date.now() + 15 * 60000 };
        return { reply: token ? `已整理 ${draft.rows.length} 位成员，请核对草稿后继续。` : '没有整理出可导入的成员，请补全名单。',
          importDraft: { ...draft, token } };
      } catch (error) {
        return { error: sameContext() ? '无法整理导入名单。' + error.message : '管理员身份已变更，请重新发送。' };
      }
    };
    if (input?.enrollmentDetails === true && manager && threadKey) {
      publish({ phase: 'working' });
      try { return await memberEnrollment.details(threadKey, question, sameContext); }
      catch (error) { return { error: error.message }; }
    }
    const result = await localAssistant[publicOnly ? 'public' : 'member'](messages, {
      isCurrent: sameContext, signal: controller.signal, publish, skipLocal: input?.guided === true || Boolean(attachments), attachments,
      ...((manager || (publicOnly && !formalEdition)) && {
        ...(!publicOnly && (!attachments || attachments.documents.length) && { draftImport: prepareImport }),
        ...(!publicOnly && !attachments && { directory: (kind) => {
          if (!sameContext()) throw new Error('管理员身份已变化。');
          const scoped = userRisk.view();
          return kind === 'organizations' ? { organizations: scoped.organizations.map(({ name, kind }) => ({ name, kind })) }
            : { members: scoped.users.filter(({ manageable }) => manageable).slice(0, 40)
              .map(({ name, login, active, trained }) => ({ name, login, active, trained })) };
        } }),
        ...(threadKey && !attachments?.documents.length && !attachments?.images.length && { collect: async ({ name } = {}) => {
          if (!sameContext()) throw new Error('管理员身份已变化。');
          const photoCount = attachments?.localPhotoCount ?? 0;
          if (publicOnly) return { reply: '请补充成员资料。', enrollment: { step: 'collect', photoCount }, prefill: name && question.includes(name) ? { name } : {} };
          const photos = photoCount ? await chatFiles.photoPaths(threadKey, input.attachmentIds) : null;
          let prefill = name && question.includes(name) ? { name } : {};
          try { prefill = { ...prefill, ...await extractMemberEnrollment(configuredAssistantModel(), question, view) }; }
          catch { /* An editable draft is still useful with no prefill. */ }
          if (!sameContext()) throw new Error('管理员身份已变化。');
          if (photos) await memberEnrollment.photos(threadKey, photos);
          if (!sameContext()) throw new Error('管理员身份已变化。');
          return memberEnrollment.start(threadKey, prefill);
        } }),
      }),
    });
    if (controller.signal.aborted) return { cancelled: true };
    if (attachments?.localPhotoCount && !result.enrollment && result.reply) {
      result.notice = [result.notice, '图片保留在本机，未传给模型。如需录入，可在成员表单中选择照片。'].filter(Boolean).join(' ');
    }
    return sameContext() ? result : { error: '当前身份已变化，请重新发送。' };
  } catch {
    if (controller.signal.aborted) return { cancelled: true };
    return { error: '本地助手暂不可用，草稿已保留。' };
  } finally {
    assistantRequests.delete(key);
  }
}, true);

handleWorkstationRequest('commit-member-import', async ({ token, pin } = {}) => {
  syncIdentity();
  const draft = memberImportDraft;
  if (!draft || token !== draft.token || draft.revision !== identityRevision || Date.now() >= draft.expires) {
    return { error: '导入草稿已失效，请在聊天中重新整理。' };
  }
  if (faceEnrollmentPending) return { error: '正在录入其他人脸，请稍候。' };
  try { userRisk.confirmMemberEditor(draft.actorId, pin); }
  catch (error) { return { error: error.message }; }
  faceEnrollmentPending = true;
  try {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) throw new Error('工作站窗口已关闭。');
    const selection = await dialog.showOpenDialog(window, {
      title: '选择包含各成员账号子文件夹的照片目录', properties: ['openDirectory'],
    });
    if (selection.canceled) return { cancelled: true };
    syncIdentity();
    if (memberImportDraft !== draft || draft.revision !== identityRevision) throw new Error('身份或导入草稿已变化。');
    const root = selection.filePaths[0];
    const entries = await readdir(root, { withFileTypes: true });
    const folders = new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
    const results = [];
    memberImportDraft = undefined;
    for (const row of draft.rows) {
      syncIdentity();
      if (draft.revision !== identityRevision) return { error: '身份已变化，导入已停止。已保存的成员可在管理中心查看。' };
      try {
        if (!folders.has(row.login)) throw new Error('未找到与账号同名的照片文件夹。');
        const folder = join(root, row.login);
        const files = await readdir(folder, { withFileTypes: true });
        const photos = files.filter((file) => file.isFile() && /\.(?:jpe?g|png|webp)$/i.test(file.name))
          .map(({ name }) => name).sort().map((name) => join(folder, name));
        const memberPin = String(randomInt(10000000, 100000000));
        await userRisk.request('add-user', { ...row, pin: memberPin, role: 'operator', actorId: draft.actorId, actorPin: pin }, photos);
        results.push({ name: row.name, login: row.login, pin: memberPin });
      } catch (error) { results.push({ name: row.name, login: row.login, error: error.message }); }
    }
    syncIdentity();
    if (draft.revision !== identityRevision) return { error: '身份已变化。请在管理中心查看已保存成员。' };
    return { results };
  } catch (error) { return { error: error.message }; }
  finally { faceEnrollmentPending = false; }
});

app.on('before-quit', () => {
  for (const request of assistantRequests.values()) request.abort();
  replayCapture?.abort();
  demoScan?.abort();
  printer?.close();
  camera?.close();
  officialA2A?.close();
  clearInterval(updateTimer);
  clearInterval(ratingTimer);
  clearInterval(identityTimer);
  userRisk?.stopMemberRatings();
  stopIdentity?.();
  riskStore?.close();
  assistantHistory?.close();
  riskStore = undefined;
});

function launchWindow() {
  nativeTheme.themeSource = 'dark';
  void openWindow().catch((error) => {
    console.error('Unable to load the workstation', error);
    app.quit();
  });
}

function configuredChat() {
  const { base, model } = settingsView();
  return createLocalChat(base, model, { apiKey: settings?.apiKey, allowRemote: Boolean(settings) });
}

function configuredAssistantModel() {
  const { base, model } = settingsView();
  return createAssistantModel(base, model, { apiKey: settings?.apiKey, allowRemote: Boolean(settings) });
}

function requireModel() {
  const chat = configuredChat();
  if (!chat) throw new Error('请先在设置中配置工作站模型 API。');
  return chat;
}

function refreshMemberRatings() {
  const { base, model } = settingsView();
  if (base && model) {
    void userRisk?.refreshMemberRatings().catch((error) => {
      console.error('Unable to read member rating evidence', error.message);
    });
  }
}

function configureAssistant() {
  let model;
  try { model = configuredAssistantModel(); }
  catch (error) { console.error('Unable to configure the local assistant model', error.message); }
  const consult = (question, signal) => {
    if (!officialA2A) throw new Error('拓竹 A2A 服务暂不可用。');
    return officialA2A.send(question, { signal });
  };
  localAssistant = {
    public: createWorkstationAssistant({ model, readContext: async () => ({ printer: await printer?.getStatus() }), consult }),
    member: createWorkstationAssistant({
      model, consult,
      readContext: async () => {
        const [device, profile] = await Promise.allSettled([readRiskPrinter(), userRisk?.request('view')]);
        const key = device.value?.key;
        return {
          printer: device.value?.snapshot,
          profile: profile.value,
          experience: userRisk?.assistantExperience(key),
          deviceHistory: userRisk?.deviceHistory(key),
        };
      },
    }),
  };
}

async function startLiveServices() {
  const explicit = process.env.BAMBU_HOST && process.env.BAMBU_SERIAL && process.env.BAMBU_ACCESS_CODE;
  configurePrinter(explicit ? null : loadPrinterConfig());
  try {
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('System encryption is unavailable');
    }
    const data = app.getPath('userData');
    const legacy = openRiskStore(join(data, 'user-risk.bin'), safeStorage);
    riskStore = openSqliteRiskStore(join(data, 'user-risk.sqlite3'), safeStorage, { legacy });
    const risk = createUserRisk({
      store: riskStore, readPrinter: readRiskPrinter,
      presence: presence.snapshot,
      enrollNewFace: (login, photos) => enrollFace({ ...visionOptions(), login, photos }),
      removeNewFace: (login) => removeFace({ ...visionOptions(), login }),
      assess: (context) => assessWithModel(requireModel())(context),
      quiz: () => generateQuiz(requireModel()),
      scoreMember: async (evidence) => {
        const { model } = settingsView();
        const output = await rateMemberWithModel(requireModel(), evidence);
        return { output, model };
      },
      door: simulateDoorController(),
    });
    risk.bootstrap(process.env.WORKSTATION_ADMIN_LOGIN || 'print-admin', process.env.WORKSTATION_ADMIN_PIN);
    userRisk = risk;
    ratingTimer = setInterval(refreshMemberRatings, 30000);
    refreshMemberRatings();
  } catch (error) {
    riskStore?.close();
    riskStore = undefined;
    console.error('Unable to initialize user risk', error.message);
  } finally {
    delete process.env.WORKSTATION_ADMIN_PIN;
  }
  const ask = (text, signal) => {
    if (!robotPanel) throw new Error('请先打开工作站窗口。');
    return robotPanel.ask(text, signal);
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
  const vision = visionOptions();
  let cameraIndex = process.env.WORKSTATION_IDENTITY_CAMERA;
  if (cameraIndex === undefined) {
    try { cameraIndex = readFileSync(join(vision.directory, 'camera-index.txt'), 'utf8').trim(); }
    catch (error) { if (error.code !== 'ENOENT') console.error('Unable to read identity camera index', error.code); }
  }
  if (cameraIndex === undefined && portable) cameraIndex = '0';
  if (/^\d{1,2}$/.test(cameraIndex ?? '')) {
    stopIdentity = startIdentityMonitor({ ...vision, camera: cameraIndex, presence });
  }
  identityTimer = setInterval(syncIdentity, 500);
}

async function start() {
  settingsStore = openAssistantSettings(join(app.getPath('userData'), demoEdition ? 'demo-assistant-settings.bin' : 'assistant-settings.bin'), safeStorage);
  try { settings = settingsStore.read(); }
  catch (error) { settingsError = error.message; }
  if (!demoEdition) await startLiveServices();
  configureAssistant();
  const channel = JSON.parse(readFileSync(fileURLToPath(new URL('./release-channel.json', import.meta.url)), 'utf8'));
  updater = createUpdater({
    channel,
    version: app.getVersion(),
    enabled: formalEdition && !portable && process.platform === 'win32' && process.arch === 'x64',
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
