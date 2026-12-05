import { modelEndpoint } from './assistant-settings.mjs';
import { requestSignal } from './request-signal.mjs';

const maxBytes = 2 * 1024 * 1024;
const maxText = 4000;

function invalidResponse() {
  return Object.assign(new Error('Invalid model response'), { code: 'invalid-response' });
}

function normalTurn(message) {
  if (!message || typeof message !== 'object') throw invalidResponse();
  const text = typeof message.content === 'string' ? message.content.slice(0, maxText) : '';
  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content.slice(0, 20000) : '';
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls.slice(0, 5) : [];
  return { text, reasoning, calls };
}

async function readStream(body, onText) {
  const decoder = new TextDecoder();
  const calls = new Map();
  let text = '';
  let reasoning = '';
  let remaining = '';
  let size = 0;
  let finished = false;

  function receive(event) {
    const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data.trim() === '[DONE]') { finished = true; return; }
    let item;
    try { item = JSON.parse(data); } catch { throw invalidResponse(); }
    if (item.error) throw invalidResponse();
    const choice = item.choices?.[0];
    if (choice?.finish_reason) finished = true;
    const delta = choice?.delta;
    if (typeof delta?.content === 'string' && text.length < maxText) {
      text = (text + delta.content).slice(0, maxText);
      onText(text);
    }
    if (typeof delta?.reasoning_content === 'string') reasoning = (reasoning + delta.reasoning_content).slice(0, 20000);
    for (const call of delta?.tool_calls ?? []) {
      if (!Number.isInteger(call.index) || call.index < 0 || call.index > 4) continue;
      const entry = calls.get(call.index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (typeof call.id === 'string') entry.id = call.id;
      if (typeof call.function?.name === 'string') entry.function.name += call.function.name;
      if (typeof call.function?.arguments === 'string') entry.function.arguments += call.function.arguments;
      calls.set(call.index, entry);
    }
  }

  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw invalidResponse();
    remaining += decoder.decode(chunk, { stream: true });
    const events = remaining.split(/\r?\n\r?\n/);
    remaining = events.pop();
    for (const event of events) receive(event);
  }
  receive(remaining + decoder.decode());
  if (!finished || (!text.trim() && !calls.size)) throw invalidResponse();
  return { text, reasoning, calls: [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call) };
}

export function createAssistantModel(base, model, { apiKey, allowRemote = false } = {}) {
  if (!base || !model) return null;
  const endpoint = modelEndpoint(base, allowRemote);
  endpoint.pathname = `${endpoint.pathname.replace(/\/$/, '')}/chat/completions`;
  return async (messages, { signal, onText = () => {}, tools = [], maxTokens = 1800, timeout = 35000 } = {}) => {
    async function request(stream, definitions) {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal: requestSignal(signal, timeout),
        headers: { 'Content-Type': 'application/json', ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
        body: JSON.stringify({ model, messages, stream, max_tokens: maxTokens,
          ...(definitions.length && { tools: definitions }) }),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw Object.assign(new Error('Model request failed'), { status: response.status });
      }
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        return readStream(response.body, onText);
      }
      let content;
      try { content = await response.json(); }
      catch (error) {
        if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
        throw invalidResponse();
      }
      const turn = normalTurn(content?.choices?.[0]?.message);
      if (!turn.text.trim() && !turn.calls.length) throw invalidResponse();
      if (turn.text) onText(turn.text);
      return turn;
    }
    try {
      return await request(true, tools);
    } catch (error) {
      if (error.status !== 400 && error.status !== 422) throw error;
      // A streaming rejection does not mean the gateway lacks tools.
      try { return await request(false, tools); }
      catch (retryError) {
        if (!tools.length || ![400, 422].includes(retryError.status)) throw retryError;
        throw Object.assign(new Error('Model gateway rejected tool calls'), { code: 'tools-unavailable' });
      }
    }
  };
}
