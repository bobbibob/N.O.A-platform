import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAllowAll } from './allow-all.mjs';
import { createClaudeRunner } from './claude-chat.mjs';
import { createToolsFlag } from './claude-tools.mjs';
import { createChatSessions } from './chat-sessions.mjs';

const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
const UUID = '55555555-5555-4555-8555-555555555555';
const until = async fn => { for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 5)); } throw new Error('timeout'); };
function heldClaude() {
  const calls = [];
  const spawnImpl = (binary, args) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const call = { args, answer: text => setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: text }))); child.emit('close', 0); }) };
    child.kill = () => setImmediate(() => child.emit('close', null)); child.stdin = { on() {}, end() {}, write() { return true; } };
    calls.push(call); return child;
  };
  return { spawnImpl, calls };
}

test('allow-all switch: on sets OpenCode permission allow + Claude approval auto; off restores the exact previous state', async t => {
  const dir = await temp('allow-all-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const files = { toolsFile: path.join(dir, 'tools.json'), opencodeConfig: path.join(dir, 'opencode.json'), stateFile: path.join(dir, 'state.json'), claudeSettings: path.join(dir, 'claude-settings.json') };
  await writeFile(files.claudeSettings, JSON.stringify({ autoUpdatesChannel: 'stable', theme: 'dark' }));
  await writeFile(files.opencodeConfig, JSON.stringify({ mcp: { servers: { x: { type: 'remote', url: 'https://example.invalid/mcp' } } } }));
  await writeFile(files.toolsFile, JSON.stringify({ enabled: true, agents: { ses_a1234: { state: 'enabled' } } }));
  const sw = createAllowAll(files);
  assert.deepEqual(await sw.status(), { claude_approval: 'ask', opencode_permission: null, claude_settings_allow: null, on: false, since: null });
  const on = await sw.on();
  assert.deepEqual([on.claude_approval, on.opencode_permission, on.on], ['auto', 'allow', true]);
  assert.ok(on.claude_settings_allow.includes('Bash') && on.claude_settings_allow.includes('Write'));
  assert.equal(JSON.parse(await readFile(files.claudeSettings, 'utf8')).theme, 'dark', 'other Claude settings kept');
  const oc = JSON.parse(await readFile(files.opencodeConfig, 'utf8'));
  assert.deepEqual(oc.mcp, { servers: { x: { type: 'remote', url: 'https://example.invalid/mcp' } } }, 'other config untouched');
  assert.equal(JSON.parse(await readFile(files.toolsFile, 'utf8')).agents.ses_a1234.state, 'enabled', 'per-agent tools flags untouched');
  await sw.on();   // idempotent: the remembered previous state is not overwritten
  const off = await sw.off();
  assert.deepEqual([off.claude_approval, off.opencode_permission, off.on], ['ask', null, false]);
  assert.ok(!Object.hasOwn(JSON.parse(await readFile(files.opencodeConfig, 'utf8')), 'permission'), 'absent before -> absent after');
  assert.ok(!Object.hasOwn(JSON.parse(await readFile(files.toolsFile, 'utf8')), 'approval'));
  assert.deepEqual(JSON.parse(await readFile(files.claudeSettings, 'utf8')), { autoUpdatesChannel: 'stable', theme: 'dark' }, 'Claude settings back exactly');
  // Already allowed by someone else before the switch: "previous" is taken from the backup made before that.
  const backup = path.join(dir, 'claude-settings.bak'); await writeFile(backup, JSON.stringify({ autoUpdatesChannel: 'stable' }));
  await writeFile(files.claudeSettings, JSON.stringify({ autoUpdatesChannel: 'stable', theme: 'dark', permissions: { allow: ['Bash'] } }));
  await rm(files.stateFile);
  await sw.on({ claudePreviousFrom: backup });
  await sw.off();
  assert.deepEqual(JSON.parse(await readFile(files.claudeSettings, 'utf8')), { autoUpdatesChannel: 'stable', theme: 'dark' });
  // A previous explicit OpenCode rule is restored exactly.
  await writeFile(files.opencodeConfig, JSON.stringify({ permission: { bash: 'ask' } }));
  await rm(files.stateFile);
  await sw.on(); assert.equal((await sw.status()).opencode_permission, 'allow');
  await sw.off(); assert.deepEqual((await sw.status()).opencode_permission, { bash: 'ask' });
});

test('Claude auto-approval: prompts are allowed without the panel while on; rollback takes effect at the next prompt', async t => {
  const dir = await temp('allow-claude-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = heldClaude(); let auto = true;
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Т', claudeSessionId: UUID, tools: { directory: '/opt/noa', rules: '', autoApprove: () => auto } }) });
  await runner.enqueue('ses_agent_x', { messageId: 'msg_chat_1', text: 'x' });
  const call = await until(() => fake.calls[0]);
  assert.deepEqual(runner.requestPermission('ses_agent_x', { tool_name: 'Bash', input: { command: 'systemctl status ssh' } }), { id: null, decision: { behavior: 'allow' } });
  assert.deepEqual((await runner.history('ses_agent_x')).permissions, [], 'nothing waits in the panel');
  auto = false;   // allow-all off
  const asked = runner.requestPermission('ses_agent_x', { tool_name: 'Bash', input: { command: 'systemctl status ssh' } });
  assert.match(asked.id, /^per_claude_/);
  assert.equal((await runner.history('ses_agent_x')).permissions.length, 1, 'asks again');
  call.answer('ok');
  await until(async () => (await runner.history('ses_agent_x')).activity === 'idle');
  await new Promise(r => setTimeout(r, 50));
});

test('chat sessions: approval "auto" in the flag reaches the runner; send_message reaches registered agents without a folder, never plain chats', async t => {
  const dir = await temp('allow-chats-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  await writeFile(file, JSON.stringify([{ id: 'ses_agent_a', title: 'А', kind: 'agent', isAgentMain: true, engine: 'claude', claude_session_id: UUID, addressable: true }, { id: 'ses_ef_plain', title: 'Без папки', kind: 'agent', isAgentMain: true, addressable: true }, { id: 'ses_discovered', title: 'Обнаружен', kind: 'agent' }, { id: 'ses_chat_c', title: 'Чат', kind: 'chat' }]));
  const synthetic = [];
  const run = async (_, args) => {
    const [, method, route] = args; const data = args[4] ? JSON.parse(args[4]) : undefined;
    const wrap = v => ({ stdout: JSON.stringify({ data: v }) });
    if (route === '/api/session/ses_agent_a') return wrap({ id: 'ses_agent_a', location: { directory: '/opt/noa' } });
    if (method === 'post' && route.endsWith('/synthetic')) { synthetic.push([route, data]); return wrap({ id: data.id, type: 'synthetic', sessionID: route.split('/')[3], payload: { text: data.text, metadata: data.metadata } }); }
    return wrap([]);
  };
  const fake = heldClaude();
  const toolsFlag = createToolsFlag({ file: path.join(dir, 'tools.json'), env: {} });
  await toolsFlag.update(() => ({ enabled: true, approval: 'auto', agents: { ses_agent_a: { state: 'enabled' } } }));
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, toolsFlag, claude: { spawnImpl: fake.spawnImpl, dataDir: path.join(dir, 'claude') } });
  await chats.claude.enqueue('ses_agent_a', { messageId: 'msg_chat_1', text: 'x' });
  const call = await until(() => fake.calls.find(c => c.args.includes('-p')));
  assert.equal(chats.claudeTools.requestPermission('ses_agent_a', { tool_name: 'Bash', input: { command: 'ls /etc' } }).decision.behavior, 'allow');
  await toolsFlag.update(v => ({ ...v, approval: 'ask' }));
  assert.match(chats.claudeTools.requestPermission('ses_agent_a', { tool_name: 'Bash', input: { command: 'ls /etc' } }).id, /^per_claude_/, 'rollback by flag');
  call.answer('ok'); await until(async () => (await chats.claude.history('ses_agent_a')).activity === 'idle');
  // send_message: a registered agent marked addressable (no app_managed/directory) is reachable (was "Веб-агент не найден").
  const sent = await chats.claudeTools.message('ses_agent_a', { to_id: 'ses_ef_plain', text: 'задача', request_id: randomUUID() });
  assert.deepEqual([sent.to_id, sent.status], ['ses_ef_plain', 'accepted']);
  assert.match(synthetic[0][0], /ses_ef_plain\/synthetic$/);
  await assert.rejects(chats.claudeTools.message('ses_agent_a', { to_id: 'ses_chat_c', text: 'x', request_id: randomUUID() }), e => e.status === 404, 'plain chats are not agents');
  await assert.rejects(chats.claudeTools.message('ses_agent_a', { to_id: 'ses_discovered', text: 'x', request_id: randomUUID() }), e => e.status === 404, 'discovered sessions stay unreachable');
  assert.deepEqual(chats.claudeTools.agents().map(a => a.id), ['ses_main', 'ses_agent_a', 'ses_ef_plain'], 'list_agents = the same rule');
  await new Promise(r => setTimeout(r, 50));
});
