import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createChatSessions } from './chat-sessions.mjs';

test('new chats persist and never expose arbitrary terminal sessions or replace the dubbing session', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-sessions-test-'); const file = directory + '/sessions.json'; let created;
  const run = async (_, args) => {
    const data = args[1] === 'post' ? (created = JSON.parse(args[4])) : { id: 'ses_main', location: { directory: '/opt/noa' }, model: { id: 'safe', providerID: 'test' } };
    return { stdout: JSON.stringify({ data }) };
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run });
  assert.equal(registry.list().length, 1); assert.equal(registry.list()[0].kind, 'agent'); assert.throws(() => registry.resolve('ses_private'), error => error.status === 404);
  const result = await registry.create('Новый чат'); assert.equal(registry.mainId, 'ses_main'); assert.equal(created.title, 'Новый чат'); assert.deepEqual(created.location, { directory: '/opt/noa' });
  assert.equal(result.session.kind, 'chat');
  assert.equal(registry.list().length, 2); assert.ok(registry.resolve(result.session.id));
  const reloaded = await createChatSessions({ sessionId: 'ses_main', file, run }); assert.equal(reloaded.list()[1].id, result.session.id); assert.equal(reloaded.list()[1].kind, 'chat');
});
test('main agent name defaults and renames safely', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-name-test-'); const file = directory + '/sessions.json';
  const run = async () => ({ stdout: JSON.stringify({ data: {} }) });
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run });
  assert.equal(await registry.mainTitle(), 'координатор');
  assert.equal(await registry.renameMain('координатор'), 'координатор');
  assert.equal(await registry.mainTitle(), 'координатор');
  await assert.rejects(registry.renameMain('  '), error => error.status === 400);
  await assert.rejects(registry.renameMain('x'.repeat(51)), error => error.status === 400);
  const reloaded = await createChatSessions({ sessionId: 'ses_main', file, run });
  assert.equal(await reloaded.mainTitle(), 'координатор');
});
test('agent icons persist independently for main agent and managed agents', async t => {
  const directory = await mkdtemp('/tmp/opencode/chat-icons-test-'); const file = directory + '/sessions.json';
  const run = async (_, args) => ({ stdout: JSON.stringify({ data: args[1] === 'post' ? JSON.parse(args[4]) : { id: 'ses_main', location: { directory: '/opt/noa' }, model: { id: 'safe', providerID: 'test' } } }) });
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  const icon = '11111111-1111-4111-8111-111111111111';
  await assert.rejects(registry.setIcon('ses_private', icon), error => error.status === 404);
  await registry.setIcon('ses_main', icon);
  const agent = await registry.createAgent('Бот'); t.after(() => registry.remove(agent.session.id)); await registry.setIcon(agent.session.id, icon);
  const reloaded = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  assert.equal(reloaded.list()[0].icon_id, icon);
  assert.equal(reloaded.list().find(item => item.id === agent.session.id).icon_id, icon);
});
test('new agents get sequential temporary names, then accept a free-form name', async t => {
  const directory = await mkdtemp('/tmp/opencode/chat-agent-names-test-'); const file = directory + '/sessions.json';
  const titles = new Map();
  const run = async (_, args) => {
    if (args[1] === 'patch') { titles.set(args[2].split('/').at(-1), JSON.parse(args[4]).title); return { stdout: '' }; }
    return { stdout: JSON.stringify({ data: args[1] === 'post' ? JSON.parse(args[4]) : args[2] === '/api/session/ses_main' ? { id: 'ses_main', location: { directory: '/opt/noa' }, model: { id: 'safe', providerID: 'test' } } : { id: args[2].split('/').at(-1), title: titles.get(args[2].split('/').at(-1)) } }) };
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  const first = await registry.createAgent(); t.after(() => registry.remove(first.session.id));
  const second = await registry.createAgent(); t.after(() => registry.remove(second.session.id));
  assert.equal(first.session.title, 'Агент 1'); assert.equal(second.session.title, 'Агент 2');
  assert.match(await readFile(second.session.directory + '/AGENTS.md', 'utf8'), /Твоё имя: "Агент 2"/);
  await registry.renameAgent(second.session.id, 'Редактор роликов');
  assert.match(await readFile(second.session.directory + '/AGENTS.md', 'utf8'), /Твоё имя: "Редактор роликов"/);
  await registry.assignName(second.session.id, 'Ты тестовый агент. Твоё имя Марк');
  assert.equal(registry.list().find(item => item.id === second.session.id).title, 'Марк');
  assert.match(await readFile(second.session.directory + '/AGENTS.md', 'utf8'), /Твоё имя: "Марк"/);
  assert.equal(await registry.assignName(second.session.id, 'Ты хороший агент'), null);
  assert.equal(await registry.assignName('ses_main', 'Твоё имя Марк'), null);
  assert.equal((await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 })).list().find(item => item.id === second.session.id).title, 'Марк');
  await assert.rejects(registry.renameAgent('ses_main', 'Не координатора'), error => error.status === 404);
});
test('chats and agents delete safely but never the main agent', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-remove-test-'); const file = directory + '/sessions.json';
  const calls = [];
  const run = async (_, args) => { calls.push(args); return { stdout: JSON.stringify({ data: args[1] === 'post' ? JSON.parse(args[4]) : {} }) }; };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  const created = await registry.create('Временный');
  assert.equal(registry.list().length, 2);
  await assert.rejects(registry.remove('ses_main'), error => error.status === 400);
  await assert.rejects(registry.remove('ses_missing'), error => error.status === 404);
  const after = await registry.remove(created.session.id);
  assert.equal(after.sessions.length, 1);
  assert.ok(calls.some(args => args[1] === 'delete' && args[2] === `/api/session/${created.session.id}`));
  assert.throws(() => registry.resolve(created.session.id), error => error.status === 404);
});
test('failed deletion keeps the session registered', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-remove-failure-');
  const run = async (_, args) => {
    if (args[1] === 'delete') throw new Error('Deletion failed');
    return { stdout: JSON.stringify({ data: args[1] === 'post' ? JSON.parse(args[4]) : {} }) };
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file: directory + '/sessions.json', run, since: 100 });
  const created = await registry.create('Временный');
  await assert.rejects(registry.remove(created.session.id), /Deletion failed/);
  assert.equal(registry.list().length, 2);
  assert.ok(registry.resolve(created.session.id));
});
test('plain chats stay chats while discovered sessions and subagents are agents', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-kinds-test-'); const file = directory + '/sessions.json';
  const run = async (_, args) => ({ stdout: JSON.stringify(args[2].includes('/api/session/active')
    ? { data: { ses_main: { type: 'running' }, ses_agent: { type: 'running' } } }
    : args[2].includes('/message?')
      ? { data: args[2].includes('ses_worker') ? [{ id: 'm1', type: 'assistant', time: { created: 1 }, content: [{ type: 'text', text: 'hi' }, { type: 'tool', output: 'x' }] }] : [] }
      : { data: [{ id: 'ses_agent', title: 'Android', parentID: 'ses_main', time: { created: 150 } }, { id: 'ses_plain', title: 'Разговор', time: { created: 120 } }, { id: 'ses_worker', title: 'Задача', time: { created: 130 } }], cursor: {} }) });
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  await registry.refresh();
  const kinds = Object.fromEntries(registry.list().map(item => [item.id, item.kind]));
  assert.deepEqual(kinds, { ses_main: 'agent', ses_agent: 'subagent', ses_plain: 'chat', ses_worker: 'agent' });
  assert.deepEqual((await registry.activity()).activities, { ses_main: true, ses_agent: true, ses_worker: false }); // D-051: в ответе ещё поле health
});
test('discovers new sessions and subagents across pages but excludes pre-web sessions', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-discovery-test-'); const file = directory + '/sessions.json';
  const run = async (_, args) => ({ stdout: JSON.stringify(args[2].includes('cursor=')
    ? { data: [{ id: 'ses_agent', title: 'Android', parentID: 'ses_parent', time: { created: 150 } }], cursor: {} }
    : { data: [{ id: 'ses_old', time: { created: 50 } }, { id: 'ses_parent', title: 'Новый проект', time: { created: 120 } }], cursor: { next: 'second' } }) });
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  await Promise.all([registry.refresh(), registry.refresh()]);
  assert.equal(registry.list().length, 3); assert.throws(() => registry.resolve('ses_old'), error => error.status === 404);
  const child = registry.list().find(item => item.id === 'ses_agent'); assert.equal(child.parent_id, 'ses_parent'); assert.equal(child.parent_title, 'Новый проект'); assert.ok(registry.resolve(child.id));
  const reloaded = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 }); assert.equal(reloaded.list().length, 3);
});
test('agent-to-agent delivery permits only explicit managed web-agent IDs and verifies admission', async () => {
  const directory = await mkdtemp('/tmp/opencode/agent-message-test-');
  const file = directory + '/sessions.json';
  await writeFile(file, JSON.stringify([
    { id: 'ses_web_a', title: 'Агент A', kind: 'agent', app_managed: true },
    { id: 'ses_web_b', title: 'Агент B', kind: 'subagent', app_managed: true, parent_id: 'ses_web_a' },
    { id: 'ses_discovered', title: 'Чужой', kind: 'agent' },
    { id: 'ses_chat_x', title: 'Чат', kind: 'chat', app_managed: true },
  ]));
  const calls = []; let admission; let fail = false;
  const run = async (_, args) => {
    calls.push(args);
    if (args[1] === 'post') {
      const payload = JSON.parse(args[4]);
      if (fail) throw new Error('timeout after admission');
      admission = { id: payload.id, sessionID: args[2].split('/')[3], type: 'synthetic', payload: { text: payload.text, metadata: payload.metadata } };
      return { stdout: JSON.stringify({ data: admission }) };
    }
    if (args[2].endsWith('/inbox')) return { stdout: JSON.stringify({ data: [admission] }) };
    throw new Error('unexpected call');
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  const input = { from_id: 'ses_web_a', to_id: 'ses_web_b', text: 'Сверь текст', request_id: '11111111-1111-4111-8111-111111111111' };
  for (const field of ['from_id', 'to_id']) {
    for (const id of ['ses_discovered', 'ses_chat_x', 'ses_private']) await assert.rejects(registry.sendAgentMessage({ ...input, [field]: id }), error => error.status === 404);
  }
  assert.equal(calls.length, 0);
  await assert.rejects(registry.sendAgentMessage({ ...input, to_id: input.from_id }), error => error.status === 400);
  // системный отправитель: через публичный путь — отказ, через серверный — доходит с шапкой из белого списка
  await assert.rejects(registry.sendAgentMessage({ ...input, from_id: 'sys_podzatylnik' }), error => error.status === 403);
  await assert.rejects(registry.sendSystemMessage({ sys_id: 'sys_other', to_id: 'ses_web_a', request_id: input.request_id, text: 'x' }), error => error.status === 403);
  assert.equal(calls.length, 0);
  const sys = await registry.sendSystemMessage({ sys_id: 'sys_podzatylnik', to_id: 'ses_web_a', request_id: '22222222-2222-4222-8222-222222222222', text: 'Погладить' });
  assert.equal(sys.from_id, 'sys_podzatylnik');
  assert.match(JSON.parse(calls[0][4]).text, /^\[Сообщение от веб-агента Подзатыльник \(от владельца\) \(sys_podzatylnik\)\]/);
  calls.length = 0;
  const accepted = await registry.sendAgentMessage(input);
  assert.deepEqual(accepted, { id: 'msg_web_agent_11111111111141118111111111111111', from_id: input.from_id, to_id: input.to_id, status: 'accepted' });
  assert.equal(calls[0][2], '/api/session/ses_web_b/synthetic');
  const payload = JSON.parse(calls[0][4]);
  assert.equal(payload.resume, true); assert.equal(payload.delivery, 'steer'); assert.equal(payload.metadata.from_id, input.from_id);
  fail = true; assert.deepEqual(await registry.sendAgentMessage(input), accepted);
  admission.payload.text = 'другой текст';
  await assert.rejects(registry.sendAgentMessage(input), error => error.status === 409);
});
test('subagent creation requires an existing managed parent and preserves the separate working folder', async t => {
  const directory = await mkdtemp('/tmp/opencode/subagent-create-test-'); const file = directory + '/sessions.json';
  await writeFile(file, JSON.stringify([{ id: 'ses_discovered', title: 'Сторонний', kind: 'agent', isAgentMain: true }]));
  const created = [];
  const run = async (_, args) => {
    if (args[1] === 'post') { const input = JSON.parse(args[4]); created.push(input); return { stdout: JSON.stringify({ data: input }) }; }
    return { stdout: JSON.stringify({ data: { id: 'ses_main', location: { directory: '/opt/noa' }, model: { id: 'safe', providerID: 'test' } } }) };
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  await assert.rejects(registry.createSubagent('ses_discovered', 'Нет'), error => error.status === 404);
  await assert.rejects(registry.createSubagent('ses_main', 'Нет'), error => error.status === 404);
  assert.equal(created.length, 0);
  const parent = await registry.createAgent('Родитель');
  t.after(() => registry.remove(parent.session.id));
  const child = await registry.createSubagent(parent.session.id, 'Помощник');
  assert.equal(child.session.parent_id, parent.session.id);
  assert.equal(child.session.kind, 'subagent');
  assert.notEqual(child.session.directory, parent.session.directory);
  assert.equal(created[1].location.directory, child.session.directory);
  assert.equal(created[1].metadata.parent_agent, parent.session.id);
});

test('newSessionModel: дефолт — модель главного агента (П6 владельца 19.10), env переопределяет', async () => {
  const { newSessionModel } = await import('./chat-sessions.mjs');
  const parent = { model: { id: 'step-5-preview-free', providerID: 'opencode', variant: 'default' } };
  // По умолчанию — как у главного.
  assert.deepEqual(newSessionModel(parent, {}), { providerID: 'opencode', id: 'step-5-preview-free', variant: 'default' });
  assert.deepEqual(newSessionModel({ model: { id: 'gpt-6.1-sol', providerID: 'openai' } }, {}), { providerID: 'openai', id: 'gpt-6.1-sol', variant: 'default' });
  // Явное переопределение окружением.
  assert.deepEqual(newSessionModel(parent, { NEW_AGENT_MODEL: 'omniroute/deepseek-3.2' }), { providerID: 'omniroute', id: 'deepseek-3.2', variant: 'default' });
  assert.equal(newSessionModel(parent, { NEW_AGENT_MODEL: 'inherit' }), parent.model);
  assert.equal(newSessionModel(parent, { NEW_AGENT_MODEL: 'кривое' }), parent.model);
  // Без модели у главного — рабочая модель по умолчанию.
  assert.deepEqual(newSessionModel({}, {}), { providerID: 'openai', id: 'gpt-5.6-sol', variant: 'default' });
});

test('turn guard: a lost OpenCode turn is reported to the main agent once per 30 min; the server keeps the event guard on', async () => {
  const directory = await mkdtemp('/tmp/opencode/turn-guard-test-');
  const file = directory + '/sessions.json';
  await writeFile(file, JSON.stringify([{ id: 'ses_web_a', title: 'Агент A', kind: 'agent', app_managed: true }]));
  const calls = [];
  const run = async (_, args) => {
    calls.push(args);
    if (args[1] === 'post') { const payload = JSON.parse(args[4]); return { stdout: JSON.stringify({ data: { id: payload.id, sessionID: args[2].split('/')[3], type: 'synthetic', payload: { text: payload.text, metadata: payload.metadata } } }) }; }
    return { stdout: JSON.stringify({ data: [] }) };
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100 });
  let gaveUp, guarded = 0;
  registry.attachEvents({ setGaveUp: fn => { gaveUp = fn; }, guard: () => { guarded++; return () => {}; } });
  assert.equal(guarded, 1);
  await gaveUp('ses_unknown', { reason: 'x' });
  await gaveUp('ses_main', { reason: 'x' });
  assert.equal(calls.length, 0);
  await gaveUp('ses_web_a', { reason: 'Нет доступа к провайдеру' });
  await gaveUp('ses_web_a', { reason: 'ещё раз' });
  const posts = calls.filter(args => args[1] === 'post');
  assert.equal(posts.length, 1);
  assert.equal(posts[0][2], '/api/session/ses_main/synthetic');
  const text = JSON.parse(posts[0][4]).text;
  assert.match(text, /Защита хода \(сервер\)/);
  assert.match(text, /«Агент A» \(ses_web_a\) потерян: OpenCode: Нет доступа к провайдеру/);
  assert.doesNotMatch(text, /Сообщение \(/);
});
