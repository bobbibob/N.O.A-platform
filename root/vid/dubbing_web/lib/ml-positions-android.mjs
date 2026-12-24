// Позиции ML с телефона владельца (идея владельца 16.11.2026): APK («Око сети») снимает мобильную выдачу
// mercadolivre.com.br в скрытом WebView и присылает один JSON на прогон. Контракт — у Лукаса:
// web-agents/agent-mw73czbc-70ea31/ml/data/positions/android/SPEC.md. Сервер только принимает файл в его inbox,
// разбор и запись в ml.db — таймер ml-positions Лукаса (run_id test… или "test": true он уводит в android/test/).
// Маршруты вне /api/ml/ (там вход Google для людей): у телефона свой ключ устройства, на сервере хранится только хеш.
//   POST /api/ml-positions/android/register — выдать ключ; только пока есть файл register.open (ставит агент перед
//        установкой APK) и устройство ещё не зарегистрировано. Файл удаляется сразу после выдачи.
//   GET  /api/ml-positions/android/config   — запросы и наши карточки из queries.json.
//   POST /api/ml-positions/android/run      — прогон → inbox/<run_id>.json (сверка WebView↔приложение → compare/).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_DIR = '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/data/positions/android';
const STATUSES = new Set(['ok', 'partial', 'captcha', 'logged_out', 'blocked', 'no_results', 'error']);
const RUN_ID = /^[A-Za-z0-9_-]{8,64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const MLB = /^MLB\d{6,14}$/;
const SEEN = /^(MLBU?\d{6,14})$/;

const sha = s => createHash('sha256').update(s).digest('hex');
const exists = p => stat(p).then(() => true, () => false);
const pos = v => v === null || (Number.isInteger(v) && v >= 1 && v <= 1000);

// Возвращает очищенный прогон или строку с причиной отказа. Только известные поля — чужие карточки и данные
// аккаунта на сервер не попадают, даже если клиент их пришлёт.
export function cleanRun(run) {
  if (!run || typeof run !== 'object' || Array.isArray(run)) return 'нужен JSON-объект';
  if (run.v !== 1) return 'v должен быть 1';
  if (!RUN_ID.test(String(run.run_id || ''))) return 'некорректный run_id';
  if (!ISO.test(String(run.started || '')) || !ISO.test(String(run.finished || ''))) return 'started/finished — UTC ISO';
  if (!Array.isArray(run.results) || run.results.length > 200) return 'results — массив до 200';
  const mode = run.mode === undefined ? 'run' : run.mode;
  if (!['run', 'compare'].includes(mode)) return 'mode: run | compare';
  const client = run.client === undefined ? undefined : String(run.client);
  if (client !== undefined && !/^[a-z0-9.-]{1,24}$/.test(client)) return 'некорректный client';
  const results = [];
  for (const r of run.results) {
    if (!r || typeof r !== 'object') return 'некорректный элемент results';
    const q = typeof r.q === 'string' ? r.q.trim() : '';
    if (!q || q.length > 200) return 'q — строка до 200';
    if (!ISO.test(String(r.ts || ''))) return 'ts — UTC ISO';
    if (!STATUSES.has(r.status)) return `status: ${[...STATUSES].join(' | ')}`;
    if (!Number.isInteger(r.scanned) || r.scanned < 0 || r.scanned > 1000) return 'scanned — целое 0..1000';
    if (!Array.isArray(r.hits) || r.hits.length > 50) return 'hits — массив до 50';
    const hits = [];
    for (const h of r.hits) {
      if (!h || !MLB.test(String(h.mlb || ''))) return 'hits[].mlb — MLB…';
      if (!pos(h.organic_pos ?? null) || !pos(h.ad_pos ?? null)) return 'organic_pos/ad_pos — целое ≥1 или null';
      if (h.abs_pos !== undefined && !pos(h.abs_pos)) return 'abs_pos — целое ≥1';
      if (h.seen_id !== undefined && !SEEN.test(String(h.seen_id))) return 'seen_id — MLB…/MLBU…';
      const hit = { mlb: h.mlb, organic_pos: h.organic_pos ?? null, ad_pos: h.ad_pos ?? null };
      if (h.abs_pos !== undefined) hit.abs_pos = h.abs_pos;
      if (h.seen_id !== undefined) hit.seen_id = h.seen_id;
      hits.push(hit);
    }
    results.push({ q, ts: r.ts, status: r.status, scanned: r.scanned, hits });
  }
  const out = { v: 1, run_id: run.run_id, started: run.started, finished: run.finished, results };
  if (client !== undefined) out.client = client;
  if (mode !== 'run') out.mode = mode;
  if (run.test === true) out.test = true;
  return out;
}

export function createMlPositionsAndroid({ dir = process.env.ML_POSITIONS_ANDROID_DIR || DEFAULT_DIR } = {}) {
  const keyFile = path.join(dir, 'device-key.json');
  const openFile = path.join(dir, 'register.open');

  async function deviceOk(req) {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(req.headers.authorization || ''));
    if (!m) return false;
    let saved;
    try { saved = JSON.parse(await readFile(keyFile, 'utf8')); } catch { return false; }
    const a = Buffer.from(sha(m[1]), 'hex'), b = Buffer.from(String(saved.sha256 || ''), 'hex');
    return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
  }

  async function writeOnce(file, data) {
    if (await exists(file)) return false;
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    await writeFile(tmp, JSON.stringify(data, null, 1) + '\n');
    await rename(tmp, file);
    return true;
  }

  return async function handle(req, res, pathname, { send, body }) {
    if (!pathname.startsWith('/api/ml-positions/android/')) return false;
    const route = pathname.slice('/api/ml-positions/android/'.length);
    if (req.method === 'POST' && route === 'register') {
      if (!(await exists(openFile)) || await exists(keyFile)) { send(res, 403, { error: 'Регистрация закрыта.' }); return true; }
      await rm(openFile, { force: true });
      const key = randomBytes(32).toString('base64url');
      await writeFile(keyFile, JSON.stringify({ sha256: sha(key), created: new Date().toISOString() }) + '\n', { mode: 0o600 });
      send(res, 200, { key });
      return true;
    }
    if (!['config', 'run'].includes(route)) { send(res, 404, { error: 'Не найдено.' }); return true; }
    if (!(await deviceOk(req))) { send(res, 401, { error: 'Нужен ключ устройства.' }); return true; }
    if (req.method === 'GET' && route === 'config') {
      let q;
      try { q = JSON.parse(await readFile(path.join(dir, 'queries.json'), 'utf8')); } catch { send(res, 503, { error: 'Список запросов недоступен.' }); return true; }
      const { v, seller_id, depth, max_runs_per_day, queries, targets } = q;
      send(res, 200, { v, seller_id, depth, max_runs_per_day, queries, targets });
      return true;
    }
    if (req.method === 'POST' && route === 'run') {
      let run;
      try { run = cleanRun(await body(req)); } catch { send(res, 400, { error: 'Некорректный JSON.' }); return true; }
      if (typeof run === 'string') { send(res, 400, { error: run }); return true; }
      const file = path.join(dir, run.mode === 'compare' ? 'compare' : 'inbox', `${run.run_id}.json`);
      const created = await writeOnce(file, run);
      send(res, 200, { ok: true, run_id: run.run_id, duplicate: !created });
      return true;
    }
    send(res, 405, { error: 'Метод не поддерживается.' });
    return true;
  };
}
