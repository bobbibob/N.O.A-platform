import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const b64 = value => Buffer.from(value).toString('base64url');
// D-044: без таймаута зависшая сеть держала push-цепочку бесконечно.
const FETCH_TIMEOUT_MS = 15_000;
async function timedFetch(url, options, timeoutMs) {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw Object.assign(new Error(`Google не ответил за ${Math.round(timeoutMs / 1000)} с.`), { status: 504 });
    throw error;
  }
}

// Minimal FCM HTTP v1 sender using the protected service-account file.
// No new dependencies; private key never leaves this module / Google token endpoint.
export function createFcmSender({ serviceAccountFile = '/root/.config/noa/fcm-service-account.json', timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  let account;
  try { account = JSON.parse(readFileSync(serviceAccountFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (account && (typeof account.project_id !== 'string' || typeof account.client_email !== 'string' || typeof account.private_key !== 'string' || typeof account.token_uri !== 'string')) throw new Error('Invalid service account file');
  let cached = null;
  async function accessToken() {
    if (cached && cached.expires > Date.now() + 60_000) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const header = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64(JSON.stringify({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: account.token_uri, iat: now, exp: now + 3600 }));
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const signature = signer.sign(account.private_key, 'base64url');
    const response = await timedFetch(account.token_uri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${signature}` }) }, timeoutMs);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) throw new Error('Google auth rejected the service account.');
    cached = { token: data.access_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
    return cached.token;
  }
  return {
    enabled: Boolean(account),
    projectId: account?.project_id,
    // data (optional): string map so the app opens the right chat/room on tap (session_id, room_id).
    async send({ token, title, body, data: extra }) {
      if (!account) throw Object.assign(new Error('Push-отправка не настроена.'), { status: 503 });
      if (typeof token !== 'string' || !token.trim() || token.length > 4096) throw Object.assign(new Error('Укажите FCM token.'), { status: 400 });
      if (typeof title !== 'string' || !title.trim() || title.length > 200) throw Object.assign(new Error('Укажите заголовок до 200 символов.'), { status: 400 });
      if (typeof body !== 'string' || !body.trim() || body.length > 1000) throw Object.assign(new Error('Укажите текст до 1000 символов.'), { status: 400 });
      const access = await accessToken();
      const response = await timedFetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
        // Data-only, high priority: the app always builds the notification itself (AgentFirebaseMessagingService.onMessageReceived),
        // so title/body ride in data and the sender avatar (data.icon_id) + chat deep-link work even when backgrounded.
        body: JSON.stringify({ message: { token: token.trim(), data: { ...(extra || {}), title: title.trim(), body: body.trim() }, android: { priority: 'high' } } }),
      }, timeoutMs);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(data.error?.message || 'FCM отклонил отправку.'), { status: response.status === 404 ? 404 : 502 });
      return { name: data.name };
    },
  };
}
