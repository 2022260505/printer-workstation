const FRAME_INTERVAL_MS = 160;
const CONNECT_TIMEOUT_MS = 26_000;
const FATAL_ERRORS = new Set(['ffmpeg_missing', 'invalid_config']);
const delay = () => new Promise((resolve) => setTimeout(resolve, FRAME_INTERVAL_MS));

/**
 * @param {(state: 'ready' | 'reconnecting' | 'error', reason?: string) => void} [onStatusChange]
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ state: 'disconnected' } | { state: 'ready', stream: MediaStream, release: () => void }>}
 */
export async function openPrinterCamera(onStatusChange, signal) {
  const bridge = globalThis.workstation;
  if (!bridge?.getCameraFrame || signal?.aborted) return { state: 'disconnected' };

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  let frameId = null;
  let released = false;
  let timer;
  let stream;
  let recoveryDeadline = null;
  let lastFailure = 'startup_timeout';

  function release() {
    if (released) return;
    released = true;
    signal?.removeEventListener('abort', release);
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    void bridge.releaseCamera().catch(() => {});
  }

  async function draw(frame) {
    const bitmap = await createImageBitmap(new Blob([frame.jpeg], { type: 'image/jpeg' }));
    try {
      if (released) return;
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      context.drawImage(bitmap, 0, 0);
      frameId = frame.frameId;
    } finally {
      bitmap.close();
    }
  }

  async function refresh() {
    if (released) return;
    let ready = false;
    try {
      const frame = await bridge.getCameraFrame(frameId);
      if (frame.state === 'ready' && frame.jpeg) {
        await draw(frame);
        ready = true;
      } else if (frame.state === 'ready') {
        ready = recoveryDeadline === null;
      } else if (frame.reason) {
        lastFailure = frame.reason;
      }
    } catch {
      lastFailure = 'capture_failed';
    }
    if (released) return;

    if (ready) {
      if (recoveryDeadline !== null) onStatusChange?.('ready');
      recoveryDeadline = null;
    } else {
      const now = performance.now();
      if (recoveryDeadline === null) {
        recoveryDeadline = now + CONNECT_TIMEOUT_MS;
        onStatusChange?.('reconnecting');
      }
      if (now >= recoveryDeadline || FATAL_ERRORS.has(lastFailure)) {
        release();
        onStatusChange?.('error', lastFailure);
        return;
      }
    }
    if (!released) timer = setTimeout(refresh, FRAME_INTERVAL_MS);
  }

  try {
    signal?.addEventListener('abort', release, { once: true });
    const deadline = performance.now() + CONNECT_TIMEOUT_MS;
    while (!released && performance.now() < deadline) {
      const frame = await bridge.getCameraFrame();
      if (released || frame.state === 'disconnected') {
        signal?.removeEventListener('abort', release);
        return { state: 'disconnected' };
      }
      if (frame.state === 'ready') {
        await draw(frame);
        if (released) return { state: 'disconnected' };
        stream = canvas.captureStream(6);
        timer = setTimeout(refresh, FRAME_INTERVAL_MS);
        return { state: 'ready', stream, release };
      }
      if (frame.reason) lastFailure = frame.reason;
      if (FATAL_ERRORS.has(lastFailure)) break;
      await delay();
    }
    throw new Error(lastFailure);
  } catch (error) {
    release();
    throw error;
  }
}
