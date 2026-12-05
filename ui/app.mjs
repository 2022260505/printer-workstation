import { assessmentForm, demoFaceForm, loginForm, memberConfirmationForm, memberEditor, memberPortrait, memberRatingPanel, memberScores, organizationAdmin, organizationForm, preflightForm, riskHistory, roleLabels, studioResultForm, trainingIntro, trainingQuiz, trainingResult, userAdmin } from './user-risk.mjs';
import { openPrinterCamera } from './camera.mjs';
import { mountPrinterManagement, printerManagementPage } from './printers.mjs';
import { sendAssistantMessage } from './assistant.mjs';
import { renderAssistantText } from './assistant-format.mjs';
import { enrollmentFields, guidedReplyCard, memberEnrollmentCard, readGuidedAnswers } from './assistant-forms.mjs';
import { acceptedChatFiles, chatAttachmentsMarkup, chatAttachmentMetadata, localImagePreview, mountChatGallery } from './chat-files.mjs';
import { mountSettings } from './settings.mjs';
import { icon } from './icons.mjs';
import { demoMembers, mountSceneDemo } from './scene-demo.mjs';
import { memberProfile } from '../backend/member-profile.mjs';
import { arrivalGuidance } from './arrival-assistant.mjs';
import { quickQuizTopics } from '../backend/quick-quiz-content.mjs';
import { quizFeedback } from './quiz-feedback.mjs';
import { mountPrinterReplay } from './printer-replay.mjs';
import { demoTaskRecords, virtualCameraReply } from './demo-history.mjs';
import { asksPrinterStatus, printerStatusReply } from '../backend/workstation-assistant.mjs';

const edition = await globalThis.workstation?.getEdition().catch(() => 'development') ?? 'development';
const demoEdition = edition === 'demo';
const formalEdition = edition === 'release';
const titles = { overview: '运行总览', chat: '工作站聊天', history: '任务历史', identity: '用户状态', printers: '打印机管理', admin: '管理中心' };
const statusLabels = {
  preparing: '准备中', printing: '打印中', paused: '已暂停',
  completed: '已完成', failed: '打印失败', cancelled: '已取消',
};
const connectionLabels = {
  unconfigured: '未配置', connecting: '连接中', online: '已连接', stale: '数据已过期', offline: '离线',
};
const cameraLabels = {
  loading: '正在连接', disconnected: '未接入', error: '连接失败', ready: '实时画面', reconnecting: '正在重连',
};
const newChat = (id = crypto.randomUUID()) => ({ id, messages: [], files: [], draft: '', importDraft: null, pending: false, feedback: '' });
const chatSession = (owner = null, simulated = false) =>
  ({ owner, simulated, current: newChat(), history: new Map(), opened: new Map(), error: '' });
let liveChats = chatSession();
let chats = liveChats;
const simulatedChats = new Map();
const filters = { all: '全部', completed: '已完成', failed: '打印失败', cancelled: '已取消' };
const state = {
  page: 'overview', filter: 'all', historyScope: 'own', account: null, records: [], managedRecords: [], users: [], organizations: [], memberRating: null,
  memberFeedback: '', riskFeedback: '', printer: { connection: 'connecting' },
  identity: { state: 'offline', people: 0, candidates: [] },
  memberPinRequired: false, setupRequired: false,
  camera: { state: 'loading' }, chat: chats.current,
};
const content = document.querySelector('#content');
const dialog = document.querySelector('#dialog');
const dialogContent = document.querySelector('#dialog-content');
const announcement = document.querySelector('#announcement');
const nav = [...document.querySelectorAll('nav [data-page]')];
const chatGallery = mountChatGallery();
let demo = demoEdition ? { scene: 'empty', stage: 'empty', members: [] } : null;
let demoActor = null;
let demoFeedback = '';
let arrival = { key: null, shown: false, result: null, flow: null, context: null };
let arrivalTimer;
let pendingMemberChange;
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    pendingMemberChange = undefined;
    cancelArrivalQuiz();
  }
});
const demoUsers = demoMembers.map((user) => ['experienced', 'review'].includes(user.id)
  ? { ...user, organizationIds: ['manufacturing'],
      demoScores: user.id === 'experienced' ? { risk: 20, proficiency: 80 } : undefined } : { ...user });
const demoOrganizations = [{ id: 'astronomy-club', name: '天文协会', kind: 'association' },
  { id: 'manufacturing', name: '制造部', kind: 'department' }];
const visibleOrganizations = () => demo ? demoOrganizations.filter(({ id }) =>
  demoActor.role === 'owner' || demoActor.organizationIds.includes(id)) : state.organizations;
const demoCompanions = () => demoUsers.filter(({ id }) => demo?.members.includes(id));
const visibleAccount = () => demo ? demoActor : state.account;
const role = () => visibleAccount()?.role ?? 'guest';
const canOpenAdmin = () => ['admin', 'owner'].includes(role());
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

function syncChatSession() {
  const id = demoActor?.id ?? 'guest';
  if (demo && !simulatedChats.has(id)) simulatedChats.set(id, chatSession(null, true));
  const next = demo ? simulatedChats.get(id) : liveChats;
  if (next === chats) return;
  chatGallery.close();
  cancelChatTurn(state.chat);
  chats.current = state.chat;
  chats = next;
  state.chat = chats.current;
  state.historyScope = 'own';
  state.filter = 'all';
}

document.querySelectorAll('[data-icon]').forEach((element) => {
  element.innerHTML = icon(element.dataset.icon);
});

const refreshDemoScenes = mountSceneDemo((next) => {
  demo = next;
  demoActor = demo?.stage === 'matched' ? demoCompanions()[0] ?? null : null;
  syncChatSession();
  if (dialog.open) dialog.close();
  renderDemoIdentity();
}, scheduleArrivalQuiz, () => demoUsers, edition);
if (demoEdition) {
  document.querySelector('.brand strong').textContent = 'Lab Manager 演示版';
  document.querySelector('nav [data-page=printers]').hidden = true;
  syncChatSession();
}
if (demoEdition || formalEdition) {
  const actions = demoEdition ? ['capture', 'export', 'import'] : ['sample'];
  for (const action of actions) document.querySelector(`[data-printer-replay=${action}]`).hidden = true;
}
mountPrinterReplay((replay) => {
  const modeChanged = Boolean(replay) !== Boolean(state.printerReplay);
  state.printerReplay = replay;
  if (replay?.starting) {
    go('overview');
    if (!document.querySelector('#demo-panel').hidden) document.querySelector('#demo-collapse').click();
  }
  if (modeChanged || replay?.statusChanged) renderPrinter();
  renderCamera();
});

function badge(label, tone = 'neutral') {
  return `<span class="badge ${tone}"><i aria-hidden="true"></i>${label}</span>`;
}

function button(label, { action, page, glyph, primary = false } = {}) {
  const target = action ? `data-action="${action}"` : `data-page="${page}"`;
  return `<button type="button" class="button ${primary ? 'primary' : ''}" ${target}>${glyph ? icon(glyph) : ''}${label}</button>`;
}

function cardHeader(title, action = '') {
  return `<header class="card-head"><h2>${title}</h2>${action}</header>`;
}

function cameraCard() {
  return `<section class="card camera-card">
    ${cardHeader('打印机实时画面', '<div class="camera-meta"><span class="camera-source" id="camera-source">PRINTER-01</span><span id="camera-status"></span></div>')}
    <div class="camera-frame" id="camera-frame"></div>
  </section>`;
}

function renderCamera() {
  const frame = document.querySelector('#camera-frame');
  const heading = document.querySelector('#camera-status');
  if (state.printerReplay && frame) {
    let image = frame.querySelector('img[data-printer-replay-frame]');
    if (!image) {
      image = document.createElement('img');
      image.dataset.printerReplayFrame = '';
      image.alt = '已保存的打印机摄像头画面';
      frame.replaceChildren(image);
      heading.innerHTML = `${badge('回放', 'blue')}${button('返回实时', { action: 'exit-printer-replay' })}`;
    }
    const jpeg = `data:image/jpeg;base64,${state.printerReplay.jpeg}`;
    if (image.getAttribute('src') !== jpeg) image.src = jpeg;
    return;
  }
  const camera = state.camera;
  const label = cameraLabels[camera.state];
  const tone = camera.state === 'ready' ? 'green' : 'neutral';
  const admin = document.querySelector('#admin-camera-status');
  if (admin) admin.innerHTML = badge(camera.state === 'ready' ? '已接入' : label, tone);

  if (!frame) return;

  heading.innerHTML = badge(label, tone);
  if (camera.state === 'ready') {
    frame.innerHTML = '<video autoplay muted playsinline controls aria-label="打印机实时画面"></video>';
    frame.firstElementChild.srcObject = camera.stream;
    return;
  }
  const canRetry = camera.state === 'error' || camera.state === 'reconnecting';
  const retry = canRetry ? button('重试', { action: 'retry-camera' }) : '';
  const sample = !formalEdition && ['disconnected', 'error', 'reconnecting'].includes(camera.state)
    ? button('播放内置素材', { action: 'sample-printer-replay' }) : '';
  const studio = state.printer.source === 'bambu-studio';
  let message = camera.state === 'disconnected' ? '等待摄像头画面' : label;
  if (camera.state === 'error') {
    if (camera.reason === 'ffmpeg_missing') message = '未找到 FFmpeg，无法播放摄像头画面。';
    else if (studio) message = '未收到可播放的画面。请在 Bambu Studio 重新开启 Go Live 后重试。';
    else message = '未收到可播放的画面。请检查摄像头或网络后重试。';
  }
  frame.innerHTML = `<div class="camera-empty"><p>${message}</p><div class="camera-empty-actions">${retry}${sample}</div></div>`;
}

function printerBadge(printer) {
  if (printer.source === 'bambu-studio' && printer.connection !== 'online') return badge('Studio 状态不可用', 'amber');
  if (printer.connection !== 'online') {
    return badge(connectionLabels[printer.connection] ?? '未知', printer.connection === 'stale' ? 'amber' : 'neutral');
  }
  if (printer.rawState === 'FAILED' || printer.currentJob?.status === 'failed') return badge('故障', 'amber');
  if (printer.state === 'idle') return badge('空闲', 'green');
  if (printer.state === 'busy') return badge('忙碌', 'blue');
  if (printer.reason === 'studio_connected_no_task') return badge('已连接', 'green');
  return badge('状态未知', 'amber');
}

