const scenes = {
  empty: { name: '空场' },
  newcomer: { name: '小林' },
  experienced: { name: '陈同学' },
  owner: { name: '最高管理员' },
  astronomy: { name: '天文协会管理员' },
  trainee: { name: '许同学' },
  review: { name: '周同学' },
};
const visitors = [
  { id: 'visitor-one', name: '未录入访客 1' },
  { id: 'visitor-two', name: '未录入访客 2' },
];
const pairs = [
  { id: 'admin-visitor', name: '管理员 + 访客', frames: ['astronomy', 'visitor-one'] },
  { id: 'two-visitors', name: '两位访客', frames: ['visitor-one', 'visitor-two'] },
  { id: 'admin-newcomer', name: '管理员 + 新手', frames: ['astronomy', 'newcomer'] },
];

export const demoMembers = Object.entries(scenes).filter(([id]) => id !== 'empty').map(([id, { name }]) => ({
  id, login: id, name, active: true, trained: ['owner', 'astronomy', 'experienced'].includes(id),
  role: id === 'owner' ? 'owner' : id === 'astronomy' ? 'admin' : 'operator',
  organizationIds: ['astronomy-club'], completed: 0, failed: 0,
}));

export function mountSceneDemo(onChange, onHide, getMembers, edition) {
  const fixture = edition === 'demo';
  const liveOnly = edition === 'release';
  const launcher = document.querySelector('#demo-launcher');
  const panel = document.querySelector('#demo-panel');
  const list = document.querySelector('#demo-scenes');
  const status = document.querySelector('#demo-status');
  const errorMessage = document.querySelector('#demo-error');
  const live = document.querySelector('#demo-live');
  if (liveOnly || fixture) {
    const label = fixture ? '演示场景与打印回放' : '打印机回放';
    document.querySelector('#demo-title').textContent = label;
    launcher.title = label;
    launcher.setAttribute('aria-label', label);
    list.hidden = liveOnly;
    live.hidden = liveOnly || fixture;
    if (fixture) {
      document.body.classList.add('fixture-edition');
      const hint = document.createElement('p');
      hint.className = 'demo-feedback';
      hint.textContent = '身份和打印画面为模拟数据，不连接实际设备。';
      list.before(hint);
    }
  }
  let selected = null;
  let request = 0;

  function refreshScenes() {
    if (liveOnly) return;
    const members = getMembers();
    const entries = [{ id: 'empty', name: scenes.empty.name },
      ...members.filter(({ id, avatar }) => scenes[id] || avatar), ...visitors, ...pairs];
    const cards = entries.map(({ id, name, frames = [id] }) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'demo-scene';
      card.dataset.scene = id;
      card.setAttribute('aria-pressed', String(id === selected));
      const preview = document.createElement('span');
      preview.className = 'demo-thumbnail';
      preview.setAttribute('aria-hidden', 'true');
      for (const frame of frames) {
        const avatar = !scenes[frame] && members.find((member) => member.id === frame)?.avatar;
        if (avatar) {
          const portrait = document.createElement('img');
          portrait.alt = '';
          portrait.src = 'data:image/jpeg;base64,' + avatar;
          preview.append(portrait);
        } else {
          const tile = document.createElement('span');
          tile.className = scenes[frame] ? 'demo-image' : 'demo-visitor';
          tile.dataset.demoScene = frame;
          if (fixture) {
            tile.className = 'demo-fixture-tile';
            tile.textContent = frame === 'empty' ? '空' : scenes[frame]?.name?.slice(0, 1) ?? '访';
          }
          preview.append(tile);
        }
      }
      const label = document.createElement('span');
      label.textContent = name;
      card.append(preview, label);
      card.addEventListener('click', () => void scan(id, frames));
      return card;
    });
    list.replaceChildren(...cards);
  }

  function setPanel(open) {
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    if (open) {
      refreshScenes();
      const choice = [...list.children].find((item) => item.dataset.scene === selected) ?? list.firstElementChild;
      (choice ?? panel.querySelector('header button')).focus({ preventScroll: true });
      choice?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else {
      launcher.focus();
      onHide();
    }
  }

  function cancelScan() {
    request++;
    void globalThis.workstation?.inspectDemoScene?.(null)?.catch(() => {});
  }

  function selectScene(scene) {
    errorMessage.hidden = true;
    selected = scene;
    for (const choice of list.children) choice.setAttribute('aria-pressed', String(choice.dataset.scene === scene));
    live.disabled = !scene;
    if (!scene) {
      status.textContent = '';
      onChange(null);
    }
  }

  async function scan(scene, frames) {
    const revision = ++request;
    selectScene(scene);
    status.textContent = fixture ? '正在切换模拟身份…' : '正在检测人员并比对头像…';
    onChange({ scene, stage: 'detecting', members: [] });
    const members = getMembers();
    try {
      const result = await globalThis.workstation.inspectDemoScene({
        selection: frames,
        portraits: members.filter(({ active, id }) => active || frames.includes(id))
          .map(({ id, avatar, active }) => ({ id, avatar, active })),
      });
      if (revision !== request || result.cancelled) return;
      if (result.error) throw new Error(result.error);
      const labels = {
        empty: '未检测到人员',
        unknown: '检测到人员，未匹配成员头像',
        single: `已匹配 ${members.find(({ id }) => id === result.members[0])?.name ?? ''}`,
        multiple: `检测到 ${result.people} 人，匹配 ${result.members.length} 位成员`,
      };
      const duration = (result.elapsed / 1000).toFixed(2);
      status.textContent = fixture ? `模拟身份 · ${labels[result.state]}` : `${labels[result.state]} · 3 帧 · ${duration} 秒`;
      if (result.state === 'multiple' && result.members.length) status.textContent += ' · 请在右上角选择操作者';
      onChange({ scene, stage: result.state === 'single' ? 'matched' : result.state, members: result.members });
    } catch (error) {
      if (revision !== request) return;
      status.textContent = error.message;
      errorMessage.textContent = error.message;
      errorMessage.hidden = false;
      onChange({ scene, stage: 'unavailable', members: [] });
    }
  }

  launcher.addEventListener('click', () => setPanel(panel.hidden));
  document.querySelector('#demo-collapse').addEventListener('click', () => setPanel(false));
  live.addEventListener('click', () => {
    cancelScan();
    selectScene(null);
    setPanel(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || panel.hidden || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    setPanel(false);
  });
  window.addEventListener('pagehide', cancelScan);
  return refreshScenes;
}
