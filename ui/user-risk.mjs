import { checklist, jobKinds, materials } from '../backend/print-risk.mjs';

export const roleLabels = { admin: '管理员', operator: '普通用户', guest: '访客' };

const statusLabels = {
  ready: '待关联', expired: '登记已过期', tracking: '跟踪中', withdrawn: '已撤回',
  completed: '已完成', failed: '打印失败', cancelled: '已取消', unconfirmed: '结果未确认', 'studio-review': '待复核结果',
};

const levelLabels = { routine: '常规', caution: '需注意', supervised: '需管理员复核', blocked: '暂缓打印' };
const stamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const fields = {
  login: '<label>账号<input name="login" maxlength="32" autocomplete="username" required></label>',
  pin: '<label>PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6,12}" maxlength="12" autocomplete="off" required></label>',
};

const feedback = '<p class="risk-feedback" role="status"></p>';
const submit = (label) => `<button type="submit" class="button primary">${label}</button>`;
const form = (action, body) => `<form class="risk-form" data-risk-form="${action}">${body}${feedback}</form>`;

export function loginForm() {
  return form('login', `${fields.login}${fields.pin}${submit('登录')}`);
}

export function studioResultForm(id, escape) {
  return form('studio-result', `
    <input type="hidden" name="id" value="${escape(id)}">
    <label>现场核实的任务结果<select name="status" required>
      <option value="">请选择</option><option value="completed">已完成</option><option value="failed">打印失败</option>
      <option value="cancelled">已取消</option><option value="unconfirmed">无法核实</option>
    </select></label>
    <label>复核管理员账号<input name="reviewerLogin" maxlength="32" autocomplete="off" required></label>
    <label>复核管理员 PIN<input type="password" inputmode="numeric" name="reviewerPin" pattern="[0-9]{6,12}" maxlength="12" autocomplete="off" required></label>
    ${submit('保存复核结果')}`);
}

export function preflightForm(header) {
  return `<section class="card identity-panel">${header('打印前检查')}
    ${form('prepare', `
      <div class="risk-fields">
        <label>本次耗材<select name="material" required><option value="">请选择</option>${materials.map((value) => `<option>${value}</option>`).join('')}</select></label>
        <label>任务类型<select name="kind" required><option value="">请选择</option>${Object.entries(jobKinds).map(([key, value]) => `<option value="${key}">${value}</option>`).join('')}</select></label>
      </div>${submit('评估本次打印')}`)}
    <div id="risk-assessment"></div></section>`;
}

export function assessmentForm(result, escape) {
  const { level, score, issues, priorities } = result;
  const lead = level === 'supervised' ? '请由另一位管理员现场复核，核对本次切片、耗材和打印板后输入凭据。' :
    level === 'blocked' ? '请联系管理员检查设备，然后重新评估。' : '完成以下检查后确认登记。';
  const title = `<h3>${levelLabels[level]} · ${score}/100</h3>`;
  const factors = issues.length ? `<ul>${issues.map(({ reason, points }) => `<li>${escape(reason)}（+${points}）</li>`).join('')}</ul>` : '';
  const source = result.reminderSource === 'llm' ? '本地模型已根据过往记录调整提醒顺序。' : '';
  const auth = level === 'supervised' ? `<div class="risk-fields">
    <label>复核管理员账号<input name="reviewerLogin" maxlength="32" autocomplete="off" required></label>
    <label>复核管理员 PIN<input type="password" inputmode="numeric" name="reviewerPin" pattern="[0-9]{6,12}" maxlength="12" autocomplete="off" required></label>
    </div>` : '';
  const checklistForm = level === 'blocked' ? '' : form('authorize', `
    <input type="hidden" name="id" value="${escape(result.id)}">
    <fieldset><legend>开始前逐项确认</legend>
    ${priorities.map((key) => `<label class="risk-check"><input type="checkbox" name="checked" value="${key}" required> ${checklist[key]}</label>`).join('')}
    </fieldset>${auth}${submit('确认并登记')}`);
  return `<div class="risk-result"><div>${title}${factors}<p>${lead}</p>${source ? `<p>${source}</p>` : ''}</div>${checklistForm}</div>`;
}

export function riskHistory(records, escape, { compact = false } = {}) {
  if (!records.length) return '<p class="empty-list">暂无打印登记或任务记录。</p>';
  return `<div class="table-wrap"><table aria-label="个人打印记录">
    <thead><tr><th scope="col">任务</th><th scope="col">登记时间</th><th scope="col">风险</th><th scope="col">状态</th>${compact ? '' : '<th scope="col">操作</th>'}</tr></thead>
    <tbody>${records.map((record) => {
      const { status, id, score, level, context, jobName, canTrack } = record;
      const actions = status === 'studio-review'
        ? `<button type="button" class="button primary" data-risk-action="studio-result" data-risk-id="${escape(id)}">请管理员复核结果</button>`
        : status !== 'ready' ? '—' : `<div class="risk-row-actions">
        <button type="button" class="button primary" data-risk-action="link" data-risk-id="${escape(id)}">关联我的当前任务</button>
        <button type="button" class="button" data-risk-action="withdraw" data-risk-id="${escape(id)}">撤回</button>
        </div>`;
      const result = status === 'ready' && !canTrack ? '已登记（Studio）' : statusLabels[status];
      return `<tr><td>${escape(jobName || jobKinds[context.kind])}<small class="risk-material">${escape(context.material)}</small></td>
        <td>${stamp.format(record.createdAt)}</td><td>${score} · ${levelLabels[level]}</td>
        <td>${result}</td>${compact ? '' : `<td>${actions}</td>`}</tr>`;
    }).join('')}</tbody></table></div>`;
}

export function userAdmin(users, escape) {
  return `
    ${form('add-user', `<div class="risk-fields">${fields.login}
      <label>显示名称<input name="name" maxlength="40" required></label>${fields.pin}
      <label>角色<select name="role"><option value="operator">普通用户</option><option value="admin">管理员</option></select></label>
    </div>${submit('新增账号')}`)}
    <div class="risk-user-list">${users.map((user) => `<details>
      <summary><strong>${escape(user.name)}</strong><small>${escape(user.login)} · ${roleLabels[user.role]} · ${user.active ? '已启用' : '已停用'} · ${user.trained ? '已培训' : '待培训'}</small></summary>
      ${form('update-user', `<input type="hidden" name="id" value="${escape(user.id)}">
        <p>已完成 ${user.completed} 次 · 打印失败 ${user.failed} 次</p>
        <label class="risk-check"><input type="checkbox" name="active" ${user.active ? 'checked' : ''}> 启用账号</label>
        <label class="risk-check"><input type="checkbox" name="trained" ${user.trained ? 'checked' : ''}> 已核实完成安全培训</label>
        <label>重设 PIN（选填）<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6,12}" maxlength="12" autocomplete="off"></label>
        ${submit('保存')}`)}
    </details>`).join('')}</div>`;
}
