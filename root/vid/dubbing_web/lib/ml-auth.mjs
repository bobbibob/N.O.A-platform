// /ml — вход через Google, роли, вкладки, журнал (T-ML-GOOGLE-LOGIN, владелец 11.11.2026).
// Только /ml и /api/ml/*; остальной сайт без входа. Вход включается, когда на сервере есть
// Web OAuth-клиент (ml-google-oauth.json, раздел "web") и в ml-access.json есть хотя бы один человек.
// Иначе всё работает как раньше, а действия пишутся в журнал как «до входа».
// Секреты (client_secret, ключ сессии, сервисный токен) не попадают ни в ответы, ни в журнал.
import crypto from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ML_TABS = ['summary', 'orders', 'ads', 'analytics', 'sku', 'positions', 'days', 'notes', 'problems', 'audit', 'giveaway', 'claims', 'journal', 'content'];
export const ROLES = ['owner', 'manager', 'viewer'];
// Вкладки нового человека, вошедшего без приглашения (журнал и позиции — только по решению владельца).
// 'content' сюда не входит — её владелец включает сам, явно вписывая 'content' в tabs/perms человека (см. permsOf).
export const DEFAULT_VIEWER_TABS = ML_TABS.filter((t) => t !== 'journal' && t !== 'positions' && t !== 'content');
const SESSION_DAYS = 30;
const PRE = 'до входа';
const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/;
const NOTE_ID_RE = /^[a-f0-9]{16}$/;

