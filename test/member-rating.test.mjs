import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { memberRatingBasis, rateMemberWithModel, validateMemberRating } from '../backend/member-rating.mjs';
import { createLocalChat } from '../backend/risk-coach.mjs';
import { createUserRisk } from '../backend/user-risk.mjs';

const day = 86400000;
const time = Date.UTC(2026, 11, 4);
const owner = { login: 'lab-owner', pin: '928373' };
const operator = { login: 'print-student', name: '测试成员', pin: '697481' };
const alertCode = 'HMS_0300_0100_0001_0007';

function exampleRating() {
  return {
    risk: { score: null, confidence: 'low', reason: '现有任务不能证明个人操作风险。', refs: ['P01'] },
    proficiency: { score: 35, confidence: 'low', reason: '标准流程有实际记录。', refs: ['P01'] },
    summary: '标准流程有实操记录，复杂任务尚需观察。',
  };
}

test('new task is the only update event, with a bounded and anonymous reference window', () => {
  const user = { id: 'member-1', login: 'internal-user-name', name: '姓名字段', role: 'owner', trained: true };
  const records = Array.from({ length: 32 }, (_, index) => ({
    id: `record-${index}`, userId: user.id, status: 'completed', endedAt: time - index * 60000,
    linkedAt: time - index * 60000 - 1000, deviceKey: 'serial-private', jobName: 'job title private',
    context: { material: 'PETG', kind: 'complex' }, canTrack: true,
  }));
  const [newest] = records;
  const trigger = { ...newest, memberRatingEvent: { number: 33 } };
  const filtered = [trigger, ...records.slice(1).reverse()].concat(
    { ...newest, id: 'other', userId: 'member-2' },
    { ...newest, id: 'future', endedAt: time + 1 },
    { ...newest, id: 'old', endedAt: time - 10 * day - 1 },
    { ...newest, id: 'unknown', status: 'unconfirmed' },
    { ...newest, id: 'next-queued', memberRatingEvent: { number: 34 } },
  );
  const faults = [
    { key: 'serial-private', code: alertCode, time: time - 50 },
    { key: 'serial-private', code: 'PRINT_FAILED', time },
    { key: 'serial-private', code: 'PRINT_12345678', time: time - 2000 },
    { key: 'other-device', code: 'PRINT_87654321', time },
  ];
  const basis = memberRatingBasis(user, trigger, filtered, faults);
  assert.equal(basis.evidence.tasks.length, 20);
  assert.deepEqual(basis.evidence.tasks[0], {
    ref: 'P01', timeBand: 'new-result', outcome: 'completed', material: 'PETG', complexity: 'complex',
    source: 'printer-telemetry', preflightReviewed: false, concurrentDeviceAlerts: [alertCode],
  });
  assert.equal(basis.recordsInBasis.at(-1).id, 'record-19');
  assert.doesNotMatch(JSON.stringify(basis.evidence), /internal-user-name|姓名字段|owner|serial-private|job title private|record-0/);
  assert.equal(memberRatingBasis({ ...user, name: '改名' }, trigger, [...filtered].reverse(), faults).key, basis.key);
  const boundaries = [
    { ...newest, id: 'four-days', endedAt: time - 4 * day },
    { ...newest, id: 'five-days', endedAt: time - 5 * day },
    { ...newest, id: 'ten-days', endedAt: time - 10 * day },
    { ...newest, id: 'outside-window', endedAt: time - 10 * day - 1 },
  ];
  const priorMember = { ...user, memberRating: exampleRating() };
  const calibrated = memberRatingBasis(priorMember, { ...trigger, memberRatingEvent: { number: 20 } }, boundaries, []);
  assert.deepEqual(calibrated.evidence.progress, { taskNumber: 20, phase: 'calibration' });
  assert.equal(calibrated.evidence.previous.proficiency.score, 35);
  assert.deepEqual(calibrated.evidence.tasks.map(({ timeBand }) => timeBand),
    ['new-result', 'last-4-days', 'days-5-to-10', 'days-5-to-10']);
  const ongoing = memberRatingBasis(user, { ...trigger, memberRatingEvent: { number: 21 } }, boundaries, []);
  assert.deepEqual(ongoing.evidence.progress, { taskNumber: 21, phase: 'ongoing' });
});

