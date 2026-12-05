import { jobKinds, materials } from '../backend/print-risk.mjs';
import { trainingPoints } from '../backend/training-content.mjs';
import { memberNoteLimit, memberScoreRanges } from '../backend/member-profile.mjs';
import { quizFeedback } from './quiz-feedback.mjs';

export const roleLabels = { owner: '最高管理员', admin: '管理员', operator: '普通成员', guest: '访客' };
const organizationLabels = { department: '部门', association: '协会' };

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

export function loginForm(setupRequired = false) {
  if (setupRequired) return form('bootstrap-owner', `<p>这是本机的第一个账号。请设置最高管理员的账号和 6–12 位数字 PIN。</p>
    <label>账号<input name="login" value="print-admin" maxlength="32" autocomplete="username" required></label>
    <label>设置 PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6,12}" maxlength="12" autocomplete="new-password" required></label>
    <label>再次输入 PIN<input name="confirmPin" type="password" inputmode="numeric" pattern="[0-9]{6,12}" maxlength="12" autocomplete="new-password" required></label>
    ${submit('创建并登录')}`);
  return form('login', `${fields.login}${fields.pin}${submit('登录')}`);
}

export function memberConfirmationForm(demo) {
  const input = demo ? '<label>演示密码<input name="pin" type="password" autocomplete="off" required></label>' : fields.pin;
  return `<form id="member-confirmation" class="risk-form">${input}${submit('确认提交')}${feedback}</form>`;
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
  const { level, score, reasons, checks, door, source } = result;
  const lead = level === 'supervised' ? '请由另一位管理员现场复核这些检查项。' :
    level === 'blocked' ? '当前评估未开放打印登记。' : '完成以下检查后确认登记。';
  const title = `<h3>${levelLabels[level]}${Number.isInteger(score) ? ` · ${score}/100` : ''}${source === 'llm' ? ' · 模型评估' : ''}</h3>`;
  const factors = `<ul>${reasons.map((reason) => `<li>${escape(reason)}</li>`).join('')}</ul>`;
  const auth = level === 'supervised' ? `<div class="risk-fields">
    <label>复核管理员账号<input name="reviewerLogin" maxlength="32" autocomplete="off" required></label>
    <label>复核管理员 PIN<input type="password" inputmode="numeric" name="reviewerPin" pattern="[0-9]{6,12}" maxlength="12" autocomplete="off" required></label>
    </div>` : '';
  const checklistForm = level === 'blocked' ? '' : form('authorize', `
    <input type="hidden" name="id" value="${escape(result.id)}">
    <fieldset><legend>开始前逐项确认</legend>
    ${checks.map((check, index) => `<label class="risk-check"><input type="checkbox" name="checked" value="${index}" required> ${escape(check)}</label>`).join('')}
    </fieldset>${auth}${submit('确认检查并登记')}`);
  return `<div class="risk-result"><div>${title}${factors}<p>${lead}</p>${door ? `<p>${escape(door.message)}</p>` : ''}</div>${checklistForm}</div>`;
}

export function trainingIntro(score) {
  return `<div><div class="risk-form">
    <ul>${trainingPoints.map((point) => `<li>${point}</li>`).join('')}</ul>
    ${score ? `<p>最近一次演示考试 ${score.score}/${score.total}</p>` : ''}
    <p>演示成绩会保存在本人档案里。安全培训资格由现场管理员核实。</p>
    </div>${form('training-start', submit('让模型出题'))}</div>`;
}

export function trainingQuiz(quiz, escape) {
  return form('training-submit', `<input type="hidden" name="id" value="${escape(quiz.id)}">
    ${quiz.questions.map(({ text, choices }, index) => `<fieldset>
      <legend>${escape(text)}</legend>
      ${choices.map((choice, option) => `<label class="risk-check"><input type="radio" name="q-${index}" value="${option}" required> ${String.fromCharCode(65 + option)}. ${escape(choice)}</label>`).join('')}
    </fieldset>`).join('')}${submit('查看成绩')}`);
}

export function trainingResult(result, escape) {
  return `<div class="risk-form"><p>本次成绩 ${result.score}/${result.total}</p>
    ${result.explanations.map(({ correct, explanation, review }, index) => review?.correct === false ?
      quizFeedback(review, escape, `第 ${index + 1} 题解析`) :
      `<p>第 ${index + 1} 题 ${review ? '回答正确' : `答案 ${String.fromCharCode(65 + correct)}`}。${escape(explanation)}</p>`).join('')}</div>`;
}

