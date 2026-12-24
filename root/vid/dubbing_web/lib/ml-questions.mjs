// /ml «Сводка» → «Вопросы без ответа» и «Сторож» (T-ML-QUESTIONS, задание Лукаса 11.11.2026).
// Черновики ответов и сводка сторожа — только чтение файлов Лукаса. Ответ уходит в ML только по
// нажатию владельца: POST /api/ml/questions/answer → answer_write.py send ID --text-file F
// (execFile без shell, один ответ за раз). Длинные цифры (заказы, споры) наружу только маской.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ML_DIR = process.env.ML_LUKAS_DIR || '/opt/noa/web-agents/agent-mw73czbc-70ea31/ml';
export const ANSWER_WRITE = process.env.ML_ANSWER_WRITE || path.join(ML_DIR, 'answer_write.py');
export const QUESTIONS_DRAFTS = process.env.ML_QUESTIONS_DRAFTS || path.join(ML_DIR, 'data', 'reports', 'ml-questions-drafts.json');
export const ML_WATCH = process.env.ML_WATCH_FILE || path.join(ML_DIR, 'data', 'reports', 'ml-watch.json');
const MAX_LEN = 2000;
const TIMEOUT = 90_000;
const QID_RE = /^[0-9]{1,20}$/;
const MLB_RE = /^MLB[0-9]{1,15}$/;

const clean = (v, max = 160) => (v == null ? null : String(v).replace(/\d{8,}/g, (d) => `${d.slice(0, 4)}•••${d.slice(-2)}`).slice(0, max));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const readJson = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } };

// exit 0 → 200; отказ по правилам скрипта (ok:false без ответа ML) → 409; ошибка ML или сбой → 502.
export function runAnswerWrite(args, { env, script = ANSWER_WRITE, python = 'python3' } = {}) {
  return new Promise((resolve) => {
    execFile(python, [script, ...args], { timeout: TIMEOUT, maxBuffer: 1024 * 1024, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      let body;
      try { body = JSON.parse(String(stdout || '').trim() || 'null'); } catch { body = null; }
      if (!body || typeof body !== 'object') {
        const msg = String(stderr || err?.message || 'нет ответа').trim().split('\n').pop().slice(0, 300);
        return resolve({ code, status: 502, body: { ok: false, error: msg } });
      }
      resolve({ code, status: code === 0 ? 200 : body.http_status ? 502 : 409, body });
    });
  });
}

export async function readQuestions(opts = {}) {
  const d = await readJson(opts.draftsFile || QUESTIONS_DRAFTS);
  const drafts = (Array.isArray(d?.drafts) ? d.drafts : []).filter((q) => QID_RE.test(String(q?.question_id ?? ''))).map((q) => ({
    question_id: String(q.question_id),
    mlb: MLB_RE.test(String(q.mlb || '')) ? q.mlb : null,
    k: clean(q.k, 16),
    asked_at: clean(q.asked_at, 40),
    age_note: clean(q.age_note, 200),
    question: clean(q.question, MAX_LEN),
    variants: (Array.isArray(q.variants) ? q.variants : []).map((v) => ({ label: clean(v?.label, 120), text: String(v?.text ?? '').slice(0, MAX_LEN) })).filter((v) => v.text),
  }));
  let st = { can_send: false, blockers: ['нет answer_write.py — отправка недоступна'], sent: [], max_len: MAX_LEN };
  if (await readFile(opts.script || ANSWER_WRITE).then(() => true, () => false)) {
    const r = await runAnswerWrite(['status'], opts);
    st = r.code === 0 ? r.body : { can_send: false, blockers: ['answer_write.py status: ' + clean(r.body?.error, 200)], sent: [] };
  }
  const sent = new Set((Array.isArray(st.sent) ? st.sent : []).map(String));
  const queued = new Set(Object.keys(st.queued && typeof st.queued === 'object' ? st.queued : {}));
  const mlbs = [...new Set(drafts.filter((q) => q.mlb && !sent.has(q.question_id)).map((q) => q.mlb))];
  let items = {};
  if (mlbs.length && st.can_send !== undefined && await readFile(opts.script || ANSWER_WRITE).then(() => true, () => false)) {
    const r = await runAnswerWrite(['items', mlbs.join(',')], opts);
    if (r.code === 0 && r.body && typeof r.body === 'object') items = r.body;
  }
  for (const q of drafts) {
    q.sent = sent.has(q.question_id); q.queued = queued.has(q.question_id);
    const it = items[q.mlb];
    q.item = it && typeof it === 'object' ? { status: clean(it.status, 30), active: it.active === true, reason: clean(it.reason, 120) } : null;
  }
  return {
    generated_at: clean(d?.generated_at, 40), rule: clean(d?.rule, 400), drafts,
    can_send: !!st.can_send, blockers: (Array.isArray(st.blockers) ? st.blockers : []).map((b) => clean(b, 300)), max_len: MAX_LEN,
  };
}

