// /ml «Контент» → режим «Фото → 3D» (владелец через координатора, 15.12.2026).
// Trellis 2 REST API (trellis2.app) с VPS1: фото/zip → 3D-модель GLB. ДОСТУП ТОЛЬКО У РОБЕРТА:
// весь префикс /api/ml/photo3d помечен в ml-auth.routeTab() как 'owner' → gate() сам отдаёт 403
// всем, кроме ctx.admin, ДО входа в этот модуль; здесь ещё раз проверяем ctx.admin (defense-in-depth).
// Ключ(и) Trellis храним на VPS1 в JSON 600 (атомарно), в браузер уходят ТОЛЬКО маски (tr_…xxxx),
// в логи ключ не пишем. muselab/aigen (ml-content.mjs) НЕ трогаем — это отдельный модуль/роуты.
//
// Картинку Trellis забирает ПО ПУБЛИЧНОМУ URL: /p3d/<token> (одноразовый токен ≥32 симв, TTL ≤30 мин,
// без листинга, удаляется после завершения задачи). Этот роут регистрируется в server.mjs ДО общей
// авторизации (не /api/*), раздачу делает экспортируемая servePublicImage().
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const execFileP = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.PHOTO3D_DIR || path.join(HERE, '..', 'data', 'photo3d');
const UP_DIR = path.join(DATA_DIR, 'uploads');
const GLB_DIR = path.join(DATA_DIR, 'glb');
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const KEYS_FILE = process.env.TRELLIS_KEYS_FILE || '/root/.config/noa/trellis2-keys.json';
const LEGACY_KEY_FILE = process.env.TRELLIS_KEY_FILE || '/root/.config/noa/trellis2-api-key';
const TRELLIS_BASE = (process.env.TRELLIS_BASE || 'https://trellis2.app/api/v1').replace(/\/$/, '');

// Модели trellis2.app (docs/api-reference/createGeneration, сверено 15.12): single → image_url,
// multiview → image_urls (2..4). credits — ориентир; фактический расход берём из usage.credits_consumed ответа.
const MODELS = {
  trellis2: { label: 'Trellis 2', credits: 10, minImages: 1, maxImages: 1, multiview: false, ready: true },
  'trellis2-multiview': { label: 'Trellis 2 Multiview (2–4 фото)', credits: 12, minImages: 2, maxImages: 4, multiview: true, ready: true },
  tripo: { label: 'Tripo', credits: null, minImages: 1, maxImages: 1, multiview: false, ready: true },
  'tripo-multiview': { label: 'Tripo Multiview (2–4 фото)', credits: null, minImages: 2, maxImages: 4, multiview: true, ready: true },
};

const MAX_IMAGE = 100 * 1024 * 1024;    // одно фото (владелец 15.12: до 100 МБ)
const MAX_ZIP = 100 * 1024 * 1024;      // архив целиком
const MAX_ZIP_TOTAL = 600 * 1024 * 1024; // суммарно распакованных (защита от zip-бомбы; поднят под фото до 100 МБ)
const MAX_ZIP_FILES = 60;               // лимит числа фото в архиве
const PUB_TTL = 30 * 60 * 1000;         // TTL публичного токена картинки