export function riskHistory(records, escape, { compact = false, managed = false, simulated = false } = {}) {
  if (!records.length) return '<p class="empty-list">暂无打印登记或任务记录。</p>';
  return `<div class="table-wrap"><table aria-label="${managed ? '成员打印记录' : '个人打印记录'}">
    <thead><tr><th scope="col">任务</th>${managed ? '<th scope="col">成员</th>' : ''}<th scope="col">登记时间</th><th scope="col">风险</th><th scope="col">状态</th>${compact || managed || simulated ? '' : '<th scope="col">操作</th>'}</tr></thead>
    <tbody>${records.map((record) => {
      const { status, id, score, level, context, jobName, canTrack } = record;
      const actions = status === 'studio-review'
        ? `<button type="button" class="button primary" data-risk-action="studio-result" data-risk-id="${escape(id)}">请管理员复核结果</button>`
        : status !== 'ready' ? '—' : `<div class="risk-row-actions">
        <button type="button" class="button primary" data-risk-action="link" data-risk-id="${escape(id)}">关联我的当前任务</button>
        <button type="button" class="button" data-risk-action="withdraw" data-risk-id="${escape(id)}">撤回</button>
        </div>`;
      const result = status === 'ready' && !canTrack ? '已登记（Studio）' : statusLabels[status];
      return `<tr data-history-task="${escape(id)}" tabindex="-1"><td>${escape(jobName || jobKinds[context.kind])}
        <small class="risk-material">${escape(context.material)}${!compact ? ` · ${escape(id)}` : ''}</small></td>
        ${managed ? `<td>${escape(record.memberName)}</td>` : ''}
        <td>${stamp.format(record.createdAt)}</td><td>${score} · ${levelLabels[level]}</td>
        <td>${result}${simulated && record.incident ? `<small class="risk-material"><strong>已记录违规</strong>${compact ? '' : ` · ${escape(record.incident)}`}</small>` : ''}</td>
        ${compact || managed || simulated ? '' : `<td>${actions}</td>`}</tr>`;
    }).join('')}</tbody></table></div>`;
}

function membershipFields(organizations, selected, escape) {
  return Object.entries(organizationLabels).map(([kind, label]) => {
    const choices = organizations.filter((area) => area.kind === kind);
    if (!choices.length) return '';
    return `<fieldset class="member-memberships"><legend>所属${label}</legend><div>
      ${choices.map(({ id, name }) => `<label class="risk-check">
        <input type="checkbox" name="organizationIds" value="${escape(id)}" ${selected.includes(id) ? 'checked' : ''}>
        <span>${escape(name)}</span></label>`).join('')}</div></fieldset>`;
  }).join('');
}

function roleSelect(value) {
  return `<label>角色<select name="role">${['operator', 'admin', 'owner'].map((key) =>
    `<option value="${key}" ${key === value ? 'selected' : ''}>${roleLabels[key]}</option>`).join('')}</select></label>`;
}

const confidenceLabels = { low: '低置信度', medium: '中置信度', high: '高置信度' };
const ratingLabels = {
  'no-sample': '等待本人打印结果',
  pending: '等待更新实操档案',
  running: '模型正在更新实操档案',
  retry: '更新暂未完成，稍后重试',
  current: '当前实操评分',
};
const rangeLabel = (range) => range.replace('-', '–');

function profileInputs(profile, escape) {
  function rangeSelect(label, name, selected, labels) {
    return `<label>${label}<select name="${name}"><option value="">待了解</option>
      ${memberScoreRanges.map((range, index) => `<option value="${range}" ${range === selected ? 'selected' : ''}>
        ${rangeLabel(range)} · ${labels[index]}</option>`).join('')}</select></label>`;
  }
  return `<div class="risk-fields">
    ${rangeSelect('初始风险区间', 'initialRisk', profile?.initialRisk, ['较低', '需提醒', '较高', '高'])}
    ${rangeSelect('初始熟练度区间', 'initialProficiency', profile?.initialProficiency, ['入门', '基础', '熟练', '进阶'])}
  </div>
  <label>操作备注（选填）<textarea name="operatorNote" rows="2" maxlength="${memberNoteLimit}"
    placeholder="例如：已熟悉 PLA 标准流程，首次使用多材料。">${escape(profile?.note ?? '')}</textarea></label>`;
}

