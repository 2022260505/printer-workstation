import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const maxBytes = 24 * 1024 * 1024;
const maxFrameBytes = 2 * 1024 * 1024;
const interval = 170;
const string = (value, size = 200) => typeof value === 'string' ? value.slice(0, size) : null;
const number = (value) => Number.isFinite(value) ? value : null;

function snapshot(value) {
  const job = value?.currentJob;
  const temperatures = value?.temperatures;
  return {
    source: value?.source === 'bambu-studio' ? 'bambu-studio' : 'printer-replay',
    connection: ['online', 'offline', 'connecting', 'stale', 'unconfigured'].includes(value?.connection)
      ? value.connection : 'offline',
    state: ['busy', 'idle'].includes(value?.state) ? value.state : 'unknown',
    reason: string(value?.reason),
    rawState: string(value?.rawState),
    currentJob: job && typeof job === 'object' ? {
      name: string(job.name, 500), status: string(job.status), progress: number(job.progress),
      layer: number(job.layer), totalLayers: number(job.totalLayers), remainingSeconds: number(job.remainingSeconds),
    } : null,
    temperatures: temperatures ? Object.fromEntries(['nozzle', 'bed', 'chamber'].map((key) => [key, {
      currentCelsius: number(temperatures[key]?.currentCelsius),
      targetCelsius: number(temperatures[key]?.targetCelsius),
    }])) : null,
  };
}

export async function capturePrinterReplay({ readFrame, readStatus, signal, duration = 8500 }) {
  const frames = [];
  const statuses = [];
  const start = performance.now();
  const capturedAt = new Date().toISOString();
  const at = () => Math.round(performance.now() - start);
  let previousId;
  let bytes = 0;

  const sampleStatus = async () => {
    do {
      const ms = at();
      try { statuses.push({ at: ms, value: snapshot(await readStatus()) }); }
      catch { /* A missing status sample is not a printer status update. */ }
      if (at() + 500 >= duration) break;
      await wait(1200, undefined, { signal });
    } while (at() < duration);
  };
  const sampleFrames = async () => {
    do {
      const frame = readFrame(previousId ?? null);
      if (frame.state === 'ready' && frame.jpeg?.length) {
        const jpeg = Buffer.from(frame.jpeg);
        const encoded = jpeg.toString('base64');
        if (bytes + encoded.length > maxBytes - 64 * 1024) break;
        bytes += encoded.length;
        frames.push({ at: at(), jpeg: encoded });
        previousId = frame.frameId;
      }
      await wait(interval, undefined, { signal });
    } while (at() < duration);
  };
  await Promise.all([sampleStatus(), sampleFrames()]);
  if (!frames.length) throw new Error('没有采集到打印机画面。请先在 Bambu Studio 开启 Go Live，等总览出现画面。');
  if (!statuses.length) statuses.push({ at: 0, value: snapshot(null) });
  const offset = frames[0].at;
  return {
    version: 1, capturedAt, duration: Math.max(1000, Math.min(duration, at() - offset)),
    frames: frames.map((frame) => ({ ...frame, at: frame.at - offset })),
    statuses: statuses.map((entry) => ({ ...entry, at: Math.max(0, entry.at - offset) })),
  };
}

export async function readPrinterReplay(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > maxBytes) throw new Error('回放包无效或超过 24 MB。');
  const value = JSON.parse(await readFile(path, 'utf8'));
  const validTime = (ms) => Number.isSafeInteger(ms) && ms >= 0 && ms <= value.duration;
  if (value?.version !== 1 || !Number.isFinite(Date.parse(value.capturedAt)) ||
      !Number.isSafeInteger(value.duration) || value.duration < 1000 || value.duration > 30_000 ||
      !Array.isArray(value.frames) || !value.frames.length || value.frames.length > 180 ||
      !Array.isArray(value.statuses) || !value.statuses.length || value.statuses.length > 60 ||
      !value.frames.every((frame) => validTime(frame?.at) && typeof frame.jpeg === 'string' &&
        frame.jpeg.length <= Math.ceil(maxFrameBytes / 3) * 4 && /^\/9j\/[A-Za-z\d+/]*={0,2}$/.test(frame.jpeg)) ||
      !value.statuses.every((entry) => validTime(entry?.at) && entry.value && typeof entry.value === 'object')) {
    throw new Error('无法读取这个打印机回放包。');
  }
  return {
    version: 1, capturedAt: new Date(value.capturedAt).toISOString(), duration: value.duration,
    frames: value.frames.map(({ at, jpeg }) => ({ at, jpeg })).sort((a, b) => a.at - b.at),
    statuses: value.statuses.map(({ at, value: status }) => ({ at, value: snapshot(status) })).sort((a, b) => a.at - b.at),
  };
}

export async function savePrinterReplay(path, replay) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(replay), { flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
