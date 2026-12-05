import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createAssistantModel } from '../backend/assistant-model.mjs';
import { modelFailureMessage } from '../backend/assistant-errors.mjs';

test('assistant transport emits incremental model text and keeps thinking content out of the preview', async (t) => {
  const server = createServer(async (request, response) => {
    assert.equal(request.url, '/v1/chat/completions');
    request.resume();
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`);
    emit({ reasoning_content: 'private preliminary text' });
    emit({ content: '先检查' });
    emit({ content: '型号。' }, 'stop');
    response.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const model = createAssistantModel(`http://127.0.0.1:${server.address().port}/v1`, 'test-model');
  const text = [];
  const reply = await model([{ role: 'user', content: '怎么换喷头？' }], { onText: (part) => text.push(part) });
  assert.deepEqual(text, ['先检查', '先检查型号。']);
  assert.equal(reply.text, '先检查型号。');
  assert.match(reply.reasoning, /private/);
});

test('an authentication failure retains its error class and does not leak the response', async (t) => {
  let count = 0;
  const server = createServer((request, response) => {
    count++;
    request.resume();
    response.writeHead(401).end('provider-private-details');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const model = createAssistantModel(`http://127.0.0.1:${server.address().port}/v1`, 'test-model');
  await assert.rejects(model([{ role: 'user', content: 'OK' }]), (error) =>
    /鉴权失败/.test(modelFailureMessage(error)) && !error.message.includes('private'));
  assert.equal(count, 1);
});

test('a gateway that rejects streaming still receives the enrollment tool on retry', async (t) => {
  const requests = [];
  const call = { id: 'call-1', type: 'function', function: { name: 'collect_member_details', arguments: '{}' } };
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks));
    requests.push(data);
    if (data.stream) return response.writeHead(422).end();
    response.end(JSON.stringify({ choices: [{ message: { tool_calls: [call] } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const model = createAssistantModel(`http://127.0.0.1:${server.address().port}/v1`, 'test-model');
  const tools = [{ type: 'function', function: { name: call.function.name, parameters: { type: 'object' } } }];
  assert.deepEqual((await model([{ role: 'user', content: '把小林加入音乐协会' }], { tools })).calls, [call]);
  assert.deepEqual(requests.map(({ stream, tools }) => [stream, tools[0].function.name]), [[true, call.function.name], [false, call.function.name]]);
});
