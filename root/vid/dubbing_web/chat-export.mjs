// Экспорт чата по QR для dubbing_web. Автономный модуль: без зависимостей от server.mjs.
// Пакет (история + сводка) подписан ed25519-ключом сервера, хранится в файле под неугадываемым id (TTL 24 ч).
// QR/ссылка ведут на /join#p=<id>&k=<отпечаток>; страница скачивает пакет и проверяет подпись.
import { generateKeyPairSync, sign, verify, createPublicKey, createPrivateKey, randomBytes, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { qrSvg } from './qr.mjs';

const fp = pub => createHash('sha256').update(pub).digest('hex').slice(0, 16);
const ID_RE = /^[A-Za-z0-9_-]{32}$/;
export const JOIN_HTML = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Импорт чата</title>
<body style="font:16px system-ui;max-width:640px;margin:2em auto;padding:0 1em"><h1>Импорт чата агента</h1><div id=s>Загрузка…</div><pre id=t style="white-space:pre-wrap"></pre>
<script src="/join.js"></script>`;
export const JOIN_JS = `(async()=>{const q=new URLSearchParams(location.hash.slice(1)),p=q.get('p'),k=q.get('k'),s=document.getElementById('s');
if(!p){s.textContent='Нет ссылки на пакет.';return}
const r=await fetch('/api/chat-export/pkg/'+encodeURIComponent(p));if(!r.ok){s.textContent='Пакет не найден или срок истёк.';return}
const pkg=await r.json();const v=await (await fetch('/api/chat-export/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({package:pkg,expect_owner:k})})).json();
if(!v.ok){s.textContent='Пакет НЕ прошёл проверку: '+v.reason;return}
s.textContent='Подпись верна. Владелец '+v.owner+'. Сообщений: '+v.messages;
const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(pkg)],{type:'application/json'}));a.download='chat-export.json';a.textContent=' Скачать пакет';s.after(a);
document.getElementById('t').textContent=(v.goal?'Цель: '+v.goal+'\\n':'')+(v.history||[]).map(m=>m.role+': '+m.text).join('\\n\\n')})()`;

export function verifyPackage(pkg, { expectOwner } = {}) {
  let ok = false;
  try { ok = verify(null, Buffer.from(pkg.payload), createPublicKey({ key: Buffer.from(pkg.publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(pkg.sig, 'base64')); } catch {}
  if (!ok) return { ok: false, reason: 'bad_signature' };
  let body; try { body = JSON.parse(pkg.payload); } catch { return { ok: false, reason: 'bad_payload' }; }
  const owner = fp(pkg.publicKey);
  if (body.owner !== owner) return { ok: false, reason: 'owner_mismatch' };
  if (expectOwner && expectOwner !== owner) return { ok: false, reason: 'unexpected_owner' };
  return { ok: true, owner, body };
}

export function createChatExport({ dir, historyOf, now = Date.now, ttlMs = 24 * 3_600_000 }) {
  let identity;
  const ident = async () => {
    if (identity) return identity;
    const file = path.join(dir, 'identity.json');
    try { const j = JSON.parse(await readFile(file, 'utf8')); identity = { publicKey: j.publicKey, privateKey: createPrivateKey({ key: Buffer.from(j.privateKey, 'base64'), format: 'der', type: 'pkcs8' }) }; }
    catch {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const j = { publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') };
      await mkdir(dir, { recursive: true }); await writeFile(file, JSON.stringify(j), { mode: 0o600 });
      identity = { publicKey: j.publicKey, privateKey };
    }
    return identity;
  };
  const pkgFile = id => path.join(dir, 'pkg-' + id + '.json');
  return {
    async create(sessionId, baseUrl) {
      const h = await historyOf(sessionId);
      if (!h) { const e = new Error('Сессия не найдена.'); e.status = 404; throw e; }
      const id = await ident();
      const payload = JSON.stringify({ v: 1, agentId: sessionId, exportedAt: now(), owner: fp(id.publicKey), goal: h.goal || '', history: (h.messages || []).map(m => ({ role: m.role, text: String(m.text ?? '') })) });
      const pkg = { payload, sig: sign(null, Buffer.from(payload), id.privateKey).toString('base64'), publicKey: id.publicKey };
      const pid = randomBytes(24).toString('base64url');
      await mkdir(dir, { recursive: true }); await writeFile(pkgFile(pid), JSON.stringify({ exp: now() + ttlMs, pkg }), { mode: 0o600 });
      const link = `${baseUrl.replace(/\/$/, '')}/join#p=${pid}&k=${fp(id.publicKey)}`;
      let svg = null; try { svg = qrSvg(link); } catch {}
      return { link, qr_svg: svg, expires_at: now() + ttlMs, owner: fp(id.publicKey) };
    },
    async get(pid) {
      if (!ID_RE.test(pid)) return null;
      try { const j = JSON.parse(await readFile(pkgFile(pid), 'utf8')); return j.exp > now() ? j.pkg : null; } catch { return null; }
    },
    async sweep() { for (const f of await readdir(dir).catch(() => [])) if (f.startsWith('pkg-')) { try { const j = JSON.parse(await readFile(path.join(dir, f), 'utf8')); if (j.exp <= now()) await unlink(path.join(dir, f)); } catch {} } },
    verify: verifyPackage,
  };
}

// Единая точка подключения: возвращает true, если запрос обработан. Остальное server.mjs обрабатывает как раньше.
export async function handleChatExport(ex, { req, res, pathname, send, body, authorized, baseUrl }) {
  if (req.method === 'GET' && pathname === '/join.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JOIN_JS); return true; }
  if (req.method === 'GET' && pathname === '/join') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JOIN_HTML); return true; }
  if (req.method === 'GET' && pathname.startsWith('/api/chat-export/pkg/')) {
    const pkg = await ex.get(decodeURIComponent(pathname.slice('/api/chat-export/pkg/'.length)));
    send(res, pkg ? 200 : 404, pkg || { error: 'Не найдено или срок истёк.' }); return true;
  }
  if (req.method === 'POST' && pathname === '/api/chat-export/verify') {
    let input; try { input = await body(req); } catch { send(res, 400, { error: 'Некорректный запрос.' }); return true; }
    const v = ex.verify(input?.package || {}, { expectOwner: input?.expect_owner || undefined });
    send(res, 200, v.ok ? { ok: true, owner: v.owner, goal: v.body.goal, messages: v.body.history.length, history: v.body.history.slice(-50) } : { ok: false, reason: v.reason }); return true;
  }
  if (req.method === 'POST' && pathname === '/api/chat-export') {
    if (!authorized(req)) { send(res, 401, { error: 'Нужен вход.' }); return true; }
    let input; try { input = await body(req); } catch { send(res, 400, { error: 'Некорректный запрос.' }); return true; }
    if (typeof input?.session_id !== 'string') { send(res, 400, { error: 'Укажите session_id.' }); return true; }
    try { send(res, 201, await ex.create(input.session_id, baseUrl(req))); } catch (e) { send(res, e.status || 503, { error: e.status ? e.message : 'Не удалось экспортировать.' }); }
    return true;
  }
  return false;
}
