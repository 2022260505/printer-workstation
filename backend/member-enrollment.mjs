import { extractMemberEnrollment, validateMemberEnrollment } from './member-admin-agent.mjs';

const lifetime = 15 * 60 * 1000;
function initialPrompt(photoCount, name) {
  if (photoCount) return '照片已选好。请填写实名、登录账号和所属组织，并确认成员同意录入。';
  if (name) return `已填写「${name}」。请补上登录账号和人脸照片，再核对角色、所属组织和初始评分。`;
  return '请填写实名、登录账号，并选择人脸照片。也可以直接告诉我资料，我会预填到表单。';
}

export function createMemberEnrollment({ context, model, choosePhotos, verifyPin, addMember, now = Date.now }) {
  const drafts = new Map();

  function current(key, draft) {
    const state = context();
    if (drafts.get(key) !== draft || state.revision !== draft.revision || state.view.user.id !== draft.actorId || now() >= draft.expiry) {
      throw new Error('身份或草稿已变化，请重新发起成员录入。');
    }
    return state.view;
  }

  function entry(key, fresh) {
    const { revision, view } = context();
    for (const [id, draft] of drafts) {
      if (draft.revision !== revision || draft.expiry <= now()) drafts.delete(id);
    }
    let draft = drafts.get(key);
    if (!draft && fresh) {
      if (drafts.size >= 24) throw new Error('待处理的成员草稿过多，请先完成或关闭已有表单。');
      draft = { actorId: view.user.id, revision, expiry: now() + lifetime, photos: [] };
      drafts.set(key, draft);
    }
    if (!draft || draft.actorId !== view.user.id) throw new Error('录入草稿已失效，请重新发起。');
    if (draft.busy) throw new Error('正在处理这份草稿，请稍候。');
    return draft;
  }

  const viewOf = (draft) => ({ step: draft.approved ? 'confirm' : 'collect', photoCount: draft.photos.length,
    needsConsent: Boolean(draft.approved && !draft.approved.consent) });

  return {
    clear: () => drafts.clear(),
    start(key, fields = {}) {
      const draft = entry(key, true);
      if (draft.approved) throw new Error('本对话已有已核对的草稿，请先确认或修改。');
      draft.started = true;
      return { reply: initialPrompt(draft.photos.length, fields.name), enrollment: viewOf(draft), prefill: fields };
    },
    async details(key, text, isCurrent) {
      const draft = entry(key, false);
      if (draft.approved) throw new Error('请先点「修改资料」，再继续补充信息。');
      const view = current(key, draft);
      draft.busy = true;
      try {
        let prefill = {};
        try { prefill = await extractMemberEnrollment(model(), text, view); } catch { /* Keep the form usable on a model failure. */ }
        if (!isCurrent()) return { cancelled: true };
        current(key, draft);
        return { reply: Object.keys(prefill).length ? '我把能确认的资料填进表单了，请检查并补齐。' : '可以在下方表单直接补齐资料，然后继续录入。',
          enrollment: viewOf(draft), prefill };
      } finally { draft.busy = false; }
    },
    async photos(key, selectedPhotos) {
      const draft = entry(key, true);
      if (draft.approved) throw new Error('请先点「修改资料」，再更换照片。');
      draft.busy = true;
      try {
        const photos = selectedPhotos ?? await choosePhotos();
        current(key, draft);
        if (!photos) {
          if (!draft.photos.length && !draft.started) drafts.delete(key);
          return { cancelled: true };
        }
        draft.photos = photos;
        draft.started = true;
        return { reply: initialPrompt(draft.photos.length), enrollment: viewOf(draft) };
      } finally { draft.busy = false; }
    },
    dismiss(key) {
      entry(key, false);
      drafts.delete(key);
      return {};
    },
    edit(key) {
      const draft = entry(key, false);
      draft.approved = null;
      return { enrollment: viewOf(draft) };
    },
    async review(key, data, options) {
      const draft = entry(key, false);
      if (draft.approved) throw new Error('该草稿已经核对，请确认或修改资料。');
      const { summary, fields } = validateMemberEnrollment(data, current(key, draft), draft.photos.length, options);
      draft.busy = true;
      try {
        const result = { ready: true, reply: "资料已准备好，请输入管理员密码录入成员。" };
        current(key, draft);
        if (result.ready) draft.approved = { fields, consent: data.consent === true };
        return { reply: result.reply, summary, enrollment: viewOf(draft) };
      } finally { draft.busy = false; }
    },
    async commit(key, pin, consent = false) {
      const draft = entry(key, false);
      const view = current(key, draft);
      if (!draft.approved) throw new Error('请先提交成员资料。');
      const { fields } = validateMemberEnrollment({ ...draft.approved.fields, consent: draft.approved.consent || consent === true }, view, draft.photos.length);
      verifyPin(draft.actorId, pin);
      draft.busy = true;
      try {
        const result = await addMember({ ...fields, actorId: draft.actorId, actorPin: pin }, draft.photos);
        drafts.delete(key);
        const state = context();
        if (state.revision !== draft.revision || state.view.user.id !== draft.actorId) {
          throw new Error('管理员身份已变化，请在管理中心查看录入结果。');
        }
        return { ...result, reply: `${fields.newOrganization ? `已新建「${fields.newOrganization.name}」，并录入` : '已录入'} ${fields.name}（${fields.login}），人脸已登记。` };
      } finally { draft.busy = false; }
    },
  };
}
