import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSharedSessions, ocKey, clKey } from './logical/shared-session.mjs';
import { createStore } from './logical/store.mjs';
import { createMigrationRegistry, planAgentImport, applyAgentImport } from './logical/migration.mjs';
import { migrateAgent, compareViews, planOnly } from './logical/migrate-agent.mjs';
import { createChatSessions } from './chat-sessions.mjs';

const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
const CL = '22222222-2222-4222-8222-222222222222';
const SRC = 'alina-dubbing-chat';
const chatUser = (n, text, created) => ({ id: `msg_chat_${n}`, type: 'user', text: `обёртка ${text}`, metadata: { source: SRC, user_text: text }, time: { created } });
const answer = (n, text, created) => ({ id: `msg_a${n}`, type: 'assistant', content: [{ type: 'reasoning', text: 'думаю' }, { type: 'text', text }], time: { created, completed: created + 1 } });

// Fake OpenCode with real pagination (asc + cursor), the first web's window (60 desc per type), prompts and synthetic.
function fakeOpenCode(id, initial = []) {
  const items = [...initial]; const synthetic = []; let n = 100; const state = { active: {}, inbox: [] };
  const run = async (_, args) => {
    const [, method, route] = args;
    const data = args[4] ? JSON.parse(args[4]) : undefined;
    const wrap = (value, cursor) => ({ stdout: JSON.stringify({ data: value, ...(cursor ? { cursor: { next: cursor } } : {}) }) });
    if (method === 'post' && route === `/api/session/${id}/synthetic`) {
      if (!synthetic.some(s => s.id === data.id)) { synthetic.push(data); items.push({ id: data.id, type: 'synthetic', text: data.text, metadata: data.metadata, time: { created: 5000 + synthetic.length } }); }
      return wrap({ id: data.id, type: 'synthetic' });
    }
    if (method === 'post' && route === `/api/session/${id}/prompt`) {
      const created = 10_000 + (++n) * 10;
      items.push({ id: data.id, type: 'user', text: data.text, metadata: data.metadata, time: { created } });
      items.push({ id: `msg_a${n}`, type: 'assistant', content: [{ type: 'text', text: `OC ответ ${n}` }], time: { created: created + 1, completed: created + 2 } });
      return wrap({ id: data.id, payload: { text: data.text, metadata: data.metadata }, time: { created } });
    }
    if (method === 'get' && route.startsWith(`/api/session/${id}/message?`)) {
      const q = new URLSearchParams(route.split('?')[1]);
      if (q.get('cursor') && q.get('order')) throw new Error('OpenCode API failed (400): Cursor cannot be combined with order');
      if (q.get('order') === 'asc' || q.get('cursor')) {
        const start = Number(q.get('cursor') || 0), limit = Number(q.get('limit'));
        const page = items.slice(start, start + limit);
        return wrap(page, start + limit < items.length ? String(start + limit) : null);
      }
      const typed = items.filter(m => m.type === q.get('type')).reverse();
      return wrap(typed.slice(0, Number(q.get('limit'))), typed.length > Number(q.get('limit')) ? 'more' : null);
    }
    if (method === 'get' && route === '/api/session/active') return wrap(state.active);
    if (method === 'get' && route === `/api/session/${id}/inbox`) return wrap(state.inbox);
    if (method === 'get' && route === `/api/session/${id}`) return wrap({ id, title: 'Агент' });
    return wrap([]);
  };
  return { run, items, synthetic, state };
}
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

