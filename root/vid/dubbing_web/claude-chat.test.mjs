import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClaudeRunner, createClaudeChat, claudeErrorMessage, createStartHealer, slicePressure } from './claude-chat.mjs';
import { createChatSessions } from './chat-sessions.mjs';
import { createRoomDelivery, createRoomReplyCollector, roomPromptId } from './room-delivery.mjs';

// Fake CLI: `respond` returns { stdout, stderr, code } or undefined to keep the child running.
function fakeClaude(respond = () => undefined) {
  const calls = [];
  const spawnImpl = (binary, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const call = { binary, args, options, child, input: '' };
    const reply = ({ stdout = '', stderr = '', code = 0 } = {}) => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      child.emit('close', code);
    };
    call.reply = reply;
    call.answer = text => reply({ stdout: JSON.stringify({ type: 'result', is_error: false, result: text }) });
    child.kill = () => setImmediate(() => child.emit('close', null));
    call.writes = [];
    // stream-json stdin: every line is one user message; the first one starts the (fake) turn.
    child.stdin = { writableEnded: false, on() {}, end() { this.writableEnded = true; }, write(line) { const text = JSON.parse(line).message.content; call.writes.push(text); if (call.writes.length > 1) return true; call.input = text; const result = respond(call); if (result) setImmediate(() => reply(result)); return true; } };
    calls.push(call);
    if (args[0] === 'auth') { const result = respond(call); if (result) setImmediate(() => reply(result)); }
    return child;
  };
  return { spawnImpl, calls };
}
const waitFor = async (check, label = 'condition') => {
  for (let attempt = 0; attempt < 200; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail(`timeout waiting for ${label}`);
};
const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
// Старые тесты проверяют очередь без ограничения скорости старта (P0 28.12); его проверяет отдельный тест ниже.
process.env.CLAUDE_START_BURST ??= '1000';

test('Claude runner: after a restart at most startBurst turns start per startWindowMs; a human message does not wait (P0 28.12)', async () => {
  const dataDir = await temp('claude-burst-');
  const { spawnImpl, calls: all } = fakeClaude();
  const turns = () => all.filter(call => call.args[0] !== 'auth');
  const settings = Object.fromEntries([1, 2, 3, 4].map(n => [`ses_${n}`, { title: String(n), claudeSessionId: uuid(n) }]));
  settings.ses_h = { title: 'Ч', claudeSessionId: uuid(6) };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 5, startBurst: 2, startWindowMs: 3000,
    priority: id => id === 'ses_h', agent: async id => settings[id] });
  for (const n of [1, 2, 3, 4]) await runner.enqueue(`ses_${n}`, { messageId: `msg_agent_${n}`, text: 'очередь', kind: 'agent', meta: { from_id: 'ses_x' } });
  await waitFor(() => turns().length === 2, 'first two started');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(turns().length, 2, 'third waits for the window');
  await runner.enqueue('ses_h', { messageId: 'msg_chat_h1', text: 'человек' });
  await waitFor(() => turns().length === 3, 'human started at once');
  assert.ok(turns()[2].args.includes(uuid(6)));
  await new Promise(resolve => setTimeout(resolve, 3100));
  await waitFor(() => turns().length === 5, 'rest started after the window');
  for (const call of turns()) call.answer('ok');
  await waitFor(() => runner.slots().limited === 0, 'slots free');
});

test('Claude runner: own persistent session per agent, minimal env, at most two concurrent requests', async () => {
  const dataDir = await temp('claude-runner-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_a: { title: 'А', instructions: 'Отвечай кратко', claudeSessionId: uuid(1) }, ses_b: { title: 'Б', claudeSessionId: uuid(2) }, ses_c: { title: 'В', claudeSessionId: uuid(3) } };
  process.env.ALINA_TEST_SECRET = 'must-not-leak';
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 2, agent: async id => settings[id] });
  try {
    for (const id of ['ses_a', 'ses_b', 'ses_c']) await runner.enqueue(id, { messageId: `msg_chat_${id.slice(-1)}1`, text: `привет ${id}` });
    await waitFor(() => calls.length === 2, 'two running');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(calls.length, 2, 'third agent waits for a free Claude slot');
    assert.deepEqual(runner.runningIds().sort(), ['ses_a', 'ses_b']);
    // Both slots start together; their spawn order is not part of the contract.
    const first = calls.find(call => call.args.includes(uuid(1)));
    if (!process.env.CLAUDE_BIN) assert.equal(first.binary, '/root/.local/bin/claude');
    assert.equal(first.options.env.HOME, '/root');
    if (!process.env.CLAUDE_CONFIG_DIR) assert.equal(first.options.env.CLAUDE_CONFIG_DIR, '/root/.claude');
    assert.equal(first.options.env.ALINA_TEST_SECRET, undefined);
    assert.deepEqual(Object.keys(first.options.env).sort(), ['BROWSER', 'CLAUDE_CONFIG_DIR', 'DISABLE_AUTOUPDATER', 'HOME', 'LANG', 'MCP_TIMEOUT', 'NOA_AGENT_ID', 'NO_COLOR', 'PATH']);
    assert.match(first.options.env.NOA_AGENT_ID, /^ses/); // #34 Б: id агента для claude-slice
    assert.ok(first.args.includes('--session-id') && first.args.includes(uuid(1)) && !first.args.includes('--resume'));
    assert.match(first.args[first.args.indexOf('--append-system-prompt') + 1], /Отвечай кратко/);
    assert.equal(first.input, 'привет ses_a');
    first.answer('Ответ А');
    await waitFor(() => calls.length === 3, 'queued agent starts');
    assert.ok(calls[2].args.includes(uuid(3)));
    const history = await runner.history('ses_a');
    assert.deepEqual(history.messages.map(item => [item.role, item.text]), [['user', 'привет ses_a'], ['assistant', 'Ответ А']]);
    await runner.enqueue('ses_a', { messageId: 'msg_chat_a2', text: 'ещё' });
    calls.find(call => call.args.includes(uuid(2))).answer('Ответ Б');
    await waitFor(() => calls.length === 4, 'second turn of A');
    assert.ok(calls[3].args.includes('--resume') && calls[3].args.includes(uuid(1)) && !calls[3].args.includes('--session-id'));
    // Same ID + same text is idempotent; same ID + other text is rejected.
    assert.equal((await runner.enqueue('ses_a', { messageId: 'msg_chat_a2', text: 'ещё' })).id, 'msg_chat_a2');
    await assert.rejects(runner.enqueue('ses_a', { messageId: 'msg_chat_a2', text: 'другое' }), error => error.status === 409);
    calls[2].answer('Ответ В'); calls[3].answer('Ответ А2');
    await waitFor(async () => !(await runner.busy('ses_a')) && !(await runner.busy('ses_c')), 'all idle');
    const saved = JSON.parse(await readFile(path.join(dataDir, 'ses_a.json'), 'utf8'));
    assert.equal(saved.started_session, uuid(1));
    assert.equal((await runner.history('ses_b')).messages.at(-1).text, 'Ответ Б');
  } finally { delete process.env.ALINA_TEST_SECRET; }
});

test('Claude runner: shutdown ends running turns (SIGTERM, SIGKILL after grace) and starts no new ones (T-MCP-403)', async () => {
  const dataDir = await temp('claude-shutdown-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, agent: async () => ({ title: 'А', claudeSessionId: uuid(5) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_a1', text: 'первый' });
  await runner.enqueue('ses_b', { messageId: 'msg_chat_b1', text: 'второй' });
  await waitFor(() => calls.length === 1, 'one running');
  const signals = [];
  calls[0].child.kill = signal => { signals.push(signal); if (signal === 'SIGKILL') setImmediate(() => calls[0].child.emit('close', null)); };
  await runner.shutdown(30);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.length, 1, 'queued turn is not started after shutdown');
  assert.deepEqual(runner.runningIds(), []);
});

test('Claude runner: turn ended by a restart is re-queued and runs again after resume (№16)', async () => {
  const dataDir = await temp('claude-restart-requeue-');
  const first = fakeClaude();
  const mk = spawnImpl => createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, agent: async () => ({ title: 'А', claudeSessionId: uuid(6) }) });
  const runner = mk(first.spawnImpl);
  await runner.enqueue('ses_r', { messageId: 'msg_chat_r1', text: 'длинная задача' });
  await waitFor(() => first.calls.length === 1, 'running');
  first.calls[0].child.kill = signal => { if (signal === 'SIGKILL') setImmediate(() => first.calls[0].child.emit('close', null)); };
  await runner.shutdown(30);
  await new Promise(resolve => setTimeout(resolve, 30));
  const second = fakeClaude();
  const runner2 = mk(second.spawnImpl);
  await runner2.resume();
  await waitFor(() => second.calls.length === 1, 'turn runs again after restart');
  // Turn-crash guard (владелец 19.11): the re-run says it continues a cut turn, so replies are not sent twice.
  assert.match(second.calls[0].input, /прерван \(перезапуск сервера\)[\s\S]*НЕ отправляй повторно[\s\S]*длинная задача/);
  assert.ok(!/прерван/.test(first.calls[0].input), 'a fresh turn carries no resume note');
});

test('Claude runner: a turn lost for good is reported via onTurnLost, a stopped one is not (владелец 19.11)', async () => {
  const dataDir = await temp('claude-turn-lost-');
  const lost = [];
  const { spawnImpl, calls } = fakeClaude(call => call.input.includes('нет входа') ? { stdout: '', stderr: 'Error: Not logged in. Please run /login', code: 1 } : undefined);
  const runner = createClaudeRunner({ dataDir, spawnImpl, onTurnLost: ev => lost.push(ev), agent: async () => ({ title: 'А', claudeSessionId: uuid(8) }) });
  await runner.enqueue('ses_lost', { messageId: 'msg_chat_l1', text: 'нет входа' });
  await waitFor(async () => (await runner.prompt('ses_lost', 'msg_chat_l1'))?.status === 'failed', 'failed');
  assert.equal(lost.length, 1);
  assert.equal(lost[0].id, 'ses_lost'); assert.equal(lost[0].messageId, 'msg_chat_l1'); assert.match(lost[0].reason, /не авторизован/);
  await runner.enqueue('ses_lost', { messageId: 'msg_chat_l2', text: 'долго' });
  await waitFor(() => calls.length === 2 && runner.isRunning('ses_lost'), 'running');
  await runner.stop('ses_lost');
  await waitFor(() => !runner.isRunning('ses_lost'), 'stopped');
  assert.equal(lost.length, 1, 'stop by the user is not a lost turn');

  const restartDir = await temp('claude-turn-lost-restart-');
  await writeFile(path.join(restartDir, 'ses_rl.json'), JSON.stringify({ version: 1, session_id: 'ses_rl', started_session: uuid(9), messages: [{ id: 'msg_chat_rl', role: 'user', kind: 'chat', text: 'x', created: 1, status: 'running', restartRetries: 2 }] }));
  const lost2 = [];
  const restarted = createClaudeRunner({ dataDir: restartDir, spawnImpl: fakeClaude().spawnImpl, onTurnLost: ev => lost2.push(ev), agent: async () => null });
  await restarted.resume();
  assert.equal((await restarted.prompt('ses_rl', 'msg_chat_rl')).status, 'interrupted');
  assert.equal(lost2.length, 1); assert.match(lost2[0].reason, /перезапуск/);
});

