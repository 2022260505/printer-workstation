export const currentJob = {
  id: 'JOB-0108',
  name: '双槽收纳盒',
  material: 'PLA',
  progress: 64,
  layer: 128,
  totalLayers: 200,
  remaining: '42 分钟',
};

export const history = [
  { id: 'JOB-0107', name: '桌面理线夹', user: '演示用户', time: '今天 09:42', duration: '36 分钟', status: 'completed' },
  { id: 'JOB-0106', name: '定位支架', user: '演示用户', time: '今天 08:26', duration: '1 小时 12 分钟', status: 'completed' },
  { id: 'JOB-0105', name: '校准测试块', user: '演示管理员', time: '昨天 16:18', duration: '8 分钟', status: 'cancelled' },
  { id: 'JOB-0104', name: '样品底座', user: '演示用户', time: '昨天 15:31', duration: '18 分钟', status: 'completed' },
];

export const accounts = [
  { role: 'operator', name: '演示用户', active: true },
  { role: 'admin', name: '演示管理员', active: true },
  { role: 'operator', name: '备用演示用户', active: false },
];

export const roles = {
  guest: { label: '访客', permissions: ['查看运行总览', '查看任务历史', '查看用户状态'] },
  operator: { label: '普通用户', permissions: ['查看运行总览', '查看任务历史', '查看用户状态'] },
  admin: { label: '管理员', permissions: ['查看运行总览', '查看任务历史', '查看用户状态', '访问管理中心'] },
};