function remainingTime(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const minutes = Math.ceil(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} 小时 ${minutes % 60} 分钟` : `${minutes} 分钟`;
}

function jobDetails(printer) {
  const job = printer.connection === 'online' ? printer.currentJob : null;
  const title = printer.source === 'bambu-studio' ? '当前任务 · Studio' : '当前任务';
  if (!job) {
    const studioMessages = {
      studio_closed: '请打开 Bambu Studio 的设备状态页。',
      studio_multiple_windows: '请保留一个 Bambu Studio 窗口。',
      studio_page_unavailable: '请在 Bambu Studio 打开设备状态页，并选中打印机。',
      studio_read_failed: '暂时无法读取 Bambu Studio 的任务状态。',
      studio_connected_no_task: 'Studio 设备已连接，暂无打印任务数据。',
      studio_no_task_data: 'Studio 暂未提供任务数据。请检查设备状态页的连接。',
      studio_unsupported_platform: '当前系统无法读取 Bambu Studio 的任务状态。',
    };
    const message = studioMessages[printer.reason] ?? (printer.connection !== 'online' ? '等待打印机上报任务'
      : printer.state === 'idle' ? '暂无打印任务' : '暂无任务信息');
    return `${cardHeader(title)}<p class="job-empty">${message}</p>`;
  }

  const status = statusLabels[job.status] ?? '状态未知';
  const tone = ['printing', 'completed'].includes(job.status) ? 'green' : 'amber';
  const progress = Number.isFinite(job.progress) ? job.progress : null;
  return `${cardHeader(title, badge(status, tone))}
    <div class="job-name"><strong>${escape(job.name ?? '未命名任务')}</strong>${job.id ? `<span>${escape(job.id)}</span>` : ''}</div>
    <div class="progress-label"><span>打印进度</span><strong>${progress === null ? '—' : `${progress}<small>%</small>`}</strong></div>
    ${progress === null ? '' : `<progress value="${progress}" max="100" aria-label="打印进度">${progress}%</progress>`}
    <dl class="metrics"><div><dt>已打印层数</dt><dd>${job.layer ?? '—'} <small>/ ${job.totalLayers ?? '—'} 层</small></dd></div>
      <div><dt>预计剩余</dt><dd>${remainingTime(job.remainingSeconds)}</dd></div></dl>`;
}

function renderPrinter() {
  const { printer } = state;
  const displayed = state.printerReplay?.status ?? printer;
  const source = document.querySelector('#camera-source');
  if (source) source.textContent = displayed.source === 'bambu-studio' ? 'Bambu Studio' : 'PRINTER-01';
  const status = printerBadge(printer);
  const companion = demo?.stage === 'multiple' && demoCompanions().some(({ role }) => ['owner', 'admin'].includes(role));
  let simulatedDoor = demo ? {
    locked: !['owner', 'astronomy', 'experienced'].includes(demoActor?.id),
    reason: demo.stage === 'empty' ? '无人操作' : !demoActor ? '等待现场操作者' : ['owner', 'astronomy', 'experienced'].includes(demoActor.id)
      ? '' : '待完成操作快问答',
  } : printer.simulatedDoor ?? { locked: true, reason: '等待现场状态' };
  const quizResult = arrival.key === arrivalKey() ? arrival.result : null;
  const present = demo ? Boolean(demoActor) : state.identity.candidates.some(({ id }) => id === state.account?.id);
  const training = demo ? arrival.context?.training : state.quickQuiz?.training;
  if (companion || simulatedDoor.supervised) simulatedDoor = { locked: false, reason: '管理员在场' };
  else if (present && training) simulatedDoor = { locked: true, reason: '待完成专项复训' };
  else if (present && quizResult) simulatedDoor = quizResult === 'passed'
    ? { locked: false, reason: '快问答已通过' } : { locked: true, reason: '快问答未通过' };
  const lockStatus = badge(simulatedDoor.locked ? '已上锁' : '已解锁', simulatedDoor.locked ? 'amber' : 'green');
  const admin = document.querySelector('#admin-printer-status');
  if (admin) admin.innerHTML = status;

  const job = document.querySelector('#current-job');
  if (!job) return;
  const temperatures = displayed.connection === 'online' ? displayed.temperatures : null;
  const readings = Object.entries({ nozzle: '喷嘴', bed: '热床', chamber: '腔体' }).map(([key, label]) => {
    const reading = temperatures?.[key];
    const current = reading?.currentCelsius;
    const target = reading?.targetCelsius;
    return `<div><dt>${label}</dt><dd>${current ?? '—'}${target == null ? '' : ` / ${target}`} <small>°C</small></dd></div>`;
  }).join('');
  job.innerHTML = `${jobDetails(displayed)}
    <div class="printer-summary"><div class="printer-heading"><strong>打印机状态</strong>${state.printerReplay ? printerBadge(displayed) : status}</div>
    <div class="printer-heading printer-lock"><strong>机门状态 · 模拟</strong>${lockStatus}</div>
    ${simulatedDoor.reason ? `<div class="printer-lock-detail"><small>${escape(simulatedDoor.reason)}</small></div>` : ''}
    ${temperatures ? `<dl class="metrics printer-temperatures" aria-label="当前温度与目标温度">${readings}</dl>` : ''}</div>`;
}

function userCard(showDetails = false) {
  const account = visibleAccount();
  const name = account?.nickname || account?.name || '等待身份识别';
  return `<section class="card user-card">
    ${cardHeader('当前用户', badge(account ? '已识别' : '未识别', account ? 'green' : 'neutral'))}
    <div class="user-row">${account ? memberPortrait(account, escape, Boolean(demo)) : `<span class="user-icon">${icon('user')}</span>`}<div><strong>${escape(name)}</strong><small>${roleLabels[role()]}${account ? ' · ' + (account.trained ? '已培训' : '待培训') : ''}</small></div>
    ${showDetails ? `<button type="button" class="icon-button" data-page="identity" aria-label="打开用户状态">${icon('chevron')}</button>` : ''}</div>
  </section>`;
}

function renderDemoIdentity() {
  if (state.page !== 'overview') {
    renderPage();
    return;
  }
  renderIdentityStatus();
  document.querySelector('#admin-lock').hidden = canOpenAdmin();
  const card = document.querySelector('.overview-current .user-card');
  if (card) card.outerHTML = userCard(true);
  const chat = document.querySelector('.overview-lower .chat-card');
  if (chat) chat.outerHTML = chatCard();
  renderPrinter();
  renderRiskHistory();
  renderChat();
}

function chatCard(full = false) {
  return `<section class="card chat-card${full ? ' chat-full' : ''}">
    ${full ? '<header class="chat-thread-head"><h2 id="chat-thread-title">新对话</h2><button class="button chat-model" id="chat-model" type="button" data-action="chat-model-settings">模型设置</button></header>' : cardHeader('工作站助手', button('打开聊天', { page: 'chat' }))}
    ${full ? '' : '<div id="arrival-tip" class="arrival-tip" hidden></div>'}
    <div class="chat-log" id="chat-log" role="log" aria-label="AI 对话" tabindex="0"></div>
    <div id="chat-import" class="chat-tools" hidden></div>
    <p class="chat-feedback" id="chat-feedback" role="status"></p>
    <div id="chat-attachments" class="chat-attachment-draft" hidden></div>
    <div class="chat-drop-hint" aria-hidden="true">松开以添加图片或文件</div>
    <form class="chat-form" id="chat-form">
      <button type="button" id="chat-attach" class="button" data-action="chat-attach" title="添加图片或文件，也可以拖到聊天区">＋ 附件</button>
      <input type="file" id="chat-file-input" accept="${acceptedChatFiles}" multiple hidden>
      <label class="visually-hidden" for="chat-input">发给 AI 助手的消息</label>
      <textarea id="chat-input" maxlength="4000" rows="2" placeholder="问打印进度、风险检查或设备问题…"></textarea>
      <button class="button primary" type="submit" id="chat-send">发送</button>
      <button class="button" type="button" id="chat-stop" data-action="chat-stop" hidden>停止生成</button>
    </form>
  </section>`;
}

function chatPage() {
  return `<div class="chat-workspace">
    <aside class="chat-history" aria-label="聊天历史">
      ${button('＋ 新建对话', { action: 'chat-new', primary: true })}
      <h2>最近会话</h2>
      <div id="chat-history-list"></div>
      <p class="chat-history-note" id="chat-history-note" role="status"></p>
    </aside>
    ${chatCard(true)}
  </div>`;
}

const chatDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const chatSuggestions = [
  ['printer', '查看打印状态', '现在打印机是什么状态？'],
  ['shield', '准备一次打印', '第一次用这台打印机，开印前应该检查什么？'],
  ['chat', '排查首层问题', '首层粘不牢，应该怎么排查？'],
];

function renderChatHistory() {
  const list = document.querySelector('#chat-history-list');
  if (!list) return;
  const threads = [...chats.history.values()].sort((a, b) => b.updated - a.updated);
  list.innerHTML = threads.length ? threads.map(({ id, title, updated }) =>
    `<button type="button" class="chat-thread" data-action="chat-open" data-thread="${escape(id)}"
      aria-current="${id === state.chat.id ? 'true' : 'false'}" title="${escape(title)}">
      ${icon('chat')}<span>${escape(title)}</span><time>${chatDate.format(updated)}</time>
    </button>`).join('') : '';
  document.querySelector('#chat-thread-title').textContent = chats.history.get(state.chat.id)?.title ?? '新对话';
  document.querySelector('#chat-history-note').textContent = chats.error || (chats.owner ? '记录保存在本机' : '记录在本次使用中保留');
  const model = document.querySelector('#chat-model');
  model.textContent = state.assistantModel || '配置模型';
  model.title = state.assistantModel ? `当前模型 ${state.assistantModel}，点击打开设置` : '打开模型设置';
}

async function historyRequest(session, action, id, messages) {
  try {
    const result = await globalThis.workstation.assistantHistory(action, session.owner, id, messages);
    if (result.error) throw new Error(result.error);
    return result;
  } catch {
    session.error = '本机历史暂不可用，请稍后重试。';
    if (chats === session) renderChatHistory();
    return null;
  }
}

async function loadChatHistory(session) {
  const result = await historyRequest(session, 'list');
  if (!result || liveChats !== session) return;
  for (const thread of result.threads) {
    if (!session.history.has(thread.id) && Number.isFinite(thread.updated)) session.history.set(thread.id, thread);
  }
  if (chats === session) renderChatHistory();
}

async function openChat(id) {
  const session = chats;
  if (id && !session.history.has(id)) return;
  const existing = session.opened.get(id);
  const chat = existing ?? newChat(id);
  if (state.chat !== chat) cancelChatTurn(state.chat);
  state.chat = chat;
  session.opened.set(chat.id, chat);
  if (id && !existing) {
    chat.loading = true;
    renderChat();
    const result = await historyRequest(session, 'read', id);
    chat.loading = false;
    if (result) chat.messages = result.messages;
    else {
      session.opened.delete(id);
      chat.loadFailed = true;
    }
  }
  if (session === chats && state.chat === chat) {
    renderChat();
    document.querySelector('#chat-input')?.focus();
  }
}

async function recordChat(session, chat, messages) {
  if (chats !== session) return;
  session.opened.set(chat.id, chat);
  chat.messages.push(...messages);
  const title = session.history.get(chat.id)?.title ?? messages[0].content.trim().replace(/\s+/g, ' ').slice(0, 48);
  session.history.set(chat.id, { id: chat.id, title, updated: Date.now() });
  if (session.owner) {
    chat.unsaved ??= [];
    chat.unsaved.push(...messages);
    if (!chat.saving) {
      chat.saving = (async () => {
        while (chat.unsaved.length && chats === session) {
          const batch = chat.unsaved.slice(0, 2).map((message) => message.attachments ?
            { ...message, attachments: chatAttachmentMetadata(message.attachments) } : message);
          const result = await historyRequest(session, 'append', chat.id, batch);
          if (!result) break;
          chat.unsaved.splice(0, batch.length);
        }
      })();
    }
    const saving = chat.saving;
    await saving;
    if (chat.saving === saving) chat.saving = null;
    if (!chat.unsaved.length) session.error = '';
  }
  if (chats === session) renderChatHistory();
}

function syncChatComposer() {
  const input = document.querySelector('#chat-input');
  if (!input) return;

  const { chat } = state;
  const send = document.querySelector('#chat-send');
  input.readOnly = chat.pending || chat.loading || chat.loadFailed || Boolean(chat.enrollment?.busy);
  input.placeholder = chat.enrollment?.step === 'collect' ? '也可以在这里补充成员资料…' : '问打印进度、风险检查或设备问题…';
  send.hidden = chat.pending;
  send.disabled = (!chat.draft.trim() && !chat.files.length) || input.readOnly || Boolean(chat.attaching);
  const attach = document.querySelector('#chat-attach');
  if (attach) attach.disabled = input.readOnly || Boolean(chat.attaching);
  document.querySelector('#chat-stop').hidden = !chat.pending;

  const feedback = document.querySelector('#chat-feedback');
  feedback.textContent = chat.feedback;
}

function renderChat() {
  renderArrivalTip();
  renderChatHistory();
  const log = document.querySelector('#chat-log');
  if (!log) return;

  const { chat } = state;
  const draftRegion = document.querySelector('#chat-import');
  draftRegion.hidden = demo || !chat.importDraft;
  if (!draftRegion.hidden) draftRegion.innerHTML = `<span>${chat.importDraft.rows.length} 位成员 · ${chat.importDraft.issues.length} 条待核对</span>
    ${button('查看导入草稿', { action: 'agent-review-import' })}`;
  const tray = document.querySelector('#chat-attachments');
  tray.hidden = !chat.files.length;
  tray.innerHTML = chatAttachmentsMarkup(chat.files, escape, { draft: true }) +
    (canOpenAdmin() && chat.files.some(({ kind }) => kind === 'image') ? button('作为录入照片', { action: 'chat-use-member-photos' }) : '');
  const messages = chat.messages.map(({ role, content, demoAudit, attachments }, index) => {
    const message = document.createElement('article');
    message.className = `chat-message ${role}`;
    const sender = document.createElement('span');
    sender.className = 'chat-message-sender';
    sender.textContent = role === 'assistant' ? '工作站助手' : '你';
    const body = role === 'assistant' ? renderAssistantText(content) : document.createElement('p');
    if (role !== 'assistant') body.textContent = content;
    message.append(sender, body);
    if (attachments?.length) message.insertAdjacentHTML('beforeend', chatAttachmentsMarkup(attachments, escape, { index }));
    if (role === 'assistant' && demoAudit && demo && canOpenAdmin()) {
      const taskIds = new Set(Array.from(content.matchAll(/\bDEMO-\d+\b/g), ([id]) => id));
      const seen = demoTaskRecords(demoActor, demoUsers, { managed: true }).filter(({ id }) => taskIds.has(id));
      if (seen.length) {
        const links = document.createElement('div');
        links.className = 'chat-task-links';
        for (const { id } of seen) {
          const link = document.createElement('button');
          link.type = 'button';
          link.className = 'button';
          link.dataset.historyLink = id;
          link.textContent = `查看 ${id}`;
          links.append(link);
        }
        message.append(links);
      }
    }
    return message;
  });
  log.replaceChildren(...messages);
  const pendingMessage = chat.inFlight?.message ?? chat.enrollmentRequest;
  if (pendingMessage) {
    const question = document.createElement('article');
    question.className = 'chat-message user';
    question.textContent = pendingMessage.content;
    if (pendingMessage.attachments?.length) question.insertAdjacentHTML('beforeend',
      chatAttachmentsMarkup(pendingMessage.attachments, escape, { pending: true }));
    log.append(question);
  }
  if (!chat.pending && chat.guidedForm) log.insertAdjacentHTML('beforeend', guidedReplyCard(chat.guidedForm, escape));
  if (chat.enrollmentRequest && chat.enrollment?.busy) {
    log.insertAdjacentHTML('beforeend', '<p class="chat-progress" role="status">Agent 正在整理录入资料…</p>');
  } else if (canOpenAdmin() && chat.enrollment) {
    log.insertAdjacentHTML('beforeend', memberEnrollmentCard(chat.enrollment, { role: role(), organizations: visibleOrganizations(), escape }));
    if (chat.enrollment.attachments?.length) {
      const region = log.querySelector('.assistant-photo-row') ?? log.lastElementChild.querySelector('.assistant-form-actions');
      region?.insertAdjacentHTML('beforebegin', chatAttachmentsMarkup(chat.enrollment.attachments, escape, { enrollment: true }));
    }
  }
  if (chat.pending) {
    log.insertAdjacentHTML('beforeend', '<div class="chat-response-stream"><p id="chat-progress" class="chat-progress" role="status"></p><p id="chat-stream-preview" class="chat-stream-preview"></p></div>');
    renderChatProgress(chat);
  }
  if (!chat.pending && !messages.length && !chat.enrollment && !chat.guidedForm && state.page === 'chat') {
    if (chat.loading || chat.loadFailed) log.textContent = chat.loading ? '正在打开会话…' : '无法打开会话，请从列表重试。';
    else log.innerHTML = `<div class="chat-welcome">
      <span class="chat-welcome-icon">${icon('cube')}</span>
      <h2>今天想处理什么？</h2>
      <div class="chat-suggestions">${chatSuggestions.map(([glyph, label, prompt]) =>
        `<button type="button" class="button" data-action="chat-suggestion" data-prompt="${escape(prompt)}">${icon(glyph)}${label}</button>`).join('')}</div>
    </div>`;
  }
  log.scrollTop = log.scrollHeight;
  document.querySelector('#chat-input').value = chat.draft;
  syncChatComposer();
}

function renderChatProgress(chat) {
  const indicator = document.querySelector('#chat-progress');
  if (!indicator) return;
  const log = document.querySelector('#chat-log');
  const stayAtBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 65;
  const { phase, text } = chat.progress ?? {};
  indicator.textContent = ({ consulting: '正在查询拓竹客服', generating: '正在生成回复', working: '正在整理名单' })[phase] ?? '正在处理请求';
  const preview = document.querySelector('#chat-stream-preview');
  preview.textContent = text ?? '';
  preview.hidden = !text;
  if (stayAtBottom) log.scrollTop = log.scrollHeight;
}

function cancelChatTurn(chat) {
  if (!chat.requestId) return;
  const id = chat.requestId;
  chat.requestId = null;
  chat.pending = false;
  restoreChatDraft(chat);
  chat.inFlight = null;
  chat.progress = null;
  void globalThis.workstation?.cancelAssistantMessage?.(id).catch(() => {});
}

function restoreChatDraft(chat) {
  const sent = chat.inFlight;
  if (!sent) return;
  if (!chat.draft) chat.draft = sent.draft;
  if (!chat.files.length && sent.files.length) chat.files = sent.files;
}

function updateEnrollment(chat, result, previous = chat.enrollment) {
  const fields = { role: 'operator', organizationIds: [], ...previous?.fields, ...result.prefill };
  chat.enrollment = { ...result.enrollment, fields, attachments: previous?.attachments };
}

async function virtualEnrollment(action, input, previous, photos) {
  const enrollment = { step: 'collect', photoCount: previous?.photoCount ?? 0 };
  if (action === 'start') return { enrollment, reply: '请填写实名、账号，并选择用于录入的人脸照片。' };
  if (action === 'photos') return { enrollment: { ...enrollment, photoCount: photos.length },
    reply: '照片已选好。请补齐实名、账号和所属组织，然后继续录入。' };
  if (action === 'edit') return { enrollment };
  if (action === 'dismiss') return {};
  const view = { user: { role: role() }, organizations: visibleOrganizations(), users: visibleMembers().map(({ login }) => ({ login })) };
  if (action === 'details') {
    return { ...await globalThis.workstation.reviewVirtualEnrollment({ action, text: input.text, view }), enrollment };
  }
  if (action === 'review') {
    const result = await globalThis.workstation.reviewVirtualEnrollment({ fields: input.fields, photoCount: enrollment.photoCount,
      pendingConsent: input.pendingConsent, view });
    return { ...result, prefill: result.fields, enrollment: { ...enrollment, step: result.ready ? 'confirm' : 'collect',
      needsConsent: Boolean(result.ready && !input.fields.consent) } };
  }
  if (input.pin !== 'admin') throw new Error('当前管理员密码不正确。');
  if (previous?.needsConsent && input.consent !== true) throw new Error('请确认成员同意录入。');
  if (previous?.step !== 'confirm' || !previous.attachments?.[0]?.file) throw new Error('请先发送可预览的照片和资料给 Agent 核对。');
  const avatar = (await localImagePreview(previous.attachments[0].file, 128, true)).split(',')[1];
  if (!demo || visibleAccount()?.id !== input.actorId || state.chat.id !== input.threadId) throw new Error('当前身份已变化，请重新提交。');
  applyDemoMemberChange('add-user', { ...previous.fields, avatar });
  refreshDemoScenes();
  const target = previous.fields.newOrganization?.name;
  return { reply: target ? `已在虚拟成员列表中创建「${target}」，并将 ${previous.fields.name} 加入。` :
    `已将 ${previous.fields.name} 加到虚拟摄像头的成员列表。` };
}

async function changeEnrollment(action, origin, { photos = [], text = '' } = {}) {
  const { chat } = state;
  const session = chats;
  const simulated = Boolean(demo);
  if (!canOpenAdmin() || chat.loading || chat.loadFailed || chat.pending || chat.enrollment?.busy) return;
  const previous = chat.enrollment;
  if (action === 'photos' && (!photos.length || previous?.step === 'confirm')) {
    chat.feedback = '请先修改已核对的资料，再更换照片。';
    renderChat();
    return;
  }
  const dialogFeedback = action === 'commit' ? origin.querySelector('.risk-feedback') : null;
  const input = { threadId: chat.id, actorId: visibleAccount().id };
  if (text) input.text = text;
  if (photos.length) input.attachmentIds = photos.map(({ id }) => id);
  if (action === 'review') {
    previous.fields = enrollmentFields(origin);
    input.fields = previous.fields;
  }
  if (action === 'commit') {
    input.pin = origin.elements.pin.value;
    input.consent = origin.elements.consent?.checked === true;
    origin.reset();
    origin.querySelector('button[type="submit"]').disabled = true;
    dialogFeedback.textContent = '正在录入人脸并保存成员…';
  }
  const submitted = ['start', 'photos', 'details'].includes(action) && (text || photos.length) ?
    { role: 'user', content: text || `已选择 ${photos.length} 张成员照片`, ...(photos.length && { attachments: photos }) } : null;
  const previousFiles = chat.files;
  const previousDraft = chat.draft;
  if (submitted) {
    chat.enrollmentRequest = submitted;
    if (text) chat.draft = '';
    if (photos.length) chat.files = chat.files.filter(({ id }) => !input.attachmentIds.includes(id));
  }
  chat.enrollment = { ...previous, step: previous?.step ?? 'collect', fields: previous?.fields ?? {}, busy: true,
    feedback: action === 'review' ? '正在准备录入…' : submitted ? 'Agent 正在整理录入资料…' : '' };
  renderChat();
  try {
    const invoke = (next, payload, draft = previous) => simulated ? virtualEnrollment(next, payload, draft, photos) :
      globalThis.workstation.memberEnrollment(next, payload);
    let result = await invoke(action, input);
    if (session !== chats) return;
    if (result.error) throw new Error(result.error);
    if (result.cancelled) { chat.enrollment = previous; return; }
    if (action === 'dismiss' || action === 'commit') chat.enrollment = null;
    else updateEnrollment(chat, result, previous);
    if (action === 'photos') {
      chat.enrollment.fields.consent = false;
      chat.enrollment.attachments = photos;
    }
    if (submitted && text) {
      chat.enrollment.busy = true;
      if (action !== 'details') {
        const plan = await invoke('details', input, chat.enrollment);
        if (session !== chats) return;
        if (!plan.error && plan.prefill) Object.assign(chat.enrollment.fields, plan.prefill);
      }
      const fields = chat.enrollment.fields;
      const missing = [];
      if (!fields.name) missing.push('姓名');
      if (!fields.login) missing.push('登录账号');
      if (!chat.enrollment.photoCount) missing.push('一张人脸照片');
      const noOrganization = !fields.organizationIds.length && !fields.newOrganization;
      if (noOrganization && (fields.role === 'admin' || fields.unresolvedOrganization || role() !== 'owner')) {
        missing.push(fields.unresolvedOrganization ? `「${fields.unresolvedOrganization}」的归属` : '所属协会或部门');
      }
      if (missing.length) result = { ...result, reply: `还需要${missing.join('、')}。可以直接告诉我，或在卡片里补上。` };
      else {
        const approved = await invoke('review', { ...input, fields, pendingConsent: true }, chat.enrollment);
        if (session !== chats) return;
        if (approved.error) result = { ...result, reply: `${approved.error} 请在卡片中补充资料。` };
        else {
          result = approved;
          updateEnrollment(chat, approved);
        }
      }
      chat.enrollment.busy = false;
    }
    const pair = submitted ? [submitted] :
        result.summary ? [{ role: 'user', content: result.summary }] : [];
    if (result.reply && (pair.length || action === 'commit')) {
      void recordChat(session, chat, [...pair, { role: 'assistant', content: result.reply }].map((message) => ({ ...message, localOnly: true })));
    }
    if (chat.enrollment?.step === 'confirm' && chat === state.chat && session === chats) showEnrollmentConfirmation();
    if (action === 'commit') {
      if (simulated) dialog.close();
      else updateRiskView(result.view);
      if (!simulated && session === chats && chat === state.chat && origin.isConnected) showDialog('成员录入成功', `<div class="agent-import-dialog">
        <p>已录入账号 ${escape(result.login)}。</p><p>初始 PIN <strong>${escape(result.memberPin)}</strong></p>
        <p>请在关闭窗口前记录初始 PIN。</p></div>`);
    }
  } catch (error) {
    chat.enrollment = previous;
    if (submitted) { chat.draft = previousDraft; chat.files = previousFiles; }
    if (dialogFeedback?.isConnected) dialogFeedback.textContent = error.message;
    else if (chat.enrollment) chat.enrollment.feedback = error.message;
    else chat.feedback = error.message;
    if (action === 'dismiss') { chat.enrollment = null; chat.feedback = ''; }
  } finally {
    chat.enrollmentRequest = null;
    if (action === 'commit' && origin.isConnected) origin.querySelector('button[type="submit"]').disabled = false;
    if (session === chats && state.chat === chat) renderChat();
  }
}

function showEnrollmentConfirmation() {
  if (!canOpenAdmin() || state.chat.enrollment?.step !== 'confirm' || state.chat.enrollment.busy) return;
  const label = demo ? '当前虚拟管理员密码' : '当前管理员 PIN';
  showDialog('确认新增成员', `<form id="assistant-enrollment-pin" class="risk-form" data-thread="${escape(state.chat.id)}">
    <p>验证${label}后，录入 ${escape(state.chat.enrollment.fields.name)}。</p>
    ${state.chat.enrollment.needsConsent ? '<label class="risk-check"><input name="consent" type="checkbox" required> 成员已同意录入照片用于人脸登录</label>' : ''}
    <label>${label}<input name="pin" type="password" ${demo ? 'maxlength="32"' : 'inputmode="numeric" pattern="[0-9]{6,12}" maxlength="12"'} autocomplete="off" required></label>
    <button type="submit" class="button primary">验证并录入</button><p class="risk-feedback" role="status"></p></form>`);
  dialogContent.querySelector('input')?.focus();
}

function showMemberImport() {
  if (demo || !canOpenAdmin() || !state.chat.importDraft) return;
  const { rows, issues, token } = state.chat.importDraft;
  showDialog('成员导入草稿', `<div class="agent-import-dialog">
    ${rows.length ? `<table><thead><tr><th>账号</th><th>姓名</th><th>所属组织</th></tr></thead>
      <tbody>${rows.map((row) => `<tr><td>${escape(row.login)}</td><td>${escape(row.name)}</td><td>${escape(row.organizations.join('、') || '未分组')}</td></tr>`).join('')}</tbody></table>` : ''}
    ${issues.length ? `<p>待核对的行会跳过。</p><ul>${issues.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>` : ''}
    ${token ? `<form id="agent-import-form" class="risk-form">
      <p>请准备一个照片目录，每位成员一个与账号同名的子文件夹，内放 1–5 张单人照片。导入会为新成员生成初始 PIN。</p>
      <label>当前管理员 PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6,12}" maxlength="12" autocomplete="off" required></label>
      <button type="submit" class="button primary">确认名单并选择照片目录</button>
      <p class="risk-feedback" role="status"></p>
    </form>` : ''}
    </div>`);
}

async function commitMemberImport(origin) {
  const chat = state.chat;
  const session = chats;
  const draft = chat.importDraft;
  if (demo || !canOpenAdmin() || !draft?.token) return;
  const pin = origin.elements.pin.value;
  const submitter = origin.querySelector('button[type="submit"]');
  const feedback = origin.querySelector('.risk-feedback');
  origin.elements.pin.value = '';
  submitter.disabled = true;
  feedback.textContent = '请在系统窗口选择目录。照片验证和录入可能需要一点时间。';
  try {
    const result = await globalThis.workstation.commitMemberImport({ token: draft.token, pin });
    if (chat !== state.chat || demo || !origin.isConnected) return;
    if (result.error) throw new Error(result.error);
    if (result.cancelled) { feedback.textContent = '已取消选择目录，草稿已保留。'; return; }
    chat.importDraft = null;
    const count = result.results.filter((row) => row.pin).length;
    await recordChat(session, chat, [{ role: 'assistant', content: `本次导入成功 ${count} 人，未导入 ${result.results.length - count} 人。` }]);
    if (session !== chats || chat !== state.chat || !origin.isConnected) return;
    renderChat();
    showDialog('成员导入结果', `<div class="agent-import-dialog">
      ${count ? '<p>请记录下列初始 PIN。关闭此窗口后，可从成员管理重设 PIN。</p>' : ''}
      <table><thead><tr><th>账号</th><th>姓名</th><th>初始 PIN 或失败原因</th></tr></thead>
      <tbody>${result.results.map((row) => `<tr><td>${escape(row.login)}</td><td>${escape(row.name)}</td><td>${escape(row.pin ?? row.error)}</td></tr>`).join('')}</tbody></table>
    </div>`);
  } catch (error) { feedback.textContent = error.message; }
  finally { submitter.disabled = false; }
}

function arrivalKey() {
  const account = visibleAccount();
  return account ? `${demo ? 'demo' : 'live'}:${account.id}` : null;
}

function currentGuidance() {
  const key = arrivalKey();
  if (arrival.key !== key) {
    cancelArrivalQuiz();
    clearTimeout(arrivalTimer);
    arrivalTimer = undefined;
    arrival = { key, shown: false, result: null, flow: null, context: null };
    if (key && demo) {
      const selected = arrival;
      void quizRequest('context', arrivalActor()).then((context) => {
        if (arrival !== selected || selected.context) return;
        selected.context = context;
        renderArrivalTip();
      }).catch(() => {});
    }
  }
  return arrivalGuidance(visibleAccount(), demo ? null : state.memberRating, demo ? arrival.context : state.quickQuiz);
}

function renderArrivalTip() {
  const region = document.querySelector('#arrival-tip');
  if (!region) return;
  const guidance = currentGuidance();
  const account = visibleAccount();
  region.hidden = !guidance;
  if (!guidance) return;
  const text = `${account.name} · ${guidance.hint}`;
  const result = arrival.result === 'passed' ? '已确认' : arrival.result === 'failed' ? '待复习' : '';
  const markup = `<p>${escape(text)}</p>${result ? `<small>${result}</small>` : ''}
    ${guidance.quiz ? button(guidance.retraining ? '专项复训' : arrival.result === 'passed' ? '再练一次' : '操作快问答',
      { action: 'arrival-quiz' }) : ''}`;
  if (region.dataset.content !== markup) {
    region.dataset.content = markup;
    region.innerHTML = markup;
  }
  scheduleArrivalQuiz();
}

function canAutoPromptArrival() {
  const guidance = currentGuidance();
  const candidates = demo ? demoCompanions() : state.identity.candidates;
  const present = demo || candidates.some(({ id }) => id === state.account?.id);
  const supervised = candidates.some(({ role }) => ['owner', 'admin'].includes(role));
  return guidance?.quiz && present && !supervised && !arrival.shown &&
    state.page === 'overview' && !dialog.open && document.querySelector('#demo-panel').hidden;
}

function scheduleArrivalQuiz() {
  if (arrivalTimer !== undefined || !canAutoPromptArrival()) return;
  arrivalTimer = setTimeout(() => {
    arrivalTimer = undefined;
    if (canAutoPromptArrival()) showArrivalQuiz();
  }, 1300);
}

function arrivalActor() {
  const account = visibleAccount();
  return { mode: demo ? 'virtual' : 'live', actorId: account?.id, trained: account?.trained };
}

async function quizRequest(action, payload) {
  const response = await globalThis.workstation?.quickQuiz(action, payload);
  if (!response || response.error) throw new Error(response?.error || '快问答暂不可用。');
  return response.value;
}

function cancelArrivalQuiz() {
  const flow = arrival.flow;
  if (!flow) return;
  arrival.flow = null;
  void quizRequest('cancel', flow.actor).catch(() => {});
}

function renderQuizFlow(flow, result = {}, error = '') {
  const { feedback, outcome, source } = result;
  const reviewing = Boolean(result.question && feedback?.correct === false);
  const question = reviewing ? null : result.question;
  flow.nextResult = reviewing ? { ...result, feedback: null } : null;
  const trainingTopic = result.context?.training?.topic;
  const wrong = feedback?.correct === false;
  const status = error || (outcome === 'passed' ? (flow.retraining ? '专项复训已完成。' : '本轮操作确认通过。') :
    outcome === 'retrain' ? `Agent 建议复训「${quickQuizTopics[trainingTopic].label}」，已加入你的待练习记录。` :
      outcome === 'review' ? '本轮结束，建议先复习后再试。' : wrong ? '答错了。先看看这个场景该怎么处理。' :
        feedback?.correct ? `回答正确。${feedback.explanation}` : '');
  const footer = `<div class="arrival-quiz-actions">${button('返回工作站', { action: 'close' })}
    ${question ? '<button type="submit" class="button primary">确认答案</button>' :
      reviewing ? button('继续下一题', { action: 'arrival-quiz-next', primary: true }) :
        outcome === 'retrain' ? button('查看专项复训', { action: 'arrival-quiz', primary: true }) :
          (error || outcome === 'review') ? button('重新出题', { action: 'arrival-quiz', primary: true }) : ''}</div>`;
  const body = `${source === 'offline' ? '<small class="arrival-quiz-source">离线题库</small>' : ''}
    ${status ? `<p id="arrival-answer" role="status" tabindex="-1">${escape(status)}</p>` : ''}
    ${wrong ? quizFeedback(feedback, escape) : ''}
    ${question ? `<fieldset><legend>${escape(question.text)}</legend>
      ${question.choices.map((option, index) => `<label><input type="radio" name="answer" value="${index}" required> ${escape(option)}</label>`).join('')}</fieldset>
      <small>第 ${question.number} 题 · 最多 ${question.max} 题</small>` : ''}
    ${!question && !outcome && !error && !reviewing ? '<p id="arrival-answer" role="status">正在根据实操档案出题…</p>' : ''}
    ${footer}`;
  flow.question = question;
  showDialog(flow.retraining ? '专项复训' : '操作快问答', question ? `<form class="arrival-quiz" id="arrival-quiz">${body}</form>`
    : `<div class="arrival-quiz">${body}</div>`);
  if (wrong) dialogContent.querySelector('#arrival-answer')?.focus();
}

async function showArrivalQuiz(beginRetraining = false) {
  const { quiz: focus, retraining } = currentGuidance() ?? {};
  if (!focus) return;
  cancelArrivalQuiz();
  arrival.shown = true;
  if (retraining && !beginRetraining) {
    const { label, guidance } = quickQuizTopics[focus];
    showDialog('专项复训', `<div class="arrival-quiz"><h3>${escape(label)}</h3><p>${escape(guidance)}</p>
      <p>连续答对两道不同场景的题即可完成这次复训。</p><div class="arrival-quiz-actions">
      ${button('稍后再练', { action: 'close' })}${button('开始练习', { action: 'arrival-retraining-start', primary: true })}</div></div>`);
    return;
  }
  const flow = { actor: { ...arrivalActor(), id: crypto.randomUUID(), focus }, pending: true, retraining };
  arrival.flow = flow;
  renderQuizFlow(flow);
  try {
    const result = await quizRequest('start', flow.actor);
    if (arrival.flow === flow && dialog.open) renderQuizFlow(flow, result);
  } catch (error) {
    if (arrival.flow === flow && dialog.open) renderQuizFlow(flow, {}, error.message);
  } finally { flow.pending = false; }
}

async function submitArrivalQuiz(origin) {
  const flow = arrival.flow;
  const answer = new FormData(origin).get('answer');
  if (!flow?.question || flow.pending || answer === null) return;
  flow.pending = true;
  origin.querySelector('fieldset').disabled = true;
  const submit = origin.querySelector('button[type=submit]');
  submit.disabled = true;
  submit.textContent = '正在处理…';
  try {
    const result = await quizRequest('submit', { ...flow.actor, questionId: flow.question.id, answer: Number(answer) });
    if (arrival.flow !== flow || !dialog.open) return;
    if (demo) arrival.context = result.context;
    else state.quickQuiz = result.context;
    if (result.outcome) arrival.result = result.outcome === 'passed' ? 'passed' : 'failed';
    else if (!result.feedback.correct) arrival.result = 'failed';
    renderQuizFlow(flow, result);
    renderArrivalTip();
    renderPrinter();
  } catch (error) {
    if (arrival.flow === flow && dialog.open) renderQuizFlow(flow, {}, error.message);
  } finally { flow.pending = false; }
}

function overviewPage() {
  return `<div class="dashboard overview-upper">${cameraCard()}
    <div class="overview-current"><section class="card job-card" id="current-job"></section>${userCard(true)}</div>
  </div>
  <div class="dashboard overview-lower"><section class="card history-card">
    ${cardHeader('我的最近打印记录', button('查看全部', { page: 'history', glyph: 'arrow' }))}
    <div id="risk-history"></div></section>${chatCard()}</div>`;
}

function historyPage() {
  const canViewTeam = canOpenAdmin();
  return `<section class="card history-card">${cardHeader(canViewTeam && state.historyScope === 'team' ? '成员打印记录' : '我的打印记录',
    demo ? '' : button('打印前检查', { page: 'identity' }))}
    ${canViewTeam ? `<div class="filters" aria-label="查看任务范围" role="group">
      <button type="button" class="filter" data-scope="own" aria-pressed="${state.historyScope === 'own'}">我的任务</button>
      <button type="button" class="filter" data-scope="team" aria-pressed="${state.historyScope === 'team'}">可管理成员</button>
    </div>` : ''}
    <div class="filters" role="group" aria-label="按任务状态筛选">${Object.entries(filters).map(([value, label]) =>
      `<button type="button" class="filter" data-filter="${value}" aria-pressed="${state.filter === value}">${label}</button>`
    ).join('')}</div>
    <p class="risk-note" id="risk-action-feedback" role="status"></p>
    <div id="risk-history"></div></section>`;
}

function identityPage() {
  const account = visibleAccount();
  return `${userCard()}
    ${account ? `<section class="card identity-panel">${cardHeader('个人资料', button('编辑资料', { action: 'profile-edit' }))}
      <dl class="profile-details"><div><dt>实名</dt><dd>${escape(account.name)}</dd></div>
      <div><dt>昵称</dt><dd>${escape(account.nickname || '未填写')}</dd></div>
      <div><dt>邮箱</dt><dd>${escape(account.email || '未填写')}</dd></div></dl>
      ${!demo ? `<div class="action-row">${button('安全培训与考试', { action: 'training-open' })}${button('退出当前身份', { action: 'logout' })}</div>` : ''}
    </section>` : `<section class="card identity-panel">${cardHeader('识别状态')}
      <div class="action-row">${demo ? button('打开虚拟摄像头', { action: 'profile-demo-camera' }) :
        (state.identity.candidates.length ? button('选择现场身份', { action: 'identify' }) : '') + button('手动登录', { action: 'manual-login' })}</div></section>`}
    ${!demo && state.account ? `<section class="card identity-panel">${cardHeader('实操档案')}
      <div class="member-rating own-rating" id="own-member-rating">${memberRatingPanel(state.memberRating, escape)}</div>
    </section>` : ''}
    ${!demo && state.account ? preflightForm(cardHeader) : ''}`;
}

function showProfileEditor() {
  const account = visibleAccount();
  if (!account) return;
  showDialog('编辑个人资料', `<form class="risk-form" id="profile-edit" data-actor="${escape(account.id)}" data-demo="${Boolean(demo)}">
    <label>实名<input value="${escape(account.name)}" readonly></label>
    <label>昵称<input name="nickname" value="${escape(account.nickname ?? '')}" maxlength="24"></label>
    <label>邮箱<input type="email" name="email" value="${escape(account.email ?? '')}" maxlength="254"></label>
    <button type="submit" class="button primary">保存资料</button>
    <p class="risk-feedback" role="status"></p>
  </form>`);
}

function visibleMembers() {
  if (!demo) return state.users;
  return demoUsers.filter((user) => demoActor.role === 'owner' || user.id === demoActor.id ||
      (user.role === 'operator' && user.organizationIds.length > 0 &&
        user.organizationIds.every((id) => demoActor.organizationIds.includes(id))))
    .map((user) => ({ ...user, manageable: demoActor.role === 'owner' || user.role === 'operator' }));
}

function adminPage() {
  if (!canOpenAdmin()) {
    return `<section class="card locked"><span class="user-icon">${icon('lock')}</span><h2>需要管理员权限</h2>
      ${button('验证身份', { action: 'identify', glyph: 'scan' })}</section>`;
  }
  const add = `<div class="member-toolbar">${demo ? badge('演示') : ''}
    ${role() === 'owner' ? button('新增部门／协会', { action: 'organization-add' }) : ''}
    <button type="button" class="button primary" data-action="member-add">＋ 添加成员</button></div>`;
  const directory = `<section class="card detail-card">
      ${cardHeader('成员管理', add)}
      <p class="risk-note" role="status">${escape(demo ? demoFeedback : state.memberFeedback)}</p>
      ${userAdmin(visibleMembers(), visibleOrganizations(), escape, Boolean(demo))}</section>`;
  if (demo) return directory;
  return `<div class="member-directory-layout">${directory}
      <div class="admin-tools">
      <section class="card detail-card">${cardHeader('部门与协会')}
        ${organizationAdmin(state.organizations, state.users, state.account, escape)}</section>
      <section class="card detail-card">${cardHeader('设备接入')}
      <ul class="admin-list"><li><strong>打印机状态</strong><span id="admin-printer-status"></span></li>
      <li><strong>打印机摄像头</strong><span id="admin-camera-status"></span></li>
      <li><strong>身份验证</strong>${badge('摄像头识别 · 成员变更需 PIN', 'green')}</li></ul>
      </section></div></div>`;
}

const pages = { overview: overviewPage, chat: chatPage, history: historyPage, identity: identityPage, printers: () => formalEdition && role() !== 'owner'
  ? `<section class="card">${cardHeader('打印机配置')}<p>请先用最高管理员账号登录。</p></section>`
  : printerManagementPage(), admin: adminPage };

function renderPage() {
  const { page } = state;
  content.dataset.section = page;
  const memberSearch = page === 'admin' ? content.querySelector('[data-member-search]')?.value : '';
  document.querySelector('#page-title').textContent = titles[page];
  renderIdentityStatus();
  document.querySelector('#admin-lock').hidden = canOpenAdmin();
  nav.forEach((item) => {
    if (item.dataset.page === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  content.innerHTML = pages[page]();
  const search = content.querySelector('[data-member-search]');
  if (search && memberSearch) {
    search.value = memberSearch;
    filterMembers(memberSearch);
  }
  renderPrinter();
  renderCamera();
  renderChat();
  renderRiskHistory();
  mountPrinterManagement(changePrinter);
}

function go(page) {
  if (demoEdition && page === 'printers') return;
  state.page = page;
  renderPage();
  document.querySelector('#workspace').scrollTop = 0;
  content.focus({ preventScroll: true });
}

function showDialog(title, body) {
  void globalThis.workstation?.hideBambuRobot();
  dialogContent.innerHTML = `<header class="dialog-head"><h2 id="dialog-title">${title}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="关闭">${icon('close')}</button></header>${body}`;
  if (!dialog.open) dialog.showModal();
}

function showMemberEditor({ id, organizationId } = {}) {
  if (!canOpenAdmin()) return;
  const organizations = visibleOrganizations();
  const user = id ? visibleMembers().find((entry) => entry.id === id) : null;
  if (id && !user) return;
  const organization = organizations.find((entry) => entry.id === organizationId);
  showDialog(user ? (user.manageable ? '编辑成员' : '成员资料') :
    organization ? `添加成员 · ${escape(organization.name)}` : '添加成员', memberEditor({
      user, organization, organizations, actor: visibleAccount(), escape, demo: Boolean(demo),
    }));
}

function renderIdentityStatus() {
  const { state: cameraState, candidates } = state.identity;
  const label = state.account?.nickname || state.account?.name || (cameraState === 'multiple' && candidates.length ? '选择身份' :
    cameraState === 'single' && candidates.length ? '待确认身份' : '访客');
  document.querySelector('#top-identity-label').textContent = demo
    ? demoActor?.nickname || demoActor?.name || (demo.stage === 'detecting' ? '识别中' :
      demo.stage === 'multiple' && demo.members.length ? '选择身份' : '访客') : label;
  document.querySelector('.top-identity').dataset.verified = String(Boolean(visibleAccount()));
}

function renderIdentityOptions() {
  const { state: cameraState, candidates } = state.identity;
  const hasManager = candidates.some(({ role }) => role !== 'operator');
  const notes = {
    offline: '身份摄像头暂未接入。', empty: '操作位当前无人。', unknown: '未匹配到已录入的成员。',
    single: candidates.length ? '已识别现场成员。' : '未匹配到有效成员。',
    multiple: candidates.length ? '请选择实际操作打印机的成员。' : '检测到多人，正在确认已录入成员。',
  };
  const explanation = cameraState === 'multiple' && hasManager ? '<p>管理员可在旁协助，请选择实际操作的账号。</p>' : '';
  document.querySelector('#identity-options').innerHTML =
    `<p>${notes[cameraState]}</p>${explanation}
    ${candidates.map(({ id, name, role }) => `<button class="button" type="button" data-action="camera-select" data-candidate="${escape(id)}"><strong>${escape(name)}</strong><small>${roleLabels[role]}</small></button>`).join('')}`;
}

function showIdentity() {
  if (demo) {
    const candidates = demo.stage === 'multiple' ? demoCompanions() : [];
    showDialog('选择现场身份', `<div class="identity-options"><p>${demoActor ? escape(demoActor.name) :
      candidates.length ? '请选择实际操作打印机的成员。' : '当前是访客。'}</p>
      ${candidates.map(({ id, name }) => `<button type="button" class="button" data-action="demo-select" data-candidate="${id}">${escape(name)}</button>`).join('')}</div>`);
    return;
  }
  showDialog('现场身份', `<div id="identity-options" class="identity-options"></div>
    <div class="dialog-footer">${button('手动登录', { action: 'manual-login' })}
    ${state.account ? button('退出当前身份', { action: 'logout' }) : ''}</div>`);
  renderIdentityOptions();
}

function renderRiskHistory() {
  const region = document.querySelector('#risk-history');
  if (!region) return;
  const compact = state.page === 'overview';
  const managed = !compact && canOpenAdmin() && state.historyScope === 'team';
  const available = demo ? demoTaskRecords(demoActor, demoUsers, { managed }) : managed ? state.managedRecords : state.records;
  const records = compact ? available.slice(0, 3) : available.filter(({ status }) => state.filter === 'all' || status === state.filter);
  region.innerHTML = demo || state.account ? riskHistory(records, escape, { compact, managed, simulated: Boolean(demo) })
    : `<div class="action-row">${button('登录查看个人记录', { action: 'identify' })}</div>`;
  const message = document.querySelector('#risk-action-feedback');
  if (message) message.textContent = state.riskFeedback;
}

async function requestRisk(action, payload, onNotice) {
  const response = await globalThis.workstation?.userRisk(action, payload);
  if (!response) throw new Error('用户管理服务不可用。');
  if (response.error) throw new Error(response.error);
  if (response.notice) onNotice?.(response.notice);
  return response.value;
}

function renderRatingChanges(previousRating, previousUsers) {
  function update(panel, rating, member) {
    const expanded = panel.querySelector('.member-rating-evidence')?.open;
    panel.innerHTML = memberRatingPanel(rating, escape, member);
    if (expanded && panel.querySelector('.member-rating-evidence')) panel.querySelector('.member-rating-evidence').open = true;
  }
  const own = content.querySelector('#own-member-rating');
  if (own && JSON.stringify(previousRating) !== JSON.stringify(state.memberRating)) update(own, state.memberRating);
  if (state.page !== 'admin') return;
  const oldById = new Map(previousUsers.map((user) => [user.id, user]));
  const newById = new Map(state.users.map((user) => [user.id, user]));
  for (const card of content.querySelectorAll('[data-member-entry]')) {
    const member = newById.get(card.dataset.memberEntry);
    if (!member) continue;
    const line = card.querySelector('.member-tile-scores');
    const scores = memberScores(member);
    if (line.textContent !== scores) line.textContent = scores;
  }
  for (const panel of dialogContent.querySelectorAll('[data-member-rating]')) {
    const member = newById.get(panel.dataset.memberRating);
    const previous = oldById.get(panel.dataset.memberRating);
    if (member && (previous?.completed !== member.completed || previous?.failed !== member.failed ||
        JSON.stringify(previous?.memberRating) !== JSON.stringify(member.memberRating))) {
      update(panel, member.memberRating, member);
    }
  }
}

function updateRiskView(view, refreshPage = false) {
  const changed = state.account?.id !== view.user?.id;
  const previousIdentity = state.identity;
  if (changed) {
    liveChats = chatSession(view.user?.id ?? null);
    syncChatSession();
    if (liveChats.owner) void loadChatHistory(liveChats);
    state.riskFeedback = '';
    state.memberFeedback = '';
    if (dialog.open && !demo) dialog.close();
    announcement.textContent = view.user ? `已登录 ${view.user.name}` : '已退出当前身份';
  }
  const recordsChanged = JSON.stringify(state.records) !== JSON.stringify(view.records) ||
    JSON.stringify(state.managedRecords) !== JSON.stringify(view.managedRecords ?? []);
  const { memberRating: previousRating, users: previousUsers } = state;
  const memberFields = (users) => users.map(({ memberRating, completed, failed, ...fields }) => fields);
  const adminChanged = state.account?.role !== view.user?.role ||
    JSON.stringify(memberFields(previousUsers)) !== JSON.stringify(memberFields(view.users)) ||
    JSON.stringify(state.organizations) !== JSON.stringify(view.organizations ?? []);
  state.account = view.user;
  if (!demo && !['owner', 'admin'].includes(view.user?.role)) state.historyScope = 'own';
  state.memberPinRequired = Boolean(view.memberPinRequired);
  state.setupRequired = Boolean(view.setupRequired);
  state.identity = view.identity ?? previousIdentity;
  renderIdentityStatus();
  if (dialog.open && document.querySelector('#identity-options') &&
      JSON.stringify(previousIdentity) !== JSON.stringify(state.identity)) renderIdentityOptions();
  state.memberRating = view.memberRating ?? null;
  state.quizResult = view.quizResult ?? null;
  state.quickQuiz = view.quickQuiz ?? null;
  state.records = view.records;
  state.managedRecords = view.managedRecords ?? [];
  state.users = view.users;
  state.organizations = view.organizations ?? [];
  if (demo) return;
  currentGuidance();
  if (changed || refreshPage || (state.page === 'admin' && adminChanged)) renderPage();
  else {
    renderArrivalTip();
    renderRatingChanges(previousRating, previousUsers);
    if (recordsChanged) renderRiskHistory();
  }
}

let riskBusy = false;
let riskRevision = 0;
async function runRisk(action, payload, feedbackNode, origin) {
  if (demo) return;
  if (riskBusy && action !== 'logout') return;
  riskBusy = true;
  const revision = ++riskRevision;
  const accountId = state.account?.id;
  const submitter = origin.matches('button') ? origin : origin.querySelector('button[type="submit"]');
  if (submitter) submitter.disabled = true;
  try {
    if (feedbackNode) feedbackNode.textContent = '';
    if (action === 'prepare') document.querySelector('#risk-assessment')?.replaceChildren();
    let notice;
    const value = await requestRisk(action, payload, (message) => { notice = message; });
    if (revision !== riskRevision) return;
    if (action === 'prepare') {
      const region = document.querySelector('#risk-assessment');
      if (origin.isConnected && accountId === state.account?.id && region &&
          origin.elements.material.value === payload.material && origin.elements.kind.value === payload.kind) {
        region.innerHTML = assessmentForm(value, escape);
      }
      return;
    }
    if (action === 'training-start' || action === 'training-submit') {
      if (state.account?.id !== accountId || !dialog.open || !origin.isConnected) return;
      if (action === 'training-submit') state.quizResult = value;
      dialogContent.querySelector('.dialog-head').nextElementSibling.replaceWith(
        document.createRange().createContextualFragment(action === 'training-start'
          ? trainingQuiz(value, escape) : trainingResult(value, escape)),
      );
      return;
    }
    if (action === 'enroll-face' && value === null) {
      if (origin.id === 'member-confirmation') dialog.close();
      return;
    }
    const memberMessages = {
      'add-user': '成员已录入。', 'update-user': '成员资料已保存。', 'enroll-face': '人脸模板已加密保存。',
      'add-organization': '组织已新增。', 'rename-organization': '组织名称已保存。',
      'refresh-member-rating': '已处理一条本人任务。',
    };
    if (memberMessages[action]) state.memberFeedback = notice ?? memberMessages[action];
    if (dialog.open && origin.isConnected &&
        (origin.id === 'member-confirmation' || memberChanges.has(action) || ['update-profile', 'add-organization', 'login', 'camera-select', 'link', 'studio-result'].includes(action))) dialog.close();
    updateRiskView(value, true);
    if (action === 'authorize') {
      state.riskFeedback = value.records[0].canTrack ?
        '登记完成，有效期 10 分钟。在外部工具启动后，请确认并关联自己的当前任务。' :
        '登记完成，有效期 10 分钟。在 Studio 启动后请关联任务，结束后由管理员复核结果。';
      state.filter = 'all';
      go('history');
    } else if (action === 'link' || action === 'withdraw' || action === 'studio-result') {
      state.riskFeedback = {
        link: value.records.find(({ id }) => id === payload.id)?.canTrack ?
          '已关联，工作站将记录设备上报的任务结果。' : '已关联。打印结束后，请管理员现场复核结果。',
        withdraw: '已撤回登记。', 'studio-result': '已记录经管理员复核的任务结果。',
      }[action];
      renderRiskHistory();
    }
  } catch (error) {
    if (revision === riskRevision) {
      if (feedbackNode?.isConnected) feedbackNode.textContent = error.message;
      announcement.textContent = error.message;
    }
  } finally {
    if (submitter) submitter.disabled = false;
    if (revision === riskRevision) riskBusy = false;
  }
}

const memberChanges = new Set(['add-user', 'update-user', 'enroll-face']);
const demoPortraitSelection = new WeakMap();

async function chooseMemberPhotos(trigger) {
  const origin = trigger.form;
  const save = origin.querySelector('button[type="submit"]');
  const note = origin.querySelector('[data-photo-note]');
  trigger.disabled = save.disabled = true;
  try {
    const selection = await requestRisk('pick-member-photos');
    if (!selection || !origin.isConnected) return;
    origin.elements.photoToken.value = selection.token;
    note.textContent = `已选择 ${selection.count} 张照片`;
  } catch (error) { note.textContent = error.message; }
  finally { trigger.disabled = save.disabled = false; }
}

dialog.addEventListener('change', async ({ target }) => {
  if (!target.matches('[data-demo-photo]')) return;
  const origin = target.form;
  const note = origin.querySelector('[data-photo-note]');
  const save = origin.querySelector('button[type="submit"]');
  const files = [...target.files];
  demoPortraitSelection.delete(origin);
  note.textContent = '';
  if (!files.length) return;
  target.disabled = save.disabled = true;
  try {
    if (files.length > 5 || files.some(({ size }) => size > 20 * 1024 * 1024)) {
      throw new Error('请选择 1–5 张照片，每张小于 20 MB。');
    }
    const photo = await createImageBitmap(files[0]);
    const size = Math.min(photo.width, photo.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    canvas.getContext('2d').drawImage(photo, (photo.width - size) / 2, (photo.height - size) / 2, size, size, 0, 0, 128, 128);
    photo.close();
    demoPortraitSelection.set(origin, canvas.toDataURL('image/jpeg', 0.82).split(',')[1]);
    note.textContent = `已选择 ${files.length} 张照片`;
  } catch (error) {
    target.value = '';
    note.textContent = error.message;
  } finally { target.disabled = save.disabled = false; }
});

function applyDemoMemberChange(action, payload) {
  if (action === 'enroll-face') {
    const target = visibleMembers().find(({ id, active, manageable }) => id === payload.id && active && manageable);
    if (!target || !payload.avatar) throw new Error('请重新选择成员与照片。');
    demoUsers.find(({ id }) => id === target.id).avatar = payload.avatar;
    demoFeedback = '演示成员头像已更新。';
    return;
  }
  const name = payload.name.trim();
  if (!name) throw new Error('请输入显示名称。');
  const allowed = new Set(visibleOrganizations().map(({ id }) => id));
  if (payload.organizationIds.some((id) => !allowed.has(id)) ||
      (demoActor.role !== 'owner' && (!payload.organizationIds.length || (payload.role && payload.role !== 'operator')))) {
    throw new Error('成员归属或角色超出管理范围。');
  }
  const organization = action === 'add-user' ? payload.newOrganization : null;
  if (organization && (demoActor.role !== 'owner' || !['department', 'association'].includes(organization.kind) ||
    !organization.name?.trim() || demoOrganizations.some(({ name, kind }) => kind === organization.kind &&
      name.normalize('NFKC').toLowerCase() === organization.name.trim().normalize('NFKC').toLowerCase()))) {
    throw new Error('无法创建该组织，请检查名称或改选已存在的组织。');
  }
  if (payload.role === 'admin' && !payload.organizationIds.length && !organization) throw new Error('请为管理员选择部门或协会。');
  if (action === 'add-user') {
    const login = payload.login.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(login)) throw new Error('请输入 3–32 位有效账号。');
    if (demoUsers.some((user) => user.login === login)) throw new Error('该演示账号已存在。');
    const area = organization ? { id: crypto.randomUUID(), kind: organization.kind, name: organization.name.trim() } : null;
    const member = { id: crypto.randomUUID(), login, name, avatar: payload.avatar, role: payload.role ?? 'operator', operatorProfile: memberProfile(payload),
      organizationIds: area ? [...payload.organizationIds, area.id] : payload.organizationIds,
      active: true, trained: false, completed: 0, failed: 0 };
    if (area) demoOrganizations.push(area);
    demoUsers.push(member);
    demoFeedback = '演示成员已新增。';
  } else {
    const member = visibleMembers().some(({ id, manageable }) => id === payload.id && manageable)
      && demoUsers.find(({ id }) => id === payload.id);
    if (!member) throw new Error('演示成员已变化。');
    Object.assign(member, { name, role: payload.role ?? member.role, organizationIds: payload.organizationIds,
      operatorProfile: memberProfile(payload, member.operatorProfile),
      active: payload.active, trained: payload.trained });
    demoFeedback = '演示成员已保存。';
  }
}

document.addEventListener('submit', (event) => {
  const origin = event.target;
  if (origin.id === 'assistant-member-form') {
    event.preventDefault();
    void changeEnrollment('review', origin);
    return;
  }
  if (origin.id === 'assistant-enrollment-pin') {
    event.preventDefault();
    if (origin.dataset.thread === state.chat.id) void changeEnrollment('commit', origin);
    return;
  }
  if (origin.id === 'assistant-guided-reply') {
    event.preventDefault();
    const guide = state.chat.guidedForm;
    if (!guide) return;
    const answers = readGuidedAnswers(origin, guide);
    if (answers.some((answer) => !answer)) return;
    const body = guide.fields.map(({ label }, index) => `${label}：${answers[index]}`).join('\n');
    void sendChat(`补充回答\n${body}`, { guided: true });
    return;
  }
  if (origin.id === 'profile-edit') {
    event.preventDefault();
    const account = visibleAccount();
    if (origin.dataset.actor !== account?.id || origin.dataset.demo !== String(Boolean(demo))) return;
    const { nickname, email } = Object.fromEntries(new FormData(origin));
    if (demo) {
      Object.assign(account, { nickname: nickname.trim(), email: email.trim() });
      dialog.close();
      renderPage();
    } else void runRisk('update-profile', { actorId: account.id, nickname, email }, origin.querySelector('.risk-feedback'), origin);
    return;
  }
  if (origin.id === 'agent-import-form') {
    event.preventDefault();
    void commitMemberImport(origin);
    return;
  }
  if (origin.id === 'arrival-quiz') {
    event.preventDefault();
    void submitArrivalQuiz(origin);
    return;
  }
  if (origin.id === 'member-confirmation') {
    event.preventDefault();
    const change = pendingMemberChange;
    const pin = origin.elements.pin.value;
    const feedback = origin.querySelector('.risk-feedback');
    origin.elements.pin.value = '';
    if (!change || change.demo !== Boolean(demo) || change.actorId !== visibleAccount()?.id) {
      feedback.textContent = '当前身份已变化，请重新提交。';
      return;
    }
    if (demo) {
      try {
        if (pin !== 'admin') throw new Error('演示密码不正确。');
        applyDemoMemberChange(change.action, change.payload);
        refreshDemoScenes();
        dialog.close();
        renderPage();
      } catch (error) { feedback.textContent = error.message; }
    } else {
      void runRisk(change.action, { ...change.payload, actorId: change.actorId, actorPin: pin }, feedback, origin);
    }
    return;
  }
  const action = origin.dataset.riskForm;
  if (!action) return;
  event.preventDefault();
  if (riskBusy) return;
  const form = new FormData(origin);
  const payload = Object.fromEntries(form);
  if (demo && action === 'add-organization') {
    if (role() !== 'owner') return;
    const name = payload.name.trim();
    const kind = payload.kind;
    const feedback = origin.querySelector('.risk-feedback');
    if (!name || !['department', 'association'].includes(kind)) { feedback.textContent = '请选择类型并填写名称。'; return; }
    const normalized = (value) => value.normalize('NFKC').toLocaleLowerCase();
    if (demoOrganizations.some((entry) => entry.kind === kind && normalized(entry.name) === normalized(name))) {
      feedback.textContent = '同类型中已有这个组织名称。';
      return;
    }
    demoOrganizations.push({ id: crypto.randomUUID(), name, kind });
    demoFeedback = '演示组织已新增。';
    dialog.close();
    renderPage();
    return;
  }
  if (demo && ['add-user', 'enroll-face'].includes(action)) payload.avatar = demoPortraitSelection.get(origin);
  if ((action === 'add-user' && !(demo ? payload.avatar : payload.photoToken)) ||
      (demo && action === 'enroll-face' && !payload.avatar)) {
    origin.querySelector('[data-photo-note]').textContent = '请先选择用于录入的人脸照片。';
    return;
  }
  if (action === 'authorize') payload.checked = form.getAll('checked');
  if (action === 'training-submit') payload.answers = [form.get('q-0'), form.get('q-1'), form.get('q-2')];
  if (action === 'update-user') {
    payload.active = origin.elements.active.disabled || form.has('active');
    payload.trained = form.has('trained');
  }
  if (action === 'add-user' || action === 'update-user') payload.organizationIds = form.getAll('organizationIds');
  if (memberChanges.has(action) && (demo || state.memberPinRequired)) {
    pendingMemberChange = { action, payload, actorId: visibleAccount()?.id, demo: Boolean(demo) };
    showDialog('确认成员变更', memberConfirmationForm(Boolean(demo)));
    return;
  }
  origin.querySelectorAll('input[type="password"]').forEach((field) => { field.value = ''; });
  void runRisk(action, payload, origin.querySelector('.risk-feedback'), origin);
});

function filterMembers(value) {
  const term = value.trim().normalize('NFKC').toLocaleLowerCase();
  for (const group of content.querySelectorAll('.member-group')) {
    let found = false;
    for (const entry of group.querySelectorAll('[data-member-entry]')) {
      entry.hidden = !entry.dataset.search.normalize('NFKC').toLocaleLowerCase().includes(term);
      found ||= !entry.hidden;
    }
    group.querySelector('[data-member-empty]').hidden = found;
  }
}

content.addEventListener('input', (event) => {
  if (event.target.matches('[data-member-search]')) filterMembers(event.target.value);
  if (event.target.form?.dataset.riskForm === 'prepare') document.querySelector('#risk-assessment')?.replaceChildren();
  if (event.target.form?.id === 'assistant-member-form' && state.chat.enrollment && !state.chat.enrollment.busy) {
    state.chat.enrollment.fields = enrollmentFields(event.target.form);
  }
  if (event.target.form?.id === 'assistant-guided-reply' && state.chat.guidedForm) {
    state.chat.guidedForm.answers = readGuidedAnswers(event.target.form, state.chat.guidedForm);
  }
  if (event.target.id !== 'chat-input') return;
  state.chat.draft = event.target.value;
  state.chat.feedback = '';
  syncChatComposer();
});

content.addEventListener('keydown', (event) => {
  if (event.target.id === 'chat-input' && event.key === 'Enter' && !event.shiftKey &&
      !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    event.target.form.requestSubmit();
  }
});

content.addEventListener('submit', (event) => {
  if (event.target.id !== 'chat-form') return;
  event.preventDefault();
  void sendChat(state.chat.draft.trim());
});

const isPhoto = ({ kind }) => kind === 'image';

function chooseChatFiles(photos = false) {
  const input = document.querySelector('#chat-file-input');
  if (!input) return;
  input.accept = photos ? '.jpg,.jpeg,.png,.webp' : acceptedChatFiles;
  input.dataset.faces = String(photos);
  input.click();
}

async function stageChatFiles(files, faces = false) {
  const { chat } = state;
  const session = chats;
  if (!files.length || chat.pending || chat.attaching || chat.enrollment?.busy) return;
  const capacity = faces ? 5 : 5 - chat.files.length;
  if (files.length > capacity) {
    chat.feedback = '每次最多添加 5 个附件，可以先移除不需要的项。';
    syncChatComposer();
    return;
  }
  chat.attaching = true;
  chat.feedback = '正在添加附件…';
  syncChatComposer();
  let selected;
  try {
    const result = await globalThis.workstation.stageChatFiles(chat.id, files);
    if (result.error) throw new Error(result.error);
    const items = await Promise.all(result.attachments.map(async ({ index, ...item }) => {
      if (!isPhoto(item)) return item;
      const file = files[index];
      try { return { ...item, file, preview: await localImagePreview(file) }; }
      catch { return { ...item, file }; }
    }));
    if (session !== chats) return;
    if (faces && items.some((item) => !isPhoto(item) || !item.preview)) {
      chat.feedback = '录入人脸请使用可打开的 JPG、PNG 或 WebP 图片。';
    } else if ((faces || (chat.enrollment?.step === 'collect' && items.every(isPhoto))) && items.length) selected = items;
    else chat.files.push(...items);
    if (!chat.feedback.includes('人脸')) chat.feedback = result.errors.join('\n');
  } catch (error) { chat.feedback = error.message; }
  finally {
    chat.attaching = false;
    if (session === chats && chat === state.chat) renderChat();
  }
  if (selected && session === chats && chat === state.chat) void changeEnrollment('photos', null, { photos: selected });
}

content.addEventListener('change', ({ target }) => {
  if (target.id !== 'chat-file-input') return;
  const files = [...target.files];
  target.value = '';
  void stageChatFiles(files, target.dataset.faces === 'true');
});

const isFileDrag = (event) => event.dataTransfer?.types.includes('Files');
content.addEventListener('dragover', (event) => {
  if (!isFileDrag(event)) return;
  const card = event.target.closest('.chat-card');
  if (!card) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  card.classList.add('accepting-drop');
});
content.addEventListener('dragleave', (event) => {
  const card = event.target.closest('.chat-card');
  if (card && (!event.relatedTarget || !card.contains(event.relatedTarget))) card.classList.remove('accepting-drop');
});
window.addEventListener('dragover', (event) => { if (isFileDrag(event)) event.preventDefault(); });
window.addEventListener('drop', (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  const card = event.target.closest('.chat-card');
  document.querySelector('.accepting-drop')?.classList.remove('accepting-drop');
  if (card) void stageChatFiles([...event.dataTransfer.files]);
});

async function sendChat(text, { guided = false } = {}) {
  const { chat } = state;
  const session = chats;
  const attachmentBatch = guided ? [] : [...chat.files];
  if ((!text && !attachmentBatch.length) || chat.pending || chat.loading || chat.loadFailed || chat.attaching || chat.enrollment?.busy) return;
  const photos = attachmentBatch.filter(isPhoto);
  if (canOpenAdmin() && !guided && photos.length && (chat.enrollment?.step === 'collect' || (!text && photos.length === attachmentBatch.length))) {
    return changeEnrollment('photos', null, { photos, text });
  }
  if (canOpenAdmin() && !guided && !attachmentBatch.length) {
    if (chat.enrollment?.step === 'collect') return changeEnrollment('details', null, { text });
  }
  text ||= photos.length ? '请查看这些图片。' : '请阅读并概括附件。';

  const message = { role: 'user', content: text, ...(attachmentBatch.length && { attachments: attachmentBatch }) };
  const enrollmentDetails = !demo && chat.enrollment?.step === 'collect' && !guided && !attachmentBatch.length;
  const id = crypto.randomUUID();
  chat.requestId = id;
  chat.pending = true;
  chat.inFlight = { message, draft: guided ? '' : chat.draft, files: attachmentBatch };
  if (!guided) { chat.draft = ''; chat.files = []; }
  session.opened.set(chat.id, chat);
  if (!session.history.has(chat.id)) {
    session.history.set(chat.id, { id: chat.id, title: text.replace(/\s+/g, ' ').slice(0, 48), updated: Date.now() });
  }
  chat.feedback = '';
  renderChat();

  try {
    const replay = state.printerReplay;
    const local = (guided || enrollmentDetails || attachmentBatch.length) ? null : replay && asksPrinterStatus(text) ? { reply: printerStatusReply(replay.status, { replay: true }) } :
      demo ? virtualCameraReply(text, {
        actor: demoActor, members: canOpenAdmin() ? visibleMembers() : [],
        organizations: canOpenAdmin() ? visibleOrganizations() : [], printer: state.printer,
      }) : null;
    const answer = local ?? await sendAssistantMessage([...chat.messages.filter(({ localOnly }) => !localOnly).slice(-8), message],
      { id, threadId: chat.id, publicOnly: Boolean(demo), enrollmentDetails, guided, attachmentIds: attachmentBatch.map(({ id }) => id) });
    if (session !== chats || chat.requestId !== id) return;
    if (answer?.cancelled) { restoreChatDraft(chat); return; }
    if (answer === null) {
      restoreChatDraft(chat);
      chat.feedback = 'AI 尚未接入，草稿已保留。';
    } else {
      if (answer.importDraft) chat.importDraft = answer.importDraft;
      if (answer.enrollment) {
        updateEnrollment(chat, answer);
        if (answer.enrollment.photoCount && photos.length === attachmentBatch.length && photos.length) chat.enrollment.attachments = photos;
        if (demo && canOpenAdmin()) {
          const plan = await globalThis.workstation.reviewVirtualEnrollment({ action: 'details', text, view: { user: { role: role() }, organizations: visibleOrganizations(), users: visibleMembers().map(({ login }) => ({ login })) } });
          if (session !== chats || chat.requestId !== id) return;
          if (plan.prefill) Object.assign(chat.enrollment.fields, plan.prefill);
        }
      }
      chat.guidedForm = answer.guidedForm ?? null;
      chat.inFlight = null;
      const reply = answer.notice ? `${answer.reply}\n\n${answer.notice}`.slice(0, 4000) : answer.reply;
      if (local || answer.enrollment) message.localOnly = true;
      await recordChat(session, chat, [message, {
        role: 'assistant', content: reply, localOnly: Boolean(local || answer.enrollment), demoAudit: Boolean(answer.audit),
      }]);
    }
  } catch (error) {
    if (chat.requestId === id) {
      restoreChatDraft(chat);
      chat.feedback = error.message === 'Empty assistant response' ? '助手没有返回内容，草稿已保留。' : error.message;
    }
  } finally {
    if (chat.requestId === id) {
      chat.requestId = null;
      chat.pending = false;
      chat.inFlight = null;
      chat.progress = null;
      if (state.chat === chat) renderChat();
    }
  }
}

document.addEventListener('click', (event) => {
  const target = event.target.closest('button');
  if (!target) return;
  const taskId = target.dataset.historyLink;
  if (taskId && demo && canOpenAdmin() && demoTaskRecords(demoActor, demoUsers, { managed: true }).some(({ id }) => id === taskId)) {
    state.historyScope = 'team';
    state.filter = 'all';
    go('history');
    const row = document.querySelector(`[data-history-task="${CSS.escape(taskId)}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const { page, action, filter, scope, riskAction, riskId } = target.dataset;
  if (page) go(page);
  if (action === 'member-add') showMemberEditor({ organizationId: target.dataset.organization });
  if (action === 'member-open') showMemberEditor({ id: target.dataset.memberEntry });
  if (action === 'demo-enroll-face' && demo && canOpenAdmin() &&
      visibleMembers().some(({ id, manageable, active }) => id === target.dataset.id && manageable && active)) {
    showDialog('重新录入人脸 · 演示', demoFaceForm(target.dataset.id, escape));
  }
  if (action === 'organization-add' && role() === 'owner') showDialog('新增部门／协会', organizationForm());
  if (action === 'pick-member-photos') void chooseMemberPhotos(target);
  if (action === 'identify') showIdentity();
  if (action === 'profile-edit') showProfileEditor();
  if (action === 'profile-demo-camera') document.querySelector('#demo-launcher').click();
  if (scope && canOpenAdmin() && state.page === 'history') {
    state.historyScope = scope;
    renderPage();
  }
  if (action === 'chat-new') void openChat();
  if (action === 'chat-open') void openChat(target.dataset.thread);
  if (action === 'chat-model-settings') document.querySelector('#settings-launcher').click();
  if (action === 'chat-stop') {
    cancelChatTurn(state.chat);
    state.chat.feedback = '已停止，草稿已保留。';
    renderChat();
  }
  if (action === 'chat-suggestion') {
    const input = document.querySelector('#chat-input');
    if (input && !input.readOnly) {
      state.chat.draft = target.dataset.prompt;
      input.value = state.chat.draft;
      syncChatComposer();
      input.focus();
    }
  }
  if (action === 'agent-review-import') showMemberImport();
  if (action === 'assistant-start-enrollment') void changeEnrollment('start', target);
  if (action === 'assistant-attach-member') chooseChatFiles(true);
  if (action === 'chat-attach') chooseChatFiles();
  if (action === 'chat-use-member-photos') void changeEnrollment('photos', null, { photos: state.chat.files.filter(isPhoto), text: state.chat.draft.trim() });
  if (action === 'chat-remove-file' && !state.chat.pending) {
    state.chat.files = state.chat.files.filter(({ id }) => id !== target.dataset.file);
    renderChat();
  }
  if (action === 'chat-draft-gallery') chatGallery.open(state.chat.files, target);
  if (action === 'chat-pending-gallery') chatGallery.open((state.chat.inFlight?.message ?? state.chat.enrollmentRequest)?.attachments ?? [], target);
  if (action === 'chat-enrollment-gallery') chatGallery.open(state.chat.enrollment?.attachments ?? [], target);
  if (action === 'chat-message-gallery') chatGallery.open(state.chat.messages[Number(target.dataset.messageIndex)]?.attachments ?? [], target);
  if (action === 'assistant-edit-enrollment') void changeEnrollment('edit', target);
  if (action === 'assistant-dismiss-enrollment') void changeEnrollment('dismiss', target);
  if (action === 'assistant-confirm-enrollment') showEnrollmentConfirmation();
  if (action === 'assistant-dismiss-guidance') { state.chat.guidedForm = null; renderChat(); }
  if (['agent-list-members', 'agent-list-organizations', 'agent-import-members', 'agent-demo-audit'].includes(action)) {
    const input = document.querySelector('#chat-input');
    if (!input || state.chat.pending) return;
    input.value = {
      'agent-list-members': '查询成员名单', 'agent-list-organizations': '查询部门与协会',
      'agent-import-members': '批量导入成员：\n',
      'agent-demo-audit': '最近谁违规使用打印机？',
    }[action];
    state.chat.draft = input.value;
    syncChatComposer();
    if (action === 'agent-import-members') {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    } else input.form.requestSubmit();
  }
  if (action === 'arrival-quiz') showArrivalQuiz();
  if (action === 'arrival-quiz-next' && arrival.flow?.nextResult) {
    const flow = arrival.flow;
    renderQuizFlow(flow, flow.nextResult);
    dialogContent.querySelector('#arrival-quiz input')?.focus();
  }
  if (action === 'arrival-retraining-start') showArrivalQuiz(true);
  if (action === 'manual-login') showDialog(state.setupRequired ? '设置最高管理员' : '手动登录', loginForm(state.setupRequired));
  if (action === 'camera-select') {
    const candidate = state.identity.candidates.find(({ id }) => id === target.dataset.candidate);
    if (candidate) void runRisk('camera-select', { id: candidate.id }, null, target);
  }
  if (action === 'demo-select' && demo?.stage === 'multiple') {
    demoActor = demoCompanions().find(({ id }) => id === target.dataset.candidate) ?? null;
    syncChatSession();
    dialog.close();
    renderDemoIdentity();
  }
  if (action === 'training-open') showDialog('安全培训与考试', trainingIntro(state.quizResult));
  if (action === 'close') dialog.close();
  if (action === 'toggle-bambu-robot') {
    if (target.getAttribute('aria-expanded') === 'true') {
      void globalThis.workstation.hideBambuRobot();
    } else {
      void globalThis.workstation.openBambuRobot('direct').then(({ ok }) => {
        const feedback = document.querySelector('#bambu-robot-feedback');
        feedback.hidden = ok;
        feedback.textContent = ok ? '' : '无法加载拓竹官网，请收起后重试。';
      });
    }
  }
  if (action === 'hide-bambu-robot') {
    void globalThis.workstation.hideBambuRobot();
    document.querySelector('#bambu-robot-launcher').focus();
  }
  if (action === 'logout') void runRisk('logout', {}, null, target);
  if (action === 'retry-camera' && ['error', 'reconnecting'].includes(state.camera.state)) void connectCamera();
  if (riskAction === 'withdraw') void runRisk('withdraw', { id: riskId }, document.querySelector('#risk-action-feedback'), target);
  if (riskAction === 'studio-result') showDialog('复核 Studio 打印结果', studioResultForm(riskId, escape));
  if (riskAction === 'link') {
    const job = state.printer.currentJob;
    const record = state.records.find(({ id }) => id === riskId);
    if (!record || !job || !(record.canTrack ? job.id : job.name) || !['preparing', 'printing', 'paused'].includes(job.status)) {
      state.riskFeedback = '等待当前设备上报正在进行的任务及可识别的任务信息，再关联。';
      document.querySelector('#risk-action-feedback').textContent = state.riskFeedback;
      return;
    }
    showDialog('确认任务归属', `<p class="dialog-note">请确认当前设备任务「${escape(job.name || job.id)}」是你刚提交的任务。</p>
      <form class="risk-form" data-risk-form="link">
        <input type="hidden" name="id" value="${escape(riskId)}">
        <input type="hidden" name="jobId" value="${escape(job.id ?? '')}">
        <input type="hidden" name="jobName" value="${escape(job.name?.slice(0, 160) ?? '')}">
        <button class="button primary" type="submit">确认关联</button><p class="risk-feedback" role="status"></p>
      </form>`);
  }
  if (filter) {
    state.filter = filter;
    content.querySelectorAll('[data-filter]').forEach((item) => {
      item.setAttribute('aria-pressed', String(item.dataset.filter === filter));
    });
    renderRiskHistory();
  }
});