test('Claude runner: stop, clear errors and restart recovery', async () => {
  const dataDir = await temp('claude-runner-stop-');
  const { spawnImpl, calls } = fakeClaude(call => call.input === 'нет входа' ? { stdout: '', stderr: 'Error: Not logged in. Please run /login', code: 1 } : undefined);
  const runner = createClaudeRunner({ dataDir, spawnImpl, agent: async () => ({ title: 'А', claudeSessionId: uuid(4) }) });
  await runner.enqueue('ses_stop', { messageId: 'msg_chat_s1', text: 'долго' });
  await waitFor(() => calls.length === 1 && runner.isRunning('ses_stop'), 'running');
  assert.equal((await runner.history('ses_stop')).activity, 'running');
  await runner.stop('ses_stop');
  await waitFor(() => !runner.isRunning('ses_stop'), 'stopped');
  assert.equal(await runner.reply('ses_stop', 'msg_chat_s1'), null, 'stop is silent: no service note');
  assert.ok(!(await runner.history('ses_stop')).messages.some(m => /остановлен пользователем/.test(m.text)));
  await assert.rejects(runner.stop('ses_stop'), error => error.status === 409);
  await runner.enqueue('ses_stop', { messageId: 'msg_chat_s2', text: 'нет входа' });
  await waitFor(async () => (await runner.prompt('ses_stop', 'msg_chat_s2'))?.status === 'failed', 'failed');
  assert.match((await runner.history('ses_stop')).messages.at(-1).text, /не авторизован/);
  assert.match(claudeErrorMessage({ code: 1, stderr: 'API Error: 429 rate limit' }), /Лимит/);
  // MCP web не поднялся: не «не авторизован», а общий ярлык (его ловит автоповтор)
  assert.equal(claudeErrorMessage({ code: 1, stdout: '"tool_use_result":"Error calling tool (Read): Error: MCP tool mcp__web__approve (passed via --permission-prompt-tool) not found. Available MCP tools: none" oauth token authentication' }), 'Claude Code завершил запрос с ошибкой.');
  assert.match(claudeErrorMessage({ code: 1, stderr: 'Invalid API key · Please run /login' }), /не авторизован/);
  assert.match(claudeErrorMessage({ spawnError: { code: 'ENOENT' } }), /не найден/);
  assert.match(claudeErrorMessage({ timedOut: true }), /долго не отвечал/);

  const restartDir = await temp('claude-runner-restart-');
  await writeFile(path.join(restartDir, 'ses_restart.json'), JSON.stringify({ version: 1, session_id: 'ses_restart', started_session: uuid(5), messages: [{ id: 'msg_chat_r1', role: 'user', kind: 'chat', text: 'x', created: 1, status: 'running' }] }));
  const restarted = createClaudeRunner({ dataDir: restartDir, spawnImpl: fakeClaude().spawnImpl, agent: async () => null });
  await restarted.resume();
  assert.notEqual((await restarted.prompt('ses_restart', 'msg_chat_r1')).status, 'interrupted', '№16: a turn cut by the restart is re-queued, not dropped');
  assert.ok(!(await restarted.history('ses_restart')).messages.some(m => /перезапущен/.test(m.text)), 'restart is silent in the chat feed');
});

test('long Claude transcripts are split into head + archive and read back in full (rollq 735-b)', async () => {
  const dataDir = await temp('claude-runner-archive-');
  const old = Array.from({ length: 700 }, (_, i) => ({ id: `msg_chat_a${i}`, role: i % 2 ? 'assistant' : 'user', kind: 'chat', reply_to: i % 2 ? `msg_chat_a${i - 1}` : undefined, text: `старое ${i}`, created: i, status: 'delivered' }));
  await writeFile(path.join(dataDir, 'ses_long.json'), JSON.stringify({ version: 1, session_id: 'ses_long', started_session: uuid(7), messages: old }));
  const { spawnImpl, calls } = fakeClaude(() => ({ stdout: JSON.stringify({ type: 'result', is_error: false, result: 'ответ' }) }));
  const runner = createClaudeRunner({ dataDir, spawnImpl, agent: async () => ({ title: 'А', claudeSessionId: uuid(7) }) });
  const before = (await runner.history('ses_long')).messages.length;
  await runner.enqueue('ses_long', { messageId: 'msg_chat_new', text: 'новое' });
  const readHead = async () => JSON.parse(await readFile(path.join(dataDir, 'ses_long.json'), 'utf8'));
  await waitFor(async () => calls.length === 1 && !runner.isRunning('ses_long') && (await readHead()).messages.at(-1)?.text === 'ответ', 'archived');
  const head = await readHead();
  // Moved once at 701 messages (the prompt); the reply stays in the head until the slack is used up.
  assert.equal(head.version, 2); assert.equal(head.archived_count, 201); assert.equal(head.messages.length, 501);
  assert.ok((await readdir(dataDir)).some(name => name.startsWith('ses_long.json.legacy-')));
  const fresh = createClaudeRunner({ dataDir, spawnImpl, agent: async () => null });
  const history = (await fresh.history('ses_long')).messages;
  assert.equal(history.length, before + 2); assert.equal(history[0].text, 'старое 0');
  await fresh.forget('ses_long');
  assert.ok(!(await readdir(dataDir)).some(name => name === 'ses_long.json' || name === 'ses_long.archive.jsonl'));
});

test('Claude chat bridge keeps earlier OpenCode history and rejects attachments clearly', async () => {
  const dataDir = await temp('claude-bridge-');
  const { spawnImpl, calls } = fakeClaude(() => ({ stdout: JSON.stringify({ is_error: false, result: 'Готово' }) }));
  const runner = createClaudeRunner({ dataDir, spawnImpl, agent: async () => ({ title: 'А', claudeSessionId: uuid(6) }) });
  const openCode = { history: async () => ({ messages: [{ id: 'msg_old', role: 'assistant', text: 'старый ответ', created: 1, status: 'completed' }] }) };
  const chat = createClaudeChat({ sessionId: 'ses_bridge', runner, openCode });
  await assert.rejects(chat.send({ request_id: uuid(7), text: 'x', files: [{ id: 'f' }] }), error => error.status === 400);
  const sent = await chat.send({ request_id: uuid(7), text: 'новое' });
  assert.equal(sent.id, `msg_chat_${uuid(7).replaceAll('-', '')}`);
  await waitFor(async () => (await chat.history()).messages.length === 3, 'answer');
  const history = await chat.history();
  assert.deepEqual(history.messages.map(item => item.text), ['старый ответ', 'новое', 'Готово']);
  assert.equal(history.engine, 'claude');
  assert.equal(calls.length, 1);
  await assert.rejects(chat.switchModel({ id: 'x', providerID: 'y' }), error => error.status === 400);
});

test('Claude chat history: cached by transcript revision, earlier OpenCode history refreshed in the background', async () => {
  const dataDir = await temp('claude-cache-');
  const { spawnImpl } = fakeClaude(() => ({ stdout: JSON.stringify({ is_error: false, result: 'Готово' }) }));
  const runner = createClaudeRunner({ dataDir, spawnImpl, agent: async () => ({ title: 'А', claudeSessionId: uuid(5) }) });
  let calls = 0, release;
  const openCode = { history: () => { calls += 1; return calls === 1 ? Promise.resolve({ messages: [{ id: 'msg_old', role: 'assistant', text: 'старый', created: 1, status: 'completed' }] }) : new Promise(r => { release = r; }); } };
  const chat = createClaudeChat({ sessionId: 'ses_cache', runner, openCode });
  const first = await chat.history();
  assert.equal(first.messages.length, 1);
  assert.equal((await runner.history('ses_cache')).messages, (await runner.history('ses_cache')).messages, 'unchanged transcript reuses the built list');
  await chat.send({ request_id: uuid(8), text: 'новое' });
  await waitFor(async () => (await chat.history()).messages.length === 3, 'answer');
  assert.deepEqual((await chat.history()).messages.map(item => item.text), ['старый', 'новое', 'Готово']);
  // Expired OpenCode copy: returned at once (no wait for the slow request), one background refresh.
  const realNow = Date.now; Date.now = () => realNow() + 31_000;
  try {
    const stale = await chat.history();
    assert.equal(stale.messages[0].text, 'старый');
    await chat.history();
    assert.equal(calls, 2, 'single-flight refresh');
    release({ messages: [{ id: 'msg_old', role: 'assistant', text: 'обновлён', created: 1, status: 'completed' }] });
    await waitFor(async () => (await chat.history()).messages[0].text === 'обновлён', 'refreshed');
  } finally { Date.now = realNow; }
});

function fakeRunner({ busy = false, connected = true } = {}) {
  const enqueued = [];
  return {
    enqueued, maxConcurrent: 2,
    async enqueue(id, item) { enqueued.push({ id, ...item }); return { id: item.messageId, text: item.text, created: 1, status: 'queued' }; },
    isRunning: () => false, busy: async () => busy, runningIds: () => [],
    account: async () => ({ installed: true, connected }),
    async stop() { const error = new Error('нет активного запроса'); error.status = 409; throw error; },
    async history() { return { messages: [], pending: 0, activity: 'idle' }; },
    async known() { return false; }, async reply() { return null; }, async prompt() { return null; },
    async resume() {}, async forget() {},
  };
}
async function registryWithAgents(options = {}) {
  const directory = await temp('claude-registry-');
  const file = path.join(directory, 'sessions.json');
  await writeFile(file, JSON.stringify([
    { id: 'ses_agent_one', title: 'Один', kind: 'agent', isAgentMain: true, app_managed: true },
    { id: 'ses_agent_two', title: 'Два', kind: 'agent', isAgentMain: true, app_managed: true },
  ]));
  const titles = new Map([['ses_agent_one', 'Один'], ['ses_agent_two', 'Два']]);
  const models = new Map();
  const calls = [];
  const run = async (_, args) => {
    calls.push(args);
    const [, method, route] = args;
    const data = args[4] ? JSON.parse(args[4]) : undefined;
    const id = /^\/api\/session\/(ses[a-zA-Z0-9_]+)/.exec(route)?.[1];
    if (method === 'patch') { titles.set(id, data.title); return { stdout: '' }; }
    if (route === '/api/model') return { stdout: JSON.stringify({ data: [{ id: 'm1', providerID: 'p', name: 'M1', enabled: true, variants: [{ id: 'high' }] }] }) };
    if (method === 'post' && route.endsWith('/model')) { models.set(id, data.model); return { stdout: JSON.stringify({ data: {} }) }; }
    if (method === 'get' && id && route === `/api/session/${id}`) return { stdout: JSON.stringify({ data: { id, title: titles.get(id), model: models.get(id) } }) };
    return { stdout: JSON.stringify({ data: [] }) };
  };
  const claude = options.claude ?? fakeRunner(options);
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, claude });
  return { registry, file, claude, calls, models, run };
}

