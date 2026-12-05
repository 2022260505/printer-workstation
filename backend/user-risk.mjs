import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { deviceReady, isActivePrint, jobKinds, materials } from './print-risk.mjs';
import { memberProfile } from './member-profile.mjs';
import { confirmedPrintOutcome, memberRatingBasis, memberRatingRubric, taskFaultCodes, validateMemberRating } from './member-rating.mjs';
import { quickQuizContext } from './quick-quiz-content.mjs';
import { reviewTrainingAnswer } from './training-content.mjs';

const hour = 3600000;
const clearanceWindow = 10 * 60000;
const sessionWindow = 30 * 60000;
const loginWindow = 60000;
const memberRatingBackoff = 2 * 60000;
const terminal = new Set(['completed', 'failed', 'cancelled']);
const validLogin = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{2,31}$/.test(value);
const normalizeLogin = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const validPin = (value) => typeof value === 'string' && /^\d{6,12}$/.test(value);
const memberRoles = new Set(['operator', 'admin', 'owner']);
const organizationKinds = new Set(['department', 'association']);
const isManager = (user) => user?.role === 'admin' || user?.role === 'owner';
const groups = (user) => user.organizationIds ?? [];
const withinScope = (actor, organizationIds) => actor.role === 'owner' ||
  (organizationIds.length > 0 && organizationIds.every((id) => groups(actor).includes(id)));
const canManage = (actor, target) => actor.role === 'owner' ||
  (actor.role === 'admin' && target.role === 'operator' && withinScope(actor, groups(target)));

function pinHash(pin, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(pin, salt, 32).toString('hex') };
}

function newUser(input, role, organizationIds = []) {
  const login = normalizeLogin(input?.login);
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!validLogin(login) || !name || name.length > 40 || !validPin(input?.pin)) {
    throw new Error('请输入 3–32 位账号、1–40 字显示名称及 6–12 位数字 PIN。');
  }
  return {
    id: randomUUID(), login, name, role, organizationIds, active: true, trained: false,
    operatorProfile: memberProfile(input), ...pinHash(input.pin),
  };
}

function publicUser(user) {
  const { id, login, name, role, active, trained, faceEnrolled } = user;
  return { id, login, name, role, active, trained, organizationIds: groups(user), faceEnrolled: Boolean(faceEnrolled) };
}

function jobKey(job) {
  return typeof job?.id === 'string' && job.id.length > 0 && job.id.length <= 128 ? job.id : null;
}

function pendingRatingEvents(records) {
  return records.filter(({ memberRatingEvent }) => memberRatingEvent && memberRatingEvent.appliedAt == null)
    .sort((a, b) => a.memberRatingEvent.number - b.memberRatingEvent.number);
}