const robotLauncher = document.querySelector('#bambu-robot-launcher');
function updateAssistantModel(settings) {
  state.assistantModel = settings?.base && settings.model ? settings.model : '';
  renderChatHistory();
}
mountSettings(globalThis.workstation, showDialog, updateAssistantModel);
void globalThis.workstation?.getSettings().then(updateAssistantModel).catch(() => {});
globalThis.workstation?.onAssistantProgress?.(({ id, phase, text }) => {
  if (state.chat.requestId !== id) return;
  if (typeof text !== 'string' && state.chat.progress?.phase === phase) return;
  state.chat.progress = { phase, text };
  renderChatProgress(state.chat);
});
robotLauncher.hidden = demoEdition || !globalThis.workstation?.openBambuRobot;
globalThis.workstation?.onBambuRobotVisibility((mode) => {
  document.querySelector('#bambu-robot-panel').hidden = !mode;
  document.querySelector('#bambu-robot-title').textContent = mode === 'consult' ? '拓竹官网 · 工作站咨询' : '拓竹官网聊天';
  document.querySelector('#bambu-robot-feedback').hidden = true;
  robotLauncher.setAttribute('aria-expanded', String(Boolean(mode)));
});
renderPage();
globalThis.workstation?.getVersion().then((version) => {
  document.querySelector('#version').textContent = `v${version}${demoEdition ? ' · 演示' : ''}`;
}).catch(console.error);

