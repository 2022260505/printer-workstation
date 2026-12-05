import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { requestSignal } from './request-signal.mjs';

const cardPath = '/.well-known/agent-card.json';
const rpcPath = '/a2a';
const maxBody = 32 * 1024;

function respond(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function readRequest(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size <= maxBody) chunks.push(chunk);
      else reject(new Error('Request too large'));
    });
    request.on('error', reject);
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (error) { reject(error); }
    });
  });
}

export async function startAssistantA2A({ ask, port = 0, token = randomBytes(32).toString('hex') }) {
  const authorization = Buffer.from(`Bearer ${token}`);
  let address;
  const server = createServer({ requestTimeout: 10000 }, async (request, response) => {
    if (request.headers.host !== address.host || request.headers.origin) {
      respond(response, 403, { error: 'Local A2A clients only' });
      return;
    }
    if (request.method === 'GET' && request.url === cardPath) {
      respond(response, 200, {
        name: 'Lab Manager Bambu Robot Bridge',
        description: 'Local Lab Manager bridge to the Bambu Robot support website. Uses the workstation consultation session.',
        version: '1.0.0',
        supportedInterfaces: [{ url: new URL(rpcPath, address).href, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
        capabilities: {},
        securitySchemes: { localToken: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
        securityRequirements: [{ schemes: { localToken: { list: [] } } }],
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        skills: [{ id: 'bambu-support', name: 'Ask Bambu Robot', description: 'Ask a Bambu Lab support question.', tags: ['3d-printing', 'support'] }],
      });
      return;
    }
    if (request.method !== 'POST' || request.url !== rpcPath) {
      respond(response, 404, { error: 'Not found' });
      return;
    }
    const supplied = Buffer.from(request.headers.authorization ?? '');
    if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      respond(response, 401, { error: 'Bearer token required' });
      return;
    }
    if (!/^application\/(?:a2a\+)?json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
      respond(response, 415, { error: 'JSON required' });
      return;
    }
    let data;
    let id = null;
    const fail = (code, message) => respond(response, 200, { jsonrpc: '2.0', id, error: { code, message } });
    try { data = await readRequest(request); }
    catch { fail(-32700, 'Invalid JSON or request exceeds 32 KiB'); return; }
    if (typeof data?.id === 'string' || typeof data?.id === 'number') id = data.id;
    if (id === null || data.jsonrpc !== '2.0' || typeof data.method !== 'string') {
      fail(-32600, 'Invalid Request');
      return;
    }
    if (data.method !== 'SendMessage') {
      fail(-32601, 'Method not found');
      return;
    }
    const message = data.params?.message;
    const parts = message?.parts;
    if (message?.role !== 'ROLE_USER' || !message.messageId || typeof message.messageId !== 'string' ||
      !Array.isArray(parts) || !parts.length ||
      parts.some((part) => typeof part?.text !== 'string' || part.data != null || part.raw != null || part.url != null)) {
      fail(-32602, 'A user message with text parts is required');
      return;
    }
    const text = parts.map((part) => part.text).join('\n').trim();
    if (!text || text.length > 4000 || message.taskId || message.contextId) {
      fail(-32602, 'Send 1–4000 characters without a task or context ID');
      return;
    }
    const controller = new AbortController();
    response.once('close', () => { if (!response.writableEnded) controller.abort(); });
    try {
      const answer = await ask(text, controller.signal);
      if (controller.signal.aborted) return;
      respond(response, 200, {
        jsonrpc: '2.0', id,
        result: { message: { messageId: randomUUID(), role: 'ROLE_AGENT', parts: [{ text: answer }] } },
      });
    } catch (error) {
      if (!controller.signal.aborted) fail(-32000, error.message);
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  address = new URL(`http://127.0.0.1:${server.address().port}`);

  return {
    cardURL: new URL(cardPath, address).href,
    async send(text, { signal } = {}) {
      const response = await fetch(new URL(rpcPath, address), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: authorization.toString(), 'A2A-Version': '1.0' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: randomUUID(), method: 'SendMessage',
          params: { message: { role: 'ROLE_USER', messageId: randomUUID(), parts: [{ text }] } },
        }),
        signal: requestSignal(signal, 105000),
      });
      const data = await response.json();
      if (data.error) return { error: data.error.message };
      return { reply: data.result.message.parts[0].text };
    },
    close() {
      server.close();
      server.closeAllConnections?.();
    },
  };
}
