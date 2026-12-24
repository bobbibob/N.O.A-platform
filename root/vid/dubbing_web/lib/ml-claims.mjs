// /ml «Жалобы» (T-ML-CLAIMS-TAB, поручение владельца 11.11.2026 через координатора; делал Лукас).
// Данные — файл Лукаса claims-tab.json (claims_tab.py, обновляет ml_watch каждые 15 мин, без ПДн).
// Выбор варианта: POST /api/ml/claims/choose — только владелец; пишется в decisions.json и в журнал «кто что нажал».
// Сам выбор в ML ничего не исполняет: уведомляет Лукаса и координатора, исполнение — после нажатия, отдельно.
import { execFile } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ML_DIR = process.env.ML_LUKAS_DIR || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml';
export const CLAIMS_TAB = process.env.ML_CLAIMS_TAB || path.join(ML_DIR, 'data', 'claims', 'claims-tab.json');
export const CLAIMS_DECISIONS = process.env.ML_CLAIMS_DECISIONS || path.join(ML_DIR, 'data', 'claims', 'decisions.json');
const NOTIFY = path.join(ML_DIR, 'notify.sh');
const LUKAS = 'ses_agent_main_noa0abb608a7bf23d7dd19407ae4f247';
const ALINA = 'ses_noa05xit6qvs2lsiri0sjyky03';
const CID_RE = /^[0-9]{1,20}$/;
const OID_RE = /^[A-Za-z0-9_]{1,40}$/;
const ATT_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}\.(jpe?g|png|webp)$/i;
const ATT_TYPE = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const clean = (v, max = 300) => (v == null ? null : String(v).slice(0, max));
const num = (v) => { const n = typeof v === 'string' && /^\d+([.,]\d+)?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
const readJson = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } };

const mapOpt = (o) => ({
  id: clean(o?.id, 40), title: clean(o?.title, 160), what: clean(o?.what, 1200), proof: clean(o?.proof, 600),
  cost_brl: num(o?.cost_brl), claims_effect: clean(o?.claims_effect, 400), mediation_effect: clean(o?.mediation_effect, 400),
});
const mapSec = (x) => ({ t: clean(x?.t, 120), rows: (Array.isArray(x?.rows) ? x.rows : []).slice(0, 400).map((r) => [clean(r?.[0], 200), clean(r?.[1], 600)]) });
const mapClaim = (c, dec) => ({
  id: clean(c?.id, 20), type: clean(c?.type, 30), stage: clean(c?.stage, 30), stage_ru: clean(c?.stage_ru, 60),
  reason: clean(c?.reason, 30), reason_ru: clean(c?.reason_ru, 200), due: clean(c?.due, 40), due_done: c?.due_done === true, updated: clean(c?.updated, 40),
  to_dispute_h: num(c?.to_dispute_h), near_dispute: c?.near_dispute === true,
  closed_seen: clean(c?.closed_seen, 40), created: clean(c?.date_created || c?.created, 40),
  item: { mlb: clean(c?.item?.mlb, 20), sku: clean(c?.item?.sku, 40), k: clean(c?.item?.k, 10), title: clean(c?.item?.title, 200),
    thumb: /^https:\/\//.test(c?.item?.thumb || '') ? clean(c.item.thumb, 400) : null },
  messages: (Array.isArray(c?.messages) ? c.messages : []).slice(-20).map((m) => ({ at: clean(m?.at, 40), who: clean(m?.who, 30), text: clean(m?.text, 1500) })),
  // координатор 14.11 P0: смысл жалобы из /detail (+ перевод), возврат, «сообщений не писал», фото вложений.
  detail: c?.detail ? { title: clean(c.detail.title, 200), title_ru: clean(c.detail.title_ru, 300), description: clean(c.detail.description, 600),
    description_ru: clean(c.detail.description_ru, 800), problem: clean(c.detail.problem, 400), problem_ru: clean(c.detail.problem_ru, 600) } : null,
  ret: c?.ret ? { id: clean(c.ret.id, 20), status_ru: clean(c.ret.status_ru, 120), money_ru: clean(c.ret.money_ru, 120),
    refund_at_ru: clean(c.ret.refund_at_ru, 120), ship_ru: clean(c.ret.ship_ru, 120), tracking: clean(c.ret.tracking, 60), created: clean(c.ret.created, 40) } : null,
  no_msgs: clean(c?.no_msgs, 80),
  photos: (Array.isArray(c?.photos) ? c.photos : []).filter((f) => ATT_RE.test(String(f))).slice(0, 8),
  // владелец 14.11 «нужно всё»: все ответы ML по жалобе (claim_full.py → claim_view.py), по-русски; разделы + сырые поля.
  full: c?.full && typeof c.full === 'object' ? {
    fetched: clean(c.full.fetched, 40),
    sections: (Array.isArray(c.full.sections) ? c.full.sections : []).slice(0, 20).map(mapSec),
    raw: (Array.isArray(c.full.raw) ? c.full.raw : []).slice(0, 20).map((r) => ({ ...mapSec(r), path: clean(r?.path, 120), status: num(r?.status) })),
  } : null,
  options_by: clean(c?.options_by, 30),
  options: (Array.isArray(c?.options) ? c.options : []).slice(0, 4).map(mapOpt).filter((o) => o.id),
  decision: dec || null,
});

export async function readClaims(opts = {}) {
  const d = await readJson(opts.tabFile || CLAIMS_TAB);
  const decs = (await readJson(opts.decisionsFile || CLAIMS_DECISIONS)) || {};
  if (!d || typeof d !== 'object') return { ok: false, error: 'данных по жалобам пока нет', open: [], history: [], pending: 0 };
  const open = (Array.isArray(d.open) ? d.open : []).map((c) => mapClaim(c, decs[String(c?.id)]));
  const history = (Array.isArray(d.history) ? d.history : []).map((c) => mapClaim(c, decs[String(c?.id)])).reverse();
  return { ok: true, generated_at: clean(d.generated_at, 40), watch_at: clean(d.watch_at, 40), open, history,
    pending: open.filter((c) => !c.decision).length,
    near_dispute: { near: num(d?.near_dispute?.near) || 0, min_h: num(d?.near_dispute?.min_h) } };
}

let busy = false;
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
async function readBody(req, limit = 4 * 1024) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too big'); parts.push(c); }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}
const notify = (to, text) => new Promise((resolve) => execFile(NOTIFY, [to, text.slice(0, 7900)], { timeout: 20_000 }, () => resolve()));

// opts: { ctx, log(ctx, tab, action, {before, after, result}), tabFile, decisionsFile, notify:false (тесты) }.
export async function handleMlClaims(req, res, pathname, opts = {}) {
  if (req.method === 'GET' && pathname === '/api/ml/claims') { send(res, 200, await readClaims(opts)); return true; }
  // Фото вложений жалобы: /api/ml/claims/att/<claim_id>/<файл> из data/claims/att (скачивает claim_att_get.py Лукаса).
  const am = req.method === 'GET' && /^\/api\/ml\/claims\/att\/([0-9]{1,20})\/([^/]+)$/.exec(pathname);
  if (am) {
    if (!ATT_RE.test(am[2])) { send(res, 400, { ok: false, error: 'неверный файл' }); return true; }
    try {
      const buf = await readFile(path.join(opts.attDir || path.join(ML_DIR, 'data', 'claims', 'att'), am[1], am[2]));
      res.writeHead(200, { 'Content-Type': ATT_TYPE[am[2].split('.').pop().toLowerCase()], 'Cache-Control': 'private, max-age=3600' });
      res.end(buf);
    } catch { send(res, 404, { ok: false, error: 'файла нет' }); }
    return true;
  }
  if (pathname !== '/api/ml/claims/choose' || req.method !== 'POST') return false;
  if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
  // владелец 28.11: выбирает тот, у кого «менять» на вкладке «Жалобы» (раньше — только владелец, 11.11).
  if (opts.ctx?.role !== 'owner' && opts.ctx?.perms?.claims !== 'edit') { send(res, 403, { ok: false, error: 'нужно право «менять» на вкладке «Жалобы»' }); return true; }
  let b;
  try { b = await readBody(req); } catch { send(res, 400, { ok: false, error: 'неверный запрос' }); return true; }
  const cid = String(b?.claim_id ?? ''); const oid = String(b?.option ?? '');
  if (!CID_RE.test(cid) || !OID_RE.test(oid)) { send(res, 400, { ok: false, error: 'неверная жалоба или вариант' }); return true; }
  const data = await readClaims(opts);
  const claim = data.open.find((c) => c.id === cid);
  const opt = claim?.options.find((o) => o.id === oid);
  if (!claim || !opt) { send(res, 400, { ok: false, error: 'этой жалобы или варианта нет среди открытых' }); return true; }
  if (claim.decision) { send(res, 409, { ok: false, error: 'по этой жалобе вариант уже выбран' }); return true; }
  if (busy) { send(res, 429, { ok: false, error: 'идёт другое сохранение, повторите через минуту' }); return true; }
  busy = true;
  try {
    const file = opts.decisionsFile || CLAIMS_DECISIONS;
    const decs = (await readJson(file)) || {};
    const who = opts.ctx?.email || 'владелец';
    decs[cid] = { option: oid, title: opt.title, cost_brl: opt.cost_brl, at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), who, executed: false };
    await writeFile(file + '.tmp', JSON.stringify(decs, null, 1), { mode: 0o600 });
    await rename(file + '.tmp', file);
    await opts.log?.(opts.ctx, 'claims', 'выбор варианта по жалобе', { before: `жалоба ${cid}: без решения`, after: `вариант «${opt.title}»`, result: 'ок' });
    if (opts.notify !== false) {
      const t = `Жалобы /ml: владелец выбрал по жалобе №${cid} вариант «${opt.title}» (R$ ${opt.cost_brl ?? '—'}). В ML пока ничего не исполнено — исполняет Лукас после этого нажатия.`;
      await Promise.all([notify(LUKAS, t), notify(ALINA, t)]);
    }
    send(res, 200, { ok: true, claim_id: cid, decision: decs[cid] });
  } catch (e) {
    send(res, 500, { ok: false, error: String(e?.message || e).slice(0, 200) });
  } finally { busy = false; }
  return true;
}
