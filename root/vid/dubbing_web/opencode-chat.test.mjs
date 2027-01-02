import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createOpenCodeChat, startOpenCodeIdleWatch } from './opencode-chat.mjs';

const sessionId = 'ses_test';
const request_id = '11111111-1111-4111-8111-111111111111';
const id = 'msg_chat_11111111111141118111111111111111';
const metadata = { source: 'alina-dubbing-chat' };
const result = data => ({ stdout: JSON.stringify(data) });
test('pending questions are scoped to selected session and replies use the V2 form endpoint', async () => {
  const posts = [];
  const forms = [{ id: 'frm_question', sessionID: sessionId, title: 'Выберите план', fields: [{ key: 'plan', type: 'string', title: 'План', options: [{ value: 'starter', label: 'Starter' }], custom: true }], metadata: { private: 'do not expose' } },
    { id: 'frm_other', sessionID: 'ses_other', fields: [{ key: 'secret', type: 'string' }] }];
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    if (args[1] === 'post') { posts.push(args); return { stdout: '' }; }
    if (args[2] === '/api/session/ses_test/form') return result({ data: forms });
    if (args[2] === '/api/session/active') return result({ data: {} });
    return result({ data: [] });
  } });
  const history = await chat.history();
  assert.deepEqual(history.forms.map(item => item.id), ['frm_question']);
  assert.equal(JSON.stringify(history.forms).includes('private'), false);
  await assert.rejects(chat.replyForm({ id: 'frm_other', answer: { secret: 'x' } }), error => error.status === 404);
  await assert.rejects(chat.replyForm({ id: 'frm_question', answer: { hidden: 'x' } }), error => error.status === 400);
  await chat.replyForm({ id: 'frm_question', answer: { plan: 'starter' } });
  assert.equal(posts.length, 1); assert.equal(posts[0][2], '/api/session/ses_test/form/frm_question/reply');
  assert.deepEqual(JSON.parse(posts[0][4]), { answer: { plan: 'starter' } });
});
test('permissions expose only consent context and reply only to requests owned by selected session', async () => {
  const posts = [];
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    if (args[1] === 'post') { posts.push(args); return { stdout: '' }; }
    return result({ data: [{ id: 'per_test', sessionID: sessionId, action: 'shell', resources: ['echo test'], metadata: { private: 'secret' } }, { id: 'per_other', sessionID: 'ses_other', action: 'shell', resources: ['private'] }] });
  } });
  await assert.rejects(chat.replyPermission({ id: 'per_other', decision: 'once' }), error => error.status === 404);
  await assert.rejects(chat.replyPermission({ id: 'per_test', decision: 'always' }), error => error.status === 400);
  await chat.replyPermission({ id: 'per_test', decision: 'once' });
  assert.equal(posts[0][2], '/api/session/ses_test/permission/per_test/reply'); assert.deepEqual(JSON.parse(posts[0][4]), { decision: 'once' });
});
test('activity follows only the selected session, not unfinished historical messages', async () => {
  for (const running of [false, true]) {
    const chat = createOpenCodeChat({ sessionId, run: async (_, args) => result({ data: args[2] === '/api/session/active' ? (running ? { ses_test: { type: 'running' } } : { ses_other: { type: 'running' } }) : [] }) });
    assert.equal((await chat.history()).activity, running ? 'running' : 'idle');
  }
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => { if (args[2] === '/api/session/active') throw new Error('offline'); return result({ data: [] }); } });
  assert.equal((await chat.history()).activity, 'unknown');
});
test('models expose only enabled public fields and switch only the fixed session', async () => {
  let current = { id: 'safe', providerID: 'test', variant: 'default' }, posts = 0;
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    if (args[2] === '/api/model') return result({ data: [{ id: 'safe', providerID: 'test', name: 'Safe', enabled: true, status: 'active', variants: [{ id: 'high' }], headers: { secret: 'secret-key' } }, { id: 'disabled', enabled: false }] });
    if (args[1] === 'post') { assert.equal(args[2], '/api/session/ses_test/model'); current = JSON.parse(args[4]).model; posts++; return { stdout: '' }; }
    return result({ data: { model: current, metadata: { secret: 'secret-key' } } });
  } });
  const data = await chat.models(); assert.equal(data.models.length, 1); assert.equal(data.current.variant, undefined); assert.ok(!JSON.stringify(data).includes('secret-key'));
  await assert.rejects(chat.switchModel({ id: 'disabled', providerID: 'test' }), error => error.status === 400);
  await assert.rejects(chat.switchModel({ id: 'safe', providerID: 'test', variant: 'bad' }), error => error.status === 400);
  assert.equal((await chat.switchModel({ id: 'safe', providerID: 'test', variant: 'high' })).current.variant, 'high'); assert.equal(posts, 1);
});
test('file modalities are validated against the current session model', async () => {
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => args[2] === '/api/model'
    ? result({ data: [{ id: 'safe', providerID: 'test', enabled: true, capabilities: { input: ['text', 'image'], output: ['text'] } }] })
    : result({ data: { model: { id: 'safe', providerID: 'test' } } }) });
  assert.deepEqual((await chat.models()).models[0].input, ['text', 'image']);
  await chat.validateFiles([{ mime: 'image/png', previewMime: 'image/png', size: 10 }, { mime: 'text/plain', size: 10 }]);
  await chat.validateFiles([{ mime: 'video/mp4', size: 10 }, { mime: 'application/zip', name: 'b.fb2.zip', size: 10 }]);
  await chat.validateFiles([{ mime: 'application/pdf', size: 10 }]);
  await assert.rejects(chat.validateFiles([{ mime: 'image/png', previewMime: 'image/png', size: 101 * 1024 * 1024 }]), error => error.status === 400 && /100 МБ/.test(error.message));
});
test('attachments use OpenCode file URIs and history exposes only public metadata', async () => {
  let payload;
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    if (args[1] === 'post') { payload = JSON.parse(args[4]); return result({ data: { id, payload, time: { created: 1 } } }); }
    if (args[2].includes('type=user')) return result({ data: [{ id, text: payload.text, metadata: payload.metadata, time: { created: 1 } }] });
    if (args[2] === '/api/model') return result({ data: [{ id: 'safe', providerID: 'test', enabled: true, capabilities: { input: ['text', 'image'], output: ['text'] } }] });
    if (args[2] === `/api/session/${sessionId}`) return result({ data: { model: { id: 'safe', providerID: 'test' } } });
    return result({ data: [] });
  } });
  await chat.send({ request_id, text: 'Проверь фото', files: [{ id: 'test-file', name: 'photo.png', path: '/private/content.png', mime: 'image/png', previewMime: 'image/png', size: 10 },
    { id: 'book', name: 'book.fb2.zip', path: '/private/book.zip', mime: 'application/zip', size: 20 }] });
  assert.match(payload.text, /^Проверь фото\n\nВложения пользователя по абсолютному пути[\s\S]*book\.fb2\.zip \(application\/zip, 20 байт\): \/private\/book\.zip$/);
  assert.deepEqual(payload.files, [{ uri: 'file:///private/content.png', name: 'photo.png' }]);
  const history = await chat.history(); assert.equal(history.messages[0].text, 'Проверь фото'); assert.equal(history.messages[0].files[0].name, 'photo.png'); assert.ok(!JSON.stringify(history).includes('/private/content'));
});
test('chat requires a fixed valid session', () => {
  assert.equal(createOpenCodeChat(), null);
  assert.equal(createOpenCodeChat({ sessionId: 'ses/bad' }), null);
});
test('history filters private user input, reasoning and tool output; includes pending chat and partial answer', async () => {
  let calls = 0;
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    calls++; const route = args[2];
    if (route.includes('type=user')) return result({ data: [
      { id, type: 'user', metadata, text: 'Вопрос', time: { created: 2 } },
      { id: 'msg_private', type: 'user', text: 'private-key', time: { created: 1 } },
    ], cursor: { next: 'older' } });
    if (route.includes('type=assistant')) return result({ data: [{ id: 'msg_answer', type: 'assistant', time: { created: 3 }, content: [
      { type: 'text', text: 'Ответ' }, { type: 'reasoning', text: 'secret-thought' }, { type: 'tool', output: 'private-key' },
    ] }], cursor: {} });
    return result({ data: [{ id: 'msg_chat_pending', type: 'user', payload: { text: 'Ещё вопрос', metadata }, time: { created: 4 } }] });
  } });
  const history = await chat.history();
  assert.equal(history.messages.length, 3); assert.equal(history.pending, 1);
  assert.equal(history.messages[1].text, 'Ответ'); assert.equal(history.messages[1].status, 'streaming');
  assert.ok(!JSON.stringify(history).includes('private-key')); assert.ok(!JSON.stringify(history).includes('secret-thought'));
  assert.equal(history.history_limited, true);
  await chat.history(); assert.equal(calls, 6);
});
test('OpenCode service failure keeps the last good history (stale) instead of an error, but not forever', async t => {
  let up = true, now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    if (!up) throw new TypeError('fetch failed');
    if (args[2].includes('type=user')) return result({ data: [{ id, text: 'привет', metadata, time: { created: 1 } }] });
    return result({ data: [] });
  } });
  const good = await chat.history();
  assert.equal(good.messages.length, 1); assert.equal(good.stale, undefined);
  up = false; now += 5_000;
  const stale = await chat.history();
  assert.equal(stale.stale, true, 'stale copy marked');
  assert.deepEqual(stale.messages, good.messages, 'transcript not blanked');
  now += 11 * 60_000;
  await assert.rejects(chat.history(), /fetch failed/, 'too old a copy is not served');
  up = true;
  assert.equal((await chat.history()).stale, undefined, 'fresh again after recovery');
});
test('очередь входящих сливается в одну накапливаемую ленту, а не в отдельные элементы', async () => {
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    const route = args[2];
    if (route.includes('type=user')) return result({ data: [] });
    if (route.includes('type=assistant')) return result({ data: [] });
    return result({ data: [
      { id: 'msg_chat_p1', type: 'user', payload: { text: 'первое', metadata }, time: { created: 4 } },
      { id: 'msg_chat_p2', type: 'user', payload: { text: 'второе', metadata }, time: { created: 5 } },
      { id: 'msg_chat_p3', type: 'user', payload: { text: 'третье', metadata }, time: { created: 6 } },
    ] });
  } });
  const history = await chat.history();
  assert.equal(history.messages.length, 1, 'три входящих — один элемент ленты');
  assert.equal(history.pending, 1, 'в очереди всегда ≤1');
  const message = history.messages[0];
  assert.equal(message.status, 'queued');
  assert.equal(message.text, 'первое\n\nвторое\n\nтретье', 'тексты накапливаются в одном элементе');
  assert.equal(message.batch, 3);
  assert.deepEqual(message.parts.map(part => part.text), ['первое', 'второе', 'третье'], 'состав ленты сохранён по частям');
});
test('send uses steering and stable id with no new session or shell interpolation', async () => {
  const text = 'Привет $(not-a-command)';
  const chat = createOpenCodeChat({ sessionId, run: async (command, args) => {
    assert.equal(command, 'opencode'); assert.equal(args[2], '/api/session/ses_test/prompt');
    const payload = JSON.parse(args[4]);
    assert.equal(payload.id, id); assert.equal(payload.text, text); assert.equal(payload.delivery, 'steer'); assert.equal(payload.resume, true);
    return result({ data: { id, payload, time: { created: 2 } } });
  } });
  assert.equal((await chat.send({ request_id, text })).id, id);
});
test('ambiguous admission recovers pending or delivered without duplicate send', async () => {
  for (const delivered of [false, true]) {
    let posts = 0;
    const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
      if (args[1] === 'post') { posts++; throw new Error('timeout'); }
      if (args[2].endsWith('/inbox')) return result({ data: delivered ? [] : [{ id, payload: { text: 'Привет', metadata }, time: { created: 2 } }] });
      return result({ data: { id, text: 'Привет', metadata, time: { created: 2 } } });
    } });
    const message = await chat.send({ request_id, text: 'Привет' });
    assert.equal(message.status, delivered ? 'delivered' : 'queued'); assert.equal(posts, 1);
  }
});
test('same id with different content is a conflict', async () => {
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    if (args[1] === 'post') throw new Error('conflict');
    return result({ data: [{ id, payload: { text: 'Старый текст', metadata }, time: { created: 2 } }] });
  } });
  await assert.rejects(chat.send({ request_id, text: 'Новый текст' }), error => error.status === 409);
});
test('история: списки сообщений stale-while-revalidate, статусы свежие; смена активности и send ждут свежие списки', async () => {
  let version = 1, running = false, lists = 0;
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => {
    const route = args[2];
    if (args[1] === 'post') return result({ data: { id: 'msg_chat_22222222222242228222222222222222', payload: { text: 'x', metadata }, time: { created: 9 } } });
    if (route.includes('type=user')) { lists++; return result({ data: [{ id: `msg_chat_q${version}`, type: 'user', metadata, text: `Вопрос ${version}`, time: { created: version } }], cursor: {} }); }
    if (route.includes('type=assistant')) return result({ data: [], cursor: {} });
    if (route === '/api/session/active') return result({ data: running ? { [sessionId]: { type: 'running' } } : {} });
    return result({ data: [] });
  } });
  const now = Date.now; let clock = now();
  Date.now = () => clock;
  try {
    assert.equal((await chat.history()).messages[0].text, 'Вопрос 1');
    version = 2; clock += 3000;
    assert.equal((await chat.history()).messages[0].text, 'Вопрос 1', 'TTL истёк, активность та же — отдаётся прошлый список');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await chat.history()).messages[0].text, 'Вопрос 2', 'фоновое обновление сбросило кэш');
    version = 3; running = true; clock += 3000;
    const busy = await chat.history();
    assert.equal(busy.activity, 'running'); assert.equal(busy.messages[0].text, 'Вопрос 3', 'смена активности — список ждётся');
    version = 4; clock += 3000;
    await chat.history(); await new Promise(resolve => setImmediate(resolve));
    const before = lists; version = 5;
    await chat.send({ request_id: '22222222-2222-4222-8222-222222222222', text: 'x' });
    assert.equal((await chat.history()).messages[0].text, 'Вопрос 5', 'после send кэш сброшен и список ждётся');
    assert.ok(lists > before);
  } finally { Date.now = now; }
});
test('slow OpenCode: a poll returns the last good transcript within 1.5 s; /api/session/active is shared by sessions', async () => {
  let slow = false, active = 0;
  const run = async (_, args) => {
    if (args[2] === '/api/session/active') { active++; return result({ data: {} }); }
    if (slow) await new Promise(resolve => setTimeout(resolve, 2500));
    return result({ data: [] });
  };
  const chat = createOpenCodeChat({ sessionId, run });
  const other = createOpenCodeChat({ sessionId: 'ses_other', run });
  await Promise.all([chat.history(), other.history()]);
  assert.equal(active, 1);
  await new Promise(resolve => setTimeout(resolve, 2600));
  slow = true;
  const started = Date.now();
  const history = await chat.history({ fast: true });
  assert.ok(Date.now() - started < 2000);
  assert.equal(history.stale, true);
  await new Promise(resolve => setTimeout(resolve, 1200));
});
test('after a restart the first poll is served from the disk copy; with no copy a cold poll answers "loading" fast', async () => {
  let slow = false;
  const run = async (_, args) => {
    if (slow) await new Promise(resolve => setTimeout(resolve, 2500));
    if (args[2] === '/api/session/ses_disk/message?limit=60&order=desc&type=user') return result({ data: [{ id, text: 'Привет', metadata, time: { created: 1 } }] });
    return result({ data: [] });
  };
  await createOpenCodeChat({ sessionId: 'ses_disk', run }).history();
  const copy = path.join(TEST_ROOT, 'oc-history-cache', 'ses_disk.json');
  for (let i = 0; i < 50 && !fs.existsSync(copy); i++) await new Promise(resolve => setTimeout(resolve, 50));
  slow = true;
  let started = Date.now();
  const restored = await createOpenCodeChat({ sessionId: 'ses_disk', run }).history({ fast: true });
  assert.ok(Date.now() - started < 2000);
  assert.equal(restored.stale, true); assert.equal(restored.messages[0].text, 'Привет');
  started = Date.now();
  const cold = await createOpenCodeChat({ sessionId: 'ses_cold', run }).history({ fast: true });
  assert.ok(Date.now() - started < 2000);
  assert.equal(cold.loading, true); assert.deepEqual(cold.messages, []);
  await new Promise(resolve => setTimeout(resolve, 1200));
});
test('fast poll: a copy younger than 10 min (also a disk copy from a previous process) is served at once, no 1.5 s wait', async () => {
  const run = async () => { await new Promise(resolve => setTimeout(resolve, 2500)); return result({ data: [] }); };
  const dir = path.join(TEST_ROOT, 'oc-history-cache');
  fs.mkdirSync(dir, { recursive: true });
  const value = { connected: true, messages: [{ id: 'msg_x', role: 'user', text: 'С диска', created: 1 }], pending: 0, permissions: null, forms: null, activity: 'idle', history_limited: false };
  fs.writeFileSync(path.join(dir, 'ses_gen.json'), JSON.stringify({ at: Date.now() - 5 * 60_000, value, generation: 7 }));
  const started = Date.now();
  const history = await createOpenCodeChat({ sessionId: 'ses_gen', run }).history({ fast: true });
  assert.ok(Date.now() - started < 300, 'копия 5 мин с чужим generation — без ожидания HISTORY_WAIT_MS');
  assert.equal(history.stale, true); assert.equal(history.messages[0].text, 'С диска');
  await new Promise(resolve => setTimeout(resolve, 2600));
});

