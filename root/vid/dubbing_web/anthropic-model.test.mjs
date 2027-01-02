import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createChatSessions } from './chat-sessions.mjs';

const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
const CATALOG = [
  { id: 'gpt-x', providerID: 'openai', name: 'GPT X', enabled: true, status: 'active', variants: [{ id: 'low' }] },
  { id: 'free-y', providerID: 'opencode', name: 'Free Y', enabled: true, status: 'active', variants: [] },
];

function fakeOpenCode() {
  const sessions = {}; let n = 0;
  const session = id => (sessions[id] ??= { model: { id: 'free-y', providerID: 'opencode', variant: 'default' }, items: [] });
  const run = async (_, args) => {
    const [, method, route] = args;
    const data = args[4] ? JSON.parse(args[4]) : undefined;
    const wrap = value => ({ stdout: JSON.stringify({ data: value }) });
    if (route === '/api/model') return wrap(CATALOG);
    if (route === '/api/session/active') return wrap({});
    const m = /^\/api\/session\/([^/?]+)(.*)$/.exec(route);
    if (!m) return wrap([]);
    const [, id, rest] = m; const s = session(id);
    if (method === 'post' && rest === '/model') { s.model = data.model; return wrap({}); }
    if (method === 'post' && rest === '/prompt') {
      const created = 1000 + (++n) * 10;
      s.items.push({ id: data.id, type: 'user', text: data.text, metadata: data.metadata, time: { created } });
      s.items.push({ id: `msg_a${n}`, type: 'assistant', content: [{ type: 'text', text: `OC ответ ${n}` }], time: { created: created + 1, completed: created + 2 } });
      return wrap({ id: data.id, payload: { text: data.text, metadata: data.metadata }, time: { created } });
    }
    if (method === 'post' && rest === '/synthetic') return wrap({ id: data.id, type: 'synthetic' });
    if (method === 'get' && rest.startsWith('/message?')) { const type = /type=(\w+)/.exec(rest)?.[1]; return wrap(s.items.filter(x => x.type === type).reverse()); }
    if (method === 'get' && rest === '') return wrap({ id, title: 'Агент', model: s.model });
    return wrap([]);
  };
  return { run, session };
}
function fakeClaude({ loggedIn = true } = {}) {
  const calls = [];
  const spawnImpl = (binary, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const out = (stdout, code = 0) => setImmediate(() => { child.stdout.emit('data', Buffer.from(stdout)); child.emit('close', code); });
    child.kill = () => setImmediate(() => child.emit('close', null));
    const call = { args, input: '' };
    child.stdin = { on() {}, end() {}, write(text) { call.input = text; out(JSON.stringify({ type: 'result', is_error: false, result: 'Ответ Claude' })); return true; } };
    if (args[0] === 'auth') out(JSON.stringify({ loggedIn, authMethod: 'claude.ai' }));
    else calls.push(call);
    return child;
  };
  return { spawnImpl, calls };
}
async function setup(t, { loggedIn = true } = {}) {
  const dir = await temp('anthropic-model-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  await writeFile(file, JSON.stringify([{ id: 'ses_agent_a', title: 'А', kind: 'agent', isAgentMain: true, app_managed: true }, { id: 'ses_chat_c', title: 'Чат', kind: 'chat' }]));
  const oc = fakeOpenCode(); const claude = fakeClaude({ loggedIn });
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run: oc.run, since: 100, claude: { spawnImpl: claude.spawnImpl, dataDir: path.join(dir, 'claude') } });
  return { chats, oc, claude };
}
const waitIdle = async chat => { for (let i = 0; i < 400 && (await chat.history()).activity !== 'idle'; i++) await new Promise(r => setTimeout(r, 5)); };

test('Anthropic subscription is an entry of the chat model list; choosing it and back switches the engine, history intact', async t => {
  const { chats, oc, claude } = await setup(t);
  const id = 'ses_agent_a';
  let models = await chats.resolve(id).models();
  assert.deepEqual(models.current, { id: 'free-y', providerID: 'opencode' });
  const entry = models.models.find(m => m.providerID === 'anthropic');
  assert.ok(entry && entry.id === 'claude-code' && !entry.unavailable, 'listed while logged in');
  assert.deepEqual(models.models.filter(m => m.providerID !== 'anthropic').map(m => m.id), ['gpt-x', 'free-y'], 'OpenCode/OpenAI entries unchanged');

  await chats.resolve(id).send({ request_id: randomUUID(), text: 'до переключения', files: [] });
  const before = (await chats.resolve(id).history()).messages.map(m => m.id);

  models = await chats.resolve(id).switchModel({ id: 'claude-code', providerID: 'anthropic' });
  assert.equal(chats.engineOf(id), 'claude');
  assert.deepEqual([models.current, models.engine], [{ id: 'claude-code', providerID: 'anthropic' }, 'claude']);
  assert.ok(models.models.some(m => m.id === 'gpt-x'), 'OpenCode models stay selectable to go back');
  assert.equal(chats.list().find(s => s.id === id).engine, 'claude', 'session list shows the engine');
  const afterSwitch = (await chats.resolve(id).history()).messages.map(m => m.id);
  for (const mid of before) assert.ok(afterSwitch.includes(mid), 'history kept: ' + mid);

  await chats.resolve(id).send({ request_id: randomUUID(), text: 'вопрос к Claude', files: [] });
  await waitIdle(chats.resolve(id));
  assert.equal(claude.calls.length, 1);
  assert.match(claude.calls[0].input, /до переключения/, 'Claude gets the earlier conversation');

  models = await chats.resolve(id).switchModel({ id: 'gpt-x', providerID: 'openai', variant: 'low' });
  assert.equal(chats.engineOf(id), 'opencode');
  assert.deepEqual(models.current, { id: 'gpt-x', providerID: 'openai', variant: 'low' });
  assert.equal(oc.session(id).model.id, 'gpt-x');
  assert.equal(models.engine, undefined);
  const back = (await chats.resolve(id).history()).messages.map(m => m.text);
  for (const text of ['до переключения', 'вопрос к Claude', 'Ответ Claude']) assert.equal(back.filter(x => x === text).length, 1, text);

  // Ordinary OpenCode switches keep working and never touch the engine.
  models = await chats.resolve(id).switchModel({ id: 'free-y', providerID: 'opencode' });
  assert.deepEqual([chats.engineOf(id), models.current.id], ['opencode', 'free-y']);
});

test('fail-closed: no Claude login -> not offered and the switch is refused (409); bad IDs 400; plain chats unchanged', async t => {
  const { chats } = await setup(t, { loggedIn: false });
  const id = 'ses_agent_a';
  const models = await chats.resolve(id).models();
  assert.ok(!models.models.some(m => m.providerID === 'anthropic'));
  await assert.rejects(chats.resolve(id).switchModel({ id: 'claude-code', providerID: 'anthropic' }), e => e.status === 409);
  assert.equal(chats.engineOf(id), 'opencode');
  await assert.rejects(chats.resolve(id).switchModel({ id: 'claude-3-other', providerID: 'anthropic' }), e => e.status === 400);
  await assert.rejects(chats.resolve(id).switchModel({ id: 'claude-code', providerID: 'anthropic', variant: 'max' }), e => e.status === 400);
  await assert.rejects(chats.resolve(id).switchModel({ id: 'nope', providerID: 'openai' }), e => e.status === 400);

  const chat = await chats.resolve('ses_chat_c').models();
  assert.ok(!chat.models.some(m => m.providerID === 'anthropic'), 'plain chats have no second engine');
});