const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const ZIP_TYPES = new Set(['application/zip', 'application/x-zip-compressed', 'application/octet-stream', 'multipart/x-zip']);
const EXT_BY_SIG = (buf) => {
  const s = buf.subarray(0, 12);
  if (s[0] === 0xff && s[1] === 0xd8) return 'jpg';
  if (s.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (s.toString('latin1', 0, 4) === 'RIFF' && s.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
};
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', glb: 'model/gltf-binary' };

// ───────── общие хелперы (копия паттерна ml-content, без зависимостей) ─────────
const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
function sameOrigin(req) {
  const origin = req.headers.origin || req.headers.referer;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
async function readRaw(req, limit) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too big'); parts.push(c); }
  return Buffer.concat(parts);
}
async function readJson(req, limit = 1 * 1024 * 1024) {
  const buf = await readRaw(req, limit);
  return JSON.parse(buf.toString('utf8') || '{}');
}
async function writeAtomic(file, text, mode = 0o600) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  await writeFile(tmp, text, { mode });
  await rename(tmp, file);
}

// ───────── ключи Trellis (мульти-ключи) ─────────
// Файл: {"keys":[{"id","label","key","enabled","exhausted","added","lastCheck","lastBalance"}]}.
// Первый ключ при первом запуске берётся из legacy-файла trellis2-api-key.
function mask(key) {
  const k = String(key || '');
  if (k.length < 6) return 'tr_…';
  return `tr_…${k.slice(-4)}`;
}
async function loadKeys() {
  let data = null;
  try { data = JSON.parse(await readFile(KEYS_FILE, 'utf8')); } catch {}
  if (!data || !Array.isArray(data.keys)) data = { keys: [] };
  if (data.keys.length === 0) {
    // миграция: засеять первый ключ из legacy-файла
    try {
      const legacy = (await readFile(LEGACY_KEY_FILE, 'utf8')).trim();
      if (legacy) {
        data.keys.push({ id: crypto.randomBytes(5).toString('hex'), label: 'основной', key: legacy, enabled: true, exhausted: false, added: new Date().toISOString() });
        await saveKeys(data);
      }
    } catch {}
  }
  return data;
}
async function saveKeys(data) { await writeAtomic(KEYS_FILE, JSON.stringify(data, null, 2)); }
const keyPublic = (k) => ({ id: k.id, label: k.label || '', enabled: k.enabled !== false, exhausted: !!k.exhausted, mask: mask(k.key), added: k.added || null, lastCheck: k.lastCheck || null, lastBalance: (k.lastBalance ?? null) });
async function markExhausted(id) {
  const data = await loadKeys();
  const k = data.keys.find((x) => x.id === id);
  if (k) { k.exhausted = true; await saveKeys(data); }
}
// Ключ вернул 401/403 → отключаем, чтобы pickKey перешёл к следующему (а не падать 502 на первом же битом ключе).
async function markInvalid(id) {
  const data = await loadKeys();
  const k = data.keys.find((x) => x.id === id);
  if (k) { k.enabled = false; k.lastError = 'недействителен (401/403)'; k.lastCheck = new Date().toISOString(); await saveKeys(data); }
}
// Баланс кредитов: отдельного эндпоинта у trellis2.app нет — берём credits_remaining из ответа генерации/опроса.
async function setBalance(id, remaining) {
  if (remaining == null || !Number.isFinite(Number(remaining))) return;
  const data = await loadKeys();
  const k = data.keys.find((x) => x.id === id);
  if (k) { k.lastBalance = Number(remaining); if (k.lastBalance > 0) k.exhausted = false; k.lastCheck = new Date().toISOString(); await saveKeys(data); }
}
const usageOf = (r) => r?.data?.usage || r?.data?.data?.usage || null;
// Первый активный, не-исчерпанный ключ (баланс/кредиты — вторым заходом; пока «включён и не исчерпан»).
async function pickKey() {
  const data = await loadKeys();
  return data.keys.find((k) => k.enabled !== false && !k.exhausted) || null;
}

// ───────── задачи ─────────
let jobs = null;
async function loadJobs() {
  if (jobs) return jobs;
  try { jobs = JSON.parse(await readFile(JOBS_FILE, 'utf8')); } catch { jobs = []; }
  if (!Array.isArray(jobs)) jobs = [];
  return jobs;
}
async function saveJobs() { await writeAtomic(JOBS_FILE, JSON.stringify(jobs || [])); }
const jobPublic = (j) => ({ id: j.id, created: j.created, model: j.model, credits: j.credits, keyMask: j.keyMask, status: j.status, error: j.error || null, glb: !!j.glb, preview: j.preview || null, uploadId: j.uploadId, images: (Array.isArray(j.uploadIds) ? j.uploadIds.length : 1) });

// ───────── публичная раздача картинки по токену (вызывается из server.mjs до авторизации) ─────────
const PUB = new Map(); // token -> { file, exp }
function pubCleanup() { const now = Date.now(); for (const [t, v] of PUB) if (v.exp <= now) PUB.delete(t); }
function newPubToken(file) {
  pubCleanup();
  const token = crypto.randomBytes(24).toString('hex'); // 48 символов
  PUB.set(token, { file, exp: Date.now() + PUB_TTL });
  return token;
}
export async function servePublicImage(req, res, pathname) {
  // /p3d/<token> — только GET/HEAD, одноразово по сути (после задачи токен удаляется), без листинга.
  const m = /^\/p3d\/([a-f0-9]{32,64})$/.exec(pathname);
  if (!m) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return true; }
  pubCleanup();
  const rec = PUB.get(m[1]);
  if (!rec) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return true; }
  try {
    const st = await stat(rec.file);
    const ext = rec.file.split('.').pop().toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') { res.end(); return true; }
    const rs = createReadStream(rec.file);
    rs.on('error', () => res.destroy());
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); }
  return true;
}
function dropPubFor(job) {
  if (!job) return;
  if (job.token) { PUB.delete(job.token); job.token = null; }
  if (Array.isArray(job.tokens)) { for (const t of job.tokens) PUB.delete(t); job.tokens = null; }
}