test('agent settings apply only to the selected agent and survive reload and engine switches', async () => {
  const { registry, file, claude, calls, models, run } = await registryWithAgents();
  const engines = () => Object.fromEntries(registry.list().map(item => [item.id, item.engine]));
  assert.deepEqual(engines(), { ses_main: 'opencode', ses_agent_one: 'opencode', ses_agent_two: 'opencode' });
  const updated = await registry.updateSettings('ses_agent_one', { title: 'Первый', instructions: 'Будь краток', engine: 'claude' });
  assert.equal(updated.session.engine, 'claude');
  assert.equal(updated.settings.title, 'Первый');
  assert.equal(updated.settings.instructions, 'Будь краток');
  assert.equal(updated.settings.claude.session_ready, true);
  assert.equal(JSON.stringify(updated).includes('claude_session_id'), false, 'Claude session UUID never leaves the server');
  assert.deepEqual(engines(), { ses_main: 'opencode', ses_agent_one: 'claude', ses_agent_two: 'opencode' });
  assert.equal((await registry.settings('ses_agent_two', { models: false })).instructions, '');
  const sessionOf = async () => JSON.parse(await readFile(file, 'utf8')).find(item => item.id === 'ses_agent_one').claude_session_id;
  const firstSession = await sessionOf();
  assert.match(firstSession, /^[0-9a-f-]{36}$/);
  await registry.updateSettings('ses_agent_one', { engine: 'opencode' });
  await registry.updateSettings('ses_agent_one', { engine: 'claude' });
  assert.equal(await sessionOf(), firstSession, 'switching engines keeps the same Claude session');
  const reloaded = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, claude });
  assert.equal(reloaded.list().find(item => item.id === 'ses_agent_one').engine, 'claude');
  assert.equal(reloaded.list().find(item => item.id === 'ses_agent_one').title, 'Первый');
  assert.equal(reloaded.resolve('ses_agent_one').engine, 'claude');
  assert.notEqual(reloaded.resolve('ses_agent_two').engine, 'claude');
  await assert.rejects(registry.updateSettings('ses_agent_one', { model: { id: 'm1', providerID: 'p' } }), error => error.status === 400);
  await registry.updateSettings('ses_agent_two', { model: { id: 'm1', providerID: 'p', variant: 'high' } });
  assert.deepEqual(models.get('ses_agent_two'), { id: 'm1', providerID: 'p', variant: 'high' });
  assert.equal(models.has('ses_agent_one'), false);
  assert.ok(calls.every(args => !(args[1] === 'post' && args[2] === '/api/session/ses_main/model')), 'main agent model untouched');
  await assert.rejects(registry.updateSettings('ses_agent_two', { model: { id: 'missing', providerID: 'p' } }), error => error.status === 400);
  await assert.rejects(registry.updateSettings('ses_agent_two', { engine: 'gpt' }), error => error.status === 400);
  await assert.rejects(registry.updateSettings('ses_agent_two', { unknown: 1 }), error => error.status === 400);
  await assert.rejects(registry.updateSettings('ses_missing', { engine: 'claude' }), error => error.status === 404);
  // Main agent is independent: its settings live in a separate file.
  await registry.updateSettings('ses_main', { engine: 'claude', instructions: 'Главный' });
  assert.equal(registry.list()[0].engine, 'claude');
  assert.equal(registry.list().find(item => item.id === 'ses_agent_two').engine, 'opencode');
  assert.equal(JSON.parse(await readFile(file + '.main-settings', 'utf8')).instructions, 'Главный');
  // Exact addressing to a Claude agent goes into that agent's own queue.
  const message = await registry.sendAgentMessage({ from_id: 'ses_agent_two', to_id: 'ses_agent_one', request_id: uuid(8), text: 'задача' });
  assert.equal(message.status, 'accepted');
  assert.equal(claude.enqueued.at(-1).id, 'ses_agent_one');
  assert.equal(claude.enqueued.at(-1).messageId, `msg_web_agent_${uuid(8).replaceAll('-', '')}`);
  assert.equal(registry.roomClaude.owns('ses_agent_one'), true);
  assert.equal(registry.roomClaude.owns('ses_agent_two'), false);
});

test('engine switch is refused while Claude is busy or not logged in', async () => {
  const busy = await registryWithAgents({ busy: true });
  await assert.rejects(busy.registry.updateSettings('ses_agent_one', { engine: 'claude' }), error => error.status === 409);
  assert.equal(busy.registry.list().find(item => item.id === 'ses_agent_one').engine, 'opencode');
  // Settings without an engine change stay editable while a reply is pending.
  assert.equal((await busy.registry.updateSettings('ses_agent_one', { instructions: 'Новые' })).settings.instructions, 'Новые');
  const loggedOut = await registryWithAgents({ connected: false });
  await assert.rejects(loggedOut.registry.updateSettings('ses_agent_one', { engine: 'claude' }), error => error.status === 409 && /не авторизован/.test(error.message));
  assert.equal(loggedOut.registry.list().find(item => item.id === 'ses_agent_one').engine, 'opencode');
  await assert.rejects(loggedOut.registry.stop('ses_agent_one'), error => error.status === 409);
});

test('#53: switching to Claude enables the tools gate once, never overrides an operator "disabled", and OpenCode switch leaves it', async () => {
  const { registry, file } = await registryWithAgents();
  const gateFile = file + '.claude-tools.json';
  const gate = async () => JSON.parse(await readFile(gateFile, 'utf8'));
  await registry.updateSettings('ses_agent_one', { engine: 'claude' });
  let g = await gate();
  assert.equal(g.enabled, true); assert.equal(g.agents.ses_agent_one.state, 'enabled'); assert.equal(g.agents.ses_agent_two, undefined);
  await registry.updateSettings('ses_agent_one', { engine: 'opencode' });
  assert.equal((await gate()).agents.ses_agent_one.state, 'enabled', 'switch back keeps the gate');
  await writeFile(gateFile, JSON.stringify({ version: 1, enabled: true, approval: 'auto', agents: { ses_agent_one: { state: 'disabled' } } }));
  await registry.updateSettings('ses_agent_one', { engine: 'claude' });
  g = await gate();
  assert.equal(g.agents.ses_agent_one.state, 'disabled', 'explicit disabled is respected'); assert.equal(g.approval, 'auto');
});

test('room messages for Claude agents use the exact prompt ID and their own session', async () => {
  const room = { id: 'room_11111111-1111-4111-8111-111111111111', title: 'Комната', context: '', participants: [{ id: 'ses_claude', name: 'Клод', active: true }, { id: 'ses_open', name: 'Опен', active: true }] };
  const message = { id: 'rmsg_1', text: 'Как дела?', receipts: { ses_claude: { status: 'queued' }, ses_open: { status: 'queued' } } };
  const enqueued = [];
  const claude = {
    owns: id => id === 'ses_claude',
    async enqueue(id, item) { enqueued.push({ id, ...item }); return { id: item.messageId }; },
    async prompt(id, promptId) { const item = enqueued.find(entry => entry.id === id && entry.messageId === promptId); return item ? { id: promptId, meta: item.meta } : null; },
    async reply(id, promptId) { return enqueued.some(entry => entry.id === id && entry.messageId === promptId) ? 'Хорошо' : null; },
  };
  const run = async () => { throw new Error('OpenCode must not be called for a Claude recipient'); };
  const deliver = createRoomDelivery({ run, claude });
  const result = await deliver({ room, message, recipientId: 'ses_claude' });
  const promptId = roomPromptId(room.id, message.id, 'ses_claude');
  assert.deepEqual(result, { status: 'accepted', prompt_id: promptId });
  assert.equal(enqueued[0].id, 'ses_claude');
  assert.equal(enqueued[0].kind, 'room');
  assert.equal(enqueued[0].meta.room_id, room.id);
  const collect = createRoomReplyCollector({ run, claude });
  assert.equal(await collect({ roomId: room.id, messageId: message.id, recipientId: 'ses_claude', promptId }), 'Хорошо');
  assert.equal(await collect({ roomId: 'room_other', messageId: message.id, recipientId: 'ses_claude', promptId }), null);
});

test('chat UI: per-agent gear, settings dialog, stop button, autoscroll and cache-bust', async () => {
  const [script, html, server] = await Promise.all([readFile(new URL('./public/chat.js', import.meta.url), 'utf8'), readFile(new URL('./public/index.html', import.meta.url), 'utf8'), readFile(new URL('./server.mjs', import.meta.url), 'utf8')]);
  assert.match(script, /chat-agent-settings-open/);
  assert.match(script, /openAgentSettings\(session\.id\)/);
  assert.match(script, /\/api\/chat\/agents\/settings/);
  assert.match(script, /\/api\/chat\/agents\/stop/);
  assert.match(script, /autoFollow = nearBottom\(list\)/);
  assert.match(script, /activeSession = id; autoFollow = true;/);
  assert.match(html, /chat\.js\?v=\d+/);
  assert.match(html, /chat-sessions\.css\?v=\d+/); // D-053: кэш-бастер растёт
  for (const route of ['/api/chat/agents/settings', '/api/chat/agents/stop', '/api/chat/claude/status']) assert.ok(server.includes(route), route);
  assert.match(server, /createRoomDelivery\(\{ claude: chatSessions\?\.roomClaude(, withKit)?(, native: roomsNativeFlag)? \}\)/);
});

