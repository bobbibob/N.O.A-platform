import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createHmac, createDecipheriv, createPublicKey, randomBytes, verify } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { encrypt, vapidHeader, pushEndpoint, createWebPush } from './webpush.mjs';

const hkdf = (salt, ikm, info, length) => { const prk = createHmac('sha256', salt).update(ikm).digest(); return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, length); };
// The browser side of RFC 8291: decrypt with the subscription's private key and auth secret.
function decrypt(body, ua, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), data = body.subarray(21 + idlen);
  const ikm = hkdf(auth, ua.computeSecret(asPublic), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce); decipher.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  assert.equal(plain[plain.length - 1], 2, 'last-record padding delimiter'); return plain.subarray(0, -1).toString();
}
const browser = () => { const ua = createECDH('prime256v1'); ua.generateKeys(); const auth = randomBytes(16); return { ua, auth, subscription: { endpoint: 'https://web.push.apple.com/QGuZ' + randomBytes(8).toString('hex'), keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } } }; };

test('aes128gcm (RFC 8291) round trip and VAPID ES256 signature verify with the public key', async () => {
  const { ua, auth, subscription } = browser();
  const message = JSON.stringify({ title: 'координатор', body: 'APK готов', data: { url: 'https://192.0.2.10/alina-latest.apk' } });
  const body = encrypt(message, subscription.keys);
  assert.equal(body.readUInt32BE(16), 4096); assert.equal(body[20], 65);
  assert.equal(decrypt(body, ua, auth), message);
  const push = createWebPush({ dir: join(TEST_ROOT, 'webpush-keys') });
  const publicKey = await push.publicKey();
  assert.equal(Buffer.from(publicKey, 'base64url').length, 65);
  assert.equal((await stat(join(TEST_ROOT, 'webpush-keys', 'webpush-vapid.json'))).mode & 0o777, 0o600, 'VAPID keys are a 0600 secret');
  assert.equal(await createWebPush({ dir: join(TEST_ROOT, 'webpush-keys') }).publicKey(), publicKey, 'keys persist');
  const keys = JSON.parse(await (await import('node:fs/promises')).readFile(join(TEST_ROOT, 'webpush-keys', 'webpush-vapid.json'), 'utf8'));
  const header = vapidHeader(subscription.endpoint, keys, { now: () => 1_791_000_000_000 });
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.equal(k, publicKey);
  const [h, c, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.aud, 'https://web.push.apple.com'); assert.equal(claims.exp, 1_791_000_000 + 12 * 3600); assert.match(claims.sub, /^https:\/\//);
  const raw = Buffer.from(publicKey, 'base64url');
  const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'ES256 signature valid');
});

test('subscriptions: only push-service endpoints, valid keys; send encrypts per subscription, drops 410, keeps others', async () => {
  for (const ok of ['https://web.push.apple.com/abc', 'https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://db5p.notify.windows.com/w/?token=1']) assert.ok(pushEndpoint(ok), ok);
  for (const bad of ['http://web.push.apple.com/a', 'https://evil.example/web.push.apple.com', 'https://web.push.apple.com.evil.example/', 'https://127.0.0.1/', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x']) assert.equal(pushEndpoint(bad), null, bad);
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: !url.includes('gone'), status: url.includes('gone') ? 410 : 201 }; };
  const push = createWebPush({ dir: join(TEST_ROOT, 'webpush-subs'), fetchImpl });
  const a = browser(), b = browser();
  await assert.rejects(push.subscribe({ subscription: { endpoint: 'https://evil.example/x', keys: a.subscription.keys }, session_id: 'ses_main' }), /push-сервиса/);
  await assert.rejects(push.subscribe({ subscription: { endpoint: a.subscription.endpoint, keys: { p256dh: 'x', auth: 'y' } }, session_id: 'ses_main' }), /ключи/);
  await push.subscribe({ subscription: a.subscription, session_id: 'ses_main' });
  await push.subscribe({ subscription: { ...b.subscription, endpoint: 'https://web.push.apple.com/gone' }, session_id: 'ses_main' });
  await push.subscribe({ subscription: browser().subscription, session_id: 'ses_other' });
  assert.equal(await push.count('ses_main'), 2);
  const result = await push.send('ses_main', { title: 'координатор', body: 'тест', data: { url: 'https://192.0.2.10/alina-latest.apk' } });
  assert.deepEqual(result, { sent: 1, targets: 2, removed: 1 });
  assert.equal(calls.length, 2, 'only the session subscriptions');
  const first = calls.find(c => c.url === a.subscription.endpoint);
  assert.equal(first.init.headers['Content-Encoding'], 'aes128gcm'); assert.match(first.init.headers.Authorization, /^vapid t=.+, k=.+/);
  assert.equal(JSON.parse(decrypt(first.init.body, a.ua, a.auth)).body, 'тест');
  assert.equal(await push.count('ses_main'), 1, '410 subscription removed');
  assert.equal((await stat(join(TEST_ROOT, 'webpush-subs', 'webpush-subscriptions.json'))).mode & 0o777, 0o600);
});

