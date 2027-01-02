import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createChatSessions } from './chat-sessions.mjs';
import { createClaudeRunner } from './claude-chat.mjs';

test('agent status: running/idle from activity; error/interrupted from the real last Claude turn', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-status-'));
  const file = path.join(dir, 'sessions.json');
  await writeFile(file, JSON.stringify([
    { id: 'ses_busy', title: 'Занят', kind: 'agent', app_managed: true },
    { id: 'ses_fail', title: 'Ошибка', kind: 'agent', app_managed: true, engine: 'claude', claude_session_id: '11111111-1111-4111-8111-111111111111' },
    { id: 'ses_stop', title: 'Стоп', kind: 'agent', app_managed: true, engine: 'claude', claude_session_id: '22222222-2222-4222-8222-222222222222' },
    { id: 'ses_ok', title: 'Тихо', kind: 'agent', app_managed: true },
  ]));
  const run = async (_, args) => ({ stdout: JSON.stringify({ data: args[2] === '/api/session/active' ? { ses_busy: { type: 'running' } } : [] }) });
  const outcomes = { ses_fail: 'failed', ses_stop: 'interrupted' };
  const claude = {
    async enqueue() {}, isRunning: () => false, runningIds: () => [], busy: async () => false, account: async () => ({ installed: true, connected: true }),
    async history() { return { messages: [] }; }, async known() { return true; }, async lastOutcome(id) { return outcomes[id] ?? null; },
    async reply() { return null; }, async prompt() { return null; }, async resume() {}, async forget() {},
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, claude });
  const statuses = await registry.agentStatuses();
  assert.deepEqual([statuses.ses_busy, statuses.ses_fail, statuses.ses_stop, statuses.ses_ok], ['running', 'error', 'interrupted', 'idle']);
  await rm(dir, { recursive: true, force: true });
});

test('Claude runner lastOutcome reports the latest user turn status; unknown agents give null', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'outcome-'));
  await writeFile(path.join(dir, 'ses_x.json'), JSON.stringify({ version: 1, session_id: 'ses_x', started_session: null, messages: [
    { id: 'msg_chat_1', role: 'user', kind: 'chat', text: 'a', created: 1, status: 'delivered' },
    { id: 'msg_chat_2', role: 'user', kind: 'chat', text: 'b', created: 2, status: 'failed' }] }));
  const runner = createClaudeRunner({ dataDir: dir, spawnImpl: () => { throw new Error('no spawn'); }, agent: async () => null });
  assert.equal(await runner.lastOutcome('ses_x'), 'failed');
  assert.equal(await runner.lastOutcome('ses_none'), null);
  await rm(dir, { recursive: true, force: true });
});
