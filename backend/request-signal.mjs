export function requestSignal(signal, duration) {
  const timeout = AbortSignal.timeout(duration);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  if (signal.aborted) {
    controller.abort(signal.reason);
    return controller.signal;
  }
  const forward = () => controller.abort(signal.reason);
  const expire = () => controller.abort(timeout.reason);
  signal.addEventListener('abort', forward, { once: true });
  timeout.addEventListener('abort', expire, { once: true });
  controller.signal.addEventListener('abort', () => {
    signal.removeEventListener('abort', forward);
    timeout.removeEventListener('abort', expire);
  }, { once: true });
  return controller.signal;
}
