import { createUserRisk } from '../backend/user-risk.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

const owner = { login: 'lab-owner', pin: '123456' };
const administrator = { login: 'club-admin', pin: '456789', name: '协会管理员' };
const operator = { login: 'club-member', pin: '654321', name: '普通成员' };

function fixture(options) {
  let disk = { version: 1, users: [], records: [] };
  const store = { read: () => structuredClone(disk), write: (data) => { disk = structuredClone(data); } };
  const open = () => createUserRisk({ store, ...options });
  const service = open();
  service.bootstrap(owner.login, owner.pin);
  return { service, open, request: service.request, snapshot: store.read, load: store.write };
}

test('an empty portable database can set its first owner exactly once', async () => {
  const { open, load } = fixture();
  load({ version: 1, users: [], records: [] });
  const { request } = open();
  assert.equal((await request('view')).setupRequired, true);
  await assert.rejects(request('bootstrap-owner', { ...owner, confirmPin: '111111' }), /不一样/);
  const created = await request('bootstrap-owner', { ...owner, confirmPin: owner.pin });
  assert.equal(created.user.role, 'owner');
  assert.equal(created.user.login, owner.login);
  await assert.rejects(request('bootstrap-owner', { ...operator, confirmPin: operator.pin }), /已设置/);
  assert.equal((await open().request('login', owner)).user.id, created.user.id);
});

test('personal edits preserve the real name and task history respects member scope', async () => {
  const { request, snapshot, load, open } = fixture();
  const ownerView = await request('login', owner);
  const areaView = await request('add-organization', { kind: 'association', name: '创客协会' });
  const organizationIds = [areaView.organizations[0].id];
  await request('add-user', { ...administrator, role: 'admin', organizationIds });
  await request('add-user', { ...operator, organizationIds });
  const data = snapshot();
  const member = data.users.find(({ login }) => login === operator.login);
  member.avatar = 'enrolled-portrait';
  data.records.push({ id: 'owner-task', userId: ownerView.user.id, status: 'pending' },
    { id: 'member-task', userId: member.id, status: 'pending' });
  load(data);
  const next = open().request;
  const own = await next('login', operator);
  assert.equal(own.user.avatar, 'enrolled-portrait');
  assert.deepEqual(own.records.map(({ id }) => id), ['member-task']);
  assert.deepEqual(own.managedRecords, []);
  await assert.rejects(next('update-profile', { actorId: ownerView.user.id, nickname: '错误账号' }), /身份/);
  const edited = await next('update-profile', { actorId: member.id, name: '伪造实名', nickname: '新版昵称', email: 'member@example.com' });
  assert.equal(edited.user.name, operator.name);
  assert.equal(edited.user.nickname, '新版昵称');
  assert.equal((await open().request('login', operator)).user.email, 'member@example.com');
  const scoped = await next('login', administrator);
  assert.deepEqual(scoped.managedRecords.map(({ id }) => id), ['member-task']);
  assert.equal(scoped.users.find(({ id }) => id === member.id).email, undefined);
  assert.equal((await next('login', owner)).managedRecords.length, 2);
});

test('new members are only saved after required face enrollment succeeds', async () => {
  const { request, open } = fixture({
    enrollNewFace: async (_login, [photo]) => {
      if (photo !== 'clear') throw new Error('无法匹配人脸');
      return 'test-thumbnail';
    },
  });
  await request('login', owner);
  await assert.rejects(request('add-user', operator), /人脸登录/);
  await assert.rejects(request('add-user', operator, ['blurred']), /无法匹配人脸/);
  assert.equal((await request('view')).users.length, 1);
  await request('add-user', operator, ['clear']);
  const restored = await open().request('login', owner);
  const saved = restored.users.find(({ login }) => login === operator.login);
  assert.equal(saved.faceEnrolled, true);
  assert.equal(saved.avatar, 'test-thumbnail');
});

test('owner can create an organization and its first member atomically after enrollment', async () => {
  const { request, snapshot } = fixture({ enrollNewFace: async (_login, [photo]) => {
    if (photo !== 'clear') throw new Error('无法匹配人脸');
    return 'test-thumbnail';
  } });
  await request('login', owner);
  const newOrganization = { name: '唱歌协会', kind: 'association' };
  const input = { ...administrator, role: 'admin', newOrganization };
  await assert.rejects(request('add-user', input, ['bad']), /无法匹配人脸/);
  assert.deepEqual(snapshot().organizations ?? [], []);
  const created = await request('add-user', input, ['clear']);
  const group = created.organizations.find(({ name }) => name === newOrganization.name);
  assert.deepEqual(created.users.find(({ login }) => login === administrator.login).organizationIds, [group.id]);
  await request('login', administrator);
  await assert.rejects(request('add-user', { ...operator, organizationIds: [group.id],
    newOrganization: { name: '外部部门', kind: 'department' } }, ['clear']), /最高管理员/);
});