export function memberRatingPanel(rating, escape, member) {
  if (!rating) return '';
  const { latest, pendingCount, state, initialRisk, initialProficiency } = rating;
  function metric(result, initial) {
    if (Number.isInteger(result?.score)) return `${result.score}/100 <small>${confidenceLabels[result.confidence]}</small>`;
    if (initial) return `${rangeLabel(initial)} <small>管理员初估</small>`;
    return result ? '证据不足' : '暂无评分';
  }
  function rationale(label, axis) {
    const score = Number.isInteger(axis.score) ? `${axis.score}/100` : '证据不足';
    const refs = axis.refs.length ? `（${axis.refs.join('、')}）` : '';
    return `<li><strong>${label} · ${score}</strong> ${escape(axis.reason)}${escape(refs)}</li>`;
  }
  const taskNumber = latest?.taskNumber ? ` · 第 ${latest.taskNumber} 次本人任务` : '';
  const history = latest ? `<details class="member-rating-evidence">
      <summary>最近一次评分依据</summary>
      <p>${stamp.format(latest.scoredAt)}${taskNumber}</p>
      <ul>${rationale('操作风险', latest.risk)}${rationale('熟练度', latest.proficiency)}</ul>
      ${latest.citedTasks.length ? `<ul class="rating-task-list">${latest.citedTasks.map((task) =>
        `<li>${escape(task.ref)} · ${stamp.format(task.endedAt)} · ${statusLabels[task.outcome]}
          ${task.material ? ` · ${escape(task.material)}` : ''}${task.complexity ? ` · ${task.complexity === 'complex' ? '复杂任务' : '标准任务'}` : ''}
          ${task.concurrentDeviceAlerts.length ? `<small>同期设备告警 · ${escape(task.concurrentDeviceAlerts.join('、'))}</small>` : ''}</li>`).join('')}</ul>` : ''}
    </details>` : '';
  const refresh = member?.active && member.manageable && pendingCount ?
    form('refresh-member-rating', `<input type="hidden" name="id" value="${escape(member.id)}">
      <button type="submit" class="button" ${state === 'running' ? 'disabled' : ''}>更新模型评分</button>`) : '';
  const pending = pendingCount ? ` · ${pendingCount} 条待处理任务` : '';
  const counts = member ? `<p class="member-rating-status">累计完成 ${member.completed} 次 · 失败 ${member.failed} 次</p>` : '';
  return `<dl class="member-rating-metrics">
      <div><dt>操作风险</dt><dd>${metric(latest?.risk, initialRisk)}</dd></div>
      <div><dt>熟练度</dt><dd>${metric(latest?.proficiency, initialProficiency)}</dd></div>
    </dl>
    <p class="member-rating-status">${ratingLabels[state]}${pending}</p>
    ${latest ? `<p class="member-rating-context">${escape(latest.summary)}</p>` : ''}
    ${counts}${history}${refresh}`;
}

const memberRoleLabels = { ...roleLabels, operator: '成员' };
const demoPortraits = new Set(['newcomer', 'experienced', 'owner', 'astronomy', 'trainee', 'review']);

export function memberScores({ memberRating, operatorProfile, demoScores }) {
  const score = (value, range) => Number.isInteger(value) ? `${value}/100` : range ? rangeLabel(range) : '—';
  return `危险 ${score(memberRating?.latest?.risk?.score ?? demoScores?.risk, memberRating?.initialRisk ?? operatorProfile?.initialRisk)} | 熟练度 ${score(memberRating?.latest?.proficiency?.score ?? demoScores?.proficiency, memberRating?.initialProficiency ?? operatorProfile?.initialProficiency)}`;
}

export function memberPortrait(user, escape, demo) {
  if (user.avatar) {
    return `<img class="member-portrait" src="data:image/jpeg;base64,${escape(user.avatar)}" alt="" loading="lazy">`;
  }
  if (demo && demoPortraits.has(user.id)) {
    return `<span class="member-portrait demo-image" data-demo-scene="${escape(user.id)}" aria-hidden="true"></span>`;
  }
  return `<span class="member-portrait member-initial" aria-hidden="true">${escape([...user.name][0] ?? '·')}</span>`;
}

export function userAdmin(users, organizations, escape, demo = false) {
  const lookup = new Map(organizations.map(({ id, name }) => [id, name]));
  const groups = [...organizations, { id: '', name: organizations.length ? '未分组' : '全部成员' }];
  return `<div class="risk-user-list">
    <label class="member-search">查找成员<input data-member-search type="search" placeholder="名字、账号或组织"></label>
    ${groups.map(({ id, name, kind }) => {
      const members = users.filter(({ organizationIds }) => id ? organizationIds.includes(id) :
        !organizationIds.some((key) => lookup.has(key)));
      if (!id && organizations.length && !members.length) return '';
      return `<section class="member-group">
        <div class="member-group-head"><h3>${escape(name)}${kind ? ` <small>${organizationLabels[kind]}</small>` : ''}</h3>
          ${id ? `<button type="button" class="button" data-action="member-add" data-organization="${escape(id)}">＋ 添加成员</button>` : ''}</div>
        <div class="member-grid">${members.map((user) => `<button type="button" class="member-tile" data-action="member-open"
          data-member-entry="${escape(user.id)}" data-search="${escape([user.name, user.login, ...user.organizationIds.map((key) => lookup.get(key))].join(' '))}">
          ${memberPortrait(user, escape, demo)}<span class="member-tile-copy"><strong>${escape(user.name)}</strong>
          <small>${memberRoleLabels[user.role]}${user.active ? '' : ' · 已停用'}</small>
          <small class="member-tile-scores">${escape(memberScores(user))}</small></span>
        </button>`).join('')}</div>
        <p class="empty-list" data-member-empty ${members.length ? 'hidden' : ''}>${members.length ? '未找到匹配的成员。' : '暂无成员。'}</p>
      </section>`;
    }).join('')}</div>`;
}