test('model request uses the fixed rubric and rejects unsupported scores and task references', async (t) => {
  let payload;
  const reply = exampleRating();
  const server = createServer(async (request, response) => {
    assert.equal(request.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    payload = JSON.parse(Buffer.concat(chunks));
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const chat = createLocalChat(`http://127.0.0.1:${server.address().port}/v1`, 'rating-test');
  const evidence = { tasks: [{ ref: 'P01', outcome: 'completed', complexity: 'standard' }] };
  const scored = await rateMemberWithModel(chat, evidence);
  assert.equal(payload.temperature, 0);
  assert.equal(payload.model, 'rating-test');
  assert.match(payload.messages[0].content, /两个独立指标/);
  assert.match(payload.messages[0].content, /不能直接归责给成员/);
  assert.match(payload.messages[0].content, /缺少样本、缺少培训记录或缺席不扣分/);
  assert.deepEqual(JSON.parse(payload.messages[1].content), evidence);
  assert.deepEqual(validateMemberRating(scored, evidence), reply);
  for (const invalid of [
    { refs: ['P02'] }, { refs: ['P01', 'P01'] }, { refs: [] }, { score: 36 }, { score: 105 },
    { score: null, confidence: 'high' },
  ]) {
    assert.throws(() => validateMemberRating({
      ...reply, proficiency: { ...reply.proficiency, ...invalid },
    }, evidence), /模型评分格式无效/);
  }
  const carried = { ...reply, proficiency: { ...reply.proficiency, refs: [] } };
  assert.deepEqual(validateMemberRating(carried, { ...evidence, previous: reply }), carried);
  assert.throws(() => validateMemberRating({
    ...carried, proficiency: { ...carried.proficiency, score: 50, refs: ['P02'] },
  }, { ...evidence, previous: reply, tasks: [...evidence.tasks, { ref: 'P02' }] }), /模型评分格式无效/);
});

function fixture() {
  let db = { version: 1, users: [], records: [] };
  const store = { read: () => structuredClone(db), write: (next) => { db = structuredClone(next); } };
  let clock = time;
  const idle = { connection: 'online', state: 'idle' };
  let device = { key: 'PRINTER1', canTrack: true, snapshot: idle };
  const received = [];
  let evaluate = async () => ({ output: exampleRating(), model: 'rating-test' });
  let preflightBasis;
  const open = () => createUserRisk({
    store, now: () => clock, readPrinter: async () => device,
    scoreMember(basis) {
      received.push(basis);
      return evaluate(basis);
    },
    assess(basis) {
      preflightBasis = basis;
      return { level: 'routine', score: 15, reasons: ['现场无告警'], checks: ['确认打印板'] };
    },
  });
  const service = open();
  service.bootstrap(owner.login, owner.pin);
  return {
    store, service, open, received,
    useModel: (model) => { evaluate = model; },
    preflight: () => preflightBasis,
    advance: (duration) => { clock += duration; },
    snapshot(snapshot, observer = service) {
      device = { ...device, snapshot };
      return observer.observe(device);
    },
  };
}

async function enroll(fixture) {
  const { service } = fixture;
  await service.request('login', owner);
  const view = await service.request('add-user', {
    ...operator, operatorNote: '熟悉标准任务', initialRisk: '25-49', initialProficiency: '50-74',
  });
  return view.users.find(({ login }) => login === operator.login);
}

async function print(fixture) {
  const { service } = fixture;
  fixture.snapshot({ connection: 'online', state: 'idle' }, service);
  await service.request('login', operator);
  const assessment = await service.request('prepare', { material: 'PLA', kind: 'standard' });
  const { records: [record] } = await service.request('authorize', { id: assessment.id, checked: ['0'] });
  const job = { id: `job-${record.id}`, name: 'local-print' };
  fixture.snapshot({ connection: 'online', state: 'busy', currentJob: { ...job, status: 'printing' } }, service);
  await service.request('link', { id: record.id, jobId: job.id });
  const terminal = { connection: 'online', state: 'idle', currentJob: { ...job, status: 'failed' }, faults: [alertCode] };
  assert.equal(fixture.snapshot(terminal, service), true);
  assert.equal(fixture.snapshot(terminal, service), false);
}

test('a first result updates the archive once and the saved score remains after inactivity', async () => {
  const bench = fixture();
  const { service, open, received, advance } = bench;
  const member = await enroll(bench);
  assert.equal(member.memberRating.state, 'no-sample');
  assert.equal(member.memberRating.initialRisk, '25-49');
  await assert.rejects(service.request('refresh-member-rating', { id: member.id }), /暂无/);
  await print(bench);
  assert.equal((await service.request('view')).memberRating.state, 'pending');
  assert.equal((await service.request('view')).user.trained, false);
  assert.deepEqual((await service.request('view')).records[0].faultCodes, [alertCode]);
  await assert.rejects(service.request('refresh-member-rating', { id: member.id }), /权限/);

  let finish;
  bench.useModel(() => new Promise((resolve) => { finish = resolve; }));
  const automatic = service.refreshMemberRatings();
  await service.request('login', owner);
  const manual = service.request('refresh-member-rating', { id: member.id });
  const revised = exampleRating();
  revised.risk = { ...revised.risk, score: 85 };
  finish({ model: 'rating-test', output: revised });
  const [, view] = await Promise.all([automatic, manual]);
  const score = view.users.find(({ id }) => id === member.id).memberRating;
  assert.equal(received.length, 1);
  assert.deepEqual(received[0].progress, { taskNumber: 1, phase: 'calibration' });
  assert.equal(received[0].previous, null);
  assert.equal(received[0].administrator.note, '熟悉标准任务');
  assert.deepEqual(received[0].tasks[0].concurrentDeviceAlerts, [alertCode]);
  assert.equal(score.state, 'current');
  assert.equal(score.latest.risk.score, 85);
  assert.equal(score.latest.proficiency.score, 35);
  assert.equal(score.latest.taskNumber, 1);
  assert.equal(score.latest.citedTasks[0].ref, 'P01');
  await service.refreshMemberRatings();
  await service.request('refresh-member-rating', { id: member.id });

  const restarted = open();
  await restarted.refreshMemberRatings();
  const self = await restarted.request('login', operator);
  assert.equal(self.memberRating.latest.scoredAt, score.latest.scoredAt);
  assert.deepEqual(self.users, []);
  assert.equal(received.length, 1);
  assert.equal(restarted.assistantExperience('PRINTER1').memberContext.rating.proficiency.score, 35);
  const next = await restarted.request('prepare', { material: 'PLA', kind: 'standard' });
  assert.equal(bench.preflight().operator.memberContext.rating.risk.score, 85);
  assert.equal(next.level, 'routine');
  assert.equal(next.score, 15);

  advance(10 * day + 1);
  const inactive = await restarted.request('login', operator);
  assert.equal(inactive.memberRating.state, 'current');
  assert.equal(inactive.memberRating.latest.risk.score, 85);
  assert.equal(restarted.assistantExperience('PRINTER1').memberContext.rating.risk.score, 85);
  await restarted.refreshMemberRatings();
  assert.equal(received.length, 1);
});

test('multiple assigned results waiting across a restart are applied separately with the accumulated context', async () => {
  const bench = fixture();
  const { service, received, open, advance, store } = bench;
  await enroll(bench);
  await print(bench);
  advance(11 * day);
  await print(bench);
  advance(11 * day);
  await print(bench);
  assert.equal((await service.request('view')).memberRating.pendingCount, 3);
  assert.equal(received.length, 0);

  const restarted = open();
  bench.useModel(async (input) => ({
    output: { ...exampleRating(), summary: `已处理任务 ${input.progress.taskNumber}` },
    model: 'rating-test',
  }));
  await restarted.refreshMemberRatings();
  assert.deepEqual(received.map(({ progress }) => progress.taskNumber), [1, 2, 3]);
  assert.deepEqual(received.map(({ tasks }) => tasks.length), [1, 1, 1]);
  assert.deepEqual(received.map(({ previous }) => previous?.summary ?? null), [null, '已处理任务 1', '已处理任务 2']);
  const view = await restarted.request('login', operator);
  assert.equal(view.memberRating.pendingCount, 0);
  assert.equal(view.memberRating.latest.taskNumber, 3);
  assert.equal(view.memberRating.latest.summary, '已处理任务 3');
  assert.equal(store.read().records.filter(({ memberRatingEvent }) => memberRatingEvent?.appliedAt != null).length, 3);
  await open().refreshMemberRatings();
  assert.equal(received.length, 3);
});

test('a new result arriving during a model call waits for that task to finish applying', async () => {
  const bench = fixture();
  await enroll(bench);
  await print(bench);
  let finishFirst;
  bench.useModel(async (input) => {
    if (input.progress.taskNumber === 1) return new Promise((resolve) => { finishFirst = resolve; });
    return { output: { ...exampleRating(), summary: '已合并第二次任务' }, model: 'rating-test' };
  });
  const processing = bench.service.refreshMemberRatings();
  await print(bench);
  assert.equal((await bench.service.request('view')).memberRating.pendingCount, 2);
  finishFirst({ output: { ...exampleRating(), summary: '已合并第一次任务' }, model: 'rating-test' });
  await processing;
  assert.deepEqual(bench.received.map(({ progress }) => progress.taskNumber), [1, 2]);
  assert.equal(bench.received[1].previous.summary, '已合并第一次任务');
  assert.equal((await bench.service.request('view')).memberRating.latest.summary, '已合并第二次任务');
});

test('an existing result is reference material for the next confirmed task', async () => {
  const bench = fixture();
  const member = await enroll(bench);
  const archived = bench.store.read();
  archived.records.push({
    id: 'before-upgrade', userId: member.id, status: 'completed', endedAt: time - day,
    context: { material: 'PLA', kind: 'standard' },
  });
  bench.store.write(archived);
  const upgraded = bench.open();
  await upgraded.refreshMemberRatings();
  assert.equal(bench.received.length, 0);
  await print({ ...bench, service: upgraded });
  await upgraded.refreshMemberRatings();
  assert.deepEqual(bench.received[0].progress, { taskNumber: 2, phase: 'calibration' });
  assert.equal(bench.received[0].tasks[1].timeBand, 'last-4-days');
});

test('outdated or invalid model replies cannot replace the last verified rating', async () => {
  const bench = fixture();
  const { service, received, advance } = bench;
  const member = await enroll(bench);
  await print(bench);
  await service.refreshMemberRatings();
  await service.request('login', owner);
  const edit = { id: member.id, active: true, trained: false };
  await assert.rejects(service.request('update-user', { ...edit, initialRisk: '11-15' }), /区间/);
  await assert.rejects(service.request('update-user', { ...edit, operatorNote: '字'.repeat(241) }), /240/);
  await print(bench);
  await service.request('login', owner);
  await service.request('update-user', { ...edit, operatorNote: '熟悉不同耗材' });
  let finish;
  bench.useModel(() => new Promise((resolve) => { finish = resolve; }));
  const outdated = service.request('refresh-member-rating', { id: member.id });
  await service.request('update-user', { ...edit, operatorNote: '已做过多材料测试' });
  finish({ model: 'rating-test', output: exampleRating() });
  await assert.rejects(outdated, /评分依据已变化/);
  bench.useModel(async () => ({ model: 'rating-test', output: {} }));
  const rating = (view) => view.users.find(({ id }) => id === member.id).memberRating;
  assert.equal(rating(await service.request('view')).state, 'pending');
  await assert.rejects(service.request('refresh-member-rating', { id: member.id }), /操作摘要/);
  const retrying = rating(await service.request('view'));
  assert.equal(retrying.state, 'retry');
  assert.equal(retrying.latest.proficiency.score, 35);
  await service.refreshMemberRatings();
  assert.equal(received.length, 3);
  advance(2 * 60000);
  bench.useModel(async () => ({ model: 'rating-test', output: exampleRating() }));
  await service.refreshMemberRatings();
  assert.equal(rating(await service.request('view')).state, 'current');
  assert.equal(received.length, 4);
  assert.equal(received.at(-1).administrator.note, '已做过多材料测试');
});
