import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign, randomBytes } from 'node:crypto';
import { createApp } from './server.mjs';
import { createAccess, deviceLabel } from './access.mjs';

const b64u = b => Buffer.from(b).toString('base64url');
const sha = d => createHash('sha256').update(d).digest();
const cbor = {
  uint: (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]),
  bytes: b => Buffer.concat([cbor.uint(2, b.length), b]),
  text: t => Buffer.concat([cbor.uint(3, Buffer.byteLength(t)), Buffer.from(t)]),
  neg: n => cbor.uint(1, -1 - n),
};
// Software authenticator (ES256, resident, user-verified).
function authenticator(origin) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const id = randomBytes(16); let counter = 0;
  const rpHash = sha(new URL(origin).hostname);
  const cose = Buffer.concat([Buffer.from([0xa5]), cbor.uint(0, 1), cbor.uint(0, 2), cbor.uint(0, 3), cbor.neg(-7), cbor.neg(-1), cbor.uint(0, 1), cbor.neg(-2), cbor.bytes(Buffer.from(jwk.x, 'base64url')), cbor.neg(-3), cbor.bytes(Buffer.from(jwk.y, 'base64url'))]);
  const counterBuf = () => { const b = Buffer.alloc(4); b.writeUInt32BE(counter); return b; };
  return {
    id: b64u(id),
    create(challenge, type = 'webauthn.create') {
      const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge, origin }));
      const idLen = Buffer.alloc(2); idLen.writeUInt16BE(id.length);
      const authData = Buffer.concat([rpHash, Buffer.from([0x45]), counterBuf(), Buffer.alloc(16), idLen, id, cose]);
      const att = Buffer.concat([Buffer.from([0xa3]), cbor.text('fmt'), cbor.text('none'), cbor.text('attStmt'), Buffer.from([0xa0]), cbor.text('authData'), cbor.bytes(authData)]);
      return { id: b64u(id), clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(att) };
    },
    get(challenge, { flags = 0x05, bump = true } = {}) {
      if (bump) counter++;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
      const authData = Buffer.concat([rpHash, Buffer.from([flags]), counterBuf()]);
      const signature = sign('sha256', Buffer.concat([authData, sha(clientDataJSON)]), privateKey);
      return { id: b64u(id), clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature) };
    },
  };
}

async function start(extra = {}) {
  const access = createAccess({ initialOpen: true });
  const server = createApp({ access, ...extra });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${server.address().port}`;
  const base = `http://${host}`;
  let cookie = '';
  const call = async (method, url, body, opts = {}) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(opts.nocookie ? {} : { cookie }) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set && !opts.nocookie) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return { server, access, call, origin: base, close: () => server.close(), reset: () => { cookie = ''; } };
}

const enroll = async (t, device, extra = {}) => {
  const options = (await t.call('POST', '/api/passkey/register/options', {})).data;
  return t.call('POST', '/api/passkey/register', { register: device.create(options.challenge), name: 'Телефон', ...extra });
};
const assertion = async (t, device) => ({ assertion: device.get((await t.call('POST', '/api/access/confirm/options', {})).data.challenge) });

test('open by default without password; closing requires an enrolled fingerprint, no password path', async () => {
  const t = await start();
  assert.equal((await t.call('GET', '/api/session', null, { nocookie: true })).data.authenticated, true);
  assert.equal((await t.call('POST', '/api/access/close', {})).status, 400);
  assert.equal((await t.call('POST', '/api/access/close', { confirm: true })).status, 409); // no fingerprint enrolled yet
  assert.equal((await t.call('POST', '/api/access/close', { confirm: true, password: 'anything' })).status, 409);
  assert.equal(t.access.isOpen(), true);
  t.close();
});

test('bootstrap: first close enrolls the fingerprint; later close/open need an assertion', async () => {
  const t = await start();
  const device = authenticator(t.origin);
  const options = (await t.call('POST', '/api/passkey/register/options', {})).data;
  const closed = await t.call('POST', '/api/access/close', { confirm: true, register: device.create(options.challenge), name: 'Mac' });
  assert.equal(closed.status, 200); assert.equal(closed.data.open, false); assert.equal(closed.data.passkeys, 1);
  assert.equal((await t.call('POST', '/api/access/open', {})).status, 403);
  const stale = await assertion(t, device);
  assert.equal((await t.call('POST', '/api/access/open', stale)).data.open, true);
  assert.equal((await t.call('POST', '/api/access/open', stale)).status, 403); // replay refused
  assert.equal((await t.call('POST', '/api/access/close', { confirm: true, ...(await assertion(t, device)) })).data.open, false);
  const stranger = authenticator(t.origin); const o = (await t.call('POST', '/api/access/confirm/options', {})).data;
  assert.equal((await t.call('POST', '/api/access/open', { assertion: stranger.get(o.challenge) })).status, 403);
  const noUv = (await t.call('POST', '/api/access/confirm/options', {})).data;
  assert.equal((await t.call('POST', '/api/access/open', { assertion: device.get(noUv.challenge, { flags: 0x01 }) })).status, 403);
  assert.equal(t.access.isOpen(), false);
  t.close();
});