test('Claude runner: subscription token from file reaches only the CLI env', async () => {
  const dataDir = await temp('claude-token-');
  const tokenFile = path.join(dataDir, 'tok');
  await writeFile(tokenFile, 'tok-test-value\n', { mode: 0o600 });
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: tokenFile, agent: async () => ({ title: 'А', claudeSessionId: uuid(9) }) });
  await runner.enqueue('ses_t', { messageId: 'msg_chat_t1', text: 'привет' });
  await waitFor(() => calls.length === 1, 'started');
  assert.equal(calls[0].options.env.CLAUDE_CODE_OAUTH_TOKEN, 'tok-test-value');
  assert.equal(calls[0].options.env.ALINA_TEST_SECRET, undefined);
});

test('Claude runner: a human message to the main agent skips the shared limit; agent messages do not', async () => {
  const dataDir = await temp('claude-priority-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_a: { title: 'А', claudeSessionId: uuid(1) }, ses_b: { title: 'Б', claudeSessionId: uuid(2) }, ses_main: { title: 'координатор', claudeSessionId: uuid(3) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 2, priority: id => id === 'ses_main', agent: async id => settings[id] });
  for (const id of ['ses_a', 'ses_b']) await runner.enqueue(id, { messageId: `msg_chat_${id.slice(-1)}1`, text: 'x' });
  await waitFor(() => calls.length === 2, 'limit full');
  await runner.enqueue('ses_main', { messageId: 'msg_agent_m1', text: 'от агента', kind: 'agent' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.length, 2, 'agent message to main waits');
  await runner.enqueue('ses_main', { messageId: 'msg_chat_m2', text: 'от владельца' });
  await waitFor(() => calls.length === 3, 'human message to main starts at once');
  assert.deepEqual(runner.runningIds().sort(), ['ses_a', 'ses_b', 'ses_main']);
  for (const call of calls) call.answer('ok');
  await waitFor(async () => !(await runner.busy('ses_main')) && !(await runner.busy('ses_a')) && !(await runner.busy('ses_b')), 'all idle');
});

test('Claude runner: human priority is absolute — any session with a queued human message skips the shared limit', async () => {
  const dataDir = await temp('claude-priority-any-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_a: { title: 'А', claudeSessionId: uuid(1) }, ses_b: { title: 'Б', claudeSessionId: uuid(2) }, ses_c: { title: 'В', claudeSessionId: uuid(3) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => true, agent: async id => settings[id] });

  // An agent-to-agent message fills the one shared slot.
  await runner.enqueue('ses_a', { messageId: 'msg_agent_a1', text: 'от агента', kind: 'agent' });
  await waitFor(() => calls.length === 1, 'shared slot filled by agent traffic');

  // A second agent-to-agent message to a different, non-active session must still wait: the shared limit is exhausted.
  await runner.enqueue('ses_b', { messageId: 'msg_agent_b1', text: 'от агента', kind: 'agent' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.length, 1, 'agent message to a non-active session still waits when the limit is full');

  // A human message to a third, non-active session starts at once, bypassing the limit entirely.
  await runner.enqueue('ses_c', { messageId: 'msg_chat_c1', text: 'от владельца' });
  await waitFor(() => calls.length === 2, 'human message to any session starts at once, bypassing the limit');
  assert.deepEqual(runner.runningIds().sort(), ['ses_a', 'ses_c']);

  // Freeing the slot (ses_a, the first and so far only call made) lets the queued agent-to-agent message (ses_b)
  // through — the bypass run (ses_c) never ate its budget.
  calls[0].answer('ok');
  await waitFor(() => calls.length === 3, 'freed slot admits the queued agent message');
  assert.deepEqual(runner.runningIds().sort(), ['ses_b', 'ses_c']);

  for (const call of calls) call.answer('ok');
  await waitFor(async () => !(await runner.busy('ses_a')) && !(await runner.busy('ses_b')) && !(await runner.busy('ses_c')), 'all idle');
});

// P0 21.12.2026 (разработчик): room-сообщение агента/анонс не обходит maxConcurrent; обходит только room человека.
// Инцидент 21.12: рассылка to:'all' 40 агентам стартовала 40 ходов разом мимо семафора → перегрузка сервера.
test('Claude runner: an agent room post / announcement respects the shared limit; a human room message bypasses it', async () => {
  const dataDir = await temp('claude-room-limit-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_a: { title: 'А', claudeSessionId: uuid(1) }, ses_b: { title: 'Б', claudeSessionId: uuid(2) }, ses_c: { title: 'В', claudeSessionId: uuid(3) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => true, agent: async id => settings[id] });

  // An agent room post fills the one shared slot.
  await runner.enqueue('ses_a', { messageId: 'msg_room_a1', text: 'от агента в комнате', kind: 'room', meta: { from_agent: true, room_id: 'room_x' } });
  await waitFor(() => calls.length === 1, 'shared slot filled by an agent room post');

  // A second agent room post (an announcement fan-out to another session) must WAIT: it is not a human turn.
  await runner.enqueue('ses_b', { messageId: 'msg_room_b1', text: 'анонс', kind: 'room', meta: { from_agent: true, room_id: 'room_x' } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.length, 1, 'an agent room post does not bypass the limit (announcement fan-out is paced by the semaphore)');

  // A human room message to a third session still bypasses the limit (channel rule: a human in a room is answered promptly).
  await runner.enqueue('ses_c', { messageId: 'msg_room_c1', text: 'владелец в комнате', kind: 'room', meta: { room_id: 'room_x' } });
  await waitFor(() => calls.length === 2, 'a human room message starts at once, bypassing the limit');
  assert.deepEqual(runner.runningIds().sort(), ['ses_a', 'ses_c']);

  // Freeing the agent slot admits the queued agent room post — the human bypass never ate its budget.
  calls[0].answer('ok');
  await waitFor(() => calls.length === 3, 'freed slot admits the queued agent room post');
  assert.deepEqual(runner.runningIds().sort(), ['ses_b', 'ses_c']);

  for (const call of calls) call.answer('ok');
  await waitFor(async () => !(await runner.busy('ses_a')) && !(await runner.busy('ses_b')) && !(await runner.busy('ses_c')), 'all idle');
});

// P0 21.12.2026 (координатор/владелец через разработчика): командировка гостя тоже уважает лимит — вне лимита только человек.
test('Claude runner: a guest trip (командировка) respects the shared limit; only a human bypasses it', async () => {
  const dataDir = await temp('claude-trip-limit-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_a: { title: 'А', claudeSessionId: uuid(1) }, ses_b: { title: 'Б', claudeSessionId: uuid(2) }, ses_c: { title: 'В', claudeSessionId: uuid(3) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => true, agent: async id => settings[id] });

  // An agent message fills the single shared slot.
  await runner.enqueue('ses_a', { messageId: 'msg_agent_a1', text: 'от агента', kind: 'agent' });
  await waitFor(() => calls.length === 1, 'shared slot filled');

  // A guest trip (командировка) to another session must WAIT: it is agent traffic, no longer urgent.
  await runner.enqueue('ses_b', { messageId: 'msg_agent_b1', text: 'привет\n[КОМАНДИРОВКА гостя] сделай X', kind: 'agent' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.length, 1, 'a командировка does not bypass the limit anymore');

  // A human message still bypasses the limit entirely.
  await runner.enqueue('ses_c', { messageId: 'msg_chat_c1', text: 'владелец' });
  await waitFor(() => calls.length === 2, 'a human message bypasses the limit');
  assert.deepEqual(runner.runningIds().sort(), ['ses_a', 'ses_c']);

  // Freeing the slot admits the queued командировка — the human bypass never ate its budget.
  calls[0].answer('ok');
  await waitFor(() => calls.length === 3, 'freed slot admits the queued командировка');
  assert.deepEqual(runner.runningIds().sort(), ['ses_b', 'ses_c']);

  for (const call of calls) call.answer('ok');
  await waitFor(async () => !(await runner.busy('ses_a')) && !(await runner.busy('ses_b')) && !(await runner.busy('ses_c')), 'all idle');
});

test('Claude runner: human messages written while busy merge into one queued item; retries do not duplicate', async () => {
  const dataDir = await temp('claude-merge-');
  const { spawnImpl, calls } = fakeClaude();
  const published = [];
  const runner = createClaudeRunner({ injectMessages: false, dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 2, events: { publish: (id, event) => published.push(event), publishStatus() {} }, agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'первое' });
  await waitFor(() => calls.length === 1, 'first turn running');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'второе' });
  await runner.enqueue('ses_a', { messageId: 'msg_agent_3', text: 'от агента', kind: 'agent' });
  const third = await runner.enqueue('ses_a', { messageId: 'msg_chat_4', text: 'третье' });
  assert.equal(third.id, 'msg_chat_4');
  let history = await runner.history('ses_a');
  assert.equal(history.pending, 2, 'one merged human item + one agent item');
  assert.deepEqual(history.messages.filter(m => m.role === 'user').map(m => [m.id, m.text, m.status]), [['msg_chat_1', 'первое', 'delivered'], ['msg_chat_2', 'второе', 'queued'], ['msg_chat_4', 'третье', 'queued']]);
  assert.ok(published.includes('refresh'), 'UI is told to refetch after a merge');
  // Retries (also of the merged ids, and of the host's first message) neither duplicate nor conflict.
  await runner.enqueue('ses_a', { messageId: 'msg_chat_4', text: 'третье' });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'второе' });
  await assert.rejects(runner.enqueue('ses_a', { messageId: 'msg_chat_4', text: 'другое' }), /идентификатор/);
  history = await runner.history('ses_a');
  assert.equal(history.pending, 2);
  assert.equal(history.messages.filter(m => m.role === 'user').length, 3);
  // Once the merged item is running, a newer message starts a fresh single queued item.
  calls[0].answer('ok');
  await waitFor(() => calls.length === 2, 'merged batch running');
  assert.match(calls[1].input, /второе/); assert.match(calls[1].input, /третье/);
  await runner.enqueue('ses_a', { messageId: 'msg_chat_5', text: 'четвёртое' });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_6', text: 'пятое' });
  history = await runner.history('ses_a');
  assert.equal(history.pending, 1);
  calls[1].answer('ok');
  await waitFor(() => calls.length === 3, 'third turn');
  assert.match(calls[2].input, /четвёртое[\s\S]*пятое/);
  calls[2].answer('ok');
  await waitFor(async () => !(await runner.busy('ses_a')), 'idle');
});

test('Claude runner: merge respects the 40k limit and 5 attachments', async () => {
  const dataDir = await temp('claude-merge-limit-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ injectMessages: false, dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 2, agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'x' });
  await waitFor(() => calls.length === 1, 'running');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'a'.repeat(30_000) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_3', text: 'b'.repeat(30_000) });
  assert.equal((await runner.history('ses_a')).pending, 2, 'oversized merge starts a new item');
  calls[0].answer('ok');
});

test('Claude runner: a human message written during a turn is appended to the running process (#18)', async () => {
  const dataDir = await temp('claude-inject-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'первое' });
  await waitFor(() => calls.length === 1, 'turn running');
  const added = await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'второе' });
  assert.equal(added.status, 'running');
  assert.equal(calls.length, 1, 'no second process');
  assert.equal(calls[0].writes.length, 2);
  assert.match(calls[0].writes[1], /второе/);
  assert.equal((await runner.history('ses_a')).pending, 0, 'nothing waits in the queue');
  const result = text => calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: text }) + '\n'));
  result('ответ 1');
  await waitFor(async () => (await runner.history('ses_a')).messages.some(m => m.text === 'ответ 1'), 'first answer stored');
  assert.equal(runner.isRunning('ses_a'), true, 'process continues for the added message');
  result('ответ 2');
  await new Promise(resolve => setImmediate(resolve));
  calls[0].child.emit('close', 0);
  await waitFor(async () => !(await runner.busy('ses_a')), 'idle');
  const texts = (await runner.history('ses_a')).messages.map(m => [m.role, m.text, m.status]);
  assert.deepEqual(texts, [['user', 'первое', 'delivered'], ['user', 'второе', 'delivered'], ['assistant', 'ответ 1', 'completed'], ['assistant', 'ответ 2', 'completed']]);
});

