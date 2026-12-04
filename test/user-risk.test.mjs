import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checklist } from '../backend/print-risk.mjs';
import { createRiskCoach } from '../backend/risk-coach.mjs';
import { createUserRisk, openRiskStore } from '../backend/user-risk.mjs';

const admin = { login: 'admin-lab', pin: '839274' };
const student = { login: 'student', name: 'Student', pin: '694238' };
const reviewer = { reviewerLogin: admin.login, reviewerPin: admin.pin };
const plan = { material: 'PLA', kind: 'standard' };
const checked = Object.keys(checklist);
const idle = { connection: 'online', state: 'idle' };
const active = { connection: 'online', state: 'busy',
  currentJob: { id: 'job-123', name: 'test model', status: 'printing' } };

function fixture({ canTrack = true, coach } = {}) {
  let disk = { version: 1, users: [], records: [] };
  let now = Date.UTC(2026, 11, 4);
  let device = { key: 'PRINTER1', canTrack, snapshot: idle };
  const store = { read: () => structuredClone(disk), write: (next) => { disk = structuredClone(next); } };
  const reload = () => createUserRisk({ store, readPrinter: async () => device, now: () => now, coach });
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
  const { request, change, advance } = fixture({ coach: async () => { throw Error('timeout'); } });
  await enroll(request, true);
  const risk = await request('prepare', plan);
  assert.equal(risk.reminderSource, 'rules');
  assert.deepEqual(new Set(risk.priorities), new Set(checked));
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
  assert.equal(risk.score, 25);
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
  assert.equal((await request('prepare', plan)).score, 0);
});

test('logout cancels an asynchronous assessment', async () => {
  let receive;
  const modelResponse = new Promise((resolve) => { receive = resolve; });
  const { request } = fixture({ coach: () => modelResponse });
  await enroll(request);
  const inflight = request('prepare', plan);
  await request('logout');
  receive(['material', 'firstLayer']);
  await assert.rejects(inflight, /已失效/);
  assert.equal((await request('view')).user, null);
});

test('risk coach sends only structured context, rejects non-loopback and invalid responses', async (t) => {
  assert.throws(() => createRiskCoach('http://example.com/v1', 'coach'), /loopback/);
  let payload;
  let reply = '{"priorities":["plate","material"]}';
  const server = createServer(async (request, response) => {
    assert.equal(request.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    payload = JSON.parse(Buffer.concat(chunks));
    response.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const coach = createRiskCoach(new URL('/v1', `http://127.0.0.1:${server.address().port}`), 'coach');
  const { request } = fixture({ coach });
  await enroll(request);
  const result = await request('prepare', plan);
  assert.equal(result.reminderSource, 'llm');
  assert.equal(result.level, 'supervised');
  assert.deepEqual(result.priorities.slice(0, 2), ['plate', 'material']);
  assert.deepEqual(Object.keys(JSON.parse(payload.messages[1].content)), ['memory', 'factors', 'context']);
  assert.equal(JSON.stringify(payload).includes(student.login), false);
  reply = '{"priorities":["printer","printer"]}';
  assert.equal((await request('prepare', plan)).reminderSource, 'rules');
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
