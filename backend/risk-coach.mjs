import { checklist } from './print-risk.mjs';
import { modelEndpoint } from './assistant-settings.mjs';

export function createLocalChat(base, model, { apiKey, allowRemote = false } = {}) {
  if (!base || !model) return null;
  let url;
  try { url = modelEndpoint(base, allowRemote); }
  catch (error) {
    if (!allowRemote) throw new Error('Local model URL must be a loopback HTTP(S) base URL');
    throw error;
  }
  url.pathname = `${url.pathname.replace(/\/$/, '')}/chat/completions`;

  return async (messages, maxTokens, timeout = 8000) => {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({
        model, temperature: 0, max_tokens: maxTokens, messages,
      }),
    });
    if (!response.ok) throw new Error('Local model request failed');
    const result = await response.json();
    const content = result.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('Empty local model response');
    return content.trim();
  };
}

export function createRiskCoach(base, model) {
  const chat = createLocalChat(base, model);
  if (!chat) return null;
  return async ({ memory, issues, context }) => {
    const reply = await chat([
      { role: 'system', content: 'You select the two most relevant reminders for a 3D printer operator. Use the supplied structured history and current job. Choose exactly two distinct keys from slicing, material, plate, firstLayer, in priority order. Return only JSON as {"priorities":["key1","key2"]}.' },
      { role: 'user', content: JSON.stringify({ memory, factors: issues.map(({ code }) => code), context }) },
    ], 120);
    const { priorities } = JSON.parse(reply);
    if (!Array.isArray(priorities) || priorities.length !== 2 || new Set(priorities).size !== 2 ||
        priorities.some((key) => typeof key !== 'string' || !Object.hasOwn(checklist, key))) {
      throw new Error('Invalid risk coach response');
    }
    return priorities;
  };
}
