import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createApp } from './server.mjs';
import { createFcmTokensStore } from './fcm-tokens.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

test('durable FCM target registers, persists and sends idempotently without token disclosure', async t => {
  const dir = await mkdtemp('/tmp/opencode/fcm-target-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = dir + '/targets.json'; const secret = 'secret-fcm-token-value'; const sent = [];
  const fcmSender = { send: async input => { sent.push(input); return { name: 'projects/agents-ce528/messages/test-message' }; } };
  async function start(store) { const server = createApp({ store: new MemoryQueueStore(), fcmTokensStore: store, fcmSender, chatSessions: { mainId: 'ses_apk_alina' } }); await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); }); return `http://127.0.0.1:${server.address().port}`; }
  const session_id = 'ses_apk_alina'; const request_id = '11111111-1111-4111-8111-111111111111';
  const firstStore = createFcmTokensStore({ file }); const base = await start(firstStore);
  const post = async (url, data) => { const response = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(data) }); return { status: response.status, text: await response.text() }; };
  const registered = await post('/api/fcm/register', { session_id, token: secret }); assert.equal(registered.status, 200); assert.ok(!registered.text.includes(secret)); assert.equal((await stat(file)).mode & 0o777, 0o600);
  const restarted = createFcmTokensStore({ file }); assert.equal(await restarted.target(session_id), secret);
  assert.equal((await post('/api/fcm/send', { session_id, title: 'x', body: 'y', request_id, confirm: false })).status, 400);
  assert.equal((await post('/api/fcm/send', { session_id: 'ses_missing', title: 'x', body: 'y', request_id: '22222222-2222-4222-8222-222222222222', confirm: true })).status, 403); // 07.11: push только основной сессии
  const pushed = await post('/api/fcm/send', { session_id, title: 'координатор · проверка связи', body: 'Push-уведомления работают', request_id, confirm: true }); assert.equal(pushed.status, 200); assert.ok(!pushed.text.includes(secret)); assert.match(pushed.text, /test-message/);
  const duplicate = await post('/api/fcm/send', { session_id, title: 'координатор · проверка связи', body: 'Push-уведомления работают', request_id, confirm: true }); assert.equal(duplicate.status, 200); assert.match(duplicate.text, /"duplicate":true/); assert.equal(sent.length, 1); assert.equal(sent[0].token, secret);
  assert.deepEqual(sent[0].data, { v: '1', kind: 'session', session_id }, 'push carries the contract v1 tap target');
  assert.equal((await post('/api/fcm/send', { session_id, room_id: '../x', title: 'x', body: 'y', request_id: '33333333-3333-4333-8333-333333333333', confirm: true })).status, 400);
});
