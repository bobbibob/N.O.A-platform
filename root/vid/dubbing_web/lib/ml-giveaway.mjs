// /ml «Раздачи» (T-ML-GIVEAWAY, 11.11.2026, спецификация Лукаса GIVEAWAY-API-SPEC.md):
// view of data/ml-giveaway/{campaigns.json,entries.jsonl}; pix.json is never read.
// Writes (владелец 26.11): POST /api/ml/giveaway/create — черновик раздачи из формы; POST /api/ml/giveaway/paid —
// «Оплатил» (to_pay → paid) после ручного PIX. Только владелец, только с этой страницы; денег не переводит.
// Full MLB, order numbers, TG ids/nicks and buyer ids never leave this module: masks only.
import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkTexts, normTexts, translateCampaign } from './ml-translate.mjs';

export const ML_GIVEAWAY_DIR = process.env.ML_GIVEAWAY_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'ml-giveaway');

const MAX_FILE = 4 * 1024 * 1024;
const TAKEN = new Set(['booked', 'checking', 'wait_delivery', 'to_pay', 'paid']);
const STATE_ORDER = { published: 0, draft: 1, closed: 2 };
const STATE_TEXT = { queued: 'в очереди', booked: 'бронь, ждёт номер заказа', checking: 'проверка заказа', wait_delivery: 'ждёт доставки', to_pay: 'ждёт оплаты', paid: 'завершён', rejected: 'отклонено', expired: 'бронь истекла', closed: 'снято: раздача удалена' };

const mask = (value, head, tail) => {
  const s = String(value ?? '').trim();
  if (!s) return null;
  return s.length <= head + tail ? '•••' : `${s.slice(0, head)}•••${s.slice(-tail)}`;
};
export const maskMlb = (v) => mask(v, 5, 2);
export const maskOrder = (v) => mask(v, 4, 2);
export function maskUser(v) {
  const s = String(v ?? '').trim().replace(/^@/, '');
  if (!s) return null;
  // Already masked by the bot: pass through; otherwise keep only the edges.
  return s.includes('•••') ? `@${s}` : `@${s.length <= 3 ? '•••' : `${s.slice(0, 2)}•••${s.slice(-1)}`}`;
}
// Free text (title, reason) must not carry long digit runs (order/TG/MLB numbers).
const clean = (v, max = 160) => (v == null ? null : String(v).replace(/\d{8,}/g, (d) => `${d.slice(0, 4)}•••${d.slice(-2)}`).slice(0, max));

