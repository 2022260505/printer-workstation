import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { simulateDoorController } from '../backend/print-risk.mjs';
import { assessWithModel, createLocalChat } from '../backend/risk-coach.mjs';
import { generateQuiz } from '../backend/training.mjs';
import { createUserRisk, openRiskStore } from '../backend/user-risk.mjs';

const admin = { login: 'admin-lab', pin: '839274' };
const student = { login: 'student', name: 'Student', pin: '694238' };
const reviewer = { reviewerLogin: admin.login, reviewerPin: admin.pin };
const plan = { material: 'PLA', kind: 'standard' };
const checked = ['0', '1'];
const idle = { connection: 'online', state: 'idle' };
const active = { connection: 'online', state: 'busy',
  currentJob: { id: 'job-123', name: 'test model', status: 'printing' } };

function modelDecision({ operator }) {
  return {
    score: operator.trainingVerified ? (operator.completed ? 4 : 17) : 72,
    level: operator.trainingVerified ? 'routine' : 'supervised',
    reasons: ['演示模型依据历史作出评估'],
    checks: ['确认材料', '观察首层'],
  };
}

function fixture({ canTrack = true, assess = modelDecision, door = simulateDoorController(), quiz, presence } = {}) {
  let disk = { version: 1, users: [], records: [] };
  let now = Date.UTC(2026, 11, 4);
  let device = { key: 'PRINTER1', canTrack, snapshot: idle };
  const store = { read: () => structuredClone(disk), write: (next) => { disk = structuredClone(next); } };
  const reload = () => createUserRisk({ store, readPrinter: async () => device, now: () => now, assess, door, quiz, presence });
  const service = reload();
  service.bootstrap(admin.login, admin.pin);
  return {
    service, reload, request: service.request,
    advance: (minutes) => { now += minutes * 60000; },
    change(snapshot, key = 'PRINTER1') {
      device = { key, canTrack, snapshot };
      service.observe(device);
    },
  };
}

test('the simulated door follows presence and checks without gating print registration', async () => {
  let observed = { state: 'empty', people: 0, logins: [] };
  const { request, service } = fixture({ presence: () => observed });
  const device = { key: 'PRINTER1', snapshot: idle };
  assert.equal(service.simulatedDoor(device).reason, '无人操作');
  await request('login', admin);
  const added = await request('add-user', { ...student, initialProficiency: '25-49' });
  const member = added.users.find(({ login }) => login === student.login);
  service.beginFaceEnrollment(member.id).finish();
  await request('update-user', { id: member.id, active: true, trained: true });
  await request('login', student);
  const absentRisk = await request('prepare', plan);
  const absent = await request('authorize', { id: absentRisk.id, checked });
  assert.equal(service.simulatedDoor(device).locked, true);
  await request('withdraw', { id: absent.records[0].id });
  observed = { state: 'single', people: 1, logins: [student.login] };
  assert.equal(service.simulatedDoor(device).reason, '待完成模型评估和打印前检查');
  const risk = await request('prepare', plan);
  assert.equal(service.simulatedDoor(device).locked, true);
  await assert.rejects(request('authorize', { id: risk.id, checked: ['0'] }), /逐项/);
  await request('authorize', { id: risk.id, checked });
  assert.equal(service.simulatedDoor(device).locked, false);
  observed = { state: 'empty', people: 0, logins: [] };
  service.syncCamera();
  assert.equal(service.simulatedDoor(device).reason, '无人操作');
  observed = { state: 'single', people: 1, logins: [student.login] };
  assert.equal(service.simulatedDoor(device).locked, true);
});

async function enroll(request, trained = false) {
  await request('login', admin);
  const view = await request('add-user', student);
  const user = view.users.find(({ login }) => login === student.login);
  if (trained) await request('update-user', { id: user.id, trained, active: true });
  const own = await request('login', student);
  assert.deepEqual(own.users, []);
  assert.equal(Object.hasOwn(own.user, 'hash'), false);
  return user;
}