let pageActive = true;
let printerTimer;
let printerRevision = 0;
let cameraRequest;

async function refreshPrinter() {
  const workstation = globalThis.workstation;
  const revision = printerRevision;
  let snapshot;
  try {
    snapshot = workstation?.getPrinterStatus
      ? await workstation.getPrinterStatus()
      : { connection: 'unconfigured' };
  } catch {
    snapshot = { connection: 'offline' };
  }
  if (!pageActive || revision !== printerRevision) return;
  state.printer = snapshot;
  renderPrinter();
  if (workstation?.getPrinterStatus) {
    printerTimer = setTimeout(refreshPrinter, snapshot.source === 'bambu-studio' ? 4000 : 2000);
  }
}

async function connectCamera() {
  cameraRequest?.abort();
  const request = new AbortController();
  cameraRequest = request;
  state.camera = { state: 'loading' };
  renderCamera();
  try {
    const camera = await openPrinterCamera((cameraState, reason) => {
      if (!pageActive || request.signal.aborted) return;
      state.camera.state = cameraState;
      state.camera.reason = reason;
      renderCamera();
    }, request.signal);
    if (request.signal.aborted) {
      camera.release?.();
      return;
    }
    state.camera = camera;
  } catch (error) {
    if (request.signal.aborted) return;
    state.camera = { state: 'error', reason: error.message };
  }
  renderCamera();
}

async function changePrinter(config) {
  cameraRequest?.abort();
  clearTimeout(printerTimer);
  printerRevision++;
  try {
    return await globalThis.workstation.connectPrinter(config);
  } finally {
    if (pageActive) {
      void refreshPrinter();
      void connectCamera();
    }
  }
}

window.addEventListener('pagehide', () => {
  pageActive = false;
  clearTimeout(printerTimer);
  clearTimeout(identityRefreshTimer);
  cameraRequest?.abort();
}, { once: true });
let identityRefreshTimer;
async function refreshIdentity() {
  const revision = riskRevision;
  if (!riskBusy && globalThis.workstation) {
    try {
      const view = await requestRisk('view');
      if (pageActive && !riskBusy && riskRevision === revision) updateRiskView(view);
    } catch { /* Identity remains unavailable until the local service responds. */ }
  }
  if (pageActive) identityRefreshTimer = setTimeout(refreshIdentity, 850);
}
if (demoEdition) {
  state.camera = { state: 'disconnected' };
  state.printer = { connection: 'unconfigured' };
  renderPage();
} else {
  void refreshIdentity();
  void refreshPrinter();
  void connectCamera();
}