// "dd.mm HH:MM" in BRT (UTC-3, no DST since 2019).
export function brt(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t - 3 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const TRACK = new Set(['review', 'photo', 'rating']);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
// Фото товара (владелец 26.11): только https-картинки ML из каталога, иначе null.
const thumbUrl = (v) => (typeof v === 'string' && /^https:\/\/[a-z0-9.-]+\.mlstatic\.com\/[\w./-]+$/i.test(v) ? v : null);
// Фото варианта, иначе объявления — по полному MLB из каталога (для черновиков, сохранённых до появления поля thumb).
function catalogThumb(catalog, mlb, variationId) {
  const item = (Array.isArray(catalog) ? catalog : []).find((s) => s?.mlb && s.mlb === mlb);
  const v = variationId != null && Array.isArray(item?.variants) ? item.variants.find((x) => String(x?.variation_id) === String(variationId)) : null;
  return thumbUrl(v?.thumb) || thumbUrl(item?.thumb);
}

async function readSmall(file) {
  try {
    const text = await readFile(file, 'utf8');
    return text.length > MAX_FILE ? null : text;
  } catch { return null; }
}

export async function readMlGiveaway(dir = ML_GIVEAWAY_DIR, catalog = null) {
  let campaigns;
  try { campaigns = JSON.parse(await readSmall(path.join(dir, 'campaigns.json')) ?? '[]'); } catch { campaigns = []; }
  if (!Array.isArray(campaigns)) campaigns = Array.isArray(campaigns?.campaigns) ? campaigns.campaigns : [];
  const entries = [];
  for (const line of (await readSmall(path.join(dir, 'entries.jsonl')) ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e && typeof e === 'object') entries.push(e); } catch { /* broken line */ }
  }
  const out = campaigns
    .filter((c) => c && typeof c === 'object' && c.k && c.state !== 'deleted') // «Удалить» (владелец 28.11) — раздача скрыта
    .map((c) => {
      const own = entries.filter((e) => e.k === c.k).sort((a, b) => (Date.parse(a.booked_at) || 0) - (Date.parse(b.booked_at) || 0));
      const refund = num(c.refund);
      return {
        k: clean(c.k, 16),
        mlb: maskMlb(c.mlb),
        title: clean(c.title),
        sku: clean(c.sku, 60),
        variant: clean(c.variant, 120),
        thumb: thumbUrl(c.thumb) || catalogThumb(catalog, c.mlb, c.variation_id),
        query: clean(c.query, 200),
        terms: clean(c.terms, 1000),
        // владелец 29.11: условия на обоих языках (RU-группа и PT-группа); tr_error — перевод не получился.
        title_ru: clean(c.title_ru), variant_ru: clean(c.variant_ru, 120),
        terms_ru: clean(c.terms_ru, 1500), terms_pt: clean(c.terms_pt, 1500),
        tr_error: clean(c.tr_error, 200),
        lang: c.lang === 'ru' ? 'ru' : c.lang === 'pt' ? 'pt' : null,
        track: Array.isArray(c.track) ? c.track.filter((t) => TRACK.has(t)) : [],
        state: STATE_ORDER[c.state] === undefined ? 'draft' : c.state,
        slots: num(c.slots) ?? 0,
        taken: own.filter((e) => TAKEN.has(e.state)).length,
        refund,
        refund_full: c.refund_full === true,
        until: brt(c.until),
        hold_h: num(c.hold_h) ?? 24,
        entries: own.map((e) => ({
          user: maskUser(e.tg_mask),
          booked: brt(e.booked_at),
          order: e.order_id ? maskOrder(e.order_id) : null,
          check: brt(e.checked_at),
          status: clean(e.reason) || STATE_TEXT[e.state] || clean(e.state, 40),
          state: clean(e.state, 40),
          id: e.state === 'to_pay' ? clean(e.id, 40) : null,
          refund,
        })),
      };
    })
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
  return { campaigns: out };
}

// ---- запись: форма «Добавить раздачу» и «Оплатил» ----
const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
function sameOrigin(req) {
  const origin = req.headers.origin || req.headers.referer;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
async function readBody(req, limit = 8 * 1024) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too big'); parts.push(c); }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}
async function writeAtomic(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file + '.tmp', text, { mode: 0o600 });
  await rename(file + '.tmp', file);
}
// Перевод для двух групп; сбой не теряет черновик — tr_error, публикация ждёт правки на портале.
async function bilingual(c, opts) {
  try { return { ...(await (opts.translate || translateCampaign)({ title: c.title, variant: c.variant, terms: c.terms, query: c.query })), tr_error: null }; }
  catch (e) { return { tr_error: String(e?.message || e).replace(/sk-[\w-]+/g, '•••').slice(0, 200) }; }
}
const textsMissing = (c) => c.tr_error || checkTexts(c, c);
const nextK = (list) => `G${list.reduce((m, c) => Math.max(m, Number(/^G(\d+)$/.exec(c?.k || '')?.[1]) || 0), 0) + 1}`;
let busy = false;
const BOT = process.env.ML_GIVEAWAY_BOT || '/opt/noa/ml-giveaway-bot/bot.mjs';
// Пост отправляет сам бот (node bot.mjs publish K, боевой режим): токен TG порталу не нужен.
const publishViaBot = (k, dir, lang = 'pt', cmd = 'publish') => new Promise((resolve) => {
  execFile(process.execPath, [BOT, cmd, k, lang], { timeout: 60_000, env: { ...process.env, GIVEAWAY_DIR: dir, DRY_RUN: '0' } }, (err, stdout, stderr) => {
    const msg = String(stderr || stdout || err?.message || '').split('\n').filter(Boolean).pop() || 'ошибка';
    resolve(err ? { ok: false, error: msg.replace(/bot\d+:[\w-]+/g, 'bot•••').slice(0, 200) } : { ok: true, info: msg.replace(/^.*?: /, '').slice(0, 200) });
  });
});

