import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClaudeRunner, createClaudeChat, checkClaudeFiles } from './claude-chat.mjs';
import { createToolsFlag } from './claude-tools.mjs';
import { createChatSessions } from './chat-sessions.mjs';

const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
const UUID = '66666666-6666-4666-8666-666666666666';
const until = async fn => { for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 5)); } throw new Error('timeout'); };
function fakeClaude() {
  const calls = [];
  const spawnImpl = (binary, args) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const call = { args, input: '' };
    child.kill = () => setImmediate(() => child.emit('close', null));
    child.stdin = { on() {}, end() {}, write(text) { call.input = text; setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: 'Вижу вложения' }))); child.emit('close', 0); }); return true; } };
    if (args[0] === 'auth') setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }))); child.emit('close', 0); });
    else calls.push(call);
    return child;
  };
  return { spawnImpl, calls };
}
const png = { id: 'f'.repeat(32), name: 'cat.png', mime: 'image/png', previewMime: 'image/png', size: 1234, sha256: 'x', path: '/opt/noa/chat_uploads/' + 'f'.repeat(32) + '/content.png' };
const txt = { id: 'e'.repeat(32), name: 'notes.txt', mime: 'text/plain', size: 20, sha256: 'y', path: '/opt/noa/chat_uploads/' + 'e'.repeat(32) + '/content.txt' };

test('Claude bridge: attachments are queued with the message, paths reach the CLI input for Read, the chat shows files like OpenCode; retries are not doubled', async t => {
  const dir = await temp('claude-att-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = fakeClaude();
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Т', claudeSessionId: UUID, tools: { directory: '/opt/noa', rules: '' } }) });
  const chat = createClaudeChat({ sessionId: 'ses_agent_x', runner, openCode: null, tools: () => true });
  const request_id = randomUUID();
  await chat.validateFiles([png, txt]);
  const sent = await chat.send({ request_id, text: 'Что на картинке и в заметке?', files: [png, txt] });
  assert.deepEqual(sent.files.map(f => [f.name, f.mime]), [['cat.png', 'image/png'], ['notes.txt', 'text/plain']]);
  assert.ok(!JSON.stringify(sent).includes('/opt/noa/chat_uploads'), 'server paths never go to the browser');
  const call = await until(() => fake.calls[0]);
  assert.match(call.input, /Что на картинке и в заметке\?/);
  assert.match(call.input, /инструментом Read/);
  assert.ok(call.input.includes(png.path) && call.input.includes(txt.path), 'absolute paths for Read');
  await until(async () => (await chat.history()).activity === 'idle');
  const history = await chat.history();
  const user = history.messages.find(m => m.id === sent.id);
  assert.deepEqual(user.files, [{ id: png.id, name: 'cat.png', mime: 'image/png', size: 1234, previewMime: 'image/png' }, { id: txt.id, name: 'notes.txt', mime: 'text/plain', size: 20 }]);
  assert.equal(user.text, 'Что на картинке и в заметке?', 'the chat shows the user text, not the path block');
  // Same request_id + same files = the same message (no second turn); different files = 409.
  const again = await chat.send({ request_id, text: 'Что на картинке и в заметке?', files: [png, txt] });
  assert.equal(again.id, sent.id);
  assert.equal(history.messages.filter(m => m.id === sent.id).length, 1);
  await assert.rejects(chat.send({ request_id, text: 'Что на картинке и в заметке?', files: [png] }), e => e.status === 409);
  assert.equal(fake.calls.length, 1, 'never a second turn for a retry');
  // Files only, no text.
  const only = await chat.send({ request_id: randomUUID(), text: '', files: [txt] });
  assert.equal(only.files.length, 1);
  await until(async () => fake.calls.length === 2 && (await chat.history()).activity === 'idle');
  assert.match(fake.calls[1].input, /\(без текста\)/);
  await new Promise(r => setTimeout(r, 50));
});

test('fail-closed checks: no tools -> 400 with a reason; same limits as OpenCode', async () => {
  assert.throws(() => checkClaudeFiles([txt], { tools: false }), e => e.status === 400 && /инструмент/.test(e.message));
  assert.doesNotThrow(() => checkClaudeFiles([], { tools: false }), 'text-only messages unaffected');
  assert.doesNotThrow(() => checkClaudeFiles([{ ...png, size: 21 * 1024 * 1024 }], { tools: true }));
  assert.throws(() => checkClaudeFiles([{ ...png, size: 101 * 1024 * 1024 }], { tools: true }), e => e.status === 400);
  assert.doesNotThrow(() => checkClaudeFiles([{ ...png, mime: 'image/bmp', previewMime: 'image/bmp' }], { tools: true }), 'any type goes by path');
  assert.doesNotThrow(() => checkClaudeFiles([{ ...txt, name: 'book.fb2.zip', mime: 'application/zip' }], { tools: true }));
  assert.throws(() => checkClaudeFiles(Array(6).fill(txt), { tools: true }), e => e.status === 400);
});

test('chat sessions: the Anthropic entry accepts images/files only for agents with tools; send through resolve() works end to end', async t => {
  const dir = await temp('claude-att-cs-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  await writeFile(file, JSON.stringify([{ id: 'ses_agent_a', title: 'А', kind: 'agent', isAgentMain: true, engine: 'claude', claude_session_id: UUID }, { id: 'ses_agent_b', title: 'Б', kind: 'agent', isAgentMain: true, engine: 'claude', claude_session_id: UUID.replace(/6/g, '7') }]));
  const run = async (_, args) => {
    const wrap = v => ({ stdout: JSON.stringify({ data: v }) });
    if (args[2] === '/api/session/ses_agent_a' || args[2] === '/api/session/ses_agent_b') return wrap({ id: args[2].split('/')[3], location: { directory: '/opt/noa' }, model: { id: 'm', providerID: 'opencode' } });
    if (args[2] === '/api/model') return wrap([]);
    return wrap([]);
  };
  const fake = fakeClaude();
  const toolsFlag = createToolsFlag({ file: path.join(dir, 'tools.json'), env: {} });
  await toolsFlag.update(() => ({ enabled: true, agents: { ses_agent_a: { state: 'enabled' } } }));
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, toolsFlag, claude: { spawnImpl: fake.spawnImpl, dataDir: path.join(dir, 'claude') } });
  const entry = async id => (await chats.resolve(id).models()).models.find(m => m.providerID === 'anthropic');
  assert.deepEqual((await entry('ses_agent_a')).input, ['text', 'image']);
  assert.deepEqual((await entry('ses_agent_b')).input, ['text'], 'no tools -> text only');
  await assert.rejects(chats.resolve('ses_agent_b').validateFiles([txt]), e => e.status === 400);
  const sent = await chats.resolve('ses_agent_a').send({ request_id: randomUUID(), text: 'Прочитай', files: [txt] });
  assert.equal(sent.files[0].name, 'notes.txt');
  const call = await until(() => fake.calls.find(c => c.args.includes('-p')));
  assert.ok(call.input.includes(txt.path));
  await until(async () => (await chats.claude.history('ses_agent_a')).activity === 'idle');
  const view = await chats.resolve('ses_agent_a').history();
  assert.deepEqual(view.messages.find(m => m.id === sent.id).files.map(f => f.name), ['notes.txt'], 'shown with files in the agent view');
  assert.equal((await chats.resolve('ses_agent_a').capabilities()).image_input, true);
  await new Promise(r => setTimeout(r, 50));
});
