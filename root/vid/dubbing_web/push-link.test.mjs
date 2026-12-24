import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from './server.mjs';
import { createFcmTokensStore } from './fcm-tokens.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { pushLink, linkFromText } from './push-link.mjs';

void TEST_ROOT;
test('push links: only https to allowed hosts, no credentials/ports; first allowed link from the text', () => {
  for (const ok of ['https://192.0.2.10/alina-latest.apk', 'https://192.0.2.20/', 'https://drive.google.com/drive/folders/1zyX', 'https://docs.google.com/document/d/x', 'https://github.com/example/noa-platform/actions/runs/1'])
    assert.equal(pushLink(ok), ok, ok);
  for (const bad of ['http://192.0.2.10/alina-latest.apk', 'https://evil.example/a.apk', 'https://192.0.2.10.evil.example/', 'https://user:pw@github.com/', 'https://github.com:8443/', 'javascript:alert(1)', 'https://github.com/a b', 'https://drive.google.com/"x', '', 42, 'https://' + 'a'.repeat(2050)])
    assert.equal(pushLink(bad), null, String(bad).slice(0, 60));
  assert.equal(linkFromText('Ссылка: https://192.0.2.10/alina-latest.apk — установи поверх.'), 'https://192.0.2.10/alina-latest.apk');
  assert.equal(linkFromText('**https://192.0.2.10/alina-latest.apk**'), 'https://192.0.2.10/alina-latest.apk', 'markdown stars are not part of the link');
  assert.equal(linkFromText('см. https://evil.example/x и потом https://github.com/example/noa-platform.'), 'https://github.com/example/noa-platform', 'external links are skipped');
  assert.equal(linkFromText('без ссылок'), null);
});

test('/api/fcm/send: explicit url → kind "link" with the chat kept; disallowed url → 400; link in the text is used; external text link is not', async t => {
  const dir = await mkdtemp('/tmp/opencode/push-link-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const sent = [];
  const fcmSender = { send: async input => { sent.push(input); return { name: 'projects/agents-ce528/messages/m' + sent.length }; } };
  const store = createFcmTokensStore({ file: dir + '/targets.json' });
  const server = createApp({ store: new MemoryQueueStore(), fcmTokensStore: store, fcmSender, chatSessions: { mainId: 'ses_apk_alina' } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, data) => { const response = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(data) }); return { status: response.status, text: await response.text() }; };
  const session_id = 'ses_apk_alina';
  assert.equal((await post('/api/fcm/register', { session_id, token: 'device-token' })).status, 200);
  let n = 0; const rid = () => `44444444-4444-4444-8444-${String(++n).padStart(12, '0')}`;
  assert.equal((await post('/api/fcm/send', { session_id, title: 'координатор', body: 'APK готов', url: 'https://192.0.2.10/alina-latest.apk', request_id: rid(), confirm: true })).status, 200);
  assert.deepEqual(sent.at(-1).data, { v: '1', kind: 'link', url: 'https://192.0.2.10/alina-latest.apk', session_id });
  for (const url of ['http://192.0.2.10/a.apk', 'https://evil.example/a.apk', 'javascript:alert(1)', 7]) {
    const before = sent.length;
    assert.equal((await post('/api/fcm/send', { session_id, title: 'x', body: 'y', url, request_id: rid(), confirm: true })).status, 400, String(url));
    assert.equal(sent.length, before, 'nothing sent for a rejected url');
  }
  assert.equal((await post('/api/fcm/send', { session_id, title: 'координатор', body: 'Ссылка: https://192.0.2.10/alina-latest.apk — установи поверх.', request_id: rid(), confirm: true })).status, 200);
  assert.equal(sent.at(-1).data.kind, 'link'); assert.equal(sent.at(-1).data.url, 'https://192.0.2.10/alina-latest.apk');
  assert.equal((await post('/api/fcm/send', { session_id, title: 'координатор', body: 'Смотри https://evil.example/x', request_id: rid(), confirm: true })).status, 200);
  assert.deepEqual(sent.at(-1).data, { v: '1', kind: 'session', session_id }, 'external link in the text: tap opens the chat');
  assert.equal((await post('/api/fcm/send', { session_id, room_id: 'room_1', title: 'x', body: 'y', url: 'https://github.com/example/noa-platform', request_id: rid(), confirm: true })).status, 200);
  assert.deepEqual(sent.at(-1).data, { v: '1', kind: 'link', url: 'https://github.com/example/noa-platform', session_id, room_id: 'room_1' });
});
