import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const workerArgs = (script, directory, models) =>
  ['-u', script, '--data', directory, ...(models ? ['--models', models] : [])];

const demoKeys = new Set(['newcomer', 'experienced', 'owner', 'astronomy', 'trainee', 'review']);
const demoSourceFrames = new Set([...demoKeys, 'visitor-one', 'visitor-two']);

export async function inspectDemoScene({ python, script, directory, models, images, selection, portraits, signal }) {
  const roster = Object.create(null);
  if (!Array.isArray(portraits) || portraits.length > 60) throw new Error('演示头像列表无效。');
  for (const { id, avatar, active = true } of portraits) {
    if (typeof id !== 'string' || !/^[a-z0-9-]{3,36}$/.test(id)) throw new Error('演示头像无效。');
    if (avatar != null && (typeof avatar !== 'string' || avatar.length > 50_000 || !/^[a-z+/\d]+={0,2}$/i.test(avatar))) {
      throw new Error('演示头像无效。');
    }
    if (demoSourceFrames.has(id) && !demoKeys.has(id)) continue;
    if (avatar || demoKeys.has(id)) roster[id] = { avatar: avatar || null, active: active === true };
  }
  if (!Array.isArray(selection) || !selection.length || selection.length > 2 ||
      new Set(selection).size !== selection.length ||
      !selection.every((id) => demoSourceFrames.has(id) ||
        (selection.length === 1 && (id === 'empty' || Object.hasOwn(roster, id))))) {
    throw new Error('虚拟摄像头场景无效。');
  }

  const start = performance.now();
  try {
    const result = run(python, [...workerArgs(script, directory, models), 'demo', images, ...selection], {
      signal, windowsHide: true, timeout: 20_000, maxBuffer: 32_768,
    });
    result.child.stdin.on('error', () => {});
    result.child.stdin.end(JSON.stringify(roster));
    const { stdout } = await result;
    const observation = JSON.parse(stdout);
    const presence = createPresence();
    presence.refresh(observation);
    const { state, people, logins } = presence.snapshot();
    if (state === 'offline') throw new Error('No vision result');
    return { state, people, members: logins.filter((id) => roster[id]?.active), elapsed: Math.round(performance.now() - start) };
  } catch (error) {
    if (signal?.aborted) return { cancelled: true };
    if (error.code === 'ENOENT') throw new Error('找不到 Python，请先配置视觉组件。');
    throw new Error('视觉推理未完成，请检查本机模型和 Python 依赖。');
  }
}

export async function enrollFace({ python, script, directory, models, login, photos }) {
  if (!Array.isArray(photos) || photos.length < 1 || photos.length > 5) throw new Error('请选择 1–5 张单人照片。');
  const files = await Promise.all(photos.map((photo) => stat(photo)));
  if (files.some((file) => !file.isFile() || file.size > 20 * 1024 * 1024)) {
    throw new Error('每张照片必须是小于 20 MB 的图片文件。');
  }
  try {
    const { stdout } = await run(python, [...workerArgs(script, directory, models), 'enroll', login, ...photos], {
      windowsHide: true, timeout: 35000, maxBuffer: 65536,
    });
    const result = JSON.parse(stdout);
    if (result?.state === 'saved') return result.avatar;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('找不到 Python，请先完成视觉组件配置。');
  }
  throw new Error('录入失败。请确认视觉模型已安装，每张照片都只有一张清晰人脸。');
}

export async function removeFace({ python, script, directory, models, login }) {
  await run(python, [...workerArgs(script, directory, models), 'remove', login], {
    windowsHide: true, timeout: 10000, maxBuffer: 8192,
  });
}

export function createPresence({ now = Date.now, expiration = 4500 } = {}) {
  const offline = { state: 'offline', people: 0, logins: [] };
  const valid = (login) => typeof login === 'string' && /^[a-z0-9][a-z0-9._-]{2,31}$/.test(login);
  let current = offline;
  let seen = 0;
  const snapshot = () => now() - seen < expiration ? current : offline;
  return {
    refresh(event) {
      if (event?.state === 'matched' && valid(event.login)) {
        current = { state: 'single', people: 1, logins: [event.login] };
      } else if (['unknown', 'multiple'].includes(event?.state) &&
          Number.isInteger(event.people) && event.people >= 0) {
        const people = event.people;
        const logins = people > 1 && event.state === 'multiple' && Array.isArray(event.logins)
          ? [...new Set(event.logins.filter(valid))].slice(0, people) : [];
        current = { state: people > 1 ? 'multiple' : people === 1 ? 'unknown' : 'empty', people, logins };
      } else current = offline;
      seen = now();
    },
    snapshot,
  };
}

export function startIdentityMonitor({ python, script, directory, models, camera, presence }) {
  const child = spawn(python, [...workerArgs(script, directory, models), 'run', '--camera', camera], {
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  const events = createInterface({ input: child.stdout });
  events.on('line', (line) => {
    try { presence.refresh(JSON.parse(line)); }
    catch { presence.refresh(null); }
  });
  child.once('error', (error) => {
    presence.refresh(null);
    console.error('Unable to start identity camera worker', error.code);
  });
  child.once('exit', () => presence.refresh(null));
  return () => {
    events.close();
    child.kill();
    presence.refresh(null);
  };
}
