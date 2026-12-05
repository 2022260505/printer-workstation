export function mountPrinterReplay(onReplay) {
  const api = globalThis.workstation?.printerReplay;
  const controls = [...document.querySelectorAll('[data-printer-replay]')];
  const feedback = document.querySelector('#printer-replay-feedback');
  let available = false;
  let busy = false;
  let timer;

  function sync() {
    for (const button of controls) {
      button.disabled = busy || (!available && ['play', 'export'].includes(button.dataset.printerReplay));
    }
  }

  function exit() {
    clearInterval(timer);
    timer = undefined;
    onReplay(null);
  }

  function play(replay) {
    clearInterval(timer);
    const started = performance.now();
    let previousFrame;
    let previousStatus;
    const tick = () => {
      const elapsed = (performance.now() - started) % replay.duration;
      const frame = replay.frames.findLast(({ at }) => at <= elapsed) ?? replay.frames[0];
      const status = replay.statuses.findLast(({ at }) => at <= elapsed) ?? replay.statuses[0];
      if (frame !== previousFrame || status !== previousStatus) {
        onReplay({ jpeg: frame.jpeg, status: status.value, statusChanged: status !== previousStatus, starting: !previousFrame });
        previousFrame = frame;
        previousStatus = status;
      }
    };
    tick();
    timer = setInterval(tick, 85);
  }

  async function perform(action) {
    if (!api || busy) return;
    busy = true;
    feedback.textContent = action === 'capture' ? '正在采集打印机画面和任务，约 9 秒…' : '';
    sync();
    try {
      const result = await api(action);
      if (result.error) throw new Error(result.error);
      if (result.cancelled) return;
      if (result.available) available = true;
      if (result.replay) play(result.replay);
      if (action === 'capture') feedback.textContent = result.hasTask
        ? '已保存打印机画面和任务。' : '已保存画面和状态。采集时没有读到正在执行的任务。';
      if (action === 'export') feedback.textContent = '已导出打印机回放包。';
    } catch (error) {
      feedback.textContent = error.message;
      if (action === 'sample' && document.querySelector('#demo-panel').hidden) {
        document.querySelector('#demo-launcher').click();
      }
    } finally {
      busy = false;
      sync();
    }
  }

  for (const button of controls) {
    button.addEventListener('click', () => void perform(button.dataset.printerReplay));
  }
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="exit-printer-replay"]')) exit();
    if (event.target.closest('[data-action="sample-printer-replay"]')) void perform('sample');
  });
  window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
  sync();
  void api?.('available').then((result) => {
    available ||= Boolean(result.available);
    sync();
  }).catch(() => {});
}
