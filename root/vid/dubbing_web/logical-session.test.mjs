import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSharedSessions, ocKey, clKey, contextMessageId } from './logical/shared-session.mjs';
import { createChatSessions } from './chat-sessions.mjs';

const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
const CL = '11111111-1111-4111-8111-111111111111';
const msg = (id, role, text, created) => ({ id, role, text, created });

test('journal: each message reaches each native session exactly once; own messages never echoed', async () => {
  const root = await temp('logical-');
  const s = createSharedSessions({ root, enabled: true });
  const id = 'ses_agent_x';
  const oc = [msg('o1', 'user', 'Меня зовут Тимур', 1), msg('o2', 'assistant', 'Понял, Тимур', 2)];
  const cl = [];
  await s.sync(id, { opencode: oc, claude: cl, claudeSessionId: CL });
  let d = await s.deltaFor(id, clKey(CL));
  assert.match(d.text, /Тимур/); assert.equal(d.seqs.length, 2);
  await d.ack();
  cl.push(msg('c1', 'user', 'Где я живу?', 3), msg('c2', 'assistant', 'Не знаю', 4));
  await s.sync(id, { opencode: oc, claude: cl, claudeSessionId: CL });
  assert.equal((await s.deltaFor(id, clKey(CL))).text, '', 'Claude already saw everything; its own turn is not echoed');
  d = await s.deltaFor(id, ocKey(id));
  assert.deepEqual([d.seqs.length, /Где я живу/.test(d.text), /Тимур/.test(d.text)], [2, true, false], 'OpenCode gets only the Claude-era messages');
  // Not acknowledged (delivery failed): the same delta comes again, with the same message ID.
  const again = await s.deltaFor(id, ocKey(id));
  assert.equal(contextMessageId(id, again.seqs, again.text), contextMessageId(id, d.seqs, d.text));
  await again.ack();
  // Re-sync of identical histories is idempotent; a fresh process (restart) re-reads acks.
  await s.sync(id, { opencode: oc, claude: cl, claudeSessionId: CL });
  const restarted = createSharedSessions({ root, enabled: true });
  assert.equal((await restarted.deltaFor(id, ocKey(id))).text, '');
  assert.equal((await restarted.deltaFor(id, clKey(CL))).text, '');
  assert.equal((await restarted.stats(id)).events, 4);
  await rm(root, { recursive: true, force: true });
});

test('journal: bootstrap of an already started Claude session, lost session rehydration, flag off', async () => {
  const root = await temp('logical-');
  const s = createSharedSessions({ root, enabled: true });
  const id = 'ses_agent_y';
  const oc = [msg('o1', 'user', 'старое', 1), msg('o2', 'assistant', 'ответ', 2), msg('o9', 'user', 'после Claude', 50)];
  const cl = [msg('c1', 'user', 'первый вопрос Claude', 10), msg('c2', 'assistant', 'ответ Claude', 11)];
  await s.sync(id, { opencode: oc, claude: cl, claudeSessionId: CL, claudeStartedAt: 10 });
  const d = await s.deltaFor(id, await s.claudeKey(id, CL));
  assert.deepEqual([/старое/.test(d.text), /после Claude/.test(d.text)], [false, true], 'old web already gave Claude the pre-switch history');
  await d.ack();
  await s.claudeLost(id);   // native session recreated under the same UUID: it knows nothing
  const fresh = await s.deltaFor(id, await s.claudeKey(id, CL));
  assert.match(fresh.text, /старое/); assert.match(fresh.text, /ответ Claude/);
  const off = createSharedSessions({ root, enabled: false });
  assert.equal((await off.deltaFor(id, ocKey(id))).text, '');
  await rm(root, { recursive: true, force: true });
});

test('journal: budget keeps the newest context and states what was omitted; secrets are redacted', async () => {
  const root = await temp('logical-');
  const s = createSharedSessions({ root, enabled: true, budgetChars: 600 });
  const id = 'ses_agent_z';
  const oc = Array.from({ length: 30 }, (_, i) => msg(`o${i}`, i % 2 ? 'assistant' : 'user', `реплика ${i} ` + 'x'.repeat(60), i + 1));
  oc.push(msg('o99', 'user', 'ключ sk-proj-abcdefghijklmnopqrstuvwxyz0123', 100));
  await s.sync(id, { opencode: oc, claude: [], claudeSessionId: CL });
  const d = await s.deltaFor(id, clKey(CL));
  assert.ok(d.chars <= 600 && d.omitted > 0);
  assert.match(d.text, /не переданы/);
  assert.ok(!d.text.includes('abcdefghijklmnopqrstuvwxyz0123'));
  await rm(root, { recursive: true, force: true });
});