test('plan: first-web visibility, hidden inputs kept, own context blocks excluded, nothing missing or doubled; busy -> 409', () => {
  const oc = [chatUser(1, 'Привет', 10), answer(1, 'Здравствуйте', 11),
    { id: 'msg_tui', type: 'user', text: 'задача из терминала', time: { created: 12 } },
    { id: 'msg_web_agent_x', type: 'synthetic', text: 'от агента', metadata: { source: 'alina-dubbing-web-agent' }, time: { created: 13 } },
    { id: 'msg_ctxabc', type: 'synthetic', text: '<shared-history>…', metadata: { source: 'logical-session' }, time: { created: 14 } },
    { id: 'msg_tool', type: 'assistant', content: [{ type: 'tool', name: 'bash' }], time: { created: 15, completed: 16 } }];
  const { events, report } = planAgentImport({ sessionId: 'ses_agent_p', opencode: oc });
  assert.deepEqual(events.map(e => [e.event_id, e.type, e.visible]), [['oc_msg_chat_1', 'user_message', true], ['oc_msg_a1', 'assistant_message', true], ['oc_msg_tui', 'user_message', false], ['oc_msg_web_agent_x', 'internal_input', false]]);
  assert.equal(events[0].text, 'Привет', 'user_text, not the delivered wrapper');
  assert.equal(events[1].text, 'Здравствуйте', 'text parts only');
  assert.deepEqual([report.missing, report.duplicates, report.visible_source, report.visible_journal, report.visible_equal, report.source_counts.excluded_context], [[], 0, 2, 2, true, 1]);
  assert.throws(() => planAgentImport({ sessionId: 'ses_agent_p', opencode: [{ id: 'a', type: 'assistant', content: [{ type: 'text', text: 'пишу…' }], time: { created: 1 } }] }), e => e.status === 409);
  assert.throws(() => planAgentImport({ sessionId: 'ses_agent_p', claudeSessionId: CL, claudeTranscript: { messages: [{ id: 'msg_chat_q', role: 'user', kind: 'chat', text: 'x', status: 'queued', created: 1 }] } }), e => e.status === 409);
});

test('plan with a phase-1 journal (main agent): seen_by and pending delta preserved; pre-journal history seen by both', async () => {
  const id = 'ses_main_x'; const root = await temp('mig-legacy-');
  const legacyShared = createSharedSessions({ root, enabled: true });
  const oc = [chatUser(1, 'старое', 1), answer(1, 'старый ответ', 2), chatUser(2, 'новое', 10), answer(2, 'новый ответ', 11)];
  const transcript = { messages: [{ id: 'msg_chat_c1', role: 'user', kind: 'chat', text: 'вопрос Claude', created: 20, status: 'delivered' }, { id: 'msg_r1', role: 'assistant', text: 'ответ Claude', created: 21 },
    { id: 'msg_room_1', role: 'user', kind: 'room', text: 'комната', created: 22, status: 'delivered', meta: { room_id: 'room_1' } }, { id: 'msg_r2', role: 'assistant', text: 'ответ в комнату', created: 23 }] };
  // The phase-1 journal only ever saw the first web's window (here: the last two OpenCode messages).
  const view = m => ({ id: m.id, role: m.type === 'user' ? 'user' : 'assistant', text: m.metadata?.user_text ?? m.content.filter(p => p.type === 'text').map(p => p.text).join('\n\n'), created: m.time.created });
  await legacyShared.sync(id, { opencode: oc.slice(2).map(view), claude: transcript.messages.filter(m => m.role !== 'user' || m.kind === 'chat'), claudeSessionId: CL, claudeStartedAt: 20 });
  const legacy = await createStore({ root }).load(id);
  const { events, report } = planAgentImport({ sessionId: id, opencode: oc, claudeTranscript: transcript, claudeSessionId: CL, legacy });
  assert.deepEqual([report.missing, report.duplicates, report.visible_equal], [[], 0, true]);
  assert.deepEqual(report.pending_delta.unified, report.pending_delta.legacy, 'what each engine still has to receive does not change');
  const byId = Object.fromEntries(events.map(e => [e.event_id, e]));
  assert.deepEqual(byId.oc_msg_chat_1.seen_by.sort(), [clKey(CL), ocKey(id)].sort(), 'pre-journal history is not re-sent to Claude');
  assert.equal(byId.cl_msg_room_1.visible, false);
  assert.deepEqual(events.map(e => e.event_id), ['oc_msg_chat_1', 'oc_msg_a1', 'oc_msg_chat_2', 'oc_msg_a2', 'cl_msg_chat_c1', 'cl_msg_r1', 'cl_msg_room_1', 'cl_msg_r2']);
  await rm(root, { recursive: true, force: true });
});

