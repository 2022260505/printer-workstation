import assert from 'node:assert/strict';
import test from 'node:test';
import { demoAuditReply, demoTaskRecords, virtualCameraReply } from '../ui/demo-history.mjs';

const members = [
  { id: 'owner', name: '最高管理员', role: 'owner', organizationIds: [] },
  { id: 'astronomy', name: '天文协会管理员', role: 'admin', organizationIds: ['astronomy-club'] },
  { id: 'trainee', name: '许同学', role: 'operator', organizationIds: ['astronomy-club'] },
  { id: 'review', name: '周同学', role: 'operator', organizationIds: ['manufacturing'] },
];

test('virtual-camera assistant denies guest roster requests and uses only the supplied roster', () => {
  const scoped = { ...members[2], login: 'astro-01', manageable: true };
  const question = '查询成员名单';
  assert.match(virtualCameraReply(question, { actor: null, members: [scoped] }).reply, /管理员权限/);
  assert.match(virtualCameraReply(question, { actor: members[1], members: [scoped] }).reply, /许同学.*astro-01/);
  assert.equal(virtualCameraReply('怎么更新固件？', { actor: members[1], members: [scoped] }), null);
});

test('demo audit distinguishes confirmed violations from failed prints and respects organization scope', () => {
  const [owner, admin, trainee] = members;
  const ask = '哪个用户最近乱用打印机？';
  assert.equal(demoAuditReply('打印机现在几点完成？', admin, members), null);
  assert.match(demoAuditReply(ask, trainee, members), /管理员开放/);
  const answer = demoAuditReply(ask, admin, members);
  assert.match(answer, /许同学.*DEMO-018/);
  assert.match(answer, /许同学.*DEMO-015/);
  assert.doesNotMatch(demoAuditReply(ask, owner, members), /周同学/);
  assert.equal(demoTaskRecords(admin, members, { managed: true }).some(({ userId }) => userId === 'review'), false);
  assert.equal(demoTaskRecords(owner, members, { managed: true }).some(({ userId }) => userId === 'review'), true);
  assert.ok(demoTaskRecords(trainee, members, { managed: true }).every(({ userId }) => userId === trainee.id));
});
