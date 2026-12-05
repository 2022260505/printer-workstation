export function isAssistantAvailable() {
  return typeof globalThis.workstation?.sendAssistantMessage === 'function';
}

export async function sendAssistantMessage(messages, { id, threadId, publicOnly = false, enrollmentDetails = false, guided = false, attachmentIds = [] } = {}) {
  if (!isAssistantAvailable()) return null;

  const { reply, notice, error, importDraft, guidedForm, enrollment, prefill, cancelled } = await globalThis.workstation
    .sendAssistantMessage({ id, threadId, messages, enrollmentDetails, guided, attachmentIds, scope: publicOnly ? 'public' : 'member' });
  if (cancelled) return { cancelled: true };
  if (error) throw new Error(error);
  if (typeof reply !== 'string' || !reply.trim()) {
    throw new Error('Empty assistant response');
  }
  return { reply, notice, importDraft, guidedForm, enrollment, prefill };
}