test('end to end: flag off = previous view; migrate one agent with a freeze; full history visible; rollback by flag; OC <-> Claude without loss', async () => {
  const dir = await temp('mig-e2e-');
  const file = path.join(dir, 'sessions.json');
  const id = 'ses_agent_one';
  await writeFile(file, JSON.stringify([{ id, title: 'Один', kind: 'agent', isAgentMain: true, app_managed: true }, { id: 'ses_agent_two', title: 'Два', kind: 'agent', isAgentMain: true, app_managed: true }]));
  // 110 old exchanges: more than the first web's 60-message window and more than one 200-item page.
  const initial = []; for (let i = 1; i <= 110; i++) initial.push(chatUser(i, `вопрос ${i}`, i * 10), answer(i, `ответ ${i}`, i * 10 + 1));
  initial.push({ id: 'msg_tui', type: 'user', text: 'из терминала', time: { created: 900 } });
  const oc = fakeOpenCode(id, initial);
  const claude = fakeClaude(input => (/вопрос 3\b/.test(input) ? 'вижу старую историю' : 'ок'));
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run: oc.run, since: 100, claude: { spawnImpl: claude.spawnImpl, dataDir: path.join(dir, 'claude') } });
  const view = async () => chats.resolve(id).history();
  const registry = createMigrationRegistry({ root: path.join(dir, 'logical-unified') });

  const legacyView = await view();
  assert.equal(legacyView.messages.length, 119, 'previous behaviour: the native window (60 user items incl. one hidden + 60 answers)');
  assert.equal(chats.resolve(id), chats.resolve(id));

  // Busy agent: refused before anything is written.
  oc.state.active[id] = { type: 'running' };
  await assert.rejects(migrateAgent({ id, run: oc.run, registry, legacyRoot: path.join(dir, 'logical-sessions'), claudeFile: path.join(dir, 'claude', id + '.json'), viewBefore: view, viewAfter: view, settleMs: 0 }), e => e.status === 409);
  assert.equal(registry.stateOf(id), 'off');
  delete oc.state.active[id];

  // Global switch off: a migration may run (journal written) but reading stays previous until enabled.
  await registry.update(r => ({ ...r, enabled: true }));
  let frozenSeen = null;
  const result = await migrateAgent({ id, run: oc.run, registry, legacyRoot: path.join(dir, 'logical-sessions'), claudeFile: path.join(dir, 'claude', id + '.json'), settleMs: 0,
    viewBefore: async () => { const v = await view(); return v; },
    viewAfter: view,
  });
  assert.deepEqual([result.report.missing.length, result.report.duplicates, result.report.visible_source, result.report.visible_journal], [0, 0, 220, 220]);
  assert.ok(result.views.ok && result.views.before === 119 && result.views.after === 220, JSON.stringify(result.views));
  assert.equal(registry.stateOf(id), 'enabled');
  const unifiedView = await view();
  assert.equal(unifiedView.messages[0].text, 'вопрос 1', 'history beyond the old window is visible');
  assert.ok(!unifiedView.messages.some(m => m.text === 'из терминала'), 'hidden inputs stay hidden');
  assert.equal(new Set(unifiedView.messages.map(m => m.id)).size, unifiedView.messages.length);

  // Freeze: the web refuses writes to this agent (409), other agents are not affected.
  await registry.update(r => { r.agents[id].state = 'migrating'; return r; });
  await assert.rejects(chats.resolve(id).send({ request_id: randomUUID(), text: 'во время переноса', files: [] }), e => e.status === 409);
  await assert.rejects(chats.sendAgentMessage({ from_id: 'ses_agent_two', to_id: id, request_id: randomUUID(), text: 'x' }), e => e.status === 409);
  assert.equal(chats.resolve('ses_agent_two').history !== undefined, true);
  frozenSeen = (await view()).messages.length;
  assert.equal(frozenSeen, 119, 'while frozen the view is the previous one');
  await registry.update(r => { r.agents[id].state = 'enabled'; return r; });

  // Rollback on one agent: flag off -> previous reading; on again -> unified, nothing lost or doubled.
  await registry.update(r => { r.agents[id].state = 'disabled'; return r; });
  assert.equal((await view()).messages.length, 119);
  assert.equal(chats.resolve(id).send, (await chats.resolve(id)).send);
  await registry.update(r => { r.agents[id].state = 'enabled'; return r; });
  assert.equal((await view()).messages.length, 220);

  // L4-style manual switch on the migrated agent: OC -> Claude -> OC, history kept, each message once per engine.
  await chats.resolve(id).send({ request_id: randomUUID(), text: 'OC до переключения', files: [] });
  await chats.updateSettings(id, { engine: 'claude' });
  await chats.resolve(id).send({ request_id: randomUUID(), text: 'Что было в вопрос 3?', files: [] });
  for (let i = 0; i < 400 && (claude.calls.length < 1 || (await view()).activity !== 'idle'); i++) await new Promise(r => setTimeout(r, 5));
  assert.match(claude.calls[0].input, /<shared-history/);
  assert.match(claude.calls[0].input, /OC до переключения/);
  assert.match(claude.calls[0].input, /ответ 110/, 'imported history reaches Claude (budgeted, newest first)');
  await chats.updateSettings(id, { engine: 'opencode' });
  await chats.resolve(id).send({ request_id: randomUUID(), text: 'Снова OpenCode', files: [] });
  const ctx = oc.synthetic.find(s => s.metadata?.source === 'logical-session');
  assert.ok(ctx && ctx.resume === false);
  assert.match(ctx.text, /Что было в вопрос 3/); assert.match(ctx.text, /вижу старую историю/);
  assert.doesNotMatch(ctx.text, /OC до переключения/, 'OpenCode is never told its own messages');
  const final = (await view()).messages.map(m => m.text);
  for (const t of ['вопрос 1', 'ответ 110', 'OC до переключения', 'Что было в вопрос 3?', 'вижу старую историю', 'Снова OpenCode']) assert.equal(final.filter(x => x === t).length, 1, t);
  assert.ok(!final.some(x => /shared-history/.test(x)));
  assert.ok(final.indexOf('OC до переключения') < final.indexOf('Что было в вопрос 3?') && final.indexOf('вижу старую историю') < final.indexOf('Снова OpenCode'));
  await chats.flushShared();   // background journal sync (B) finishes before the temp dir goes
  await rm(dir, { recursive: true, force: true });
});

