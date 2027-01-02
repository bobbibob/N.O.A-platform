import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './server.mjs';
import { catalogFromModels } from '/opt/noa/web-agents/agent-mvc3ow7w-0ad9a7/studio-module/src/catalog.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createChatSessions } from './chat-sessions.mjs';

const script = await readFile(new URL('./public/chat.js', import.meta.url), 'utf8');
// Evaluate only the marked helper block of the browser IIFE.
function chatResponseHelpers() {
  const block = /\/\/ chat-response:start[^\n]*\n([\s\S]*?)\/\/ chat-response:end/.exec(script)?.[1];
  assert.ok(block, 'chat-response helper block present');
  const context = { Response };
  vm.runInNewContext(`${block}\nthis.helpers = { readChatResponse, describeChatResponse, sendOutcome };`, context);
  return context.helpers;
}
const html = (status, type = 'text/html; charset=utf-8') => new Response('<!DOCTYPE html><html><body>ERR_NGROK_8012</body></html>', { status, headers: { 'Content-Type': type } });
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

test('chat send: the old client path reproduces the raw SyntaxError on an HTML page', async () => {
  await assert.rejects(html(502).json(), error => error instanceof SyntaxError && /Unexpected token/.test(error.message));
});

test('chat send: HTML or broken JSON is an unconfirmed delivery without a raw SyntaxError', async () => {
  const { readChatResponse, describeChatResponse, sendOutcome } = chatResponseHelpers();
  for (const response of [html(502), html(200), html(504), new Response('<html>', { status: 200, headers: { 'Content-Type': 'application/json' } }), new Response('', { status: 202 })]) {
    const result = await readChatResponse(response);
    assert.equal(result.ok, false);
    assert.equal(result.json, false);
    assert.equal(sendOutcome(result), 'uncertain');
    const message = describeChatResponse(result, 'x');
    assert.match(message, new RegExp(`не JSON \\(HTTP ${response.status}\\)`));
    assert.doesNotMatch(message, /Unexpected token|SyntaxError|<!DOCTYPE/);
  }
});

test('chat send: JSON status decides accepted, rejected or uncertain', async () => {
  const { readChatResponse, describeChatResponse, sendOutcome } = chatResponseHelpers();
  const accepted = await readChatResponse(json(202, { message: { id: 'msg_chat_1', status: 'queued' } }));
  assert.equal(sendOutcome(accepted), 'accepted');
  assert.equal(accepted.data.message.status, 'queued');
  for (const status of [400, 409, 415, 429]) {
    const result = await readChatResponse(json(status, { error: `ошибка ${status}` }));
    assert.equal(sendOutcome(result), 'rejected');
    assert.equal(describeChatResponse(result, 'x'), `ошибка ${status}`);
  }
  // The server's own 503 means it could not confirm delivery: never treat it as a definite failure.
  for (const status of [500, 502, 503]) assert.equal(sendOutcome(await readChatResponse(json(status, { error: 'нет' }))), 'uncertain');
  assert.equal(sendOutcome(await readChatResponse(json(200, [1]))), 'uncertain');
});

test('chat send: no automatic resend; manual retry reuses the same request', () => {
  const calls = [...script.matchAll(/sendPending\(/g)].length;
  assert.equal(calls, 3, 'definition, submit and the explicit «Повторить» button only');
  const body = /async function sendPending[\s\S]*?\n  }\n/.exec(script)[0];
  assert.doesNotMatch(body, /response\.json\(\)/);
  assert.match(body, /readChatResponse\(/);
  assert.match(body, /JSON\.stringify\(message\.request\)/, 'retry sends the stored request_id');
  assert.match(body, /'uncertain'/);
  assert.doesNotMatch(body, /setTimeout|setInterval/);
  assert.match(script, /message\.status === 'failed' \|\| message\.status === 'uncertain'/);
  assert.match(script, /'\? доставка не подтверждена'/);
});

const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

test('chat send routing: Claude agent goes to its Claude queue, OpenCode agent to OpenCode, retries are idempotent', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'chat-routing-'));
  const file = path.join(directory, 'sessions.json');
  await writeFile(file, JSON.stringify([
    { id: 'ses_agent_one', title: 'Один', kind: 'agent', isAgentMain: true, app_managed: true },
    { id: 'ses_agent_two', title: 'Два', kind: 'agent', isAgentMain: true, app_managed: true },
  ]));
  const prompts = [];
  const run = async (_, args) => {
    const [, method, route] = args;
    const data = args[4] ? JSON.parse(args[4]) : undefined;
    const id = /^\/api\/session\/(ses[a-zA-Z0-9_]+)/.exec(route)?.[1];
    if (method === 'post' && route.endsWith('/prompt')) { prompts.push({ id, payload: data }); return { stdout: JSON.stringify({ data: { id: data.id, payload: { text: data.text }, time: { created: 1 } } }) }; }
    if (method === 'get' && id && route === `/api/session/${id}`) return { stdout: JSON.stringify({ data: { id, title: id } }) };
    return { stdout: JSON.stringify({ data: [] }) };
  };
  const enqueued = new Map();
  const claude = {
    maxConcurrent: 2,
    async enqueue(id, item) { const key = `${id}:${item.messageId}`; if (!enqueued.has(key)) enqueued.set(key, { id, ...item }); return { id: item.messageId, text: item.text, created: 1, status: 'queued' }; },
    isRunning: () => false, busy: async () => false, runningIds: () => [], account: async () => ({ installed: true, connected: true }),
    async history() { return { messages: [], pending: 0, activity: 'idle' }; }, async known() { return false; },
    async reply() { return null; }, async prompt() { return null; }, async resume() {}, async forget() {}, async stop() {},
  };
  const chatSessions = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, claude });
  await chatSessions.updateSettings('ses_agent_one', { engine: 'claude' });
  const catalog = catalogFromModels([{ model_id: 'eleven_multilingual_v2', can_do_text_to_speech: true, languages: [{ language_id: 'en', name: 'English' }] }]);
  const server = createApp({ store: new MemoryQueueStore(), catalogProvider: async () => catalog, workerToken: 'test-worker-token', chatSessions });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const post = async (session, request_id, text) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/chat/messages?session_id=${session}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, request_id }) });
    assert.match(response.headers.get('content-type'), /^application\/json/);
    return { status: response.status, data: await response.json() };
  };
  const first = await post('ses_agent_one', uuid(1), 'для Claude');
  assert.equal(first.status, 202);
  assert.equal(first.data.message.id, `msg_chat_${uuid(1).replaceAll('-', '')}`);
  assert.equal((await post('ses_agent_one', uuid(1), 'для Claude')).status, 202, 'manual retry of an uncertain send');
  assert.deepEqual([...enqueued.values()].map(item => [item.id, item.text]), [['ses_agent_one', 'для Claude']]);
  assert.equal(prompts.length, 0, 'Claude agent never reaches OpenCode');
  const second = await post('ses_agent_two', uuid(2), 'для OpenCode');
  assert.equal(second.status, 202);
  assert.deepEqual(prompts.map(item => [item.id, item.payload.text]), [['ses_agent_two', 'для OpenCode']]);
  assert.equal(enqueued.size, 1, 'OpenCode agent never reaches Claude');
  const unknown = await post('ses_missing', uuid(3), 'кому-то');
  assert.equal(unknown.status, 404);
});