// ---- end to end through the real first-web modules (fake OpenCode + fake Claude CLI) ----
function fakeClaude(reply) {
  const calls = [];
  const spawnImpl = (binary, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const call = { args, input: '' };
    const out = (stdout, code = 0) => setImmediate(() => { child.stdout.emit('data', Buffer.from(stdout)); child.emit('close', code); });
    child.kill = () => setImmediate(() => child.emit('close', null));
    // The CLI receives a JSON line (type:user / message.content); the test reads the plain text out of it.
    child.stdin = { on() {}, end() {}, write(line) { const text = JSON.parse(line).message.content; call.input = text; out(JSON.stringify({ type: 'result', is_error: false, result: reply(text) })); return true; } };
    if (args[0] === 'auth') out(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
    else calls.push(call);
    return child;
  };
  return { spawnImpl, calls };
}
function fakeOpenCode(id) {
  const items = []; const synthetic = []; let n = 0; const order = [];
  const run = async (_, args) => {
    const [, method, route] = args;
    const data = args[4] ? JSON.parse(args[4]) : undefined;
    const wrap = value => ({ stdout: JSON.stringify({ data: value }) });
    if (method === 'post' && route === `/api/session/${id}/synthetic`) {
      order.push('synthetic');
      if (!synthetic.some(s => s.id === data.id)) synthetic.push(data);    // OpenCode: same id = one record
      return wrap({ id: data.id, type: 'synthetic' });
    }
    if (method === 'post' && route === `/api/session/${id}/prompt`) {
      order.push('prompt');
      const created = 1000 + (++n) * 10;
      items.push({ id: data.id, type: 'user', text: data.text, metadata: data.metadata, time: { created } });
      items.push({ id: `msg_a${n}`, type: 'assistant', content: [{ type: 'text', text: `OC ответ ${n}` }], time: { created: created + 1, completed: created + 2 } });
      return wrap({ id: data.id, payload: { text: data.text, metadata: data.metadata }, time: { created } });
    }
    if (method === 'get' && route.startsWith(`/api/session/${id}/message?`)) {
      const type = /type=(\w+)/.exec(route)?.[1];
      return wrap(items.filter(m => m.type === type).reverse());
    }
    if (method === 'get' && route === `/api/session/${id}`) return wrap({ id, title: 'Агент' });
    return wrap([]);
  };
  return { run, items, synthetic, order };
}

test('end to end: OC -> Claude -> Claude -> OC -> OC -> Claude, every message once per engine, nothing echoed', async () => {
  const dir = await temp('logical-e2e-');
  const file = path.join(dir, 'sessions.json');
  const id = 'ses_agent_one';
  await writeFile(file, JSON.stringify([{ id, title: 'Один', kind: 'agent', isAgentMain: true, app_managed: true }]));
  const oc = fakeOpenCode(id);
  const claude = fakeClaude(input => (input.includes('Где я живу') ? 'Казань' : 'ок'));
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run: oc.run, since: 100, claude: { spawnImpl: claude.spawnImpl, dataDir: path.join(dir, 'claude') } });
  const send = async text => registry.resolve(id).send({ request_id: randomUUID(), text, files: [] });
  const waitClaude = async count => { for (let i = 0; i < 400 && (claude.calls.length < count || registry.resolve(id) && (await registry.resolve(id).history()).activity !== 'idle'); i++) await new Promise(r => setTimeout(r, 5)); };

  await send('Меня зовут Тимур, живу в Казани');                       // OpenCode turn 1
  await registry.updateSettings(id, { engine: 'claude' });
  await send('Где я живу?'); await waitClaude(1);                      // Claude turn 1
  assert.match(claude.calls[0].input, /<shared-history/);
  assert.match(claude.calls[0].input, /Тимур/); assert.match(claude.calls[0].input, /OC ответ 1/);
  await send('Спасибо'); await waitClaude(2);                          // Claude turn 2: nothing new from OpenCode
  assert.doesNotMatch(claude.calls[1].input, /shared-history/);
  assert.equal(claude.calls[1].input, 'Спасибо');

  await registry.updateSettings(id, { engine: 'opencode' });
  await send('Что ответил Claude?');                                   // OpenCode turn 2
  assert.equal(oc.synthetic.length, 1);
  assert.deepEqual(oc.order.slice(-2), ['synthetic', 'prompt'], 'context is admitted before the prompt');
  const ctx = oc.synthetic[0];
  assert.equal(ctx.resume, false);
  assert.match(ctx.text, /Где я живу/); assert.match(ctx.text, /Казань/); assert.match(ctx.text, /Спасибо/);
  assert.doesNotMatch(ctx.text, /Тимур/, 'OpenCode is never told its own messages');
  await send('Ещё вопрос');                                            // OpenCode turn 3: nothing new
  assert.equal(oc.synthetic.length, 1);

  await registry.updateSettings(id, { engine: 'claude' });
  await send('Итог?'); await waitClaude(3);                            // Claude turn 3: only OpenCode turns 2-3
  const third = claude.calls[2].input;
  assert.match(third, /Что ответил Claude/); assert.match(third, /Ещё вопрос/); assert.match(third, /OC ответ 3/);
  assert.doesNotMatch(third, /Тимур/); assert.doesNotMatch(third, /Казань/, 'Claude is never told its own answers');
  // G3: one visible history in journal order, every message exactly once, user text unchanged.
  const view = await registry.resolve(id).history();
  const texts = view.messages.map(m => m.text);
  for (const t of ['Меня зовут Тимур, живу в Казани', 'Где я живу?', 'Казань', 'Спасибо', 'Что ответил Claude?', 'Ещё вопрос', 'Итог?']) assert.equal(texts.filter(x => x === t).length, 1, t);
  assert.ok(texts.indexOf('Где я живу?') < texts.indexOf('Что ответил Claude?') && texts.indexOf('Что ответил Claude?') < texts.indexOf('Итог?'), 'chronological');
  assert.ok(!texts.some(x => /shared-history/.test(x)), 'no context blocks in the UI');
  assert.equal(new Set(view.messages.map(m => m.id)).size, view.messages.length);
  // 13.12 (техник): живое окно по limit (хвосты нативных списков) = хвост полной истории; tail: true — прежнее окно.
  for (const tail of [3, 5, true]) {
    const live = await registry.resolve(id).history({ fast: true, tail });
    assert.deepEqual(live.messages, tail === true ? view.messages : view.messages.slice(-tail), `tail ${tail}`);
  }
  await registry.flushShared();   // background journal sync (B) finishes before the temp dir goes
  await rm(dir, { recursive: true, force: true });
});