test('owner maintains multiple organization types, delegates only scoped member access, and persists records', async () => {
  const { open, request } = fixture();
  assert.equal((await request('login', owner)).user.role, 'owner');
  const org1 = await request('add-organization', { kind: 'department', name: '制造部' });
  const department = org1.organizations[0].id;
  const org2 = await request('add-organization', { kind: 'association', name: '创客协会' });
  const association = org2.organizations.find(({ kind }) => kind === 'association').id;
  await assert.rejects(request('add-organization', { kind: 'association', name: ' 创客协会 ' }), /已有/);
  await request('rename-organization', { id: department, name: '先进制造部' });
  await request('add-user', { ...administrator, role: 'admin', organizationIds: [association] });
  await request('add-user', { ...operator, organizationIds: [department, association] });

  const newSession = open().request;
  const view = await newSession('login', owner);
  const member = view.users.find(({ login }) => login === operator.login);
  assert.equal(view.organizations.find(({ id }) => id === department).name, '先进制造部');
  assert.deepEqual(member.organizationIds, [department, association]);
  await assert.rejects(newSession('update-user', { id: view.user.id, role: 'operator', active: true, trained: true }), /角色/);

  const scope = await request('login', administrator);
  assert.deepEqual(scope.organizations.map(({ id }) => id), [association]);
  assert.equal(scope.users.some(({ id }) => id === member.id), false);
  await assert.rejects(request('add-organization', { kind: 'department', name: '测试' }), /最高管理员/);
  await assert.rejects(request('add-user', { ...operator, login: 'injected-owner', role: 'owner', organizationIds: [association] }), /最高管理员/);
  await assert.rejects(request('update-user', { id: member.id, active: true, trained: true }), /权限/);
  await assert.rejects(request('add-user', { ...operator, login: 'out-of-scope', organizationIds: [department] }), /管理范围/);
  await assert.rejects(request('add-user', { ...operator, login: 'no-scope' }), /管理范围/);
  const managed = await request('add-user', { ...operator, login: 'another-member', organizationIds: [association] });
  const editable = managed.users.find(({ login }) => login === 'another-member');
  await assert.rejects(request('update-user', { id: editable.id, active: true, trained: false, organizationIds: [] }), /管理范围/);
  await assert.rejects(request('update-user', { id: editable.id, active: true, trained: true, role: 'admin' }), /角色/);
  const changed = await request('update-user', {
    id: editable.id, active: true, trained: true, name: '培训已核实', initialProficiency: '25-49', operatorNote: '已练习标准流程',
  });
  const updated = changed.users.find(({ id }) => id === editable.id);
  assert.equal(updated.trained, true);
  assert.equal(updated.operatorProfile.note, '已练习标准流程');
  assert.equal(updated.memberRating.initialProficiency, '25-49');
  await assert.rejects(request('refresh-member-rating', { id: member.id }), /权限/);
});

test('legacy configuration promotes one existing administrator and face enrollment follows the current session', async () => {
  const { snapshot, load, open } = fixture();
  const old = snapshot();
  old.users[0].role = 'admin';
  delete old.users[0].organizationIds;
  load(old);
  const service = open();
  service.bootstrap(owner.login);
  assert.equal((await service.request('login', owner)).user.role, 'owner');
  const view = await service.request('add-user', operator);
  const member = view.users.find(({ login }) => login === operator.login);
  const enrollment = service.beginFaceEnrollment(member.id);
  assert.equal(enrollment.login, operator.login);
  await service.request('logout');
  assert.throws(() => enrollment.verify(), /权限已变化/);
  await service.request('login', operator);
  assert.throws(() => service.beginFaceEnrollment(member.id), /权限/);
  await service.request('login', owner);
  const updated = service.beginFaceEnrollment(member.id).finish();
  assert.equal(updated.users.find(({ id }) => id === member.id).faceEnrolled, true);
  assert.equal((await open().request('login', operator)).user.faceEnrolled, true);
});