// ───────── Trellis REST ─────────
async function trellis(method, endpoint, key, body) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 60_000);
  try {
    const r = await fetch(`${TRELLIS_BASE}${endpoint}`, {
      method,
      // REST trellis2.app ждёт x-api-key; MCP-поверхность — Bearer. Шлём оба (безвредно), чтобы не ловить ложный 401.
      headers: { Authorization: `Bearer ${key}`, 'x-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
    let data = null;
    try { data = await r.json(); } catch {}
    return { status: r.status, ok: r.ok, data };
  } finally { clearTimeout(t); }
}
// Классификация ответа ключа: invalid (401/403) | exhausted (402/429 или текст «нет кредитов») | ok | error.
function classify(res) {
  if (res.status === 401 || res.status === 403) return 'invalid';
  if (res.status === 402 || res.status === 429) return 'exhausted';
  const msg = JSON.stringify(res.data || '').toLowerCase();
  if (/no credit|insufficient|not enough|нет кредит|credits? exhaust|quota/.test(msg)) return 'exhausted';
  return res.ok ? 'ok' : 'error';
}

function publicBase() {
  const u = process.env.DUBBING_PUBLIC_URL || '';
  return u.replace(/\/$/, '');
}

// ───────── zip ─────────
async function extractZip(buf, email) {
  const up = path.join(UP_DIR, emailSafe(email));
  await mkdir(up, { recursive: true });
  const zpath = path.join(os.tmpdir(), `p3d-${crypto.randomBytes(6).toString('hex')}.zip`);
  const tmpDir = path.join(os.tmpdir(), `p3d-x-${crypto.randomBytes(6).toString('hex')}`);
  await writeFile(zpath, buf, { mode: 0o600 });
  const out = [];
  try {
    // 1) защита от бомбы — суммарный несжатый размер и число записей из листинга
    const { stdout: list } = await execFileP('unzip', ['-l', zpath], { maxBuffer: 8 * 1024 * 1024 });
    const lines = list.split('\n');
    const foot = lines.reverse().find((l) => /^\s*\d+\s+\d+\s+files?/.test(l));
    const total = foot ? Number(foot.trim().split(/\s+/)[0]) : 0;
    if (total > MAX_ZIP_TOTAL) throw new Error('bomb');
    // 2) распаковка с junk paths (-j) → zip-slip невозможен (пути игнорируются), без перезаписи (-o off → используем tmpDir пустой)
    await mkdir(tmpDir, { recursive: true });
    await execFileP('unzip', ['-j', '-qq', '-o', zpath, '-d', tmpDir], { maxBuffer: 8 * 1024 * 1024 });
    // 3) берём только валидные картинки по сигнатуре, присваиваем новые id
    const names = (await readdir(tmpDir)).sort();
    for (const name of names) {
      if (out.length >= MAX_ZIP_FILES) break;
      const fp = path.join(tmpDir, name);
      let fb;
      try { const st = await stat(fp); if (!st.isFile() || st.size === 0 || st.size > MAX_IMAGE) continue; fb = await readFile(fp); } catch { continue; }
      const ext = EXT_BY_SIG(fb);
      if (!ext) continue;
      const id = 'u' + crypto.randomBytes(8).toString('hex') + '.' + ext;
      await writeFile(path.join(up, id), fb, { mode: 0o600 });
      out.push({ id, name: path.basename(name), kind: 'image', size: fb.length });
    }
  } finally {
    await rm(zpath, { force: true }).catch(() => {});
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  return out;
}

const emailSafe = (email) => crypto.createHash('sha256').update(String(email || 'anon')).digest('hex').slice(0, 16);
const uploadPath = (email, id) => path.join(UP_DIR, emailSafe(email), path.basename(id));

// ───────── опрос задачи у Trellis + докачка GLB ─────────
async function pollJob(job) {
  if (job.status === 'completed' || job.status === 'failed') return job;
  const data = await loadKeys();
  const k = data.keys.find((x) => x.id === job.keyId);
  if (!k) { job.status = 'failed'; job.error = 'ключ задачи не найден'; dropPubFor(job); await saveJobs(); return job; }
  const r = await trellis('GET', `/tasks/${encodeURIComponent(job.trellisId)}`, k.key);
  const cls = classify(r);
  if (cls === 'invalid') { job.error = 'ключ недействителен'; await saveJobs(); return job; }
  const u = usageOf(r);
  if (u) { if (u.credits_consumed != null) job.credits = Number(u.credits_consumed); if (u.credits_remaining != null) await setBalance(job.keyId, u.credits_remaining); }
  const status = String(r.data?.status || r.data?.data?.status || '').toLowerCase();
  if (status === 'completed' || status === 'success' || status === 'succeeded') {
    const url = r.data?.data?.model_url || r.data?.model_url || r.data?.data?.data?.model_url;
    if (url) {
      try {
        await mkdir(GLB_DIR, { recursive: true });
        const gr = await fetch(url, { signal: AbortSignal.timeout(120_000) });
        if (gr.ok) {
          const ab = Buffer.from(await gr.arrayBuffer());
          await writeFile(path.join(GLB_DIR, `${job.id}.glb`), ab, { mode: 0o600 });
          job.glb = true;
        } else { job.error = 'не удалось скачать GLB (' + gr.status + ')'; }
      } catch (e) { job.error = 'ошибка скачивания GLB'; }
    } else { job.error = 'в ответе нет model_url'; }
    job.preview = r.data?.data?.preview_url || r.data?.data?.thumbnail_url || r.data?.preview_url || null;
    job.status = job.glb ? 'completed' : 'failed';
    dropPubFor(job);
  } else if (status === 'failed' || status === 'error') {
    job.status = 'failed'; job.error = r.data?.error || r.data?.data?.error || 'задача Trellis не выполнена';
    dropPubFor(job);
  } else {
    job.status = 'processing';
  }
  await saveJobs();
  return job;
}

// ───────── главный обработчик ─────────
export async function handleTrellis3d(req, res, pathname, { ctx, log } = {}) {
  if (!pathname.startsWith('/api/ml/photo3d')) return false;
  // defense-in-depth: gate() уже отдал 403 не-админу, но проверяем ещё раз здесь.
  if (!ctx || ctx.admin !== true) { send(res, 403, { ok: false, error: 'доступ только у владельца' }); return true; }
  const email = ctx.email || 'owner';
  const method = req.method;
  const writeGuard = () => { if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return false; } return true; };

  // GET /config — модели/цены + публичный URL настроен?
  if (method === 'GET' && pathname === '/api/ml/photo3d/config') {
    send(res, 200, { ok: true, models: MODELS, publicReady: !!publicBase() });
    return true;
  }

  // ── Ключи (только владелец; маски наружу) ──
  if (pathname === '/api/ml/photo3d/keys') {
    if (method === 'GET') {
      const data = await loadKeys();
      send(res, 200, { ok: true, keys: data.keys.map(keyPublic) });
      return true;
    }
    if (method === 'POST') {
      if (!writeGuard()) return true;
      let b; try { b = await readJson(req); } catch { send(res, 400, { ok: false, error: 'плохой JSON' }); return true; }
      const data = await loadKeys();
      const act = b.action;
      if (act === 'add') {
        const key = String(b.key || '').trim();
        if (!/^tr_/.test(key) || key.length < 10) { send(res, 400, { ok: false, error: 'ключ должен начинаться с tr_' }); return true; }
        data.keys.push({ id: crypto.randomBytes(5).toString('hex'), label: String(b.label || '').slice(0, 60), key, enabled: true, exhausted: false, added: new Date().toISOString() });
      } else if (act === 'delete') {
        const i = data.keys.findIndex((k) => k.id === b.id); if (i < 0) { send(res, 404, { ok: false, error: 'ключ не найден' }); return true; }
        data.keys.splice(i, 1);
      } else if (act === 'toggle' || act === 'label' || act === 'reset') {
        const k = data.keys.find((x) => x.id === b.id); if (!k) { send(res, 404, { ok: false, error: 'ключ не найден' }); return true; }
        if (act === 'toggle') k.enabled = !!b.enabled;
        if (act === 'label') k.label = String(b.label || '').slice(0, 60);
        if (act === 'reset') k.exhausted = false; // «снова пробовать»
      } else { send(res, 400, { ok: false, error: 'неизвестное действие' }); return true; }
      await saveKeys(data);
      if (log) await log(ctx, 'content', `photo3d ключи: ${act}`, {});
      send(res, 200, { ok: true, keys: data.keys.map(keyPublic) });
      return true;
    }
    send(res, 405, { ok: false, error: 'метод не поддерживается' }); return true;
  }

  // POST /keys/check — GET /models у Trellis (без трат); обновить статус ключа
  if (method === 'POST' && pathname === '/api/ml/photo3d/keys/check') {
    if (!writeGuard()) return true;
    let b; try { b = await readJson(req); } catch { send(res, 400, { ok: false, error: 'плохой JSON' }); return true; }
    const data = await loadKeys();
    const k = data.keys.find((x) => x.id === b.id); if (!k) { send(res, 404, { ok: false, error: 'ключ не найден' }); return true; }
    let r; try { r = await trellis('GET', '/models', k.key); } catch { send(res, 502, { ok: false, error: 'Trellis недоступен' }); return true; }
    const cls = classify(r);
    k.lastCheck = new Date().toISOString();
    if (cls === 'invalid') { send(res, 200, { ok: true, valid: false, status: 'ключ недействителен', key: keyPublic(k) }); await saveKeys(data); return true; }
    if (cls === 'ok') { k.exhausted = false; await saveKeys(data); send(res, 200, { ok: true, valid: true, status: 'рабочий', key: keyPublic(k) }); return true; }
    if (cls === 'exhausted') { k.exhausted = true; await saveKeys(data); send(res, 200, { ok: true, valid: true, status: 'нет кредитов', key: keyPublic(k) }); return true; }
    await saveKeys(data);
    send(res, 200, { ok: true, valid: false, status: 'ошибка ' + r.status, key: keyPublic(k) });
    return true;
  }

  // POST /upload — фото (raw blob) или zip; возвращает список загруженных картинок
  if (method === 'POST' && pathname === '/api/ml/photo3d/upload') {
    if (!writeGuard()) return true;
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const isZip = ZIP_TYPES.has(type) && type !== 'application/octet-stream' ? true : type === 'application/octet-stream';
    // zip определяем по типу или по сигнатуре PK
    let buf;
    try { buf = await readRaw(req, MAX_ZIP); } catch { send(res, 413, { ok: false, error: 'файл больше 100 МБ' }); return true; }
    if (!buf.length) { send(res, 400, { ok: false, error: 'пустой файл' }); return true; }
    const looksZip = buf[0] === 0x50 && buf[1] === 0x4b; // PK
    if (looksZip) {
      let items;
      try { items = await extractZip(buf, email); }
      catch (e) { send(res, e.message === 'bomb' ? 413 : 400, { ok: false, error: e.message === 'bomb' ? 'архив распаковывается в слишком большой объём' : 'не удалось распаковать архив' }); return true; }
      if (!items.length) { send(res, 400, { ok: false, error: 'в архиве нет картинок jpg/png/webp' }); return true; }
      send(res, 200, { ok: true, kind: 'zip', items });
      return true;
    }
    const ext = IMAGE_EXT[type] || EXT_BY_SIG(buf);
    if (!ext) { send(res, 415, { ok: false, error: 'нужна картинка jpeg/png/webp или zip-архив' }); return true; }
    if (buf.length > MAX_IMAGE) { send(res, 413, { ok: false, error: 'картинка больше 100 МБ' }); return true; }
    if (!EXT_BY_SIG(buf)) { send(res, 400, { ok: false, error: 'файл не похож на картинку' }); return true; }
    const up = path.join(UP_DIR, emailSafe(email));
    await mkdir(up, { recursive: true });
    const id = 'u' + crypto.randomBytes(8).toString('hex') + '.' + ext;
    await writeFile(path.join(up, id), buf, { mode: 0o600 });
    send(res, 200, { ok: true, kind: 'image', items: [{ id, kind: 'image', size: buf.length }] });
    return true;
  }

  // GET /thumb/<id> — показать загруженную картинку (миниатюра средствами CSS)
  if (method === 'GET' && pathname.startsWith('/api/ml/photo3d/thumb/')) {
    const id = path.basename(decodeURIComponent(pathname.slice('/api/ml/photo3d/thumb/'.length)));
    const fp = uploadPath(email, id);
    try {
      const st = await stat(fp); const ext = id.split('.').pop().toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'private, max-age=600' });
      const rs = createReadStream(fp); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); rs.pipe(res);
    } catch { res.writeHead(404); res.end(); }
    return true;
  }

  // POST /generate — {uploadId, model}; создать задачу Trellis
  if (method === 'POST' && pathname === '/api/ml/photo3d/generate') {
    if (!writeGuard()) return true;
    let b; try { b = await readJson(req); } catch { send(res, 400, { ok: false, error: 'плохой JSON' }); return true; }
    const model = String(b.model || 'trellis2');
    const spec = MODELS[model];
    if (!spec) { send(res, 400, { ok: false, error: 'неизвестная модель' }); return true; }
    if (!spec.ready) { send(res, 400, { ok: false, error: 'эта модель пока недоступна' }); return true; }
    // Собрать список фото: multiview → uploadIds (2..4), иначе одно uploadId.
    let ids = Array.isArray(b.uploadIds) ? b.uploadIds : (b.uploadId ? [b.uploadId] : []);
    ids = ids.map((x) => path.basename(String(x || ''))).filter(Boolean);
    ids = [...new Set(ids)]; // без дублей
    if (!ids.length) { send(res, 400, { ok: false, error: 'фото не найдено, загрузите заново' }); return true; }
    if (spec.multiview) {
      if (ids.length < spec.minImages) { send(res, 400, { ok: false, error: `для этой модели нужно от ${spec.minImages} фото` }); return true; }
    } else {
      ids = ids.slice(0, 1);
    }
    if (ids.length > spec.maxImages) ids = ids.slice(0, spec.maxImages);
    const fps = ids.map((id) => uploadPath(email, id));
    for (const fp of fps) if (!existsSync(fp)) { send(res, 400, { ok: false, error: 'фото не найдено, загрузите заново' }); return true; }
    const base = publicBase();
    if (!base) { send(res, 503, { ok: false, error: 'публичный URL панели не настроен — Trellis не сможет забрать картинку' }); return true; }

    // подобрать ключ, пройтись по исчерпанным с фолбэком
    await loadJobs();
    let lastErr = 'нет активных ключей';
    for (let guard = 0; guard < 12; guard++) {
      const k = await pickKey();
      if (!k) { send(res, 503, { ok: false, error: lastErr === 'нет активных ключей' ? 'нет активных ключей — добавьте ключ с кредитами в настройках' : lastErr }); return true; }
      const tokens = fps.map((fp) => newPubToken(fp));
      const urls = tokens.map((t) => `${base}/p3d/${t}`);
      const payload = spec.multiview ? { image_urls: urls, model, mode: 'async' } : { image_url: urls[0], model, mode: 'async' };
      const dropTokens = () => { for (const t of tokens) PUB.delete(t); };
      let r;
      try { r = await trellis('POST', '/3d/generations', k.key, payload); }
      catch { dropTokens(); send(res, 502, { ok: false, error: 'Trellis недоступен' }); return true; }
      const cls = classify(r);
      if (cls === 'invalid') { dropTokens(); await markInvalid(k.id); lastErr = 'нет рабочих ключей — добавьте действующий ключ в настройках'; continue; }
      if (cls === 'exhausted') { dropTokens(); await markExhausted(k.id); lastErr = 'все ключи исчерпаны'; continue; }
      if (cls !== 'ok') { dropTokens(); send(res, 502, { ok: false, error: 'Trellis вернул ошибку ' + r.status }); return true; }
      const trellisId = r.data?.id || r.data?.data?.id || r.data?.task_id;
      if (!trellisId) { dropTokens(); send(res, 502, { ok: false, error: 'Trellis не вернул id задачи' }); return true; }
      const usage = usageOf(r);
      const credits = usage && usage.credits_consumed != null ? Number(usage.credits_consumed) : spec.credits;
      if (usage && usage.credits_remaining != null) await setBalance(k.id, usage.credits_remaining);
      const job = { id: crypto.randomBytes(8).toString('hex'), created: new Date().toISOString(), email, model, credits, keyId: k.id, keyMask: mask(k.key), uploadId: ids[0], uploadIds: ids, tokens, trellisId, status: 'processing', glb: false };
      jobs.unshift(job);
      if (jobs.length > 200) jobs = jobs.slice(0, 200);
      await saveJobs();
      if (log) await log(ctx, 'content', `photo3d создать (${model}, фото: ${ids.length})`, { result: 'ок' });
      send(res, 200, { ok: true, job: jobPublic(job) });
      return true;
    }
    send(res, 503, { ok: false, error: 'все ключи исчерпаны' });
    return true;
  }

  // GET /jobs — список задач владельца
  if (method === 'GET' && pathname === '/api/ml/photo3d/jobs') {
    await loadJobs();
    send(res, 200, { ok: true, jobs: jobs.filter((j) => j.email === email).slice(0, 50).map(jobPublic) });
    return true;
  }

  // GET /task/<id> — опрос статуса (сервер сам ходит в Trellis)
  if (method === 'GET' && pathname.startsWith('/api/ml/photo3d/task/')) {
    await loadJobs();
    const id = path.basename(decodeURIComponent(pathname.slice('/api/ml/photo3d/task/'.length)));
    const job = jobs.find((j) => j.id === id && j.email === email);
    if (!job) { send(res, 404, { ok: false, error: 'задача не найдена' }); return true; }
    try { await pollJob(job); } catch { /* сеть — вернём текущий статус */ }
    send(res, 200, { ok: true, job: jobPublic(job) });
    return true;
  }

  // GET /glb/<id> — скачать GLB
  if (method === 'GET' && pathname.startsWith('/api/ml/photo3d/glb/')) {
    await loadJobs();
    const id = path.basename(decodeURIComponent(pathname.slice('/api/ml/photo3d/glb/'.length)));
    const job = jobs.find((j) => j.id === id && j.email === email);
    if (!job || !job.glb) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return true; }
    const fp = path.join(GLB_DIR, `${job.id}.glb`);
    try {
      const st = await stat(fp);
      const download = new URL(req.url, 'http://x').searchParams.get('dl') === '1';
      res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Content-Length': st.size, 'Cache-Control': 'private, max-age=86400', 'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="photo3d-${job.id}.glb"` });
      const rs = createReadStream(fp); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); rs.pipe(res);
    } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); }
    return true;
  }

  send(res, 404, { ok: false, error: 'неизвестный роут' });
  return true;
}