export async function readWatch(file = ML_WATCH) {
  const w = await readJson(file);
  if (!w || typeof w !== 'object') return { ok: false, error: 'сводки сторожа нет' };
  const rate = (r) => (r && typeof r === 'object' ? { pct: num(r.pct), n: num(r.n), period: clean(r.period, 20) } : null);
  const rep = w.rep || {};
  const lim = w.lider_limits_pct || {};
  return {
    ok: true, generated_at: clean(w.generated_at, 40), status: clean(w.status, 20),
    rep: { level: clean(rep.level, 20), power_seller: clean(rep.power_seller, 20), sales_60d: num(rep.sales_60d),
      claims: rate(rep.claims), cancellations: rate(rep.cancellations), delayed_handling_time: rate(rep.delayed_handling_time) },
    limits: { claims: num(lim.claims), cancellations: num(lim.cancellations), delayed_handling_time: num(lim.delayed_handling_time) },
    claims_open: (Array.isArray(w.claims_open) ? w.claims_open : []).slice(0, 20).map((c) => ({
      id: clean(c?.id, 20), type: clean(c?.type, 30), stage: clean(c?.stage, 30), reason: clean(c?.reason, 60), due: clean(c?.due, 40) })),
    questions_unanswered_12h: num(w.questions_unanswered_12h),
    last_alerts: (Array.isArray(w.last_alerts) ? w.last_alerts : []).slice(-10).map((a) => clean(typeof a === 'string' ? a : a?.text ?? JSON.stringify(a), 400)),
  };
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
async function readBody(req, limit = 16 * 1024) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too big'); parts.push(c); }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}

// opts: { ctx, log(ctx, tab, action, {before, after, result}), draftsFile, watchFile, script, python }.
// Returns true when the request was handled.
export async function handleMlQuestions(req, res, pathname, opts = {}) {
  if (req.method === 'GET' && pathname === '/api/ml/watch') { send(res, 200, await readWatch(opts.watchFile)); return true; }
  if (req.method === 'GET' && pathname === '/api/ml/questions') { send(res, 200, await readQuestions(opts)); return true; }
  if (pathname !== '/api/ml/questions/answer' || req.method !== 'POST') return false;
  if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
  // владелец 28.11: отвечает тот, у кого «менять» на «Сводке» (раньше — только владелец, 11.11).
  if (opts.ctx?.role !== 'owner' && opts.ctx?.perms?.summary !== 'edit') { send(res, 403, { ok: false, error: 'нужно право «менять» на вкладке «Сводка»' }); return true; }
  let b;
  try { b = await readBody(req); } catch { send(res, 400, { ok: false, error: 'неверный запрос' }); return true; }
  const qid = String(b?.question_id ?? '');
  const text = typeof b?.text === 'string' ? b.text.trim() : '';
  if (!QID_RE.test(qid)) { send(res, 400, { ok: false, error: 'неверный номер вопроса' }); return true; }
  if (!text || text.length > MAX_LEN) { send(res, 400, { ok: false, error: `текст ответа: от 1 до ${MAX_LEN} знаков` }); return true; }
  const d = await readJson(opts.draftsFile || QUESTIONS_DRAFTS);
  if (!(d?.drafts || []).some((q) => String(q?.question_id) === qid)) { send(res, 400, { ok: false, error: 'этого вопроса нет в списке без ответа' }); return true; }
  const draft = d.drafts.find((q) => String(q?.question_id) === qid);
  const mlb = MLB_RE.test(String(draft?.mlb || '')) ? draft.mlb : null;
  if (busy) { send(res, 429, { ok: false, error: 'уже отправляется другой ответ, повторите через минуту' }); return true; }
  busy = true;
  let dir = null, r;
  try {
    dir = await mkdtemp(path.join(os.tmpdir(), 'ml-answer-'));
    const f = path.join(dir, 'text.txt');
    await writeFile(f, text, { mode: 0o600 });
    let queue = false, why = '';
    if (mlb) {
      const it = await runAnswerWrite(['items', mlb], opts);
      const v = it.code === 0 ? it.body?.[mlb] : null;
      if (v && v.active === false) { queue = true; why = clean(v.reason, 120) || ''; }
    }
    if (queue) {
      r = await runAnswerWrite(['queue', qid, '--mlb', mlb, '--text-file', f], { ...opts, env: { ML_WHO: opts.ctx?.email || 'robert-ui', ML_ROLE: opts.ctx?.role || '' } });
      if (r.body?.ok === true) r.body.queued = true;
    } else r = await runAnswerWrite(['send', qid, '--text-file', f], { ...opts, env: { ML_WHO: opts.ctx?.email || 'robert-ui', ML_ROLE: opts.ctx?.role || '' } });
    if (r.body && queue) r.body.reason = why;
  } finally {
    busy = false;
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  // В журнал /ml — номер вопроса маской и длина ответа; сам текст остаётся в журнале answer_write.
  if (opts.log) {
    try {
      await opts.log(opts.ctx, 'summary', (r.body?.queued ? 'ответ покупателю в очередь ' : 'ответ покупателю ') + clean(qid, 20), {
        after: `${text.length} знаков`,
        result: r.status === 200 ? 'ок' : `ошибка ${r.status}${r.body?.error ? ': ' + clean(r.body.error, 150) : ''}`,
      });
    } catch {}
  }
  send(res, r.status, { ok: r.body?.ok === true, queued: r.body?.queued === true || undefined, reason: r.body?.queued ? r.body.reason : undefined, question_id: qid, http_status: r.body?.http_status ?? null, error: r.body?.ok === true ? undefined : clean(r.body?.error, 300) });
  return true;
}