test('Claude runner: a voice message injected mid-turn carries the answer-first hint, a text one does not (#172)', async () => {
  const dataDir = await temp('claude-inject-voice-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'длинная задача' });
  await waitFor(() => calls.length === 1, 'turn running');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: '[🎙 голос] как дела' });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_3', text: 'обычный текст' });
  assert.equal(calls.length, 1, 'no second process');
  assert.equal(calls[0].writes.length, 3);
  assert.match(calls[0].writes[1], /ГОЛОС: сначала коротко ответь голосом, потом продолжай задачу/);
  assert.match(calls[0].writes[1], /как дела/);
  assert.doesNotMatch(calls[0].writes[2], /ГОЛОС:/);
});

test('Claude runner: messages merged into one turn (one result for several injects) are answered, not left running (P1 12.11)', async () => {
  const dataDir = await temp('claude-inject-merged-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', mergeQuietMs: 30, agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'первое' });
  await waitFor(() => calls.length === 1, 'turn running');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'второе' });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_3', text: 'третье' });
  calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: 'ответ на всё' }) + '\n'));
  // Claude Code read both injects inside this turn and stays silent: stdin must be closed without a restart.
  await waitFor(() => calls[0].child.stdin.writableEnded, 'stdin closed after the merged turn');
  calls[0].child.emit('close', 0);
  await waitFor(async () => !(await runner.busy('ses_a')), 'idle');
  const msgs = (await runner.history('ses_a')).messages;
  assert.deepEqual(msgs.map(m => [m.role, m.text, m.status]), [['user', 'первое', 'delivered'], ['user', 'второе', 'delivered'], ['user', 'третье', 'delivered'], ['assistant', 'ответ на всё', 'completed']]);
  assert.equal(await runner.reply('ses_a', 'msg_chat_3'), 'ответ на всё', 'the merged message resolves to the shared answer');
  assert.equal(calls.length, 1, 'nothing redelivered');
});

// 13.12 (техник): Яна 07:54Z — injects read inside the turn (end_turn), then a non-turn line after the result; the process stayed «running».
test('Claude runner: a trailing non-turn line after the merged result does not keep the agent busy (Яна 13.12)', async () => {
  const dataDir = await temp('claude-inject-trailing-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', mergeQuietMs: 30, agent: async () => ({ title: 'Яна', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_yana', { messageId: 'msg_chat_1', text: 'от оператора 07:50' });
  await waitFor(() => calls.length === 1, 'turn running');
  await runner.enqueue('ses_yana', { messageId: 'msg_chat_2', text: 'от оператора 07:53:10' });
  await runner.enqueue('ses_yana', { messageId: 'msg_chat_3', text: 'от оператора 07:53:27' });
  calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Ролик для K13 не загружен' }) + '\n'
    + JSON.stringify({ type: 'system', subtype: 'status', status: null }) + '\n'));
  await waitFor(() => calls[0].child.stdin.writableEnded, 'stdin closed despite the trailing line');
  calls[0].child.emit('close', 0);
  await waitFor(() => !runner.isRunning('ses_yana'), 'not running');
  assert.equal(await runner.busy('ses_yana'), false);
  assert.equal(calls.length, 1, 'nothing redelivered');
});

test('Claude runner: error_max_turns with injected messages closes stdin and resumes, not hangs (координатор 26.11)', async () => {
  const dataDir = await temp('claude-inject-maxturns-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'длинная задача' });
  await waitFor(() => calls.length === 1, 'turn running');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'снять K1' });
  calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true }) + '\n'));
  await waitFor(() => calls[0].child.stdin.writableEnded, 'stdin closed after max_turns');
  calls[0].child.emit('close', 1);
  await waitFor(() => calls.length === 2, 'session resumed in a new process');
  const msgs = (await runner.history('ses_a')).messages;
  assert.match(calls[1].writes[0], /снять K1/, 'the injected message reaches the resumed turn');
  assert.ok(msgs.every(m => m.status === 'delivered'), 'no message dropped');
});

test('Claude runner: max_turns on the FIRST turn pins the session so the continuation resumes, not «already in use» → lost (P2 24.12)', async () => {
  const dataDir = await temp('claude-maxturns-first-');
  const lost = [];
  let step = 0;
  const { spawnImpl, calls } = fakeClaude(() => {
    step += 1;
    if (step === 1) return { stdout: JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true }), code: 1 };
    return { stdout: JSON.stringify({ type: 'result', is_error: false, result: 'готово' }) };
  });
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, onTurnLost: ev => lost.push(ev), agent: async () => ({ title: 'А', claudeSessionId: uuid(4) }) });
  await runner.enqueue('ses_mt', { messageId: 'msg_mt1', text: 'большая задача' });
  await waitFor(async () => (await runner.prompt('ses_mt', 'msg_mt1'))?.status === 'delivered', 'delivered after the max_turns continuation');
  assert.equal(lost.length, 0, 'the first-turn max_turns did not drop the turn');
  assert.ok(calls[0].args.includes('--session-id') && calls[0].args.includes(uuid(4)), 'first launch creates the session');
  assert.ok(calls[1].args.includes('--resume') && calls[1].args.includes(uuid(4)) && !calls[1].args.includes('--session-id'), 'the continuation resumes the created session instead of re-creating it');
  const saved = JSON.parse(await readFile(path.join(dataDir, 'ses_mt.json'), 'utf8'));
  assert.equal(saved.started_session, uuid(4));
});

test('Claude runner: «already in use» resumes even after the «не найдена» recreate was already spent, not lost (P2 24.12)', async () => {
  const dataDir = await temp('claude-inuse-recreated-');
  const lost = [];
  let step = 0;
  const { spawnImpl, calls } = fakeClaude(() => {
    step += 1;
    if (step === 1) return { stdout: JSON.stringify({ type: 'result', is_error: false, result: 'первый' }) };           // turn 1 ok → started_session set
    if (step === 2) return { stdout: '', stderr: 'Error: No conversation found with session ID: z', code: 1 };          // resume → «не найдена» → recreate, item.recreated=true
    if (step === 3) return { stdout: '', stderr: 'Error: Session ID z is already in use.', code: 1 };                    // first again → «already in use»
    return { stdout: JSON.stringify({ type: 'result', is_error: false, result: 'восстановлено' }) };                     // resume → ok
  });
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, resumeLockBackoffMs: 10, onTurnLost: ev => lost.push(ev), agent: async () => ({ title: 'А', claudeSessionId: uuid(7) }) });
  await runner.enqueue('ses_iu', { messageId: 'msg_iu1', text: 'раз' });
  await waitFor(async () => (await runner.prompt('ses_iu', 'msg_iu1'))?.status === 'delivered', 'first turn delivered');
  await runner.enqueue('ses_iu', { messageId: 'msg_iu2', text: 'два' });
  await waitFor(async () => (await runner.prompt('ses_iu', 'msg_iu2'))?.status === 'delivered', 'recovered after recreate + already-in-use');
  assert.equal(lost.length, 0, 'the turn is not lost although item.recreated was already spent by the «не найдена» path');
  assert.ok(step >= 4 && calls.at(-1).args.includes('--resume') && !calls.at(-1).args.includes('--session-id'), 'the final launch resumed the existing session');
});

test('Claude runner: a message not merged still gets its own turn after the result (P1 12.11)', async () => {
  const dataDir = await temp('claude-inject-own-turn-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', mergeQuietMs: 30, agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'первое' });
  await waitFor(() => calls.length === 1, 'turn running');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'второе' });
  const out = event => calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
  out({ type: 'result', is_error: false, result: 'ответ 1' });
  out({ type: 'system', subtype: 'init' });   // the next turn starts at once
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(calls[0].child.stdin.writableEnded, false, 'process kept for the second message');
  out({ type: 'result', is_error: false, result: 'ответ 2' });
  await new Promise(resolve => setImmediate(resolve));
  calls[0].child.emit('close', 0);
  await waitFor(async () => !(await runner.busy('ses_a')), 'idle');
  const msgs = (await runner.history('ses_a')).messages;
  assert.ok(msgs.some(m => m.text === 'ответ 2'));
  assert.equal(await runner.reply('ses_a', 'msg_chat_2'), 'ответ 2');
  assert.equal(await runner.reply('ses_a', 'msg_chat_1'), 'ответ 1');
});

test('Claude runner: a human message is injected past a backlog of 10 agent messages (P1 12.11)', async () => {
  const dataDir = await temp('claude-inject-human-prio-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'первое' });
  await waitFor(() => calls.length === 1, 'turn running');
  for (let i = 0; i < 10; i += 1) await runner.enqueue('ses_a', { messageId: `msg_agent_${i}`, text: `агент ${i}`, kind: 'agent' });
  const agent11 = await runner.enqueue('ses_a', { messageId: 'msg_agent_x', text: 'агент 11', kind: 'agent' });
  assert.equal(agent11.status, 'queued', 'agent messages keep the limit of 10');
  const human = await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'от человека' });
  assert.equal(human.status, 'running', 'human message is injected despite the agent backlog');
  assert.match(calls[0].writes.at(-1), /от человека/);
});