test('fail-closed: sources changing during the freeze abort and remove only the journal this run wrote', async () => {
  const dir = await temp('mig-abort-');
  const id = 'ses_agent_ab';
  const oc = fakeOpenCode(id, [chatUser(1, 'a', 1), answer(1, 'b', 2)]);
  const registry = createMigrationRegistry({ root: path.join(dir, 'u') });
  let exports = 0;
  const run = async (bin, args, opts) => {
    if (args[2]?.includes('order=asc') && ++exports === 2) oc.items.push(answer(9, 'пришло во время переноса', 50));
    return oc.run(bin, args, opts);
  };
  const v = async () => ({ messages: [] });
  const rehearsal = await planOnly({ id, run: oc.run, legacyRoot: path.join(dir, 'l'), claudeFile: path.join(dir, 'none.json') });
  assert.deepEqual([rehearsal.events, rehearsal.missing.length, rehearsal.duplicates], [2, 0, 0]);
  assert.equal(registry.stateOf(id), 'off', 'a rehearsal never freezes or writes');
  await assert.rejects(migrateAgent({ id, run, registry, legacyRoot: path.join(dir, 'l'), claudeFile: path.join(dir, 'none.json'), viewBefore: v, viewAfter: v, settleMs: 0 }), /changed during the freeze/);
  assert.equal(registry.stateOf(id), 'aborted');
  assert.equal(await stat(path.join(dir, 'u', id)).then(() => true, () => false), false);
  // A retry after the agent settles succeeds.
  const ok = await migrateAgent({ id, run: oc.run, registry, legacyRoot: path.join(dir, 'l'), claudeFile: path.join(dir, 'none.json'), viewBefore: v, viewAfter: v, settleMs: 0 });
  assert.equal(ok.report.events, 3);
  assert.equal(registry.stateOf(id), 'enabled');
  await assert.rejects(migrateAgent({ id, run: oc.run, registry, legacyRoot: path.join(dir, 'l'), claudeFile: path.join(dir, 'none.json'), viewBefore: v, viewAfter: v, settleMs: 0 }), e => e.status === 409, 'never twice');
  await rm(dir, { recursive: true, force: true });
});