test('G3 journal history: journal order, native fields kept, streaming never frozen, old messages survive the native window', async () => {
  const root = await temp('logical-g3-');
  const s = createSharedSessions({ root, enabled: true });
  const id = 'ses_agent_g3';
  const files = [{ id: 'f1', name: 'a.png' }];
  let oc = [{ id: 'msg_chat_1', role: 'user', text: 'Привет', files, created: 1, status: 'delivered' }, { id: 'a1', role: 'assistant', text: 'Наполовину', created: 2, status: 'streaming' }];
  const cl = [{ id: 'msg_chat_2', role: 'user', text: 'Claude?', created: 3, status: 'queued' }];
  await s.sync(id, { opencode: oc, claude: cl, claudeSessionId: CL });
  let view = await s.history(id, { opencode: oc, claude: cl });
  assert.deepEqual(view.map(m => m.id), ['msg_chat_1', 'msg_chat_2', 'a1'], 'streaming answer shown after journaled items');
  assert.deepEqual(view[0].files, files, 'native rendering keeps attachments');
  oc = [oc[0], { id: 'a1', role: 'assistant', text: 'Полный ответ', created: 2, status: 'completed' }];
  await s.sync(id, { opencode: oc, claude: cl, claudeSessionId: CL });
  const d = await s.deltaFor(id, clKey(CL));
  assert.match(d.text, /Полный ответ/); assert.doesNotMatch(d.text, /Наполовину/, 'partial text never entered the journal');
  // The native OpenCode window no longer returns the first message: it stays visible from the journal.
  view = await s.history(id, { opencode: [oc[1]], claude: cl });
  assert.deepEqual(view.map(m => [m.id, m.text]), [['msg_chat_1', 'Привет'], ['msg_chat_2', 'Claude?'], ['a1', 'Полный ответ']]);
  assert.equal(new Set(view.map(m => m.id)).size, view.length, 'no duplicates');
  await rm(root, { recursive: true, force: true });
});

test('bootstrap happens once: messages added after an empty first sync are NOT marked as seen by Claude', async () => {
  const root = await temp('logical-boot-');
  const s = createSharedSessions({ root, enabled: true });
  const id = 'ses_agent_boot';
  await s.sync(id, { opencode: [], claude: [], claudeSessionId: CL, claudeStartedAt: Number.MAX_SAFE_INTEGER });
  await s.sync(id, { opencode: [msg('o1', 'user', 'новое после первой синхронизации', 5)], claude: [], claudeSessionId: CL, claudeStartedAt: Number.MAX_SAFE_INTEGER });
  assert.match((await s.deltaFor(id, clKey(CL))).text, /новое после первой синхронизации/);
  await rm(root, { recursive: true, force: true });
});

// 13.12 (техник): старые сообщения без текста (never в журнале) сливаются по времени и не съедают окно limit.
test('history limit: старые пустые сообщения вне окна не вытесняют журнал', async () => {
  const root = await temp('logical-never-');
  const s = createSharedSessions({ root, enabled: true });
  const id = 'ses_agent_never';
  const oc = Array.from({ length: 20 }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', text: 'т' + i, created: 100 + i, status: 'completed' }));
  await s.sync(id, { opencode: oc, claude: [], claudeSessionId: CL });
  const empty = Array.from({ length: 5 }, (_, i) => ({ id: 'e' + i, role: 'user', text: '', files: [{ id: 'f' + i }], created: 1 + i, status: 'completed' }));
  const full = await s.history(id, { opencode: [...empty, ...oc], claude: [] });
  assert.equal(full.length, 25);
  const fresh = createSharedSessions({ root, enabled: true });
  const view = await fresh.history(id, { opencode: [...empty, ...oc.slice(-12)], claude: [], limit: 8 });
  assert.deepEqual(view.map(m => m.id), full.slice(-8).map(m => m.id));
  await rm(root, { recursive: true, force: true });
});