test('Claude runner: a human message during closing ends the finished process at once and starts (P1 12.11)', async () => {
  const dataDir = await temp('claude-closing-human-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', priority: () => true, agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'первое' });
  await waitFor(() => calls.length === 1, 'turn running');
  calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: 'ответ 1' }) + '\n'));
  await new Promise(resolve => setImmediate(resolve));
  // The process did not exit after the last result (closing): the human message must not wait for closeMs.
  const added = await runner.enqueue('ses_a', { messageId: 'msg_chat_2', text: 'второе' });
  assert.equal(added.status, 'queued');
  await waitFor(() => calls.length === 2, 'second turn started without waiting for close timeout');
  assert.match(calls[1].input, /второе/);
  const msgs = (await runner.history('ses_a')).messages.map(m => [m.role, m.text, m.status]);
  assert.ok(msgs.some(m => m[0] === 'user' && m[1] === 'первое' && m[2] === 'delivered'), 'first message delivered');
  assert.ok(msgs.some(m => m[0] === 'assistant' && m[1] === 'ответ 1' && m[2] === 'completed'), 'finished answer is kept');
});

test('Claude runner: an agent-to-agent message written during a turn is injected, not queued (#25-inject)', async () => {
  const dataDir = await temp('claude-inject-agent-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'первое' });
  await waitFor(() => calls.length === 1, 'turn running');
  const added = await runner.enqueue('ses_a', { messageId: 'msg_agent_1', text: 'от связного', kind: 'agent' });
  assert.equal(added.status, 'running', 'agent message is injected into the live turn, not left queued');
  assert.equal(calls.length, 1, 'no second process');
  assert.equal(calls[0].writes.length, 2);
  assert.match(calls[0].writes[1], /Новое сообщение от веб-агента/);
  assert.match(calls[0].writes[1], /от связного/);
  assert.equal((await runner.history('ses_a')).pending, 0, 'nothing waits in the queue');
  const result = text => calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: text }) + '\n'));
  result('ответ 1');
  result('ответ 2');
  await new Promise(resolve => setImmediate(resolve));
  calls[0].child.emit('close', 0);
  await waitFor(async () => !(await runner.busy('ses_a')), 'idle');
  // Public history hides role:'user' messages with kind:'agent' (see history(): item.role !== 'user' || item.kind === 'chat');
  // the injection itself is already verified above via calls[0].writes.
  const texts = (await runner.history('ses_a')).messages.map(m => [m.role, m.text, m.status]);
  assert.deepEqual(texts, [['user', 'первое', 'delivered'], ['assistant', 'ответ 1', 'completed'], ['assistant', 'ответ 2', 'completed']]);
});

test('Claude runner: context guard is observe-only, per-agent, and off by default', async () => {
  const { createContextGuard } = await import('./context-guard.mjs');
  const big = { type: 'result', is_error: false, result: 'ok', usage: { input_tokens: 10, cache_read_input_tokens: 150_000, cache_creation_input_tokens: 0 } };
  const run = async (opts, id) => {
    const dataDir = await temp('claude-guard-');
    const { spawnImpl, calls } = fakeClaude();
    const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', agent: async () => ({ title: 'Т', claudeSessionId: uuid(5) }), ...opts });
    await runner.enqueue(id, { messageId: 'msg_chat_g1', text: 'привет' });
    await waitFor(() => calls.length === 1, 'started');
    calls[0].reply({ stdout: JSON.stringify(big) });
    await waitFor(() => runner.runningIds().length === 0, 'finished');
    return runner;
  };
  const seen = [];
  await run({ contextGuard: createContextGuard(), guardAgents: new Set(['ses_t']), onGuard: e => seen.push(e) }, 'ses_t');
  assert.equal(seen.length, 1); assert.equal(seen[0].action, 'compact');
  seen.length = 0;
  await run({ contextGuard: createContextGuard(), guardAgents: new Set(['ses_t']), onGuard: e => seen.push(e) }, 'ses_other');
  await run({ onGuard: e => seen.push(e) }, 'ses_t');
  await run({ contextGuard: { decide() { throw new Error('boom'); } }, guardAgents: new Set(['ses_t']), onGuard: e => seen.push(e) }, 'ses_t'); // сбой охранника не ломает ход
  assert.equal(seen.length, 0);
});

test('Claude runner: idle timeout counts silence, not process age; output and injected messages restart it', async () => {
  const dataDir = await temp('claude-runner-idle-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, timeoutMs: 400, toolTimeoutMs: 400, healThreshold: 99, agent: async () => ({ title: 'А', claudeSessionId: uuid(7) }) });
  await runner.enqueue('ses_idle', { messageId: 'msg_chat_i1', text: 'долго' });
  await waitFor(() => calls.length === 1 && runner.isRunning('ses_idle'), 'running');
  const child = calls[0].child;
  for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 60)); child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"ping"}\n')); }
  assert.ok(runner.isRunning('ses_idle'), 'process older than the limit but not silent must survive');
  // slowWait (4 s), not waitFor (≈1 s): the kill comes 400 ms after the last ping, so the short budget raced on a loaded machine.
  await slowWait(async () => (await runner.prompt('ses_idle', 'msg_chat_i1'))?.status === 'failed', 'killed after silence');
  assert.match((await runner.history('ses_idle')).messages.at(-1).text, /долго не отвечал/);
});