export function memberEditor({ user, organization, organizations, actor, escape, demo }) {
  const owner = actor.role === 'owner';
  const membership = (selected = []) => membershipFields(organizations, selected, escape);
  if (!user) return form('add-user', `<div class="risk-fields">${fields.login}
      <label>显示名称<input name="name" maxlength="40" required></label>${demo ? '' : fields.pin}
      ${owner ? roleSelect('operator') : ''}
    </div>${profileInputs(null, escape)}${membership(organization ? [organization.id] : [])}
    <fieldset><legend>录入人脸（必填）</legend>
      <p class="settings-note">选择 1–5 张成员同意录入的单人照片，用于人脸识别登录。第一张用于头像。${demo ? '演示仅保存头像。' : ''}</p>
      ${demo ? demoFaceInput :
        '<button type="button" class="button" data-action="pick-member-photos">选择照片</button><input type="hidden" name="photoToken">'}
      <p data-photo-note role="status"></p>
    </fieldset>${submit('录入成员')}`);
  const portrait = memberPortrait(user, escape, demo);
  const faceLabel = user.faceEnrolled || demo ? '重新录入人脸' : '录入人脸';
  const faceButton = demo
    ? `<button type="button" class="member-avatar-button" data-action="demo-enroll-face" data-id="${escape(user.id)}" aria-label="${faceLabel}">${portrait}</button>`
    : form('enroll-face', `<input type="hidden" name="id" value="${escape(user.id)}">
      <button type="submit" class="member-avatar-button" aria-label="${faceLabel}">${portrait}</button>`);
  return `<div class="member-dialog-profile">${user.manageable && user.active ? faceButton : portrait}
    <div><strong>${escape(user.name)}</strong><small>${escape(user.login)} · ${memberRoleLabels[user.role]}</small>
    ${user.manageable && user.active ? `<small>点击头像${faceLabel}</small>` : ''}</div></div>
      <div class="member-rating" data-member-rating="${escape(user.id)}">${memberRatingPanel(user.memberRating, escape, user)}</div>
      ${user.manageable ? `
      ${form('update-user', `<input type="hidden" name="id" value="${escape(user.id)}">
        <div class="risk-fields">
          <label>显示名称<input name="name" maxlength="40" required value="${escape(user.name)}"></label>
          ${owner && actor.id !== user.id ? roleSelect(user.role) : ''}
        </div>
        ${profileInputs(user.operatorProfile, escape)}
        ${membership(user.organizationIds)}
        <label class="risk-check"><input type="checkbox" name="active" ${user.active ? 'checked' : ''} ${actor.id === user.id ? 'disabled' : ''}> 启用账号</label>
        <label class="risk-check"><input type="checkbox" name="trained" ${user.trained ? 'checked' : ''}> 已核实完成安全培训</label>
        ${demo ? '' : '<label>重设 PIN（选填）<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6,12}" maxlength="12" autocomplete="off"></label>'}
        ${submit('保存成员')}`)}
      ` : ''}`;
}

const demoFaceInput = '<input type="file" data-demo-photo accept="image/jpeg,image/png,image/webp" multiple required aria-label="选择人脸照片">';

export function demoFaceForm(id, escape) {
  return form('enroll-face', `<input type="hidden" name="id" value="${escape(id)}">
    <p>选择 1–5 张单人照片，第一张用于演示头像。</p>${demoFaceInput}
    <p data-photo-note role="status"></p>${submit('更新头像')}`);
}

export function organizationForm() {
  return form('add-organization', `<div class="risk-fields">
    <label>类型<select name="kind"><option value="department">部门</option><option value="association">协会</option></select></label>
    <label>名称<input name="name" maxlength="40" required></label>
    </div>${submit('新增组织')}`);
}

export function organizationAdmin(organizations, users, actor, escape) {
  const owner = actor.role === 'owner';
  return `
    <ul class="admin-list">${organizations.map(({ id, kind, name }) => `<li>
      <div><strong>${escape(name)}</strong><small>${organizationLabels[kind]}${owner
        ? ` · ${users.filter((user) => user.organizationIds.includes(id)).length} 名成员` : ''}</small></div>
      ${owner ? form('rename-organization', `<input type="hidden" name="id" value="${escape(id)}">
        <label>名称<input name="name" value="${escape(name)}" maxlength="40" required></label>${submit('保存名称')}`) : ''}
    </li>`).join('')}</ul>
    ${organizations.length ? '' : '<p class="empty-list">暂无可管理的部门或协会。</p>'}`;
}
