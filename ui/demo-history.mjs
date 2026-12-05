import { asksPrinterStatus, printerStatusReply } from '../backend/workstation-assistant.mjs';
import { trainingPoints } from '../backend/training-content.mjs';

const day = 24 * 60 * 60 * 1000;
const fixtures = [
  { id: 'DEMO-018', userId: 'trainee', days: 1, jobName: '相机支架', material: 'PETG', status: 'failed',
    score: 76, level: 'supervised', incident: '管理员复核确认，首层报警后未做检查就重新启动打印。' },
  { id: 'DEMO-017', userId: 'experienced', days: 1, jobName: '连接板', material: 'PLA', status: 'completed', score: 18, level: 'routine' },
  { id: 'DEMO-016', userId: 'review', days: 2, jobName: '外壳样件', material: 'PLA', status: 'failed', score: 44, level: 'caution' },
  { id: 'DEMO-015', userId: 'trainee', days: 3, jobName: '镜架垫片', material: 'PLA', status: 'cancelled',
    score: 65, level: 'supervised', incident: '管理员登记，未完成规定的开印检查就启动任务。' },
  { id: 'DEMO-014', userId: 'newcomer', days: 4, jobName: '首层校准片', material: 'PLA', status: 'completed', score: 22, level: 'routine' },
  { id: 'DEMO-013', userId: 'owner', days: 5, jobName: '平台校准块', material: 'PLA', status: 'completed', score: 10, level: 'routine' },
  { id: 'DEMO-012', userId: 'astronomy', days: 5, jobName: '滤镜转接环', material: 'PETG', status: 'completed', score: 25, level: 'caution' },
];

export function demoTaskRecords(actor, members, { managed = false, now = Date.now() } = {}) {
  if (!actor) return [];
  const accessible = new Map(members.filter((member) => member.id === actor.id || (managed &&
    (actor.role === 'owner' || (actor.role === 'admin' && member.role === 'operator' && member.organizationIds.length &&
      member.organizationIds.every((id) => actor.organizationIds.includes(id))))))
    .map((member) => [member.id, member.name]));
  return fixtures.filter(({ userId }) => accessible.has(userId))
    .map(({ material, days, ...record }) => ({
      ...record, context: { material }, createdAt: now - days * day, memberName: accessible.get(record.userId),
    }));
}

export function demoAuditReply(question, actor, members, now = Date.now()) {
  if (!/违规|违章|乱用|滥用|黑榜|不规范|违规操作|警示记录/.test(question)) return null;
  if (!['owner', 'admin'].includes(actor?.role)) return '已记录违规仅向有权限的演示管理员开放。';
  const incidents = demoTaskRecords(actor, members, { managed: true, now }).filter(({ incident }) => incident);
  if (!incidents.length) return '最近 7 天，可管理成员没有已记录的违规操作。';
  const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
  const lines = incidents.map(({ memberName, createdAt, id, jobName, incident }) =>
    `${date.format(createdAt)} · ${memberName} · ${id} ${jobName}：${incident}`);
  return ['演示记录 · 最近 7 天', ...lines].join('\n');
}

export function virtualCameraReply(question, { actor, members, organizations, printer }) {
  const audit = demoAuditReply(question, actor, members);
  if (audit) return { reply: audit, audit: true };
  if (/批量|导入/.test(question) && /名单|用户|成员/.test(question)) {
    return { reply: '虚拟摄像头下可以在管理中心体验成员录入。正式批量导入请切回现场识别并使用已授权的管理员账号。' };
  }
  if (/名单|名册|部门和协会|部门与协会/.test(question)) {
    if (!['owner', 'admin'].includes(actor?.role)) return { reply: '查询成员名单需要管理员权限。' };
    if (/部门|协会/.test(question) && !/名单|名册/.test(question)) {
      return { reply: organizations.length ? `可管理组织\n${organizations.map(({ name }) => name).join('、')}` : '暂无可管理的组织。' };
    }
    const visible = members.filter(({ manageable }) => manageable);
    return { reply: visible.length ? `可管理成员（${visible.length} 人）\n${visible.map(({ name, login }) => `${name} · ${login}`).join('\n')}`
      : '暂无可管理的成员。' };
  }
  if (asksPrinterStatus(question)) return { reply: printerStatusReply(printer) };
  if (/^(?:打印前检查|开打前检查|安全培训|查看检查清单)[。？?！!]?$/.test(question)) {
    return { reply: trainingPoints.map((item, index) => `${index + 1}. ${item}`).join('\n') };
  }
  return null;
}