test('Claude runner: ответ на комнатный prompt не попадает в личную историю (#147)', async () => {
  const dataDir = await temp('claude-room-flag-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 2, agent: async () => ({ title: 'А', claudeSessionId: uuid(1) }) });
  await runner.enqueue('ses_a', { messageId: 'msg_room_1', text: 'комната', kind: 'room', meta: { source: 'alina-group-room' } });
  await waitFor(() => calls.length === 1, 'room run');
  calls[0].answer('Ответ в комнату');
  await waitFor(async () => (await runner.reply('ses_a', 'msg_room_1')) === 'Ответ в комнату', 'room reply');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_1', text: 'привет' });
  await waitFor(() => calls.length === 2, 'chat run');
  calls[1].answer('Личный ответ');
  await waitFor(async () => (await runner.history('ses_a')).messages.filter(item => item.role === 'assistant').length === 1, 'chat reply');
  const replies = (await runner.history('ses_a')).messages.filter(item => item.role === 'assistant');
  assert.equal(replies.length, 1);
  assert.equal(replies[0].text, 'Личный ответ');
});

// T-IDLE-45: a hang after the final result must not lose the answer; a hang with no answer resumes instead of failing.
const slowWait = async (check, label) => { for (let i = 0; i < 80; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`timeout waiting for ${label}`); };
test('Claude runner: process hangs after result — answer is delivered after short close timer', async () => {
  process.env.CLAUDE_CLOSE_TIMEOUT_MS = '1000';
  const dataDir = await temp('claude-runner-hang-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, timeoutMs: 600_000, agent: async () => ({ title: 'А', claudeSessionId: uuid(3) }) });
  await runner.enqueue('ses_hang', { messageId: 'msg_chat_h1', text: 'привет' });
  await slowWait(() => calls.length === 1, 'spawn');
  calls[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: 'готовый ответ' }) + '\n'));   // result, but no close event
  await slowWait(async () => (await runner.prompt('ses_hang', 'msg_chat_h1'))?.status === 'delivered', 'delivered after hang');
  assert.ok((await runner.history('ses_hang')).messages.some(m => m.role === 'assistant' && m.text === 'готовый ответ' && m.status === 'completed'));
  assert.ok(!(await runner.history('ses_hang')).messages.some(m => /⚠/.test(m.text)), 'no error note');
});
test('Claude runner: silence without any answer — message is re-queued and answered, not dropped', async () => {
  const dataDir = await temp('claude-runner-silent-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, timeoutMs: 1000, agent: async () => ({ title: 'А', claudeSessionId: uuid(2) }) });
  await runner.enqueue('ses_sil', { messageId: 'msg_chat_z1', text: 'вопрос' });
  await slowWait(() => calls.length === 2, 'second spawn after idle timeout');
  calls[1].answer('ответ после повтора');
  await slowWait(async () => (await runner.prompt('ses_sil', 'msg_chat_z1'))?.status === 'delivered', 'delivered');
  assert.ok(!(await runner.history('ses_sil')).messages.some(m => /Последний вызов/.test(m.text)));
});

// Ada 24.11.2026: a claude -p that prints nothing at all after spawn is killed after startSilenceMs (not the long idle limit) and resumed.
test('Claude runner: no output since spawn — killed by the start-silence timer and resumed', async () => {
  const dataDir = await temp('claude-runner-startsil-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, timeoutMs: 600_000, startSilenceMs: 300, agent: async () => ({ title: 'А', claudeSessionId: uuid(4) }) });
  await runner.enqueue('ses_ss', { messageId: 'msg_chat_ss1', text: 'вопрос' });
  await slowWait(() => calls.length === 2, 'second spawn after start silence');
  calls[1].answer('ответ после повтора');
  await slowWait(async () => (await runner.prompt('ses_ss', 'msg_chat_ss1'))?.status === 'delivered', 'delivered');
});
test('Claude runner: once output has started the start-silence timer no longer applies', async () => {
  const dataDir = await temp('claude-runner-startsil2-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, timeoutMs: 600_000, startSilenceMs: 300, agent: async () => ({ title: 'А', claudeSessionId: uuid(5) }) });
  await runner.enqueue('ses_ss2', { messageId: 'msg_chat_ss2', text: 'вопрос' });
  await slowWait(() => calls.length === 1, 'spawn');
  calls[0].child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'));
  await new Promise(r => setTimeout(r, 900));
  assert.equal(calls.length, 1, 'no respawn after first output');
  assert.ok(runner.isRunning('ses_ss2'));
});

test('Claude runner: first hang is reported through onTurnStall with the retry number', async () => {
  const dataDir = await temp('claude-runner-stall-');
  const { spawnImpl, calls } = fakeClaude();
  const stalls = [];
  const runner = createClaudeRunner({ dataDir, spawnImpl, timeoutMs: 600_000, startSilenceMs: 300, onTurnStall: ev => stalls.push(ev), agent: async () => ({ title: 'А', claudeSessionId: uuid(6) }) });
  await runner.enqueue('ses_st', { messageId: 'msg_chat_st1', text: 'вопрос' });
  await slowWait(() => calls.length === 2, 'second spawn');
  assert.equal(stalls.length, 1);
  assert.equal(stalls[0].retry, 1);
  assert.equal(stalls[0].no_output, true);
  assert.equal(stalls[0].id, 'ses_st');
});

test('Claude history (P3): a reply to an agent prompt carries it folded as fromAgent, the prompt stays hidden', async () => {
  const dataDir = await temp('claude-from-agent-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', agent: async () => ({ title: 'А', claudeSessionId: uuid(7) }) });
  const text = 'Правило каналов: личное.\n[[ARCHIVIST_KIT_V1 kit=k]]\nнабор\n[[/ARCHIVIST_KIT_V1]]\n\n[Сообщение от веб-агента координатор (ses_f0bb)]\nПравило каналов: это личное сообщение агента.\nСделай P3.';
  await runner.enqueue('ses_a', { messageId: 'msg_agent_p3', text, kind: 'agent', meta: { from_id: 'ses_f0bb' } });
  await waitFor(() => calls.length === 1, 'agent turn');
  calls[0].answer('Делаю.');
  await waitFor(async () => (await runner.history('ses_a')).messages.length === 1, 'reply shown');
  await runner.enqueue('ses_a', { messageId: 'msg_chat_p3', text: 'а это человек' });
  await waitFor(() => calls.length === 2, 'human turn');
  calls[1].answer('Ответ человеку');
  await waitFor(async () => (await runner.history('ses_a')).messages.length === 3, 'human turn shown');
  const { messages } = await runner.history('ses_a');
  assert.deepEqual(messages.map(m => [m.role, m.text]), [['assistant', 'Делаю.'], ['user', 'а это человек'], ['assistant', 'Ответ человеку']]);
  assert.deepEqual(messages[0].fromAgent, [{ name: 'координатор', id: 'ses_f0bb', text: 'Сделай P3.' }]);
  assert.equal(messages[2].fromAgent, undefined);
});

test('Claude runner: sleep hook holds/drops an incoming item without a turn; spawnCli uses the same env (T-SLEEP-1)', async () => {
  const dataDir = await temp('claude-sleep-');
  const { spawnImpl, calls } = fakeClaude();
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, agent: async () => ({ title: 'А', claudeSessionId: uuid(7) }) });
  const seen = [];
  runner.setSleepHook((id, item) => { seen.push([id, item.kind, item.meta?.from_id]); return id === 'ses_a' ? { status: item.meta?.from_id?.startsWith('sys_') ? 'dropped' : 'held' } : null; });
  assert.deepEqual(await runner.enqueue('ses_a', { messageId: 'msg_web_agent_s1', text: 'привет', kind: 'agent', meta: { from_id: 'ses_b' } }), { id: 'msg_web_agent_s1', status: 'held' });
  assert.deepEqual(await runner.enqueue('ses_a', { messageId: 'msg_sys_s2', text: 'баннер', kind: 'agent', meta: { from_id: 'sys_banner' } }), { id: 'msg_sys_s2', status: 'dropped' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, 0, 'no turn while asleep');
  await runner.enqueue('ses_c', { messageId: 'msg_chat_s3', text: 'бодрствует' });
  await waitFor(() => calls.length === 1, 'awake agent runs');
  assert.deepEqual(seen.map(item => item[0]), ['ses_a', 'ses_a', 'ses_c']);
  runner.spawnCli(['-p', 'сон'], { cwd: dataDir, env: { AGENT_NAME: 'ada' } });
  const last = calls.at(-1);
  assert.equal(last.args[1], 'сон');
  assert.equal(last.options.env.AGENT_NAME, 'ada');
  assert.deepEqual(last.options.stdio, ['ignore', 'pipe', 'pipe']);
});

// #33 (координатор 25.11.2026): start-hang auto-heal.
test('Start healer: 2 hangs in a row → reclaim + 20/60/120 s, cooldown shares one heal, then gave_up; output resets', async () => {
  const dir = await temp('claude-heal-cg-');
  await writeFile(path.join(dir, 'memory.current'), String(3800 * 1048576));
  await writeFile(path.join(dir, 'memory.high'), String(3584 * 1048576));
  await writeFile(path.join(dir, 'memory.pressure'), 'some avg10=12.50 avg60=1 avg300=1 total=1\nfull avg10=9.75 avg60=1 avg300=1 total=1\n');
  let t = 1_000_000; const reclaims = [], events = [];
  const healer = createStartHealer({ cgroup: dir, now: () => t, reclaim: (d, bytes) => { reclaims.push(bytes); }, onHeal: ev => events.push(ev) });
  assert.equal(healer.hang('a'), 0, 'one hang is not a streak');
  assert.equal(healer.hang('b'), 20_000);
  assert.equal(healer.hang('c'), 20_000, 'parallel hang inside cooldown reuses the heal');
  await new Promise(r => setImmediate(r));
  assert.equal(reclaims.length, 1);
  assert.equal(reclaims[0], 512 * 1048576, 'over high + 256 MB, at least 512 MB');
  assert.equal(events[0].kind, 'heal'); assert.equal(events[0].before.mem_mb, 3800); assert.equal(events[0].before.psi_full10, 9.75);
  t += 130_000; assert.equal(healer.hang('a'), 60_000);
  t += 130_000; assert.equal(healer.hang('a'), 120_000);
  t += 130_000; assert.equal(healer.hang('a'), 0, 'attempts used up');
  await new Promise(r => setImmediate(r));
  assert.equal(events.filter(e => e.kind === 'heal').length, 3);
  assert.equal(events.filter(e => e.kind === 'gave_up').length, 1);
  t += 130_000; assert.equal(healer.hang('a'), 0, 'gave_up is reported once');
  assert.equal(events.filter(e => e.kind === 'gave_up').length, 1);
  healer.ok('a');
  assert.equal(events.at(-1).kind, 'recovered');
  assert.equal(healer.hang('a'), 0, 'streak starts over after output');
  t += 16 * 60_000; assert.equal(healer.hang('b'), 0, 'hangs older than the window do not count');
  assert.equal(slicePressure(path.join(dir, 'missing')), null);
});
test('Claude runner: second no-output hang holds the retry for the heal delay and reports onHeal, not onTurnStall', async () => {
  const dataDir = await temp('claude-runner-heal-');
  const { spawnImpl, calls } = fakeClaude();
  const heals = [], stalls = [];
  const runner = createClaudeRunner({ dataDir, spawnImpl, timeoutMs: 600_000, startSilenceMs: 200, healDelaysMs: [400, 400, 400], onHeal: ev => heals.push(ev), onTurnStall: ev => stalls.push(ev), agent: async () => ({ title: 'А', claudeSessionId: uuid(7) }) });
  await runner.enqueue('ses_heal', { messageId: 'msg_chat_h1', text: 'вопрос' });
  await slowWait(() => calls.length === 2, 'idle retry after first hang');
  assert.equal(stalls.length, 1);
  await slowWait(async () => (await runner.prompt('ses_heal', 'msg_chat_h1'))?.status !== 'running' && !runner.isRunning('ses_heal'), 'second hang ends');
  const heldAt = Date.now();
  assert.equal(stalls.length, 1, 'heal retry is not reported as a stall');
  await slowWait(() => calls.length === 3, 'retry after heal delay');
  assert.ok(Date.now() - heldAt >= 300, 'retry waited for the heal delay');
  assert.equal(heals.length, 1); assert.equal(heals[0].kind, 'heal'); assert.equal(heals[0].attempt, 1);
  calls[2].answer('ответ после лечения');
  await slowWait(async () => (await runner.prompt('ses_heal', 'msg_chat_h1'))?.status === 'delivered', 'delivered');
  assert.equal(heals.at(-1).kind, 'recovered');
});

test('Claude runner: priority agent message goes first inside the limit; slots() counts the limit (№2584)', async () => {
  const dataDir = await temp('claude-prio-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_a: { title: 'А', claudeSessionId: uuid(1) }, ses_b: { title: 'Б', claudeSessionId: uuid(2) }, ses_c: { title: 'В', claudeSessionId: uuid(3) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, agent: async id => settings[id] });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_a1', text: 'первый' });
  await waitFor(() => calls.length === 1, 'one running');
  assert.deepEqual(runner.slots(), { max: 1, limited: 1, human: 0 });
  await runner.enqueue('ses_b', { messageId: 'msg_agent_b1', text: 'обычное', kind: 'agent', meta: { from_id: 'ses_x' } });
  await new Promise(resolve => setTimeout(resolve, 5));
  await runner.enqueue('ses_c', { messageId: 'msg_agent_c1', text: 'от координатора', kind: 'agent', meta: { from_id: 'ses_main', prio: true } });
  calls[0].answer('ok');
  await waitFor(() => calls.length === 2, 'next started');
  assert.ok(calls[1].args.includes(uuid(3)), 'priority message starts before the older ordinary one');
  calls[1].answer('ok');
  await waitFor(() => calls.length === 3, 'ordinary started');
  assert.ok(calls[2].args.includes(uuid(2)));
  calls[2].answer('ok');
  await waitFor(() => runner.slots().limited === 0, 'slots free');
});

test('Claude runner: undelivered agent message → one notice, none for sys_* senders or started turns (№2584)', async () => {
  const dataDir = await temp('claude-undelivered-');
  const { spawnImpl, calls } = fakeClaude();
  const events = [];
  const settings = { ses_a: { title: 'А', claudeSessionId: uuid(4) }, ses_b: { title: 'Б', claudeSessionId: uuid(5) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, undeliveredMs: 30, onUndelivered: ev => events.push(ev), agent: async id => settings[id] });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_a1', text: 'занят' });
  await waitFor(() => calls.length === 1, 'one running');
  await runner.enqueue('ses_b', { messageId: 'msg_agent_b1', text: 'раз', kind: 'agent', meta: { from_id: 'ses_x' } });
  await runner.enqueue('ses_b', { messageId: 'msg_agent_b2', text: 'система', kind: 'agent', meta: { from_id: 'sys_delivery' } });
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(events.length, 1, 'exactly one notice');
  assert.equal(events[0].messageId, 'msg_agent_b1');
  assert.equal(events[0].from_id, 'ses_x');
  assert.deepEqual(events[0].slots, { max: 1, limited: 1, human: 0 });
  calls[0].answer('ok');
  await waitFor(() => calls.length === 2, 'b started');
  await runner.enqueue('ses_a', { messageId: 'msg_agent_a2', text: 'два', kind: 'agent', meta: { from_id: 'ses_y' } });
  calls[1].answer('ok');
  await waitFor(() => calls.length === 3, 'a started');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(events.length, 1, 'a started turn gets no notice');
  calls[2].answer('ok');
});

