export function isAssistantAvailable() {
  return typeof globalThis.workstation?.sendAssistantMessage === 'function';
}

export async function sendAssistantMessage(text) {
  if (!isAssistantAvailable()) return null;

  const { reply, error } = await globalThis.workstation.sendAssistantMessage(text);
  if (error) throw new Error(error);
  if (typeof reply !== 'string' || !reply.trim()) {
    throw new Error('Empty assistant response');
  }
  return reply;
}
