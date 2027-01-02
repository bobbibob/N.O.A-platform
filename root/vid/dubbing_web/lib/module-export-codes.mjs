// #81б: AGE1L-коды — токен-ссылка на пакет на сервере-источнике. once = сгорает после ack успешной установки; perm = жив, пока жив снимок и сервер.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { exportPackage } from './module-export.mjs';

const H = s => createHash('sha256').update(s).digest('hex');
// разовый → one-time, постоянный → reusable (реестр экспорта Шифровальщика); повторный one-time → 409 AGE2_EXPORT_LOCKED
export const POLICY = { once: 'one-time', perm: 'reusable' };
export const CODE_PREFIX = 'AGE1L.';

export const encodeLink = (origin, secret) => CODE_PREFIX + Buffer.from(JSON.stringify({ v: 1, o: origin, s: secret })).toString('base64url');
export function parseLink(code) {
  if (typeof code !== 'string' || !code.startsWith(CODE_PREFIX)) return null;
  try { const j = JSON.parse(Buffer.from(code.slice(CODE_PREFIX.length), 'base64url').toString('utf8')); return j.v === 1 && /^https?:\/\//.test(j.o) && /^[A-Za-z0-9_-]{32}$/.test(j.s) ? { origin: j.o.replace(/\/+$/, ''), secret: j.s } : null; } catch { return null; }
}

// store: {dir} — dir/tokens.json (метаданные, секрет хранится только хэшем) + dir/<tid>.age (снимок)
export const RESERVE_MS = 30 * 60e3;

// простой лимитер: max попыток на ключ в окно + общий потолок
export function createRateLimiter({ perKey = 30, total = 600, windowMs = 60e3, now = Date.now } = {}) {
  let start = 0, all = 0; const m = new Map();
  return key => { const t = now(); if (t - start >= windowMs) { start = t; all = 0; m.clear(); } const n = (m.get(key) || 0) + 1; m.set(key, n); all++; return n <= perKey && all <= total; };
}

export function createExportCodes({ dir, now = Date.now, limiter = createRateLimiter({ now }) } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, 'tokens.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
  const save = d => { fs.writeFileSync(f + '.tmp', JSON.stringify(d, null, 1), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };
  const pub = (tid, t) => ({ tid, kind: t.kind, mode: t.mode || 'snapshot', reserved: !!(t.kind === 'once' && !t.used_at && t.reserved_until > now()), module_id: t.module_id, version: t.version, sha256: t.sha256, created: t.created, used_at: t.used_at || null, revoked: !!t.revoked, pulls: t.pulls || 0, alive: !t.revoked && !(t.kind === 'once' && t.used_at) && fs.existsSync(path.join(dir, tid + '.age')) });

  async function issue(mods, id, kind, origin, mode = 'snapshot') {
    if (!['snapshot', 'latest'].includes(mode)) throw new Error('mode: snapshot | latest');
    if (!['once', 'perm'].includes(kind)) throw new Error('kind: once | perm');
    if (!/^https?:\/\//.test(origin || '')) throw new Error('Не задан адрес сервера-источника.');
    const e = await exportPackage(mods, id, { policy: POLICY[kind] }), secret = randomBytes(24).toString('base64url'), tid = H(secret).slice(0, 16), d = load();
    fs.writeFileSync(path.join(dir, tid + '.age'), e.bytes, { mode: 0o600 });
    d[tid] = { hash: H(secret), kind, mode: kind === 'perm' ? mode : 'snapshot', module_id: id, version: e.filename.replace(/^.*-|\.age$/g, ''), sha256: e.sha256, created: now() };
    save(d);
    return { ...pub(tid, d[tid]), filename: e.filename, code: encodeLink(origin, secret) };
  }
  const find = (d, secret) => { const h = H(String(secret)); const tid = Object.keys(d).find(k => d[k].hash === h); return tid ? [tid, d[tid]] : [null, null]; };

  // источник: отдать пакет по секрету. {ok,buf,...} | {ok:false,status,reason}
  // opts: {client — идентификатор установщика (резерв once), ip — для лимита, mods — для режима latest}
  async function pull(secret, { client = '', ip = '', mods = null } = {}) {
    if (!limiter(ip || '-')) return { ok: false, status: 429, reason: 'rate' };
    const d = load(), [tid, t] = find(d, secret);
    if (!t) return { ok: false, status: 404, reason: 'unknown' };
    if (t.revoked) return { ok: false, status: 410, reason: 'revoked' };
    const file = path.join(dir, tid + '.age');
    if (!fs.existsSync(file)) return { ok: false, status: 410, reason: 'gone' };
    if (t.kind === 'once') {
      if (t.used_at) return { ok: false, status: 410, reason: 'used' };
      const c = H(String(client));
      if (t.reserved_until > now() && t.reserved_by !== c) return { ok: false, status: 410, reason: 'busy' };
      t.reserved_by = c; t.reserved_until = now() + RESERVE_MS;
    }
    let buf = fs.readFileSync(file), sha = t.sha256, version = t.version;
    if (t.kind === 'perm' && t.mode === 'latest' && mods) {
      try { const e = await exportPackage(mods, t.module_id, { policy: 'reusable' }); buf = e.bytes; sha = e.sha256; version = e.filename.replace(/^.*-|\.age$/g, ''); } catch { return { ok: false, status: 410, reason: 'gone' }; }
    }
    t.pulls = (t.pulls || 0) + 1; save(d);
    return { ok: true, buf, sha256: sha, filename: `${t.module_id}-${version}.age`, kind: t.kind };
  }
  // получатель подтвердил успешную установку → once сгорает
  function ack(secret, { client = '', ip = '' } = {}) {
    if (!limiter(ip || '-')) return { ok: false, status: 429 };
    const d = load(), [, t] = find(d, secret);
    if (!t) return { ok: false, status: 404 };
    if (t.kind === 'once' && t.reserved_until > now() && t.reserved_by !== H(String(client))) return { ok: false, status: 410 };
    if (t.kind === 'once' && !t.used_at) { t.used_at = now(); save(d); }
    return { ok: true, kind: t.kind };
  }
  function revoke(tid) { const d = load(); if (!d[tid]) return false; d[tid].revoked = true; save(d); try { fs.rmSync(path.join(dir, tid + '.age'), { force: true }); } catch {} return true; }
  const list = id => { const d = load(); return Object.entries(d).filter(([, t]) => !id || t.module_id === id).map(([k, t]) => pub(k, t)); };
  return { issue, pull, ack, revoke, list };
}

import os from 'node:os';
const defaultClient = () => H(os.hostname() + (process.env.HOME || '')).slice(0, 16);
// получатель: тянуть пакет по AGE1L-коду; вернуть {buf, ack()}
export async function fetchLinked(code, fetchImpl = fetch, client = defaultClient()) {
  const l = parseLink(code); if (!l) throw new Error('Неверный код.');
  const res = await fetchImpl(`${l.origin}/api/modules/pull/${l.secret}`, { headers: { 'x-client': client }, signal: AbortSignal.timeout(60e3) }).catch(() => { throw new Error('Источник недоступен.'); });
  if (res.status === 410 && String(await res.text?.().catch(() => '') ?? '').includes('busy')) throw new Error('Код сейчас занят другим установщиком.');
  if (res.status === 429) throw new Error('Слишком много попыток, повторите позже.');
  if (res.status === 410 || res.status === 404) throw new Error('Код больше не действителен.');
  if (!res.ok) throw new Error('Источник ответил ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer()), want = res.headers.get('x-sha256');
  if (want && H(buf) !== want) throw new Error('Контрольная сумма пакета не совпала.');
  return { buf, ack: () => fetchImpl(`${l.origin}/api/modules/pull/${l.secret}/ack`, { method: 'POST', headers: { 'x-client': client }, signal: AbortSignal.timeout(15e3) }).then(r => r.ok).catch(() => false) };
}