// Проверка формы. catalog — page.sku из /api/ml/page: товар и вариант берутся только оттуда.
export function validateCampaign(b, catalog, now = Date.now()) {
  const item = (Array.isArray(catalog) ? catalog : []).find((s) => s?.mlb && s.mlb === b?.mlb);
  if (!item) return { error: 'выберите товар из каталога' };
  const vs = Array.isArray(item.variants) ? item.variants : [];
  const v = b.variation_id ? vs.find((x) => String(x?.variation_id) === String(b.variation_id)) : null;
  if (vs.length > 1 && !v) return { error: 'выберите вариант товара' };
  // владелец 28.11: «Полный возврат» — вся цена покупки = текущая цена варианта (иначе товара) из каталога ML на момент создания.
  const full = b.refund_full === true || b.refund_full === 'on' || b.refund_full === '1';
  const one0 = vs.length === 1 ? vs[0] : v;
  const slots = Number(b.slots), refund = full ? Number(one0?.price ?? item.price) : Number(String(b.refund ?? '').replace(',', '.')), hold = Number(b.hold_h || 48);
  if (!Number.isInteger(slots) || slots < 1 || slots > 500) return { error: 'количество мест: целое от 1 до 500' };
  if (full && !(refund > 0)) return { error: 'полный возврат: в каталоге нет цены товара — укажите сумму' };
  if (!Number.isFinite(refund) || refund <= 0 || refund > 5000) return { error: 'сумма возврата: от 0,01 до 5000 R$' };
  if (!Number.isInteger(hold) || hold < 1 || hold > 168) return { error: 'срок брони: от 1 до 168 часов' };
  // Срок из формы — дата и время Бразилии (BRT, UTC-3).
  // владелец 28.11: в форме только дата — раздача до конца дня (23:59 BRT); старый формат с временем тоже принимаем.
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?$/.exec(String(b.until || ''));
  if (m && !m[2]) m[2] = '23:59';
  const until = m ? Date.parse(`${m[1]}T${m[2]}:00-03:00`) : NaN;
  if (!Number.isFinite(until) || until <= now) return { error: 'срок окончания должен быть в будущем' };
  // Главное условие: участник находит товар через поиск ML по этому запросу и покупает.
  const query = String(b.query ?? '').replace(/\s+/g, ' ').trim();
  if (query.length < 2 || query.length > 200) return { error: 'поисковый запрос: от 2 до 200 символов' };
  const terms = String(b.terms ?? '').trim().slice(0, 1000);
  const track = (Array.isArray(b.track) ? b.track : []).filter((t) => TRACK.has(t));
  const one = vs.length === 1 ? vs[0] : v;
  return {
    c: {
      mlb: item.mlb, title: String(item.title || '').slice(0, 160),
      sku: String(one?.sku || item.sku || '').slice(0, 60) || null,
      variation_id: one?.variation_id != null ? String(one.variation_id) : null,
      variant: one?.label ? String(one.label).slice(0, 120) : null,
      thumb: thumbUrl(one?.thumb) || thumbUrl(item.thumb),
      slots, refund: Math.round(refund * 100) / 100, ...(full ? { refund_full: true } : {}), until: new Date(until).toISOString().replace(/\.\d+Z$/, 'Z'), hold_h: hold,
      query, terms: terms || null, track,
    },
  };
}

// Кэш каталога (координатор 26.11): сборка page.sku из ml-page.json ~1–3 с, файл меняется редко.
// Ключ — mtime+size opts.catalogFile; без catalogFile кэша нет. Параллельные запросы ждут одну сборку.
let catCache = { key: null, value: null, pending: null };
async function cachedCatalog(opts) {
  if (!opts.catalogFile) return opts.catalog?.();
  let key = null;
  try { const st = await stat(opts.catalogFile); key = `${opts.catalogFile}|${st.mtimeMs}|${st.size}`; } catch { return opts.catalog?.(); }
  if (catCache.key === key && catCache.value) return catCache.value;
  if (catCache.pending?.key === key) return catCache.pending.p;
  const p = Promise.resolve(opts.catalog?.()).then((v) => {
    if (catCache.pending?.p === p) catCache.pending = null;
    if (Array.isArray(v) && v.length) catCache = { key, value: v, pending: catCache.pending };
    return v;
  }, (e) => { if (catCache.pending?.p === p) catCache.pending = null; throw e; });
  catCache.pending = { key, p };
  return p;
}
export const _resetCatalogCache = () => { catCache = { key: null, value: null, pending: null }; };

