export const materials = ['PLA', 'PETG', '其他'];
export const jobKinds = { standard: '标准任务', complex: '复杂任务（多材料、长时或自定义设置）' };
export const isActivePrint = (job) => ['preparing', 'printing', 'paused'].includes(job?.status);

export function deviceReady(printer) {
  const status = printer.snapshot;
  return Boolean(printer.key && status?.connection === 'online' && status.state === 'idle' &&
    status.rawState !== 'FAILED' && !isActivePrint(status.currentJob));
}

export function simulateDoorController() {
  return {
    async requestLock() {
      return { state: 'simulated', message: '已向机门适配器发送模拟锁门请求，未驱动实际硬件。' };
    },
  };
}
