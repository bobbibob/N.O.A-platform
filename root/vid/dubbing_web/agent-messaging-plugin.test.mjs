import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createAgentMessagingPlugin } from './agent-messaging-plugin.mjs';

test('V2 tool verifies sender and hops without an hourly message cap', async t => {
  const root = await mkdtemp('/tmp/opencode/web-tool-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = path.join(root, 'web-agents');
  const agents = ['ses_web_a', 'ses_web_b', 'ses_web_c'].map((id, index) => ({ id, title: `Агент ${index}`, kind: 'agent', app_managed: true, root, directory: path.join(base, `agent-test-${index}`) }));
  for (const entry of agents) {
    await mkdir(entry.directory, { recursive: true });
    await writeFile(path.join(entry.directory, '.alina-web-agent.json'), JSON.stringify({ id: entry.id }));
  }
  agents.push({ id: 'ses_discovered', title: 'Чужой', kind: 'agent' });
  const registryFile = path.join(root, 'sessions.json');
  await writeFile(registryFile, JSON.stringify(agents));
  const mainSessionFile = path.join(root, 'main-session-id');
  await writeFile(mainSessionFile, 'ses_main');
  let tool, history = [], locationOverride;
  const sent = [];
  const ctx = {
    tool: { transform: async callback => callback({ namespace: () => {}, add: value => { tool = value; } }) },
    session: {
      get: async ({ sessionID }) => ({ location: { directory: locationOverride || (sessionID === 'ses_main' ? root : agents.find(entry => entry.id === sessionID)?.directory) } }),
      context: async () => history,
      synthetic: async input => { sent.push(input); return { sessionID: input.sessionID, type: 'synthetic' }; },
    },
  };
  await createAgentMessagingPlugin({ root, registryFile, mainSessionFile, now: () => 100_000 }).setup(ctx);
  const call = (to_id, invocation = { sessionID: 'ses_web_a' }, text = 'Проверь') => tool.execute({ to_id, text }, invocation);
  assert.equal(tool.options.namespace, 'web_agents');
  await assert.rejects(call('ses_web_b', { sessionID: 'ses_private' }), /зарегистрированные/);
  await assert.rejects(call('ses_discovered'), /зарегистрированные/);
  await assert.rejects(call('ses_web_a'), /Некорректный/);
  await assert.rejects(call('../ses_web_b'), /Некорректный/);
  assert.equal(sent.length, 0);
  const delivered = await call('ses_web_b');
  assert.match(delivered.content, /доставлено/);
  assert.equal(sent[0].sessionID, 'ses_web_b'); assert.equal(sent[0].metadata.from_id, 'ses_web_a'); assert.equal(sent[0].metadata.hop, 0);
  assert.equal(sent[0].delivery, 'queue'); assert.equal(sent[0].resume, true);
  await call('ses_main');
  assert.equal(sent[1].sessionID, 'ses_main');
  await call('ses_web_c', { sessionID: 'ses_main' });
  assert.equal(sent[2].metadata.from_id, 'ses_main');
  history = [{ type: 'synthetic', metadata: { source: 'alina-dubbing-web-agent', hop: 0 } }];
  await call('ses_web_c', { sessionID: 'ses_web_b' });
  assert.equal(sent[3].metadata.hop, 1);
  // Cap is MAX_RELAY_HOPS = 60 (owner 18.10.2026): hop 59 -> 60 still passes, hop 60 -> 61 is refused.
  history = [{ type: 'synthetic', metadata: { source: 'alina-dubbing-web-agent', hop: 59 } }];
  await call('ses_web_c');
  assert.equal(sent[4].metadata.hop, 60);
  history = [{ type: 'synthetic', metadata: { source: 'alina-dubbing-web-agent', hop: 60 } }];
  await assert.rejects(call('ses_web_c'), /цепочка/);
  history = [];
  await call('ses_web_b');
  for (let i = 0; i < 12; i++) await call('ses_web_b');
  assert.equal(sent.length, 18);
  // Directory drift is NOT a security signal: an agent that cd'd away from its registered home
  // folder (e.g. связной into vps2_project to manage VPS2) must still be able to message. The old
  // code compared the live session directory to the registry home and threw «не совпадает»,
  // permanently bricking legitimate replies. sessionID is server-owned/unforgeable and managed()
  // already validated the registry, so this delivers.
  locationOverride = '/tmp/foreign';
  const drifted = await call('ses_web_b');
  assert.match(drifted.content, /доставлено/);
  locationOverride = undefined;
});
