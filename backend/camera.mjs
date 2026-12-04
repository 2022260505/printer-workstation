import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const START_TIMEOUT_MS = 12_000;
const FRAME_TTL_MS = 4000;
const IDLE_TIMEOUT_MS = 5000;
const RETRY_MS = 2000;
const MAX_JPEG_BYTES = 2 * 1024 * 1024;
const JPEG_START = Buffer.from([0xff, 0xd8]);
const JPEG_END = Buffer.from([0xff, 0xd9]);

function cameraInput(env, useArrivalTimestamps) {
  if (env.PRINTER_CAMERA_URL) {
    const url = new URL(env.PRINTER_CAMERA_URL);
    if (!['rtsp:', 'rtsps:'].includes(url.protocol)) throw new Error('Unsupported camera URL');
    return { source: 'rtsp', args: ['-rtsp_transport', 'tcp', '-timeout', '5000000', '-i', url.href] };
  }
  if (env.PRINTER_CAMERA_SDP) {
    // Studio's Go Live RTP timestamps may not advance consistently for the video filter.
    const timing = useArrivalTimestamps
      ? ['-probesize', '32768', '-analyzeduration', '1000000', '-use_wallclock_as_timestamps', '1']
      : [];
    const path = resolve(env.PRINTER_CAMERA_SDP);
    return {
      source: 'sdp',
      path,
      args: [...timing, '-protocol_whitelist', 'file,udp,rtp', '-f', 'sdp', '-i', path],
    };
  }
  if (!env.BAMBU_HOST?.trim() || !env.BAMBU_ACCESS_CODE?.trim()) return null;
  const url = new URL(`rtsps://${env.BAMBU_HOST.trim()}:322/streaming/live/1`);
  url.username = 'bblp';
  url.password = env.BAMBU_ACCESS_CODE.trim();
  return {
    source: 'h2d-rtsps',
    args: ['-rtsp_transport', 'tcp', '-timeout', '5000000', '-tls_verify', '0', '-i', url.href],
  };
}

export function createCameraCapture(env = process.env, { useArrivalTimestamps = false } = {}) {
  let input;
  let reason = 'missing_config';
  try {
    input = cameraInput(env, useArrivalTimestamps);
  } catch {
    reason = 'invalid_config';
  }
  let child;
  let stopping;
  let startAt;
  let idleTimer;
  let retryAt = 0;
  let lastFrame;
  let frameId = 0;

  function stop(failure = null) {
    const previous = child;
    child = undefined;
    lastFrame = undefined;
    clearTimeout(idleTimer);
    reason = failure;
    retryAt = failure ? Date.now() + RETRY_MS : 0;
    if (previous) {
      stopping = previous;
      previous.kill();
    }
  }

  function start() {
    if (input.path && !existsSync(input.path)) {
      stop('sdp_missing');
      return;
    }
    startAt = Date.now();
    const process = spawn(env.PRINTER_FFMPEG || 'ffmpeg', [
      '-nostdin', '-loglevel', 'error', ...input.args, '-map', '0:v:0', '-an',
      '-vf', "fps=6,scale=w='min(960,iw)':h=-2", '-threads', '1',
      '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    child = process;
    let pending = Buffer.alloc(0);

    process.stdout.on('data', (chunk) => {
      if (child !== process) return;
      pending = Buffer.concat([pending, chunk]);
      while (pending.length) {
        const start = pending.indexOf(JPEG_START);
        if (start === -1) {
          pending = pending.at(-1) === 0xff ? pending.subarray(-1) : Buffer.alloc(0);
          return;
        }
        const end = pending.indexOf(JPEG_END, start + 2);
        if (end === -1) {
          pending = pending.subarray(start);
          if (pending.length > MAX_JPEG_BYTES) stop('invalid_frame');
          return;
        }
        const jpeg = pending.subarray(start, end + 2);
        pending = pending.subarray(end + 2);
        if (jpeg.length > MAX_JPEG_BYTES) {
          stop('invalid_frame');
          return;
        }
        lastFrame = { jpeg, receivedAt: Date.now(), frameId: ++frameId };
        reason = null;
      }
    });
    process.on('error', (error) => {
      if (child === process) stop(error.code === 'ENOENT' ? 'ffmpeg_missing' : 'capture_failed');
    });
    process.on('close', () => {
      if (child === process) {
        child = undefined;
        stop('source_closed');
      }
      if (stopping === process) stopping = undefined;
    });
  }

  return {
    getFrame(afterFrameId) {
      const source = input?.source ?? null;
      if (!input) return { state: reason === 'missing_config' ? 'disconnected' : 'error', source, reason };
      const now = Date.now();
      if (child && (lastFrame ? now - lastFrame.receivedAt > FRAME_TTL_MS : now - startAt > START_TIMEOUT_MS)) {
        stop(lastFrame ? 'frame_expired' : 'startup_timeout');
      }
      if (!child && !stopping && now >= retryAt) start();
      if (!child) return { state: reason ? 'error' : 'loading', source, reason };
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stop, IDLE_TIMEOUT_MS);
      if (!lastFrame) return { state: 'loading', source, reason };
      return {
        state: 'ready',
        source,
        frameId: lastFrame.frameId,
        capturedAt: new Date(lastFrame.receivedAt).toISOString(),
        jpeg: lastFrame.frameId === afterFrameId ? null : new Uint8Array(lastFrame.jpeg),
      };
    },
    close: stop,
  };
}
