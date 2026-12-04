import { currentJob, history, accounts, roles } from './demo.mjs';
import { openPrinterCamera } from './camera.mjs';
import { isAssistantAvailable, sendAssistantMessage } from './assistant.mjs';
import { icon } from './icons.mjs';

const titles = { overview: '运行总览', history: '任务历史', identity: '用户状态', admin: '管理中心' };
const statusLabels = { completed: '已完成', cancelled: '已取消' };
const filters = { all: '全部任务', completed: '已完成', cancelled: '已取消' };
const newChat = () => ({ messages: [], draft: '', pending: false, feedback: '' });
const state = { page: 'overview', filter: 'all', account: null, camera: { state: 'loading' }, chat: newChat() };
const content = document.querySelector('#content');
const dialog = document.querySelector('#dialog');
const dialogContent = document.querySelector('#dialog-content');
const announcement = document.querySelector('#announcement');
const nav = [...document.querySelectorAll('nav [data-page]')];
const role = () => state.account?.role ?? 'guest';
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

document.querySelectorAll('[data-icon]').forEach((element) => {
  element.innerHTML = icon(element.dataset.icon);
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
    ${cardHeader('打印机实时画面', '<div class="camera-meta"><span class="camera-source">PRINTER-01</span><span id="camera-status"></span></div>')}
    <div class="camera-frame" id="camera-frame"></div>
  </section>`;
}

function renderCamera() {
  const frame = document.querySelector('#camera-frame');
  if (!frame) return;

  const camera = state.camera;
  const labels = { loading: '正在连接', disconnected: '未接入', error: '连接失败', ready: '实时画面' };
  document.querySelector('#camera-status').innerHTML = badge(labels[camera.state], camera.state === 'ready' ? 'green' : 'neutral');
  if (camera.state === 'ready') {
    frame.innerHTML = '<video autoplay muted playsinline controls aria-label="打印机实时画面"></video>';
    frame.firstElementChild.srcObject = camera.stream;
    return;
  }
  frame.innerHTML = `<p class="camera-empty">${camera.state === 'disconnected' ? '等待摄像头画面' : labels[camera.state]}</p>`;
}

function currentJobCard() {
  const job = currentJob;
  return `<section class="card job-card">
    ${cardHeader('当前任务', badge('打印中', 'green'))}
    <div class="job-name"><strong>${job.name}</strong><span>${job.id} <i>·</i> ${job.material}</span></div>
    <div class="progress-label"><span>打印进度</span><strong>${job.progress}<small>%</small></strong></div>
    <progress value="${job.progress}" max="100" aria-label="打印进度">${job.progress}%</progress>
    <dl class="metrics"><div><dt>已打印层数</dt><dd>${job.layer} <small>/ ${job.totalLayers} 层</small></dd></div><div><dt>预计剩余</dt><dd>${job.remaining}</dd></div></dl>
  </section>`;
}

function userCard(showDetails = false) {
  const name = state.account?.name ?? '等待身份识别';
  return `<section class="card user-card">
    ${cardHeader('当前用户', badge(state.account ? '演示会话' : '未识别', state.account ? 'green' : 'neutral'))}
    <div class="user-row"><span class="user-icon">${icon('user')}</span><div><strong>${name}</strong><small>${roles[role()].label}权限</small></div>
    ${showDetails ? `<button type="button" class="icon-button" data-page="identity" aria-label="打开用户状态">${icon('chevron')}</button>` : ''}</div>
  </section>`;
}

function taskTable(jobs, { compact = false } = {}) {
  if (!jobs.length) return '<p class="empty-list">当前筛选条件下没有任务。</p>';
  return `<div class="table-wrap"><table aria-label="打印任务">
    <thead><tr><th scope="col">任务名称</th>${compact ? '' : '<th scope="col">使用人</th>'}<th scope="col">结束时间</th>
      ${compact ? '' : '<th scope="col">用时</th>'}<th scope="col">状态</th></tr></thead>
    <tbody>${jobs.map((job) => `<tr><td><button type="button" class="task-link" data-job="${job.id}">${job.name}<small>${job.id}</small></button></td>
      ${compact ? '' : `<td>${job.user}</td>`}<td>${job.time}</td>${compact ? '' : `<td>${job.duration}</td>`}
      <td>${badge(statusLabels[job.status], job.status === 'completed' ? 'green' : 'amber')}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

function chatCard() {
  return `<section class="card chat-card">
    ${cardHeader('AI 助手', isAssistantAvailable() ? '' : badge('未接入'))}
    <div class="chat-log" id="chat-log" role="log" aria-label="AI 对话" tabindex="0"></div>
    <p class="chat-feedback" id="chat-feedback" role="status"></p>
    <form class="chat-form" id="chat-form">
      <label class="visually-hidden" for="chat-input">发给 AI 助手的消息</label>
      <textarea id="chat-input" maxlength="4000" rows="2" placeholder="输入消息…"></textarea>
      <button class="button primary" type="submit" id="chat-send">发送</button>
    </form>
  </section>`;
}

function syncChatComposer() {
  const input = document.querySelector('#chat-input');
  if (!input) return;

  const { chat } = state;
  const send = document.querySelector('#chat-send');
  input.readOnly = chat.pending;
  send.textContent = chat.pending ? '发送中' : '发送';
  send.disabled = !chat.draft.trim() || chat.pending;

  const feedback = document.querySelector('#chat-feedback');
  if (feedback.textContent !== chat.feedback) feedback.textContent = chat.feedback;
}

function renderChat() {
  const log = document.querySelector('#chat-log');
  if (!log) return;

  const { chat } = state;
  const messages = chat.messages.map(({ role, content }) => {
    const message = document.createElement('p');
    message.className = `chat-message ${role}`;
    const sender = document.createElement('span');
    sender.className = 'visually-hidden';
    sender.textContent = role === 'assistant' ? 'AI 助手：' : '你：';
    message.append(sender, content);
    return message;
  });
  log.replaceChildren(...messages);
  log.scrollTop = log.scrollHeight;
  document.querySelector('#chat-input').value = chat.draft;
  syncChatComposer();
}

function overviewPage() {
  return `<div class="dashboard overview-upper">${cameraCard()}
    <div class="overview-current">${currentJobCard()}${userCard(true)}</div>
  </div>
  <div class="dashboard overview-lower"><section class="card history-card">
    ${cardHeader('最近任务', button('查看全部', { page: 'history', glyph: 'arrow' }))}
    ${taskTable(history.slice(0, 3), { compact: true })}</section>${chatCard()}</div>`;
}

function historyPage() {
  return `<section class="card history-card">${cardHeader('打印记录')}
    <div class="filters" role="group" aria-label="按任务状态筛选">${Object.entries(filters).map(([value, label]) =>
      `<button type="button" class="filter" data-filter="${value}" aria-pressed="${state.filter === value}">${label}</button>`
    ).join('')}</div>
    <div id="history-results">${taskTable(filteredJobs())}</div></section>`;
}

function filteredJobs() {
  return history.filter((job) => state.filter === 'all' || job.status === state.filter);
}

function identityPage() {
  const access = roles[role()];
  return `<div class="detail-grid">${userCard()}<section class="card detail-card">
      ${cardHeader('访问权限', badge(access.label, 'blue'))}
      <ul class="permission-list">${access.permissions.map((permission) => `<li>${permission}</li>`).join('')}</ul>
    </section></div>
    <section class="card identity-panel">${cardHeader('现场身份识别', badge('未接入'))}
      <p>身份识别服务接入前，可以切换演示身份来验证界面权限。</p>
      <div class="action-row">${button(state.account ? '切换演示身份' : '选择演示身份', { action: 'identify', primary: true })}
      ${state.account ? button('退出当前身份', { action: 'logout' }) : ''}</div>
    </section>`;
}

function adminPage() {
  if (role() !== 'admin') {
    return `<section class="card locked"><span class="user-icon">${icon('lock')}</span><h2>需要管理员权限</h2>
      <p>请切换到管理员身份。</p>${button('识别身份', { action: 'identify', glyph: 'scan', primary: true })}</section>`;
  }
  return `<div class="detail-grid"><section class="card detail-card">
      ${cardHeader('用户管理')}
      <ul class="admin-list">${accounts.map((account) => `<li><div><strong>${account.name}</strong><small>${roles[account.role].label}</small></div>
      ${badge(account.active ? '已启用' : '已停用', account.active ? 'green' : 'neutral')}</li>`).join('')}</ul></section>
      <section class="card detail-card">${cardHeader('设备接入')}
      <ul class="admin-list"><li><strong>打印机状态</strong>${badge('演示数据')}</li>
      <li><strong>打印机摄像头</strong>${badge(state.camera.state === 'ready' ? '已接入' : '未接入', state.camera.state === 'ready' ? 'green' : 'neutral')}</li>
      <li><strong>现场身份识别</strong>${badge('未接入')}</li></ul>
      </section></div>`;
}

const pages = { overview: overviewPage, history: historyPage, identity: identityPage, admin: adminPage };

function renderPage() {
  const { page } = state;
  document.querySelector('#page-title').textContent = titles[page];
  document.querySelector('#top-identity-label').textContent = state.account ? state.account.name : '识别身份';
  document.querySelector('#admin-lock').hidden = role() === 'admin';
  nav.forEach((item) => {
    if (item.dataset.page === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  content.innerHTML = pages[page]();
  renderCamera();
  renderChat();
}

function go(page) {
  state.page = page;
  renderPage();
  document.querySelector('#workspace').scrollTop = 0;
  content.focus({ preventScroll: true });
}

function showDialog(title, body) {
  dialogContent.innerHTML = `<header class="dialog-head"><h2 id="dialog-title">${title}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="关闭">${icon('close')}</button></header>${body}`;
  dialog.showModal();
}

function showIdentity() {
  const options = accounts.filter((account) => account.active).map((account) =>
    `<button type="button" class="identity-option" data-role="${account.role}">
      <span class="user-icon">${icon(account.role === 'admin' ? 'shield' : 'user')}</span>
      <span><strong>${account.name}</strong><small>${roles[account.role].label}</small></span>${icon('chevron')}
    </button>`).join('');
  showDialog('识别身份', `<p class="dialog-note">身份识别服务未接入。选择一个演示身份进入工作站。</p>
    <div class="identity-options">${options}</div>
    ${state.account ? `<div class="dialog-footer">${button('退出当前身份', { action: 'logout' })}</div>` : ''}`);
}

function showJob(job) {
  const details = [['任务编号', job.id], ['使用人', job.user], ['结束时间', job.time], ['用时', job.duration], ['状态', statusLabels[job.status]]];
  showDialog(escape(job.name), `<dl class="job-details">${details.map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`
  ).join('')}</dl>`);
}

function setAccount(account) {
  if (state.account !== account) state.chat = newChat();
  state.account = account;
  if (dialog.open) dialog.close();
  renderPage();
  content.focus({ preventScroll: true });
  announcement.textContent = account ? `当前身份已切换为${account.name}` : '已退出当前身份';
}

content.addEventListener('input', (event) => {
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

content.addEventListener('submit', async (event) => {
  if (event.target.id !== 'chat-form') return;
  event.preventDefault();
  const { chat } = state;
  const text = chat.draft.trim();
  if (!text || chat.pending) return;

  const message = { role: 'user', content: text };
  chat.pending = true;
  chat.feedback = '';
  syncChatComposer();

  try {
    const reply = await sendAssistantMessage([...chat.messages, message]);
    if (reply === null) {
      chat.feedback = 'AI 尚未接入，草稿已保留。';
    } else {
      chat.messages.push(message, { role: 'assistant', content: reply });
      chat.draft = '';
    }
  } catch {
    chat.feedback = '发送失败，可以重试。';
  } finally {
    chat.pending = false;
    if (state.chat === chat) renderChat();
  }
});

document.addEventListener('click', (event) => {
  const target = event.target.closest('button');
  if (!target) return;
  const { page, action, filter, job, role: requestedRole } = target.dataset;
  if (page) go(page);
  if (action === 'identify') showIdentity();
  if (action === 'close') dialog.close();
  if (action === 'logout') setAccount(null);
  if (requestedRole) {
    const account = accounts.find((item) => item.active && item.role === requestedRole);
    if (account) setAccount(account);
  }
  if (filter) {
    state.filter = filter;
    content.querySelectorAll('[data-filter]').forEach((item) => {
      item.setAttribute('aria-pressed', String(item.dataset.filter === filter));
    });
    const jobs = filteredJobs();
    content.querySelector('#history-results').innerHTML = taskTable(jobs);
    announcement.textContent = `找到 ${jobs.length} 条任务`;
  }
  if (job) {
    const record = history.find((item) => item.id === job);
    if (record) showJob(record);
  }
});

renderPage();
globalThis.workstation?.getVersion().then((version) => {
  document.querySelector('#version').textContent = `v${version}`;
}).catch(console.error);

let cameraActive = true;
openPrinterCamera().then((camera) => {
  if (!cameraActive) {
    camera.release?.();
    return;
  }
  state.camera = camera;
  renderCamera();
  if (state.page === 'admin' && role() === 'admin') renderPage();
}).catch(() => {
  state.camera = { state: 'error' };
  renderCamera();
});
window.addEventListener('pagehide', () => {
  cameraActive = false;
  state.camera.release?.();
}, { once: true });
