import * as electron from 'electron';
import { setTimeout as delay } from 'node:timers/promises';

const robotURL = 'https://support.bambulab.cn/liveChat/?from=5';
const { BrowserView, shell, WebContentsView } = electron;
const robotOrigin = new URL(robotURL).origin;

function isRobotPage(url) {
  const page = new URL(url);
  return page.origin === robotOrigin && /^\/liveChat\/?$/.test(page.pathname);
}

// Runs in the isolated world of the support page. Prefixes omit build hashes.
function inspectPage(action, text) {
  const visible = (element) => element && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible';
  const find = (selector) => [...document.querySelectorAll(selector)].find(visible);
  const input = find('textarea[class*="ChatInput_textInput__"], textarea[class*="ChatInput_inputField__"], [class*="ChatInput_inputField__"] textarea, [class*="ChatInput_mobileInputContainer__"] textarea');
  const send = find('img[alt="send"][class*="ChatInput_sendButton__"], button[class*="ChatInput_sendBtn__"]');
  const stop = find('[class*="ChatInput_stopButton__"]');
  const list = find('[class*="Chat_chatMessages__"]');
  const replies = [...(list?.querySelectorAll('[class*="MessageItem_robotMessage__"]') ?? [])].map((row) => {
    const content = row.querySelector('[class*="MessageItem_messageContent__"][data-message-type]');
    return {
      text: content?.innerText.trim() ?? '',
      typing: Boolean(row.querySelector('[class*="MessageItem_typingAnimation__"], [class*="MessageItem_loading__"]')),
    };
  });
  const blocked = Boolean(find('[role="dialog"][aria-modal="true"], .ant-modal-wrap'));
  const ready = Boolean(list && input && !input.disabled && !input.readOnly && !blocked && !stop);

  if (action === 'fill' && ready && !input.value) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  if (action === 'send' && ready && input.value === text && send) {
    send.click();
    return true;
  }
  if (action === 'inspect') return { ready, busy: Boolean(stop), draft: input?.value ?? '', replies };
  return false;
}

export function createBambuRobot(window, partition, onVisibility) {
  let view;
  let opening;
  let visible = false;
  let pending = false;

  function resize() {
    if (!view || window.isDestroyed()) return;
    const [width, height] = window.getContentSize();
    const panelWidth = Math.min(440, width - 32);
    const panelHeight = Math.min(620, height - 96);
    view.setBounds({ x: width - panelWidth - 16, y: height - panelHeight - 76 + 44, width: panelWidth, height: panelHeight - 44 });
  }

  function show() {
    if (visible) return;
    if (WebContentsView) window.contentView.addChildView(view);
    else window.addBrowserView(view);
    visible = true;
    resize();
    onVisibility(true);
  }

  function hide() {
    if (!visible) return;
    if (!window.isDestroyed()) {
      if (WebContentsView) window.contentView.removeChildView(view);
      else window.removeBrowserView(view);
    }
    visible = false;
    onVisibility(false);
  }

  async function open(reveal = true) {
    if (!view) {
      const View = WebContentsView ?? BrowserView;
      view = new View({
        webPreferences: {
          partition,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      const { webContents } = view;
      webContents.setWindowOpenHandler(({ url }) => {
        const link = new URL(url);
        if (link.protocol === 'https:' && /(^|\.)bambulab\.(cn|com)$/.test(link.hostname)) {
          void shell.openExternal(link.href).catch(console.error);
        }
        return { action: 'deny' };
      });
      const restrictNavigation = (event) => {
        if (event.isMainFrame && !isRobotPage(event.url)) event.preventDefault();
      };
      if (WebContentsView) {
        webContents.on('will-frame-navigate', restrictNavigation);
        webContents.on('will-redirect', restrictNavigation);
      } else {
        webContents.on('will-navigate', (event, url) => {
          if (!isRobotPage(url)) event.preventDefault();
        });
        webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
          if (isMainFrame && !isRobotPage(url)) event.preventDefault();
        });
      }
      webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      webContents.session.setPermissionCheckHandler(() => false);
      resize();
    }
    if (reveal) show();
    const { webContents } = view;
    if (!opening && !isRobotPage(webContents.getURL() || 'about:blank')) {
      opening = webContents.loadURL(robotURL).finally(() => { opening = undefined; });
    }
    await opening;
  }

  async function inspect(action = 'inspect', text = '') {
    const contents = view?.webContents;
    if (!contents || contents.isDestroyed() || !isRobotPage(contents.getURL() || 'about:blank')) {
      throw new Error('拓竹官网聊天已关闭，请重新打开。');
    }
    return contents.executeJavaScriptInIsolatedWorld(1001, [{
      code: `(${inspectPage})(${JSON.stringify(action)}, ${JSON.stringify(text)})`,
    }]);
  }

  async function ask(text, signal) {
    signal?.throwIfAborted();
    if (pending) throw new Error('拓竹助手正在处理上一条消息。');
    pending = true;
    let submitted = false;
    try {
      await open(false);
      signal?.throwIfAborted();
      let before = await inspect();
      for (let attempt = 0; !before.ready && !before.busy && attempt < 5; attempt++) {
        await delay(300, undefined, { signal });
        before = await inspect();
      }
      if (!before.ready) {
        show();
        throw new Error('请在拓竹弹窗确认官网提示，待输入框可用后重新发送。');
      }
      if (before.draft) throw new Error('官网输入框已有草稿，请在右侧处理后重试。');
      if (!await inspect('fill', text)) throw new Error('官网输入框暂时无法填写，请检查右侧页面。');
      signal?.throwIfAborted();
      if (!await inspect('send', text)) throw new Error('官网发送按钮暂不可用，请在右侧检查已填写的问题。');
      submitted = true;

      const deadline = Date.now() + 90000;
      let previous = '';
      let unchangedSince = 0;
      while (Date.now() < deadline) {
        await delay(350, undefined, { signal });
        const current = await inspect();
        const fresh = current.replies.slice(before.replies.length);
        const answer = fresh.filter((reply) => reply.text).map((reply) => reply.text).join('\n\n');
        if (!answer || !current.ready || current.busy || fresh.some((reply) => reply.typing) || answer !== previous) {
          previous = answer;
          unchangedSince = Date.now();
          continue;
        }
        if (Date.now() - unchangedSince >= 1200) return answer;
      }
      throw new Error('官网回复超时。');
    } catch (error) {
      if (signal?.aborted) throw error;
      if (submitted) throw new Error('问题已发到官网，但未能确认完整回复。');
      if (typeof error.message === 'string' && /[\u4e00-\u9fff]/.test(error.message)) throw error;
      throw new Error('无法打开或读取拓竹官网，请检查右侧页面及网络连接。');
    } finally {
      pending = false;
    }
  }

  window.on('resize', resize);
  function dispose() {
    window.off('resize', resize);
    hide();
    if (view && !view.webContents.isDestroyed()) {
      if (view.webContents.close) view.webContents.close();
      else view.webContents.destroy();
    }
    view = undefined;
  }
  return { open, hide, ask, dispose };
}
