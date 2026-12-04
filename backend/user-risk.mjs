import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { checklist, evaluatePrintRisk, isActivePrint, jobKinds, materials } from './print-risk.mjs';

const hour = 3600000;
const clearanceWindow = 10 * 60000;
const sessionWindow = 30 * 60000;
const loginWindow = 60000;
const terminal = new Set(['completed', 'failed', 'cancelled']);
const validLogin = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{2,31}$/.test(value);
const normalizeLogin = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const validPin = (value) => typeof value === 'string' && /^\d{6,12}$/.test(value);

function pinHash(pin, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(pin, salt, 32).toString('hex') };
}

function newUser(input, role) {
  const login = normalizeLogin(input?.login);
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!validLogin(login) || !name || name.length > 40 || !validPin(input?.pin)) {
    throw new Error('请输入 3–32 位账号、1–40 字显示名称及 6–12 位数字 PIN。');
  }
  return { id: randomUUID(), login, name, role, active: true, trained: false, ...pinHash(input.pin) };
}

function publicUser({ id, login, name, role, active, trained }) {
  return { id, login, name, role, active, trained };
}

function jobKey(job) {
  return typeof job?.id === 'string' && job.id.length > 0 && job.id.length <= 128 ? job.id : null;
}

export function openRiskStore(file, encryption) {
  const read = () => {
    let bytes;
    try { bytes = readFileSync(file); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { version: 1, users: [], records: [] };
    }
    const value = JSON.parse(encryption.decryptString(bytes));
    if (value.version !== 1 || !Array.isArray(value.users) || !Array.isArray(value.records)) {
      throw new Error('Unsupported user risk data');
    }
    return value;
  };

  return {
    read,
    write(value) {
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, encryption.encryptString(JSON.stringify(value)), { mode: 0o600 });
        renameSync(temporary, file);
      } catch (error) {
        try { rmSync(temporary, { force: true }); } catch { /* Preserve the original storage error. */ }
        throw error;
      }
    },
  };
}