test('stop uses the V2 interrupt of the fixed session; nothing running is 409 (P0 28.12)', async () => {
  const posts = []; let interrupted = true;
  const chat = createOpenCodeChat({ sessionId, run: async (_, args) => { posts.push(args.slice(1, 3)); return result({ data: { interrupted } }); } });
  assert.deepEqual(await chat.stop(), { stopped: true });
  assert.deepEqual(posts, [['post', '/api/session/ses_test/interrupt']]);
  interrupted = false;
  await assert.rejects(chat.stop(), error => error.status === 409);
});

test('idle watch interrupts a running OpenCode turn only after idleMs without any output change (P0 28.12)', async () => {
  const calls = [], events = [];
  let content = [{ type: 'text', text: 'a' }];
  const run = async (_, args) => {
    calls.push(args.slice(1, 3).join(' '));
    if (args[2] === '/api/session/active') return result({ data: { ses_busy: { type: 'running' }, ses_idle: { type: 'idle' } } });
    if (args[2].startsWith('/api/session/ses_busy/message')) return result({ data: [{ id: 'msg_a', time: { created: 1 }, content }] });
    if (args[2] === '/api/session/ses_busy/interrupt') return result({ data: { interrupted: true } });
    throw new Error('unexpected ' + args[2]);
  };
  const watch = startOpenCodeIdleWatch({ run, idleMs: 30 * 60_000, intervalMs: 3_600_000, log: event => events.push(event) });
  try {
    const min = 60_000;
    await watch.tick(0);
    await watch.tick(20 * min);
    content = [{ type: 'text', text: 'ab' }];          // output at 25 min resets the clock
    await watch.tick(25 * min);
    await watch.tick(50 * min);
    assert.equal(calls.filter(call => call.endsWith('/interrupt')).length, 0);
    assert.ok(!calls.some(call => call.includes('ses_idle')), 'idle sessions are not read');
    await watch.tick(56 * min);
    assert.deepEqual(calls.filter(call => call.endsWith('/interrupt')), ['post /api/session/ses_busy/interrupt']);
    assert.equal(events[0].event, 'oc_idle_interrupt');
    assert.equal(events[0].interrupted, true);
  } finally { watch.stop(); }
  assert.equal(startOpenCodeIdleWatch({ run, idleMs: 0 }), null);
});