test('Claude runner: a sys_delivery notice is passive — alone it starts no turn, rides the next real one (finding 1, agy 30.12)', async () => {
  const dataDir = await temp('claude-passive-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_a: { title: 'А', claudeSessionId: uuid(4) }, ses_b: { title: 'Б', claudeSessionId: uuid(5) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, agent: async id => settings[id] });
  await runner.enqueue('ses_a', { messageId: 'msg_chat_a1', text: 'занят' });
  await waitFor(() => calls.length === 1, 'occupier running');
  // an undelivered-notice to an idle agent must not take a slot of its own (this is what inflated load after a restart)
  await runner.enqueue('ses_b', { messageId: 'msg_agent_b1', text: 'не доставлено', kind: 'agent', meta: { from_id: 'sys_delivery' } });
  calls[0].answer('ok');
  await waitFor(() => runner.slots().limited === 0, 'occupier drained');
  assert.equal(calls.length, 1, 'passive notice alone starts no turn');
  // a real message to the same agent does start a turn (and sweeps the pending passive notice into its batch)
  await runner.enqueue('ses_b', { messageId: 'msg_agent_b2', text: 'реальная задача', kind: 'agent', meta: { from_id: 'ses_x' } });
  await waitFor(() => calls.length === 2, 'real message starts a turn');
  calls[1].answer('ok');
  await waitFor(() => runner.slots().limited === 0, 'idle');
});

test('Claude runner: a non-prio message waiting past starveMs is not starved by a fresh prio one (finding 7, agy 30.12)', async () => {
  const dataDir = await temp('claude-starve-');
  const { spawnImpl, calls } = fakeClaude();
  const settings = { ses_x: { title: 'X', claudeSessionId: uuid(1) }, ses_old: { title: 'O', claudeSessionId: uuid(2) }, ses_new: { title: 'N', claudeSessionId: uuid(3) } };
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', maxConcurrent: 1, priority: () => false, startBurst: 9, starveMs: 40, agent: async id => settings[id] });
  await runner.enqueue('ses_x', { messageId: 'msg_chat_x1', text: 'занят' });
  await waitFor(() => calls.length === 1, 'occupier running');
  await runner.enqueue('ses_old', { messageId: 'msg_agent_o1', text: 'давно жду', kind: 'agent', meta: { from_id: 'ses_s' } });
  await new Promise(resolve => setTimeout(resolve, 70));   // ses_old waits past starveMs → gains prio-weight
  await runner.enqueue('ses_new', { messageId: 'msg_agent_n1', text: 'свежий prio', kind: 'agent', meta: { from_id: 'ses_s', prio: true } });
  calls[0].answer('ok');
  await waitFor(() => calls.length === 2, 'next started');
  assert.ok(calls[1].args.includes(uuid(2)), 'the long-waiting non-prio message goes before the fresh prio one');
  calls[1].answer('ok');
  await waitFor(() => calls.length === 3, 'then the prio one');
  assert.ok(calls[2].args.includes(uuid(3)));
  calls[2].answer('ok');
  await waitFor(() => runner.slots().limited === 0, 'idle');
});

test('chat sessions: P0/P1 label counts only at the start of the text (№2584)', async () => {
  const { PRIO_LABEL } = await import('./chat-sessions.mjs');
  for (const text of ['P0 сломан веб', '[P1] срок', '  P1: глянь', 'P0']) assert.ok(PRIO_LABEL.test(text), text);
  for (const text of ['привет, это P0', 'P01 код', 'P2 потом', 'p0 мелко', 'Отчёт [P0]']) assert.ok(!PRIO_LABEL.test(text), text);
});

// координатор 28.12 (Генератор-3): background task cut by the end of the process → one reminder, no chain.
const bgLine = task => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_x', content: `Command running in background with ID: ${task}. Output is being written to: /tmp/x` }] } }) + '\n';
const okLine = JSON.stringify({ type: 'result', is_error: false, result: 'ok' }) + '\n';
test('Claude runner: a turn ended with a running background task gets one [ФОН] reminder; the reminder turn arms none (координатор 28.12)', async () => {
  const dataDir = await temp('claude-bg-');
  const { spawnImpl, calls: all } = fakeClaude();
  const turns = () => all.filter(call => call.args[0] !== 'auth');
  const lost = [];
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', backgroundRemindMs: 60, configDir: dataDir,
    agent: async () => ({ title: 'Г', claudeSessionId: uuid(7) }), onBackgroundLost: ev => lost.push(ev) });
  await runner.enqueue('ses_g', { messageId: 'msg_agent_g1', text: 'прогон', kind: 'agent', meta: { from_id: 'ses_s' } });
  await waitFor(() => turns().length === 1, 'turn 1');
  turns()[0].reply({ stdout: bgLine('bab12cd34') + okLine });
  await waitFor(() => lost.length === 1, 'reminder');
  assert.deepEqual(lost[0].tasks, ['bab12cd34']);
  assert.equal(lost[0].id, 'ses_g');
  // The reminder arrives from sys_background; its turn starts another background task — no second reminder.
  await runner.enqueue('ses_g', { messageId: 'msg_agent_g2', text: '[ФОН]', kind: 'agent', meta: { from_id: 'sys_background' } });
  await waitFor(() => turns().length === 2, 'turn 2');
  turns()[1].reply({ stdout: bgLine('bzz00001') + bgLine('bab12cd34') + okLine });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(lost.length, 1, 'no chain from the reminder turn');
  // A task already seen in a notification, or a new turn within the window, gives no reminder.
  await runner.enqueue('ses_g', { messageId: 'msg_agent_g3', text: 'ещё', kind: 'agent', meta: { from_id: 'ses_s' } });
  await waitFor(() => turns().length === 3, 'turn 3');
  turns()[2].reply({ stdout: bgLine('bdone0001') + JSON.stringify({ type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>bdone0001</task-id>\n<status>completed</status>' } }) + '\n' + bgLine('bnext0001') + okLine });
  await runner.enqueue('ses_g', { messageId: 'msg_agent_g4', text: 'сразу', kind: 'agent', meta: { from_id: 'ses_s' } });
  await waitFor(() => turns().length === 4, 'turn 4');
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(lost.length, 1, 'new turn cancels the timer, finished task is not reported');
  turns()[3].answer('ok');
  await waitFor(() => !runner.isRunning('ses_g'), 'idle');
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(lost.length, 1);
});

test('Claude runner: [ФОН] reminders are capped per agent per hour and skip tasks finished per the session jsonl', async () => {
  const dataDir = await temp('claude-bg2-');
  const { spawnImpl, calls: all } = fakeClaude();
  const turns = () => all.filter(call => call.args[0] !== 'auth');
  const lost = [];
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', backgroundRemindMs: 30, backgroundRemindPerHour: 2, configDir: dataDir,
    agent: async () => ({ title: 'Г', claudeSessionId: uuid(5) }), onBackgroundLost: ev => lost.push(ev) });
  for (let n = 1; n <= 3; n++) {
    await runner.enqueue('ses_h', { messageId: `msg_agent_h${n}`, text: 'x', kind: 'agent', meta: { from_id: 'ses_s' } });
    await waitFor(() => turns().length === n, `turn ${n}`);
    turns()[n - 1].reply({ stdout: bgLine(`bcap0000${n}`) + okLine });
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  assert.equal(lost.length, 2, 'cap per hour');
  // A notification already written to the session jsonl (finished between the stream and the timer) suppresses the reminder.
  const cwd = path.join(dataDir, 'workspaces', 'ses_j');
  const project = path.join(dataDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  await import('node:fs/promises').then(fs => fs.mkdir(project, { recursive: true }));
  await writeFile(path.join(project, `${uuid(5)}.jsonl`), JSON.stringify({ type: 'queue-operation', content: '<task-id>bjsonl001</task-id>' }) + '\n');
  await runner.enqueue('ses_j', { messageId: 'msg_agent_j1', text: 'x', kind: 'agent', meta: { from_id: 'ses_s' } });
  await waitFor(() => turns().length === 4, 'turn j');
  turns()[3].reply({ stdout: bgLine('bjsonl001') + okLine });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(lost.length, 2, 'finished per jsonl');
});

test('Claude runner: a turn cut inside send_message is resumed with «отправка не подтверждена» once (координатор 28.12)', async () => {
  const dataDir = await temp('claude-unsent-');
  const { spawnImpl, calls: all } = fakeClaude();
  const turns = () => all.filter(call => call.args[0] !== 'auth');
  const runner = createClaudeRunner({ dataDir, spawnImpl, oauthTokenFile: '', timeoutMs: 120, agent: async () => ({ title: 'С', claudeSessionId: uuid(4) }) });
  await runner.enqueue('ses_u', { messageId: 'msg_agent_u1', text: 'отчёт', kind: 'agent', meta: { from_id: 'ses_s' } });
  await waitFor(() => turns().length === 1, 'turn 1');
  turns()[0].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'mcp__web__send_message', input: { to_id: 'ses_s', text: 'сдала' } }] } }) + '\n'));
  await waitFor(() => turns().length === 2, 'resumed after idle');
  assert.match(turns()[1].input, /\[АВТО\][\s\S]*mcp__web__send_message → отправка не подтверждена|send_message прерван до ответа — отправка не подтверждена/);
  // Tool answered before the hang → no such line.
  turns()[1].child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_2', name: 'mcp__web__send_message', input: {} }] } }) + '\n' + JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'ok' }] } }) + '\n'));
  await waitFor(() => turns().length === 3, 'resumed again');
  assert.match(turns()[2].input, /\[АВТО\]/);
  assert.doesNotMatch(turns()[2].input, /не подтверждена/);
  turns()[2].answer('ok');
  await waitFor(() => !runner.isRunning('ses_u'), 'idle');
});

test('claudeTools.message: the same long text to the same agent within 30 min is delivered once (координатор 28.12)', async () => {
  const { registry, claude } = await registryWithAgents();
  await registry.updateSettings('ses_agent_one', { engine: 'claude' });
  const long = 'Генератор-3: сдала прогон стенда, rc 0, файлы в /tmp/k13v25 — проверь, пожалуйста.';
  const first = await registry.claudeTools.message('ses_agent_two', { to_id: 'ses_agent_one', text: long, request_id: uuid(1) });
  const again = await registry.claudeTools.message('ses_agent_two', { to_id: 'ses_agent_one', text: long, request_id: uuid(2) });
  assert.equal(first.status, 'accepted');
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(claude.enqueued.length, 1);
  // Short texts and other recipients/senders are not deduplicated.
  await registry.claudeTools.message('ses_agent_two', { to_id: 'ses_agent_one', text: 'ок', request_id: uuid(3) });
  await registry.claudeTools.message('ses_agent_two', { to_id: 'ses_agent_one', text: 'ок', request_id: uuid(4) });
  assert.equal(claude.enqueued.length, 3);
});