function saveTaskOutcome(records, record, outcome) {
  if (confirmedPrintOutcome(outcome) && !record.memberRatingEvent) {
    const preceding = records.filter((entry) => entry.userId === record.userId && confirmedPrintOutcome(entry));
    record.memberRatingEvent = { number: preceding.length + 1 };
  }
  Object.assign(record, outcome);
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

export function createUserRisk({ store, readPrinter, assess, door, quiz, scoreMember, presence, enrollNewFace, removeNewFace, now = Date.now }) {
  let db = store.read();
  let session;
  let assessment;
  let assessmentRequest;
  let unlock;
  let pendingQuiz;
  const activeFaults = new Map();
  const ratingRetries = new Map();
  let ratingJob;
  let ratingsStopped = false;
  let actionPending = false;
  let attempts = [];
  let suppressed = [];
  const dummy = pinHash('000000');
  const offline = { state: 'offline', people: 0, logins: [] };
  const camera = () => presence?.() ?? offline;
  const matchesCamera = (user, observation) => Boolean(user.faceEnrolled && observation.logins.includes(user.login));
  const cameraUsers = (observation) => db.users.filter((user) => user.active && matchesCamera(user, observation));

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
    unlock = undefined;
    pendingQuiz = undefined;
  }

  function signedIn() {
    if (session && now() < session.expires) {
      const user = db.users.find(({ id, active }) => id === session.id && active);
      const observation = camera();
      if (user && (!session.camera || (user.role === session.role && matchesCamera(user, observation) &&
          (session.chosen || observation.state === 'single')))) return user;
    }
    resetSession();
    return null;
  }

  function openSession(user, fromCamera = false, chosen = false, pinVerified = false) {
    resetSession();
    session = { id: user.id, role: user.role, camera: fromCamera, chosen, pinVerified, expires: now() + sessionWindow };
  }

  function syncCamera() {
    const observation = camera();
    if (observation.state === 'empty' || (observation.state === 'single' && !suppressed.includes(observation.logins[0]))) {
      suppressed = [];
    }
    const user = signedIn();
    if (!user || !matchesCamera(user, observation)) unlock = undefined;
    if (user) {
      if (session.camera) session.expires = now() + sessionWindow;
      return user.id;
    }
    if (observation.state === 'single') {
      const [match] = cameraUsers(observation);
      if (match && !suppressed.includes(match.login)) {
        openSession(match, true);
        return match.id;
      }
    }
    return null;
  }

  function requireUser(admin = false) {
    const user = signedIn();
    if (!user || (admin && !isManager(user))) throw new Error('请先使用有权限的账号登录。');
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

  function requireMemberEditor(input) {
    const user = requireUser(true);
    if (!session.pinVerified) {
      if (input?.actorId !== user.id) throw new Error('请验证当前管理员的 PIN。');
      authenticate(user.login, input.actorPin);
    }
    return user;
  }

  function currentRecords(user) {
    return db.records.filter((record) => record.userId === user.id);
  }

  function ratingBasis(user, task, records = currentRecords(user)) {
    return memberRatingBasis(user, task, records, db.faults ?? []);
  }

  function ratingView(user, records) {
    const pending = pendingRatingEvents(records);
    const { key, ...latest } = user.memberRating ?? {};
    const { initialRisk, initialProficiency } = memberProfile(null, user.operatorProfile);
    let state = key ? 'current' : 'no-sample';
    if (pending.length) {
      const task = pending[0];
      const retry = ratingRetries.get(user.id);
      if (ratingJob?.taskId === task.id) state = 'running';
      else if (retry?.taskId === task.id && retry.key === ratingBasis(user, task, records).key) state = 'retry';
      else state = 'pending';
    }
    return { state, pendingCount: pending.length, initialRisk, initialProficiency, latest: key ? latest : null };
  }

  function runMemberRating(user, task, basis = ratingBasis(user, task)) {
    if (ratingJob) {
      if (ratingJob.taskId === task.id && ratingJob.key === basis.key) return ratingJob.promise;
      throw new Error('已有模型评分正在进行，请稍后重试。');
    }
    if (!scoreMember || ratingsStopped) throw new Error('评分服务暂不可用，请检查模型设置。');
    const job = { taskId: task.id, key: basis.key };
    ratingJob = job;
    job.promise = Promise.resolve().then(async () => {
      try {
        let scored;
        try { scored = await scoreMember(basis.evidence); }
        catch { throw new Error('评分模型暂不可用或未返回可读数据，请检查模型设置后重试。'); }
        const { output, model } = scored;
        const rating = validateMemberRating(output, basis.evidence);
        if (ratingsStopped) return;
        const current = db.users.find(({ id, active }) => id === user.id && active);
        const currentTask = current && pendingRatingEvents(currentRecords(current))[0];
        if (currentTask?.id !== task.id || ratingBasis(current, currentTask).key !== basis.key) {
          throw new Error('成员档案或评分依据已变化，请重新评分。');
        }
        const refs = new Set(['P01', ...rating.risk.refs, ...rating.proficiency.refs]);
        const citedTasks = basis.recordsInBasis.filter(({ ref }) => refs.has(ref));
        const scoredAt = now();
        write((next) => {
          next.users.find(({ id }) => id === user.id).memberRating = {
            ...rating, key: basis.key, rubric: memberRatingRubric, model,
            taskNumber: task.memberRatingEvent.number, scoredAt, citedTasks,
          };
          next.records.find(({ id }) => id === task.id).memberRatingEvent.appliedAt = scoredAt;
        });
        ratingRetries.delete(user.id);
      } catch (error) {
        ratingRetries.set(user.id, { key: basis.key, taskId: task.id, until: now() + memberRatingBackoff });
        throw error;
      }
    }).finally(() => { ratingJob = undefined; });
    return job.promise;
  }

  function nextMemberRating() {
    const waiting = db.users.filter(({ active }) => active).map((user) => ({
      user, task: pendingRatingEvents(currentRecords(user))[0],
    })).filter(({ task }) => task).sort((a, b) => a.task.endedAt - b.task.endedAt);
    for (const { user, task } of waiting) {
      const basis = ratingBasis(user, task);
      const retry = ratingRetries.get(user.id);
      if (retry?.key !== basis.key || retry.until <= now()) return { user, task, basis };
    }
  }

  async function refreshMemberRatings() {
    while (scoreMember && !ratingJob && !ratingsStopped) {
      const next = nextMemberRating();
      if (!next) return;
      try { await runMemberRating(next.user, next.task, next.basis); }
      catch { /* Keep the previous valid result and retry later. */ }
    }
  }

  async function reviewMemberRating(id) {
    const actor = requireUser(true);
    const currentSession = session;
    const target = db.users.find((user) => user.id === id);
    if (!target?.active || !canManage(actor, target)) throw new Error('没有更新该成员评分的权限。');
    const task = pendingRatingEvents(currentRecords(target))[0];
    if (!task) {
      if (!target.memberRating) throw new Error('暂无待更新的本人打印任务。');
      return view();
    }
    await runMemberRating(target, task);
    const current = signedIn();
    const latest = db.users.find((user) => user.id === id);
    if (session !== currentSession || !current || !latest?.active || !canManage(current, latest)) {
      throw new Error('成员或管理权限已变化，请重新打开成员档案。');
    }
    return view();
  }

  function organizationIds(input, actor, fallback = []) {
    const ids = input?.organizationIds ?? fallback;
    if (!Array.isArray(ids) || ids.length > 50 || new Set(ids).size !== ids.length ||
        ids.some((id) => !(db.organizations ?? []).some((area) => area.id === id))) {
      throw new Error('请选择有效的部门或协会。');
    }
    if (!withinScope(actor, ids)) throw new Error('成员归属超出你的管理范围。');
    return [...ids];
  }

  function preparedOrganization(actor, input, previous) {
    if (actor.role !== 'owner') throw new Error('只有最高管理员可以维护部门和协会。');
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const kind = previous?.kind ?? input?.kind;
    if (!name || name.length > 40 || !organizationKinds.has(kind)) throw new Error('请输入 1–40 字的组织名称。');
    if ((db.organizations ?? []).some((area) => area.kind === kind && area.id !== previous?.id &&
        area.name.normalize('NFKC').toLocaleLowerCase() === name.normalize('NFKC').toLocaleLowerCase())) {
      throw new Error('同类型中已有这个组织名称。');
    }
    return { id: previous?.id ?? randomUUID(), name, kind };
  }

  function saveOrganization(actor, input, previous) {
    const organization = preparedOrganization(actor, input, previous);
    write((next) => {
      next.organizations = [...(next.organizations ?? []).filter(({ id }) => id !== organization.id), organization];
    });
    return view();
  }

  function experience(user, deviceKey) {
    if (!user) return null;
    const history = currentRecords(user);
    const records = history.filter((record) => terminal.has(record.status));
    const profile = memberProfile(null, user.operatorProfile);
    const latest = user.memberRating;
    const recent = records.slice(-8).reverse().map(({ status, context, deviceKey: key, endedAt }) => ({
      status, material: context?.material, kind: context?.kind, onCurrentDevice: key === deviceKey,
      daysAgo: endedAt ? Math.max(0, Math.floor((now() - endedAt) / (24 * hour))) : null,
    }));
    return {
      trainingVerified: user.trained,
      trainingQuiz: user.quizResult ? { score: user.quizResult.score, total: user.quizResult.total, demo: true } : null,
      quickQuiz: quickQuizContext(user.quickQuizProgress),
      completed: records.filter(({ status }) => status === 'completed').length,
      failed: records.filter(({ status }) => status === 'failed').length,
      recent,
      memberContext: {
        note: profile.note || null,
        initialRisk: profile.initialRisk || null,
        initialProficiency: profile.initialProficiency || null,
        pendingTaskCount: pendingRatingEvents(history).length,
        rating: latest ? {
          risk: { score: latest.risk.score, confidence: latest.risk.confidence },
          proficiency: { score: latest.proficiency.score, confidence: latest.proficiency.confidence },
          summary: latest.summary,
        } : null,
      },
    };
  }

  function deviceHistory(deviceKey) {
    if (!deviceKey) return { alerts: [], failedTasks: 0 };
    return {
      alerts: (db.faults ?? []).filter(({ key }) => key === deviceKey).slice(-18).reverse()
        .map(({ code, time }) => ({ code, time: new Date(time).toISOString() })),
      failedTasks: db.records.filter((row) => row.deviceKey === deviceKey && row.status === 'failed').length,
    };
  }

  function decisionBasis(user, printer, context) {
    return {
      operator: experience(user, printer.key),
      task: { material: context.material, kind: context.kind },
      device: { source: printer.snapshot?.source, alerts: printer.snapshot?.faults ?? null, history: deviceHistory(printer.key) },
    };
  }

  function needsUnlockReview(user) {
    const score = user.memberRating?.proficiency?.score;
    if (Number.isInteger(score)) return score < 50;
    const range = memberProfile(null, user.operatorProfile).initialProficiency;
    return range ? Number.parseInt(range, 10) < 50 : !isManager(user);
  }

  function simulatedDoor(printer) {
    const observation = camera();
    const user = signedIn();
    const locked = (reason) => ({ locked: true, reason });
    if (observation.state === 'multiple' && cameraUsers(observation).some(isManager)) {
      return { locked: false, reason: '管理员在场', supervised: true };
    }
    if (!user || !matchesCamera(user, observation)) {
      unlock = undefined;
      return locked(observation.state === 'empty' ? '无人操作' :
        observation.state === 'offline' ? '身份摄像头未接入' : '等待确认现场操作者');
    }
    if (unlock && (unlock.deviceKey !== printer.key || now() >= unlock.expiresAt)) unlock = undefined;
    if (!deviceReady(printer) || printer.snapshot.faults?.length) {
      if (!unlock?.blocked) unlock = undefined;
      return locked(printer.snapshot?.faults?.length ? '设备有当前故障' : '设备未就绪或正在打印');
    }
    if (unlock?.blocked) return locked('本次评估暂缓操作');
    if (needsUnlockReview(user) && !unlock) return locked('待完成模型评估和打印前检查');
    return { locked: false, reason: unlock ? '本次打印检查已通过' : '' };
  }

  function validateAssessment(result) {
    const strings = (array, min) => Array.isArray(array) && array.length >= min && array.length <= 5 &&
      array.every((item) => typeof item === 'string' && item.trim() && item.length <= 220) &&
      new Set(array.map((item) => item.trim())).size === array.length;
    if (!['routine', 'caution', 'supervised', 'blocked'].includes(result?.level) ||
        !Number.isInteger(result.score) || result.score < 0 || result.score > 100 ||
        !strings(result.reasons, 1) || !strings(result.checks, result.level === 'blocked' ? 0 : 1)) {
      throw new Error('模型未返回有效的风险结论，暂不允许登记。请检查设置中的模型 API 后重新评估。');
    }
    return { level: result.level, score: result.score, reasons: result.reasons, checks: result.checks };
  }

  function view() {
    const user = signedIn();
    const observation = camera();
    const candidates = cameraUsers(observation).map(({ id, name, role }) => ({ id, name, role }));
    const identity = { state: observation.state, people: observation.people, candidates };
    if (!user) return { user: null, setupRequired: db.users.length === 0, records: [], users: [], organizations: [], identity };
    const time = now();
    const records = currentRecords(user);
    const ownRating = ratingView(user, records);
    const visibleRecord = (record) => ({
      ...record,
      status: record.status === 'ready' && time >= record.expiresAt ? 'expired' : record.status,
    });
    const managedUsers = new Map(isManager(user) ? db.users
      .filter((entry) => entry.id === user.id || canManage(user, entry))
      .map((entry) => [entry.id, entry]) : []);
    return {
      user: { ...publicUser(user), avatar: user.avatar, nickname: user.nickname ?? '', email: user.email ?? '' },
      memberPinRequired: isManager(user) && !session.pinVerified,
      identity,
      memberRating: ownRating,
      quizResult: user.quizResult ?? null,
      quickQuiz: quickQuizContext(user.quickQuizProgress),
      organizations: (db.organizations ?? []).filter(({ id }) => user.role === 'owner' || groups(user).includes(id)),
      users: [...managedUsers.values()].map((entry) => {
        const history = currentRecords(entry);
        return {
          ...publicUser(entry), avatar: entry.avatar, manageable: canManage(user, entry), operatorProfile: memberProfile(null, entry.operatorProfile),
          memberRating: entry.id === user.id ? ownRating : ratingView(entry, history),
          completed: history.filter(({ status }) => status === 'completed').length,
          failed: history.filter(({ status }) => status === 'failed').length,
        };
      }),
      records: records.slice(-40).reverse().map(visibleRecord),
      managedRecords: isManager(user) ? db.records.filter(({ userId }) => managedUsers.has(userId)).slice(-40).reverse()
        .map((record) => ({ ...visibleRecord(record), memberName: managedUsers.get(record.userId).name })) : [],
    };
  }

  async function prepare(input) {
    requireUser();
    const currentSession = session;
    const material = input?.material;
    const kind = input?.kind;
    if (!materials.includes(material) || typeof kind !== 'string' || !Object.hasOwn(jobKinds, kind)) {
      throw new Error('请选择耗材及任务类型。');
    }
    const request = Symbol();
    assessmentRequest = request;
    assessment = undefined;
    unlock = undefined;
    const printer = await readPrinter();
    const user = signedIn();
    if (!user || currentSession !== session || assessmentRequest !== request) throw new Error('评估已失效，请重新评估。');
    const context = { material, kind, deviceKey: printer.key };
    if (!deviceReady(printer)) return {
      level: 'blocked', score: null, reasons: ['设备须在线、空闲且能够确认设备身份。'], checks: [], source: 'device',
    };
    const basis = decisionBasis(user, printer, context);
    const basisKey = JSON.stringify(basis);
    let decision;
    try { decision = await assess?.(basis); }
    catch { /* Model failure leaves the application without an authorization. */ }
    const current = signedIn();
    if (!current || currentSession !== session || assessmentRequest !== request ||
        JSON.stringify(decisionBasis(current, printer, context)) !== basisKey) {
      throw new Error('评估已失效，请重新评估。');
    }
    const result = { id: randomUUID(), ...validateAssessment(decision), source: 'llm' };
    if (result.level === 'blocked') {
      unlock = { blocked: true, deviceKey: printer.key, expiresAt: now() + clearanceWindow };
      try { result.door = await door?.requestLock({ printerKey: printer.key, assessmentId: result.id }); }
      catch { result.door = { state: 'error', message: '机门适配器未确认请求。' }; }
      return result;
    }
    assessment = { result, context, basis: basisKey, expires: now() + clearanceWindow };
    return result;
  }

  async function authorize(input) {
    requireUser();
    const currentSession = session;
    const pending = assessment;
    if (!pending || pending.result.id !== input?.id || now() >= pending.expires) {
      throw new Error('评估已失效，请重新评估。');
    }
    if (!pending.result.checks.every((_, index) => Array.isArray(input.checked) && input.checked.includes(String(index)))) {
      throw new Error('请逐项完成打印前检查。');
    }
    const printer = await readPrinter();
    const user = signedIn();
    if (!user || currentSession !== session || pending !== assessment || now() >= pending.expires ||
        printer.key !== pending.context.deviceKey) {
      throw new Error('会话、评估或设备已变化，请重新评估。');
    }
    if (!deviceReady(printer)) throw new Error('设备须在线、空闲且没有正在执行的任务。');
    if (JSON.stringify(decisionBasis(user, printer, pending.context)) !== pending.basis) {
      throw new Error('人员或设备历史已变化，请重新评估。');
    }
    const risk = pending.result;
    const time = now();
    if (db.records.some((record) => record.deviceKey === printer.key &&
      (record.status === 'ready' && time < record.expiresAt || ['tracking', 'studio-review'].includes(record.status)))) {
      throw new Error('该设备已有有效的打印登记或跟踪中的任务。');
    }
    let reviewerId = null;
    if (risk.level === 'supervised') {
      const reviewer = authenticate(input.reviewerLogin, input.reviewerPin);
      if (!isManager(reviewer) || reviewer.id === user.id || !withinScope(reviewer, groups(user))) {
        throw new Error('请由管理范围内的另一位管理员到场复核。');
      }
      reviewerId = reviewer.id;
    }
    const record = {
      id: randomUUID(), userId: user.id, deviceKey: printer.key, context: pending.context,
      score: risk.score, level: risk.level, factors: risk.reasons, reminderSource: risk.source,
      checks: risk.checks, reviewerId, status: 'ready', canTrack: printer.canTrack,
      createdAt: time, expiresAt: time + clearanceWindow,
    };
    write((next) => next.records.push(record));
    if (matchesCamera(user, camera())) unlock = { deviceKey: printer.key, expiresAt: record.expiresAt, recordId: record.id };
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
    const codes = new Set(printer.snapshot?.faults ?? []);
    if (job?.status === 'failed') codes.add('PRINT_FAILED');
    const seen = activeFaults.get(printer.key);
    const events = [];
    if (printer.key && printer.snapshot?.connection === 'online') {
      for (const code of codes) {
        if (!seen?.has(code) && !(db.faults ?? []).some((entry) =>
          entry.key === printer.key && entry.code === code && time - entry.time < 60000)) events.push({ key: printer.key, code, time });
      }
    }
    for (const record of db.records) {
      if (!['tracking', 'studio-review'].includes(record.status)) continue;
      if (time - record.linkedAt >= 7 * 24 * hour) {
        updates.set(record.id, { status: 'unconfirmed', endedAt: time });
      } else if (record.status === 'tracking' && record.deviceKey === printer.key && printer.canTrack && printer.snapshot.connection === 'online') {
        if (jobKey(job) === record.jobId && terminal.has(job?.status)) {
          const faultCodes = taskFaultCodes(record, db.faults ?? [], time, codes);
          updates.set(record.id, { status: job.status, endedAt: time, faultCodes });
        } else if ((jobKey(job) !== null && jobKey(job) !== record.jobId && isActivePrint(job)) ||
            (!job && printer.snapshot.state === 'idle' && time - record.linkedAt > 30000)) {
          updates.set(record.id, { status: 'unconfirmed', endedAt: time });
        }
      }
    }
    if (updates.size || events.length) write((next) => {
      for (const record of next.records) if (updates.has(record.id)) saveTaskOutcome(next.records, record, updates.get(record.id));
      if (events.length) next.faults = [...(next.faults ?? []), ...events].slice(-200);
    });
    if (printer.key && printer.snapshot?.connection === 'online') activeFaults.set(printer.key, codes);
    return [...updates.values()].some(confirmedPrintOutcome);
  }

  async function startQuiz() {
    requireUser();
    if (!quiz) throw new Error('请先在设置中配置用于出题的模型。');
    const owner = session;
    const attempt = { id: randomUUID(), expires: now() + sessionWindow };
    pendingQuiz = attempt;
    try { attempt.questions = await quiz(); }
    catch { throw new Error('模型暂时无法出题，请检查 API 设置后重试。'); }
    if (!signedIn() || session !== owner || pendingQuiz !== attempt) throw new Error('考试会话已变化，请重新出题。');
    return {
      id: attempt.id,
      questions: attempt.questions.map(({ text, choices }) => ({ text, choices })),
    };
  }

  function submitQuiz(input) {
    const user = requireUser();
    const attempt = pendingQuiz;
    if (!attempt?.questions || input?.id !== attempt.id || now() >= attempt.expires ||
        !Array.isArray(input.answers) || input.answers.length !== attempt.questions.length ||
        input.answers.some((value) => !/^[0-2]$/.test(value))) throw new Error('请完成当前题目，或重新出题。');
    const score = attempt.questions.filter(({ correct }, index) => correct === Number(input.answers[index])).length;
    const result = { score, total: attempt.questions.length, at: now() };
    write((next) => { next.users.find(({ id }) => id === user.id).quizResult = result; });
    pendingQuiz = undefined;
    assessment = undefined;
    assessmentRequest = undefined;
    return { ...result, explanations: attempt.questions.map((question, index) => ({
      correct: question.correct, explanation: question.explanation, review: reviewTrainingAnswer(question, Number(input.answers[index])),
    })) };
  }

  return {
    bootstrap(login, pin) {
      if (!db.users.length && login && pin) {
        write((next) => next.users.push(newUser({ login, pin, name: '工作站管理员' }, 'owner')));
      } else if (!db.users.some(({ role }) => role === 'owner')) {
        const legacy = db.users.filter(({ role, active }) => role === 'admin' && active);
        const first = legacy.find((entry) => entry.login === normalizeLogin(login)) ?? legacy[0];
        if (first) write((next) => { next.users.find(({ id }) => id === first.id).role = 'owner'; });
      }
    },
    view, observe, resetSession, syncCamera, simulatedDoor, deviceHistory, refreshMemberRatings,
    confirmMemberEditor(actorId, pin) {
      const actor = requireUser(true);
      if (actor.id !== actorId) throw new Error('管理员身份已变化，请重新整理名单。');
      authenticate(actor.login, pin);
    },
    stopMemberRatings() { ratingsStopped = true; },
    beginFaceEnrollment(id, confirmation) {
      const actor = requireMemberEditor(confirmation);
      const owner = session;
      function verify() {
        const current = signedIn();
        const target = db.users.find((entry) => entry.id === id);
        if (session !== owner || current?.id !== actor.id || !target?.active || !canManage(current, target)) {
          throw new Error('成员或管理权限已变化，请重新打开录入。');
        }
        return target;
      }
      const { login } = verify();
      return {
        login,
        verify,
        finish(avatar) {
          verify();
          write((next) => {
            const user = next.users.find((entry) => entry.id === id);
            user.faceEnrolled = true;
            if (avatar) user.avatar = avatar;
          });
          return view();
        },
      };
    },
    assistantExperience(deviceKey) {
      return experience(signedIn(), deviceKey);
    },
    quickQuizActor(id) {
      const user = requireUser();
      if (user.id !== id) throw new Error('操作者已变化，请重新开始快问答。');
      const owner = session;
      const getUser = () => {
        const current = signedIn();
        if (session !== owner || current?.id !== id) throw new Error('操作者已变化，请重新开始快问答。');
        return current;
      };
      return {
        key: `live:${id}`,
        isCurrent: () => Boolean(signedIn() && session === owner),
        profile() {
          const current = getUser();
          const profile = memberProfile(null, current.operatorProfile);
          return { progress: current.quickQuizProgress, experience: {
            trained: current.trained,
            proficiency: current.memberRating?.proficiency?.score ?? profile.initialProficiency,
          } };
        },
        save(progress) {
          getUser();
          write((next) => { next.users.find((entry) => entry.id === id).quickQuizProgress = progress; });
        },
      };
    },
    async request(action, input, photos) {
      if (actionPending && ['authorize', 'link'].includes(action)) throw new Error('正在处理登记，请稍候。');
      switch (action) {
        case 'view': return view();
        case 'bootstrap-owner': {
          if (db.users.length) throw new Error('最高管理员已设置，请登录现有账号。');
          if (input?.pin !== input?.confirmPin) throw new Error('两次输入的 PIN 不一样。');
          const owner = newUser({ login: input?.login, pin: input?.pin, name: '工作站管理员' }, 'owner');
          write((next) => next.users.push(owner));
          openSession(owner, false, true, true);
          return view();
        }
        case 'update-profile': {
          const user = requireUser();
          if (input?.actorId !== user.id) throw new Error('当前身份已变化，请重新打开个人资料。');
          const nickname = typeof input.nickname === 'string' ? input.nickname.trim() : '';
          const email = typeof input.email === 'string' ? input.email.trim() : '';
          if (nickname.length > 24 || /[\x00-\x1f\x7f]/.test(nickname) ||
              email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
            throw new Error('请输入有效的昵称和邮箱。');
          }
          write((next) => Object.assign(next.users.find(({ id }) => id === user.id), { nickname, email }));
          return view();
        }
        case 'login': {
          const user = authenticate(input?.login, input?.pin);
          const observation = camera();
          if (user.role === 'owner' && user.faceEnrolled && !matchesCamera(user, observation)) {
            throw new Error('请先让摄像头确认最高管理员的人脸，再输入 PIN。');
          }
          openSession(user, matchesCamera(user, observation), true, true);
          return view();
        }
        case 'camera-select': {
          const user = cameraUsers(camera()).find(({ id }) => id === input?.id);
          if (!user) throw new Error('现场识别结果已变化，请重新选择。');
          openSession(user, true, true);
          return view();
        }
        case 'logout': {
          suppressed = [...camera().logins];
          resetSession();
          return view();
        }
        case 'add-user': {
          const actor = requireMemberEditor(input);
          const role = input?.role ?? 'operator';
          if (!memberRoles.has(role) || (actor.role !== 'owner' && role !== 'operator')) {
            throw new Error('只有最高管理员可以分配管理员角色。');
          }
          const membership = organizationIds(input, actor);
          const newOrganization = input?.newOrganization ? preparedOrganization(actor, input.newOrganization) : null;
          if (newOrganization) membership.push(newOrganization.id);
          if (role === 'admin' && !membership.length) throw new Error('请为管理员分配至少一个部门或协会。');
          const user = newUser(input, role, membership);
          if (db.users.some(({ login }) => login === user.login)) throw new Error('该账号已存在。');
          try {
            if (enrollNewFace) {
              if (!photos?.length) throw new Error('请先选择用于人脸登录的照片。');
              const editorSession = session;
              user.avatar = await enrollNewFace(user.login, photos);
              user.faceEnrolled = true;
              const current = signedIn();
              if (editorSession !== session || !isManager(current) || !withinScope(current, membership) ||
                  (current.role !== 'owner' && role !== 'operator')) {
                throw new Error('管理员身份或权限已变化，请重新录入成员。');
              }
            }
            if (newOrganization) preparedOrganization(actor, newOrganization);
            write((next) => {
              if (newOrganization) next.organizations = [...(next.organizations ?? []), newOrganization];
              next.users.push(user);
            });
          } catch (error) {
            if (user.faceEnrolled && removeNewFace) {
              try { await removeNewFace(user.login); }
              catch { throw new Error('成员保存失败，且无法清理人脸模板。请联系本机管理员。'); }
            }
            throw error;
          }
          return view();
        }
        case 'update-user': {
          const actor = requireMemberEditor(input);
          const user = db.users.find(({ id }) => id === input?.id);
          if (!user || !canManage(actor, user)) throw new Error('没有管理该成员的权限。');
          const role = input.role ?? user.role;
          if (!memberRoles.has(role) || (actor.role !== 'owner' && role !== user.role) ||
              (user.id === actor.id && (role !== user.role || !input.active))) {
            throw new Error('无法变更该角色或停用当前管理账号。');
          }
          const name = input.name === undefined ? user.name : typeof input.name === 'string' ? input.name.trim() : '';
          const membership = organizationIds(input, actor, groups(user));
          if (!name || name.length > 40 || typeof input.active !== 'boolean' || typeof input.trained !== 'boolean' ||
              (role === 'admin' && !membership.length && (user.role !== 'admin' || groups(user).length)) ||
              (input.pin && !validPin(input.pin))) {
            throw new Error('请检查账号状态、培训记录和新 PIN。');
          }
          const secret = input.pin ? pinHash(input.pin) : {};
          const operatorProfile = memberProfile(input, user.operatorProfile);
          write((next) => Object.assign(next.users.find(({ id }) => id === user.id),
            { name, role, organizationIds: membership, active: input.active, trained: input.trained, operatorProfile, ...secret }));
          assessment = undefined;
          assessmentRequest = undefined;
          return view();
        }
        case 'refresh-member-rating': return reviewMemberRating(input?.id);
        case 'add-organization': return saveOrganization(requireUser(true), input);
        case 'rename-organization': {
          const actor = requireUser(true);
          const area = (db.organizations ?? []).find(({ id }) => id === input?.id);
          if (!area) throw new Error('该部门或协会不存在。');
          return saveOrganization(actor, input, area);
        }
        case 'prepare': return prepare(input);
        case 'training-start': return startQuiz();
        case 'training-submit': return submitQuiz(input);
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
          if (!isManager(reviewer) || reviewer.id === user.id || !withinScope(reviewer, groups(user))) {
            throw new Error('请由管理范围内的另一位管理员到场复核。');
          }
          const endedAt = now();
          const reported = printer.key === record.deviceKey ? printer.snapshot?.faults ?? [] : [];
          const faultCodes = taskFaultCodes(record, db.faults ?? [], endedAt, reported);
          write((next) => saveTaskOutcome(next.records, next.records.find(({ id }) => id === record.id), {
            status: input.status, endedAt, outcomeReviewerId: reviewer.id, faultCodes,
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
          if (unlock?.recordId === record.id) unlock = undefined;
          return view();
        }
        default: throw new Error('未知的用户操作。');
      }
    },
  };
}
