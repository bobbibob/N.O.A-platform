import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClaudeStream } from './claude-stream.mjs';
import { createClaudeRunner, STREAM_FLAGS } from './claude-chat.mjs';

const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
const UUID = '77777777-7777-4777-8777-777777777777';
const until = async fn => { for (let i = 0; i < 600; i++) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 5)); } throw new Error('timeout'); };
const ev = event => JSON.stringify(event) + '\n';
const delta = text => ev({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const textStart = ev({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
const toolStart = name => ev({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name, input: {} } } });
// A realistic turn: text, a tool call, more text, then the final result (its text = the last block only).
const TURN = [
  ev({ type: 'system', subtype: 'init', session_id: UUID, tools: ['Bash'] }),
  ev({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } }),
  textStart, delta('Сейчас '), delta('проверю '), delta('сервер.'),
  ev({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }),
  toolStart('Bash'),
  ev({ type: 'assistant', message: { content: [{ type: 'text', text: 'Сейчас проверю сервер.' }, { type: 'tool_use', name: 'Bash', input: { command: 'secret-looking input' } }] } }),
  ev({ type: 'user', message: { content: [{ type: 'tool_result', content: 'private output' }] } }),
  textStart, delta('Готово: '), delta('сервер '), delta('работает.'),
  ev({ type: 'result', subtype: 'success', is_error: false, result: 'Готово: сервер работает.', session_id: UUID }),
];

test('stream-json parser: deltas in order with a blank line between text blocks, tools by name only, result, any chunking', () => {
  const whole = TURN.join('');
  for (const size of [1, 7, 64, whole.length]) {
    const deltas = [], tools = [];
    const s = createClaudeStream({ onDelta: d => deltas.push(d), onTool: n => tools.push(n) });
    for (let i = 0; i < whole.length; i += size) s.push(whole.slice(i, i + size));
    s.end();
    assert.equal(deltas.join(''), 'Сейчас проверю сервер.\n\nГотово: сервер работает.', `chunk size ${size}`);
    assert.equal(s.text, deltas.join(''), 'stored text = concatenation of the deltas');
    assert.deepEqual(tools, ['Bash']);
    assert.equal(s.result.result, 'Готово: сервер работает.');
    assert.ok(!deltas.join('').includes('secret-looking') && !deltas.join('').includes('private output'), 'tool inputs/outputs never reach the text');
  }
  // Malformed lines are skipped; a cut-off stream has no result.
  const cut = createClaudeStream();
  cut.push('{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"text"}}}\nnot json\n' + delta('часть').trim());
  cut.end();
  assert.deepEqual([cut.text, cut.result, cut.stats.malformed], ['часть', null, 1]);
  // Without partial messages (older CLI): complete assistant blocks are used, still one message.
  const plain = createClaudeStream();
  plain.push(ev({ type: 'assistant', message: { content: [{ type: 'text', text: 'Первый.' }, { type: 'tool_use', name: 'Read' }] } }) + ev({ type: 'assistant', message: { content: [{ type: 'text', text: 'Второй.' }] } }));
  assert.equal(plain.text, 'Первый.\n\nВторой.');
});

test('stream-json parser: mcp__web__send_message input (to_id) is captured once streamed, no other tool ever is', () => {
  const inputDelta = (index, partial_json) => ev({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } } });
  const blockStart = (index, name) => ev({ type: 'stream_event', event: { type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'toolu_x', name } } });
  const blockStop = index => ev({ type: 'stream_event', event: { type: 'content_block_stop', index } });
  const json = JSON.stringify({ to_id: 'ses_marina', text: 'привет' });
  const lines = [
    blockStart(0, 'mcp__web__send_message'),
    inputDelta(0, json.slice(0, 5)), inputDelta(0, json.slice(5, 12)), inputDelta(0, json.slice(12)),
    blockStop(0),
    blockStart(1, 'Bash'),
    inputDelta(1, '{"command":"secret"}'),
    blockStop(1),
  ];
  const tools = [], inputs = [];
  const s = createClaudeStream({ onTool: n => tools.push(n), onToolInput: (n, i) => inputs.push([n, i]) });
  for (const l of lines) s.push(l);
  s.end();
  assert.deepEqual(tools, ['mcp__web__send_message', 'Bash']);
  assert.equal(inputs.length, 1, 'only the whitelisted tool ever surfaces its input');
  assert.deepEqual(inputs[0], ['mcp__web__send_message', { to_id: 'ses_marina', text: 'привет' }]);
});

// Fake CLI that writes the turn line by line with small pauses (like the real one) and records its args.
function streamingClaude(lines = TURN, { hold = false } = {}) {
  const calls = [];
  const spawnImpl = (binary, args) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const call = { args, input: '' }; let closed = false;
    const close = code => { if (!closed) { closed = true; child.emit('close', code); } };
    child.kill = () => setImmediate(() => close(null));
    child.stdin = { on() {}, end() {}, write(line) {
      call.input = JSON.parse(line).message.content;
      (async () => {
        for (const [i, line] of lines.entries()) { if (closed) return; child.stdout.emit('data', Buffer.from(line)); await new Promise(r => setTimeout(r, 3)); if (hold && i === 6) return; }
        close(0);
      })();
      return true;
    } };
    calls.push(call); return child;
  };
  return { spawnImpl, calls };
}
function recordingBus() {
  const events = [];
  return { events, publish: (session, event, data) => events.push({ session, event, data, at: Date.now() }), publishStatus: (session, state, label, detail) => events.push({ session, event: 'status', data: { state, label, detail } }) };
}

