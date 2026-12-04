import { createHash, verify } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const manifestName = 'lab-manager-update.json';
export const installerName = (version) => `Lab-Manager-Setup-${version}-x64.exe`;
const versionPattern = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;

export function parseManifest(envelope, installed, publicKey) {
  if (typeof envelope?.payload !== 'string' || envelope.payload.length > 16384 ||
      typeof envelope?.signature !== 'string' || envelope.signature.length > 128) {
    throw new Error('更新清单格式无效。');
  }
  const payload = Buffer.from(envelope.payload, 'base64');
  if (!verify(null, payload, publicKey, Buffer.from(envelope.signature, 'base64'))) {
    throw new Error('更新清单签名校验失败。');
  }
  const update = JSON.parse(payload);
  if (update.format !== 1 || update.platform !== 'win32-x64' || !versionPattern.test(update.version) ||
      update.filename !== installerName(update.version) || !Number.isSafeInteger(update.size) ||
      update.size < 1 || update.size > 2 * 1024 ** 3 || !/^[a-f0-9]{64}$/.test(update.sha256)) {
    throw new Error('更新清单内容无效。');
  }
  const current = installed.split('.').map(Number);
  const changes = update.version.split('.').map((part, index) => Number(part) - current[index]);
  return changes.find(Boolean) > 0 ? update : null;
}

export async function checkUpdate(channel, installed, fetcher = fetch) {
  const response = await fetcher(`${channel.releases}/latest/download/${manifestName}`, {
    signal: AbortSignal.timeout(15000), cache: 'no-store',
  });
  if (response.status === 404) return null;
  if (!response.ok || !response.body) throw new Error(`检查更新失败（HTTP ${response.status}）。`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 32768) throw new Error('更新清单过大。');
    chunks.push(chunk);
  }
  const update = parseManifest(JSON.parse(Buffer.concat(chunks).toString('utf8')), installed, channel.publicKey);
  return update && { ...update, url: `${channel.releases}/download/v${update.version}/${update.filename}` };
}

export async function downloadUpdate(update, file, onProgress, fetcher = fetch) {
  const response = await fetcher(update.url, { signal: AbortSignal.timeout(20 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）。`);
  const hash = createHash('sha256');
  let length = 0;
  let previous = -1;
  await pipeline(response.body, new Transform({
    transform(chunk, _encoding, done) {
      length += chunk.length;
      if (length > update.size) return done(new Error('安装包超过清单大小。'));
      hash.update(chunk);
      const percent = Math.floor(length * 100 / update.size);
      if (percent !== previous) onProgress(previous = percent);
      done(null, chunk);
    },
  }), createWriteStream(file, { flags: 'wx' }));
  if (length !== update.size || hash.digest('hex') !== update.sha256) {
    throw new Error('安装包大小或 SHA-256 校验失败。');
  }
}

export function createUpdater({ channel, version, enabled, notify, quit }) {
  let state = { phase: enabled ? 'idle' : 'disabled' };
  let update;
  let checking;
  let installing = false;

  const set = (next) => {
    state = next;
    notify(state);
    return state;
  };
  function check() {
    if (!enabled || installing) return Promise.resolve(state);
    if (checking) return checking;
    set({ phase: 'checking' });
    checking = checkUpdate(channel, version).then((found) => {
      update = found;
      return set(found ? { phase: 'available', version: found.version } : { phase: 'current' });
    }).catch(() => {
      update = undefined;
      return set({ phase: 'error', message: '无法验证更新。请稍后重试。' });
    }).finally(() => { checking = undefined; });
    return checking;
  }

  async function install() {
    if (!update || installing || checking) return state;
    installing = true;
    let folder;
    const { filename, version: target } = update;
    try {
      set({ phase: 'downloading', version: target, percent: 0 });
      folder = await mkdtemp(join(tmpdir(), 'lab-manager-update-'));
      const file = join(folder, filename);
      await downloadUpdate(update, file, (percent) => set({ phase: 'downloading', version: target, percent }));
      // NSIS waits for the running app. Quit only after Windows starts the verified installer.
      const installer = spawn(file, ['--updated', '--force-run'], { detached: true, stdio: 'ignore' });
      await once(installer, 'spawn');
      installer.unref();
      set({ phase: 'installing', version: target });
      quit();
      return state;
    } catch (error) {
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
      installing = false;
      return set({ phase: 'available', version: target, message: error.message });
    }
  }

  return { status: () => state, check, install };
}
