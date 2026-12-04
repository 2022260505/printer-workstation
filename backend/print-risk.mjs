export const checklist = {
  slicing: '确认切片配置与实际打印机、喷嘴匹配',
  material: '确认耗材已正确装载，且与切片设置一致',
  plate: '确认打印板型号正确、表面干净，机内无残留和障碍物',
  firstLayer: '留在设备旁观察首层，出现异常时按实验室流程暂停并报备',
};

export const materials = ['PLA', 'PETG', '其他'];
export const jobKinds = { standard: '标准任务', complex: '复杂任务（多材料、长时或自定义设置）' };
const activeStates = ['preparing', 'printing', 'paused'];
export const isActivePrint = (job) => activeStates.includes(job?.status);

export function evaluatePrintRisk(user, records, context, snapshot, now) {
  const recent = records.filter((record) => {
    const age = now - record.endedAt;
    return record.endedAt && age >= 0 && age <= 30 * 86400000;
  });
  const completed = records.filter((record) => record.status === 'completed');
  const failures = recent.filter((record) => record.status === 'failed').length;
  const materialExperience = completed.some((record) => record.context.material === context.material);
  const knownDevice = completed.some((record) => record.deviceKey === context.deviceKey);
  const issues = [];
  const add = (code, points, reason) => issues.push({ code, points, reason });

  if (!user.trained) add('training', 45, '档案中没有已完成的安全培训记录');
  if (!completed.length) add('experience', 15, '暂无已完成的打印记录');
  else if (!knownDevice) add('device', 15, '在当前设备上没有已完成的打印记录');
  if (!materialExperience) add('material', 10, '暂无使用本次所选耗材成功打印的记录');
  if (context.kind === 'complex') add('slicing', 25, '本次为复杂打印任务');
  if (context.material === '其他') add('material', 20, '其他耗材需现场核对材料要求');
  if (failures) add('firstLayer', Math.min(30, failures * 15), '过去 30 天有打印失败记录，复核本次设置');
  if (!context.deviceKey || snapshot?.connection !== 'online' || snapshot.state !== 'idle' ||
      snapshot.rawState === 'FAILED' || isActivePrint(snapshot.currentJob)) {
    add('printer', 100, '须确认打印机身份，且设备在线、空闲、没有正在执行的任务');
  }

  const score = Math.min(100, issues.reduce((total, issue) => total + issue.points, 0));
  const level = issues.some(({ code }) => code === 'printer') ? 'blocked'
    : !user.trained || score >= 40 ? 'supervised' : score >= 20 ? 'caution' : 'routine';
  const priorities = [...new Set([
    ...issues.map(({ code }) => ({ training: 'plate', experience: 'firstLayer', device: 'slicing' })[code] ?? code)
      .filter((key) => Object.hasOwn(checklist, key)),
    'plate', 'slicing', 'material', 'firstLayer',
  ])];
  return {
    score, level, issues, priorities,
    memory: { trained: user.trained, completed: completed.length, failures, materialExperience, knownDevice },
  };
}