test('fingerprint (passkey) login works for several devices on one identity', async () => {
  const t = await start();
  const devices = [authenticator(t.origin), authenticator(t.origin)];
  assert.equal((await enroll(t, devices[0])).status, 200); // first fingerprint: no confirmation yet
  assert.equal((await t.call('POST', '/api/passkey/register', { register: {}, name: 'x' })).status, 403); // later ones need confirmation
  assert.equal((await enroll(t, devices[1], await assertion(t, devices[0]))).status, 200);
  assert.equal((await t.call('GET', '/api/access')).data.credentials.length, 2);
  await t.call('POST', '/api/access/close', { confirm: true, ...(await assertion(t, devices[1])) });
  t.reset();
  for (const device of devices) {
    const options = (await t.call('POST', '/api/passkey/login/options', {})).data;
    const login = await t.call('POST', '/api/passkey/login', device.get(options.challenge));
    assert.equal(login.status, 200);
    assert.equal((await t.call('GET', '/api/session')).data.authenticated, true);
    t.reset();
  }
  t.close();
});

test('passkey login rejects replay, wrong origin, missing user verification, forged signature', async () => {
  const t = await start();
  const device = authenticator(t.origin);
  await enroll(t, device);
  await t.call('POST', '/api/access/close', { confirm: true, ...(await assertion(t, device)) }); t.reset();
  const o1 = (await t.call('POST', '/api/passkey/login/options', {})).data;
  const proof = device.get(o1.challenge);
  assert.equal((await t.call('POST', '/api/passkey/login', proof)).status, 200); t.reset();
  assert.equal((await t.call('POST', '/api/passkey/login', proof)).status, 401); // challenge is single-use
  const o2 = (await t.call('POST', '/api/passkey/login/options', {})).data;
  assert.equal((await t.call('POST', '/api/passkey/login', device.get(o2.challenge, { flags: 0x01 }))).status, 401); // no UV
  const o3 = (await t.call('POST', '/api/passkey/login/options', {})).data;
  const other = authenticator(t.origin); const forged = other.get(o3.challenge); forged.id = device.id;
  assert.equal((await t.call('POST', '/api/passkey/login', forged)).status, 401);
  const evil = authenticator('http://evil.example'); const o4 = (await t.call('POST', '/api/passkey/login/options', {})).data;
  assert.equal((await t.call('POST', '/api/passkey/login', { ...evil.get(o4.challenge), id: device.id })).status, 401);
  assert.equal((await t.call('GET', '/api/session')).data.authenticated, false);
  assert.equal((await t.call('POST', '/api/passkey/register/options', {})).status, 401); // enrolling needs a session
  t.close();
});

test('access state persists in a 0600 file', async () => {
  const { mkdtemp, stat } = await import('node:fs/promises'); const { tmpdir } = await import('node:os'); const path = await import('node:path');
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'acc-')), 'web-access.json');
  const a = createAccess({ file, initialOpen: true }); await a.load(); assert.equal(a.isOpen(), true);
  await a.setOpen(false);
  const b = createAccess({ file, initialOpen: true }); await b.load(); assert.equal(b.isOpen(), false);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test('app lock (#26): platform-style key registers and unlocks; separate from access; wrong key and replay rejected', async () => {
  const t = await start();
  const device = authenticator(t.origin), other = authenticator(t.origin);
  assert.equal((await t.call('POST', '/api/lock/unlock/options', {})).status, 404); // no keys: app opens as before
  const options = (await t.call('POST', '/api/lock/register/options', {})).data;
  assert.equal(options.authenticatorSelection.authenticatorAttachment, 'platform'); // lock-only: web-access options have no attachment (#26)
  assert.equal((await t.call('POST', '/api/lock/register', { ...device.create(options.challenge), name: 'Телефон' })).status, 200);
  assert.equal((await t.call('GET', '/api/lock')).data.keys.length, 1);
  assert.equal((await t.call('GET', '/api/access')).data.credentials.length, 0); // not mixed with closed-access keys
  const unlock = (await t.call('POST', '/api/lock/unlock/options', {})).data;
  assert.equal(unlock.allowCredentials[0].id, device.id);
  const proof = device.get(unlock.challenge);
  assert.equal((await t.call('POST', '/api/lock/unlock', proof)).status, 200);
  assert.notEqual((await t.call('POST', '/api/lock/unlock', proof)).status, 200); // replay
  const again = (await t.call('POST', '/api/lock/unlock/options', {})).data;
  assert.notEqual((await t.call('POST', '/api/lock/unlock', other.get(again.challenge))).status, 200);
  assert.equal((await t.call('DELETE', `/api/lock/${device.id}`)).status, 200);
  assert.equal((await t.call('GET', '/api/lock')).data.keys.length, 0);
  t.close();
});

