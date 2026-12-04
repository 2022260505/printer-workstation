const bridge = () => globalThis.workstation;
const state = { devices: [], phase: 'idle', current: null, message: '' };

export function printerManagementPage() {
  return `<section class="card detail-card studio-printer">
      <header class="card-head"><h2>Bambu Studio</h2>
        <button type="button" class="button" id="studio-camera">使用 Studio</button>
      </header>
      <p id="studio-device" role="status">正在读取最近选择的设备…</p>
    </section>
    <div class="detail-grid">
    <section class="card detail-card">
      <header class="card-head"><h2>局域网发现</h2><button type="button" class="button" id="scan-printers">重新扫描</button></header>
      <p class="empty-list" id="scan-status" role="status"></p>
      <ul class="admin-list" id="discovered-printers"></ul>
    </section>
    <section class="card detail-card">
      <header class="card-head"><h2>连接打印机</h2></header>
      <form id="printer-connection" class="printer-form">
        <p id="printer-target"></p>
        <label>局域网 IP<input name="host" type="text" inputmode="decimal" placeholder="192.168.1.50" required maxlength="15"></label>
        <label>设备序列号<input name="serial" type="text" autocomplete="off" spellcheck="false" required maxlength="32"></label>
        <label>局域网接入码<input name="accessCode" type="password" autocomplete="off" required maxlength="64"></label>
        <button type="submit" class="button primary">连接</button>
        <p id="printer-connection-feedback" role="status"></p>
      </form>
    </section>
  </div>`;
}

function renderScan() {
  const status = document.querySelector('#scan-status');
  if (!status) return;
  const button = document.querySelector('#scan-printers');
  const list = document.querySelector('#discovered-printers');
  button.disabled = state.phase === 'scanning' || !bridge()?.discoverPrinters;
  const messages = {
    idle: '', scanning: '正在查找同一局域网中的拓竹打印机…',
    unavailable: '无法启动局域网发现，仍可手动输入设备信息。',
  };
  status.textContent = messages[state.phase] ?? (state.devices.length
    ? `发现 ${state.devices.length} 台打印机` : '未发现打印机。检查电脑和设备是否在同一局域网，或手动输入设备信息。');

  list.replaceChildren(...state.devices.map((device) => {
    const item = document.createElement('li');
    const details = document.createElement('div');
    const name = document.createElement('strong');
    const address = document.createElement('small');
    const select = document.createElement('button');
    name.textContent = device.name;
    address.textContent = `${device.host} · ${device.serial}`;
    details.append(name, address);
    select.type = 'button';
    select.className = 'button';
    select.textContent = '选择';
    select.addEventListener('click', () => {
      const form = document.querySelector('#printer-connection');
      if (form.elements.host.disabled) return;
      form.elements.host.value = device.host;
      form.elements.serial.value = device.serial;
      form.elements.accessCode.value = '';
      form.elements.accessCode.focus();
    });
    item.append(details, select);
    return item;
  }));
}

async function scan() {
  if (state.phase === 'scanning') return;
  state.phase = 'scanning';
  state.devices = [];
  renderScan();
  try {
    const result = await bridge().discoverPrinters();
    state.devices = result.devices;
    state.phase = result.available ? 'ready' : 'unavailable';
  } catch {
    state.phase = 'unavailable';
  }
  renderScan();
}

function renderTarget() {
  const target = document.querySelector('#printer-target');
  if (!target) return;
  const device = state.current;
  target.textContent = device?.mode === 'studio' ? '当前使用 Bambu Studio'
    : device ? `当前目标 ${device.host} · ${device.serial}` : '请选择发现的打印机，或填写局域网 IP 和序列号。';
  document.querySelector('#printer-connection-feedback').textContent = state.message;
}

export function mountPrinterManagement(connect) {
  const form = document.querySelector('#printer-connection');
  if (!form) return;
  const studioCamera = document.querySelector('#studio-camera');
  const studioDevice = document.querySelector('#studio-device');
  renderScan();
  renderTarget();
  document.querySelector('#scan-printers').addEventListener('click', scan);
  if (!bridge()?.connectPrinter) {
    form.querySelector('button').disabled = true;
    studioCamera.disabled = true;
    state.message = '请在 Lab Manager 桌面应用中连接打印机。';
    renderTarget();
    return;
  }

  void bridge().getStudioPrinter().then(({ serial, hasCameraDescriptor }) => {
    if (!studioDevice.isConnected) return;
    const cameraInfo = hasCameraDescriptor ? '可连接 Studio 的 Go Live 输出。'
      : '请在 Studio 的设备页开启 Go Live。';
    studioDevice.textContent = serial ? `最近选择的设备 ${serial}。 ${cameraInfo}`
      : `尚未读到 Studio 最近选择的设备。 ${cameraInfo}`;
  }).catch(() => {
    studioDevice.textContent = '无法读取本机 Bambu Studio。';
  });

  function setConnecting(connecting) {
    studioCamera.disabled = connecting;
    for (const field of form.elements) field.disabled = connecting;
  }

  studioCamera.addEventListener('click', async () => {
    setConnecting(true);
    try {
      const result = await connect({ mode: 'studio' });
      if (result.ok) {
        state.current = result.device;
        state.message = '已切换到 Bambu Studio，当前任务和画面可在运行总览查看。';
      } else {
        state.message = '暂时无法切换到 Bambu Studio。';
      }
    } catch {
      state.message = '无法切换到 Bambu Studio，请重试。';
    } finally {
      setConnecting(false);
      renderTarget();
    }
  });

  void bridge().getPrinterConnection().then((device) => {
    if (!form.isConnected) return;
    state.current = device;
    renderTarget();
  }).catch(() => {});
  void scan();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const config = Object.fromEntries(new FormData(form));
    form.elements.accessCode.value = '';
    setConnecting(true);
    state.message = '正在切换连接…';
    renderTarget();
    try {
      const result = await connect(config);
      if (result.ok) state.current = result.device;
      state.message = result.ok
        ? (result.saved ? '已保存，正在连接。可在运行总览查看状态。' : '正在连接。设置仅在本次运行有效。')
        : '请检查 IP 地址、设备序列号和接入码。';
    } catch {
      state.message = '无法更新打印机连接，请重试。';
    } finally {
      setConnecting(false);
      renderTarget();
    }
  });
}