test('registry: missing/unreadable file and LOGICAL_UNIFIED=off mean the previous behaviour', async () => {
  const dir = await temp('mig-reg-');
  const r = createMigrationRegistry({ root: dir, env: {} });
  assert.equal(r.unified('ses_x1234'), false);
  await r.update(v => ({ ...v, enabled: true, agents: { ses_x1234: { state: 'enabled' } } }));
  assert.equal(r.unified('ses_x1234'), true);
  assert.equal(createMigrationRegistry({ root: dir, env: { LOGICAL_UNIFIED: 'off' } }).unified('ses_x1234'), false);
  await writeFile(path.join(dir, 'registry.json'), '{broken');
  assert.equal(r.unified('ses_x1234'), false, 'unreadable -> fail closed');
  assert.deepEqual(compareViews([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }, { id: 'x' }, { id: 'b' }]).ok, true);
  assert.deepEqual(compareViews([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'a' }]).ordered, false);
  await rm(dir, { recursive: true, force: true });
});

test('legacy two-engine agent: the rendered view is capped at UNIFIED_VIEW_LIMIT; journal and shared-history stay whole', async () => {
  // ОТК/Витрина: claude engine + opencode binding, journal grown to ~1500 events, NOT migrated (legacy).
  // Before the fix every poll merged the ENTIRE journal into the view; now a legacy two-engine agent is
  // windowed to 400 like a migrated one. The journal on disk and the <shared-history> delta for the other
  // engine still carry every message — only the UI/merge window is capped.
  const dir = await temp('mig-cap-');
  const file = path.join(dir, 'sessions.json');
  const id = 'ses_agent_cap';
  await writeFile(file, JSON.stringify([{ id, title: 'Легаси', kind: 'agent', engine: 'opencode', claude_session_id: CL, app_managed: true }]));
  // Seed a legacy journal with 500 events straight to disk (a real agent accrues this over months of 60-msg syncs).
  const root = path.join(dir, 'logical-sessions');
  const legacyShared = createSharedSessions({ root, enabled: true });
  const seeded = [];
  for (let i = 0; i < 500; i++) seeded.push({ id: `big_${i}`, role: i % 2 ? 'assistant' : 'user', text: i === 0 ? 'САМОЕ-ПЕРВОЕ' : i === 499 ? 'САМОЕ-ПОСЛЕДНЕЕ' : `шум ${i}`, created: i + 1 });
  await legacyShared.sync(id, { opencode: seeded });
  assert.equal((await createStore({ root }).load(id)).events.filter(e => e.type !== 'ack').length, 500);

  const oc = fakeOpenCode(id);   // no native tail: the view is built from the journal
  const claude = fakeClaude(() => 'ок');
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run: oc.run, since: 100, claude: { spawnImpl: claude.spawnImpl, dataDir: path.join(dir, 'claude') } });

  const view = await chats.resolve(id).history();   // legacy (registry off) -> previously the whole journal
  assert.equal(view.messages.length, 400, 'legacy two-engine view is windowed to UNIFIED_VIEW_LIMIT, not the whole journal');
  assert.ok(view.messages.some(m => m.text === 'САМОЕ-ПОСЛЕДНЕЕ'), 'the newest message is in the window');
  assert.ok(!view.messages.some(m => m.text === 'САМОЕ-ПЕРВОЕ'), 'the oldest, beyond the window, is not rendered');

  // The journal on disk is untouched and the other engine still receives older-than-window messages as context.
  assert.equal((await createStore({ root }).load(id)).events.filter(e => e.type !== 'ack').length, 500, 'journal keeps every event');
  const delta = await legacyShared.deltaFor(id, clKey(CL, 0));
  assert.equal(delta.seqs.length, 500, 'the <shared-history> delta still covers every message, not only the 400 shown');
  assert.ok(delta.seqs.length > view.messages.length, 'the engine is delivered more than the capped view renders');
  await rm(dir, { recursive: true, force: true });
});
