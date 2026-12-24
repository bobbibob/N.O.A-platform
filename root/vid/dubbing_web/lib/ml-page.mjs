// /ml page data (08.11.2026): read-only view of the ML report written by Lukas
// (agent-mw73czbc-70ea31/ml/data/reports/ml-page.json). Never returns the raw file:
// whitelisted top-level keys only, secret-like keys dropped, token-like strings masked.
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const ML_PAGE_FILE = process.env.ML_PAGE_FILE || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/data/reports/ml-page.json';

const TOP_KEYS = ['generated_at', 'report_generated_at', 'history_from', 'history_to', 'account', 'ads_status', 'last_run', 'days', 'sku', 'sources', 'notes', 'k13', 'analytics', 'ads_unmapped', 'ads_campaigns', 'orders_hourly', 'positions', 'days_sku', 'variants_meta'];
const ACCOUNT_KEYS = ['nickname', 'level_id', 'power_seller_status'];
const SECRET_KEY = /token|secret|password|passwd|access|refresh|client_|api_?key|authorization|cookie/i;
const MAX_FILE = 8 * 1024 * 1024;

function maskString(s) {
  return String(s)
    .replace(/((?:access_|refresh_)?token|secret|client_secret|password|api_?key)(["']?\s*[=:]\s*["']?)[^\s&"',;]+/gi, '$1$2***')
    .replace(/APP_USR-[A-Za-z0-9_-]+/g, 'APP_USR-***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .replace(/\b(gsk|sk|xox[a-z])[-_][A-Za-z0-9_-]{8,}/g, '$1_***');
}

export function sanitize(value, depth = 0) {
  if (depth > 12) return null;
  if (typeof value === 'string') return maskString(value).slice(0, 4000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 5000).map((v) => sanitize(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  return null;
}

export function buildMlPage(raw) {
  const out = {};
  for (const key of TOP_KEYS) {
    if (!(key in raw)) continue;
    if (key === 'account' && raw.account && typeof raw.account === 'object') {
      out.account = {};
      for (const k of ACCOUNT_KEYS) if (k in raw.account) out.account[k] = sanitize(raw.account[k]);
      continue;
    }
    out[key] = sanitize(raw[key]);
  }
  return out;
}

export async function readMlPage(file = ML_PAGE_FILE) {
  const checked_at = new Date().toISOString();
  let st;
  try { st = await stat(file); } catch { return { state: 'waiting', checked_at }; }
  if (!st.isFile() || st.size > MAX_FILE) return { state: 'error', error: 'файл отчёта недоступен', checked_at };
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { state: 'error', error: 'неверный формат отчёта', checked_at };
    return { state: 'ok', checked_at, file_mtime: st.mtime.toISOString(), data: buildMlPage(raw) };
  } catch {
    return { state: 'error', error: 'отчёт не читается (JSON)', checked_at, file_mtime: st.mtime.toISOString() };
  }
}

// Проблемный товар (Лукас): ml/data/problem_items.json — тот же безопасный ридер. Файла нет → state "waiting".
export const ML_PROBLEMS_FILE = process.env.ML_PROBLEMS_FILE || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/data/problem_items.json';

export async function readMlProblems(file = ML_PROBLEMS_FILE) {
  const checked_at = new Date().toISOString();
  let st;
  try { st = await stat(file); } catch { return { state: 'waiting', checked_at }; }
  if (!st.isFile() || st.size > MAX_FILE) return { state: 'error', error: 'файл недоступен', checked_at };
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return { state: 'error', error: 'неверный формат', checked_at };
    return { state: 'ok', checked_at, file_mtime: st.mtime.toISOString(), data: sanitize(raw) };
  } catch { return { state: 'error', error: 'файл не читается', checked_at }; }
}

// Кнопка «Обновить» (08.11.2026): запускает ml/refresh.sh Лукаса (≤10 GET, кулдаун 15 мин, остаток лимита ≥25).
// Возвращает только поля ok/reason/used/retry_in_s/generated_at из последней строки JSON скрипта.
export const ML_REFRESH_SH = process.env.ML_REFRESH_SH || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/refresh.sh';
export function runMlRefresh() {
  return new Promise((resolve) => {
    execFile(ML_REFRESH_SH, [], { timeout: 120000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      try {
        const j = JSON.parse(String(stdout || '').trim().split('\n').pop());
        const out = {};
        for (const k of ['ok', 'reason', 'used', 'retry_in_s', 'generated_at']) if (k in j) out[k] = j[k];
        resolve(out);
      } catch {
        resolve({ ok: false, reason: err && err.killed ? 'timeout' : 'error' });
      }
    });
  });
}

// Аудит карточек (T-ML-AUDIT-PAGE, 10.11.2026): только чтение ml/audit/*.md|html|pdf.
// Карточка: K, MLB, SKU и название из шапки отчёта; фото — data/thumbs.json; SKU-запас — sku[] из ml-page.json;
// статус good/bad — audit/status.json (Лукас). К ML ничего не запрашиваем.
export const ML_AUDIT_DIR = process.env.ML_AUDIT_DIR || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/audit';
export const ML_AUDIT_STATUS_FILE = process.env.ML_AUDIT_STATUS_FILE || '';
export const ML_THUMBS_FILE = process.env.ML_THUMBS_FILE || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/data/thumbs.json';
const AUDIT_NAME = /^(?:K\d{1,2}|SEMK|SUMMARY)-[A-Za-z0-9-]{1,40}$/;
const AUDIT_MIME = { md: 'text/markdown; charset=utf-8', html: 'text/html; charset=utf-8', pdf: 'application/pdf' };

async function readJsonSafe(file) {
  try { const st = await stat(file); if (!st.isFile() || st.size > MAX_FILE) return null; return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

const plain = (s) => String(s || '').replace(/\*\*|__|`/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

export function parseAuditMd(md) {
  const head = {};
  for (const line of md.split('\n').slice(0, 30)) {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*(.+?)\s*\|\s*$/);
    if (m) head[m[1]] = m[2];
  }
  const title1 = (md.match(/^#\s+(.+)$/m) || [])[1] || '';
  const mlb = ((head.MLB || head['MLB / SKU'] || title1).match(/MLB\d{6,}/) || [])[0] || '';
  const skuRaw = head.SKU || (head['MLB / SKU'] || '').split('/').slice(1).join('/');
  const sku = (plain(skuRaw).match(/^[^\s(;,]+/) || [])[0] || '';
  const name = plain(head['Заголовок'] || '').replace(/\s*\(\d+\s*симв[^)]*\)\s*$/, '');
  // Вывод: первый пункт раздела «## 1. Вывод…», иначе первая содержательная строка после шапки.
  let verdict = '';
  const sec = md.split(/^##\s+/m).find((s) => /^1\.\s*Вывод/i.test(s));
  if (sec) {
    const item = sec.split('\n').slice(1).find((l) => /^\s*(?:\d+\.|[-*])\s+\S/.test(l));
    if (item) verdict = plain(item.replace(/^\s*(?:\d+\.|[-*])\s+/, ''));
  }
  if (!verdict) verdict = plain(md.split('\n').find((l, i) => i > 0 && l.trim() && !/^[#|>]/.test(l.trim())) || '');
  if (/^В ML ничего не менял/i.test(verdict)) verdict = plain(title1);
  const bold = verdict.match(/^(.{6,140}?[.!?])\s/);
  return { mlb, sku, name, title: plain(title1), verdict: maskString(bold ? bold[1] : verdict.slice(0, 220)) };
}

export async function readMlAudit({ dir = ML_AUDIT_DIR, thumbsFile = ML_THUMBS_FILE, pageFile = ML_PAGE_FILE } = {}) {
  const checked_at = new Date().toISOString();
  let names;
  try { names = await readdir(dir); } catch { return { state: 'waiting', checked_at }; }
  const thumbs = (await readJsonSafe(thumbsFile)) || {};
  const page = (await readJsonSafe(pageFile)) || {};
  const skuByMlb = {};
  for (const s of Array.isArray(page.sku) ? page.sku : []) if (s && s.mlb) skuByMlb[s.mlb] = s;
  const statusRaw = await readJsonSafe(ML_AUDIT_STATUS_FILE || path.join(dir, 'status.json'));
  const status = statusRaw && typeof statusRaw === 'object' && !Array.isArray(statusRaw) ? statusRaw : null;
  const bases = [...new Set(names.map((n) => n.replace(/\.(md|html|pdf)$/, '')).filter((b) => AUDIT_NAME.test(b) && names.includes(b + '.md')))];
  const items = [];
  for (const base of bases) {
    let md;
    try { md = await readFile(path.join(dir, base + '.md'), 'utf8'); } catch { continue; }
    const p = parseAuditMd(md.slice(0, 200000));
    const k = base.startsWith('SUMMARY') ? 'SUMMARY' : base.split('-')[0];
    const ref = skuByMlb[p.mlb] || {};
    const st = status && p.mlb && status[p.mlb] && typeof status[p.mlb] === 'object' ? status[p.mlb] : null;
    const thumb = typeof thumbs[p.mlb] === 'string' && /^https:\/\/http2\.mlstatic\.com\//.test(thumbs[p.mlb]) ? thumbs[p.mlb] : '';
    items.push(sanitize({
      id: base, k, mlb: p.mlb, sku: (st && st.sku) || p.sku || ref.sku || '', name: p.name || ref.title || '', title: p.title,
      verdict: p.verdict, thumb, summary: k === 'SUMMARY',
      status: st && (st.status === 'good' || st.status === 'bad') ? st.status : '', reason: st && st.reason ? String(st.reason) : '',
      files: ['md', 'html', 'pdf'].filter((e) => names.includes(`${base}.${e}`)),
    }));
  }
  const order = (it) => (it.summary ? -1 : it.k === 'SEMK' ? 99 : Number(it.k.slice(1)) || 98);
  items.sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id));
  // Блок «Изменения за неделю»: changes.json + meta.json от еженедельного прогона (только чтение).
  const changes = await readJsonSafe(path.join(dir, 'changes.json'));
  const meta = await readJsonSafe(path.join(dir, 'meta.json'));
  return { state: 'ok', checked_at, status_file: !!status, items, changes: changes && typeof changes === 'object' ? sanitize(changes) : null, meta: meta && typeof meta === 'object' ? sanitize(meta) : null };
}

// Отдаёт один файл отчёта по строгому имени (без путей); null — нет такого.
export async function readMlAuditFile(name, dir = ML_AUDIT_DIR) {
  const m = String(name || '').match(/^([A-Za-z0-9-]{1,60})\.(md|html|pdf)$/);
  if (!m || !AUDIT_NAME.test(m[1])) return null;
  const file = path.join(dir, m[0]);
  try {
    const st = await stat(file);
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return null;
    return { mime: AUDIT_MIME[m[2]], body: await readFile(file), ext: m[2] };
  } catch { return null; }
}
