import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuota } from './elevenlabs-quota.mjs';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

// The isolation guard points ELEVENLABS_KEY_FILE at a missing temp file so that a DEFAULT createQuota() can
// never read the real key. createQuota() lets that env win over an injected keyFile, so these tests (which
// inject a temp key and a fake fetch) clear it for their own duration and restore it afterwards.
const guardKeyFile = process.env.ELEVENLABS_KEY_FILE;
test.before(() => { delete process.env.ELEVENLABS_KEY_FILE; });
test.after(() => { process.env.ELEVENLABS_KEY_FILE = guardKeyFile; });

async function keyFile() {
  const file = join(await mkdtemp(join(tmpdir(), 'quota-key-')), 'key');
  await writeFile(file, 'test-key'); return file;
}

// Hang guard: a stuck check fails this test within 30 s instead of spinning the whole suite.
test('quota reports exhaustion and never leaks the key or claims exhaustion on failure', { timeout: 30_000 }, async () => {
  const key = await keyFile();
  const full = createQuota({ keyFile: key, fetchImpl: async () => ({ ok: true, json: async () => ({ character_limit: 10000, character_count: 10000, tier: 'starter' }) }) });
  const empty = await full();
  assert.deepEqual(empty, { known: true, exhausted: true, remaining_chars: 0, limit_chars: 10000, used_chars: 10000, tier: 'starter', checked_at: empty.checked_at });
  const partial = createQuota({ keyFile: key, fetchImpl: async () => ({ ok: true, json: async () => ({ character_limit: 10000, character_count: 2500 }) }) });
  const state = await partial(); assert.equal(state.exhausted, false); assert.equal(state.remaining_chars, 7500); assert.equal(state.tier, null);
  assert.ok(!JSON.stringify(state).includes('xi-api-key'));
  const failing = createQuota({ keyFile: key, fetchImpl: async () => { throw new Error('offline'); } });
  const unknown = await failing();
  assert.deepEqual(unknown, { known: false, exhausted: false, checked_at: unknown.checked_at });
});

test('quota endpoint respects login and caches concurrent checks', { timeout: 30_000 }, async t => {
  let calls = 0;
  const quota = createQuota({ keyFile: await keyFile(), fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ character_limit: 100, character_count: 10 }) }; } });
  // Isolated session file: without it createApp persists the test login into the LIVE web-sessions.json.
  const sessionFile = join(await mkdtemp(join(tmpdir(), 'quota-sessions-')), 'web-sessions.json');
  const server = createApp({ store: new MemoryQueueStore(), authPassword: 'test-password-long-enough', quota, sessionFile });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/quota`;
  // Every response body is read: an unread body on a socket that teardown destroys is a known way to wedge
  // Node 18's fetch client; reading it costs nothing and changes no assertion.
  const denied = await fetch(base); await denied.text();
  const login = await fetch(base.replace('/api/quota', '/api/login'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-password-long-enough' }) });
  await login.text();
  const cookie = '';
  const [a, b] = await Promise.all([fetch(base, { headers: { Cookie: cookie } }), fetch(base, { headers: { Cookie: cookie } })]);
  assert.equal((await a.json()).remaining_chars, 90); assert.equal((await b.json()).remaining_chars, 90);
  assert.equal(calls, 1);
});