test('send retries a dropped connection, timeout, 429/5xx (D-008); 4xx and the last failure are final', async () => {
  const script = { 'https://fcm.googleapis.com/fcm/send/net': ['throw', 'throw', 201], 'https://fcm.googleapis.com/fcm/send/busy': [503, 429, 201],
    'https://fcm.googleapis.com/fcm/send/bad': [400, 201], 'https://fcm.googleapis.com/fcm/send/down': ['throw', 'throw', 'throw', 201] };
  const calls = {};
  const fetchImpl = async (url, init) => {
    calls[url] = (calls[url] || 0) + 1; assert.ok(init.body.length > 86, 'encrypted body on every attempt');
    const step = script[url][calls[url] - 1];
    if (step === 'throw') throw new TypeError('fetch failed');
    return { ok: step < 300, status: step };
  };
  const push = createWebPush({ dir: join(TEST_ROOT, 'webpush-retry'), fetchImpl, retryDelayMs: 1 });
  for (const endpoint of Object.keys(script)) await push.subscribe({ subscription: { ...browser().subscription, endpoint }, session_id: 'ses_retry' });
  assert.deepEqual(await push.send('ses_retry', { title: 't', body: 'b' }), { sent: 2, targets: 4, removed: 0 });
  assert.deepEqual(Object.values(calls), [3, 3, 1, 3], 'net/busy delivered on the 3rd try, 400 not retried, down gives up after 3');
});

test('/api/fcm/send also goes to PWA subscriptions of the session (even without an app token); /api/webpush/* validate', async t => {
  const { createApp } = await import('./server.mjs');
  const { MemoryQueueStore } = await import('./drive-store.mjs');
  const { createFcmTokensStore } = await import('./fcm-tokens.mjs');
  const pushed = [];
  const webPush = { publicKey: async () => 'BPUB', count: async session => (session === 'ses_pwa' ? 1 : 0), send: async (session, message) => { pushed.push({ session, message }); return { sent: 1 }; },
    subscribe: async input => { if (!input?.subscription?.endpoint?.startsWith('https://web.push.apple.com/')) throw Object.assign(new Error('Адрес подписки не от push-сервиса.'), { status: 400 }); return { subscribed: true }; }, unsubscribe: async () => ({ removed: 1 }) };
  const fcmSender = { send: async () => { throw new Error('should not be called without a token'); } };
  const server = createApp({ store: new MemoryQueueStore(), fcmTokensStore: createFcmTokensStore({ file: join(TEST_ROOT, 'fcm-pwa.json') }), fcmSender, webPush, chatSessions: { mainId: 'ses_pwa' } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, data) => { const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(data) }); return { status: response.status, data: await response.json() }; };
  assert.deepEqual((await (await fetch(base + '/api/webpush/key')).json()), { publicKey: 'BPUB' });
  assert.equal((await post('/api/webpush/subscribe', { subscription: { endpoint: 'https://evil.example/x' }, session_id: 'ses_pwa' })).status, 400);
  const sent = await post('/api/fcm/send', { session_id: 'ses_pwa', title: 'координатор', body: 'Готово: https://192.0.2.10/alina-latest.apk', request_id: '66666666-6666-4666-8666-666666666666', confirm: true });
  assert.equal(sent.status, 200); assert.equal(sent.data.web_push, 1);
  assert.deepEqual(pushed[0], { session: 'ses_pwa', message: { title: 'координатор', body: 'Готово: https://192.0.2.10/alina-latest.apk', data: { v: '1', kind: 'link', url: 'https://192.0.2.10/alina-latest.apk', session_id: 'ses_pwa' } } });
  // Решение владельца 07.11: push только от координатора (mainId) — остальным 403, ничего не уходит.
  assert.equal((await post('/api/fcm/send', { session_id: 'ses_none', title: 'x', body: 'y', request_id: '77777777-7777-4777-8777-777777777777', confirm: true })).status, 403, 'не координатор → 403');
  assert.equal(pushed.length, 1);
  for (const asset of ['/manifest.webmanifest', '/sw.js', '/offline.html', '/icon-180.png', '/icon-512.png', '/icon-maskable-512.png', '/pwa.js']) assert.equal((await fetch(base + asset)).status, 200, asset);
  const manifest = await (await fetch(base + '/manifest.webmanifest')).json();
  assert.equal(manifest.display, 'standalone'); assert.equal(manifest.name, 'Око сети'); assert.ok(manifest.icons.some(i => i.purpose === 'maskable' && i.sizes === '512x512'));
});