test('PIN (09.11): only a salted scrypt hash is stored; 5 wrong tries -> 1 minute pause, then retry works', async () => {
  const { mkdtemp, readFile } = await import('node:fs/promises'); const { tmpdir } = await import('node:os'); const path = await import('node:path');
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'acc-')), 'web-access.json');
  let clock = 1_000_000;
  const a = createAccess({ file, initialOpen: true, now: () => clock }); await a.load();
  assert.equal(a.info().pin, false);
  await assert.rejects(a.setPin('12a4'), /4 цифры/); await assert.rejects(a.setPin('12345'), /4 цифры/);
  await a.setPin('4821');
  assert.equal(a.info().pin, true);
  const saved = await readFile(file, 'utf8');
  assert.ok(!saved.includes('4821')); assert.ok(JSON.parse(saved).pin.salt && JSON.parse(saved).pin.hash);
  const b = createAccess({ file, now: () => clock }); await b.load();
  assert.equal(b.checkPin('4821'), true);
  for (let i = 1; i <= 4; i++) assert.throws(() => b.checkPin('0000'), new RegExp(`Осталось попыток: ${5 - i}`));
  assert.throws(() => b.checkPin('0000'), error => error.status === 429);
  assert.throws(() => b.checkPin('4821'), error => error.status === 429 && /Подождите 60 с/.test(error.message)); // paused even for the right PIN
  clock += 60_001;
  assert.equal(b.checkPin('4821'), true);
});

test('PIN over HTTP: close allowed with PIN only, PIN login, changing the PIN needs the current one', async () => {
  const t = await start();
  assert.equal((await t.call('POST', '/api/access/pin', { pin: '12' })).status, 400);
  assert.equal((await t.call('POST', '/api/access/pin', { pin: '1357' })).data.pin, true);
  assert.equal((await t.call('GET', '/api/session')).data.pin, true);
  assert.equal((await t.call('POST', '/api/access/pin', { pin: '2468' })).status, 403); // no current PIN
  assert.equal((await t.call('POST', '/api/access/close', { confirm: true, pin: '1357' })).data.open, false);
  t.reset();
  assert.equal((await t.call('GET', '/api/session')).data.authenticated, false);
  assert.equal((await t.call('POST', '/api/pin/login', { pin: '9999' })).status, 401);
  assert.equal((await t.call('POST', '/api/pin/login', { pin: '1357' })).data.authenticated, true);
  assert.equal((await t.call('GET', '/api/session')).data.authenticated, true);
  assert.equal((await t.call('POST', '/api/access/pin', { pin: '2468', current_pin: '1357' })).data.pin, true);
  assert.equal((await t.call('POST', '/api/access/open', { pin: '2468' })).data.open, true);
  t.close();
});

test('#26: web access registers without platform attachment (Android Credential Manager); app lock unchanged', () => {
  const origin = { rpId: 'example.com', origin: 'https://example.com' };
  const web = createAccess({ initialOpen: true }).registerOptions(origin).authenticatorSelection;
  assert.equal(web.residentKey, 'preferred'); assert.equal(web.authenticatorAttachment, undefined); assert.equal(web.userVerification, 'required');
  const lock = createAccess({ resident: false }).registerOptions(origin).authenticatorSelection;
  assert.equal(lock.authenticatorAttachment, 'platform');
  const user = createAccess({ initialOpen: true }).registerOptions(origin, deviceLabel('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit')).user;
  assert.match(user.name, /^ОКО СЕТИ · Android SM-S918B · \d{4}-\d{2}-\d{2}$/); assert.equal(user.displayName, user.name);
});

test('#26: adding a second device is confirmed by the PIN (first passkey lives on another device)', async () => {
  const t = await start();
  const mac = authenticator(t.origin), phone = authenticator(t.origin);
  assert.equal((await enroll(t, mac)).status, 200);
  assert.equal((await t.call('POST', '/api/access/pin', { pin: '1357' })).status, 403); // passkey exists: owner must confirm first PIN
  assert.equal((await t.call('POST', '/api/access/pin', { pin: '1357', ...(await assertion(t, mac)) })).data.pin, true);
  assert.equal((await enroll(t, phone)).status, 403);
  assert.equal((await enroll(t, phone, { pin: '0000' })).status, 403);
  assert.equal((await enroll(t, phone, { pin: '1357' })).status, 200);
  assert.equal(t.access.info().passkeys, 2);
  t.close();
});
