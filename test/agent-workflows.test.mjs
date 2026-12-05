import assert from 'node:assert/strict';
import test from 'node:test';
import { draftMemberImport, extractMemberEnrollment } from '../backend/member-admin-agent.mjs';
import { createMemberEnrollment } from '../backend/member-enrollment.mjs';
import { createWorkstationAssistant, printerStatusReply } from '../backend/workstation-assistant.mjs';
import { openWorkstationTools } from '../backend/workstation-tools.mjs';

const ask = (content) => [{ role: 'user', content }];

test('recorded telemetry replies identify their source and retain the captured progress', () => {
  const reply = printerStatusReply({
    connection: 'online', currentJob: { name: '回放样件', progress: 37, remainingSeconds: 180 },
  }, { replay: true });
  assert.match(reply, /^打印机回放/);
  assert.match(reply, /回放样件/);
  assert.match(reply, /37%/);
  assert.match(reply, /3 分钟/);
});

test('agent answers a print progress question from device data without an official lookup', async () => {
  const agent = createWorkstationAssistant({
    readContext: async () => ({ printer: {
      connection: 'online', currentJob: { progress: 37, remainingSeconds: 180 },
      temperatures: { nozzle: { currentCelsius: 215 } },
    } }),
    consult: async () => assert.fail('An official lookup is unnecessary for live printer telemetry.'),
  });
  const { reply } = await agent(ask('打印到哪了，还剩多久？'));
  assert.match(reply, /37%/);
  assert.match(reply, /3 分钟/);
  assert.match(reply, /215 °C/);
});

test('agent scopes an official consultation to a technical question and summarizes the result', async () => {
  const instructions = [];
  const queries = [];
  const agent = createWorkstationAssistant({
    model: async (messages) => {
      instructions.push(JSON.parse(messages.at(-1).content));
      return instructions.length === 1 ? { text: '', calls: [{ id: 'official', type: 'function',
        function: { name: 'consult_bambu', arguments: '{"topic":"firstLayer"}' } }] }
        : { text: '先确认打印板状态，再核对首层设置。', calls: [] };
    },
    readContext: async () => ({ experience: { proficiency: 20, notes: 'PRIVATE-MEMBER-CONTEXT' } }),
    consult: async (query) => {
      queries.push(query);
      return { reply: '检查打印板状态，核对首层设置。' };
    },
  });
  const result = await agent(ask('H2D 首层不粘怎么排查？'));
  assert.equal(queries.length, 1);
  assert.match(queries[0], /H2D.*首层不黏/);
  assert.doesNotMatch(queries[0], /PRIVATE-MEMBER-CONTEXT/);
  assert.match(instructions[1].reply, /检查打印板/);
  assert.match(result.reply, /拓竹官方助手回复要点/);
  assert.match(result.reply, /先确认打印板状态/);
});

test('agent roster draft excludes duplicate and out-of-scope model rows', async () => {
  const text = '请批量导入成员：astro01，小林，天文协会';
  const organizations = [{ id: 'astronomy', name: '天文协会', kind: 'association' }];
  const view = { user: { role: 'admin' }, organizations, users: [] };
  const draft = await draftMemberImport(async (messages) => {
    const input = JSON.parse(messages.at(-1).content);
    assert.deepEqual(input.organizations, [{ name: '天文协会', kind: 'association' }]);
    return JSON.stringify({ issues: [], members: [
      { login: 'ASTRO01', name: '小林', organizations: ['天文协会'] },
      { login: 'astro01', name: '重复行', organizations: ['天文协会'] },
      { login: 'maker02', name: '越权行', organizations: ['制造部'] },
    ] });
  }, text, view);
  assert.deepEqual(draft.rows, [{ login: 'astro01', name: '小林', organizationIds: ['astronomy'], organizations: ['天文协会'] }]);
  assert.match(draft.issues[0], /账号已存在或重复/);
  assert.match(draft.issues[1], /组织超出管理范围/);
  assert.deepEqual(view.users, []);
});

