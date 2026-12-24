// /ml «Реклама» → кнопки «Применить» (T-ML-ADS-ACTIONS, 11.11.2026, API Лукаса ads-actions-api.md, rollq №1585).
// Thin HTTP wrapper over ads_write.py: execFile with an argv array (no shell), strict id/pid checks,
// one write at a time. The confirm key is read here and passed only via env to `confirm`; it never
// reaches a response or a log.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const ADS_WRITE = process.env.ML_ADS_WRITE || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml/ads_write.py';
export const ADS_CONFIRM_KEY_FILE = process.env.ML_ADS_CONFIRM_KEY_FILE || path.join(path.dirname(ADS_WRITE), 'secrets', 'ads-confirm.key');

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PID_RE = /^[0-9]{14}-[0-9a-f]{6}$/;
const TIMEOUT = 90_000;
// План Камилы (ads11, схема ads-actions/v2): шаг, запас, маржа, ожидаемая прибыль, порог, hold, ручные пункты.
// Только чтение; в API Лукаса этих полей нет — дополняем ответ `actions` по id действия.
export const ADS_PLAN = process.env.ML_ADS_PLAN || '/opt/noa/web-agents/agent-mw742kap-576aca/ads11/actions.json';
const PLAN_ACT_FIELDS = ['title', 'step', 'stock_days', 'stock_units', 'margin_after_fee_brl', 'margin_after_fee_pct', 'expected_profit_brl', 'check_date'];
const PLAN_MANUAL_FIELDS = ['id', 'type', 'what', 'why', 'effect', 'risk', 'owner', 'stock_days', 'margin_after_fee_brl', 'margin_after_fee_pct', 'control_date'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));

export function mergePlan(body, plan) {
  if (!body || !Array.isArray(body.campaigns) || !plan || typeof plan !== 'object') return body;
  const byId = new Map((plan.actions || []).map((a) => [a?.id, a]));
  for (const c of body.campaigns) {
    for (const a of c.actions || []) {
      const p = byId.get(a.id);
      if (p) for (const [k, v] of Object.entries(pick(p, PLAN_ACT_FIELDS))) if (a[k] === undefined || a[k] === null) a[k] = v;
    }
  }
  const camps = {};
  for (const [k, c] of Object.entries(plan.campaigns || {})) {
    camps[String(k).toUpperCase()] = { breakeven_acos_pct: c?.breakeven_acos_pct ?? null, hold: typeof c?.hold === 'string' ? c.hold : null, manual: [] };
  }
  for (const m of plan.manual || []) {
    const k = String(m?.campaign || '').toUpperCase();
    if (!k) continue;
    (camps[k] ||= { breakeven_acos_pct: null, hold: null, manual: [] }).manual.push(pick(m, PLAN_MANUAL_FIELDS));
  }
  body.plan = { generated_at: plan.generated_at || null, campaigns: camps };
  return body;
}

// exit 0 → 200, exit 2 (refused by rules) → 409, anything else → 502.
export function runAdsWrite(args, { env, script = ADS_WRITE, python = 'python3' } = {}) {
  return new Promise((resolve) => {
    execFile(python, [script, ...args], { timeout: TIMEOUT, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      let body;
      try { body = JSON.parse(String(stdout || '').trim() || 'null'); } catch { body = null; }
      if (!body || typeof body !== 'object') {
        const msg = String(stderr || err?.message || 'нет ответа').trim().split('\n').pop().slice(0, 300);
        body = { ok: false, error: msg };
      }
      resolve({ code, status: code === 0 ? 200 : code === 2 ? 409 : 502, body });
    });
  });
}

let busy = false;
async function oneAtATime(fn) {
  if (busy) return { status: 429, body: { ok: false, error: 'уже выполняется другое действие, повторите через минуту' } };
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

// Same-site guard: a browser POST from another origin is refused (защита от случайных ошибок).
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

export async function confirmAndApply(pid, opts = {}) {
  let key;
  try { key = (await readFile(opts.keyFile || ADS_CONFIRM_KEY_FILE, 'utf8')).trim(); } catch { key = ''; }
  if (!key) return { status: 503, body: { ok: false, error: 'нет ключа подтверждения на сервере' } };
  const c = await runAdsWrite(['confirm', pid], { ...opts, env: { ...opts.env, ML_ADS_CONFIRM_KEY: key } });
  if (c.code !== 0) return { status: c.status, body: { ...c.body, stage: 'confirm' } };
  const a = await runAdsWrite(['apply', pid], opts);
  return { status: a.status, body: { ...a.body, stage: 'apply' } };
}

// Журнал /ml (T-ML-GOOGLE-LOGIN): кто нажал и «было → стало»; сбой журнала не мешает действию.
async function audit(opts, action, r) {
  if (!opts.audit) return;
  try { await opts.audit({ action, changes: r.body?.plan?.changes || r.body?.changes, status: r.status, error: r.body?.ok === false ? r.body.error : '' }); } catch {}
}

// Returns true when the request was handled.
export async function handleMlAds(req, res, pathname, opts = {}) {
  if (!pathname.startsWith('/api/ml/ads/')) return false;
  const rest = pathname.slice('/api/ml/ads/'.length).split('/');
  const run = async (args) => { const r = await runAdsWrite(args, opts); send(res, r.status, r.body); return true; };

  if (req.method === 'GET' && rest.length === 1 && rest[0] === 'actions') {
    const r = await runAdsWrite(['actions'], opts);
    if (r.code === 0) {
      let plan = null;
      try { plan = JSON.parse(await readFile(opts.planFile || ADS_PLAN, 'utf8')); } catch { plan = null; }
      mergePlan(r.body, plan);
    }
    send(res, r.status, r.body); return true;
  }
  if (req.method === 'GET' && rest.length === 1 && rest[0] === 'write-status') return run(['status']);
  if (req.method === 'GET' && rest.length === 2 && rest[0] === 'plans') {
    if (!PID_RE.test(rest[1])) { send(res, 400, { ok: false, error: 'неверный номер плана' }); return true; }
    return run(['show', rest[1]]);
  }
  if (req.method !== 'POST') return false;
  if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }

  if (rest.length === 3 && rest[0] === 'actions' && rest[2] === 'plan') {
    if (!ID_RE.test(rest[1])) { send(res, 400, { ok: false, error: 'неверный id действия' }); return true; }
    const r = await oneAtATime(() => runAdsWrite(['plan-action', rest[1], '--by', opts.who || 'robert-ui'], opts));
    await audit(opts, 'план ' + rest[1], r);
    send(res, r.status, r.body); return true;
  }
  if (rest.length === 3 && rest[0] === 'plans' && (rest[2] === 'confirm' || rest[2] === 'cancel')) {
    if (!PID_RE.test(rest[1])) { send(res, 400, { ok: false, error: 'неверный номер плана' }); return true; }
    const r = await oneAtATime(() => (rest[2] === 'confirm' ? confirmAndApply(rest[1], opts) : runAdsWrite(['cancel', rest[1]], opts)));
    await audit(opts, (rest[2] === 'confirm' ? 'применить план ' : 'отменить план ') + rest[1], r);
    send(res, r.status, r.body); return true;
  }
  return false;
}
