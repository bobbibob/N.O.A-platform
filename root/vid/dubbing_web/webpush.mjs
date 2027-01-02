// Web Push for the installed site (PWA on iOS 16.4+ / Android Chrome) without third-party packages:
// VAPID (RFC 8292, ES256 JWT) + message encryption aes128gcm (RFC 8291) on node:crypto.
// Keys: /root/.config/noa/webpush-vapid.json (0600); subscriptions: webpush-subscriptions.json (0600).
// Only push-service endpoints are contacted (no SSRF): Apple, Google FCM, Mozilla, Microsoft.
import { createECDH, createHmac, createCipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as signData } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { configured, publicOrigin } from './netconfig.mjs';

const b64u = buffer => Buffer.from(buffer).toString('base64url');
const WATCH_MS = 90_000;
const unb64u = text => Buffer.from(String(text), 'base64url');
const PUSH_HOSTS = ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com', 'notify.windows.com', 'android.googleapis.com'];

export function pushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 1024) return null;
  let url; try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!PUSH_HOSTS.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return null;
  return url.href;
}

function hkdf(salt, ikm, info, length) {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, length);
}

/** RFC 8291 aes128gcm: one record; returns the body to POST. */
export function encrypt(payload, { p256dh, auth }, { salt = randomBytes(16), ecdh } = {}) {
  if (!ecdh) { ecdh = createECDH('prime256v1'); ecdh.generateKeys(); }   // a fresh sender key per message
  const uaPublic = unb64u(p256dh), authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('Некорректные ключи подписки.');
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21 + asPublic.length);
  salt.copy(header, 0); header.writeUInt32BE(4096, 16); header.writeUInt8(asPublic.length, 20); asPublic.copy(header, 21);
  return Buffer.concat([header, body]);
}

