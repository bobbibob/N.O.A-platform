// Access scheme (#16): open by default; owner can close it. Closed access = passkey (fingerprint,
// WebAuthn) with the password as fallback. One identity (user handle) holds several passkeys, so a
// fingerprint works on other devices: synced (resident) passkeys travel with the platform account,
// and the owner can additionally enroll every device on the same identity.
import { createHash, createPublicKey, randomBytes, randomUUID, scryptSync, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

const b64u = buffer => Buffer.from(buffer).toString('base64url');
const sha256 = data => createHash('sha256').update(data).digest();

// Minimal CBOR reader: enough for attestationObject and COSE keys.
function cborRead(buf, state = { i: 0 }) {
  const head = buf[state.i++];
  const major = head >> 5;
  let info = head & 31;
  const length = () => {
    if (info < 24) return info;
    if (info === 24) return buf[state.i++];
    if (info === 25) { const n = buf.readUInt16BE(state.i); state.i += 2; return n; }
    if (info === 26) { const n = buf.readUInt32BE(state.i); state.i += 4; return n; }
    throw new Error('Неподдерживаемый CBOR.');
  };
  if (major === 0) return length();
  if (major === 1) return -1 - length();
  if (major === 2 || major === 3) {
    const n = length(); const slice = buf.subarray(state.i, state.i + n); state.i += n;
    return major === 2 ? Buffer.from(slice) : slice.toString('utf8');
  }
  if (major === 4) { const n = length(); return Array.from({ length: n }, () => cborRead(buf, state)); }
  if (major === 5) { const n = length(); const map = new Map(); for (let k = 0; k < n; k++) map.set(cborRead(buf, state), cborRead(buf, state)); return map; }
  if (major === 7) { if (info === 20) return false; if (info === 21) return true; if (info === 22) return null; }
  throw new Error('Неподдерживаемый CBOR.');
}

function coseToSpki(cose) {
  const alg = cose.get(3);
  let jwk;
  if (cose.get(1) === 2 && alg === -7 && cose.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) };
  else if (cose.get(1) === 3 && alg === -257) jwk = { kty: 'RSA', n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) };
  else throw new Error('Алгоритм ключа не поддерживается.');
  return { alg, spki: createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'der' }).toString('base64') };
}

export function deviceLabel(ua = '') {
  const android = /Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/[^;)]*)?[;)]/.exec(ua);
  if (android && !/^(K|wv)$/.test(android[1].trim())) return `Android ${android[1].trim()}`.slice(0, 40);
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad/.test(ua)) return /iPad/.test(ua) ? 'iPad' : 'iPhone';
  if (/Mac OS X|Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Устройство';
}

