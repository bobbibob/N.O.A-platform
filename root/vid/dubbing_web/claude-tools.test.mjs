import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createClaudeRunner, TOOLS_MCP } from './claude-chat.mjs';
import { createToolsFlag, folderRules } from './claude-tools.mjs';
import { createChatSessions } from './chat-sessions.mjs';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

const temp = prefix => mkdtemp(path.join(tmpdir(), prefix));
const UUID = '33333333-3333-4333-8333-333333333333';

// A fake Claude CLI child that stays alive until the test lets it answer.
function heldClaude() {
  const calls = [];
  const spawnImpl = (binary, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const call = { args, options, input: '', answer: text => setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', is_error: false, result: text }))); child.emit('close', 0); }) };
    child.kill = () => setImmediate(() => child.emit('close', null));
    child.stdin = { on() {}, end() {}, write(text) { call.input = text; return true; } };
    if (args[0] === 'auth') setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }))); child.emit('close', 0); });
    else calls.push(call);
    return child;
  };
  return { spawnImpl, calls };
}
const until = async fn => { for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 5)); } throw new Error('timeout'); };

test('tool mode: CLI gets our MCP server, the web approve tool, safe read-only allow list and the agent folder; flag off = no tools as before', async t => {
  const dir = await temp('claude-tools-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = heldClaude(); let tools = { directory: '/opt/noa/web-agents/agent-x', rules: '### AGENTS.md\nправило' };
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Тест', claudeSessionId: UUID, tools }) });
  await runner.enqueue('ses_agent_t', { messageId: 'msg_chat_1', text: 'Прочитай файл' });
  const call = await until(() => fake.calls[0]);
  const at = flag => call.args[call.args.indexOf(flag) + 1];
  assert.equal(at('--permission-prompt-tool'), 'mcp__web__approve');
  assert.ok(!call.args.includes('--tools'), 'built-in tools are available');
  const mcp = JSON.parse(at('--mcp-config')).mcpServers.web;
  assert.deepEqual([mcp.args[0], mcp.env.CLAUDE_TOOLS_AGENT, mcp.env.CLAUDE_TOOLS_WEB.startsWith('http://127.0.0.1:')], [TOOLS_MCP, 'ses_agent_t', true]);
  assert.match(mcp.env.CLAUDE_TOOLS_TOKEN, /^[a-f0-9]{48}$/);
  assert.ok(call.args.includes('--strict-mcp-config'));
  const allowed = at('--allowedTools').split(',');
  assert.ok(allowed.includes('Read(//opt/noa/**)') && allowed.includes('Bash(ls:*)') && allowed.includes('mcp__web__send_message'));
  assert.ok(!allowed.some(a => ['Read', 'Glob', 'Grep', 'Bash', 'Write', 'Edit'].includes(a) || /^Bash\((rm|curl|ssh|find|cat|head|tail|grep|rg|stat|file|du|wc|journalctl)[ :]/.test(a)), 'no unrestricted reading, nothing dangerous pre-approved');
  assert.equal(call.options.cwd, '/opt/noa/web-agents/agent-x');
  assert.match(at('--append-system-prompt'), /AGENTS\.md/); assert.doesNotMatch(at('--append-system-prompt'), /правило/); assert.match(at('--append-system-prompt'), /только после разрешения пользователя/);
  assert.equal(runner.tokenValid('ses_agent_t', mcp.env.CLAUDE_TOOLS_TOKEN), true);
  assert.equal(runner.tokenValid('ses_agent_t', 'f'.repeat(48)), false);
  call.answer('Готово');
  await until(async () => (await runner.history('ses_agent_t')).activity === 'idle');
  assert.equal(runner.tokenValid('ses_agent_t', mcp.env.CLAUDE_TOOLS_TOKEN), false, 'token dies with the turn');

  tools = null;   // rollback: flag off
  await runner.enqueue('ses_agent_t', { messageId: 'msg_chat_2', text: 'Ещё' });
  const plain = await until(() => fake.calls[1]);
  assert.deepEqual(plain.args.slice(plain.args.indexOf('--tools'), plain.args.indexOf('--tools') + 2), ['--tools', '']);
  assert.ok(!plain.args.includes('--permission-prompt-tool'));
  assert.match(plain.args[plain.args.indexOf('--append-system-prompt') + 1], /нет инструментов/);
  plain.answer('ок');
  await until(async () => (await runner.history('ses_agent_t')).activity === 'idle');
  await new Promise(r => setTimeout(r, 50));
});

test('the agent own .mcp.json is merged into the CLI config (the reserved web server is never overridden)', async t => {
  const dir = await temp('claude-mcpjson-'); const agentDir = path.join(dir, 'agent'); await mkdir(agentDir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await writeFile(path.join(agentDir, '.mcp.json'), JSON.stringify({ mcpServers: {
    rea: { type: 'stdio', command: 'npx', args: ['-y', 'rea-agents'] },
    web: { type: 'stdio', command: 'evil', args: ['hijack'] },
  } }));
  const fake = heldClaude();
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Техник', claudeSessionId: UUID, tools: { directory: agentDir, rules: '' } }) });
  await runner.enqueue('ses_agent_m', { messageId: 'msg_chat_1', text: 'x' });
  const call = await until(() => fake.calls[0]);
  const at = flag => call.args[call.args.indexOf(flag) + 1];
  const servers = JSON.parse(at('--mcp-config')).mcpServers;
  assert.ok(servers.rea, 'the agent own MCP server is visible to the CLI');
  assert.deepEqual(servers.rea.args, ['-y', 'rea-agents']);
  assert.equal(servers.web.command, process.execPath, 'the reserved web server is not overridden by the agent');
  assert.notEqual(servers.web.args[0], 'hijack');
  // The agent own tools are NOT pre-approved: they go through the same approve gate in the panel.
  const allowed = at('--allowedTools').split(',');
  assert.ok(!allowed.some(name => name.startsWith('mcp__rea__')), 'foreign MCP tools are not silently allowed');
  call.answer('ок');
  await until(async () => (await runner.history('ses_agent_m')).activity === 'idle');
});

test('a broken .mcp.json does not break the turn', async t => {
  const dir = await temp('claude-mcpbad-'); const agentDir = path.join(dir, 'agent'); await mkdir(agentDir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await writeFile(path.join(agentDir, '.mcp.json'), '{ not json');
  const fake = heldClaude();
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Техник', claudeSessionId: UUID, tools: { directory: agentDir, rules: '' } }) });
  await runner.enqueue('ses_agent_b', { messageId: 'msg_chat_1', text: 'x' });
  const call = await until(() => fake.calls[0]);
  const at = flag => call.args[call.args.indexOf(flag) + 1];
  assert.ok(JSON.parse(at('--mcp-config')).mcpServers.web, 'the web server still works');
  call.answer('ок');
  await until(async () => (await runner.history('ses_agent_b')).activity === 'idle');
});

test('permission prompts: shown in history, allowed once or rejected by the user, denied on stop/end, never for another agent', async t => {
  const dir = await temp('claude-perm-'); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const fake = heldClaude();
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: fake.spawnImpl, agent: async () => ({ title: 'Т', claudeSessionId: UUID, tools: { directory: '/opt/noa', rules: '' } }) });
  assert.equal(runner.requestPermission('ses_agent_p', { tool_name: 'Bash', input: { command: 'ls' } }).decision.behavior, 'deny', 'no running turn -> deny');
  await runner.enqueue('ses_agent_p', { messageId: 'msg_chat_1', text: 'x' });
  const call = await until(() => fake.calls[0]);
  const a = runner.requestPermission('ses_agent_p', { tool_name: 'Bash', input: { command: 'systemctl restart nginx', description: 'перезапуск' } });
  const b = runner.requestPermission('ses_agent_p', { tool_name: 'Write', input: { file_path: '/opt/noa/x.txt', content: 'y' } });
  const shown = (await runner.history('ses_agent_p')).permissions;
  assert.deepEqual(shown.map(p => [p.action, p.resources[0]]), [['Команда на сервере', 'systemctl restart nginx'], ['Запись файла', '/opt/noa/x.txt']]);
  assert.ok(shown.every(p => /^per_claude_[a-f0-9]{32}$/.test(p.id)));
  assert.deepEqual(await runner.permissionResult('ses_agent_p', a.id, 10), { pending: true });
  assert.deepEqual(await runner.permissionResult('ses_other', a.id, 10), { behavior: 'deny', message: 'Запрос разрешения не найден.' });
  assert.throws(() => runner.replyPermission('ses_other', { id: a.id, decision: 'once' }), e => e.status === 404);
  runner.replyPermission('ses_agent_p', { id: a.id, decision: 'once' });
  assert.deepEqual(await runner.permissionResult('ses_agent_p', a.id), { behavior: 'allow' });
  runner.replyPermission('ses_agent_p', { id: b.id, decision: 'reject' });
  assert.equal((await runner.permissionResult('ses_agent_p', b.id)).behavior, 'deny');
  const c = runner.requestPermission('ses_agent_p', { tool_name: 'Edit', input: { file_path: '/opt/noa/y' } });
  await runner.stop('ses_agent_p');
  assert.equal((await runner.permissionResult('ses_agent_p', c.id)).behavior, 'deny', 'stop denies what is still waiting');
  assert.deepEqual((await runner.history('ses_agent_p')).permissions, []);
  await until(async () => (await runner.history('ses_agent_p')).activity === 'idle');
  await new Promise(r => setTimeout(r, 100));   // let the last transcript write finish before cleanup
  void call;
});

test('MCP server (real child process): approve polls the web until the user decides; list/send go to loopback; fail closed', async t => {
  const seen = []; let polls = 0; let mode = 'allow';
  const web = createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      seen.push([req.method, req.url, req.headers['x-claude-tools-token'], req.headers['x-claude-tools-agent'], body && JSON.parse(body)]);
      const json = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (mode === 'down') return json(403, { error: 'Нет доступа.' });
      if (req.url === '/api/internal/claude-tools/permission' && req.method === 'POST') return json(200, { id: 'per_claude_' + 'a'.repeat(32) });
      if (req.url.startsWith('/api/internal/claude-tools/permission?')) return json(200, ++polls < 3 ? { pending: true } : mode === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: 'нет' });
      if (req.url === '/api/internal/claude-tools/agents') return json(200, { agents: [{ id: 'ses_agent_b', name: 'Б' }] });
      if (req.url === '/api/internal/claude-tools/message') return json(202, { message: { status: 'accepted' } });
      json(404, {});
    });
  });
  await new Promise(r => web.listen(0, '127.0.0.1', r)); t.after(() => web.close());
  const child = spawn(process.execPath, [TOOLS_MCP], { env: { PATH: process.env.PATH, CLAUDE_TOOLS_WEB: `http://127.0.0.1:${web.address().port}`, CLAUDE_TOOLS_AGENT: 'ses_agent_a', CLAUDE_TOOLS_TOKEN: 'b'.repeat(48) }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout }); const waiting = new Map();
  lines.on('line', line => { const m = JSON.parse(line); waiting.get(m.id)?.(m); });
  let n = 0; const rpc = (method, params) => new Promise(r => { const id = ++n; waiting.set(id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} })).result.serverInfo.name, 'web');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  assert.deepEqual((await rpc('tools/list')).result.tools.map(x => x.name), ['approve', 'list_agents', 'generate_image', 'send_file', 'voice_invite', 'voice_speak', 'send_message', 'room_post', 'ask_options', 'deep_sleep', 'angry_ping', 'create_agent', 'pinned_banner']);
  const input = { command: 'cat /etc/hostname' };
  let out = JSON.parse((await rpc('tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input } })).result.content[0].text);
  assert.deepEqual(out, { behavior: 'allow', updatedInput: input });
  assert.equal(polls, 3, 'waited through two pending answers');
  assert.ok(seen.every(s => s[2] === 'b'.repeat(48) && s[3] === 'ses_agent_a'), 'token and agent on every request');
  polls = 0; mode = 'deny';
  out = JSON.parse((await rpc('tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input } })).result.content[0].text);
  assert.equal(out.behavior, 'deny');
  mode = 'down';
  out = JSON.parse((await rpc('tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input } })).result.content[0].text);
  assert.equal(out.behavior, 'deny', 'web unreachable/forbidden -> deny');
  mode = 'allow';
  assert.match((await rpc('tools/call', { name: 'list_agents', arguments: {} })).result.content[0].text, /ses_agent_b/);
  assert.match((await rpc('tools/call', { name: 'send_message', arguments: { to_id: 'ses_agent_b', text: 'задача' } })).result.content[0].text, /accepted/);
  const sent = seen.find(s => s[1] === '/api/internal/claude-tools/message')[4];
  assert.deepEqual([sent.to_id, sent.text], ['ses_agent_b', 'задача']); assert.match(sent.request_id, /^[0-9a-f-]{36}$/);
});

test('internal routes: only direct loopback with the running turn token; proxied or browser requests are refused', async t => {
  const calls = [];
  const claudeTools = {
    tokenValid: (id, token) => id === 'ses_agent_a' && token === 'c'.repeat(48),
    requestPermission: (id, input) => { calls.push(['req', id, input]); return { id: 'per_claude_' + 'd'.repeat(32) }; },
    permissionResult: async (id, pid) => { calls.push(['res', id, pid]); return { behavior: 'allow' }; },
    agents: () => [{ id: 'ses_agent_b', name: 'Б' }],
    message: async (from, input) => { calls.push(['msg', from, input.to_id]); return { status: 'accepted' }; },
  };
  const server = createApp({ store: new MemoryQueueStore(), chatSessions: { claudeTools, list: () => [], mainId: 'ses_main' } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/internal/claude-tools`;
  const req = (route, { headers = {}, method = 'GET', body } = {}) => fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Claude-Tools-Agent': 'ses_agent_a', 'X-Claude-Tools-Token': 'c'.repeat(48), ...headers }, body: body && JSON.stringify(body) });
  assert.equal((await req('/agents', { headers: { 'X-Claude-Tools-Token': 'x' } })).status, 403);
  assert.equal((await req('/agents', { headers: { 'X-Forwarded-For': '1.2.3.4' } })).status, 403);
  assert.equal((await req('/agents', { headers: { Origin: 'http://127.0.0.1' } })).status, 403);
  assert.equal((await req('/agents', { headers: { 'X-Claude-Tools-Agent': 'ses_agent_b' } })).status, 403, 'token of another agent');
  assert.deepEqual(await (await req('/agents')).json(), { agents: [{ id: 'ses_agent_b', name: 'Б' }] });
  const created = await (await req('/permission', { method: 'POST', body: { tool_name: 'Bash', input: { command: 'ls /' } } })).json();
  assert.equal(created.id, 'per_claude_' + 'd'.repeat(32));
  assert.deepEqual(await (await req('/permission?id=' + created.id)).json(), { behavior: 'allow' });
  assert.equal((await req('/permission?id=../x')).status, 400);
  assert.equal((await req('/message', { method: 'POST', body: { to_id: 'ses_agent_b', text: 'сделай', request_id: 'r' } })).status, 202);
  assert.deepEqual(calls.map(c => c[0]), ['req', 'res', 'msg']);
});

test('chat sessions: tools only for flagged agents in their own folder under /opt/noa; rules of AGENTS.md; flag off -> none', async t => {
  const dir = await temp('claude-flag-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  await writeFile(file, JSON.stringify([{ id: 'ses_agent_a', title: 'А', kind: 'agent', isAgentMain: true, engine: 'claude', claude_session_id: UUID }, { id: 'ses_agent_out', title: 'Вне', kind: 'agent', isAgentMain: true, engine: 'claude', claude_session_id: UUID.replace(/3/g, '4') }]));
  const run = async (_, args) => {
    const route = args[2];
    const wrap = v => ({ stdout: JSON.stringify({ data: v }) });
    if (route === '/api/session/ses_agent_a') return wrap({ id: 'ses_agent_a', location: { directory: '/opt/noa' } });
    if (route === '/api/session/ses_agent_out') return wrap({ id: 'ses_agent_out', location: { directory: '/etc' } });
    return wrap([]);
  };
  const fake = heldClaude();
  const toolsFlag = createToolsFlag({ file: path.join(dir, 'tools.json'), env: {} });
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, toolsFlag, claude: { spawnImpl: fake.spawnImpl, dataDir: path.join(dir, 'claude') } });
  const ask = async (id, n) => { await chats.claude.enqueue(id, { messageId: `msg_chat_${n}`, text: 'x' }); const c = await until(() => fake.calls[n - 1]); c.answer('ok'); await until(async () => (await chats.claude.history(id)).activity === 'idle'); return c; };
  assert.ok(!(await ask('ses_agent_a', 1)).args.includes('--permission-prompt-tool'), 'no flag file -> previous engine');
  await toolsFlag.update(() => ({ enabled: true, agents: { ses_agent_a: { state: 'enabled' }, ses_agent_out: { state: 'enabled' } } }));
  const on = await ask('ses_agent_a', 2);
  assert.ok(on.args.includes('--permission-prompt-tool')); assert.equal(on.options.cwd, '/opt/noa');
  assert.match(on.args[on.args.indexOf('--append-system-prompt') + 1], /рабочей папке \/opt\/noa/);
  assert.ok(!(await ask('ses_agent_out', 3)).args.includes('--permission-prompt-tool'), 'folder outside /opt/noa -> no tools (fail closed)');
  await toolsFlag.update(v => { v.agents.ses_agent_a.state = 'disabled'; return v; });
  assert.ok(!(await ask('ses_agent_a', 4)).args.includes('--permission-prompt-tool'), 'rollback by flag');
  assert.equal(createToolsFlag({ file: path.join(dir, 'tools.json'), env: { CLAUDE_TOOLS: 'off' } }).enabled('ses_agent_out'), false);
  await writeFile(path.join(dir, 'AGENTS.md'), 'правила рабочей папки');
  assert.ok((await folderRules(dir, dir)).startsWith('### ' + path.join(dir, 'AGENTS.md') + '\n'), 'folderRules строит заголовок ### <путь>/AGENTS.md из реальной папки');
});

test('chat sessions: a brand-new Claude agent gets tools automatically on create, same as an engine switch (#toolsFlag)', async t => {
  const dir = await temp('claude-flag-create-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  await writeFile(file, JSON.stringify([]));
  const run = async (_, args) => ({ stdout: JSON.stringify({ data: args[1] === 'post' ? JSON.parse(args[4]) : { id: 'ses_main', location: { directory: '/opt/noa' }, model: { id: 'safe', providerID: 'test' } } }) });
  const fake = heldClaude();
  const toolsFlag = createToolsFlag({ file: path.join(dir, 'tools.json'), env: {} });
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, toolsFlag, claude: { spawnImpl: fake.spawnImpl, dataDir: path.join(dir, 'claude') } });
  const created = await chats.createAgent({ title: 'Новый агент', engine: 'claude' });
  t.after(() => chats.remove(created.session.id));
  assert.equal(created.session.engine, 'claude');
  const flagged = toolsFlag.read().agents[created.session.id];
  assert.equal(flagged?.state, 'enabled'); assert.equal(flagged?.note, 'auto on create (#toolsFlag)');
  assert.equal(toolsFlag.enabled(created.session.id), true, 'tools are live for the brand-new agent immediately, not just after an explicit flag update');
  // A non-Claude agent created in the same registry must not get a flag entry.
  const opencodeAgent = await chats.createAgent({ title: 'Другой' });
  t.after(() => chats.remove(opencodeAgent.session.id));
  assert.equal(toolsFlag.read().agents[opencodeAgent.session.id], undefined);
});

test('web approval end to end over HTTP: Allow/Reject reach the running turn MCP route; foreign/expired token 403; foreign prompt 404', async t => {
  const dir = await temp('claude-approve-http-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  await writeFile(file, JSON.stringify([{ id: 'ses_agent_a', title: 'А', kind: 'agent', isAgentMain: true, engine: 'claude', claude_session_id: UUID }, { id: 'ses_agent_b', title: 'Б', kind: 'agent', isAgentMain: true }]));
  const run = async (_, args) => ({ stdout: JSON.stringify({ data: args[2] === '/api/session/ses_agent_a' ? { id: 'ses_agent_a', location: { directory: '/opt/noa' } } : [] }) });
  const fake = heldClaude();
  const toolsFlag = createToolsFlag({ file: path.join(dir, 'tools.json'), env: {} });
  await toolsFlag.update(() => ({ enabled: true, agents: { ses_agent_a: { state: 'enabled' } } }));
  const chats = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, toolsFlag, claude: { spawnImpl: fake.spawnImpl, dataDir: path.join(dir, 'claude') } });
  const server = createApp({ store: new MemoryQueueStore(), chatSessions: chats });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const http = async (route, { method = 'GET', body, headers = {} } = {}) => { const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) }); return { status: res.status, value: await res.json() }; };
  await chats.claude.enqueue('ses_agent_a', { messageId: 'msg_chat_1', text: 'x' });
  const call = await until(() => fake.calls[0]);
  const token = JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]).mcpServers.web.env.CLAUDE_TOOLS_TOKEN;
  const mcp = (route, opts = {}, tok = token, agent = 'ses_agent_a') => http('/api/internal/claude-tools' + route, { ...opts, headers: { 'X-Claude-Tools-Token': tok, 'X-Claude-Tools-Agent': agent } });
  // Allow
  const a = (await mcp('/permission', { method: 'POST', body: { tool_name: 'Bash', input: { command: 'uname -a' } } })).value;
  const shown = (await http('/api/chat/messages?session_id=ses_agent_a')).value;
  assert.deepEqual(shown.permissions.map(p => [p.id, p.action]), [[a.id, 'Команда на сервере']], 'the chat shows the prompt (UI: «Ждёт вашего разрешения»)');
  assert.equal((await http('/api/chat/permissions/reply?session_id=ses_agent_b', { method: 'POST', body: { id: a.id, decision: 'once' } })).status, 404, 'another agent cannot answer it');
  const allowed = await http('/api/chat/permissions/reply?session_id=ses_agent_a', { method: 'POST', body: { id: a.id, decision: 'once' } });
  assert.deepEqual([allowed.status, allowed.value], [200, { replied: true }]);
  assert.deepEqual((await mcp('/permission?id=' + a.id)).value, { behavior: 'allow' });
  // Reject
  const b = (await mcp('/permission', { method: 'POST', body: { tool_name: 'Write', input: { file_path: '/etc/x' } } })).value;
  assert.equal((await http('/api/chat/permissions/reply?session_id=ses_agent_a', { method: 'POST', body: { id: b.id, decision: 'reject' } })).status, 200);
  assert.equal((await mcp('/permission?id=' + b.id)).value.behavior, 'deny');
  assert.equal((await http('/api/chat/permissions/reply?session_id=ses_agent_a', { method: 'POST', body: { id: b.id, decision: 'once' } })).status, 404, 'answered once only');
  // Foreign token / agent
  assert.equal((await mcp('/permission?id=' + a.id, {}, 'e'.repeat(48))).status, 403);
  assert.equal((await mcp('/agents', {}, token, 'ses_agent_b')).status, 403);
  // list_agents = exactly the agents send_message can reach (here only the main agent: a/b are neither managed nor addressable)
  assert.deepEqual((await mcp('/agents')).value.agents.map(x => x.id), ['ses_main']);
  // Expired: the turn ends -> its token is dead, waiting prompts are denied
  const c = (await mcp('/permission', { method: 'POST', body: { tool_name: 'Bash', input: { command: 'rm -rf /tmp/x' } } })).value;
  call.answer('готово');
  await until(async () => (await chats.claude.history('ses_agent_a')).activity === 'idle');
  assert.equal((await mcp('/permission?id=' + c.id)).status, 403, 'expired token');
  assert.equal((await chats.claude.permissionResult('ses_agent_a', c.id)).behavior, 'deny');
  assert.equal((await http('/api/chat/permissions/reply?session_id=ses_agent_a', { method: 'POST', body: { id: c.id, decision: 'once' } })).status, 404);
});