const b64u = (s) => Buffer.from(s).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s), 'base64url').toString('utf8');
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
export function sign(obj, key) {
  const p = b64u(JSON.stringify(obj));
  return p + '.' + crypto.createHmac('sha256', key).update(p).digest('base64url');
}
export function unsign(token, key, now = Date.now()) {
  const [p, mac] = String(token || '').split('.');
  if (!p || !mac || !key) return null;
  if (!safeEq(mac, crypto.createHmac('sha256', key).update(p).digest('base64url'))) return null;
  try {
    const o = JSON.parse(fromB64u(p));
    return o && typeof o.x === 'number' && o.x > now ? o : null;
  } catch { return null; }
}
const cookie = (name, value, { maxAge, pathName = '/' }) =>
  `${name}=${value}; Path=${pathName}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

export const PERMS = ['view', 'edit'];
export const MODES = ['open', 'allowlist'];
// Какая вкладка нужна маршруту /api/ml/*; null — любая, 'owner' — только админ доступа (#162).
export const CLICK_BUTTONS = ['Исправить', 'Применить', '?'];
export function routeTab(pathname) {
  if (pathname === '/api/ml/access' || pathname.startsWith('/api/ml/access/')) return 'owner';
  if (pathname.startsWith('/api/ml/audit')) return 'audit';
  if (pathname === '/api/ml/problem-items' || pathname === '/api/ml/journal/click') return 'problems';
  if (pathname === '/api/ml/giveaway') return 'giveaway';
  if (pathname === '/api/ml/claims' || pathname.startsWith('/api/ml/claims/')) return 'claims';
  if (pathname.startsWith('/api/ml/ads/')) return 'ads';
  if (pathname === '/api/ml/notes' || pathname.startsWith('/api/ml/notes/')) return 'notes';
  if (pathname === '/api/ml/card-fix' || pathname.startsWith('/api/ml/card-fix/')) return 'notes';
  // decision: вкладка из тела запроса (notes — «Ошибки карточек», ads — «Применить» у роста рекламы), проверка в обработчике.
  if (pathname === '/api/ml/decision') return null;
  if (pathname === '/api/ml/journal') return 'journal';
  if (pathname === '/api/ml/watch' || pathname === '/api/ml/questions' || pathname.startsWith('/api/ml/questions/')) return 'summary';
  if (pathname === '/api/ml/content' || pathname.startsWith('/api/ml/content/')) return 'content';
  // «Фото → 3D» (Trellis 2): весь режим — только владелец (владелец 15.12.2026); остальным gate() даёт 403.
  if (pathname.startsWith('/api/ml/photo3d')) return 'owner';
  return null;
}
const tabsOf = (u) => (u.role === 'owner' || (u.tabs || []).includes('*') ? [...ML_TABS] : ML_TABS.filter((t) => (u.tabs || []).includes(t)));
const canWrite = (u) => u.role === 'owner' || u.role === 'manager';
// Вкладка «Контент» (генератор на aigen, решение владельца 09.12.2026): wildcard-владелец (role 'owner'
// или tabs:['*']) получает все вкладки КРОМЕ content автоматически — её нужно явно вписать этому email
// в tabs или perms в ml-access.json. Так доступ раздаёт только сам владелец, а не общий wildcard/ошибка конфига.
const hasExplicitContent = (u) =>
  (u.perms && typeof u.perms === 'object' && PERMS.includes(u.perms.content)) ||
  (Array.isArray(u.tabs) && u.tabs.includes('content'));
// Права по разделам (#162, владелец 11.11.2026): {вкладка: 'view'|'edit'}. Владелец — всё «менять»;
// старые записи без perms: вкладки из tabs, «менять» у менеджера, «смотреть» у наблюдателя.
export function permsOf(u) {
  const out = {};
  if (u.role === 'owner') { for (const t of ML_TABS) out[t] = 'edit'; }
  else if (u.perms && typeof u.perms === 'object') { for (const t of ML_TABS) if (PERMS.includes(u.perms[t])) out[t] = u.perms[t]; }
  else { for (const t of tabsOf(u)) out[t] = canWrite(u) ? 'edit' : 'view'; }
  if (out.content && !hasExplicitContent(u)) delete out.content;
  return out;
}
const ctxOf = (u, name) => {
  const perms = permsOf(u);
  return { enabled: true, email: u.email, name: u.name || name || '', role: u.role, perms, tabs: Object.keys(perms), canWrite: Object.values(perms).includes('edit') };
};

export function normalizeUser(raw) {
  const email = String(raw?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: 'неверный email' };
  const role = String(raw?.role || 'viewer');
  if (!ROLES.includes(role)) return { error: 'неверная роль' };
  let tabs = Array.isArray(raw?.tabs) ? raw.tabs.map(String) : [];
  // wildcard-владелец ('*') не включает 'content' автоматически (permsOf/hasExplicitContent) — её нужно
  // сохранить явно рядом с '*', иначе здесь она бы схлопнулась и потерялась молча.
  tabs = tabs.includes('*') ? (tabs.includes('content') ? ['*', 'content'] : ['*']) : ML_TABS.filter((t) => tabs.includes(t));
  const name = String(raw?.name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 80);
  const user = { email, name, role, tabs, disabled: raw?.disabled === true };
  if (raw?.perms && typeof raw.perms === 'object' && !Array.isArray(raw.perms)) {
    user.perms = {};
    for (const t of ML_TABS) if (PERMS.includes(raw.perms[t])) user.perms[t] = raw.perms[t];
    user.tabs = Object.keys(user.perms);
  }
  return { user };
}

function readBody(req, limit = 16384) {
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { req.destroy(); resolve(null); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
const redirect = (res, to, status = 302, headers = {}) => { res.writeHead(status, { Location: to, 'Cache-Control': 'no-store', ...headers }); res.end(); };
const sameOrigin = (req) => {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
};
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOGIN_ERRORS = {
  denied: 'Этого Google-аккаунта нет в списке доступа. Попросите владельца добавить ваш email.',
  state: 'Вход устарел или открыт в другой вкладке. Нажмите «Войти» ещё раз.',
  google: 'Google не подтвердил вход. Попробуйте ещё раз.',
  cancel: 'Вход отменён.',
  out: 'Вы вышли.',
  pending: 'Нет доступа. Запрос отправлен владельцу — войдите снова после одобрения.',
};

export function createMlAuth(o = {}) {
  const dir = o.dir || process.env.ML_AUTH_DIR || '/root/.config/noa';
  const dataDir = o.dataDir || process.env.ML_AUTH_DATA_DIR || path.join(HERE, '..', 'data');
  const files = {
    client: path.join(dir, 'ml-google-oauth.json'),
    access: path.join(dir, 'ml-access.json'),
    key: path.join(dir, 'ml-session.key'),
    service: path.join(dir, 'ml-service-token'),
    journal: path.join(dataDir, 'ml-journal.jsonl'),
    notes: path.join(dataDir, 'ml-user-notes.json'),
  };
  const adsJournal = o.adsJournal ?? (process.env.ML_ADS_JOURNAL || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/data/ads_write/journal.jsonl');
  const loginHtml = o.loginHtml || path.join(HERE, '..', 'public', 'ml-login.html');
  const doFetch = o.fetch || globalThis.fetch;
  const now = o.now || Date.now;

  function secret(file) {
    try { const v = readFileSync(file, 'utf8').trim(); if (v) return v; } catch {}
    try { mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' }); } catch {}
    try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
  }
  function client() {
    try {
      const w = JSON.parse(readFileSync(files.client, 'utf8')).web;
      const redirectUri = (w?.redirect_uris || []).find((u) => /^https:\/\/[^/]+\/ml\/auth\/callback$/.test(u));
      return w?.client_id && w?.client_secret && redirectUri ? { id: w.client_id, secret: w.client_secret, redirectUri } : null;
    } catch { return null; }
  }
  // Первый владелец и единственный админ доступа (#162, решение владельца 11.11.2026): экран и /api/ml/access — только он.
  const firstOwner = o.firstOwner ?? 'owner@example.com';
  const isAdmin = (email) => !!firstOwner && email === firstOwner;
  function readAccess() {
    try {
      const a = JSON.parse(readFileSync(files.access, 'utf8'));
      return { ...a, mode: MODES.includes(a.mode) ? a.mode : 'open', users: Array.isArray(a.users) ? a.users : [] };
    } catch (e) {
      if (e?.code !== 'ENOENT' || !firstOwner || !existsSync(files.client)) return { mode: 'open', users: [] };
      const a = { mode: 'open', users: [{ email: firstOwner, name: '', role: 'owner', tabs: ['*'], disabled: false, added_by: 'first-run', added_at: new Date(now()).toISOString() }] };
      try { writeAccess(a); } catch {}
      return a;
    }
  }
  function writeAccess(a) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = files.access + '.tmp';
    writeFileSync(tmp, JSON.stringify(a, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, files.access);
  }
  const enabled = () => !!client() && readAccess().users.some((u) => !u.disabled && u.role === 'owner');
  const findUser = (email) => readAccess().users.find((u) => u.email === String(email || '').toLowerCase() && !u.disabled) || null;

  async function log(ctx, tab, action, { before = '', after = '', result = 'ок' } = {}) {
    const e = { at: new Date(now()).toISOString(), email: ctx?.email || PRE, name: ctx?.name || '', tab, action: String(action).slice(0, 200), before: String(before).slice(0, 500), after: String(after).slice(0, 500), result: String(result).slice(0, 200) };
    try { mkdirSync(dataDir, { recursive: true }); await appendFile(files.journal, JSON.stringify(e) + '\n'); } catch {}
  }
  const anon = { enabled: false, email: PRE, name: '', role: 'owner', perms: Object.fromEntries(ML_TABS.map((t) => [t, 'edit'])), tabs: [...ML_TABS], canWrite: true, admin: false };

  // Текущий человек: сессия Google, затем сервисный токен (только GET); перечитывается на каждом запросе.
  function identify(req) {
    const c = parseCookies(req.headers.cookie);
    const s = unsign(c.ml_sess, secret(files.key), now());
    if (s?.e) {
      const u = findUser(s.e);
      if (u) return { ...ctxOf(u, s.n), admin: isAdmin(u.email) };
    }
    const tok = req.headers['x-ml-service-token'] || c.ml_svc;
    const svc = secret(files.service);
    if (tok && svc && safeEq(tok, svc) && req.method === 'GET') {
      const tabs = ML_TABS.filter((t) => t !== 'journal');
      return { enabled: true, email: 'service:lukas', name: 'Лукас (сервис)', role: 'viewer', perms: Object.fromEntries(tabs.map((t) => [t, 'view'])), tabs, canWrite: false, service: true, admin: false };
    }
    return null;
  }

  async function loginPage(res, code) {
    let html = await readFile(loginHtml, 'utf8');
    const msg = LOGIN_ERRORS[code] || '';
    html = html.replace('{{ERROR}}', msg ? `<p class="ml-login-err" role="alert">${escHtml(msg)}</p>` : '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  }

  async function authRoutes(req, res, pathname, url) {
    const cl = client();
    if (pathname === '/ml/auth/login' && req.method === 'GET') {
      if (!enabled()) return redirect(res, '/ml');
      if (identify(req)?.email && !identify(req).service) return redirect(res, '/ml');
      return loginPage(res, url.searchParams.get('e'));
    }
    if (pathname === '/ml/auth/start' && req.method === 'GET') {
      if (!cl || !enabled()) return redirect(res, '/ml');
      const state = crypto.randomBytes(16).toString('base64url');
      const nonce = crypto.randomBytes(16).toString('base64url');
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const tmp = sign({ s: state, v: verifier, n: nonce, x: now() + 600_000 }, secret(files.key));
      const q = new URLSearchParams({ client_id: cl.id, redirect_uri: cl.redirectUri, response_type: 'code', scope: 'openid email profile', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
      return redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + q, 302, { 'Set-Cookie': cookie('ml_oauth', tmp, { maxAge: 600, pathName: '/ml/auth' }) });
    }
    if (pathname === '/ml/auth/callback' && req.method === 'GET') {
      const clear = cookie('ml_oauth', '', { maxAge: 0, pathName: '/ml/auth' });
      const fail = (code) => redirect(res, '/ml/auth/login?e=' + code, 302, { 'Set-Cookie': clear });
      if (!cl || !enabled()) return redirect(res, '/ml', 302, { 'Set-Cookie': clear });
      if (url.searchParams.get('error')) return fail('cancel');
      const tmp = unsign(parseCookies(req.headers.cookie).ml_oauth, secret(files.key), now());
      const code = url.searchParams.get('code');
      if (!tmp || !code || !safeEq(url.searchParams.get('state') || '', tmp.s)) return fail('state');
      let claims;
      try {
        const r = await doFetch('https://oauth2.googleapis.com/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code, client_id: cl.id, client_secret: cl.secret, redirect_uri: cl.redirectUri, grant_type: 'authorization_code', code_verifier: tmp.v }),
          signal: AbortSignal.timeout(15000),
        });
        const t = await r.json();
        // id_token получен напрямую от Google по TLS с client_secret — достаточно проверить поля (OIDC 3.1.3.7).
        claims = r.ok && t.id_token ? JSON.parse(fromB64u(String(t.id_token).split('.')[1])) : null;
      } catch { claims = null; }
      const okClaims = claims && claims.aud === cl.id && ['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)
        && claims.exp * 1000 > now() && claims.email_verified === true && claims.nonce === tmp.n && claims.email;
      if (!okClaims) { await log(null, 'вход', 'вход отклонён', { result: 'Google не подтвердил' }); return fail('google'); }
      const email = String(claims.email).toLowerCase();
      const name = String(claims.name || '').slice(0, 80);
      // #158: режим «принимать всех» — новый аккаунт входит наблюдателем; #162: режим «только разрешённых» —
      // новый аккаунт попадает в ожидающие (pending, отключён) и видит «нет доступа». Отключённый — отказ.
      let u = findUser(email);
      if (!u) {
        const a = readAccess();
        const known = a.users.find((y) => y.email === email);
        if (known?.pending) { await log({ email, name }, 'вход', 'вход отклонён', { result: 'ждёт одобрения' }); return fail('pending'); }
        if (known) { await log({ email, name }, 'вход', 'вход отклонён', { result: 'доступ отключён' }); return fail('denied'); }
        if (a.mode === 'allowlist' && !isAdmin(email)) {
          const n = normalizeUser({ email, name, role: 'viewer', perms: {} });
          if (n.error) { await log({ email, name }, 'вход', 'вход отклонён', { result: n.error }); return fail('denied'); }
          a.users.push({ ...n.user, disabled: true, pending: true, added_by: 'запрос входа', added_at: new Date(now()).toISOString() });
          writeAccess(a);
          await log({ email, name }, 'доступ', 'запрос доступа ' + email, { result: 'ждёт одобрения' });
          return fail('pending');
        }
        const n = normalizeUser({ email, name, role: email === firstOwner ? 'owner' : 'viewer', tabs: email === firstOwner ? ['*'] : DEFAULT_VIEWER_TABS });
        if (n.error) { await log({ email, name }, 'вход', 'вход отклонён', { result: n.error }); return fail('denied'); }
        u = { ...n.user, added_by: 'auto-login', added_at: new Date(now()).toISOString() };
        a.users.push(u); writeAccess(a);
        await log({ email, name }, 'доступ', 'добавлен при входе ' + email, { after: u.role + ': ' + u.tabs.join(',') });
      }
      if (!u.name && name) { const a = readAccess(); const x = a.users.find((y) => y.email === email); if (x) { x.name = name; writeAccess(a); } }
      const sess = sign({ e: email, n: name, x: now() + SESSION_DAYS * 86400_000 }, secret(files.key));
      await log({ email, name: u.name || name }, 'вход', 'вход', { after: u.role });
      return redirect(res, '/ml', 302, { 'Set-Cookie': [clear, cookie('ml_sess', sess, { maxAge: SESSION_DAYS * 86400 })] });
    }
    if (pathname === '/ml/auth/logout' && req.method === 'POST') {
      if (!sameOrigin(req)) return json(res, 403, { ok: false, error: 'запрос не с этой страницы' });
      const who = identify(req);
      if (who && !who.service) await log(who, 'вход', 'выход');
      return redirect(res, '/ml/auth/login?e=out', 303, { 'Set-Cookie': cookie('ml_sess', '', { maxAge: 0 }) });
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found');
  }

  // Журнал: свои записи + журнал рекламы Лукаса (только чтение; его старые записи — «до входа»).
  async function readJournal(filterWho) {
    const rows = [];
    try {
      for (const l of (await readFile(files.journal, 'utf8')).split('\n')) { try { if (l) rows.push(JSON.parse(l)); } catch {} }
    } catch {}
    if (adsJournal) {
      try {
        for (const l of (await readFile(adsJournal, 'utf8')).split('\n')) {
          let d; try { d = l ? JSON.parse(l) : null; } catch { d = null; }
          if (!d?.event) continue;
          const who = String(d.who || '');
          if (who.includes('@')) continue; // уже записано у нас с именем (хук рекламы)
          const ch = Array.isArray(d.changes) ? d.changes : [];
          rows.push({
            at: d.at, email: who === 'cli' ? 'cli (Лукас)' : PRE, name: '', tab: 'ads',
            action: [d.event, d.kind, d.object_id].filter(Boolean).join(' '),
            before: ch.map((c) => `${c.field}: ${c.old}`).join('; '), after: ch.map((c) => `${c.field}: ${c.new}`).join('; '),
            result: d.event, src: 'ads_write',
          });
        }
      } catch {}
    }
    rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const people = [...new Set(rows.map((r) => r.email))].sort();
    return { people, entries: (filterWho ? rows.filter((r) => r.email === filterWho) : rows).slice(0, 500) };
  }

  async function readNotes() {
    try { const n = JSON.parse(await readFile(files.notes, 'utf8')); return Array.isArray(n.notes) ? n.notes : []; } catch { return []; }
  }
  function writeNotes(notes) {
    mkdirSync(dataDir, { recursive: true });
    const tmp = files.notes + '.tmp';
    writeFileSync(tmp, JSON.stringify({ notes }, null, 2) + '\n');
    renameSync(tmp, files.notes);
  }

  async function apiRoutes(req, res, pathname, url, ctx) {
    if (pathname === '/api/ml/me' && req.method === 'GET') {
      return json(res, 200, { enabled: ctx.enabled, user: ctx.enabled ? { email: ctx.email, name: ctx.name, role: ctx.role } : null, can_write: ctx.canWrite, tabs: ctx.tabs, perms: ctx.perms, admin: !!ctx.admin });
    }
    if (pathname === '/api/ml/journal' && req.method === 'GET') {
      return json(res, 200, await readJournal(url.searchParams.get('who') || ''));
    }
    // #168: нажатие кнопки «Исправить» / «Применить» / «?» в «Проблемном товаре» → журнал с email.
    // В ML ничего не отправляется: кнопки только ведут к «Ошибкам карточек» / «Рекламе».
    if (pathname === '/api/ml/journal/click' && req.method === 'POST') {
      const body = await readBody(req, 2048);
      const button = String(body?.button || '');
      if (!CLICK_BUTTONS.includes(button)) return json(res, 400, { ok: false, error: 'неизвестная кнопка' });
      const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
      await log(ctx, 'problems', 'нажата «' + button + '»', { before: clean(body?.item, 120), after: clean(body?.to, 200), result: 'переход' });
      return json(res, 200, { ok: true });
    }
    // Решение владельца 12.11: «Применить» у рекомендации в «Ошибках карточек» только записывает
    // в журнал, кто и когда принял рекомендацию. В ML ничего не отправляется, card_fix.py не вызывается.
    if (pathname === '/api/ml/decision' && req.method === 'POST') {
      // владелец 28.11: «менять» на вкладке = полный доступ к её действиям (без проверки роли).
      const body = await readBody(req, 4096);
      const dtab = body?.tab === 'ads' ? 'ads' : 'notes';
      if (ctx.perms?.[dtab] !== 'edit') return json(res, 403, { ok: false, error: 'нужно право «менять» на этой вкладке' });
      const id = String(body?.id || '');
      if (!/^[A-Z]\d*-[\w-]{1,40}$/.test(id)) return json(res, 400, { ok: false, error: 'неверный id' });
      const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
      await log(ctx, dtab, 'решение: «Применить» ' + id, { before: clean(body?.item, 200), after: clean(body?.proposal, 400), result: 'записано в журнал, в ML ничего не отправлено' });
      return json(res, 200, { ok: true, at: new Date().toISOString() });
    }
    const fmt = (u) => (u ? `${u.role}; ${Object.entries(permsOf(u)).map(([t, p]) => t + (p === 'edit' ? ':менять' : ':смотреть')).join(',') || 'нет разделов'}${u.pending ? '; ждёт' : u.disabled ? '; закрыт' : ''}` : 'нет');
    if (pathname === '/api/ml/access') {
      if (req.method === 'GET') {
        const a = readAccess();
        return json(res, 200, { enabled: enabled(), client: !!client(), mode: a.mode, modes: MODES, users: a.users.map((u) => ({ ...u, perms: permsOf(u) })), tabs: ML_TABS, roles: ROLES, admin: firstOwner });
      }
      if (req.method !== 'POST') return false;
      if (!ctx.enabled) return json(res, 409, { ok: false, error: 'вход ещё не включён: список доступа меняется после входа владельца' });
      const body = await readBody(req);
      const n = normalizeUser(body);
      if (n.error) return json(res, 400, { ok: false, error: n.error });
      const a = readAccess();
      const old = a.users.find((u) => u.email === n.user.email);
      if (n.user.email === ctx.email && (n.user.disabled || n.user.role !== 'owner')) return json(res, 409, { ok: false, error: 'нельзя отключить себя или снять с себя роль владельца' });
      const next = old ? { ...old, ...n.user, name: n.user.name || old.name || '' } : { ...n.user, added_by: ctx.email, added_at: new Date(now()).toISOString() };
      if (!n.user.perms) delete next.perms;
      if (!next.disabled) delete next.pending;
      const users = old ? a.users.map((u) => (u === old ? next : u)) : [...a.users, next];
      if (!users.some((u) => u.role === 'owner' && !u.disabled)) return json(res, 409, { ok: false, error: 'должен остаться хотя бы один владелец' });
      writeAccess({ ...a, users });
      await log(ctx, 'access', (old ? 'изменён доступ ' : 'добавлен ') + next.email, { before: fmt(old), after: fmt(next) });
      return json(res, 200, { ok: true, user: { ...next, perms: permsOf(next) } });
    }
    // Кнопка «включить / закрыть доступ» (она же одобряет ожидающего).
    if (pathname === '/api/ml/access/toggle' && req.method === 'POST') {
      const body = await readBody(req);
      const email = String(body?.email || '').trim().toLowerCase();
      const a = readAccess();
      const old = a.users.find((u) => u.email === email);
      if (!old) return json(res, 404, { ok: false, error: 'нет такого аккаунта' });
      const disabled = body?.disabled === true;
      if (email === ctx.email && disabled) return json(res, 409, { ok: false, error: 'нельзя закрыть доступ себе' });
      const next = { ...old, disabled };
      delete next.pending;
      const users = a.users.map((u) => (u === old ? next : u));
      if (!users.some((u) => u.role === 'owner' && !u.disabled)) return json(res, 409, { ok: false, error: 'должен остаться хотя бы один владелец' });
      writeAccess({ ...a, users });
      await log(ctx, 'access', (disabled ? 'закрыт доступ ' : old.pending ? 'одобрен ' : 'открыт доступ ') + email, { before: fmt(old), after: fmt(next) });
      return json(res, 200, { ok: true, user: { ...next, perms: permsOf(next) } });
    }
    // Переключатель «принимать всех / только разрешённых».
    if (pathname === '/api/ml/access/mode' && req.method === 'POST') {
      const body = await readBody(req);
      const mode = String(body?.mode || '');
      if (!MODES.includes(mode)) return json(res, 400, { ok: false, error: 'неверный режим' });
      const a = readAccess();
      writeAccess({ ...a, mode });
      const ru = { open: 'принимать всех', allowlist: 'только разрешённых' };
      await log(ctx, 'access', 'режим входа', { before: ru[a.mode], after: ru[mode] });
      return json(res, 200, { ok: true, mode });
    }
    if (pathname === '/api/ml/notes' && req.method === 'GET') return json(res, 200, { notes: await readNotes() });
    if (pathname === '/api/ml/notes' && req.method === 'POST') {
      const body = await readBody(req);
      const text = String(body?.text || '').replace(/\u0000/g, '').trim().slice(0, 2000);
      if (!text) return json(res, 400, { ok: false, error: 'пустое примечание' });
      const note = { id: crypto.randomBytes(8).toString('hex'), at: new Date(now()).toISOString(), email: ctx.email, name: ctx.name, text };
      writeNotes([note, ...(await readNotes())].slice(0, 1000));
      await log(ctx, 'notes', 'примечание добавлено', { after: text.slice(0, 200) });
      return json(res, 200, { ok: true, note });
    }
    if (pathname.startsWith('/api/ml/notes/') && req.method === 'DELETE') {
      const id = pathname.slice('/api/ml/notes/'.length);
      if (!NOTE_ID_RE.test(id)) return json(res, 400, { ok: false, error: 'неверный id' });
      const notes = await readNotes();
      const n = notes.find((x) => x.id === id);
      if (!n) return json(res, 404, { ok: false, error: 'нет такого примечания' });
      if (ctx.perms?.notes !== 'edit' && n.email !== ctx.email) return json(res, 403, { ok: false, error: 'удалить может автор или тот, у кого «менять»' });
      writeNotes(notes.filter((x) => x !== n));
      await log(ctx, 'notes', 'примечание удалено', { before: n.text.slice(0, 200) });
      return json(res, 200, { ok: true });
    }
    return false;
  }

  // Вызывать для /ml, /ml.html, /ml/auth/*, /api/ml/*. Возвращает { done } или { ctx } для старых маршрутов.
  async function gate(req, res, pathname) {
    const url = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/ml/auth/')) { await authRoutes(req, res, pathname, url); return { done: true }; }
    const on = enabled();
    let ctx = anon;
    if (on) {
      ctx = identify(req);
      if (!ctx) {
        if (pathname.startsWith('/api/')) json(res, 401, { ok: false, error: 'нужен вход', login: '/ml/auth/login' });
        else redirect(res, '/ml/auth/login');
        return { done: true };
      }
    }
    if (pathname.startsWith('/api/ml/')) {
      const need = routeTab(pathname);
      if (need === 'owner' && !ctx.admin) { json(res, 403, { ok: false, error: 'только администратор доступа' }); return { done: true }; }
      if (need && need !== 'owner' && !ctx.tabs.includes(need)) { json(res, 403, { ok: false, error: 'нет доступа к этой вкладке' }); return { done: true }; }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (!sameOrigin(req)) { json(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return { done: true }; }
        // Запись: по вкладке маршрута нужно «менять»; маршруты без вкладки — хотя бы один раздел «менять».
        // Журнал нажатий (#168) пишет только «кто что нажал» — достаточно видеть «Проблемный товар».
        const w = pathname === '/api/ml/journal/click' || (need && need !== 'owner' ? ctx.perms?.[need] === 'edit' : ctx.canWrite);
        if (!w) { json(res, 403, { ok: false, error: 'в этом разделе у вас только просмотр' }); return { done: true }; }
      }
      if (await apiRoutes(req, res, pathname, url, ctx) !== false) return { done: true };
    }
    return { ctx };
  }

  // Убирает из /api/ml/page разделы вкладок, к которым нет доступа.
  function filterPage(page, ctx) {
    if (!page || typeof page !== 'object' || !ctx) return page;
    // readMlPage → { state, data: {...} }: вкладочные ключи лежат в data. Реклама (ads_*) нужна «Сводке»
    // и «Аналитике», поэтому не режется; без вкладки скрываются только positions и notes.
    if (!page.data || typeof page.data !== 'object') return page;
    const data = { ...page.data };
    if (!ctx.tabs.includes('positions')) delete data.positions;
    if (!ctx.tabs.includes('notes')) delete data.notes;
    return { ...page, data };
  }

  // Опции для handleMlAds: кто нажал (для ads_write.py) и запись в журнал.
  function adsOpts(ctx) {
    const who = ctx?.email || PRE;
    return {
      who, env: { ML_WHO: who },
      audit: ({ action, changes, status, error }) => {
        const ch = Array.isArray(changes) ? changes : [];
        return log(ctx, 'ads', action, {
          before: ch.map((c) => `${c.field}: ${c.old}`).join('; '), after: ch.map((c) => `${c.field}: ${c.new}`).join('; '),
          result: status === 200 ? 'ок' : `ошибка ${status}${error ? ': ' + String(error).slice(0, 150) : ''}`,
        });
      },
    };
  }

  // Опции для handleMlCardFix (#168): исправлять может тот, у кого «менять» на вкладке (владелец 28.11; раньше — только владелец).
  function cardFixOpts(ctx) {
    const who = ctx?.email || PRE;
    const str = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 300);
    return {
      who, env: { ML_WHO: who }, canFix: ctx?.perms?.notes === 'edit',
      audit: ({ action, before, after, status, error }) => log(ctx, 'notes', action, {
        before: str(before), after: str(after),
        result: status === 200 ? 'исправлено' : `ошибка ${status}${error ? ': ' + String(error).slice(0, 150) : ''}`,
      }),
    };
  }

  return { gate, filterPage, adsOpts, cardFixOpts, log, enabled, identify, files, readJournal };
}

export const mlAuthFilesExist = (dir) => existsSync(path.join(dir, 'ml-google-oauth.json'));
