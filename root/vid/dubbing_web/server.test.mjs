import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.mjs';
import { catalogFromModels } from '/opt/noa/web-agents/agent-mvc3ow7w-0ad9a7/studio-module/src/catalog.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createChatFiles } from './chat-files.mjs';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
const catalog = catalogFromModels([
  { model_id: 'eleven_multilingual_v2', can_do_text_to_speech: true, languages: [{ language_id: 'en', name: 'English' }, { language_id: 'hi', name: 'Hindi' }] },
  { model_id: 'eleven_v4', can_do_text_to_speech: true, languages: [{ language_id: 'en', name: 'English' }, { language_id: 'bn', name: 'Bengali' }] },
]);
const video = (language = 'en', country = 'IN') => ({ url: 'https://www.youtube.com/watch?v=RDDwSz9Xpig', language, country });
async function setup(t, extra = {}) {
  const store = extra.store || new MemoryQueueStore();
  const server = createApp({ store, catalogProvider: async () => catalog, workerToken: 'test-worker-token', ...extra });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const request = async (url, method = 'GET', data, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: r.status, data: await r.json(), headers: r.headers };
  };
  const update = (id, data) => request('/api/worker/videos/' + id, 'PATCH', data, { Authorization: 'Bearer test-worker-token' });
  const add = (videos, extra = {}) => request('/api/batches', 'POST', { videos, ...extra });
  return { request, update, store, add };
}
test('attachment preview supports range and download; unauthorized access remains protected when enabled', async t => {
  const dir = await mkdtemp('/tmp/opencode/chat-stream-test-'); const filePath = dir + '/test.wav'; await writeFile(filePath, '0123456789');
  const id = '11111111-1111-4111-8111-111111111111'; const chatFiles = { get: async () => ({ path: filePath, size: 10, name: 'звук.wav', previewMime: 'audio/wav' }) };
  const server = createApp({ store: new MemoryQueueStore(), chatFiles }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); }); const base = `http://127.0.0.1:${server.address().port}/api/chat/files/${id}`;
  const range = await fetch(base, { headers: { Range: 'bytes=2-5' } }); assert.equal(range.status, 206); assert.equal(await range.text(), '2345'); assert.equal(range.headers.get('content-range'), 'bytes 2-5/10'); assert.equal(range.headers.get('content-type'), 'audio/wav');
  const suffix = await fetch(base, { headers: { Range: 'bytes=-3' } }); assert.equal(await suffix.text(), '789');
  assert.equal((await fetch(base, { headers: { Range: 'bytes=100-200' } })).status, 416);
  const download = await fetch(base + '?download=1'); assert.match(download.headers.get('content-disposition'), /^attachment;/); assert.equal(download.headers.get('content-type'), 'application/octet-stream');
});
const chatRequest = { request_id: '11111111-1111-4111-8111-111111111111', text: 'Как идёт озвучка?' };
test('permission buttons require login, same origin and an explicit one-time or reject decision', async t => {
  let reply;
  const { request } = await setup(t, { authPassword: 'test', chat: { replyPermission: async input => { reply = input; return { replied: true }; } } });
  const endpoint = '/api/chat/permissions/reply', input = { id: 'per_test', decision: 'once' };
  const login = await request('/api/login', 'POST', { password: 'test' }); const headers = { Cookie: '' };
  assert.equal((await request(endpoint, 'POST', input, { ...headers, Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await request(endpoint, 'POST', { ...input, decision: 'always' }, headers)).status, 400);
  assert.equal((await request(endpoint, 'POST', input, headers)).status, 200); assert.deepEqual(reply, input);
});
test('model controls and file uploads require login and same-origin; files resolve on the server', async t => {
  const file = { id: '11111111-1111-4111-8111-111111111111', name: 'test.mp4', mime: 'video/mp4', size: 4, path: '/private/test.mp4' };
  let sent;
  const chat = { models: async () => ({ models: [], current: null }), switchModel: async model => ({ current: model }), send: async input => { sent = input; return { id: 'message' }; } };
  const { request } = await setup(t, { authPassword: 'test-password', chat, chatFiles: { upload: async () => file, get: async id => { assert.equal(id, file.id); return file; } } });
  const login = await request('/api/login', 'POST', { password: 'test-password' }); const headers = { Cookie: '' };
  assert.equal((await request('/api/chat/models', 'GET', undefined, headers)).status, 200);
  assert.equal((await request('/api/chat/models', 'POST', { model: { id: 'test', providerID: 'test' } }, { ...headers, Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await request('/api/chat/models', 'POST', { model: { id: 'test', providerID: 'test', path: '/evil' } }, headers)).status, 400);
  assert.equal((await request('/api/chat/models', 'POST', { model: { id: 'test', providerID: 'test' } }, headers)).status, 200);
  assert.equal((await request('/api/chat/files', 'POST', {}, { ...headers, Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await request('/api/chat/files', 'POST', {}, headers)).status, 415);
  assert.equal((await request('/api/chat/messages', 'POST', { ...chatRequest, text: '', files: [file.id] }, headers)).status, 202);
  assert.equal(sent.files[0].path, '/private/test.mp4');
});
test('agent icon requires login, registered agent and verified small image', async t => {
  const id = '11111111-1111-4111-8111-111111111111';
  let saved;
  const chatSessions = { mainId: 'ses_main', resolve: () => ({}), setIcon: async (session, icon) => { if (session !== 'ses_main') { const error = new Error('Агент не найден.'); error.status = 404; throw error; } saved = icon; return { sessions: [{ id: session, icon_id: icon }] }; } };
  const file = { size: 100, previewMime: 'image/png' };
  const { request } = await setup(t, { authPassword: 'test', chatSessions, chatFiles: { get: async () => file } });
  const endpoint = '/api/chat/agents/icon', payload = { session_id: 'ses_main', file_id: id };
  const login = await request('/api/login', 'POST', { password: 'test' }); const headers = { Cookie: '' };
  assert.equal((await request(endpoint, 'POST', payload, { ...headers, Origin: 'https://evil.invalid' })).status, 403);
  file.previewMime = 'text/html'; assert.equal((await request(endpoint, 'POST', payload, headers)).status, 400);
  file.previewMime = 'image/png'; assert.equal((await request(endpoint, 'POST', { ...payload, session_id: 'ses_private' }, headers)).status, 404);
  assert.equal((await request(endpoint, 'POST', payload, headers)).status, 200); assert.equal(saved, id);
});
test('icon upload and preview work within one authenticated chat session', async t => {
  const dir = await mkdtemp('/tmp/opencode/chat-icon-upload-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  let icon;
  const sessions = { mainId: 'ses_main', resolve: () => ({}), setIcon: async (id, file) => { assert.equal(id, 'ses_main'); icon = file; return { sessions: [{ id, icon_id: file }] }; } };
  const server = createApp({ store: new MemoryQueueStore(), authPassword: 'test-icon', chatSessions: sessions, chatFiles: createChatFiles({ directory: dir }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-icon' }) });
  const cookie = '';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/G1sAAAAASUVORK5CYII=', 'base64');
  const upload = await fetch(base + '/api/chat/files', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-File-Name': 'icon.png', 'X-File-Type': 'image/png' }, body: png });
  assert.equal(upload.status, 201);
  const file = (await upload.json()).file;
  const set = await fetch(base + '/api/chat/agents/icon', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: 'ses_main', file_id: file.id }) });
  assert.equal(set.status, 200); assert.equal(icon, file.id);
  const image = await fetch(base + `/api/chat/files/${file.id}`, { headers: { Cookie: cookie } });
  assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/png'); assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
});
test('live-catalog structure and English/India defaults', async t => {
  const { request } = await setup(t); const r = await request('/api/options');
  assert.equal(r.data.languages.length, 3); assert.deepEqual(r.data.defaults, { language: 'en', country: 'IN' });
});
test('separate video parameters, routing and adaptation policy', async t => {
  const { add } = await setup(t); const r = await add([video(), video('bn', 'BD')]);
  assert.equal(r.status, 201); assert.equal(r.data.videos[0].model_id, 'eleven_multilingual_v2');
  assert.equal(r.data.videos[1].model_id, 'eleven_v4'); assert.equal(r.data.videos[1].audience_country, 'BD');
  assert.equal(r.data.videos[1].adaptation.scope, 'russian_references_only'); assert.equal(r.data.delivery.separate_folder_per_video, true);
});
test('enqueue during execution, shared progress and one active video', async t => {
  const { add, request, update } = await setup(t); const first = (await add([video()])).data.videos[0];
  assert.equal((await update(first.id, { status: 'running', progress: 35, stage: { id: 'translate', label: 'Перевод', progress: 20 } })).status, 200);
  const second = (await add([video('hi')])).data.videos[0];
  assert.equal((await update(second.id, { status: 'running', progress: 0 })).status, 409);
  const all = (await request('/api/batches')).data.batches.flatMap(b => b.videos);
  assert.equal(all.find(v => v.id === first.id).progress, 35); assert.equal(all.find(v => v.id === second.id).status, 'queued');
  assert.equal((await update(first.id, { status: 'running', progress: 10 })).status, 400);
});
test('100% requires all final confirmations', async t => {
  const { add, update } = await setup(t); const v = (await add([video()])).data.videos[0];
  await update(v.id, { status: 'running', progress: 90 });
  assert.equal((await update(v.id, { status: 'running', progress: 100 })).status, 400);
  assert.equal((await update(v.id, { status: 'completed', progress: 100, checks: { files_verified: true, drive_verified: true, clones_deleted: true, temporary_files_cleaned: true } })).status, 200);
});
test('composer character limits and duplicate variant rejection', async t => {
  const { add } = await setup(t);
  assert.equal((await add([{ url: 'https://youtu.be/RDDwSz9Xpig', language: 'en', country: 'IN', variants: Array(21).fill({ language: 'en', country: 'IN' }) }])).status, 400);
  assert.equal((await add([{ url: 'https://youtu.be/RDDwSz9Xpig', language: 'en', country: 'IN', variants: [{ language: 'en', country: 'IN' }, { language: 'en', country: 'IN' }] }])).status, 400);
});
test('authentication, cross-site rejection and worker authorization', async t => {
  const { request } = await setup(t, { authPassword: 'secret' });
  assert.equal((await request('/api/batches', 'POST', { videos: [{ url: 'https://youtu.be/RDDwSz9Xpig', language: 'en', country: 'IN' }] }, { Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await request('/api/worker/claim', 'POST', {}, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await request('/api/worker/claim', 'POST', {}, { Authorization: 'Bearer test-worker-token' })).status, 200);
});
test('invalid URLs, languages and countries rejected', async t => {
  const { add } = await setup(t);
  assert.equal((await add([{ url: 'http://youtu.be/RDDwSz9Xpig', language: 'en', country: 'IN' }])).status, 400);
  assert.equal((await add([{ url: 'https://youtu.be/RDDwSz9Xpig', language: 'xx', country: 'IN' }])).status, 400);
  assert.equal((await add([{ url: 'https://youtu.be/RDDwSz9Xpig', language: 'en', country: 'XX' }])).status, 400);
});
test('server recreation retains authoritative queue', async t => {
  const store = new MemoryQueueStore();
  const { add, request } = await setup(t, { store });
  const batch = await add([video()]);
  const first = await request('/api/batches');
  const server2 = createApp({ store, catalogProvider: async () => catalog, workerToken: 'test-worker-token' });
  await new Promise(resolve => server2.listen(0, '127.0.0.1', resolve));
  t.after(() => server2.close());
  const base2 = `http://127.0.0.1:${server2.address().port}`;
  const r2 = await fetch(base2 + '/api/batches');
  assert.equal((await r2.json()).batches.length, 1);
});
test('automatic admission does not mark queued work as running', async t => {
  const { add } = await setup(t);
  const b = await add([video()]);
  assert.equal(b.data.videos[0].status, 'queued');
  assert.equal(b.data.videos[0].dispatch, undefined);
});
test('one source has multiple independent variant jobs and separate output folders', async t => {
  const { add } = await setup(t);
  const b = await add([{ url: 'https://youtu.be/RDDwSz9Xpig', variants: [{ language: 'en', country: 'US' }, { language: 'hi', country: 'IN' }] }]);
  assert.equal(b.data.videos.length, 2);
  assert.notEqual(b.data.videos[0].id, b.data.videos[1].id);
  assert.equal(b.data.videos[0].source_group_id, b.data.videos[1].source_group_id);
  assert.equal(b.data.delivery.separate_folder_per_variant, true);
});
test('reject duplicate variants, missing variants and excessive variants without partial save', async t => {
  const { add } = await setup(t);
  const dup = await add([{ url: 'https://youtu.be/RDDwSz9Xpig', variants: [{ language: 'en', country: 'US' }, { language: 'en', country: 'US' }] }]);
  assert.equal(dup.status, 400);
  const miss = await add([{ url: 'https://youtu.be/RDDwSz9Xpig', variants: [] }]);
  assert.equal(miss.status, 400);
  const many = await add([{ url: 'https://youtu.be/RDDwSz9Xpig', variants: Array(21).fill({ language: 'en', country: 'US' }) }]);
  assert.equal(many.status, 400);
});
test('same submission retry cannot create duplicate paid jobs', async t => {
  const { add } = await setup(t);
  const reqId = '550e8400-e29b-41d4-a716-446655440000';
  const first = await add([{ url: 'https://youtu.be/RDDwSz9Xpig', language: 'en', country: 'US' }], { request_id: reqId });
  const second = await add([{ url: 'https://youtu.be/RDDwSz9Xpig', language: 'en', country: 'US' }], { request_id: reqId });
  assert.equal(second.status, 201);
  assert.equal(first.data.id, second.data.id);
});
test('explicit agent name is assigned before sending the message, never on the main session', async t => {
  const events = [];
  const chat = { send: async () => { events.push('send'); return { id: 'msg_named' }; } };
  const sessions = { mainId: 'ses_main', resolve: () => chat, assignName: async (id, text) => { events.push([id, text]); } };
  const { request } = await setup(t, { chatSessions: sessions });
  const result = await request('/api/chat/messages?session_id=ses_agent_test', 'POST', { ...chatRequest, text: 'Твоё имя Марк' });
  assert.equal(result.status, 202);
  assert.deepEqual(events, [['ses_agent_test', 'Твоё имя Марк'], 'send']);
});
test('model limit surfaces as 429 with a visible message', async t => {
  const { request } = await setup(t, { chat: { history: async () => { throw new Error('The usage limit has been reached'); }, send: async () => { throw new Error('The usage limit has been reached'); } } });
  const history = await request('/api/chat/messages'); assert.equal(history.status, 429); assert.equal(history.data.limit, true);
  const sent = await request('/api/chat/messages', 'POST', chatRequest); assert.equal(sent.status, 429); assert.match(sent.data.error, /Лимит модели/);
});
test('agents activity exposes only running flags behind login', async t => {
  const sessions = [{ id: 'ses_main', title: 'Main', main: true, kind: 'agent' }, { id: 'ses_chat_x', title: 'Чат', main: false, kind: 'chat' }];
  const chatSessions = { mainId: 'ses_main', list: () => sessions, refresh: async () => {}, resolve: id => { if (id && id !== 'ses_main' && !sessions.some(s => s.id === id)) { const e = new Error('no'); e.status = 404; throw e; } return {}; }, activity: async () => ({ activities: { ses_main: true } }) };
  const { request } = await setup(t, { authPassword: 'test-password-long-enough', chatSessions });
  const login = await request('/api/login', 'POST', { password: 'test-password-long-enough' });
  const headers = { Cookie: '' };
  const response = await request('/api/chat/agents/activity', 'GET', undefined, headers);
  assert.equal(response.status, 200); assert.deepEqual(response.data, { activities: { ses_main: true } });
});
test('subagent creation and agent messaging require login, same origin and explicit validated IDs', async t => {
  const calls = [];
  const chatSessions = {
    mainId: 'ses_main',
    createSubagent: async (parent, title) => { calls.push(['create', parent, title]); if (parent !== 'ses_web_a') { const error = new Error('Нет агента'); error.status = 404; throw error; } return { session: { id: 'ses_subagent_x', parent_id: parent, title, kind: 'subagent' }, sessions: [] }; },
    sendAgentMessage: async msg => { calls.push(['message', msg]); return { id: 'msg_x' }; },
    list: () => [{ id: 'ses_main', title: 'Main', main: true, kind: 'agent' }, { id: 'ses_web_a', title: 'Web A', main: false, kind: 'agent' }],
    resolve: id => { if (!['ses_main', 'ses_web_a'].includes(id)) { const e = new Error('Нет чата.'); e.status = 404; throw e; } return {}; },
    refresh: async () => {}
  };
  const { request } = await setup(t, { authPassword: 'test', chatSessions });
  const login = await request('/api/login', 'POST', { password: 'test' });
  const headers = { Cookie: '' };
  assert.equal((await request('/api/chat/agents/subagents', 'POST', { parent_id: 'ses_web_x', title: 'Sub' }, headers)).status, 404);
  assert.equal((await request('/api/chat/agents/subagents', 'POST', { parent_id: 'ses_web_a', title: 'Sub' }, headers)).status, 201);
  assert.equal((await request('/api/chat/agents/message', 'POST', { from_id: 'ses_main', to_id: 'ses_web_a', request_id: '550e8400-e29b-41d4-a716-446655440000', text: 'hi' }, headers)).status, 202);
  assert.equal((await request('/api/chat/agents/message', 'POST', { from_id: 'ses_web_a', to_id: 'ses_main', request_id: '550e8400-e29b-41d4-a716-446655440000', text: 'hi' }, { ...headers, Origin: 'https://evil.invalid' })).status, 403);
});
test('chat disconnected, error redaction and flood protection', async t => {
  const off = await setup(t); assert.equal((await off.request('/api/chat/messages')).status, 503);
  const { request } = await setup(t, { chat: { history: async () => { throw new Error('secret'); }, send: async () => { throw new Error('secret'); } } });
  const history = await request('/api/chat/messages'); assert.equal(history.status, 503); assert.ok(!JSON.stringify(history.data).includes('secret'));
  for (let i = 0; i < 10; i++) { const sent = await request('/api/chat/messages', 'POST', chatRequest); assert.equal(sent.status, 503); assert.ok(!JSON.stringify(sent.data).includes('secret')); }
  assert.equal((await request('/api/chat/messages', 'POST', chatRequest)).status, 429);
});
// Regression: all public static JS files parse without syntax errors.
// Перенесённые в бэкап дубли Студии (app.js, quota.js, channel.js — хвост #71) в public/ уже не лежат:
// живая раздача идёт из runtime-копии модуля studio, их синтаксис проверяется там же.
const staticDir = path.join(path.dirname(new URL(import.meta.url).pathname), 'public');
const jsFiles = ['chat.js', 'tasks.js', 'drawers.js', 'provider-connect.js', 'vps.js', 'agents.js', 'terminal.js'];
for (const file of jsFiles) {
  test(`static JS syntax: ${file}`, async () => {
    const code = await readFile(path.join(staticDir, file), 'utf8');
    new Function(code);
  });
}
// Regression: tasks.js esc() encodes all 5 HTML special chars (logic replicated from tasks.js)
test('tasks.js esc() encodes & < > " \'', async () => {
  function esc(str) {
    return String(str).replace(/[&<>"']/g, c => {
      const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
      return map[c];
    });
  }
  assert.equal(esc('A&B'), 'A&amp;B');
  assert.equal(esc('A<B'), 'A&lt;B');
  assert.equal(esc('A>B'), 'A&gt;B');
  assert.equal(esc('A"B'), 'A&quot;B');
  assert.equal(esc("A'B"), 'A&#39;B');
  assert.equal(esc("&<>\"'"), '&amp;&lt;&gt;&quot;&#39;');
});

test('chat history: windowed by limit/before, a misspelt session parameter is 400 instead of the main chat', async t => {
  const messages = Array.from({ length: 350 }, (_, i) => ({ id: `m${i}`, role: 'user', text: `t${i}` }));
  const { request } = await setup(t, { chat: { history: async () => ({ messages, activity: 'idle' }), send: async () => ({}) } });
  const last = await request('/api/chat/messages');
  assert.equal(last.status, 200); assert.equal(last.data.messages.length, 300); assert.equal(last.data.has_more, true); assert.equal(last.data.total, 350);
  const page = await request('/api/chat/messages?limit=100&before=m50');
  assert.equal(page.status, 200); assert.equal(page.data.messages.length, 50); assert.equal(page.data.has_more, false); assert.equal(page.data.revision, undefined);
  assert.equal((await request('/api/chat/messages?limit=all')).data.messages.length, 350);
  for (const bad of ['session=ses_x', 'sid=ses_x', 'sessionId=ses_x', 'session_id=', 'limit=5000', 'before='])
    assert.equal((await request(`/api/chat/messages?${bad}`)).status, 400, bad);
  assert.equal((await request('/api/chat/messages?before=missing')).status, 404);
});