export function createAccess({ file = null, initialOpen = false, now = Date.now, resident = true } = {}) {
  let state = { open: initialOpen, user_handle: b64u(randomBytes(32)), credentials: [] };
  const challenges = new Map();
  let write = Promise.resolve();
  async function load() {
    if (!file) return;
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (typeof saved.open === 'boolean') state.open = saved.open;
      if (typeof saved.user_handle === 'string') state.user_handle = saved.user_handle;
      if (Array.isArray(saved.credentials)) state.credentials = saved.credentials.filter(item => item && typeof item.id === 'string' && typeof item.spki === 'string');
      if (saved.pin && typeof saved.pin.salt === 'string' && typeof saved.pin.hash === 'string') state.pin = { salt: saved.pin.salt, hash: saved.pin.hash };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  function save() {
    if (!file) return Promise.resolve();
    const snapshot = JSON.stringify(state);
    const next = write.then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${randomUUID()}.tmp`;
      await writeFile(temporary, snapshot, { mode: 0o600 });
      await rename(temporary, file);
    });
    write = next.catch(() => {});
    return next;
  }
  function issue(kind) {
    for (const [key, value] of challenges) if (value.until < now()) challenges.delete(key);
    if (challenges.size > 200) challenges.clear();
    const challenge = b64u(randomBytes(32));
    challenges.set(challenge, { kind, until: now() + 300_000 });
    return challenge;
  }
  // Consumes the challenge (single use) and validates clientDataJSON; returns {rpId, clientData}.
  function checkClient(clientDataB64, kind, origin) {
    const raw = Buffer.from(String(clientDataB64 || ''), 'base64url');
    let clientData;
    try { clientData = JSON.parse(raw.toString('utf8')); } catch { throw new Error('Некорректные данные.'); }
    const entry = challenges.get(clientData.challenge);
    challenges.delete(clientData.challenge);
    if (!entry || entry.kind !== kind || entry.until < now()) throw new Error('Запрос устарел, повторите.');
    if (clientData.type !== (kind === 'create' ? 'webauthn.create' : 'webauthn.get')) throw new Error('Неверный тип запроса.');
    if (!origin || clientData.origin !== origin.origin) throw new Error('Неверный адрес сайта.');
    return { raw, clientData };
  }
  // 4-digit PIN (owner 09.11): only a salted scrypt hash is stored; 5 wrong tries -> 1 minute pause, never a permanent lock.
  const PIN_TRIES = 5, PIN_PAUSE_MS = 60_000;
  let pinFails = 0, pinPausedUntil = 0;
  const pinHash = (pin, salt) => scryptSync(String(pin), Buffer.from(salt, 'base64'), 32);
  const pinPause = () => Math.max(0, Math.ceil((pinPausedUntil - now()) / 1000));
  function checkPin(pin) {
    const wait = pinPause();
    if (wait) { const error = new Error(`Слишком много попыток. Подождите ${wait} с.`); error.status = 429; throw error; }
    if (!state.pin) throw new Error('ПИН не задан.');
    const ok = /^\d{4}$/.test(String(pin ?? '')) && timingSafeEqual(pinHash(pin, state.pin.salt), Buffer.from(state.pin.hash, 'base64'));
    if (ok) { pinFails = 0; return true; }
    pinFails += 1;
    if (pinFails >= PIN_TRIES) { pinFails = 0; pinPausedUntil = now() + PIN_PAUSE_MS; const error = new Error('Неверный ПИН. Слишком много попыток — подождите 60 с.'); error.status = 429; throw error; }
    throw new Error(`Неверный ПИН. Осталось попыток: ${PIN_TRIES - pinFails}.`);
  }
  const publicList = () => state.credentials.map(({ id, name, created, last_used }) => ({ id, name, created, last_used }));
  return {
    load,
    isOpen: () => state.open,
    info: () => ({ open: state.open, passkeys: state.credentials.length, pin: Boolean(state.pin) }),
    hasPin: () => Boolean(state.pin),
    checkPin,
    async setPin(pin) {
      if (!/^\d{4}$/.test(String(pin ?? ''))) throw new Error('ПИН — ровно 4 цифры.');
      const salt = randomBytes(16).toString('base64');
      state.pin = { salt, hash: pinHash(pin, salt).toString('base64') };
      pinFails = 0; pinPausedUntil = 0;
      await save();
    },
    list: publicList,
    async setOpen(open) { state.open = Boolean(open); await save(); },
    registerOptions(origin, device = 'Устройство') {
      // Сообщение 12: в выборе ключей Android видно, чей это ключ и откуда, а не три одинаковых «Владелец».
      const label = `ОКО СЕТИ · ${String(device).slice(0, 40)} · ${new Date().toISOString().slice(0, 10)}`;
      return {
        challenge: issue('create'),
        rp: { id: origin.rpId, name: 'ОКО СЕТИ' },
        user: { id: state.user_handle, name: label, displayName: label },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        // #26: Android Credential Manager fails (UnknownError) on residentKey 'required' + attachment 'platform'; 'preferred' without attachment works everywhere.
        authenticatorSelection: resident ? { residentKey: 'preferred', requireResidentKey: false, userVerification: 'required' } : { residentKey: 'discouraged', userVerification: 'required', authenticatorAttachment: 'platform' },
        excludeCredentials: state.credentials.map(item => ({ type: 'public-key', id: item.id })),
        attestation: 'none', timeout: 120_000,
      };
    },
    async registerFinish(input, origin, name) {
      const { clientData } = checkClient(input?.clientDataJSON, 'create', origin);
      void clientData;
      const attestation = cborRead(Buffer.from(String(input.attestationObject || ''), 'base64url'));
      const authData = attestation instanceof Map ? attestation.get('authData') : null;
      if (!Buffer.isBuffer(authData) || authData.length < 55) throw new Error('Некорректная регистрация.');
      if (!authData.subarray(0, 32).equals(sha256(origin.rpId))) throw new Error('Неверный домен ключа.');
      const flags = authData[32];
      if (!(flags & 0x01) || !(flags & 0x04) || !(flags & 0x40)) throw new Error('Нужна проверка отпечатком.');
      const idLength = authData.readUInt16BE(53);
      const credentialId = b64u(authData.subarray(55, 55 + idLength));
      if (input.id && input.id !== credentialId) throw new Error('Идентификатор не совпал.');
      if (state.credentials.some(item => item.id === credentialId)) throw new Error('Этот ключ уже добавлен.');
      if (state.credentials.length >= 20) throw new Error('Слишком много ключей.');
      const { alg, spki } = coseToSpki(cborRead(authData.subarray(55 + idLength)));
      const created = new Date(now()).toISOString();
      state.credentials.push({ id: credentialId, name: String(name || 'Устройство').slice(0, 60), alg, spki, counter: authData.readUInt32BE(33), created, last_used: null });
      await save();
      return { id: credentialId };
    },
    loginOptions(origin) {
      return { challenge: issue('get'), rpId: origin.rpId, userVerification: 'required', timeout: 120_000, allowCredentials: state.credentials.map(item => ({ type: 'public-key', id: item.id })) };
    },
    async loginFinish(input, origin) {
      const { raw } = checkClient(input?.clientDataJSON, 'get', origin);
      const credential = state.credentials.find(item => item.id === input.id);
      if (!credential) throw new Error('Ключ не привязан.');
      const authData = Buffer.from(String(input.authenticatorData || ''), 'base64url');
      if (authData.length < 37 || !authData.subarray(0, 32).equals(sha256(origin.rpId))) throw new Error('Неверный домен ключа.');
      if (!(authData[32] & 0x01) || !(authData[32] & 0x04)) throw new Error('Нужна проверка отпечатком.');
      const key = createPublicKey({ key: Buffer.from(credential.spki, 'base64'), format: 'der', type: 'spki' });
      const ok = cryptoVerify('sha256', Buffer.concat([authData, sha256(raw)]), key, Buffer.from(String(input.signature || ''), 'base64url'));
      if (!ok) throw new Error('Подпись не прошла.');
      const counter = authData.readUInt32BE(33);
      if (counter && credential.counter && counter <= credential.counter) throw new Error('Ключ клонирован или повтор.');
      if (counter) credential.counter = counter;
      credential.last_used = new Date(now()).toISOString();
      await save();
      return { id: credential.id };
    },
    async remove(id) {
      const before = state.credentials.length;
      state.credentials = state.credentials.filter(item => item.id !== id);
      if (state.credentials.length === before) return false;
      await save();
      return true;
    },
  };
}
