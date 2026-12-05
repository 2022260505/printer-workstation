import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresence } from '../backend/identity-monitor.mjs';
import { createUserRisk } from '../backend/user-risk.mjs';
import { normalizePrintReport } from '../backend/printer.mjs';
import { createWorkstationAssistant } from '../backend/workstation-assistant.mjs';

test('camera observations normalize candidates and expire without fresh matching frames', () => {
  let time = 0;
  const presence = createPresence({ now: () => time });
  assert.equal(presence.snapshot().state, 'offline');
  presence.refresh({ state: 'matched', login: 'student' });
  assert.deepEqual(presence.snapshot(), { state: 'single', people: 1, logins: ['student'] });
  presence.refresh({ state: 'unknown', people: 2 });
  assert.deepEqual(presence.snapshot(), { state: 'multiple', people: 2, logins: [] });
  presence.refresh({ state: 'multiple', people: 2, logins: ['student', 'student', null, 'club-admin'] });
  assert.deepEqual(presence.snapshot().logins, ['student', 'club-admin']);
  time += 4500;
  assert.equal(presence.snapshot().state, 'offline');
});

test('camera sessions require enrolled members and select the operator separately from a companion manager', async () => {
  const presence = createPresence();
  let db = { version: 1, users: [], records: [] };
  const store = { read: () => structuredClone(db), write: (value) => { db = structuredClone(value); } };
  const service = createUserRisk({ store, presence: presence.snapshot });
  const { request } = service;
  const owner = { login: 'lab-owner', pin: '123456' };
  const student = { login: 'student', pin: '234567', name: '普通成员' };
  const admin = { login: 'club-admin', pin: '345678', name: '天文协会管理员' };
  service.bootstrap(owner.login, owner.pin);
  const ownerId = (await request('login', owner)).user.id;
  const { organizations } = await request('add-organization', { kind: 'association', name: '天文协会' });
  await request('add-user', student);
  const { users } = await request('add-user', { ...admin, role: 'admin', organizationIds: [organizations[0].id] });
  const studentId = users.find(({ login }) => login === student.login).id;
  const adminId = users.find(({ login }) => login === admin.login).id;
  service.beginFaceEnrollment(ownerId).finish();
  service.beginFaceEnrollment(adminId).finish();
  await request('logout');

  presence.refresh({ state: 'matched', login: student.login });
  assert.equal(service.syncCamera(), null);
  assert.deepEqual(service.view().identity.candidates, []);
  presence.refresh({ state: 'matched', login: 'unregistered' });
  assert.equal(service.syncCamera(), null);
  await assert.rejects(request('camera-select', { id: studentId }), /识别结果已变化/);
  await assert.rejects(request('login', owner), /现场|摄像头/);
  presence.refresh({ state: 'matched', login: owner.login });
  assert.equal(service.syncCamera(), ownerId);
  assert.equal(service.view().memberPinRequired, true);
  assert.throws(() => service.beginFaceEnrollment(studentId), /PIN/);
  service.beginFaceEnrollment(studentId, { actorId: ownerId, actorPin: owner.pin }).finish();
  presence.refresh({ state: 'unknown', people: 0 });
  assert.equal(service.view().user, null);

  presence.refresh({ state: 'matched', login: student.login });
  assert.equal(service.syncCamera(), studentId);
  assert.equal(service.view().user.id, studentId);
  presence.refresh({ state: 'multiple', people: 2, logins: [student.login, admin.login] });
  assert.equal(service.syncCamera(), null);
  assert.deepEqual(service.simulatedDoor({}), { locked: false, reason: '管理员在场', supervised: true });
  assert.equal(service.view().identity.candidates.length, 2);
  assert.equal((await request('camera-select', { id: studentId })).user.role, 'operator');
  assert.equal((await request('camera-select', { id: adminId })).user.role, 'admin');
  const newMember = { login: 'second-student', pin: '456789', name: '成员二', organizationIds: [organizations[0].id] };
  await assert.rejects(request('add-user', newMember), /PIN/);
  await assert.rejects(request('add-user', { ...newMember, actorId: adminId, actorPin: '000000' }), /PIN/);
  const added = await request('add-user', { ...newMember, actorId: adminId, actorPin: admin.pin });
  const addedId = added.users.find(({ login }) => login === newMember.login).id;
  const update = { id: addedId, active: true, trained: true };
  await assert.rejects(request('update-user', update), /PIN/);
  assert.equal((await request('update-user', { ...update, actorId: adminId, actorPin: admin.pin }))
    .users.find(({ id }) => id === addedId).trained, true);
  presence.refresh({ state: 'matched', login: student.login });
  assert.equal(service.syncCamera(), studentId);
  await request('logout');
  assert.equal(service.syncCamera(), null);
  presence.refresh({ state: 'unknown', people: 0 });
  service.syncCamera();
  presence.refresh({ state: 'matched', login: student.login });
  assert.equal(service.syncCamera(), studentId);
  presence.refresh(null);
  assert.equal(service.view().user, null);
  assert.equal((await request('login', student)).user.id, studentId);
});

test('MQTT fault normalization and assistant context preserve device codes and training history', async () => {
  const printer = normalizePrintReport({ gcode_state: 'FAILED', hms: [{ attr: 50331904, code: 65543 }], print_error: 0x0300801A }, 0);
  assert.deepEqual(printer.faults, ['HMS_0300_0100_0001_0007', 'PRINT_0300801A']);
  const deviceHistory = { alerts: [{ code: printer.faults[0], time: '2026-12-04T00:00:00.000Z' }], failedTasks: 2 };
  const experience = { trainingVerified: true, completed: 12, failed: 3 };
  const assistant = createWorkstationAssistant({
    readContext: async () => ({ printer, experience, deviceHistory }),
    consult: () => { throw new Error('Model said not to consult'); },
    model: (messages) => {
      const { local } = JSON.parse(messages.at(-1).content);
      assert.deepEqual(local.operatorExperience, experience);
      assert.deepEqual(local.printerFaults.recorded, deviceHistory);
      return { text: '简短回答和现场提醒', calls: [] };
    },
  });
  assert.match((await assistant([{ role: 'user', content: '怎么处理这次故障' }])).reply, /简短回答/);
});
