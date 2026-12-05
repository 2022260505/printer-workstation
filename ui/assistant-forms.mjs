import { memberNoteLimit, memberScoreRanges } from '../backend/member-profile.mjs';

const actions = (markup) => `<div class="assistant-form-actions">${markup}</div>`;
const decide = (action, label, primary = false) =>
  `<button type="button" class="button${primary ? ' primary' : ''}" data-action="${action}">${label}</button>`;

export function guidedReplyCard({ title, fields, answers = [] }, escape) {
  const inputs = fields.map(({ label, options }, index) => options ?
    `<fieldset><legend>${escape(label)}</legend><div class="assistant-options">${options.map((option) =>
      `<label><input type="radio" name="answer${index}" value="${escape(option)}" required${answers[index] === option ? ' checked' : ''}>
      <span>${escape(option)}</span></label>`).join('')}</div></fieldset>` :
    `<label class="assistant-form-field">${escape(label)}<input name="answer${index}" maxlength="240" value="${escape(answers[index] ?? '')}" required></label>`).join('');
  return `<form id="assistant-guided-reply" class="assistant-form-card" aria-label="${escape(title)}">${inputs}
    ${actions(`${decide('assistant-dismiss-guidance', '跳过')}<button type="submit" class="button primary">发送回答</button>`)}</form>`;
}

export function readGuidedAnswers(form, { fields }) {
  const data = new FormData(form);
  return fields.map((_, index) => String(data.get(`answer${index}`) ?? '').trim());
}

export function enrollmentFields(form) {
  const data = new FormData(form);
  const { newOrganizationName, newOrganizationKind, ...fields } = Object.fromEntries(data);
  return { ...fields, organizationIds: data.getAll('organizationIds'), consent: data.has('consent'),
    ...(newOrganizationName?.trim() && { newOrganization: { name: newOrganizationName.trim(), kind: newOrganizationKind } }) };
}

export function memberEnrollmentCard(flow, { role, organizations, escape }) {
  const { step, fields, photoCount, busy, feedback } = flow;
  const status = `<p class="assistant-form-status" role="status">${escape(feedback ?? '')}</p>`;
  const dismiss = decide('assistant-dismiss-enrollment', '关闭草稿');
  const organizationKind = (kind) => kind === 'department' ? '部门' : '协会';
  if (step === 'confirm') {
    const areas = organizations.filter(({ id }) => fields.organizationIds?.includes(id)).map(({ name }) => name);
    const roleName = { operator: '成员', admin: '管理员', owner: '最高管理员' }[fields.role];
    return `<section class="assistant-form-card" aria-label="确认录入成员">
      <h3>确认录入 ${escape(fields.name)}</h3><p>${escape(fields.login)} · ${escape(roleName)}</p>
      ${fields.newOrganization ? `<p>新建${organizationKind(fields.newOrganization.kind)}「${escape(fields.newOrganization.name)}」并加入。</p>` : ''}
      ${areas.length ? `<p>加入 ${escape(areas.join('、'))}</p>` : ''}
      ${fields.initialProficiency ? `<p>初始熟练度 ${escape(fields.initialProficiency)}${fields.initialProficiency === '0-24' ? ' · 入门' : ''}</p>` : ''}
      ${status}${actions(`${dismiss}${decide('assistant-edit-enrollment', '修改资料')}${decide('assistant-confirm-enrollment', '验证并执行', true)}`)}</section>`;
  }
  const option = (value, text, selected) => `<option value="${value}"${selected === value ? ' selected' : ''}>${text}</option>`;
  const ranges = (label, name, descriptions) => `<label class="assistant-form-field">${label}<select name="${name}">${option('', '待了解', fields[name])}
    ${memberScoreRanges.map((range, index) => option(range, `${range.replace('-', '–')} · ${descriptions[index]}`, fields[name])).join('')}</select></label>`;
  return `<form id="assistant-member-form" class="assistant-form-card" aria-label="新增成员资料">
    <h3>新增成员资料</h3>
    <fieldset ${busy ? 'disabled' : ''}>
      <div class="assistant-field-grid">
        <label class="assistant-form-field">实名<input name="name" maxlength="40" value="${escape(fields.name ?? '')}" required></label>
        <label class="assistant-form-field">登录账号<input name="login" minlength="3" maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{2,31}" value="${escape(fields.login ?? '')}" required placeholder="3–32 位字母或数字开头"></label>
        ${role === 'owner' ? `<label class="assistant-form-field">角色<select name="role">${[['operator', '成员'], ['admin', '管理员'], ['owner', '最高管理员']].map(([id, label]) =>
          option(id, label, fields.role)).join('')}</select></label>` : '<input type="hidden" name="role" value="operator">'}
        ${ranges('初始危险区间', 'initialRisk', ['较低', '需提醒', '较高', '高'])}
        ${ranges('初始熟练度', 'initialProficiency', ['入门', '基础', '熟练', '进阶'])}
      </div>
      ${organizations.length ? `<fieldset><legend>部门及协会</legend><div class="assistant-options organizations">${organizations.map(({ id, name, kind }) =>
        `<label><input type="checkbox" name="organizationIds" value="${escape(id)}"${fields.organizationIds?.includes(id) ? ' checked' : ''}>
         <span>${escape(name)} <small>${kind === 'department' ? '部门' : '协会'}</small></span></label>`).join('')}</div></fieldset>` : ''}
      ${role === 'owner' ? `<details${fields.newOrganization ? ' open' : ''}><summary>同时新建部门或协会</summary>
        <div class="assistant-field-grid"><label class="assistant-form-field">新组织名称<input name="newOrganizationName" maxlength="40" value="${escape(fields.newOrganization?.name ?? '')}"></label>
        <label class="assistant-form-field">类型<select name="newOrganizationKind">${option('association', '协会', fields.newOrganization?.kind)}${option('department', '部门', fields.newOrganization?.kind)}</select></label></div>
      </details>` : ''}
      <label class="assistant-form-field">操作备注（选填）<textarea name="operatorNote" maxlength="${memberNoteLimit}" rows="2">${escape(fields.operatorNote ?? '')}</textarea></label>
      <div class="assistant-photo-row"><strong>人脸照片</strong>${decide('assistant-attach-member', photoCount ? '更换照片' : '选择照片')}
        <span>${photoCount ? `已选 ${photoCount} 张` : '请选择 1–5 张单人照片'}</span></div>
      <label class="assistant-consent"><input type="checkbox" name="consent"${fields.consent ? ' checked' : ''} required> 成员同意录入这些照片用于人脸登录</label>
    </fieldset>
    ${status}${actions(`${dismiss}<button type="submit" class="button primary"${busy ? ' disabled' : ''}>${busy ? '处理中…' : '下一步'}</button>`)}</form>`;
}