test('supervised print requires complete checklist, separate reviewer and matching live device and job', async () => {
  const { request, change, reload } = fixture();
  await enroll(request);
  await assert.rejects(request('add-user', student), /权限/);
  const risk = await request('prepare', plan);
  assert.equal(risk.level, 'supervised');
  await assert.rejects(request('authorize', { id: risk.id, checked: [] }), /逐项/);
  await assert.rejects(request('authorize', { id: risk.id, checked, reviewerLogin: student.login,
    reviewerPin: student.pin }), /另一位管理员/);
  change(idle, 'PRINTER2');
  await assert.rejects(request('authorize', { id: risk.id, checked, ...reviewer }), /设备已变化/);
  change(idle);
  const [first, second] = await Promise.allSettled([
    request('authorize', { id: risk.id, checked, ...reviewer }),
    request('authorize', { id: risk.id, checked, ...reviewer }),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  const [{ id }] = first.value.records;
  change(active, 'PRINTER2');
  await assert.rejects(request('link', { id, jobId: active.currentJob.id }), /当前设备匹配/);
  change(active);
  await assert.rejects(request('link', { id, jobId: 'different' }), /已变化/);
  await request('link', { id, jobId: active.currentJob.id });
  await request('logout');
  change({ ...idle, currentJob: { ...active.currentJob, status: 'completed' } }, 'PRINTER2');
  assert.equal((await request('login', student)).records[0].status, 'tracking');
  await request('logout');
  change({ ...idle, currentJob: { ...active.currentJob, status: 'completed' } });
  const reopened = reload();
  assert.equal((await reopened.request('login', admin)).records.length, 0);
  const actual = await reopened.request('login', student);
  assert.equal(actual.records[0].status, 'completed');
  assert.ok(actual.records[0].reviewerId);
  assert.equal(actual.records[0].jobName, 'test model');
});

test('printer blocks and session expiry are independent of model and experience', async () => {
  const { request, change, advance } = fixture();
  await enroll(request, true);
  const risk = await request('prepare', plan);
  assert.equal(risk.source, 'llm');
  change(active);
  await assert.rejects(request('authorize', { id: risk.id, checked }), /在线、空闲/);
  assert.equal((await request('prepare', plan)).level, 'blocked');
  change(idle);
  const next = await request('prepare', plan);
  advance(10);
  await assert.rejects(request('authorize', { id: next.id, checked }), /评估已失效/);
  advance(30);
  assert.equal((await request('view')).user, null);
});

test('Studio outcomes use separate administrator attestation and inform future scores', async () => {
  const { request, change } = fixture({ canTrack: false });
  await enroll(request, true);
  const risk = await request('prepare', plan);
  assert.equal(risk.score, 17);
  const registered = await request('authorize', { id: risk.id, checked });
  const [{ id }] = registered.records;
  change({ ...active, currentJob: { ...active.currentJob, id: null } });
  const linked = await request('link', { id, jobName: active.currentJob.name });
  assert.equal(linked.records[0].status, 'studio-review');
  await assert.rejects(request('studio-result', { id, status: 'completed', ...reviewer }), /任务已结束/);
  change(idle);
  const review = await request('studio-result', { id, status: 'completed', ...reviewer });
  assert.ok(review.records[0].outcomeReviewerId);
  assert.equal(review.records[0].status, 'completed');
  assert.equal(review.records[0].memberRatingEvent.number, 1);
  assert.equal(review.memberRating.pendingCount, 1);
  assert.equal((await request('prepare', plan)).score, 4);
});

test('logout cancels an asynchronous assessment', async () => {
  let receive;
  const modelResponse = new Promise((resolve) => { receive = resolve; });
  const { request } = fixture({ assess: () => modelResponse });
  await enroll(request);
  const inflight = request('prepare', plan);
  await request('logout');
  receive(modelDecision({ operator: {} }));
  await assert.rejects(inflight, /已失效/);
  assert.equal((await request('view')).user, null);
});

test('risk assessment uses model judgment, incorporates device history, and fails closed on invalid output', async (t) => {
  assert.throws(() => createLocalChat('http://example.com/v1', 'coach'), /loopback/);
  let payload;
  let reply = JSON.stringify({ level: 'blocked', score: 96, reasons: ['需要先排查设备故障'], checks: [] });
  const server = createServer(async (request, response) => {
    assert.equal(request.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    payload = JSON.parse(Buffer.concat(chunks));
    response.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const assess = assessWithModel(createLocalChat(new URL('/v1', `http://127.0.0.1:${server.address().port}`), 'coach'));
  const { request, change } = fixture({ assess });
  await enroll(request);
  change({ ...idle, faults: ['HMS_0300_0100_0001_0007'] });
  const result = await request('prepare', plan);
  assert.equal(result.source, 'llm');
  assert.equal(result.level, 'blocked');
  assert.equal(result.score, 96);
  assert.equal(result.door.state, 'simulated');
  await assert.rejects(request('authorize', { id: result.id, checked }), /失效/);
  assert.equal(JSON.parse(payload.messages[1].content).device.history.alerts[0].code, 'HMS_0300_0100_0001_0007');
  assert.equal(JSON.stringify(payload).includes(student.login), false);
  reply = '{"level":"routine"}';
  await assert.rejects(request('prepare', plan), /暂不允许登记/);
});

test('demo questions hide the answer key and store only the current person’s score', async () => {
  const questions = Array.from({ length: 3 }, (_, index) => ({
    text: `题目 ${index + 1}`, choices: ['选项一', '选项二', '选项三'], correct: index, explanation: '参考培训要点。',
  }));
  const { request, service } = fixture({ quiz: () => generateQuiz(async () => JSON.stringify({ questions })) });
  await enroll(request);
  const quiz = await request('training-start');
  assert.equal(quiz.questions.length, 3);
  assert.equal(Object.hasOwn(quiz.questions[0], 'correct'), false);
  const result = await request('training-submit', { id: quiz.id, answers: ['0', '1', '2'] });
  assert.equal(result.score, 3);
  await assert.rejects(request('training-submit', { id: quiz.id, answers: ['0', '1', '2'] }), /当前题目/);
  assert.equal((await request('view')).user.trained, false);
  assert.equal((await request('view')).quizResult.score, 3);
  await request('logout');
  assert.equal(service.assistantExperience('PRINTER1'), null);
  assert.equal((await request('view')).user, null);
  assert.equal((await request('login', admin)).quizResult, null);
});

test('encrypted store delegates persistence and rejects unreadable data', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'workstation-risk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'risk.bin');
  const encryption = {
    encryptString(value) {
      assert.equal(this, encryption);
      return Buffer.from(value).reverse();
    },
    decryptString(value) {
      assert.equal(this, encryption);
      return Buffer.from(value).reverse().toString();
    },
  };
  const store = openRiskStore(file, encryption);
  const data = { ...store.read(), users: [{ name: 'Example' }] };
  store.write(data);
  assert.equal(readFileSync(file).includes(Buffer.from('Example')), false);
  assert.deepEqual(store.read(), data);
  assert.throws(() => openRiskStore(file, { decryptString: () => 'not-json' }).read());
});
