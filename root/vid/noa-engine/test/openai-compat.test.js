import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openaiCompatProvider, toOpenAIMessages } from '../src/providers/openai-compat.js';

const sse = objs => objs.map(o => 'data: ' + (typeof o === 'string' ? o : JSON.stringify(o)) + '\n\n').join('');
const serve = (handler) => new Promise(r => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => r({ s, url: `http://127.0.0.1:${s.address().port}/v1` })); });
const collect = async g => { const a = []; for await (const e of g) a.push(e); return a; };

test('текст + usage стримятся', async () => {
  let seen;
  const { s, url } = await serve((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { seen = { auth: req.headers.authorization, body: JSON.parse(b) };
    res.end(sse([{ choices: [{ delta: { content: 'при' } }] }, { choices: [{ delta: { content: 'вет' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }, '[DONE]'])); }); });
  const ev = await collect(openaiCompatProvider({ baseUrl: url, apiKey: 'k', model: 'm' }).stream({ system: 'sys', messages: [{ role: 'user', content: 'x' }] }));
  s.close();
  assert.equal(ev.filter(e => e.type === 'text').map(e => e.text).join(''), 'привет');
  assert.deepEqual(ev.find(e => e.type === 'usage'), { type: 'usage', inputTokens: 5, outputTokens: 2 });
  assert.equal(ev.at(-1).reason, 'end_turn');
  assert.equal(seen.auth, 'Bearer k'); assert.equal(seen.body.messages[0].role, 'system');
});

test('tool_call собирается из фрагментов', async () => {
  const { s, url } = await serve((req, res) => { req.resume(); req.on('end', () => res.end(sse([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{"pa' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] }, finish_reason: 'tool_calls' }] }, '[DONE]']))); });
  const ev = await collect(openaiCompatProvider({ baseUrl: url, model: 'm' }).stream({ messages: [], tools: [{ name: 'read', schema: {} }] }));
  s.close();
  assert.deepEqual(ev.find(e => e.type === 'tool_call'), { type: 'tool_call', id: 'c1', name: 'read', input: { path: 'a' } });
  assert.equal(ev.at(-1).reason, 'tool_use');
});

test('HTTP-ошибка → stop error', async () => {
  const { s, url } = await serve((req, res) => { req.resume(); req.on('end', () => { res.statusCode = 429; res.end('limit'); }); });
  const ev = await collect(openaiCompatProvider({ baseUrl: url, model: 'm' }).stream({ messages: [] }));
  s.close();
  assert.equal(ev.at(-1).reason, 'error'); assert.match(ev[0].text, /429/);
});

test('конвертация истории: tool_call и tool_result', () => {
  const m = toOpenAIMessages('', [{ role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'tool_call', id: 'i', name: 'n', input: { q: 1 } }] }, { role: 'user', content: [{ type: 'tool_result', id: 'i', output: 'r' }] }]);
  assert.equal(m[0].tool_calls[0].function.arguments, '{"q":1}');
  assert.deepEqual(m[1], { role: 'tool', tool_call_id: 'i', content: 'r' });
});