// opts: { ctx, dir, catalog: async () => page.sku, catalogFile: ml-page.json (кэш по mtime), log(ctx, tab, action, {before, after, result}) }
export async function handleMlGiveaway(req, res, pathname, opts = {}) {
  const dir = opts.dir || ML_GIVEAWAY_DIR;
  if (req.method === 'GET' && pathname === '/api/ml/giveaway') {
    let cat = null;
    try { cat = await cachedCatalog(opts); } catch { /* без фото */ }
    send(res, 200, await readMlGiveaway(dir, cat));
    return true;
  }
  if (req.method !== 'POST' || !['/api/ml/giveaway/create', '/api/ml/giveaway/texts', '/api/ml/giveaway/paid', '/api/ml/giveaway/publish', '/api/ml/giveaway/finish', '/api/ml/giveaway/delete'].includes(pathname)) return false;
  if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
  // владелец 28.11: «менять» на вкладке раздач = все действия (create, publish, paid, finish, delete); раньше paid — только владелец.
  if (opts.ctx?.role !== 'owner' && opts.ctx?.perms?.giveaway !== 'edit') { send(res, 403, { ok: false, error: 'нужно право «менять» на вкладке «Раздачи»' }); return true; }
  let b;
  try { b = await readBody(req); } catch { send(res, 400, { ok: false, error: 'неверный запрос' }); return true; }
  // Перевод (до ~30 с) — до общего замка, чтобы «Оплатил» и др. не ждали модель.
  let pre = null;
  if (pathname === '/api/ml/giveaway/create') {
    let cat;
    try { cat = await cachedCatalog(opts); } catch { cat = null; }
    pre = validateCampaign(b, cat);
    if (pre.error) { send(res, 400, { ok: false, error: pre.error }); return true; }
    Object.assign(pre.c, await bilingual(pre.c, opts));
  } else if (pathname === '/api/ml/giveaway/texts' && b?.retranslate === true) {
    const c0 = (await readMlGiveaway(dir)).campaigns.find((x) => x.k === String(b?.k ?? ''));
    if (c0) pre = await bilingual(c0, opts);
  }
  if (busy) { send(res, 429, { ok: false, error: 'идёт другое сохранение, повторите' }); return true; }
  busy = true;
  try {
    if (pathname === '/api/ml/giveaway/create') {
      const r = pre;
      const file = path.join(dir, 'campaigns.json');
      let list;
      try { list = JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e?.code !== 'ENOENT') throw new Error('campaigns.json повреждён'); list = []; }
      if (!Array.isArray(list)) throw new Error('campaigns.json неверного формата');
      const c = { k: nextK(list), ...r.c, state: 'draft', created: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), who: opts.ctx?.email || 'владелец' };
      list.push(c);
      await writeAtomic(file, JSON.stringify(list, null, 1) + '\n');
      await opts.log?.(opts.ctx, 'giveaway', 'новая раздача (черновик)', { before: '—', after: `${c.k}: ${maskMlb(c.mlb)} ${c.sku || ''}, мест ${c.slots}, R$ ${c.refund}`, result: c.tr_error ? `перевод: ${c.tr_error}` : 'ок, RU+PT' });
      send(res, 200, { ok: true, k: c.k, ...(c.tr_error ? { tr_error: c.tr_error } : {}) });
      return true;
    }
    // Тексты RU/PT: ручная правка или повторный перевод (retranslate). Для опубликованной — сразу в личке участников.
    if (pathname === '/api/ml/giveaway/texts') {
      const k = String(b?.k ?? '');
      const file = path.join(dir, 'campaigns.json');
      const list = JSON.parse(await readFile(file, 'utf8'));
      const c = Array.isArray(list) ? list.find((x) => x?.k === k && x.state !== 'deleted') : null;
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(k) || !c) { send(res, 404, { ok: false, error: 'раздачи нет' }); return true; }
      if (c.state === 'closed') { send(res, 409, { ok: false, error: 'раздача закончена' }); return true; }
      const t = b.retranslate === true ? pre : { ...normTexts(b), tr_error: null };
      if (!t || t.tr_error) { send(res, 502, { ok: false, error: t?.tr_error || 'перевод не получился' }); return true; }
      const bad = checkTexts(t, c);
      if (bad) { send(res, 400, { ok: false, error: bad }); return true; }
      const before = c.title_ru ? 'были' : 'не было';
      Object.assign(c, t);
      await writeAtomic(file, JSON.stringify(list, null, 1) + '\n');
      await opts.log?.(opts.ctx, 'giveaway', b.retranslate === true ? 'перевод RU/PT заново' : 'тексты RU/PT вручную', { before: `${k}: тексты ${before}`, after: 'RU+PT сохранены', result: 'ок' });
      send(res, 200, { ok: true, k });
      return true;
    }
    if (pathname === '/api/ml/giveaway/publish') {
      const k = String(b?.k ?? '');
      // владелец 29.11: каждая группа — на своём языке: основной канал @halyava_mercado — RU, вторая группа — PT-BR (бот шлёт оба поста).
      const lang = 'ru';
      const c = (await readMlGiveaway(dir)).campaigns.find((x) => x.k === k);
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(k) || !c) { send(res, 404, { ok: false, error: 'раздачи нет' }); return true; }
      if (c.state !== 'draft') { send(res, 409, { ok: false, error: 'раздача уже опубликована или закрыта' }); return true; }
      const miss = textsMissing(c);
      if (miss) { send(res, 409, { ok: false, error: `нет перевода RU/PT (${miss}) — поправьте тексты или «Перевести заново»` }); return true; }
      // Без работающего бота кнопка «Participar» в посте никуда не ведёт — не публикуем.
      let alive = null;
      try { alive = JSON.parse(await readFile(path.join(dir, 'bot-alive.json'), 'utf8')); } catch { /* нет пульса */ }
      if (!(Date.now() - Date.parse(alive?.at) < 120_000)) { send(res, 409, { ok: false, error: 'бот раздач не запущен — участники не смогут записаться, публикация отменена' }); return true; }
      const r = await (opts.publish || publishViaBot)(k, dir, lang);
      if (!r.ok) { send(res, 502, { ok: false, error: `пост не отправлен: ${r.error}` }); return true; }
      await opts.log?.(opts.ctx, 'giveaway', 'публикация в группу TG', { before: `${k}: черновик`, after: 'опубликована (RU + PT-BR)', result: 'ок' });
      send(res, 200, { ok: true, k });
      return true;
    }
    // владелец 28.11: «Закончить» — мест 0, пост в группе закрыт; «Удалить» — пост из группы и раздача скрыта.
    if (pathname === '/api/ml/giveaway/finish' || pathname === '/api/ml/giveaway/delete') {
      const k = String(b?.k ?? '');
      const fin = pathname.endsWith('/finish');
      const c = (await readMlGiveaway(dir)).campaigns.find((x) => x.k === k);
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(k) || !c) { send(res, 404, { ok: false, error: 'раздачи нет' }); return true; }
      if (fin && c.state === 'closed') { send(res, 409, { ok: false, error: 'раздача уже закончена' }); return true; }
      const r = await (opts.publish || publishViaBot)(k, dir, 'pt', fin ? 'finish' : 'unpost');
      if (!r.ok) { send(res, 502, { ok: false, error: `не выполнено: ${r.error}` }); return true; }
      await opts.log?.(opts.ctx, 'giveaway', fin ? 'закончить раздачу' : 'удалить раздачу', { before: `${k}: ${c.state}`, after: fin ? 'мест 0, закончена' : 'удалена', result: r.info || 'ок' });
      send(res, 200, { ok: true, k, info: r.info || '' });
      return true;
    }
    const id = String(b?.id ?? '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { send(res, 400, { ok: false, error: 'неверная заявка' }); return true; }
    const file = path.join(dir, 'entries.jsonl');
    const lines = (await readFile(file, 'utf8')).split('\n');
    let hit = null;
    const out = lines.map((line) => {
      if (!line.trim()) return line;
      let e; try { e = JSON.parse(line); } catch { return line; }
      if (String(e?.id) !== id) return line;
      hit = e;
      if (e.state !== 'to_pay') return line;
      return JSON.stringify({ ...e, state: 'paid', reason: null, paid_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), paid_by: opts.ctx?.email || 'владелец', state_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') });
    });
    if (!hit) { send(res, 404, { ok: false, error: 'заявки нет' }); return true; }
    if (hit.state !== 'to_pay') { send(res, 409, { ok: false, error: 'заявка не в статусе «Ждёт оплаты»' }); return true; }
    await writeAtomic(file, out.join('\n'));
    await opts.log?.(opts.ctx, 'giveaway', 'оплатил (PIX вручную)', { before: `${hit.k}: ждёт оплаты`, after: 'завершён', result: 'ок' });
    send(res, 200, { ok: true });
  } catch (e) {
    send(res, 500, { ok: false, error: String(e?.message || e).slice(0, 200) });
  } finally { busy = false; }
  return true;
}
