// /ml «Ошибки карточек» → кнопка «Исправить» (#168, владелец 12.11.2026: «Без исправить ничего не делать»).
// Thin HTTP wrapper over card_fix.py (Лукас): list/plan are read-only; apply runs only from a POST
// made by the owner's click (double confirm on the page), one at a time, with a journal entry.
// The confirm key is read here and passed only via env; it never reaches a response or a log.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const CARD_FIX = process.env.ML_CARD_FIX || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/card_fix.py';
export const CARD_FIX_KEY_FILE = process.env.ML_CARD_FIX_KEY_FILE || path.join(path.dirname(CARD_FIX), 'secrets', 'card-fix-confirm.key');

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TIMEOUT = 60_000;

// exit 0 → 200, exit 1 (refused) → 409, exit 4 (ML rejected / verify failed) and others → 502.
export function runCardFix(args, { env, script = CARD_FIX, python = 'python3' } = {}) {
  return new Promise((resolve) => {
    execFile(python, [script, ...args], { timeout: TIMEOUT, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      let body;
      try { body = JSON.parse(String(stdout || '').trim() || 'null'); } catch { body = null; }
      if (!body || typeof body !== 'object') {
        const msg = String(stderr || err?.message || 'нет ответа').trim().split('\n').pop().slice(0, 300);
        body = { ok: false, error: msg };
      }
      if (code !== 0 && body.ok === undefined) body.ok = false;
      resolve({ code, status: code === 0 ? 200 : code === 1 ? 409 : 502, body });
    });
  });
}

let busy = false;
async function oneAtATime(fn) {
  if (busy) return { status: 429, body: { ok: false, error: 'уже выполняется другое исправление, повторите через минуту' } };
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function readBody(req, limit = 4096) {
  let s = '';
  for await (const ch of req) { s += ch; if (s.length > limit) throw new Error('too big'); }
  return s ? JSON.parse(s) : {};
}

export async function applyFix(id, opts = {}) {
  let key;
  try { key = (await readFile(opts.keyFile || CARD_FIX_KEY_FILE, 'utf8')).trim(); } catch { key = ''; }
  if (!key) return { status: 503, body: { ok: false, error: 'нет ключа подтверждения на сервере' } };
  return runCardFix(['apply', id], { ...opts, env: { ...opts.env, ML_CARD_FIX_CONFIRM_KEY: key } });
}

// Returns true when the request was handled.
export async function handleMlCardFix(req, res, pathname, opts = {}) {
  if (pathname !== '/api/ml/card-fix' && !pathname.startsWith('/api/ml/card-fix/')) return false;
  const rest = pathname.slice('/api/ml/card-fix'.length).split('/').filter(Boolean);

  if (req.method === 'GET' && rest.length === 0) {
    const r = await runCardFix(['list'], opts);
    if (r.code === 0) r.body.can_fix = !!opts.canFix;
    send(res, r.status, r.body); return true;
  }
  if (req.method === 'GET' && rest.length === 2 && rest[0] === 'plan') {
    if (!ID_RE.test(rest[1])) { send(res, 400, { ok: false, error: 'неверный id записи' }); return true; }
    const r = await runCardFix(['plan', rest[1]], opts);
    send(res, r.status, r.body); return true;
  }
  if (req.method !== 'POST' || rest.length !== 0) return false;
  if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
  if (!opts.canFix) { send(res, 403, { ok: false, error: 'исправлять может только владелец' }); return true; }
  let id;
  try { id = String((await readBody(req)).id || ''); } catch { send(res, 400, { ok: false, error: 'неверный запрос' }); return true; }
  if (!ID_RE.test(id)) { send(res, 400, { ok: false, error: 'неверный id записи' }); return true; }

  const r = await oneAtATime(async () => {
    const p = await runCardFix(['plan', id], opts);
    if (p.code !== 0 || p.body?.can_apply !== true) return { status: 409, body: { ok: false, error: (p.body?.reasons || []).join('; ') || p.body?.error || 'для записи нет исправления' }, plan: p.body };
    const a = await applyFix(id, opts);
    return { ...a, plan: p.body };
  });
  if (opts.audit) {
    try {
      await opts.audit({ action: 'исправить ' + id, before: r.plan?.current, after: r.plan?.proposal, status: r.status, error: r.body?.ok === false ? r.body.error : '' });
    } catch {}
  }
  send(res, r.status, r.body); return true;
}
