export function isAssistantAvailable() {
  return typeof globalThis.workstation?.sendAssistantMessage === 'function';
}

export async function sendAssistantMessage(messages) {
  if (!isAssistantAvailable()) return null;

  const { reply, notice, error } = await globalThis.workstation.sendAssistantMessage(messages);
  if (error) throw new Error(error);
  if (typeof reply !== 'string' || !reply.trim()) {
    throw new Error('Empty assistant response');
  }
  return { reply, notice };
}