export function createUserRisk({ store, readPrinter, coach, now = Date.now }) {
  let db = store.read();
  let session;
  let assessment;
  let assessmentRequest;
  let actionPending = false;
  let attempts = [];
  const dummy = pinHash('000000');

  function write(change) {
    const next = structuredClone(db);
    change(next);
    store.write(next);
    db = next;
  }

  function resetSession() {
    session = undefined;
    assessment = undefined;
    assessmentRequest = undefined;
  }

  function signedIn() {
    if (session && now() < session.expires) {
      const user = db.users.find(({ id, active }) => id === session.id && active);
      if (user) return user;
    }
    resetSession();
    return null;
  }

  function requireUser(admin = false) {
    const user = signedIn();
    if (!user || (admin && user.role !== 'admin')) throw new Error('请先使用有权限的账号登录。');
    session.expires = now() + sessionWindow;
    return user;
  }

  function authenticate(login, pin) {
    attempts = attempts.filter((time) => now() - time < loginWindow);
    if (attempts.length >= 5) throw new Error('验证次数过多，请稍后再试。');
    const user = db.users.find((entry) => entry.login === normalizeLogin(login) && entry.active);
    const secret = user ?? dummy;
    const hash = pinHash(validPin(pin) ? pin : '000000', secret.salt).hash;
    if (timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(secret.hash, 'hex')) && user && validPin(pin)) return user;
    attempts.push(now());
    throw new Error('账号或 PIN 不正确。');
  }

  function currentRecords(user) {
    return db.records.filter((record) => record.userId === user.id);
  }

  function view() {
    const user = signedIn();
    if (!user) return { user: null, records: [], users: [] };
    const time = now();
    const records = currentRecords(user);
    return {
      user: publicUser(user),
      users: user.role === 'admin' ? db.users.map((entry) => {
        const history = currentRecords(entry);
        return { ...publicUser(entry), completed: history.filter(({ status }) => status === 'completed').length,
          failed: history.filter(({ status }) => status === 'failed').length };
      }) : [],
      records: records.slice(-40).reverse().map((record) => ({
        ...record,
        status: record.status === 'ready' && time >= record.expiresAt ? 'expired' : record.status,
      })),
    };
  }

  async function prepare(input) {
    const user = requireUser();
    const currentSession = session;
    const material = input?.material;
    const kind = input?.kind;
    if (!materials.includes(material) || typeof kind !== 'string' || !Object.hasOwn(jobKinds, kind)) {
      throw new Error('请选择耗材及任务类型。');
    }
    const request = Symbol();
    assessmentRequest = request;
    assessment = undefined;
    const printer = await readPrinter();
    if (currentSession !== session || !signedIn() || assessmentRequest !== request) throw new Error('评估已失效，请重新评估。');
    const context = { material, kind, deviceKey: printer.key };
    const risk = evaluatePrintRisk(user, currentRecords(user), context, printer.snapshot, now());
    let priorities = risk.priorities;
    let reminderSource = 'rules';
    if (coach && risk.level !== 'blocked') {
      try {
        const selected = await coach({ ...risk, context: { material, kind } });
        priorities = [...new Set([...selected, ...priorities])];
        reminderSource = 'llm';
      } catch { /* The local rules already provide the full checklist. */ }
    }
    if (currentSession !== session || !signedIn() || assessmentRequest !== request) throw new Error('评估已失效，请重新评估。');
    const result = { id: randomUUID(), score: risk.score, level: risk.level, issues: risk.issues, priorities, reminderSource };
    assessment = { result, context, expires: now() + clearanceWindow };
    return result;
  }

  async function authorize(input) {
    const user = requireUser();
    const currentSession = session;
    const pending = assessment;
    if (!pending || pending.result.id !== input?.id || now() >= pending.expires) {
      throw new Error('评估已失效，请重新评估。');
    }
    if (!Object.keys(checklist).every((key) => Array.isArray(input.checked) && input.checked.includes(key))) {
      throw new Error('请逐项完成打印前检查。');
    }
    const printer = await readPrinter();
    if (currentSession !== session || !signedIn() || pending !== assessment || now() >= pending.expires ||
        printer.key !== pending.context.deviceKey) {
      throw new Error('会话、评估或设备已变化，请重新评估。');
    }
    const risk = evaluatePrintRisk(user, currentRecords(user), pending.context, printer.snapshot, now());
    if (risk.level === 'blocked') throw new Error('设备须在线、空闲且没有正在执行的任务。');
    const time = now();
    if (db.records.some((record) => record.deviceKey === printer.key &&
      (record.status === 'ready' && time < record.expiresAt || ['tracking', 'studio-review'].includes(record.status)))) {
      throw new Error('该设备已有有效的打印登记或跟踪中的任务。');
    }
    let reviewerId = null;
    if (risk.level === 'supervised') {
      const reviewer = authenticate(input.reviewerLogin, input.reviewerPin);
      if (reviewer.role !== 'admin' || reviewer.id === user.id) throw new Error('请由另一位管理员到场复核。');
      reviewerId = reviewer.id;
    }
    const record = {
      id: randomUUID(), userId: user.id, deviceKey: printer.key, context: pending.context,
      score: risk.score, level: risk.level, factors: risk.issues.map(({ code }) => code),
      priorities: pending.result.priorities, reminderSource: pending.result.reminderSource,
      checks: Object.keys(checklist), reviewerId, status: 'ready', canTrack: printer.canTrack,
      createdAt: time, expiresAt: time + clearanceWindow,
    };
    write((next) => next.records.push(record));
    assessment = undefined;
    return view();
  }

  async function linkJob(input) {
    const user = requireUser();
    const currentSession = session;
    const printer = await readPrinter();
    if (currentSession !== session || !signedIn()) throw new Error('会话已变化，请重新登录。');
    const record = currentRecords(user).find((item) => item.id === input?.id);
    const job = printer.snapshot?.currentJob;
    const key = jobKey(job);
    if (!record || record.status !== 'ready' || now() >= record.expiresAt ||
        record.deviceKey !== printer.key || record.canTrack !== printer.canTrack) {
      throw new Error('没有与当前设备匹配且有效的打印登记。');
    }
    const name = typeof job?.name === 'string' ? job.name.slice(0, 160) : null;
    const matches = printer.canTrack ? key && key === input?.jobId : name && name === input?.jobName;
    if (printer.snapshot.connection !== 'online' || !matches || !isActivePrint(job)) {
      throw new Error('当前任务已变化或任务信息不可用，请重新确认。');
    }
    write((next) => Object.assign(next.records.find((item) => item.id === record.id), {
      status: printer.canTrack ? 'tracking' : 'studio-review', jobId: key, jobName: name, linkedAt: now(),
    }));
    return view();
  }

  function observe(printer) {
    const time = now();
    const job = printer.snapshot?.currentJob;
    const updates = new Map();
    for (const record of db.records) {
      if (!['tracking', 'studio-review'].includes(record.status)) continue;
      if (time - record.linkedAt >= 7 * 24 * hour) {
        updates.set(record.id, { status: 'unconfirmed', endedAt: time });
      } else if (record.status === 'tracking' && record.deviceKey === printer.key && printer.canTrack && printer.snapshot.connection === 'online') {
        if (jobKey(job) === record.jobId && terminal.has(job?.status)) {
          updates.set(record.id, { status: job.status, endedAt: time });
        } else if ((jobKey(job) !== null && jobKey(job) !== record.jobId && isActivePrint(job)) ||
            (!job && printer.snapshot.state === 'idle' && time - record.linkedAt > 30000)) {
          updates.set(record.id, { status: 'unconfirmed', endedAt: time });
        }
      }
    }
    if (updates.size) write((next) => {
      for (const record of next.records) if (updates.has(record.id)) Object.assign(record, updates.get(record.id));
    });
  }

  return {
    bootstrap(login, pin) {
      if (!db.users.length && login && pin) {
        write((next) => next.users.push(newUser({ login, pin, name: '工作站管理员' }, 'admin')));
      }
    },
    view, observe, resetSession,
    async request(action, input) {
      if (actionPending && ['authorize', 'link'].includes(action)) throw new Error('正在处理登记，请稍候。');
      switch (action) {
        case 'view': return view();
        case 'login': {
          const user = authenticate(input?.login, input?.pin);
          resetSession();
          session = { id: user.id, expires: now() + sessionWindow };
          return view();
        }
        case 'logout': resetSession(); return view();
        case 'add-user': {
          requireUser(true);
          const user = newUser(input, input?.role === 'admin' ? 'admin' : 'operator');
          if (db.users.some(({ login }) => login === user.login)) throw new Error('该账号已存在。');
          write((next) => next.users.push(user));
          return view();
        }
        case 'update-user': {
          const actor = requireUser(true);
          const user = db.users.find(({ id }) => id === input?.id);
          if (!user || typeof input.active !== 'boolean' || typeof input.trained !== 'boolean' ||
              (user.id === actor.id && !input.active) || (input.pin && !validPin(input.pin))) {
            throw new Error('请检查账号状态、培训记录和新 PIN。');
          }
          const secret = input.pin ? pinHash(input.pin) : {};
          write((next) => Object.assign(next.users.find(({ id }) => id === user.id),
            { active: input.active, trained: input.trained, ...secret }));
          assessment = undefined;
          assessmentRequest = undefined;
          return view();
        }
        case 'prepare': return prepare(input);
        case 'studio-result': {
          const user = requireUser();
          const currentSession = session;
          const printer = await readPrinter();
          if (currentSession !== session || !signedIn()) throw new Error('会话已变化，请重新登录。');
          const record = currentRecords(user).find(({ id }) => id === input?.id);
          if (record?.status !== 'studio-review' || now() - record.linkedAt >= 7 * 24 * hour ||
              (!terminal.has(input.status) && input.status !== 'unconfirmed')) {
            throw new Error('没有待复核的 Studio 任务，或结果无效。');
          }
          if (input.status !== 'unconfirmed' && (printer.key !== record.deviceKey || printer.canTrack ||
              printer.snapshot.connection !== 'online' || isActivePrint(printer.snapshot.currentJob))) {
            throw new Error('请在对应的 Studio 设备状态页确认任务已结束，或登记为无法核实。');
          }
          const reviewer = authenticate(input.reviewerLogin, input.reviewerPin);
          if (reviewer.role !== 'admin' || reviewer.id === user.id) throw new Error('请由另一位管理员到场复核。');
          write((next) => Object.assign(next.records.find(({ id }) => id === record.id), {
            status: input.status, endedAt: now(), outcomeReviewerId: reviewer.id,
          }));
          return view();
        }
        case 'authorize':
        case 'link':
          actionPending = true;
          try { return await (action === 'authorize' ? authorize(input) : linkJob(input)); }
          finally { actionPending = false; }
        case 'withdraw': {
          const user = requireUser();
          const record = currentRecords(user).find(({ id }) => id === input?.id);
          if (!record || record.status !== 'ready' || now() >= record.expiresAt) {
            throw new Error('只有有效且尚未关联的登记可以撤回。');
          }
          write((next) => Object.assign(next.records.find(({ id }) => id === record.id), {
            status: 'withdrawn', endedAt: now(),
          }));
          return view();
        }
        default: throw new Error('未知的用户操作。');
      }
    },
  };
}
