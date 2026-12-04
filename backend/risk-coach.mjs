import { checklist } from './print-risk.mjs';

const allowedHosts = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function createRiskCoach(base, model) {
  if (!base || !model) return null;
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || !allowedHosts.has(url.hostname) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Risk coach URL must be a loopback HTTP(S) base URL');
  }
  url.pathname = `${url.pathname.replace(/\/$/, '')}/chat/completions`;

  return async ({ memory, issues, context }) => {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        model, temperature: 0, max_tokens: 120,
        messages: [
          { role: 'system', content: 'You select the two most relevant reminders for a 3D printer operator. Use the supplied structured history and current job. Choose exactly two distinct keys from slicing, material, plate, firstLayer, in priority order. Return only JSON as {"priorities":["key1","key2"]}.' },
          { role: 'user', content: JSON.stringify({ memory, factors: issues.map(({ code }) => code), context }) },
        ],
      }),
    });
    if (!response.ok) throw new Error('Risk coach request failed');
    const result = await response.json();
    const { priorities } = JSON.parse(result.choices[0].message.content);
    if (!Array.isArray(priorities) || priorities.length !== 2 || new Set(priorities).size !== 2 ||
        priorities.some((key) => typeof key !== 'string' || !Object.hasOwn(checklist, key))) {
      throw new Error('Invalid risk coach response');
    }
    return priorities;
  };
}