const toolCall = (name, args) => ({ text: '', calls: [{ id: 'tool-1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

test('natural member requests propose an organization and keep consent separate from model review', async () => {
  const text = '帮我加一下这个人作为就是新的协会吧唱歌协会的然后管理人然后都是新手 名字小云';
  const view = { user: { role: 'owner', id: 'owner' }, organizations: [], users: [] };
  const parse = async () => ({ text: JSON.stringify({ name: '小云', suggestedLogin: 'xiaoyun', role: 'admin',
    organizationName: '唱歌协会', organizationKind: 'association', createOrganization: true, initialProficiency: '0-24' }) });
  const plan = await extractMemberEnrollment(parse, text, view);
  assert.deepEqual(plan, { name: '小云', login: 'xiaoyun', role: 'admin', initialProficiency: '0-24',
    newOrganization: { name: '唱歌协会', kind: 'association' } });
  const scoped = await extractMemberEnrollment(parse, text, { ...view, user: { role: 'admin' } });
  assert.equal(scoped.newOrganization, undefined);
  assert.equal(scoped.unresolvedOrganization, '唱歌协会');
  const writes = [];
  const flow = createMemberEnrollment({ context: () => ({ revision: 1, view }),
    model: () => assert.fail('Preparing the password dialog does not call a model.'), choosePhotos: async () => ['photo.png'], verifyPin: (actor, pin) => {
      assert.equal(actor, 'owner');
      assert.equal(pin, '543210');
    }, addMember: async (fields) => { writes.push(fields); return {}; } });
  await flow.photos('chat');
  assert.equal((await flow.review('chat', { ...plan, organizationIds: [] }, { pendingConsent: true })).enrollment.needsConsent, true);
  await assert.rejects(flow.commit('chat', '543210'), /同意/);
  assert.deepEqual(writes, []);
  await flow.commit('chat', '543210', true);
  assert.deepEqual(writes[0].newOrganization, plan.newOrganization);
});

test('MCP tool discovery exposes only current capabilities and validates question cards', async () => {
  const tools = await openWorkstationTools({});
  try {
    assert.deepEqual(tools.definitions.map(({ function: { name } }) => name), ['ask_user']);
    assert.ok(tools.definitions[0].function.parameters.properties.fields);
    assert.match((await tools.call('add_member', {})).error, /没有这个工具/);
    assert.match((await tools.call('ask_user', { title: '身份验证', fields: [{ label: '请输入 PIN' }] })).error, /无效/);
    assert.match((await tools.call('ask_user', { title: '故障选择', fields: [{ label: '机型', options: ['A1'] }] })).error, /无效/);
    const form = { title: '先确认两个细节', fields: [{ label: '机型', options: ['A1', 'P1S'] }, { label: '故障代码' }] };
    assert.deepEqual(await tools.call('ask_user', form), { guidedForm: form });
  } finally { await tools.close(); }
});

test('agent uses MCP to ask a mixed question and can continue after answers', async () => {
  const form = { title: '先确认打印机配置', fields: [{ label: '机型', options: ['A1', 'P1S'] }, { label: '耗材' }] };
  const agent = createWorkstationAssistant({
    readContext: async () => ({}),
    model: async (messages, { tools }) => {
      assert.ok(tools.some(({ function: { name } }) => name === 'ask_user'));
      assert.ok(tools.every(({ function: { name } }) => name !== 'add_member'));
      return messages.at(-1).content.includes('P1S') ? { text: '可以从核对打印板和耗材设置开始。', calls: [] } : toolCall('ask_user', form);
    },
  });
  assert.deepEqual(await agent(ask('打印总是翘边怎么办？')), { reply: form.title, guidedForm: form });
  assert.match((await agent([...ask('打印总是翘边怎么办？'), { role: 'assistant', content: form.title },
    ...ask('补充回答\n机型：P1S\n耗材：PLA')], { skipLocal: true })).reply, /打印板/);
});

test('member enrollment keeps photos local, limits roles and requires a fresh PIN without model review', async () => {
  const view = { user: { role: 'admin', id: 'manager' }, users: [], organizations: [{ id: 'astro', name: '天文协会', kind: 'association' }] };
  let revision = 1;
  const writes = [];
  const flow = createMemberEnrollment({
    context: () => ({ revision, view }), model: () => assert.fail('Valid form submissions must not call the model.'),
    choosePhotos: async () => ['private-path.png'],
    verifyPin: (actor, pin) => {
      assert.equal(actor, 'manager');
      if (pin !== '712345') throw new Error('PIN 不正确');
    },
    addMember: async (input, photos) => { writes.push({ input, photos }); return {}; },
  });
  const fromPhoto = await flow.photos('chat-1');
  assert.equal(fromPhoto.enrollment.photoCount, 1);
  assert.doesNotMatch(JSON.stringify(fromPhoto), /private-path/);
  assert.equal(flow.start('chat-1', { name: '小云' }).prefill.name, '小云');
  const data = { name: '小云', login: 'xiaoyun', role: 'operator', organizationIds: ['astro'], consent: true };
  await assert.rejects(flow.review('chat-1', { ...data, role: 'owner' }), /管理权限/);
  await assert.rejects(flow.review('chat-1', { ...data, organizationIds: ['another-org'] }), /管理范围/);
  await assert.rejects(flow.review('chat-1', { ...data, consent: false }), /同意/);
  await assert.rejects(flow.commit('chat-1', '712345'), /提交成员资料/);
  assert.equal((await flow.review('chat-1', data)).enrollment.step, 'confirm');
  await assert.rejects(flow.commit('chat-2', '712345'), /失效/);
  await assert.rejects(flow.commit('chat-1', '000000'), /PIN 不正确/);
  assert.equal(writes.length, 0);
  flow.edit('chat-1');
  await assert.rejects(flow.commit('chat-1', '712345'), /提交成员资料/);
  await flow.review('chat-1', data);
  assert.match((await flow.commit('chat-1', '712345')).reply, /已录入 小云/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].input.role, 'operator');
  assert.deepEqual(writes[0].photos, ['private-path.png']);
  await assert.rejects(flow.commit('chat-1', '712345'), /失效/);
  await flow.photos('chat-2');
  await flow.review('chat-2', data);
  revision++;
  await assert.rejects(flow.commit('chat-2', '712345'), /失效/);
});

test('model can open enrollment after a follow-up, even when the wording mentions printer risk', async () => {
  const form = { title: '是哪位成员？', fields: [{ label: '实名' }] };
  const agent = createWorkstationAssistant({
    readContext: async () => ({}),
    model: async (messages, { tools }) => {
      assert.ok(tools.some(({ function: { name } }) => name === 'collect_member_details'));
      return messages.length === 2 ? toolCall('ask_user', form) : toolCall('collect_member_details', { name: '小云' });
    },
  });
  const collect = ({ name }) => ({ reply: '请补充成员资料。', enrollment: { step: 'collect' }, prefill: { name } });
  const initial = ask('帮我加入这个用户 音乐协会，风险待了解');
  assert.deepEqual((await agent(initial, { collect })).guidedForm, form);
  const result = await agent([...initial, { role: 'assistant', content: form.title }, ...ask('补充回答\n实名：小云')], { collect });
  assert.equal(result.enrollment.step, 'collect');
  assert.equal(result.prefill.name, '小云');
});
