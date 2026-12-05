const markup = `<div class="settings-dialog">
  <form class="settings-section" id="assistant-settings">
    <h3>工作站助手 API</h3>
    <label>API 地址<input name="base" type="url" maxlength="500" required placeholder="http://127.0.0.1:11434/v1" autocomplete="off"></label>
    <label>模型名称<input name="model" maxlength="200" required autocomplete="off" spellcheck="false"></label>
    <label>API 密钥<input name="apiKey" type="password" maxlength="2048" autocomplete="new-password"></label>
    <label class="settings-checkbox" hidden><input name="removeKey" type="checkbox">移除已保存的密钥</label>
    <p class="settings-note">设置加密保存在这台电脑。选择远程 API 时，助手对话和答题所需的现场状态会发给该 API。</p>
    <div class="settings-actions"><button type="submit" class="button primary" disabled>保存</button>
      <button type="button" class="button" id="test-assistant-model" disabled>测试已保存的连接</button>
      <span class="settings-note" role="status"></span></div>
  </form>
  <section class="settings-section" aria-labelledby="software-update-title">
    <h3 id="software-update-title">软件更新</h3>
    <p class="settings-note" id="update-feedback" role="status"></p>
    <progress id="update-progress" max="100" hidden aria-label="完整安装包下载进度"></progress>
    <div class="settings-actions">
      <button class="button" type="button" id="check-update">检查更新</button>
      <button class="button primary" type="button" id="install-update" hidden>下载并安装更新</button>
    </div>
  </section>
</div>`;

export function mountSettings(workstation, showDialog, onSettings = () => {}) {
  if (!workstation?.getSettings) return;
  const launcher = document.querySelector('#settings-launcher');
  launcher.hidden = false;
  let update = { phase: 'idle' };

  function renderUpdate(state) {
    update = state;
    const available = state.phase === 'available';
    launcher.toggleAttribute('data-update', available);
    launcher.setAttribute('aria-label', available ? `设置，有可用更新 v${state.version}` : '设置');
    const feedback = document.querySelector('#update-feedback');
    if (!feedback) return;
    feedback.textContent = state.message ?? ({
      idle: '可检查最新正式版本。',
      disabled: '请在 Windows 安装版中使用应用内更新。',
      checking: '正在检查更新…',
      current: '当前已是最新版本。',
      available: `v${state.version} 可用。更新会安装完整软件包并重新启动应用。`,
      downloading: `正在下载 v${state.version} 完整安装包，${state.percent}%。`,
      installing: `正在安装 v${state.version}…`,
    })[state.phase];
    const progress = document.querySelector('#update-progress');
    progress.hidden = state.phase !== 'downloading';
    progress.value = state.percent ?? 0;
    document.querySelector('#check-update').disabled = ['disabled', 'checking', 'downloading', 'installing'].includes(state.phase);
    document.querySelector('#install-update').hidden = !available;
  }

  workstation.onUpdate(renderUpdate);
  void workstation.getUpdate().then(renderUpdate).catch(console.error);

  launcher.addEventListener('click', async () => {
    showDialog('设置', markup);
    renderUpdate(update);
    const form = document.querySelector('#assistant-settings');
    const save = form.querySelector('button[type="submit"]');
    const test = form.querySelector('#test-assistant-model');
    const hint = form.querySelector('[role="status"]');
    function keyState(hasKey) {
      form.elements.apiKey.placeholder = hasKey ? '已保存，留空保留' : '可选';
      form.elements.removeKey.closest('label').hidden = !hasKey;
    }
    document.querySelector('#check-update').addEventListener('click', () => {
      void workstation.checkUpdate().then(renderUpdate).catch(() => renderUpdate({ phase: 'error', message: '无法检查更新。' }));
    });
    document.querySelector('#install-update').addEventListener('click', () => {
      void workstation.installUpdate().then(renderUpdate).catch(() => renderUpdate({ phase: 'error', message: '无法启动更新。' }));
    });
    test.addEventListener('click', async () => {
      test.disabled = true;
      hint.textContent = '正在请求模型…';
      try {
        const result = await workstation.testAssistantModel();
        hint.textContent = result.ok ? '连接成功，模型已返回消息。' : result.error;
      } catch {
        hint.textContent = '连接测试未完成，请重试。';
      } finally { test.disabled = false; }
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      save.disabled = true;
      const fields = Object.fromEntries(new FormData(form));
      try {
        const saved = await workstation.saveSettings(fields);
        if (saved.error) throw new Error(saved.error);
        form.elements.base.value = saved.base;
        form.elements.apiKey.value = '';
        form.elements.removeKey.checked = false;
        keyState(saved.hasKey);
        test.disabled = false;
        onSettings(saved);
        hint.textContent = '已保存，立即生效。';
      } catch (error) {
        hint.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    });
    try {
      const settings = await workstation.getSettings();
      form.elements.base.value = settings.base;
      form.elements.model.value = settings.model;
      keyState(settings.hasKey);
      test.disabled = !settings.base || !settings.model;
      onSettings(settings);
      hint.textContent = settings.error;
      save.disabled = false;
    } catch {
      hint.textContent = '无法读取本机设置。';
    }
  });
}