test('Claude turn streams like OpenCode: ≥5 text deltas under the final message ID, stored answer = concatenation, statuses and refresh', async t => {
  const dir = await temp('claude-stream-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = streamingClaude(); const bus = recordingBus();
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Т', claudeSessionId: UUID }) });
  runner.setEvents(bus);
  await runner.enqueue('ses_agent_s', { messageId: 'msg_chat_1', text: 'Проверь сервер' });
  await until(async () => (await runner.history('ses_agent_s')).activity === 'idle' && bus.events.some(e => e.event === 'refresh'));
  const args = fake.calls[0].args;
  for (const flag of STREAM_FLAGS) assert.ok(args.includes(flag), flag);
  assert.ok(!args.includes('json') || args[args.indexOf('--output-format') + 1] === 'stream-json');
  const texts = bus.events.filter(e => e.event === 'text');
  assert.ok(texts.length >= 5, `deltas: ${texts.length}`);
  assert.ok(texts.every(e => e.session === 'ses_agent_s' && /^msg_claude_[a-f0-9]{32}$/.test(e.data.message)));
  assert.equal(new Set(texts.map(e => e.data.message)).size, 1, 'one message for the whole turn');
  const history = await runner.history('ses_agent_s');
  const answers = history.messages.filter(m => m.role === 'assistant');
  assert.equal(answers.length, 1, 'no duplicate');
  assert.equal(answers[0].id, texts[0].data.message, 'the stored message has the streamed ID');
  assert.equal(answers[0].text, texts.map(e => e.data.delta).join(''), 'stored text = streamed text');
  const statuses = bus.events.filter(e => e.event === 'status').map(e => e.data.state + ':' + e.data.label);
  assert.ok(statuses.includes('running:Начинает работу…') && statuses.includes('running:Пишет ответ…') && statuses.includes('running:Выполняет команду'), statuses.join(' | '));
  assert.equal(statuses.at(-1), 'idle:Готово');
  assert.ok(bus.events.findIndex(e => e.event === 'refresh') > bus.events.findLastIndex(e => e.event === 'text'), 'clients reload after the last delta');
  await new Promise(r => setTimeout(r, 50));
});

test('stop mid-answer keeps the text already shown, under the same ID, marked as interrupted', async t => {
  const dir = await temp('claude-stream-stop-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = streamingClaude(TURN, { hold: true }); const bus = recordingBus();
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Т', claudeSessionId: UUID }) });
  runner.setEvents(bus);
  await runner.enqueue('ses_agent_s', { messageId: 'msg_chat_1', text: 'Проверь' });
  await until(() => bus.events.filter(e => e.event === 'text').length >= 3);
  await runner.stop('ses_agent_s');
  await until(async () => (await runner.history('ses_agent_s')).activity === 'idle');
  const answers = (await runner.history('ses_agent_s')).messages.filter(m => m.role === 'assistant');
  assert.equal(answers.length, 1);
  assert.equal(answers[0].id, bus.events.find(e => e.event === 'text').data.message);
  assert.equal(answers[0].text, 'Сейчас проверю сервер.', 'stop is silent: no service note');
  assert.ok(!(await runner.history('ses_agent_s')).messages.some(m => /остановлен пользователем|прерван пользователем/.test(m.text)));
  await new Promise(r => setTimeout(r, 50));
});

test('typing indicator: "Пишет агенту" detail shows the resolved recipient name, not the raw id', async t => {
  const dir = await temp('claude-stream-sendmsg-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const inputDelta = (index, partial_json) => ev({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } } });
  const blockStart = (index, name) => ev({ type: 'stream_event', event: { type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'toolu_x', name } } });
  const blockStop = index => ev({ type: 'stream_event', event: { type: 'content_block_stop', index } });
  const json = JSON.stringify({ to_id: 'ses_marina', text: 'привет' });
  const lines = [
    ev({ type: 'system', subtype: 'init', session_id: UUID, tools: ['mcp__web__send_message'] }),
    textStart, delta('Пишу связному.'),
    ev({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }),
    blockStart(1, 'mcp__web__send_message'), inputDelta(1, json), blockStop(1),
    ev({ type: 'result', subtype: 'success', is_error: false, result: 'Пишу связному.', session_id: UUID }),
  ];
  const fake = streamingClaude(lines); const bus = recordingBus();
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Т', claudeSessionId: UUID }), agentName: toId => (toId === 'ses_marina' ? 'связной' : null) });
  runner.setEvents(bus);
  await runner.enqueue('ses_agent_s', { messageId: 'msg_chat_1', text: 'Напиши связному' });
  await until(async () => (await runner.history('ses_agent_s')).activity === 'idle');
  const statuses = bus.events.filter(e => e.event === 'status').map(e => e.data);
  assert.ok(statuses.some(s => s.label === 'Пишет агенту' && s.detail === 'связной'), JSON.stringify(statuses));
  assert.ok(!statuses.some(s => s.detail === 'ses_marina'), 'the raw id must not leak once a name is resolved');
  await new Promise(r => setTimeout(r, 50));
});

test('no bus connected (tests, early start): the turn still completes; old json-style output still parsed', async t => {
  const dir = await temp('claude-stream-nobus-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = streamingClaude([JSON.stringify({ type: 'result', is_error: false, result: 'Ответ без дельт' })]);
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Т', claudeSessionId: UUID }) });
  await runner.enqueue('ses_agent_s', { messageId: 'msg_chat_1', text: 'x' });
  await until(async () => (await runner.history('ses_agent_s')).messages.some(m => m.role === 'assistant'));
  assert.equal((await runner.history('ses_agent_s')).messages.find(m => m.role === 'assistant').text, 'Ответ без дельт');
  await new Promise(r => setTimeout(r, 50));
});