/** VAPID Authorization header for an endpoint (ES256, JOSE raw r||s signature). */
export function vapidHeader(endpoint, keys, { subject = publicOrigin('https://192-0-2-10.sslip.io') || 'mailto:admin@localhost', now = Date.now } = {}) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(now() / 1000) + 12 * 3600, sub: subject }));
  const key = createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const signature = signData('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

export function createWebPush({ dir = '/root/.config/noa', fetchImpl = fetch, now = Date.now, attempts = 3, retryDelayMs = 2000 } = {}) {
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const keyFile = path.join(dir, 'webpush-vapid.json'), subsFile = path.join(dir, 'webpush-subscriptions.json');
  let keys, chain = Promise.resolve();
  async function writeSecret(file, value) { await mkdir(dir, { recursive: true }); await writeFile(file + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 }); await rename(file + '.tmp', file); }
  async function vapid() {
    if (keys) return keys;
    try { keys = JSON.parse(await readFile(keyFile, 'utf8')); if (keys.publicKey && keys.privateJwk) return keys; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privateJwk = pair.privateKey.export({ format: 'jwk' });
    const publicJwk = createPublicKey(pair.privateKey).export({ format: 'jwk' });
    const publicKey = b64u(Buffer.concat([Buffer.from([4]), unb64u(publicJwk.x), unb64u(publicJwk.y)]));
    keys = { publicKey, privateJwk, created: new Date(now()).toISOString() };
    await writeSecret(keyFile, keys);
    return keys;
  }
  async function load() { try { const data = JSON.parse(await readFile(subsFile, 'utf8')); return Array.isArray(data.subscriptions) ? data.subscriptions : []; } catch { return []; } }
  const mutate = fn => { const next = chain.then(async () => { const subs = await load(); const result = await fn(subs); await writeSecret(subsFile, { subscriptions: subs }); return result; }); chain = next.catch(() => {}); return next; };
  return {
    async publicKey() { return (await vapid()).publicKey; },
    async subscribe({ subscription, session_id, ua } = {}) {
      const endpoint = pushEndpoint(subscription?.endpoint);
      const p256dh = subscription?.keys?.p256dh, auth = subscription?.keys?.auth;
      if (!endpoint) throw Object.assign(new Error('Адрес подписки не от push-сервиса.'), { status: 400 });
      if (typeof p256dh !== 'string' || unb64u(p256dh).length !== 65 || typeof auth !== 'string' || unb64u(auth).length !== 16) throw Object.assign(new Error('Некорректные ключи подписки.'), { status: 400 });
      if (typeof session_id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(session_id)) throw Object.assign(new Error('Укажите session_id.'), { status: 400 });
      console.log(`[webpush] subscribe session=${session_id} host=${new URL(endpoint).hostname} ua=${String(ua || '').slice(0, 200)}`);
      return mutate(subs => {
        const index = subs.findIndex(item => item.endpoint === endpoint);
        const entry = { endpoint, keys: { p256dh, auth }, session_id, ua: String(ua || '').slice(0, 200), updated: new Date(now()).toISOString() };
        if (index >= 0) subs[index] = entry; else { if (subs.length >= 50) subs.shift(); subs.push(entry); }
        return { subscribed: true, session_id };
      });
    },
    /** A device tells which chat is open on screen (session_id) or that none is (null); stale after WATCH_MS. */
    async watch(endpoint, session_id) {
      if (session_id !== null && (typeof session_id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(session_id))) throw Object.assign(new Error('Укажите session_id.'), { status: 400 });
      return mutate(subs => { const entry = subs.find(item => item.endpoint === endpoint); if (!entry) return { watching: false }; if (session_id) { entry.open = session_id; entry.open_at = new Date(now()).toISOString(); } else { delete entry.open; delete entry.open_at; } return { watching: !!session_id }; });
    },
    async unsubscribe(endpoint) { return mutate(subs => { const before = subs.length; subs.splice(0, subs.length, ...subs.filter(item => item.endpoint !== endpoint)); return { removed: before - subs.length }; }); },
    async count(session_id) { return (await load()).filter(item => item.session_id === session_id).length; },
    /** Sends {title, body, data} to every PWA subscription of the session; drops gone subscriptions (404/410). */
    async send(session_id, message, { all = false, exceptOpen } = {}) {
      // all: every subscribed device (a reply of any agent); exceptOpen: skip devices that have this chat open right now.
      const targets = (await load()).filter(item => (all || item.session_id === session_id) && !(exceptOpen && item.open === exceptOpen && now() - Date.parse(item.open_at || 0) < WATCH_MS));
      const key = await vapid(); let sent = 0; const gone = [];
      for (const target of targets) {
        const host = new URL(target.endpoint).hostname;
        try {
          // D-008: a dropped connection ("fetch failed"), a timeout, 429 or 5xx is retried; other answers are final.
          let response;
          for (let attempt = 1; ; attempt++) {
            const body = encrypt(JSON.stringify(message), target.keys);
            try {
              response = await fetchImpl(target.endpoint, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: vapidHeader(target.endpoint, key, { now }) }, body, signal: AbortSignal.timeout(15000) });
            } catch (error) {
              if (attempt >= attempts) throw error;
              console.error(`[webpush] send session=${session_id} host=${host} error=${error.message} retry=${attempt}`); await delay(retryDelayMs * attempt); continue;
            }
            if (attempt >= attempts || !(response.status === 429 || response.status >= 500)) break;
            console.error(`[webpush] send session=${session_id} host=${host} status=${response.status} retry=${attempt}`); await delay(retryDelayMs * attempt);
          }
          if (response.status === 404 || response.status === 410) { gone.push(target.endpoint); console.log(`[webpush] send session=${session_id} host=${host} status=${response.status} gone`); }
          else if (response.ok) { sent++; console.log(`[webpush] send session=${session_id} host=${host} status=${response.status} ok`); }
          else console.error(`[webpush] send session=${session_id} host=${host} status=${response.status} failed`);
        } catch (error) { console.error(`[webpush] send session=${session_id} host=${host} error=${error.message}`); }
      }
      if (gone.length) await mutate(subs => { subs.splice(0, subs.length, ...subs.filter(item => !gone.includes(item.endpoint))); });
      return { sent, targets: targets.length, removed: gone.length };
    },
  };
}
