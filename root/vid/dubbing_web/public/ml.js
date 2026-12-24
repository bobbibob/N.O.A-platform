// /ml page (08.11.2026): read-only Mercado Livre report, refreshed every 60 s from /api/ml/page.
// v2 (08.11): period (v25: Вчера/Неделя/Месяц/Произвольный, 08.11 17:04Z), tabs without reload, phone layout (cards), «день идёт», hints by «i»/tap.
(() => {
  'use strict';
  const REFRESH_MS = 60_000;
  // Автообновление версии (09.11 видел старую версию): раз в 5 мин и при возврате на вкладку сверяем ml.js?v= со страницей /ml.
  const MY_V = (/[?&]v=(\d+)/.exec(document.currentScript?.src || '') || [])[1] || '';
  let verAt = 0;
  async function checkVer() {
    if (!MY_V || Date.now() - verAt < 300_000) return;
    verAt = Date.now();
    try {
      const v = (/ml\.js\?v=(\d+)/.exec(await (await fetch('/ml', { cache: 'no-store', credentials: 'same-origin' })).text()) || [])[1];
      if (v && v !== MY_V && sessionStorage.getItem('ml-reloaded') !== v) { sessionStorage.setItem('ml-reloaded', v); location.reload(); }
    } catch { /* offline — проверим позже */ }
  }
  const BR_OFFSET_H = -3; // даты отчёта — по Бразилии
  const MODES = { today: 1, yesterday: 1, week: 7, month: 30, custom: 0 }; // длина в днях; custom — из дат «с/по»
  const TABS = ['summary', 'orders', 'ads', 'analytics', 'sku', 'positions', 'days', 'notes', 'problems', 'audit', 'giveaway', 'claims', 'content', 'journal', 'access'];
  const $ = (id) => document.getElementById(id);
  const mq = window.matchMedia('(max-width: 720px)');

  // Theme of the platform: localStorage noa-page-theme, default "matrix" (dark). Toggle: sun/moon.
  const isDark = () => document.documentElement.dataset.mode === 'dark';
  function applyTheme(dark, save) {
    document.documentElement.dataset.mode = dark ? 'dark' : 'light';
    const b = document.getElementById('ml-theme');
    if (b) { b.textContent = dark ? '☀️' : '🌙'; b.setAttribute('aria-label', dark ? 'Включить светлую тему' : 'Включить тёмную тему'); }
    if (save) { try { localStorage.setItem('noa-page-theme', dark ? 'matrix' : 'light'); } catch { /* private mode */ } }
  }
  try { applyTheme(/^(matrix|dark|eye)$/.test(localStorage.getItem('noa-page-theme') || 'matrix'), false); } catch { applyTheme(true, false); }

  let page = null;
  let period = 1; // длина выбранного периода в днях (считается в model())
  let range = { mode: 'today', from: '', to: '' }; // 12.11 (владелец): по умолчанию «Сегодня»; остальные разделы — последний полный день BRT
  try {
    const r = JSON.parse(localStorage.getItem('ml-range') || 'null');
    // сохранённое до 12.11 «Вчера» было умолчанием, а не выбором — один раз переводим на «Сегодня» (v:2)
    if (r && Object.hasOwn(MODES, r.mode)) range = { mode: r.mode === 'yesterday' && r.v !== 2 ? 'today' : r.mode, from: /^\d{4}-\d\d-\d\d$/.test(r.from) ? r.from : '', to: /^\d{4}-\d\d-\d\d$/.test(r.to) ? r.to : '' };
  } catch { /* default today */ }
  const saveRange = () => { try { localStorage.setItem('ml-range', JSON.stringify({ ...range, v: 2 })); } catch { /* private mode */ } };
  const ddiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400_000);
  const plural = (n, one, few, many) => { const m10 = n % 10; const m100 = n % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many; };
  const nDays = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;
  // «к позавчера» / «к пред. неделе» / «к пред. месяцу» / «к пред. N дням»
  const prevLbl = () => (range.mode === 'yesterday' || range.mode === 'today' ? 'к позавчера' : range.mode === 'week' ? 'к пред. неделе' : range.mode === 'month' ? 'к пред. 30 дн.' : `к пред. ${period} дн.`);
  const curLbl = () => (range.mode === 'yesterday' || range.mode === 'today' ? 'вчера' : `${nDays(period)}`);
  let daysShown = 0; // 0 = по умолчанию (7 на телефоне, 14 на ПК)
  const daysOpen = new Set(); // раскрытые дни (товары за день)
  let showIdleSku = false;

  const has = (v) => v !== undefined && v !== null && v !== '' && !(typeof v === 'number' && !Number.isFinite(v));
  const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  const nf2 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
  const fmt = {
    int: (v) => (has(v) ? nf0.format(v) : '—'),
    brl: (v) => (has(v) ? 'R$ ' + nf2.format(v) : '—'),
    brl0: (v) => (has(v) ? 'R$ ' + nf0.format(v) : '—'),
    pct: (v) => (has(v) ? nf1.format(v) + '%' : '—'),
    num: (v) => (has(v) ? nf1.format(v) : '—'),
  };

  // Hints: what the number means + its source endpoint (shown by «i» or tap).
  const DESC = {
    orders: 'Все заказы за день/период, включая отменённые.',
    orders_paid: 'Оплаченные заказы.',
    cancelled: 'Отменённые заказы.',
    units: 'Продано штук (по оплаченным заказам).',
    revenue_brl: 'Выручка по заказам, R$.',
    fee_brl: 'Комиссия Mercado Livre, R$.',
    visits: 'Визиты на объявления.',
    conversion_pct: 'Конверсия = оплаченные заказы ÷ визиты × 100.',
    ads_cost_brl: 'Расход на рекламу Mercado Ads, R$.',
    ads_sales_brl: 'Продажи, которые реклама приписывает себе, R$.',
    acos_pct: 'ACOS = расход на рекламу ÷ продажи с рекламы × 100. Чем ниже, тем лучше.',
    margin_brl: 'Маржа — оценка: себестоимость из таблицы, доставка по данным ML.',
    avg_check: 'Средний чек = выручка ÷ оплаченные заказы.',
    stock: 'Остаток — на момент обновления.',
  };
  function tipText(key, extra) {
    return extra || DESC[key] || '';
  }
  const tipAttr = (key, extra) => { const t = tipText(key, extra); return t ? ` data-tip="${esc(t)}"` : ''; };
  const iBtn = (key, extra) => { const t = tipText(key, extra); return t ? `<button type="button" class="ml-i" aria-label="Подсказка" data-tip="${esc(t)}">i</button>` : ''; };

  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  // служебные пометки сервера (API, GET, файлы, «снимок») пользователю не показываем
  const TECH_RE = /\bAPI\b|\bGET\b|\brefresh\b|facts|collector|ml\.db|\.json|\.md\b|\/users\/|_brl|_id\b|external_id|снимок|прогон|Источник/i;
  const plain = (s) => (typeof s === 'string' && s.trim() && !TECH_RE.test(s) ? s.trim() : '');

  // Время — только Бразилии, BRT = UTC−3 (09.11), не зависит от пояса устройства.
  function plus7(iso) {
    if (!iso) return '—';
    const d0 = new Date(iso);
    if (Number.isNaN(d0.getTime())) return '—';
    const d = new Date(d0.getTime() + BR_OFFSET_H * 3600000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} BRT`;
  }
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dm = (iso) => iso.slice(8, 10) + '.' + iso.slice(5, 7);
  const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const wd = (iso) => WD[new Date(iso + 'T00:00:00Z').getUTCDay()];
  const todayBR = () => new Date(Date.now() + BR_OFFSET_H * 3600_000).toISOString().slice(0, 10);

  function sum(rows, key) {
    let s = 0; let any = false;
    for (const r of rows) if (has(r[key])) { s += Number(r[key]); any = true; }
    return any ? s : null;
  }
  const SUM_KEYS = ['orders', 'cancelled', 'orders_paid', 'units', 'revenue_brl', 'fee_brl', 'visits', 'ads_cost_brl', 'ads_clicks', 'ads_prints', 'ads_units', 'ads_sales_brl', 'margin_brl'];
  function derive(t) {
    t.acos_pct = has(t.ads_cost_brl) && t.ads_sales_brl ? (t.ads_cost_brl / t.ads_sales_brl) * 100 : null;
    t.conversion_pct = has(t.orders_paid) && t.visits ? (t.orders_paid / t.visits) * 100 : null;
    t.avg_check = has(t.revenue_brl) && t.orders_paid ? t.revenue_brl / t.orders_paid : null;
    t.cancel_pct = has(t.cancelled) && t.orders ? (t.cancelled / t.orders) * 100 : (t.orders ? 0 : null);
    return t;
  }
  function totals(days) { const t = {}; for (const k of SUM_KEYS) t[k] = sum(days, k); return derive(t); }

  // ---- Period model ----
  // Last day is «день идёт» if it is today in Brazil or has neither orders nor revenue (report collected mid-day).
  let M = null;
  function model() {
    const all = (Array.isArray(page?.days) ? page.days.filter((d) => d && /^\d{4}-\d\d-\d\d$/.test(d.date)) : []).sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = all[all.length - 1];
    const partial = last && (last.date >= todayBR() || (!has(last.orders) && !has(last.revenue_brl))) ? last : null;
    const complete = partial ? all.slice(0, -1) : all;
    const minD = complete.length ? complete[0].date : '';
    const maxD = complete.length ? complete[complete.length - 1].date : '';
    let end = maxD;
    if (range.mode === 'custom' && maxD) {
      // Произвольный: только в пределах имеющихся полных дней; без дат — последние 7 дней.
      let f = range.from || addDays(maxD, -6); let to = range.to || maxD;
      if (f > to) [f, to] = [to, f];
      f = f < minD ? minD : f > maxD ? maxD : f; to = to < minD ? minD : to > maxD ? maxD : to;
      end = to; period = ddiff(f, to) + 1;
    } else period = MODES[range.mode] || 1;
    const start = end ? addDays(end, -(period - 1)) : '';
    const cur = complete.filter((d) => d.date >= start && d.date <= end);
    const prevStart = start ? addDays(start, -period) : '';
    const prev = complete.filter((d) => d.date >= prevStart && d.date < start);
    const dates = new Set(cur.map((d) => d.date));
    // Кампании есть только за 7/30 дн. (ads_campaigns) — берём их лишь для «Недели»/«Месяца»; иначе — дневные ads-метрики.
    const ac = range.mode === 'week' || range.mode === 'month' ? page?.ads_campaigns?.['period_' + period + 'd'] : null;
    const adsExact = !!(ac && ac.totals && ac.date_to === end);
    if (adsExact) {
      const a = ac.totals; const t = totals(cur);
      t.ads_cost_brl = a.cost_brl; t.ads_sales_brl = a.sales_brl; t.ads_clicks = a.clicks; t.ads_prints = a.prints; t.ads_units = a.units; t.acos_pct = a.acos_pct;
      M = { all, complete, partial, minD, maxD, end, start, cur, prev, dates, t, tp: totals(prev), prevFull: prev.length === period, adsExact };
      return M;
    }
    M = { all, complete, partial, minD, maxD, end, start, cur, prev, dates, t: totals(cur), tp: totals(prev), prevFull: prev.length === period };
    return M;
  }

  function delta(cur, prev, good = 'up') {
    if (!has(cur) || !has(prev) || !prev) return '';
    const d = ((cur - prev) / Math.abs(prev)) * 100;
    if (!Number.isFinite(d) || Math.abs(d) < 0.5) return '<span class="ml-d">≈ 0%</span>';
    const better = good === 'up' ? d > 0 : d < 0;
    return `<span class="ml-d ${better ? 'ml-pos' : 'ml-neg'}">${d > 0 ? '▲' : '▼'} ${nf0.format(Math.abs(d))}%</span>`;
  }

  // ---- Summary ----
  function renderKpi() {
    const { t, tp, prevFull } = M;
    const items = [
      ['Выручка', fmt.brl0(t.revenue_brl), 'revenue_brl', 'up'],
      ['Маржа', fmt.brl0(t.margin_brl), 'margin_brl', 'up'],
      ['Заказы (оплачено)', fmt.int(t.orders_paid), 'orders_paid', 'up'],
      ['Расход Ads', fmt.brl0(t.ads_cost_brl), 'ads_cost_brl', 'down'],
      ['ACOS', fmt.pct(t.acos_pct), 'acos_pct', 'down'],
      ['Визиты', fmt.int(t.visits), 'visits', 'up'],
    ];
    $('ml-kpi').innerHTML = items.map(([k, v, key, good]) => {
      const neg = key === 'margin_brl' && has(t.margin_brl) && t.margin_brl < 0 ? ' ml-neg' : '';
      const d = prevFull && !(M.adsExact && /ads|acos/.test(key)) ? delta(t[key], tp[key], good) : '';
      return `<div class="ml-card ml-kc"${tipAttr(key)}><div class="k">${esc(k)}${iBtn(key)}</div><div class="v${neg}">${esc(v)}</div>${d ? `<div class="ml-ks">${d} <span class="ml-muted">${esc(prevLbl())}</span></div>` : ''}</div>`;
    }).join('');
  }

  // Phone + 60 days → bars by week (Mon–Sun), otherwise by day.
  function weekly(days) {
    const by = new Map();
    for (const d of days) {
      const dt = new Date(d.date + 'T00:00:00Z'); const mon = addDays(d.date, -((dt.getUTCDay() + 6) % 7));
      if (!by.has(mon)) by.set(mon, []);
      by.get(mon).push(d);
    }
    return [...by.entries()].map(([mon, rows]) => Object.assign(totals(rows), { date: mon, lbl: 'нед. ' + dm(mon), n: rows.length }));
  }
  function chartRows() {
    if (mq.matches && period >= 60) return { rows: weekly(M.cur), weekly: true };
    return { rows: M.partial ? M.cur.concat([Object.assign({}, M.partial, { _partial: true })]) : M.cur, weekly: false };
  }

  // ---- SVG charts (no external libs; CSP script-src 'self') ----
  const W = 420; const H = 190; const PAD = { l: 44, r: 34, t: 14, b: 24 };
  function scale(max) { return (v) => PAD.t + (H - PAD.t - PAD.b) * (1 - (max ? v / max : 0)); }
  function niceMax(v) { if (!v || v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p) * p; }
  const label = (d) => d.lbl || dm(d.date);
  function chart(days, series, opts = {}) {
    if (!days.length) return '<p class="ml-muted">Нет данных</p>';
    const n = days.length; const iw = W - PAD.l - PAD.r; const bw = iw / n;
    const x = (i) => PAD.l + bw * i + bw / 2;
    const left = series.filter((s) => !s.right); const right = series.filter((s) => s.right);
    const maxL = niceMax(Math.max(0, ...left.flatMap((s) => days.map((d) => (has(d[s.key]) ? Math.abs(d[s.key]) : 0)))));
    const maxR = niceMax(Math.max(0, ...right.flatMap((s) => days.filter((d) => !d._partial).map((d) => (has(d[s.key]) ? d[s.key] : 0)))));
    const yL = scale(maxL); const yR = scale(maxR);
    let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label || 'график')}">`;
    for (const f of [0, 0.5, 1]) { const y = yL(maxL * f); out += `<line class="axis" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y}" y2="${y}"/><text x="${PAD.l - 4}" y="${y + 3}" text-anchor="end">${esc(nf0.format(maxL * f))}</text>`; if (right.length) out += `<text x="${W - PAD.r + 4}" y="${y + 3}">${esc(nf0.format(maxR * f))}${right[0].unit || ''}</text>`; }
    const bars = left.filter((s) => s.type === 'bar');
    const gw = (bw * 0.8) / Math.max(1, bars.length);
    bars.forEach((s, bi) => {
      days.forEach((d, i) => {
        if (!has(d[s.key])) return;
        const v = Math.max(0, d[s.key]); const y = yL(v);
        out += `<rect class="${d._partial ? 'ml-part' : ''}" x="${x(i) - bw * 0.4 + gw * bi}" y="${y}" width="${Math.max(1, gw - 1)}" height="${Math.max(0, yL(0) - y)}" rx="2" fill="var(${s.color})"><title>${esc(label(d) + (d._partial ? ' (день идёт)' : '') + ' · ' + s.name + ': ' + fmt[s.fmt](d[s.key]))}</title></rect>`;
      });
    });
    for (const s of series.filter((q) => q.type === 'line')) {
      const y = s.right ? yR : yL;
      const pts = days.map((d, i) => (has(d[s.key]) && !d._partial ? [x(i), y(Math.max(0, d[s.key])), d] : null)).filter(Boolean);
      if (pts.length > 1) out += `<polyline fill="none" stroke="var(${s.color})" stroke-width="2" points="${pts.map((p) => p[0] + ',' + p[1]).join(' ')}"/>`;
      const r = n > 40 ? 1.8 : 3;
      for (const [px, py, d] of pts) out += `<circle cx="${px}" cy="${py}" r="${r}" fill="var(${s.color})"><title>${esc(label(d) + ' · ' + s.name + ': ' + fmt[s.fmt](d[s.key]))}</title></circle>`;
    }
    const step = Math.max(1, Math.ceil(n / (mq.matches ? 5 : 7)));
    days.forEach((d, i) => {
      if (d._partial) out += `<rect class="ml-partbg" x="${x(i) - bw / 2}" y="${PAD.t}" width="${bw}" height="${H - PAD.t - PAD.b}"/><text class="ml-parttx" x="${Math.min(x(i), W - PAD.r)}" y="${PAD.t - 3}" text-anchor="end">день идёт</text><text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(label(d))}</text>`;
      else if (!((n - 1 - i) % step)) out += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(label(d))}</text>`;
    });
    out += '</svg>';
    out += `<div class="ml-legend">${series.map((s) => `<span><i class="sw${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
    return out;
  }
  function renderCharts() {
    const { rows, weekly: wk } = chartRows();
    const note = wk ? ' · по неделям' : '';
    $('ml-cap-rev').textContent = 'Выручка и маржа, R$' + note;
    $('ml-cap-ads').textContent = 'Расход Ads, R$ · ACOS, % · данные по дням — с 29.10' + note;
    $('ml-cap-orders').textContent = 'Заказы: оплачено / отменено' + note;
    $('ml-chart-rev').innerHTML = chart(rows, [
      { key: 'revenue_brl', name: 'Выручка', type: 'bar', color: '--c-rev', fmt: 'brl' },
      { key: 'margin_brl', name: 'Маржа', type: 'bar', color: '--c-margin', fmt: 'brl' },
    ], { label: 'Выручка и маржа' });
    $('ml-chart-ads').innerHTML = chart(rows, [
      { key: 'ads_cost_brl', name: 'Расход Ads, R$', type: 'bar', color: '--c-ads', fmt: 'brl' },
      { key: 'acos_pct', name: 'ACOS, %', type: 'line', right: true, unit: '%', color: '--c-acos', fmt: 'pct' },
    ], { label: 'Расход Ads и ACOS' });
    $('ml-chart-orders').innerHTML = chart(rows, [
      { key: 'orders_paid', name: 'Оплачено', type: 'bar', color: '--c-rev', fmt: 'int' },
      { key: 'cancelled', name: 'Отменено', type: 'bar', color: '--c-ads', fmt: 'int' },
    ], { label: 'Заказы' });
  }

  // ---- SKU (metrics summed from by_day over the selected period) ----
  function skuRows() {
    const list = Array.isArray(page?.sku) ? page.sku : [];
    return list.map((s) => {
      const rows = [];
      for (const [date, v] of Object.entries(s.by_day || {})) if (M.dates.has(date) && v) rows.push(v);
      const m = totals(rows);
      const active = ['orders', 'visits', 'ads_cost_brl', 'revenue_brl', 'ads_prints'].some((k) => m[k]);
      return { s, m, active, name: s.title || s.mlb || '—', code: s.sku || s.k || 'без K', vars: skuVars(s) };
    });
  }
  // T-ML-VARIANTS (11.11): варианты цвет/размер — sku[].variants[] (Лукас). by_day → сумма за период, иначе total «за весь период».
  function skuVars(s) {
    const list = Array.isArray(s.variants) ? s.variants.filter((v) => v && typeof v === 'object') : [];
    return list.map((v) => {
      let m; let whole = false;
      if (v.by_day && typeof v.by_day === 'object') {
        const rows = [];
        for (const [date, d] of Object.entries(v.by_day)) if (M.dates.has(date) && d) rows.push(d);
        m = totals(rows);
      } else { m = v.total && typeof v.total === 'object' ? v.total : {}; whole = true; }
      return { v, m, whole, label: v.label || [v.attrs?.cor, v.attrs?.tamanho].filter(Boolean).join(' / ') || v.sku || String(v.variation_id || '—') };
    });
  }
  const openVars = new Set();
  // Пустые ячейки вариантов: подсказка из page.variants_meta.hints (Лукас, rollq №1600).
  const VAR_HINT = { visits: 'visits', conversion_pct: 'conversion_pct', ads_cost_brl: 'ads', acos_pct: 'ads', margin_brl: 'margin_brl', returns: 'returns' };
  const varTip = (k, v) => { const h = has(v) ? '' : page?.variants_meta?.hints?.[VAR_HINT[k]]; return h ? ` data-tip="${esc(String(h))}"` : ''; };
  const varGone = (x) => /\(нет в объявлении\)\s*$/.test(x.label);
  // Product Ads groups without an MLB link (Lukas: whole report period, already in daily totals).
  function adsUnmapped() {
    const u = page?.ads_unmapped;
    const groups = Array.isArray(u?.groups) ? u.groups.filter((g) => g && g.ads_cost_brl > 0) : [];
    const t = u?.total && typeof u.total === 'object' ? u.total : null;
    if (!groups.length && !(t && t.ads_cost_brl > 0)) return null;
    const acos = (o) => (o.ads_sales_brl > 0 ? (o.ads_cost_brl / o.ads_sales_brl) * 100 : null);
    return { groups: groups.map((g) => Object.assign({}, g, { acos_pct: acos(g) })), total: t ? Object.assign({}, t, { acos_pct: acos(t) }) : null, note: typeof u.note === 'string' ? u.note : '' };
  }
  const link = (s) => (typeof s.permalink === 'string' && /^https:\/\//.test(s.permalink) && s.permalink.length > 12
    ? `<a href="${esc(s.permalink)}" target="_blank" rel="noopener noreferrer">${esc(s.mlb || '↗')}</a>` : esc(s.mlb || ''));
  const SKU_COLS = [
    ['Продано, шт', 'units', 'int'], ['Выручка', 'revenue_brl', 'brl'], ['Маржа', 'margin_brl', 'brl'], ['Визиты', 'visits', 'int'],
    ['Конверсия', 'conversion_pct', 'pct'], ['Расход Ads', 'ads_cost_brl', 'brl'], ['ACOS', 'acos_pct', 'pct'], ['Отмены', 'cancelled', 'int'],
  ];
  const negCls = (k, v) => (k === 'margin_brl' && has(v) && v < 0 ? ' class="ml-neg"' : '');
  const ADS_COLS = [['Расход Ads', 'ads_cost_brl', 'brl'], ['Продажи Ads', 'ads_sales_brl', 'brl'], ['ACOS', 'acos_pct', 'pct'], ['Клики', 'ads_clicks', 'int'], ['Показы', 'ads_prints', 'int'], ['Продано', 'ads_units', 'int']];
  // Фото товара (08.11): основной источник — sku[].thumb (из data/thumbs.json, report.py), запасной — лента заказов по MLB, иначе 📦.
  // Общий для «Товаров» и «Окупаемости рекламы» (09.11): только уже загруженные данные страницы, без запросов к ML API.
  function skuPic() {
    const thumbs = {};
    for (const s of (Array.isArray(page?.sku) ? page.sku : [])) if (s?.mlb && /^https:\/\//.test(s.thumb || '')) thumbs[s.mlb] = s.thumb;
    for (const o of (Array.isArray(page?.orders_hourly?.feed) ? page.orders_hourly.feed : [])) if (o?.mlb && !thumbs[o.mlb] && /^https:\/\//.test(o.thumb || '')) thumbs[o.mlb] = o.thumb;
    return (r) => (thumbs[r.s.mlb] ? `<img class="ml-thumb" src="${esc(thumbs[r.s.mlb])}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="ml-thumb ml-thumb-ph" aria-hidden="true">📦</span>');
  }
  // P0 владельца 27.11: «по позиции почти нет информации» — всё, что уже есть в page.sku (report.py: item, questions_unanswered), без запросов; нет значения — «нет данных».
  const ND = '<span class="ml-nd">нет данных</span>';
  const ST_RU = { active: 'активен', paused: 'на паузе', closed: 'закрыт', under_review: 'на проверке', inactive: 'неактивен' };
  const SUB_RU = { out_of_stock: 'нет на складе', paused_by_seller: 'пауза продавцом', deleted: 'удалён', forbidden: 'запрещён', waiting_for_patch: 'ждёт правки', picture_download_pending: 'фото загружаются' };
  const LOG_RU = { fulfillment: 'Full', cross_docking: 'Coleta', xd_drop_off: 'Agência', drop_off: 'Agência', self_service: 'Flex', default: 'свой склад', not_specified: 'не указан' };
  function skuSales(s) {
    const last = String(page?.history_to || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(last) || !s.by_day) return [null, null, null];
    const sum = (n) => { let u = 0; let seen = false; for (let i = 0; i < n; i++) { const d = s.by_day[addDays(last, -i)]; if (d) { seen = true; u += Number(d.units) || 0; } } return seen ? u : null; };
    return [sum(1), sum(7), sum(30)];
  }
  function skuInfo(s) {
    if (!s) return '';
    const it = s.item && typeof s.item === 'object' ? s.item : {};
    const v = (h) => (has(h) && h !== '' ? esc(String(h)) : ND);
    const lt = it.logistic_type || s.logistic_type;
    const isFull = s.fulfillment === true || lt === 'fulfillment';
    const price = has(it.original_price) ? it.original_price : (has(it.price) ? it.price : s.price);
    const sale = has(it.original_price) && has(it.price) ? esc(fmt.brl(it.price)) : (s.item ? 'без скидки' : ND);
    const full = has(s.stock_full) ? s.stock_full : (isFull ? s.stock : null);
    const sales = skuSales(s);
    const sub = (Array.isArray(s.sub_status) && s.sub_status.length ? s.sub_status : it.sub_status) || [];
    const why = sub.length ? sub.map((x) => SUB_RU[x] || x).join(', ') : (s.status_reason || '');
    const st = s.status ? (ST_RU[s.status] || s.status) + (why ? ' · ' + why : '') : '';
    const free = it.free_shipping === true ? 'бесплатная' : it.free_shipping === false ? 'платная для покупателя' : '';
    const rows = [
      ['Цена', has(price) ? esc(fmt.brl(price)) : ND], ['Цена со скидкой', sale],
      ['Остаток Full', has(full) ? esc(fmt.int(full)) : ND], ['Остаток свой', !isFull && has(s.stock) ? esc(fmt.int(s.stock)) : ND],
      [`Продажи: ${/^\d{4}-\d{2}-\d{2}$/.test(String(page?.history_to || '').slice(0, 10)) ? dm(String(page.history_to).slice(0, 10)) : 'день'} / 7 / 30 дн.`, sales.some(has) ? esc(sales.map((x) => fmt.int(x)).join(' / ')) + ' шт' : ND],
      ['Статус', v(st)], ['Видео', it.video_id ? 'есть' : (s.item ? 'нет' : ND)],
      ['Рейтинг', has(s.rating_avg) ? esc(nf1.format(s.rating_avg)) + ' ★' : ND], ['Отзывов', has(s.reviews_total) ? esc(fmt.int(s.reviews_total)) : ND],
      ['Вопросы без ответа', has(s.questions_unanswered) ? esc(fmt.int(s.questions_unanswered)) : ND],
      ['Доставка', lt ? esc(LOG_RU[lt] || lt) : ND], ['Бесплатная доставка', free ? esc(free) : ND],
    ];
    return `<dl class="ml-sku-info">${rows.map(([h, x]) => `<dt>${esc(h)}</dt><dd>${x}</dd>`).join('')}</dl>`;
  }
  const skuByMlb = () => { const o = {}; for (const s of (Array.isArray(page?.sku) ? page.sku : [])) if (s?.mlb) o[s.mlb] = s; return o; };
  function renderSku() {
    const all = skuRows();
    const shown = all.filter((r) => r.active).sort((a, b) => (b.m.revenue_brl || 0) - (a.m.revenue_brl || 0) || (b.m.visits || 0) - (a.m.visits || 0));
    const idle = all.filter((r) => !r.active);
    const list = shown.concat(showIdleSku ? idle : []);
    const pic = skuPic();
    const meta = (r) => [r.code, link(r.s), r.s.status && r.s.status !== 'active' ? (r.s.status === 'paused' ? 'на паузе' + (r.s.status_reason ? ' (' + esc(r.s.status_reason) + ')' : '') : esc(r.s.status)) : '', has(r.s.stock) ? 'остаток ' + nf0.format(r.s.stock) : ''].filter(Boolean).join(' · ');
    // Desktop table
    const head = `<thead><tr><th>Товар</th>${SKU_COLS.map(([h, k]) => `<th${tipAttr(k)}>${esc(h)}</th>`).join('')}<th${tipAttr('stock')}>Остаток</th></tr></thead>`;
    const vimg = (x) => (/^https:\/\//.test(x.v.thumb || '') ? `<img class="ml-var-img" src="${esc(x.v.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '');
    const body = list.map((r) => {
      const multi = r.vars.length > 1; const key = r.s.mlb || r.code; const open = multi && openVars.has(key);
      const tg = multi ? `<span class="ml-var-tg" aria-hidden="true">${open ? '▾' : '▸'}</span>` : '';
      const row = `<tr${multi ? ` class="ml-has-var" data-var="${esc(key)}" tabindex="0" aria-expanded="${open}" title="Варианты: ${r.vars.length}"` : ''}><td class="t" title="${esc(r.name)}"><div class="ml-sku-cell">${tg}${pic(r)}<div class="ml-sku-txt">${esc(r.name)}<br><span class="ml-muted ml-small">${meta(r)}${multi ? ' · вариантов ' + r.vars.length : ''}</span><details class="ml-sku-more"><summary>Всё о позиции</summary>${skuInfo(r.s)}</details></div></div></td>${SKU_COLS.map(([, k, f]) => `<td${negCls(k, r.m[k])}>${esc(fmt[f](r.m[k]))}</td>`).join('')}<td>${esc(fmt.int(r.s.stock))}</td></tr>`;
      if (!open) return row;
      return row + r.vars.map((x) => `<tr class="ml-var${varGone(x) ? ' ml-var-gone' : ''}"><td class="t">${vimg(x)}${esc(x.label)}<br><span class="ml-muted ml-small">${[x.v.sku ? esc(x.v.sku) : '', x.whole ? 'за весь период' : '', ''].filter(Boolean).join(' · ')}</span></td>${SKU_COLS.map(([, k, f]) => `<td${negCls(k, x.m[k])}${varTip(k, x.m[k])}>${esc(fmt[f](x.m[k]))}</td>`).join('')}<td${has(x.v.stock_full) ? ` title="Full: ${esc(nf0.format(x.v.stock_full))}"` : ''}>${esc(fmt.int(x.v.stock))}</td></tr>`).join('');
    }).join('');
    $('ml-sku').innerHTML = head + `<tbody>${body || `<tr><td colspan="${SKU_COLS.length + 2}">Нет продаж и рекламы за период</td></tr>`}</tbody>`;
    // Phone cards: 4 main numbers + «Подробнее»
    const main = [['Выручка', 'revenue_brl', 'brl'], ['Маржа', 'margin_brl', 'brl'], ['Продано', 'units', 'int'], ['ACOS', 'acos_pct', 'pct']];
    const more = [['Визиты', 'visits', 'int'], ['Конверсия', 'conversion_pct', 'pct'], ['Оплачено', 'orders_paid', 'int'], ['Отмены', 'cancelled', 'int'], ['Расход Ads', 'ads_cost_brl', 'brl'], ['Продажи Ads', 'ads_sales_brl', 'brl'], ['Комиссия ML', 'fee_brl', 'brl']];
    $('ml-sku-cards').innerHTML = list.map((r) => `<article class="ml-card ml-sc"><div class="ml-sc-head">${pic(r)}<div class="ml-sc-txt"><div class="ml-sct">${esc(r.name)}</div><div class="ml-muted ml-small">${meta(r)}</div></div></div>`
      + `<div class="ml-grid4">${main.map(([h, k, f]) => `<div${tipAttr(k)}><span>${esc(h)}</span><b${negCls(k, r.m[k])}>${has(r.m[k]) ? esc(fmt[f](r.m[k])) : ND}</b></div>`).join('')}</div>`
      + skuInfo(r.s)
      + `<details open><summary>Подробнее за период</summary><dl>${more.map(([h, k, f]) => `<dt>${esc(h)}</dt><dd>${has(r.m[k]) ? esc(fmt[f](r.m[k])) : ND}</dd>`).join('')}</dl></details>`
      + (r.vars.length > 1 ? `<details class="ml-sc-var"${openVars.has(r.s.mlb || r.code) ? ' open' : ''} data-var="${esc(r.s.mlb || r.code)}"><summary>Варианты (${r.vars.length})</summary><table class="ml-jt"><thead><tr><th>Вариант</th><th>Продано</th><th>Выручка</th><th>Остаток</th></tr></thead><tbody>${r.vars.map((x) => `<tr><td>${vimg(x)}${esc(x.label)}${x.whole ? '<br><span class="ml-muted ml-small">за весь период</span>' : ''}</td><td>${esc(fmt.int(x.m.units))}</td><td>${esc(fmt.brl(x.m.revenue_brl))}</td><td>${esc(fmt.int(x.v.stock))}</td></tr>`).join('')}</tbody></table></details>` : '')
      + '</article>').join('') || '<p class="ml-muted">Нет продаж и рекламы за период</p>';
    const btn = $('ml-sku-idle');
    btn.hidden = !idle.length;
    btn.textContent = showIdleSku ? 'Скрыть товары без активности' : `Показать товары без активности (${idle.length})`;
    renderAdsUnmapped();
  }
  function renderAdsUnmapped() {
    const u = adsUnmapped(); const box = $('ml-ads-box');
    box.hidden = !u;
    if (!u) return;
    $('ml-ads-note').textContent = ('За весь период отчёта, не зависит от переключателя 7/30/60. ' + plain(u.note)).trim();
    const gname = (g) => 'Группа ' + String(g.ad_group_id ?? '—');
    const head = `<thead><tr><th>Группа объявлений</th>${ADS_COLS.map(([h, k]) => `<th${tipAttr(k)}>${esc(h)}</th>`).join('')}</tr></thead>`;
    const row = (name, o) => `<td class="t">${esc(name)}</td>${ADS_COLS.map(([, k, f]) => `<td>${esc(fmt[f](o[k]))}</td>`).join('')}`;
    $('ml-ads').innerHTML = head + `<tbody>${u.groups.map((g) => `<tr class="ml-ads-row">${row(gname(g), g)}</tr>`).join('')}</tbody>`
      + (u.total ? `<tfoot><tr>${row('Итого без привязки', u.total)}</tr></tfoot>` : '');
    $('ml-ads-cards').innerHTML = u.groups.concat(u.total ? [Object.assign({ _total: true }, u.total)] : []).map((g) => `<article class="ml-card ml-sc ml-ads-row"><div class="ml-sct">${esc(g._total ? 'Итого без привязки' : gname(g))}</div>`
      + `<div class="ml-grid4">${ADS_COLS.slice(0, 4).map(([h, k, f]) => `<div${tipAttr(k)}><span>${esc(h)}</span><b>${esc(fmt[f](g[k]))}</b></div>`).join('')}</div></article>`).join('');
  }

  // ---- By days ----
  const DAY_COLS = [
    ['Заказы', 'orders', 'int'], ['Оплачено', 'orders_paid', 'int'], ['Отмены', 'cancelled', 'int'], ['Выручка', 'revenue_brl', 'brl'],
    ['Комиссия ML', 'fee_brl', 'brl'], ['Визиты', 'visits', 'int'], ['Конверсия', 'conversion_pct', 'pct'], ['Расход Ads', 'ads_cost_brl', 'brl'],
    ['Продажи Ads', 'ads_sales_brl', 'brl'], ['ACOS', 'acos_pct', 'pct'], ['Маржа', 'margin_brl', 'brl'],
  ];
  const badge = '<span class="ml-badge">день идёт</span>';
  // Раскрытие дня: товары (SKU) за день из page.days_sku; нет данных — «—».
  const DSKU_COLS = [['Заказы', 'orders', 'int'], ['Оплачено', 'orders_paid', 'int'], ['Отмены', 'cancelled', 'int'], ['Выручка', 'revenue_brl', 'brl'], ['Комиссия', 'fee_brl', 'brl'], ['Визиты', 'visits', 'int'], ['Конверсия', 'conversion_pct', 'pct'], ['Расход рекламы', 'ads_cost_brl', 'brl'], ['Продажи рекламы', 'ads_sales_brl', 'brl'], ['ACOS', 'acos_pct', 'pct'], ['Маржа', 'margin_brl', 'brl']];
  const dThumb = (r) => (r.thumb && /^https:\/\//.test(r.thumb) ? `<img class="ml-dsku-img" src="${esc(r.thumb)}" alt="" loading="lazy">` : '<span class="ml-dsku-img"></span>');
  const dSku = (r) => `${esc(r.sku || '—')}${r.k ? ` <span class="ml-muted ml-small">${esc(r.k)}</span>` : ''}`;
  function skuTable(list) {
    if (!list.length) return '<p class="ml-muted ml-small">За этот день продаж и визитов по товарам нет.</p>';
    const info = skuByMlb();
    return `<div class="ml-scroll"><table class="ml-table ml-mini ml-dsku"><thead><tr><th>Фото</th><th>SKU</th><th>Название</th>${DSKU_COLS.map(([h, k]) => `<th${tipAttr(k)}>${esc(h)}</th>`).join('')}</tr></thead><tbody>`
      + list.map((r) => `<tr><td>${dThumb(r)}</td><td>${dSku(r)}</td><td class="t" title="${esc(r.title || '')}">${esc(r.title || '—')}<details class="ml-sku-more"><summary>Всё о позиции</summary>${skuInfo(info[r.mlb])}</details></td>${DSKU_COLS.map(([, k, f]) => `<td${negCls(k, r[k])}>${has(r[k]) ? esc(fmt[f](r[k])) : ND}</td>`).join('')}</tr>`).join('') + '</tbody></table></div>';
  }
  function skuCards(list) {
    if (!list.length) return '<p class="ml-muted ml-small">За этот день продаж и визитов по товарам нет.</p>';
    const info = skuByMlb();
    return `<div class="ml-dsku-cards">${list.map((r) => `<div class="ml-dsku-card"><div class="ml-dsku-ch">${dThumb(r)}<div><div>${dSku(r)}${info[r.mlb] ? ' · ' + link(info[r.mlb]) : ''}</div><div class="ml-small ml-dsku-tt">${esc(r.title || '—')}</div></div></div>`
      + `<div class="ml-grid4">${DSKU_COLS.map(([h, k, f]) => `<div><span>${esc(h)}</span><b${negCls(k, r[k])}>${has(r[k]) ? esc(fmt[f](r[k])) : ND}</b></div>`).join('')}</div>${skuInfo(info[r.mlb])}</div>`).join('')}</div>`;
  }
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('#ml-days tr[data-day], #ml-day-cards button[data-day]'); if (!el) return;
    const k = el.dataset.day; if (daysOpen.has(k)) daysOpen.delete(k); else daysOpen.add(k); renderDays();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest?.('#ml-days tr[data-day]'); if (!el) return;
    e.preventDefault(); const k = el.dataset.day; if (daysOpen.has(k)) daysOpen.delete(k); else daysOpen.add(k); renderDays();
    document.querySelector(`#ml-days tr[data-day="${k}"]`)?.focus();
  });
  function renderDays() {
    const rows = M.cur.slice().reverse();
    if (M.partial) rows.unshift(Object.assign({}, M.partial, { _partial: true }));
    const limit = daysShown || (mq.matches ? 7 : 14);
    const vis = rows.slice(0, limit);
    const head = `<thead><tr><th>Дата</th>${DAY_COLS.map(([h, k]) => `<th${tipAttr(k)}>${esc(h)}</th>`).join('')}</tr></thead>`;
    const skuOf = (d) => (page?.days_sku && Array.isArray(page.days_sku[d.date]) ? page.days_sku[d.date] : []);
    const openAttr = (d) => ` data-day="${esc(d.date)}" aria-expanded="${daysOpen.has(d.date)}"`;
    const body = vis.map((d) => `<tr class="ml-dayrow${d._partial ? ' ml-partrow' : ''}"${openAttr(d)} tabindex="0" title="Показать товары за день"><td><span class="ml-dcaret">${daysOpen.has(d.date) ? '▾' : '▸'}</span> ${esc(dm(d.date))} <span class="ml-muted ml-small">${wd(d.date)}</span>${d._partial ? ' ' + badge : ''}</td>${DAY_COLS.map(([, k, f]) => `<td${negCls(k, d[k])}>${esc(fmt[f](d[k]))}</td>`).join('')}</tr>`
      + (daysOpen.has(d.date) ? `<tr class="ml-dsku-row"><td colspan="${DAY_COLS.length + 1}">${skuTable(skuOf(d))}</td></tr>` : '')).join('');
    const foot = M.cur.length ? `<tfoot><tr><td>Итого: ${esc(curLbl())}</td>${DAY_COLS.map(([, k, f]) => `<td${negCls(k, M.t[k])}>${esc(fmt[f](M.t[k]))}</td>`).join('')}</tr></tfoot>` : '';
    $('ml-days').innerHTML = head + `<tbody>${body || `<tr><td colspan="${DAY_COLS.length + 1}">Нет данных</td></tr>`}</tbody>` + foot;
    $('ml-day-cards').innerHTML = vis.map((d) => `<article class="ml-card ml-dc${d._partial ? ' ml-partrow' : ''}"><div class="ml-dch"><b>${esc(dm(d.date))}</b> <span class="ml-muted">${wd(d.date)}</span>${d._partial ? ' ' + badge : ''}</div>`
      + `<div class="ml-grid4">${[['Выручка', 'revenue_brl', 'brl'], ['Маржа', 'margin_brl', 'brl'], ['Оплачено', 'orders_paid', 'int'], ['ACOS', 'acos_pct', 'pct']].map(([h, k, f]) => `<div><span>${esc(h)}</span><b${negCls(k, d[k])}>${esc(d._partial && !has(d[k]) ? '…' : fmt[f](d[k]))}</b></div>`).join('')}</div>`
      + (d._partial && page?.last_run?.get_stop ? `<div class="ml-muted ml-small">«…» — сбор остановлен: лимит GET на сутки</div>` : '')
      + `<details><summary>Подробнее</summary><dl>${DAY_COLS.filter(([, k]) => !['revenue_brl', 'margin_brl', 'orders_paid', 'acos_pct'].includes(k)).map(([h, k, f]) => `<dt>${esc(h)}</dt><dd>${esc(fmt[f](d[k]))}</dd>`).join('')}</dl></details>`
      + `<button type="button" class="ml-dsku-btn"${openAttr(d)}>${daysOpen.has(d.date) ? '▾' : '▸'} Товары за день (${skuOf(d).length})</button>${daysOpen.has(d.date) ? skuCards(skuOf(d)) : ''}</article>`).join('');
    $('ml-days-total').innerHTML = M.cur.length ? `Итого (${esc(curLbl())}): выручка <b>${esc(fmt.brl0(M.t.revenue_brl))}</b> · маржа <b${negCls('margin_brl', M.t.margin_brl)}>${esc(fmt.brl0(M.t.margin_brl))}</b> · оплачено <b>${esc(fmt.int(M.t.orders_paid))}</b> · ACOS <b>${esc(fmt.pct(M.t.acos_pct))}</b>` : '';
    const more = $('ml-days-more');
    const left = rows.length - vis.length;
    more.hidden = left <= 0;
    more.textContent = `Показать ещё ${Math.min(left, mq.matches ? 7 : 14)} (осталось ${left})`;
  }

  // ---- Analytics ----
  function miniTable(cols, rows, empty) {
    if (!rows.length) return `<p class="ml-muted">${esc(empty || 'Нет данных за период')}</p>`;
    return `<div class="ml-scroll"><table class="ml-table ml-mini"><thead><tr>${cols.map(([h, k]) => `<th${k ? tipAttr(k) : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i ? `<td${c.cls ? ` class="${c.cls}"` : ''}>${c.html ?? esc(c)}</td>` : `<td class="t" title="${esc(c)}">${esc(c)}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  const short = (r) => (r.code ? r.code + ' · ' : '') + r.name;
  const WOW = [
    ['Выручка', 'revenue_brl', 'brl0', 'up'], ['Маржа', 'margin_brl', 'brl0', 'up'], ['Оплачено заказов', 'orders_paid', 'int', 'up'], ['Продано, шт', 'units', 'int', 'up'],
    ['Средний чек', 'avg_check', 'brl', 'up'], ['Визиты', 'visits', 'int', 'up'], ['Конверсия', 'conversion_pct', 'pct', 'up'],
    ['Расход Ads', 'ads_cost_brl', 'brl0', 'down'], ['ACOS', 'acos_pct', 'pct', 'down'], ['Отмены', 'cancelled', 'int', 'down'],
  ];
  // Lukas' analytics block uses avg_ticket_brl; margin is only in daily rows.
  const fromA = (o, days) => (o && typeof o === 'object' ? Object.assign({}, o, { avg_check: o.avg_ticket_brl, margin_brl: totals(days).margin_brl }) : null);
  const inRange = (o) => (o?.date_from && o?.date_to ? (Array.isArray(page?.days) ? page.days : []).filter((d) => d && d.date >= o.date_from && d.date <= o.date_to) : []);
  function renderAnalytics() {
    const { complete, end } = M;
    const an = page?.analytics && typeof page.analytics === 'object' ? page.analytics : null;
    // Week to week: report's week/week_prev if present, else last 7 complete days vs 7 before.
    const span2 = (o) => `${dm(o.date_from)}–${dm(o.date_to)}`;
    let a; let b; let ha; let hb;
    if (an?.week && an?.week_prev) {
      a = fromA(an.week, inRange(an.week)); b = fromA(an.week_prev, inRange(an.week_prev)); ha = span2(an.week); hb = span2(an.week_prev);
    } else {
      const w1 = complete.slice(-7); const w0 = complete.slice(-14, -7);
      if (w0.length === 7) { a = totals(w1); b = totals(w0); ha = `${dm(w1[0].date)}–${dm(w1[6].date)}`; hb = `${dm(w0[0].date)}–${dm(w0[6].date)}`; }
    }
    $('ml-a-wow').innerHTML = a && b ? miniTable([['Показатель'], [ha], [hb], ['Изменение']], WOW.map(([h, k, f, g]) => [h, fmt[f](a[k]), fmt[f](b[k]), { html: delta(a[k], b[k], g) || '—' }]))
      + (plain(an?.note) ? `<p class="ml-muted ml-small">${esc(plain(an.note))}</p>` : '') : '<p class="ml-muted">Нужно минимум 14 полных дней.</p>';

    // Top SKU by revenue and by margin (selected period).
    const sk = skuRows().filter((r) => r.active);
    const top = (key, n, asc) => sk.filter((r) => has(r.m[key])).sort((x, y) => (asc ? x.m[key] - y.m[key] : y.m[key] - x.m[key])).slice(0, n);
    $('ml-a-toprev').innerHTML = miniTable([['Товар'], ['Выручка', 'revenue_brl'], ['Шт', 'units'], ['Маржа', 'margin_brl']],
      top('revenue_brl', 5).filter((r) => r.m.revenue_brl > 0).map((r) => [short(r), fmt.brl0(r.m.revenue_brl), fmt.int(r.m.units), { html: esc(fmt.brl0(r.m.margin_brl)), cls: r.m.margin_brl < 0 ? 'ml-neg' : '' }]), 'Продаж за период нет');
    const best = top('margin_brl', 5).filter((r) => r.m.margin_brl > 0); const worst = top('margin_brl', 3, true).filter((r) => r.m.margin_brl < 0);
    $('ml-a-topmargin').innerHTML = miniTable([['Товар'], ['Маржа', 'margin_brl'], ['Выручка', 'revenue_brl']],
      best.map((r) => [short(r), { html: esc(fmt.brl0(r.m.margin_brl)), cls: 'ml-pos' }, fmt.brl0(r.m.revenue_brl)]), 'Нет товаров с плюсовой маржой')
      + (worst.length ? '<h4>В минусе</h4>' + miniTable([['Товар'], ['Маржа', 'margin_brl'], ['Расход Ads', 'ads_cost_brl']], worst.map((r) => [short(r), { html: esc(fmt.brl0(r.m.margin_brl)), cls: 'ml-neg' }, fmt.brl0(r.m.ads_cost_brl)])) : '');

    // ACOS per product (+ unlinked ad groups for the whole report period).
    const adsRows = skuRows().filter((r) => r.m.ads_cost_brl > 0).sort((x, y) => y.m.ads_cost_brl - x.m.ads_cost_brl);
    const un = adsUnmapped()?.total;
    const acosCell = (o) => ({ html: o.ads_sales_brl ? esc(fmt.pct(o.acos_pct)) : '<span class="ml-neg">нет продаж</span>' });
    const acosList = adsRows.map((r) => [short(r), fmt.brl0(r.m.ads_cost_brl), fmt.brl0(r.m.ads_sales_brl), acosCell(r.m)]);
    if (un && un.ads_cost_brl > 0) acosList.push(['Реклама без привязки (весь период)', fmt.brl0(un.ads_cost_brl), fmt.brl0(un.ads_sales_brl), acosCell(un)]);
    $('ml-a-acos').innerHTML = miniTable([['Товар'], ['Расход', 'ads_cost_brl'], ['Продажи Ads', 'ads_sales_brl'], ['ACOS', 'acos_pct']], acosList, 'Расходов на рекламу за период нет');

    // Conversion visits → orders.
    const conv = sk.filter((r) => r.m.visits > 0).sort((x, y) => y.m.visits - x.m.visits).slice(0, 8);
    $('ml-a-conv').innerHTML = `<p class="ml-big">${esc(fmt.pct(M.t.conversion_pct))} <span class="ml-muted ml-small">${esc(fmt.int(M.t.orders_paid))} оплачено из ${esc(fmt.int(M.t.visits))} визитов</span>${iBtn('conversion_pct')}</p>`
      + miniTable([['Товар'], ['Визиты', 'visits'], ['Оплачено', 'orders_paid'], ['Конверсия', 'conversion_pct']], conv.map((r) => [short(r), fmt.int(r.m.visits), fmt.int(r.m.orders_paid), fmt.pct(r.m.conversion_pct)]));

    // Cancellations and returns, average check.
    const ret = Array.isArray(page?.days) && page.days.some((d) => has(d?.returns));
    $('ml-a-cancel').innerHTML = `<dl class="ml-kv"><dt>Отменено</dt><dd>${esc(fmt.int(M.t.cancelled))} из ${esc(fmt.int(M.t.orders))} заказов (${esc(fmt.pct(M.t.cancel_pct))})</dd>`
      + `<dt>Возвраты</dt><dd>${ret ? esc(fmt.int(sum(M.cur, 'returns'))) : '<span class="ml-muted">пока не собираются</span>'}</dd>`
      + `<dt>Средний чек${iBtn('avg_check')}</dt><dd>${esc(fmt.brl(M.t.avg_check))}${M.prevFull ? ' ' + delta(M.t.avg_check, M.tp.avg_check) : ''}</dd>`
      + `<dt>Комиссия ML</dt><dd>${esc(fmt.brl0(M.t.fee_brl))}${M.t.revenue_brl ? ` (${esc(fmt.pct((M.t.fee_brl / M.t.revenue_brl) * 100))} выручки)` : ''}</dd></dl>`;

    // Month forecast by current pace: report's month_forecast if present, else complete days of the current month.
    const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
    const mname = (m) => MONTHS[Number(String(m).slice(5, 7)) - 1] || String(m);
    const fc = an?.month_forecast;
    let fHtml = '<p class="ml-muted">Нет данных</p>';
    if (fc?.mtd && fc.days_full > 0 && fc.days_in_month > 0) {
      const mt = fromA(fc.mtd, inRange(fc.mtd)); const k = fc.days_in_month / fc.days_full;
      const proj = (v) => (has(v) ? v * k : null);
      fHtml = `<p class="ml-muted ml-small">${esc(mname(fc.month))}: полных дней ${esc(fc.days_full)} из ${esc(fc.days_in_month)} (по ${esc(dm(fc.mtd.date_to))}); ${esc(fc.method || 'темп × дней в месяце')}</p>`
        + miniTable([['Показатель'], ['Сейчас'], ['Прогноз на месяц']], [
          ['Выручка', fmt.brl0(mt.revenue_brl), { html: `<b>${esc(fmt.brl0(fc.revenue_brl_forecast ?? proj(mt.revenue_brl)))}</b>` }],
          ['Оплачено заказов', fmt.int(mt.orders_paid), { html: `<b>${esc(fmt.int(fc.orders_paid_forecast ?? proj(mt.orders_paid)))}</b>` }],
          ['Продано, шт', fmt.int(mt.units), { html: `<b>${esc(fmt.int(fc.units_forecast ?? proj(mt.units)))}</b>` }],
          ['Маржа', fmt.brl0(mt.margin_brl), { html: `<b>${esc(fmt.brl0(proj(mt.margin_brl)))}</b>`, cls: proj(mt.margin_brl) < 0 ? 'ml-neg' : '' }],
          ['Расход Ads', fmt.brl0(mt.ads_cost_brl), { html: `<b>${esc(fmt.brl0(proj(mt.ads_cost_brl)))}</b>` }],
        ]);
    } else if (end) {
      const month = end.slice(0, 7); const first = complete.find((d) => d.date.startsWith(month));
      const mt = totals(complete.filter((d) => d.date.startsWith(month)));
      const dim = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
      const elapsed = first ? Number(end.slice(8)) - Number(first.date.slice(8)) + 1 : 0;
      const proj = (v) => (has(v) && elapsed ? (v / elapsed) * dim : null);
      fHtml = `<p class="ml-muted ml-small">${mname(month)}: прошло ${elapsed} из ${dim} дн. (по ${dm(end)}), прогноз = среднее за день × ${dim}</p>`
        + miniTable([['Показатель'], ['Сейчас'], ['Прогноз на месяц']], [
          ['Выручка', fmt.brl0(mt.revenue_brl), { html: `<b>${esc(fmt.brl0(proj(mt.revenue_brl)))}</b>` }],
          ['Маржа', fmt.brl0(mt.margin_brl), { html: `<b>${esc(fmt.brl0(proj(mt.margin_brl)))}</b>`, cls: proj(mt.margin_brl) < 0 ? 'ml-neg' : '' }],
          ['Оплачено заказов', fmt.int(mt.orders_paid), { html: `<b>${esc(fmt.int(proj(mt.orders_paid)))}</b>` }],
          ['Расход Ads', fmt.brl0(mt.ads_cost_brl), { html: `<b>${esc(fmt.brl0(proj(mt.ads_cost_brl)))}</b>` }],
        ]);
    }
    const bm = Array.isArray(an?.by_month) ? an.by_month.filter((m) => m?.date_from) : [];
    if (bm.length) {
      fHtml += '<h4>По месяцам</h4>' + miniTable([['Месяц'], ['Выручка', 'revenue_brl'], ['Оплачено', 'orders_paid'], ['Конверсия', 'conversion_pct'], ['ACOS', 'acos_pct']],
        bm.map((m) => [`${mname(m.date_from.slice(0, 7))} (${dm(m.date_from)}–${dm(m.date_to)})`, fmt.brl0(m.revenue_brl), fmt.int(m.orders_paid), fmt.pct(m.conversion_pct), fmt.pct(m.acos_pct)]));
    }
    $('ml-a-forecast').innerHTML = fHtml;

    // Per product for the whole report (Lukas' analytics.by_product).
    const bp = Array.isArray(an?.by_product) ? an.by_product.filter((p) => p && (p.visits > 0 || p.orders_paid > 0)) : [];
    const pbox = $('ml-a-products-box');
    pbox.hidden = !bp.length;
    if (bp.length) {
      const sp = an.period?.date_from ? ` ${dm(an.period.date_from)}–${dm(an.period.date_to)}` : '';
      $('ml-a-products-span').textContent = `— весь отчёт${sp}, 7д = последние 7 полных дней`;
      $('ml-a-products').innerHTML = miniTable([['Товар'], ['Визиты', 'visits'], ['Оплачено', 'orders_paid'], ['Конверсия', 'conversion_pct'], ['Визиты 7д'], ['Конв. 7д'], ['Доля выручки']],
        bp.slice().sort((x, y) => (y.revenue_brl || 0) - (x.revenue_brl || 0)).map((p) => [(p.k ? p.k + ' · ' : '') + (p.title || p.mlb || '—'), fmt.int(p.visits), fmt.int(p.orders_paid), fmt.pct(p.conversion_pct), fmt.int(p.visits_7d),
          { html: esc(fmt.pct(p.conversion_7d_pct)) + (has(p.conversion_7d_pct) && has(p.conversion_pct) ? ' ' + delta(p.conversion_7d_pct, p.conversion_pct, 'up') : '') }, fmt.pct(p.revenue_share_pct)]));
    }
  }

  // ---- Окупаемость рекламы: все товары с расходом Ads > 0 за 7 полных дней (координатор 08.11) ----
  const ADS_GOAL = 35;
  function adsDays() {
    // последний полный день по Бразилии — текущий не входит ни в одно окно
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const back = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10);
    const last = back(today, 1);
    return { last, f7: back(last, 6), f30: back(last, 29) };
  }
  function adsWin(by, a, b) {
    const t = { cost: 0, sales: 0, clicks: 0, prints: 0, units: 0 };
    for (const [d, v] of Object.entries(by || {})) {
      if (d < a || d > b || !v) continue;
      t.cost += +v.ads_cost_brl || 0; t.sales += +v.ads_sales_brl || 0; t.clicks += +v.ads_clicks || 0;
      t.prints += +v.ads_prints || 0; t.units += +v.ads_units || 0;
    }
    t.acos = t.sales > 0 ? (100 * t.cost) / t.sales : null;
    return t;
  }
  function adsBreakeven(s) {
    // K13 — расчёт Лукаса (себестоимость+доставка), остальные — по марже: (цена − комиссия/шт − себестоимость/шт − доставка) / цена
    const k = page?.k13;
    if (k && Array.isArray(k.mlb) && k.mlb.includes(s.mlb)) {
      const w = (k.windows || []).find((x) => /^7\s*дн/i.test(String(x.window || ''))) || (k.windows || []).slice(-1)[0];
      if (w && has(w.breakeven_acos_pct)) return +w.breakeven_acos_pct;
    }
    const t = s.total || {}, u = +t.units, price = +s.price;
    if (!(u > 0) || !(price > 0) || !has(t.cost_brl) || !(+t.cost_brl > 0)) return null;
    const be = (100 * (price - (+t.fee_brl || 0) / u - t.cost_brl / u - (+s.frete_api_brl || 0))) / price;
    return Math.round(be * 10) / 10;
  }
  function adsLevel(acos, cost, be) {
    if (!(cost > 0)) return ['', ''];
    if (acos == null) return ['ml-neg', 'расход без продаж с рекламы — реклама не окупается'];
    if (acos <= ADS_GOAL) return ['ml-pos', `окупается: ACOS в пределах цели ${ADS_GOAL}%`];
    if (be == null) return ['ml-warn', `выше цели ${ADS_GOAL}%; точка безубыточности неизвестна (нет себестоимости)`];
    if (acos <= be) return ['ml-warn', `выше цели ${ADS_GOAL}%, но до безубыточности ${fmt.pct(be)} — прибыль есть, но меньше цели`];
    return ['ml-neg', `убыток: ACOS выше безубыточности ${fmt.pct(be)} — снизить ставку или бюджет`];
  }
  function renderK13() {
    const box = $('ml-k13-box');
    const skus = Array.isArray(page?.sku) ? page.sku : [];
    const { last, f7, f30 } = adsDays();
    const dm = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
    const rows = skus.map((s) => {
      const w7 = adsWin(s.by_day, f7, last), w30 = adsWin(s.by_day, f30, last), be = adsBreakeven(s);
      return { s, w7, w30, be, lvl: adsLevel(w7.acos, w7.cost, be) };
    }).filter((r) => r.w7.cost > 0).sort((x, y) => y.w7.cost - x.w7.cost);
    if (!rows.length) { box.hidden = true; return; }
    box.hidden = false;
    const tot = rows.reduce((t, r) => ({ cost: t.cost + r.w7.cost, sales: t.sales + r.w7.sales }), { cost: 0, sales: 0 });
    const tAcos = tot.sales > 0 ? (100 * tot.cost) / tot.sales : null;
    const win = `7 дней: ${f7.slice(5, 7) === last.slice(5, 7) ? f7.slice(8) : dm(f7)}–${dm(last)}`;
    $('ml-k13-mlb').textContent = `— ${rows.length} ${rows.length % 10 === 1 && rows.length % 100 !== 11 ? 'товар' : rows.length % 10 >= 2 && rows.length % 10 <= 4 && (rows.length % 100 < 12 || rows.length % 100 > 14) ? 'товара' : 'товаров'} с рекламой`;
    const red = rows.filter((r) => r.lvl[0] === 'ml-neg').length;
    $('ml-k13-verdict').textContent = `Вывод: ${tAcos != null && tAcos <= ADS_GOAL ? `магазин в цели (ACOS ≤ ${ADS_GOAL}%)` : `магазин выше цели ${ADS_GOAL}%`}${red ? `; в убытке ${red} из ${rows.length}` : ''}`;
    $('ml-k13-line').hidden = true; $('ml-k13-more').hidden = true; $('ml-k13-tablebox').hidden = false;
    const kcard = (h, key, v, cls = '') => `<div class="ml-card"><div class="k"${tipAttr(key)}>${esc(h)}</div><div class="v${cls}">${esc(v)}</div></div>`;
    const tCls = tAcos == null ? ' ml-neg' : tAcos <= ADS_GOAL ? ' ml-pos' : ' ml-warn';
    const det = (name, w) => `<li><b>${esc(name)}:</b> расход ${esc(fmt.brl(w.cost))}, продажи ${esc(fmt.brl(w.sales))}, ACOS ${esc(w.acos == null ? (w.cost > 0 ? '∞' : '—') : fmt.pct(w.acos))}; клики ${esc(fmt.int(w.clicks))}, показы ${esc(fmt.int(w.prints))}, CTR ${esc(w.prints ? fmt.pct((100 * w.clicks) / w.prints) : '—')}, продано с рекламы ${esc(fmt.int(w.units))} шт.</li>`;
    const pic = skuPic();
    const list = rows.map((r) => {
      const { s, w7, w30, be, lvl } = r;
      const code = s.k || s.mlb;
      return `<details class="ml-ads-row"><summary><span class="ml-ads-name">${pic(r)}<span class="ml-ads-txt"><b>${esc(code)}</b> <span class="ml-muted">${esc(s.title || '')}</span></span></span>`
        + `<span class="ml-ads-n"><i>Расход</i>${esc(fmt.brl(w7.cost))}</span><span class="ml-ads-n"><i>Продажи</i>${esc(fmt.brl(w7.sales))}</span>`
        + `<span class="ml-ads-n ${lvl[0]}"><i>ACOS</i>${esc(w7.acos == null ? '∞' : fmt.pct(w7.acos))}</span></summary>`
        + `<ul class="ml-ads-det">${det('7 дней', w7)}${det('30 дней', w30)}`
        + `<li><b>Безубыточность:</b> ${esc(be == null ? 'неизвестна — нет себестоимости' : fmt.pct(be) + ' (по марже товара)')}; цель магазина ≤ ${ADS_GOAL}%. ${s.k ? `<span class="ml-muted">${esc(s.mlb)}</span>` : ''}</li>`
        + `<li class="${lvl[0]}"><b>Вывод:</b> ${esc(lvl[1])}</li></ul></details>`;
    }).join('');
    $('ml-k13').innerHTML = `<p class="ml-k13-win">Магазин, ${esc(win)}</p><div class="ml-kpi ml-k13-kpi">`
      + kcard('Расход Ads', 'ads_cost_brl', fmt.brl(tot.cost)) + kcard('Продажи Ads', 'ads_sales_brl', fmt.brl(tot.sales))
      + kcard('ACOS', 'acos_pct', tAcos == null ? '∞' : fmt.pct(tAcos), tCls) + '</div>'
      + `<p class="ml-small ml-muted">По расходу, нажмите на строку — окна 7 и 30 дней, клики, показы, вывод. Зелёный — ACOS ≤ ${ADS_GOAL}% (цель магазина), жёлтый — выше цели, но до точки безубыточности товара по его марже, красный — выше безубыточности.</p>`
      + `<div class="ml-ads-list">${list}</div>`;
  }

  function renderNotes() {
    const notes = Array.isArray(page?.notes) ? page.notes.map(plain).filter(Boolean) : [];
    $('ml-chips').hidden = true;
    $('ml-notes').innerHTML = notes.length ? '<ul class="ml-notelist">' + notes.map((n) => `<li>${esc(n.trim())}</li>`).join('') + '</ul>' : '<p class="ml-muted">Примечаний нет.</p>';
  }

  // ---- Проблемный товар (данные Лукаса: ml/data/problem_items.json) ----
  const SEV = { high: ['Высокая', 'ml-neg'], med: ['Средняя', 'ml-warn'], low: ['Низкая', 'ml-muted'] };
  const ACOS_NORM = 35, CANCEL_NORM = 10;
  // тип проблемы → короткая подпись (действие — из problems[].действие, данные Лукаса, #168)
  const PR_KIND = [
    [/нулевой остаток/, 'Нет остатка'],
    [/расход без продаж/, 'Реклама без продаж'],
    [/ACOS/, 'ACOS выше нормы'],
    [/отмен/, 'Много отмен'],
    [/конверси/, 'Низкая конверсия'],
    [/фото/, 'Мало фото'],
  ];
  const PR_NO_ACT = 'Лукас разбирает, срок — следующий отчёт';
  const SEV_RANK = { high: 3, med: 2, low: 1 };
  // владелец 12.11: служебные пометки агентов («не трогать (владелец 11.11)», «[не трогать]», «Без кнопки (запись …)») в интерфейсе не показываем.
  function svcNote(t) {
    return String(t == null ? '' : t)
      .replace(/\s*\[не трогать[^\]]*\]/gi, '')
      .replace(/\s*Без кнопки\s*\(запись[^)]*\):\s*не трогать\s*\([^)]*\)\.?/gi, ' Не меняем.')
      .replace(/не трогать\s*\(владелец[^)]*\)/gi, 'не меняем')
      .replace(/^\s*не меняем\s*\.?\s*$/i, 'Не меняем')
      .replace(/\s*[([]кнопка[)\]]/gi, '').replace(/\s*\[см\.[^\]]*\]/gi, '').replace(/\s*\[контент отложен[^\]]*\]/gi, '').trim();
  }
  // #168: текст действия для «Проблемного товара» без служебных пометок (id записей, «строка E7», «(кнопка)»).
  const PR_ID = '[A-Z]\\d{1,2}[a-z]?(?:-\\d{6,})?';
  const prN = (k) => k + (k % 10 === 1 && k % 100 !== 11 ? ' правка' : k % 10 >= 2 && k % 10 <= 4 && (k % 100 < 12 || k % 100 > 14) ? ' правки' : ' правок');
  function prText(t) {
    const seg = '(?:(?!;\\s*' + PR_ID + ':)[\\s\\S])*?';
    let x = svcNote(String(t == null ? '' : t).replace(new RegExp('(^|;\\s*)' + PR_ID + ':' + seg + 'исправление разнесено' + seg + '(?=;\\s*' + PR_ID + ':|$);?\\s*', 'g'), '$1'));
    x = x.replace(new RegExp('^Правки карточки:\\s*((?:' + PR_ID + '(?:,\\s*)?)+)(?:;\\s*ручные:\\s*((?:' + PR_ID + '(?:,\\s*)?)+))?$'),
      (_m, a, b) => 'Исправить карточку: ' + prN(a.split(',').length) + (b ? '; вручную: ' + prN(b.split(',').length) : ''));
    return x.replace(/\s*\(обе с кнопкой\)/gi, '')
      .replace(new RegExp('\\s*\\(строка ' + PR_ID + ',\\s*ручная\\)', 'g'), ' (вручную)')
      .replace(/\s*\(ручная\)/gi, ' (вручную)')
      .replace(new RegExp('\\s*\\((?:см\\.\\s*)?' + PR_ID + '(?:,\\s*' + PR_ID + ')*\\)', 'g'), '')
      .replace(new RegExp('\\s*—?\\s*строк[аи] ' + PR_ID, 'g'), '')
      .replace(new RegExp('(^|[;.]\\s*)' + PR_ID + ':\\s*', 'g'), '$1')
      .replace(/\s{2,}/g, ' ').replace(/\s+([.;,)])/g, '$1').trim();
  }
  // #168: id записей «Ошибок карточек» из текста действия: полные «D1-5266231111» и короткие «строка E7», «F2:» (+ цифры mlb)
  function prFixIds(ps, mlb) {
    const n = String(mlb || '').replace(/\D/g, ''), ids = [];
    const add = (id) => { if (!ids.includes(id)) ids.push(id); };
    for (const p of ps) {
      const t = String(p['действие'] || '');
      if (/не трогать/i.test(t) && !/\[кнопка\]|\(кнопка\)/i.test(t)) continue;
      for (const r of t.matchAll(/\b([A-Z]\d{1,2}[a-z]?)-(\d{6,})\b/g)) add(r[1] + '-' + r[2]);
      if (n) for (const r of t.matchAll(/(?:строк[аеи]\s+([A-Z]\d{1,2}[a-z]?)\b(?!-))|(?:(?:^|[;.]\s*)([A-Z]\d{1,2}[a-z]?):)/g)) add((r[1] || r[2]) + '-' + n);
    }
    const known = cfItems && cfItems.length ? new Set(cfItems.map((it) => it.id)) : null;
    return known ? ids.filter((id) => known.has(id)) : ids;
  }
  const num =(s) => +String(s).replace(',', '.');
  function probRow(it, skuByMlb, shopCr) {
    const ps = Array.isArray(it.problems) ? it.problems : [];
    const facts = ps.map((p) => String(p['факт'] || ''));
    const m = it['метрики_30д'] || {}, a7 = it['реклама_7д'];
    const s = skuByMlb[it.mlb] || {};
    const code = (it.k && it.k !== 'нет данных') ? it.k : (s.k || s.sku || it.mlb);
    const noK = code === it.mlb;
    let cost30 = null, sales30 = null, cancN = null, cancM = null;
    for (const f of facts) {
      let r;
      if ((r = f.match(/30 дн\.: ACOS [\d.]+% \(расход R\$ ([\d.]+) \/ продажи R\$ ([\d.]+)/))) { cost30 = num(r[1]); sales30 = num(r[2]); }
      else if ((r = f.match(/30 дн\.: расход R\$ ([\d.]+), продаж с рекламы 0/))) { cost30 = num(r[1]); sales30 = 0; }
      if ((r = f.match(/(\d+) дн\.: отмен (\d+) из (\d+)/))) { cancN = +r[2]; cancM = +r[3]; }
    }
    const price = +it['цена_brl'] || +s.price || 0;
    const over = cost30 != null ? Math.max(0, cost30 - ACOS_NORM / 100 * sales30) : 0;
    const cancLoss = cancN ? cancN * price : 0;
    const acos7 = a7 && +a7.cost > 0 ? (+a7.sales > 0 ? a7.cost / a7.sales * 100 : Infinity) : null;
    const acos30 = cost30 > 0 ? (sales30 > 0 ? cost30 / sales30 * 100 : Infinity) : null;
    const main = ps.slice().sort((x, y) => (SEV_RANK[y['серьёзность']] || 0) - (SEV_RANK[x['серьёзность']] || 0) || PR_KIND.findIndex((k) => k[0].test(x['тип'])) - PR_KIND.findIndex((k) => k[0].test(y['тип'])))[0];
    const kind = main ? (PR_KIND.find((k) => k[0].test(main['тип'])) || [null, main['тип']]) : null;
    const act = (main && prText(main['действие'])) || PR_NO_ACT;
    const ads = ps.some((p) => /^реклама/i.test(String(p['тип'] || '')));
    return { it, code, noK, m, ps, over, cancLoss, cancPct: cancM ? cancN / cancM * 100 : null, acos7, acos30, main, kind, act, ads, fix: prFixIds(ps, it.mlb), loss: over + cancLoss, shopCr };
  }
  function renderProblems(pr) {
    const box = $('ml-problems');
    const d = pr?.data;
    const items = Array.isArray(d?.items) ? d.items : Array.isArray(d) ? d : null;
    $('ml-pr-span').textContent = d?.generated_at ? '— обновлено ' + plus7(d.generated_at) : '';
    if (!items) { box.innerHTML = '<p class="ml-muted">Данные готовятся. Таблица появится, когда будет готов отчёт по проблемному товару.</p>'; return; }
    const bad = items.filter((it) => Array.isArray(it?.problems) && it.problems.length);
    if (!bad.length) { box.innerHTML = '<p class="ml-muted">Проблемных товаров нет.</p>'; return; }
    const skuByMlb = {}; for (const s of page?.sku || []) if (s?.mlb) skuByMlb[s.mlb] = s;
    const shopCr = has(d.shop_conversion_30d_pct) ? +d.shop_conversion_30d_pct : null;
    const rows = bad.map((it) => probRow(it, skuByMlb, shopCr))
      .sort((x, y) => y.loss - x.loss || (SEV_RANK[y.main?.['серьёзность']] || 0) - (SEV_RANK[x.main?.['серьёзность']] || 0));
    // K11/K12 — несколько объявлений под одним кодом: подписываем вариант (слова названия, которых нет у «соседей»)
    const byCode = {}; for (const r of rows) (byCode[r.code] ||= []).push(r);
    for (const g of Object.values(byCode)) {
      if (g.length < 2) continue;
      const toks = g.map((r) => String(r.it['название'] || '').split(/\s+/).filter(Boolean));
      const common = new Set(toks[0].filter((w) => toks.every((t) => t.includes(w))));
      g.forEach((r, j) => { r.variant = toks[j].filter((w) => !common.has(w)).join(' '); });
    }
    const overSum = rows.reduce((t, r) => t + r.over, 0), cancSum = rows.reduce((t, r) => t + r.cancLoss, 0);
    const tiles = [
      ['Товаров с проблемами', `${d.count_with_problems ?? bad.length} из ${d.count_items ?? items.length}`, ''],
      [`Переплата сверх цели ACOS ${ACOS_NORM}%`, fmt.brl(overSum), 'за 30 дн.'],
      ['Потеряно на отменах', fmt.brl(cancSum), 'отмены × цена, за 60 дн.'],
    ].map(([k, v, sub]) => `<div class="ml-card"><div class="k">${esc(k)}</div><div class="v${/R\$/.test(v) && (overSum || cancSum) ? ' ml-neg' : ''}">${esc(v)}</div>${sub ? `<div class="ml-ks ml-muted">${esc(sub)}</div>` : ''}</div>`).join('');
    const cell = (v, bad, txt) => `<td class="${v == null ? 'ml-muted' : bad ? 'ml-pr-bad' : 'ml-pr-ok'}">${esc(txt)}</td>`;
    const acosTxt = (v) => v == null ? '—' : v === Infinity ? 'нет продаж' : fmt.pct(v);
    const body = rows.map((r, i) => {
      const it = r.it, m = r.m, cr = has(m['конверсия_pct']) ? +m['конверсия_pct'] : null, stock = it['остаток'];
      const sevCl = (SEV[r.main?.['серьёзность']] || [])[1] || 'ml-muted';
      const name = String(it['название'] || it.mlb);
      const det = r.ps.map((p) => { const [lb, cl] = SEV[p['серьёзность']] || [p['серьёзность'] || '—', 'ml-muted']; return `<li><b class="${cl}">${esc(lb)}</b> · ${esc(p['тип'])}<div><span class="ml-muted">Факт:</span> ${esc(p['факт'])}</div><div><span class="ml-muted">Что делать:</span> ${esc(prText(p['действие']) || prText(p['как_исправить']) || PR_NO_ACT)}</div>${p['действие_почему'] ? `<div><span class="ml-muted">Почему и что даст:</span> ${esc(svcNote(p['действие_почему']))}</div>` : ''}</li>`; }).join('');
      const btns = (r.fix.length ? `<button type="button" class="ml-aa-go" data-pr-fix="${i}" title="${esc(r.fix.join(', '))}">Исправить${r.fix.length > 1 ? ' (' + r.fix.length + ')' : ''}</button>` : '')
        + (r.ads ? `<button type="button" class="ml-aa-go" data-pr-ads="${i}">Применить</button>` : '')
        + `<button type="button" class="ml-aa-q" data-pr-why="${i}" aria-label="Почему и что даст">?</button>`;
      return `<tr class="ml-pr-row" data-i="${i}" tabindex="0" aria-expanded="false"><td title="${esc(it.mlb)}"><b>${esc(r.noK ? 'без K' : r.code)}</b><div class="ml-pr-sub">${r.variant ? esc(r.variant) + ' · ' : ''}${esc(r.noK || (byCode[r.code].length > 1) ? it.mlb : '')}</div></td><td class="t" title="${esc(name)}">${esc(name)}</td>`
        + cell(stock, !(+stock > 0), fmt.int(stock))
        + `<td>${esc(fmt.int(m['визиты']))}</td><td>${esc(fmt.int(m['оплачено']))}</td>`
        + cell(cr, shopCr != null && cr < shopCr, cr == null ? '—' : fmt.pct(cr))
        + cell(r.acos7, r.acos7 > ACOS_NORM, acosTxt(r.acos7)) + cell(r.acos30, r.acos30 > ACOS_NORM, acosTxt(r.acos30))
        + cell(r.cancPct, r.cancPct > CANCEL_NORM, r.cancPct == null ? '—' : fmt.pct(r.cancPct))
        + `<td class="${r.loss ? 'ml-neg' : 'ml-muted'}">${r.loss ? esc(fmt.brl(r.loss)) : '—'}</td>`
        + `<td class="t"><span class="ml-pr-dot ${sevCl}" aria-hidden="true">●</span> ${esc(r.kind?.[1] || '—')}</td><td class="ml-pr-actc"><div class="ml-pr-act" title="${esc(r.act)}">${esc(r.act)}</div><div class="ml-pr-btns">${btns}</div></td></tr>`
        + `<tr class="ml-pr-det" hidden><td colspan="12"><ul>${det}</ul></td></tr>`;
    }).join('');
    box.innerHTML = `<div class="ml-kpi ml-pr-kpi">${tiles}</div>`
      + `<p class="ml-small ml-muted">Нажмите на строку — откроются факты и что делать. Красное — хуже нормы (конверсия магазина ${shopCr != null ? fmt.pct(shopCr) : '—'}, ACOS ≤ ${ACOS_NORM}% — общая цель магазина, своя точка безубыточности у каждого товара по его марже, отмены ≤ ${CANCEL_NORM}%), зелёное — в норме.</p>`
      + `<div class="ml-scroll"><table class="ml-table ml-pr-table"><thead><tr><th>Код</th><th>Товар</th><th>Остаток</th><th>Визиты 30 дн.</th><th>Заказы 30 дн.</th><th>Конверсия</th><th>ACOS 7 дн.</th><th>ACOS 30 дн.</th><th>Отмены</th><th>Потери</th><th>Главная проблема</th><th>Действие</th></tr></thead><tbody>${body}</tbody></table></div>`
      + ((d.notes || []).map(plain).filter(Boolean).length ? '<ul class="ml-notelist ml-muted">' + d.notes.map(plain).filter(Boolean).map((n) => `<li>${esc(n)}</li>`).join('') + '</ul>' : '');
    const toggle = (tr) => { const det = tr.nextElementSibling, open = det.hidden; det.hidden = !open; tr.setAttribute('aria-expanded', String(open)); tr.classList.toggle('open', open); };
    box.querySelectorAll('.ml-pr-row').forEach((tr) => {
      tr.addEventListener('click', (e) => { if (!e.target.closest('button')) toggle(tr); });
      tr.addEventListener('keydown', (e) => { if (e.target.closest('button')) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(tr); } });
    });
    box.querySelectorAll('[data-pr-fix],[data-pr-ads],[data-pr-why]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = rows[+(b.dataset.prFix ?? b.dataset.prAds ?? b.dataset.prWhy)]; if (r) prAction(b, r);
    }));
  }
  // #168: каждое нажатие — в журнал /ml (email берёт сервер); в ML ничего не отправляется.
  function prLog(button, r, to) {
    authJson('/api/ml/journal/click', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ button, item: `${r.noK ? '' : r.code + ' '}${r.it.mlb}`.slice(0, 120), to: String(to).slice(0, 200) }) }).catch(() => {});
  }
  function prAction(b, r) {
    if (b.dataset.prFix != null) {
      prLog('Исправить', r, 'Ошибки карточек: ' + r.fix.join(', '));
      document.querySelectorAll('.ml-cf-hl').forEach((el) => el.classList.remove('ml-cf-hl'));
      let els = r.fix.map((id) => document.querySelector(`#ml-pr-cf [data-cf="${CSS.escape(id)}"]`)).filter(Boolean);
      if (!els.length) {
        history.replaceState(null, '', '#notes'); showTab();
        els = r.fix.map((id) => document.querySelector(`#ml-cf [data-cf="${CSS.escape(id)}"]`)).filter(Boolean);
      }
      els.forEach((el) => el.classList.add('ml-cf-hl'));
      if (els[0]) els[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (b.dataset.prAds != null) {
      prLog('Применить', r, 'Реклама');
      history.replaceState(null, '', '#ads'); showTab(); scrollTo({ top: 0 });
    } else {
      prLog('?', r, 'обоснование');
      const d = adsDlg(), p = r.main || {};
      d.innerHTML = `<form method="dialog"><h3>${esc(r.noK ? r.it.mlb : r.code)}: ${esc(r.kind?.[1] || p['тип'] || '—')}</h3><dl>`
        + dRow('Действие', dTxt(r.act)) + dRow('Почему и что даст', dTxt(prText(p['действие_почему']) || PR_NO_ACT)) + dRow('Факт', dTxt(prText(p['факт'])))
        + (r.fix.length ? dRow('Записи в «Ошибках карточек»', dTxt(String(r.fix.length) + ' — кнопка «Исправить» подсветит их')) : '')
        + `</dl><div class="ml-aa-dbtns"><button value="close" class="ml-aa-go">Понятно</button></div></form>`;
      d.showModal();
    }
  }
  async function loadProblems() {
    try { const r = await fetch('/api/ml/problem-items', { cache: 'no-store', credentials: 'same-origin' }); renderProblems(await r.json()); }
    catch { renderProblems(null); }
  }

  function renderAlert() {
    const st = page?.last_run?.status;
    const el = $('ml-alert');
    if (typeof st === 'string' && /^STOP/i.test(st.trim())) {
      el.hidden = false;
      el.innerHTML = `<b>Данные не обновились.</b> ${esc(st)}${page.last_run.date_to ? ` <span class="ml-muted">(последний прогон: ${esc(page.last_run.date_from || '')}–${esc(page.last_run.date_to)})</span>` : ''}`;
      return;
    }
    // P0 владельца 27.11: сборщик стоял 24–26.11, а «По дням» молча считал 23.11 сегодняшним. Последний день старше вчерашнего (Бразилия) — плашка.
    const days = Array.isArray(page?.days) ? page.days : [];
    const last = String(days.length ? days[days.length - 1]?.date || '' : page?.history_to || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(last) && last < addDays(todayBR(), -1)) {
      el.hidden = false;
      el.innerHTML = `<b>Данные от ${esc(dm(last))} — сборщик не обновлял.</b> Дни ${esc(dm(addDays(last, 1)))}–${esc(dm(todayBR()))} ещё не собраны${page.generated_at ? ` <span class="ml-muted">(последний сбор: ${esc(plus7(page.generated_at))})</span>` : ''}`;
    } else el.hidden = true;
  }

  function renderPeriod() {
    const sel = $('ml-period'); if (sel && sel.value !== range.mode) sel.value = range.mode;
    const box = $('ml-custom'); const fI = $('ml-from'); const tI = $('ml-to');
    if (box) box.hidden = range.mode !== 'custom';
    if (fI && tI && M.minD) {
      for (const i of [fI, tI]) { i.min = M.minD; i.max = M.maxD; }
      if (document.activeElement !== fI) fI.value = M.start; if (document.activeElement !== tI) tI.value = M.end;
    }
    const { cur, partial } = M;
    const parts = [];
    if (cur.length) parts.push(cur.length === 1 ? dm(cur[0].date) : `${dm(cur[0].date)}–${dm(cur[cur.length - 1].date)}`);
    if (cur.length < period) parts.push(`данных за ${cur.length} из ${period} дн.`);
    if (!M.prevFull) parts.push('сравнения нет — прошлый период неполный');
    // «Сегодня» есть только в почасовых «Заказах»; остальные разделы — последний полный день, так и пишем
    if (range.mode === 'today') parts.push('сегодня — в «Заказах», ниже — последний полный день');
    $('ml-range').textContent = parts.join(' · ');
  }

  // ---- Блок «как в кабинете WB» (образец 08.11): Заказы | Выкупы | Приход и расход ----
  // Почасовые — page.orders_hourly (orders_hourly.py Лукаса, время Бразилии); пока его нет — итоги дня из page.days.
  const WB_TABS = {
    orders: { name: 'Заказы', h: ['orders', 'orders_brl'], d: ['units', 'revenue_brl'], labels: ['Количество', 'Сумма'] },
    buyouts: { name: 'Выкупы', h: ['buyouts', 'buyouts_brl'], d: ['orders_paid', null], labels: ['Количество', 'Сумма'] },
    money: { name: 'Приход и расход', h: [null, 'orders_brl'], d: [null, 'revenue_brl'], labels: ['Приход', 'Расход'] },
  };
  // Период блока (09.11: «Поставил за неделю, а показывает за сегодня»): цифры — сумма за весь период по датам Бразилии.
  const WB_RANGES = {
    today: { n: 1, off: 0, name: 'Сегодня', aria: 'сегодня' },
    yest: { n: 1, off: 1, name: 'Вчера', aria: 'вчера' },
    week: { n: 7, off: 0, name: 'Неделя (7 дн.)', aria: 'за 7 дней' },
    month: { n: 30, off: 0, name: 'Месяц (30 дн.)', aria: 'за 30 дней' },
  };
  let wbTab = 'orders'; let wbRange = 'yest'; let wbBusy = false; let wbMsg = '';
  try { const s = JSON.parse(localStorage.getItem('ml-wb') || '{}'); if (WB_TABS[s.m]) wbTab = s.m; if (Object.hasOwn(WB_RANGES, s.r) || s.r === 'custom') wbRange = s.r; } catch { /* default */ }
  // Ревизор #168 (must-have п.8): верхний фильтр периода переключает и «Заказы»; свой селектор блока остаётся (напр. «Сегодня»).
  const WB_BY_MODE = { today: 'today', yesterday: 'yest', week: 'week', month: 'month', custom: 'custom' };
  function wbSync() { wbRange = WB_BY_MODE[range.mode] || 'yest'; try { localStorage.setItem('ml-wb', JSON.stringify({ m: wbTab, r: wbRange })); } catch { /* ignore */ } }
  // «Произвольный» — окно страницы (M.start…M.end); без данных — «Вчера».
  function wbR() {
    if (wbRange !== 'custom') return WB_RANGES[wbRange] || WB_RANGES.yest;
    if (range.mode !== 'custom' || !M?.end) return WB_RANGES.yest;
    return { n: period, off: Math.max(0, ddiff(M.end, todayBR())), name: 'Произвольный', aria: 'за выбранный период' };
  }
  // Время только Бразилии (09.11): «12:41 BRT» — UTC−3, не зависит от часов браузера.
  const hhmm = (iso) => {
    const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
    const f = (h) => { const x = new Date(d.getTime() + h * 3600000); return String(x.getUTCHours()).padStart(2, '0') + ':' + String(x.getUTCMinutes()).padStart(2, '0'); };
    return `${f(-3)} BRT`;
  };
  // Время с датой, если это не сегодня по Бразилии: иначе «03:52» вчерашнего выглядит позже «следующего обновления» (баг 10.11).
  const whenBrt = (iso) => {
    const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
    const day = new Date(d.getTime() + BR_OFFSET_H * 3600_000).toISOString().slice(0, 10);
    return day === todayBR() ? hhmm(iso) : `${day.slice(8, 10)}.${day.slice(5, 7)} ${hhmm(iso)}`;
  };
  const wnum = (v) => (has(v) ? Number(v) : null);
  const dayRow = (date) => (page?.days || []).find((r) => r.date === date) || null;
  const spend = (r) => (r && (has(r.ads_cost_brl) || has(r.fee_brl)) ? Number(r.ads_cost_brl || 0) + Number(r.fee_brl || 0) : null);

  function wbHourly() {
    const oh = page?.orders_hourly;
    return oh && oh.today && Array.isArray(oh.today.hours) && oh.today.date === todayBR() ? oh : null;
  }
  // Почасовые есть, но собраны в прошлый день BRT (сбор отстал): не прячем их, рисуем по настоящим датам.
  function wbStale() {
    const oh = page?.orders_hourly;
    return oh && oh.today && Array.isArray(oh.today.hours) && oh.today.date && oh.today.date < todayBR() ? oh : null;
  }
  // Значение метрики i за дату BRT: сегодня — итог почасовых, дни из orders_hourly.week/yesterday, иначе дневной отчёт.
  // Выкупы есть только в почасовых (7 дн.) — вне их честно null (orders_paid — оплаченные заказы, не выкупы).
  function wbDay(oh, date, i) {
    const t = WB_TABS[wbTab]; const today = todayBR(); const r = dayRow(date);
    const src = oh ? (date === today ? oh.today.total : (oh.week || []).find((x) => x.date === date) || (date === addDays(today, -1) ? oh.yesterday?.total : null)) : null;
    if (wbTab === 'money') return i ? spend(r) : (src ? wnum(src.orders_brl) : wnum(r?.revenue_brl));
    if (src) return wnum(src[t.h[i]]);
    if (wbTab === 'buyouts') return null;
    const v = t.d[i] && r ? wnum(r[t.d[i]]) : null;
    return v === null && r && date === today && wbTab === 'orders' ? 0 : v;
  }
  // Сумма за n дней, заканчивая датой end (включительно); got — сколько дней с данными
  function wbSum(oh, end, n, i, lastOverride) {
    let v = 0; let got = 0;
    for (let k = 0; k < n; k++) {
      const x = k === 0 && lastOverride !== undefined ? lastOverride : wbDay(oh, addDays(end, -k), i);
      if (has(x)) { v += Number(x); got++; }
    }
    return { v: got ? v : null, got };
  }
  function wbDiff(cur, prev, money, label, lowerIsGood) {
    if (!has(cur) || !has(prev)) return `<div class="ml-wb-diff"><span class="ml-wb-arr">·</span> — <span class="ml-muted">${label}</span></div>`;
    const d = cur - prev; const good = lowerIsGood ? d < 0 : d > 0;
    const cls = d ? (good ? 'ml-wb-up' : 'ml-wb-down') : '';
    const txt = (d > 0 ? '+' : d < 0 ? '−' : '') + (money ? nf0.format(Math.abs(d)) + ' R$' : nf0.format(Math.abs(d)));
    return `<div class="ml-wb-diff ${cls}"><span class="ml-wb-arr">${d > 0 ? '↑' : d < 0 ? '↓' : '='}</span> <b>${esc(txt)}</b> <span class="ml-muted">${label}</span></div>`;
  }
  // линейный график: series = [{name, cls, dash, pts:[число|null]}], подписи X, ось справа
  function wbLines(xl, series, axisUnit, scale) {
    const w = mq.matches ? 420 : 1000; const h = mq.matches ? 180 : 220; const pl = 6; const pr = 34; const pt = 10; const pb = 22;
    // мелкие суммы — в R$ без «0,08 тыс.»; тысячи — только когда значения ≥ 10 000
    const raw = Math.max(0, ...series.flatMap((s) => s.pts).filter(has));
    if (scale > 1 && raw < 10000) { scale = 1; axisUnit = 'R$'; }
    const all = series.flatMap((s) => s.pts).filter(has).map((v) => v / scale);
    const max = niceMax(Math.max(0, ...all)) || 1;
    const x = (i) => pl + (w - pl - pr) * (xl.length > 1 ? i / (xl.length - 1) : 0.5);
    const y = (v) => pt + (h - pt - pb) * (1 - v / max);
    let s = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="график">`;
    for (const f of [0, 0.25, 0.5, 0.75, 1]) s += `<line class="ml-wb-grid" x1="${pl}" x2="${w - pr}" y1="${y(max * f)}" y2="${y(max * f)}"/><text x="${w - 2}" y="${y(max * f) + 4}" text-anchor="end">${esc(nf2.format(max * f).replace(/([,.]\d*?)0+$/, '$1').replace(/[,.]$/, ''))}</text>`;
    const step = Math.max(1, Math.ceil(xl.length / (mq.matches ? 8 : 24)));
    xl.forEach((l, i) => { if (!(i % step)) s += `<text x="${x(i)}" y="${h - 5}" text-anchor="${i === 0 ? 'start' : 'middle'}">${esc(l)}</text>`; });
    for (const se of series) {
      let d = ''; let pen = false;
      se.pts.forEach((v, i) => { if (!has(v)) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v / scale).toFixed(1)}`; pen = true; });
      if (d) s += `<path class="ml-wb-line ${se.cls}" d="${d}"${se.dash ? ' stroke-dasharray="5 4"' : ''}><title>${esc(se.name)}</title></path>`;
    }
    s += '</svg>';
    const legend = series.map((se) => `<span class="ml-wb-leg ${se.cls}${se.pts.some(has) ? '' : ' ml-wb-off'}"><i></i>${esc(se.name)}${se.pts.some(has) ? '' : ' — нет данных'}</span>`).join('');
    return s + `<div class="ml-wb-legrow"><div>${legend}</div><span class="ml-muted ml-small">${esc(axisUnit)}</span></div>`;
  }
  function renderWb() {
    const box = $('ml-wb'); if (!box || !page) return;
    const oh = wbHourly(); const t = WB_TABS[wbTab]; const R = wbR(); const stale = oh ? null : wbStale();
    if (wbRange === 'custom' && R === WB_RANGES.yest) wbRange = 'yest';
    const money = wbTab === 'money'; const today = todayBR();
    const end = addDays(today, -R.off); const from = addDays(end, 1 - R.n);
    const notes = [];
    let metric;
    {
      metric = (i) => {
        const isBrl = money || i === 1; const lower = money && i === 1;
        const cur = wbSum(oh, end, R.n, i);
        if (cur.got < R.n && has(cur.v)) notes.push(`${t.labels[i]}: данные за ${cur.got} из ${R.n} дн.`);
        let diffs;
        if (wbRange === 'today') {
          // 12.11 (владелец): сегодня до текущего часа — к тому же часу вчера и неделю назад (to_same_time сборщика)
          const same = (o) => (o?.to_same_time && !(money && i) ? wnum(o.to_same_time[money ? 'orders_brl' : t.h[i]]) : null);
          diffs = wbDiff(cur.v, same(oh?.yesterday), isBrl, 'к вчера на тот же час', lower)
            + wbDiff(cur.v, same(oh?.week_ago), isBrl, 'к неделе назад на тот же час', lower);
        } else if (wbRange === 'yest') {
          diffs = wbDiff(cur.v, wbSum(oh, addDays(end, -1), 1, i).v, isBrl, 'к позавчера', lower)
            + wbDiff(cur.v, wbSum(oh, addDays(end, -7), 1, i).v, isBrl, 'к тому же дню недели', lower);
        } else {
          // прошлое окно той же длины; сегодня неполный — его аналог неделю назад берём «на тот же час», если есть
          const same = R.n === 7 && R.off === 0 && oh && oh.week_ago?.to_same_time ? (money ? (i ? undefined : wnum(oh.week_ago.to_same_time.orders_brl)) : wnum(oh.week_ago.to_same_time[t.h[i]])) : undefined;
          const prev = wbSum(oh, addDays(end, -R.n), R.n, i, same);
          diffs = wbDiff(prev.got === R.n ? cur.v : null, prev.v, isBrl, `к пред. ${R.n} дн.`, lower);
        }
        return [cur.v, diffs];
      };
    }
    const nums = [0, 1].map((i) => {
      const [v, diffs] = metric(i); const unit = money || i === 1 ? ' R$' : '';
      return `<div class="ml-wb-num"><span class="ml-wb-lbl">${esc(t.labels[i])}</span><b>${esc(has(v) ? nf0.format(v) + unit : '—')}</b>${diffs}</div>`;
    }).join('');
    let chart;
    const key = t.h[1];
    const hrs = (o) => (o && Array.isArray(o.hours) ? Array.from({ length: 24 }, (_, i) => wnum(o.hours.find((r) => r.h === i)?.[key])) : Array(24).fill(null));
    const hx = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
    if (wbRange === 'today' && oh) {
      // по часам с 00 до текущего часа BRT; вчера и неделю назад — целиком для сравнения
      const ch = Number.isInteger(oh.current_hour) ? oh.current_hour : new Date(Date.now() + BR_OFFSET_H * 3600_000).getUTCHours();
      const pts = hrs(oh.today).map((v, i) => (i <= ch ? (v ?? 0) : null));
      chart = wbLines(hx, [
        { name: (money ? 'Приход сегодня, ' : 'Сегодня, ') + dm(today), cls: 'ml-wb-s0', pts },
        { name: 'Вчера, ' + dm(oh.yesterday?.date || addDays(today, -1)), cls: 'ml-wb-s1', pts: hrs(oh.yesterday) },
        { name: 'Неделю назад, ' + dm(oh.week_ago?.date || addDays(today, -7)), cls: 'ml-wb-s2', dash: true, pts: hrs(oh.week_ago) },
      ], 'Тыс. R$', 1000);
      if (money) chart += '<p class="ml-wb-note ml-muted ml-small">По часам — приход (сумма заказов). Расход (реклама + комиссия) считается за полный день — сегодня его ещё нет.</p>';
    } else if (wbRange === 'yest' && !money && (stale?.today?.date === end || oh?.yesterday?.date === end)) {
      // как в «Сегодня»: вчера, позавчера и тот же день неделю назад — по часам из того, что есть (сбор свежий или отстал на день)
      const byDate = (d) => [stale?.today, stale?.yesterday, stale?.week_ago, oh?.today, oh?.yesterday, oh?.week_ago, oh?.day_before, oh?.week_ago_prev].find((o) => o?.date === d && Array.isArray(o.hours));
      const d1 = addDays(end, -1); const d7 = addDays(end, -7);
      chart = wbLines(hx, [
        { name: 'Вчера, ' + dm(end), cls: 'ml-wb-s0', pts: hrs(byDate(end)) },
        { name: 'Позавчера, ' + dm(d1), cls: 'ml-wb-s1', pts: hrs(byDate(d1)) },
        { name: 'Неделю назад, ' + dm(d7), cls: 'ml-wb-s2', dash: true, pts: hrs(byDate(d7)) },
      ], 'Тыс. R$', 1000);
      if (stale) chart += `<p class="ml-wb-note ml-muted ml-small">По часам — данные на ${esc(whenBrt(stale.generated_at) || '—')}.</p>`;
    } else {
      const dates = Array.from({ length: Math.max(R.n, 2) }, (_, k) => addDays(end, k + 1 - Math.max(R.n, 2)));
      const series = money
        ? [{ name: 'Приход', cls: 'ml-wb-s0', pts: dates.map((d) => wbDay(oh, d, 0)) }, { name: 'Расход (реклама + комиссия)', cls: 'ml-wb-s1', pts: dates.map((d) => wbDay(oh, d, 1)) }]
        : [{ name: t.name + ', сумма по дням', cls: 'ml-wb-s0', pts: dates.map((d) => wbDay(oh, d, 1)) }];
      chart = wbLines(dates.map((d) => (d === today ? 'сегодня' : dm(d))), series, 'Тыс. R$', 1000);
    }
    const at = [oh && oh.generated_at, page.generated_at].filter(Boolean).sort().pop();
    const tabs = Object.entries(WB_TABS).map(([k, v]) => `<button type="button" class="ml-wb-tab" data-wb-m="${k}" aria-pressed="${wbTab === k}">${esc(v.name)}</button>`).join('');
    const foot = `Период ${esc(R.n === 1 ? dm(end) : dm(from) + '–' + dm(end))} по Бразилии${end === today ? ` · сегодня — день идёт, данные на ${esc(whenBrt(at) || '—')}` : ''}${notes.length ? ' · ' + esc(notes.join(' · ')) : ''}`;
    box.setAttribute('aria-label', `${t.name} ${R.aria}`);
    box.innerHTML = `<div class="ml-wb-head"><div class="ml-wb-tabs" role="group" aria-label="Метрика">${tabs}</div>`
      + `<div class="ml-wb-tools"><span class="ml-muted ml-small">Обновлено ${esc(whenBrt(at) || '—')}</span><button type="button" class="ml-wb-refresh" data-wb-refresh title="Обновить" aria-label="Обновить"${wbBusy ? ' disabled' : ''}>${wbBusy ? 'Обновляю…' : '⟳'}</button>${wbMsg ? `<span class="ml-small ml-wb-msg" role="status">${esc(wbMsg)}</span>` : (page?.orders_hourly?.run_status?.ok === false && page.orders_hourly.run_status.line ? `<span class="ml-small ml-wb-msg" role="status">${esc(page.orders_hourly.run_status.line)}</span>` : '')}`
      + `</div></div>`
      + `<div class="ml-wb-nums">${nums}</div>`
      + `<div class="ml-wb-chart">${chart}</div>`
      + `<p class="ml-wb-foot ml-muted ml-small">${foot}</p>`
      + (wbTab === 'orders' ? '<p class="ml-wb-foot ml-muted ml-small">Здесь — все поступившие заказы, включая отменённые; в «По дням» — оплаченные, поэтому там цифры меньше.</p>' : '');
  }
  function wbClick(e) {
    const t = e.target.closest?.('[data-wb-m],[data-wb-refresh]');
    if (!t) return;
    if (t.dataset.wbM) { wbTab = t.dataset.wbM; try { localStorage.setItem('ml-wb', JSON.stringify({ m: wbTab, r: wbRange })); } catch { /* ignore */ } renderWb(); } else refreshWb();
  }
  // ⟳ → POST /api/ml/refresh (refresh.sh Лукаса: ≤10 GET, кулдаун 15 мин, потолок 900 GET/сутки). Без автоповторов.
  async function refreshWb() {
    if (wbBusy) return;
    wbBusy = true; wbMsg = ''; renderWb();
    let j = {};
    try { j = await (await fetch('/api/ml/refresh', { method: 'POST', cache: 'no-store', credentials: 'same-origin' })).json(); } catch { j = { ok: false, reason: 'network' }; }
    wbBusy = false;
    const at = (s) => hhmm(new Date(Date.now() + s * 1000).toISOString());
    const nextDay = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return hhmm(d.toISOString()); };
    if (j.ok) { wbMsg = ''; await load(); return; }
    // Неудача: честно «Не обновилось: …»; время «Обновлено» остаётся временем последних реальных данных (с датой, если не сегодня).
    wbMsg = 'Не обновилось: ' + (j.reason === 'cooldown' ? `обновлять можно раз в 15 минут (считая и неудачные попытки) — повторить в ${at(Number(j.retry_in_s) || 900)}`
      : j.reason === 'busy' ? 'обновление уже идёт — попробуйте через минуту'
      : j.reason === 'budget' ? `суточный лимит запросов к Mercado Livre исчерпан — повторить в ${nextDay()}`
      : j.reason === 'no_get_day' ? `сегодня запросы к Mercado Livre выключены — повторить в ${nextDay()}`
      : j.reason === 'network' ? 'нет связи с сервером'
      : j.reason === 'timeout' ? 'Mercado Livre не ответил вовремя'
      : 'сбор заказов завершился ошибкой — повтор только вручную, не раньше чем через 15 минут');
    if (j.ok === false && !j.reason) await load(); // отчёт мог частично пересобраться — показываем фактическое время данных
    renderWb();
  }

  // ---- Заказы: лента заказов (08.11). Данные покупателя не показываем. ----
  const FEED_ST = { paid: 'ok', confirmed: 'ok', cancelled: 'bad', returned: 'bad', mediation: 'bad' };
  function brtTime(at) { // at — время Бразилии (BRT, UTC−3) «YYYY-MM-DDTHH:MM»; показываем только его (09.11)
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(at || '');
    return m ? `${m[3]}.${m[2]} ${m[4]}:${m[5]}` : null;
  }
  // Битое фото → заглушка 📦 (inline onerror запрещён CSP script-src 'self').
  document.addEventListener('error', (e) => {
    const el = e.target;
    if (!el?.matches?.('.ml-feed-row img, img.ml-thumb')) return;
    const ph = document.createElement('span');
    ph.className = el.classList.contains('ml-thumb') ? 'ml-thumb ml-thumb-ph' : 'ml-feed-ph'; ph.setAttribute('aria-hidden', 'true'); ph.textContent = '📦';
    el.replaceWith(ph);
  }, true);
  function renderFeed() {
    const box = $('ml-feed'); if (!box) return;
    const feed = Array.isArray(page?.orders_hourly?.feed) ? page.orders_hourly.feed : [];
    if (!feed.length) { box.innerHTML = '<p class="ml-muted">Лента готовится — заказы появятся после следующего прогона сбора.</p>'; return; }
    box.innerHTML = `<ul class="ml-feed-list">${feed.map((o) => {
      const t = brtTime(o.at);
      const sku = String(o.sku || '');
      const k = /K-?\d+/i.exec(sku);
      const img = /^https:\/\//.test(o.thumb || '') ? `<img src="${esc(o.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` :'<span class="ml-feed-ph" aria-hidden="true">📦</span>';
      const st = FEED_ST[o.status_raw] || '';
      return `<li class="ml-feed-row">${img}<div class="ml-feed-body">`
        + `<div class="ml-feed-top"><span class="ml-feed-time">${t ? `${esc(t)} <small>BRT</small>` : '—'}</span>`
        + `<span class="ml-feed-st${st ? ' ml-feed-st--' + st : ''}">${esc(o.status || o.status_raw || '—')}</span></div>`
        + `<div class="ml-feed-title" title="${esc(clMd(o.title || ''))}">${esc(o.title || o.mlb || '—')}</div>`
        + `<div class="ml-feed-meta">${k ? `<b>${esc(k[0].toUpperCase().replace('-', ''))}</b> · ` : ''}<span class="ml-feed-sku">${esc(sku || '—')}</span> · ${fmt.int(o.qty)} шт. · <b>${fmt.brl(o.brl)}</b></div>`
        + '</div></li>';
    }).join('')}</ul>`;
  }
  // Выкупы (T-ML-BUYFEED, 11.11): orders_hourly.buyfeed — получено покупателем, без возвратов, свежие сверху.
  // at — дата получения из shipments (BRT); нет точной даты — no_date_why (причина от сбора) или «нет данных», без подстановки даты заказа.
  function renderBuyFeed() {
    const box = $('ml-buyfeed'); if (!box) return;
    const feed = Array.isArray(page?.orders_hourly?.buyfeed) ? page.orders_hourly.buyfeed : null;
    if (!feed) { box.innerHTML = '<p class="ml-muted">Лента выкупов готовится — появится после следующего прогона сбора.</p>'; return; }
    if (!feed.length) { box.innerHTML = '<p class="ml-muted">Выкупов пока нет.</p>'; return; }
    box.innerHTML = `<ul class="ml-feed-list">${feed.map((o) => {
      const t = o.at_exact === false ? null : brtTime(o.at);
      const sku = String(o.sku || '');
      const k = /K-?\d+/i.exec(sku);
      const img = /^https:\/\//.test(o.thumb || '') ? `<img src="${esc(o.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="ml-feed-ph" aria-hidden="true">📦</span>';
      return `<li class="ml-feed-row">${img}<div class="ml-feed-body">`
        + `<div class="ml-feed-top"><span class="ml-feed-time">${t ? `${esc(t)} <small>BRT</small>` : (o.no_date_why ? `<span title="${esc(o.no_date_why)}">${esc(o.no_date_why)}</span>` : '<span title="дата получения ещё не пришла из ML">нет данных</span>')}</span>`
        + '<span class="ml-feed-st ml-feed-st--ok">выкуплен</span></div>'
        + `<div class="ml-feed-title" title="${esc(o.title || '')}">${esc(o.title || o.mlb || '—')}</div>`
        + `<div class="ml-feed-meta">${k ? `<b>${esc(k[0].toUpperCase().replace('-', ''))}</b> · ` : ''}<span class="ml-feed-sku">${esc(sku || '—')}</span> · ${fmt.int(o.qty)} шт. · <b>${fmt.brl(o.brl)}</b></div>`
        + '</div></li>';
    }).join('')}</ul>`;
  }

  // ---- Реклама: только чтение из ads_campaigns (без кнопок записи, без новых запросов к ML). ----
  let adsP = range.mode === 'month' ? 30 : 7;
  const AD_ST = { active: 'активна', paused: 'на паузе', idle: 'неактивна', hold: 'приостановлена' };
  const roas = (r) => (r && r.cost_brl > 0 && has(r.sales_brl) ? nf2.format(r.sales_brl / r.cost_brl) : '—');
  const kName = (n) => String(n || '').replace(/^k-?/i, 'K');
  const kNum = (n) => { const m = /(\d+)/.exec(n || ''); return m ? +m[1] : 999; };
  function renderAds() {
    const box = $('ml-ads'); if (!box) return;
    const ac = page?.ads_campaigns;
    const per = ac?.['period_' + adsP + 'd'];
    const seg = `<div class="ml-seg" role="group" aria-label="Период рекламы">${[7, 30].map((d) => `<button type="button" data-ads-p="${d}" aria-pressed="${d === adsP}">${d} дн.</button>`).join('')}</div>`;
    if (!per || !per.totals) { box.innerHTML = `<section class="ml-card"><h2>Реклама</h2>${seg}<p class="ml-muted">Данные по рекламе готовятся — появятся после следующего прогона сбора.</p></section>`; return; }
    const tot = (d) => { const t = ac['period_' + d + 'd']?.totals; return t ? `<div class="ml-card ml-ads-tot"><div class="ml-muted ml-small">Итого ${d} дн.</div><div>Расход <b>${fmt.brl0(t.cost_brl)}</b></div><div>Продажи с рекламы <b>${fmt.brl0(t.sales_brl)}</b></div><div>ACOS <b class="${t.acos_pct > 50 ? 'ml-neg' : ''}">${fmt.pct(t.acos_pct)}</b> · ROAS <b>${roas(t)}</b></div></div>` : ''; };
    const rows = (per.by_campaign || []).slice().sort((a, b) => kNum(a.name) - kNum(b.name));
    const bad = (r) => has(r.acos_pct) && r.acos_pct > 50;
    const body = rows.map((r) => `<tr${bad(r) ? ' class="ml-ads-bad"' : ''}><td>${esc(kName(r.name))}</td><td>${esc(AD_ST[r.status] || r.status || '—')}</td><td>${fmt.brl(r.daily_budget_brl)}</td><td>${r.daily_cap_brl == null ? '—' : fmt.brl(r.daily_cap_brl)}</td><td>${fmt.brl(r.cost_brl)}</td><td>${fmt.brl(r.sales_brl)}</td><td>${fmt.pct(r.acos_pct)}</td><td>${fmt.pct(r.acos_target)}</td><td>${roas(r)}</td><td>${fmt.int(r.clicks)}</td><td>${fmt.int(r.units)}</td></tr>`).join('');
    const t = per.totals;
    const table = `<div class="ml-scroll ml-desk"><table class="ml-table"><thead><tr><th>Кампания</th><th>Статус</th><th title="budget — настройка кампании, её меняет «Применить»">Бюджет в день: настройка</th><th title="daily_budget — суточный лимит, ML пересчитывает его сам">Суточный лимит ML</th><th>Расход</th><th>Продажи с рекламы</th><th${tipAttr('acos_pct')}>ACOS</th><th>Цель ACOS</th><th>ROAS</th><th>Клики</th><th>Продано, шт.</th></tr></thead><tbody>${body}</tbody>`
      + `<tfoot><tr><td>Итого</td><td></td><td>${fmt.brl(rows.reduce((s, r) => s + (r.daily_budget_brl || 0), 0))}</td><td>${fmt.brl(rows.reduce((s, r) => s + (r.daily_cap_brl || 0), 0))}</td><td>${fmt.brl(t.cost_brl)}</td><td>${fmt.brl(t.sales_brl)}</td><td>${fmt.pct(t.acos_pct)}</td><td></td><td>${roas(t)}</td><td>${fmt.int(t.clicks)}</td><td>${fmt.int(t.units)}</td></tr></tfoot></table></div>`;
    const cards = `<div class="ml-cards ml-phone ml-ads-cards">${rows.map((r) => `<div class="ml-ads-card${bad(r) ? ' ml-ads-bad' : ''}"><div class="ml-ads-ch"><b>${esc(kName(r.name))}</b><span class="ml-muted">${esc(AD_ST[r.status] || r.status || '—')} · настройка ${fmt.brl0(r.daily_budget_brl)}/день${r.daily_cap_brl == null ? '' : ` · суточный лимит ML ${fmt.brl0(r.daily_cap_brl)}`}</span></div>`
      + `<div class="ml-ads-cg"><span>Расход<b>${fmt.brl0(r.cost_brl)}</b></span><span>Продажи<b>${fmt.brl0(r.sales_brl)}</b></span><span>ACOS<b>${has(r.acos_pct) ? fmt.pct(r.acos_pct) : (r.cost_brl > 0 ? 'нет продаж' : '—')}</b></span><span>ROAS<b>${roas(r)}</b></span></div></div>`).join('')}</div>`;
    // «Вчера»/«Произвольный»: итог из дневных ads-метрик; по кампаниям за такой период данных нет — честная подпись, без подмены 7/30.
    const own = !M.adsExact && M.cur.length ? `<div class="ml-card ml-ads-tot ml-ads-own"><div class="ml-muted ml-small">Выбранный период (${esc(curLbl())}, ${esc(M.cur.length === 1 ? dm(M.start) : dm(M.start) + '–' + dm(M.end))}) — из дневных метрик</div><div>Расход <b>${fmt.brl0(M.t.ads_cost_brl)}</b></div><div>Продажи с рекламы <b>${fmt.brl0(M.t.ads_sales_brl)}</b></div><div>ACOS <b class="${M.t.acos_pct > 50 ? 'ml-neg' : ''}">${fmt.pct(M.t.acos_pct)}</b> · ROAS <b>${roas({ cost_brl: M.t.ads_cost_brl, sales_brl: M.t.ads_sales_brl })}</b></div></div>` : '';
    // Плашка — только когда период страницы и период таблицы кампаний не совпадают.
    const pgRange = M.cur.length ? (M.start === M.end ? dm(M.start) : dm(M.start) + '–' + dm(M.end)) : '';
    const tbRange = (per.date_from || '') === (per.date_to || '') ? dm(per.date_to || '') : dm(per.date_from || '') + '–' + dm(per.date_to || '');
    const same = M.cur.length && per.date_from === M.start && per.date_to === M.end;
    const note = !same && pgRange ? `<p class="ml-note ml-small">Общий период страницы — ${esc(curLbl())}, ${esc(pgRange)}. Таблица кампаний — за ${esc(tbRange)}.</p>` : '';
    box.innerHTML = `<div class="ml-ads-tots">${own}${tot(7)}${tot(30)}</div>`
      + adsActionsHtml(rows, per)
      + `<section class="ml-card"><div class="ml-ads-head"><h2>Кампании K1–K13</h2>${seg}</div>${note}`
      + `<p class="ml-muted ml-small">${esc(dm(per.date_from || '') || '')}–${esc(dm(per.date_to || '') || '')} (даты Бразилии) · обновлено ${esc(plus7(ac.generated_at))} · красным — ACOS выше 50% · только просмотр</p>${table}${cards}</section>`;
    // CSP запрещает inline style — ширину/позицию полоски ACOS ставим через CSSOM.
    box.querySelectorAll('.ml-aa-bar [data-w]').forEach((e) => { e.style.width = e.dataset.w + '%'; });
    box.querySelectorAll('.ml-aa-bar [data-l]').forEach((e) => { e.style.left = e.dataset.l + '%'; });
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-ads-p]'); if (!b) return;
    adsP = +b.dataset.adsP === 30 ? 30 : 7; renderAds();
  });

  // ---- Реклама → «Действия по кампаниям» (T-ML-ADS-ACTIONS, 11.11.2026): карточки с цифрами, «?» и «Применить».
  // Запись — только через /api/ml/ads/* (ads_write.py Лукаса): план → «было → стало» → подтверждение → применение.
  // Решение владельца 11.11: пауз нет — действия-паузы не показываем и кнопок для них не делаем.
  const ADS_BE = { K1: 43.8, K2: 47.2, K3: 35.5, K6: 29.8, K7: 29.3, K8: 41.9, K9: 44.9, K10: 41.9, K11: 24.0, K12: 30.9, K13: 41.0 }; // порог окупаемости ACOS, % (запасной, пока нет в API)
  let adsAct = null, adsWs = null, adsActErr = '', adsActLoading = false, adsBusy = false;
  const adsSt = {}; // id действия → { cls, text }
  const kKey = (n) => kName(n).toUpperCase();
  const isPause = (a) => a.type === 'item_status' || /pause/i.test(a.type || '') || a.field === 'status' || a.new === 'paused' || /-pause$/.test(a.id || '');
  const acosOf = (roasT) => (has(roasT) && roasT > 0 ? 100 / roasT : null);
  const n1 = (v) => (has(v) ? nf2.format(v) : '—');
  async function adsGet(url) {
    const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
    const j = await r.json().catch(() => null);
    if (!j) throw new Error('HTTP ' + r.status);
    return j;
  }
  async function adsPost(url) {
    const r = await fetch(url, { method: 'POST', cache: 'no-store', credentials: 'same-origin' });
    const j = await r.json().catch(() => null);
    return { status: r.status, body: j || { ok: false, error: 'HTTP ' + r.status } };
  }
  async function loadAdsActions() {
    if (adsActLoading) return;
    adsActLoading = true;
    try {
      const [a, s] = await Promise.all([adsGet('/api/ml/ads/actions'), adsGet('/api/ml/ads/write-status').catch(() => null)]);
      if (!Array.isArray(a.campaigns)) throw new Error(a.error || 'нет списка кампаний');
      adsAct = a; adsWs = s; adsActErr = '';
    } catch (err) { adsAct = adsAct || { campaigns: [] }; adsActErr = String(err.message || err); }
    adsActLoading = false;
    renderAds();
  }
  // «было → стало» в понятных единицах.
  function adsChange(a) {
    if (a.field === 'roas_target') {
      const o = acosOf(a.old), w = acosOf(a.new);
      return `цель ACOS <b>${fmt.pct(o)}</b> → <b>${fmt.pct(w)}</b> <span class="ml-muted">(ROAS ${n1(a.old)} → ${n1(a.new)})</span>`;
    }
    if (a.field === 'budget') return `бюджет <b>${fmt.brl0(a.old)}</b> → <b>${fmt.brl0(a.new)}</b> в день`;
    return `${esc(a.label || a.field || '')} <b>${esc(String(a.old ?? '—'))}</b> → <b>${esc(String(a.new ?? '—'))}</b>`;
  }
  function adsStep(a) {
    if (has(a.step)) return esc(String(a.step));
    if (a.field === 'roas_target') { const o = acosOf(a.old), w = acosOf(a.new); return has(o) && has(w) ? `${nf2.format(w - o)} п.п. ACOS` : '—'; }
    if (a.field === 'budget' && has(a.old) && has(a.new) && a.old > 0) return `${a.new > a.old ? '+' : ''}${fmt.brl0(a.new - a.old)} в день (${a.new > a.old ? '+' : ''}${Math.round((a.new / a.old - 1) * 100)}%)`;
    return '—';
  }
  // Ожидаемая прибыль: число или диапазон [min, max] за 7 дней (план Камилы).
  function adsProfit(v) {
    const sg = (x) => (x > 0 ? '+' : '') + fmt.brl0(x);
    if (Array.isArray(v) && v.length === 2 && has(v[0]) && has(v[1])) return v[0] === v[1] ? sg(v[0]) + ' за 7 дн' : `${sg(v[0])} … ${sg(v[1])} за 7 дн`;
    return has(v) && !Array.isArray(v) ? sg(v) : '—';
  }
  function adsMargin(a) {
    const p = [has(a.margin_after_fee_brl) ? fmt.brl0(a.margin_after_fee_brl) + '/шт' : '', has(a.margin_after_fee_pct) ? fmt.pct(a.margin_after_fee_pct) + ' цены' : ''].filter(Boolean);
    return p.length ? p.join(' · ') : '—';
  }
  // Запись в объявления (kind=item) открыта, только когда Лукас сверил путь: status.verified.item.
  function adsItemBlock(a) {
    if (a.kind !== 'item' || adsWs?.verified?.item === true) return null;
    const rs = [...(a.reasons || []), ...(adsWs?.reasons || [])].filter(Boolean);
    return rs.length ? rs : ['запись в объявления пока не сверена — применить можно только настройки кампании'];
  }
  function adsCampaignCard(r, acts, be, pc) {
    const k = kName(r.name);
    const acos = r.acos_pct;
    const v = !has(acos) ? (r.cost_brl > 0 && has(be) ? ['bad', 'выше порога'] : ['', 'нет ACOS']) : !has(be) ? ['', 'порог —'] : acos <= be ? ['ok', 'окупается'] : ['bad', 'выше порога'];
    const scale = Math.max(has(be) ? be * 1.6 : 60, has(acos) ? acos : 0, 1);
    const bar = has(acos) ? `<div class="ml-aa-bar" title="ACOS ${fmt.pct(acos)} · порог ${has(be) ? fmt.pct(be) : '—'}"><i class="${v[0]}" data-w="${Math.min(100, (acos / scale) * 100).toFixed(1)}"></i>${has(be) ? `<s data-l="${Math.min(100, (be / scale) * 100).toFixed(1)}"></s>` : ''}</div>` : '';
    const list = acts.length ? `<ul class="ml-aa-list">${acts.map((a) => {
      const st = adsSt[a.id];
      const ib = adsItemBlock(a);
      const can = a.can_plan !== false && a.can_apply === true && !ib && !adsBusy && canEdit('ads');
      const rs = ib || (!a.can_apply ? a.reasons || [] : []);
      const why = rs.length ? `<div class="ml-aa-why">${rs.map(esc).join(' · ')}</div>` : '';
      return `<li class="ml-aa-act"><div class="ml-aa-what">${esc(a.what || a.title || a.id)}</div><div class="ml-aa-chg">${adsChange(a)}</div>`
        + `<div class="ml-aa-btns"><button type="button" class="ml-aa-q" data-ads-why="${esc(a.id)}" aria-label="Почему и что даст">?</button>`
        + `<button type="button" class="ml-aa-go" data-ads-go="${esc(a.id)}"${can ? '' : ' disabled'}>Применить</button></div>`
        + (st ? `<div class="ml-aa-st ${st.cls}">${esc(st.text)}${st.href ? ` <a href="${esc(st.href)}" target="_blank" rel="noopener">Открыть Mercado Ads ↗</a>` : ''}</div>` : '') + why + '</li>';
    }).join('')}</ul>` : `<p class="ml-muted ml-small ml-aa-none">${pc?.hold ? 'Не меняем: ' + esc(pc.hold) : adsAct && !adsActErr ? 'Новых действий нет — держим как есть.' : 'Действия не загружены.'}</p>`;
    // manual (скидки/цены) не выводим, пока владелец не решит по ценам (Лукас 11.11).
    const man = '';
    const hold = acts.length && pc?.hold ? `<p class="ml-muted ml-small">Не меняем: ${esc(pc.hold)}</p>` : '';
    return `<article class="ml-aa-card"><div class="ml-aa-h"><b>${esc(k)}</b><span class="ml-muted ml-small">${esc(AD_ST[r.status] || r.status || '—')} · настройка ${fmt.brl0(r.daily_budget_brl)}/день${r.daily_cap_brl == null ? '' : ` · лимит ML ${fmt.brl0(r.daily_cap_brl)}`}</span>${v[1] ? `<span class="ml-aa-chip ${v[0]}">${v[1]}</span>` : ''}</div>`
      + `<div class="ml-aa-tiles"><span>Расход<b>${fmt.brl0(r.cost_brl)}</b></span><span>Продажи<b>${fmt.brl0(r.sales_brl)}</b></span><span>ACOS<b class="${v[0] === 'bad' ? 'ml-neg' : ''}">${has(acos) ? fmt.pct(acos) : (r.cost_brl > 0 ? 'нет продаж' : '—')}</b></span><span>Порог<b>${has(be) ? fmt.pct(be) : '—'}</b></span></div>${bar}${list}${hold}${man}</article>`;
  }
  function adsActionsHtml(rows, per) {
    if (adsAct === null && !adsActLoading) setTimeout(loadAdsActions, 0);
    const byId = {};
    for (const c of adsAct?.campaigns || []) byId[String(c.campaign_id)] = c;
    const cards = rows.map((r) => {
      const c = byId[String(r.campaign_id)];
      const pc = adsAct?.plan?.campaigns?.[kKey(r.name)] || null;
      const be = has(pc?.breakeven_acos_pct) ? +pc.breakeven_acos_pct : has(c?.breakeven_acos_pct) ? +c.breakeven_acos_pct : ADS_BE[kKey(r.name)];
      const acts = (c?.actions || []).filter((a) => !isPause(a)).sort((a, b) => (a.priority || 9) - (b.priority || 9));
      return { r, acts, be, pc };
    }).sort((a, b) => (b.acts.length > 0) - (a.acts.length > 0) || kNum(a.r.name) - kNum(b.r.name));
    const lim = adsWs?.limits;
    const blk = [...new Set([...(adsAct?.global_blockers || []), ...((adsWs && adsWs.can_apply === false) ? adsWs.reasons || [] : [])])];
    const head = adsActLoading && !adsAct ? '<p class="ml-muted ml-small">Загружаю действия…</p>'
      : adsActErr ? `<p class="ml-aa-warn ml-small">Список действий сейчас недоступен (${esc(adsActErr)}). Цифры кампаний — ниже.</p>` : '';
    const foot = (blk.length ? `<p class="ml-aa-warn ml-small">Запись пока закрыта: ${blk.map(esc).join(' · ')}</p>` : '')
      + (lim ? `<p class="ml-muted ml-small">Ограничения шага: цель ACOS не больше ${esc(String(lim.acos_pp ?? '—'))} п.п. за раз · бюджет не больше ${esc(String(lim.budget_pct ?? '—'))}% · одно поле в плане. Перед применением — «было → стало» и подтверждение.</p>` : '');
    return `<section class="ml-card ml-aa"><div class="ml-ads-head"><h2>Действия по кампаниям</h2><span class="ml-muted ml-small">${esc(per.date_from ? dm(per.date_from) + '–' + dm(per.date_to || '') : '')} · цель — прибыль и оборачиваемость</span></div>${head}`
      + `<div class="ml-aa-grid">${cards.map((x) => adsCampaignCard(x.r, x.acts, x.be, x.pc)).join('')}</div>${foot}</section>` + adsGrowthHtml() + adsGrowBtnHtml();
  }
  // координатор 13.11: «Варианты роста объявлений» K2/K3/K8 (Камила, ads11/actions.json → manual[growth_button]).
  // «Применить» только записывает решение в журнал (/api/ml/decision); применяете вы в кабинете ML.
  const gbRes = {}; let gbBusy = false;
  const gbItems = () => (adsAct?.manual || []).filter((m) => m && m.growth_button === true && m.id);
  function adsGrowBtnHtml() {
    const xs = gbItems();
    if (!xs.length) return '';
    const btn = (m) => gbRes[m.id]?.dec ? '<span class="ml-cf-st ml-cf-st-done">решение записано · в ML ничего не отправлено</span>'
      : (gbRes[m.id]?.err ? `<span class="ml-aa-warn ml-small">ошибка: ${esc(gbRes[m.id].err)}</span> ` : '')
        + (canEdit('ads') ? `<button type="button" class="ml-aa-go" data-gb-dec="${esc(m.id)}"${gbBusy ? ' disabled' : ''}>Применить</button>` : '<span class="ml-muted ml-small">решает владелец</span>');
    const row = (m) => `<article class="ml-gr-item"><div class="ml-aa-h"><b>${esc(m.campaign)}</b><span class="ml-muted ml-small">${esc(m.mlb || '')}</span><span class="ml-aa-chip">применяете вы</span></div>`
      + `<div class="ml-aa-what">${esc(tidy(m.what))}</div><div class="ml-aa-why">${esc(tidy(m.why))}</div>`
      + `<div class="ml-aa-tiles"><span>Маржа с продажи<b class="${m.margin_delta_brl < 0 ? 'ml-neg' : ''}">${m.margin_delta_brl ? (m.margin_delta_brl > 0 ? '+' : '−') + fmt.brl(Math.abs(m.margin_delta_brl)) : 'R$ 0'}</b></span>`
      + `<span>Было → стало<b>${esc(fmt.brl(m.margin_from_brl))} → ${esc(fmt.brl(m.margin_to_brl))}</b></span><span>Проверка<b>${esc(dm(m.control_date || ''))}</b></span></div>`
      + (m.margin_note ? `<div class="ml-muted ml-small">${esc(tidy(m.margin_note))}</div>` : '')
      + `<div class="ml-aa-btns">${btn(m)}</div></article>`;
    return `<section class="ml-card ml-aa ml-gr"><div class="ml-ads-head"><h2>Варианты роста объявлений</h2><span class="ml-muted ml-small">K2 · K3 · K8 · проверка 20.11</span></div>`
      + `<p class="ml-muted ml-small">Применяете вы в кабинете Mercado Livre. «Применить» здесь только записывает решение в журнал — в ML ничего не отправляется.</p><div class="ml-aa-grid">${xs.map(row).join('')}</div></section>`;
  }
  async function adsGrowDecision(b) {
    const id = b.dataset.gbDec; const m = gbItems().find((x) => x.id === id); if (!m || gbBusy) return;
    if (!await cfModal(m, { head: 'Принять вариант роста?', rows: [['Что', tidy(m.what)], ['Зачем', tidy(m.why)], ['Маржа с продажи', `${fmt.brl(m.margin_from_brl)} → ${fmt.brl(m.margin_to_brl)}${m.margin_note ? ' (' + m.margin_note + ')' : ''}`], ['Проверка', dm(m.control_date || '')]],
      warn: 'Решение запишется в журнал. В Mercado Livre ничего не отправляется — применяете вы в кабинете ML.' })) return;
    gbBusy = true; renderAds();
    try {
      const r = await authJson('/api/ml/decision', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, item: `${m.campaign} ${m.mlb || ''} — ${m.what}`, proposal: m.what, tab: 'ads' }) });
      gbRes[id] = r.ok && r.j.ok ? { dec: true } : { err: r.j.error || ('код ' + r.status) };
    } catch (err) { gbRes[id] = { err: String(err?.message || err) }; }
    finally { gbBusy = false; renderAds(); }
  }
  // «Варианты роста» (решение владельца 11.11 «реклама только рост»): справка из growth.json Лукаса, без кнопок.
  const GROWTH_KIND = { ads: 'реклама', organic: 'органика', card: 'карточка' };
  // Пометки из данных → по-русски (данные не трогаем): [сверить]/[грубо], active/paused, десятичная запятая, заглавная после точки.
  function tidy(t) {
    let x = String(t == null ? '' : t)
      .replace(/\s*\[сверить\]/gi, ' (нужно сверить)').replace(/\s*\[грубо\]/gi, ' (грубая оценка)')
      .replace(/Кампания\s+active\b/g, 'Кампания активна').replace(/Кампания\s+paused\b/g, 'Кампания на паузе')
      .replace(/\bpaused\b/g, 'на паузе').replace(/\bactive\b/g, 'активна')
      .replace(/(\d)\.(\d)/g, '$1,$2');
    return x.replace(/([.!?]\s+)([a-zа-яё])/g, (m, a, b) => a + b.toUpperCase());
  }
  function adsGrowthHtml() {
    const g = adsAct?.growth;
    if (!g || !Array.isArray(g.items) || !g.items.length) return '';
    const row = (x) => `<article class="ml-gr-item"><div class="ml-aa-h"><b>${esc(tidy(x.campaign))}</b><span class="ml-aa-chip">${esc(GROWTH_KIND[x.kind] || x.kind || '')}</span></div>`
      + `<div class="ml-aa-what">${esc(tidy(x.what))}</div><div class="ml-aa-why">${esc(tidy(x.why))}</div>`
      + ([x.units, x.revenue, x.margin, x.acos].every((v) => !v || v === '—') ? '' : `<div class="ml-aa-tiles"><span>Шт/нед<b>${esc(x.units || '—')}</b></span><span>Выручка<b>${esc(x.revenue || '—')}</b></span><span>Маржа<b>${esc(x.margin || '—')}</b></span><span>ACOS<b>${esc(x.acos || '—')}</b></span></div>`)
      + `<div class="ml-muted ml-small">${esc(tidy(x.status))}</div></article>`;
    return `<section class="ml-card ml-aa ml-gr"><div class="ml-ads-head"><h2>Варианты роста</h2><span class="ml-muted ml-small">прогноз за неделю, грубая оценка</span></div>`
      + `<p class="ml-muted ml-small">${esc(tidy(g.rule))}. ${esc(tidy(g.basis))}.</p><div class="ml-aa-grid">${g.items.map(row).join('')}</div></section>`;
  }
  function adsFind(id) {
    for (const c of adsAct?.campaigns || []) for (const a of c.actions || []) if (a.id === id) return { a, c };
    return null;
  }
  function adsDlg() {
    let d = document.getElementById('ml-aa-dlg');
    if (!d) { d = document.createElement('dialog'); d.id = 'ml-aa-dlg'; d.className = 'ml-aa-dlg'; document.body.appendChild(d); }
    return d;
  }
  const dRow = (k, v) => `<div class="ml-aa-dr"><dt>${k}</dt><dd>${v}</dd></div>`;
  const dTxt = (v) => (v === undefined || v === null || v === '' ? '—' : esc(String(v)));
  function adsShowWhy(id) {
    const f = adsFind(id); if (!f) return;
    const { a, c } = f;
    const d = adsDlg();
    d.innerHTML = `<form method="dialog"><h3>${esc(kName(c.campaign_name || c.campaign))}: ${esc(a.what || a.id)}</h3><dl>`
      + dRow('Было → стало', adsChange(a)) + dRow('Обоснование', dTxt(a.why)) + dRow('Эффект', dTxt(a.effect)) + dRow('Риск', dTxt(a.risk))
      + dRow('Размер шага', adsStep(a)) + dRow('Контроль', dTxt(a.control)) + dRow('Дата контроля', a.control_date ? esc(dm(a.control_date)) : '—')
      + dRow('Дней запаса', has(a.stock_days) ? fmt.int(a.stock_days) + (has(a.stock_units) ? ` <span class="ml-muted">(${fmt.int(a.stock_units)} шт)</span>` : '') : '—') + dRow('Маржа после комиссии', adsMargin(a))
      + dRow('Ожидаемая прибыль', adsProfit(a.expected_profit_brl))
      + `</dl><div class="ml-aa-dbtns"><button value="close" class="ml-aa-go">Понятно</button></div></form>`;
    d.showModal();
  }
  function adsSet(id, cls, text, href) { adsSt[id] = { cls, text, href: /^https:\/\/ads\.mercadolivre\.com\.br\//.test(href || '') ? href : '' }; renderAds(); }
  const adsErr = (b) => [b?.error, ...(b?.errors || []), ...(b?.blockers || [])].filter(Boolean).join(' · ') || 'не удалось';
  async function adsApply(id) {
    const f = adsFind(id); if (!f || adsBusy || isPause(f.a)) return;
    const { a, c } = f;
    adsBusy = true; adsSet(id, '', 'Готовлю набор действий…');
    const p = await adsPost(`/api/ml/ads/actions/${encodeURIComponent(id)}/plan`);
    adsBusy = false;
    if (p.status !== 200 || !p.body.ok || !p.body.plan?.id) { adsSet(id, 'bad', 'Ошибка набора действий: ' + adsErr(p.body)); return; }
    const plan = p.body.plan, live = p.body.dry_run?.live_blockers || [];
    const ch = (plan.changes || []).map((x) => `<li>${esc(x.field)}: <b>${esc(String(x.old))}</b> → <b>${esc(String(x.new))}</b></li>`).join('');
    adsSet(id, '', 'Действия готовы — ждут подтверждения');
    const d = adsDlg();
    let done = false;
    d.innerHTML = `<form method="dialog"><h3>Применить: ${esc(kName(c.campaign_name || c.campaign))}</h3><p>${esc(a.what || '')}</p>`
      + `<div class="ml-aa-diff"><div class="ml-muted ml-small">Было → стало</div><div>${adsChange(a)}</div>${ch ? `<ul class="ml-small">${ch}</ul>` : ''}</div>`
      + (live.length ? `<p class="ml-aa-warn ml-small">Проверка перед записью: ${live.map(esc).join(' · ')}</p>` : '')
      + `<p class="ml-muted ml-small">Набор действий ${esc(plan.id)} · контроль ${a.control_date ? esc(dm(a.control_date)) : '—'}${a.control ? ': ' + esc(a.control) : ''}</p>`
      + `<div class="ml-aa-dbtns"><button value="cancel" class="ml-aa-q2">Отмена</button><button value="ok" class="ml-aa-go">Подтвердить и применить</button></div></form>`;
    d.onclose = async () => {
      if (done) return; done = true;
      if (d.returnValue !== 'ok') {
        const x = await adsPost(`/api/ml/ads/plans/${encodeURIComponent(plan.id)}/cancel`);
        adsSet(id, '', x.status === 200 ? 'Отменено, ничего не менялось' : 'Отменено (набор истечёт сам)');
        return;
      }
      adsBusy = true; adsSet(id, '', 'Применяю…');
      const r = await adsPost(`/api/ml/ads/plans/${encodeURIComponent(plan.id)}/confirm`);
      adsBusy = false;
      const s = r.body?.plan?.status;
      if (r.status === 200 && s === 'verified') adsSet(id, 'ok', 'Применено, проверено ✓');
      else if (r.status === 200 && s === 'applied_unverified') adsSet(id, 'warn', 'Применено, но проверка не подтвердилась — сверить в кабинете ML');
      else if (r.body?.manual?.text) adsSet(id, 'warn', r.body.manual.text, r.body.manual.url);
      else adsSet(id, 'bad', 'Ошибка: ' + adsErr(r.body));
      if (r.status === 200) { const keep = adsSt[id]; adsAct = null; await loadAdsActions(); adsSt[id] = keep; renderAds(); }
    };
    d.returnValue = '';
    d.showModal();
  }
  document.addEventListener('click', (e) => {
    const q = e.target.closest?.('[data-ads-why]'); if (q) { adsShowWhy(q.dataset.adsWhy); return; }
    const g = e.target.closest?.('[data-ads-go]'); if (g && !g.disabled) { adsApply(g.dataset.adsGo); return; }
    const gb = e.target.closest?.('[data-gb-dec]'); if (gb && !gb.disabled) adsGrowDecision(gb);
  });

  function renderAll() {
    model();
    renderAlert(); renderWb(); renderPeriod(); renderKpi(); renderCharts(); renderAnalytics(); renderSku(); renderDays(); renderK13(); renderNotes(); renderFeed(); renderBuyFeed(); renderAds();
    if (window.MLPos) window.MLPos.render(page);
  }

  // ---- Аудит карточек (T-ML-AUDIT-PAGE, 10.11): карточка = отчёт ml/audit; клик раскрывает полный отчёт ----
  let auditLoaded = false;
  // Причина статуса считалась на дату отчёта; живая строка «Итог» — по базе до вчера. Если даты разные — подписываем.
  let auDataDate = '';
  function auReasonDate() {
    const d = String(auDataDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d >= addDays(todayBR(), -1)) return '';
    return ` <span class="ml-muted ml-small">(данные на ${d.slice(8, 10)}.${d.slice(5, 7)})</span>`;
  }
  // 12.11 (Ревизор, K1): «хорошо» не ставим, если у карточки есть неисправленные ошибки (вкладка «Ошибки карточек»).
  const cfOpen = (mlb) => (cfItems || []).filter((x) => x.mlb === mlb && cfState(x)[0] !== 'done').length;
  const auSt = (i) => (i.status === 'good' && i.mlb && cfOpen(i.mlb) ? 'cf' : i.status === 'good' || i.status === 'bad' ? i.status : '');
  function auditCard(it) {
    const img = /^https:\/\//.test(it.thumb || '') ? `<img class="ml-au-img" src="${esc(it.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : `<span class="ml-au-img ml-au-ph" aria-hidden="true">${it.summary ? '📊' : '📦'}</span>`;
    const s0 = it.summary ? '' : auSt(it); const st = s0 === 'cf' ? 'bad' : s0;
    const badge = st ? `<span class="ml-au-badge ml-au-${st}">${s0 === 'cf' ? 'ошибок карточки: ' + cfOpen(it.mlb) : st === 'good' ? 'хорошо' : 'плохо'}</span>` : '';
    const name = it.summary ? 'Сводка по всем карточкам' : (it.name || it.title || it.id);
    const tag = '';
    // 10.11 «Уберите это»: ссылок PDF/MD/«Отчёт Тиаго»/«Базовая точка» на карточке нет.
    return `<article class="ml-au-card${st ? ' ml-au-' + st : ''}${it.summary ? ' ml-au-sum' : ''}" data-au="${esc(it.id)}" data-files="${esc((it.files || []).join(' '))}">
      <div class="ml-au-head" role="button" tabindex="0" aria-expanded="false">
        ${img}
        <div class="ml-au-body">
          <div class="ml-au-ids"><b>${esc(it.summary ? 'ИТОГ' : it.k)}</b>${it.mlb ? ` <span>${esc(it.mlb)}</span>` : ''}${badge}</div>
          ${it.summary ? '' : `<div class="ml-au-sku" title="${esc(it.sku || '')}">SKU: <b>${esc(it.sku || 'нет данных')}</b></div>`}
          <div class="ml-au-name">${esc(name)}${esc(tag)}</div>
          <div class="ml-au-verdict">${esc(it.verdict || '')}</div>
          ${it.reason ? `<div class="ml-au-reason">${esc(it.reason)}${auReasonDate()}</div>` : ''}
        </div>
      </div>
      <div class="ml-au-full" hidden><div class="ml-au-links"><button type="button" class="ml-au-close">Свернуть ▲</button></div><div class="ml-au-frame"></div></div>
    </article>`;
  }
  // координатор 10.11: отчёт должен помещаться в 390. HTML отчёта не исполняем: разбираем DOMParser'ом
  // и пересобираем по белому списку тегов (без скриптов, стилей и обработчиков), оформление — ml.css .ml-au-doc.
  const AU_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'P', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'CAPTION',
    'STRONG', 'B', 'EM', 'I', 'CODE', 'PRE', 'BR', 'HR', 'BLOCKQUOTE', 'SPAN', 'DIV', 'SMALL', 'SUP', 'SUB', 'A', 'IMG']);
  function auCopy(src, dst) {
    for (const n of src.childNodes) {
      if (n.nodeType === 3) { dst.appendChild(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      if (!AU_TAGS.has(n.tagName)) { if (!/^(SCRIPT|STYLE|HEAD|TITLE|META|LINK|IFRAME|OBJECT|EMBED|SVG|TEMPLATE|NOSCRIPT)$/.test(n.tagName)) auCopy(n, dst); continue; }
      const e = document.createElement(n.tagName);
      for (const k of ['colspan', 'rowspan', 'alt']) if (n.hasAttribute(k)) e.setAttribute(k, n.getAttribute(k));
      if (n.tagName === 'A') { const h = n.getAttribute('href') || ''; if (/^https:\/\//i.test(h)) { e.href = h; e.target = '_blank'; e.rel = 'noopener noreferrer'; } }
      if (n.tagName === 'IMG') { const h = n.getAttribute('src') || ''; if (!/^https:\/\/http2\.mlstatic\.com\//i.test(h)) continue; e.src = h; e.loading = 'lazy'; e.referrerPolicy = 'no-referrer'; }
      if (n.tagName === 'TABLE') { const w = document.createElement('div'); w.className = 'ml-au-tw'; auCopy(n, e); w.appendChild(e); dst.appendChild(w); continue; }
      auCopy(n, e); dst.appendChild(e);
    }
  }
  function auditToggle(card, open) {
    const full = card.querySelector('.ml-au-full'); const id = card.dataset.au;
    if (open === undefined) open = full.hidden;
    full.hidden = !open; card.classList.toggle('open', open);
    card.querySelector('.ml-au-head').setAttribute('aria-expanded', String(open));
    const fr = full.querySelector('.ml-au-frame');
    if (open && !fr.firstChild && !(card.dataset.files || '').includes('html')) {
      const pre = document.createElement('pre'); pre.className = 'ml-au-md'; pre.textContent = 'Загрузка…'; fr.appendChild(pre);
      fetch('/api/ml/audit/file/' + encodeURIComponent(id) + '.md', { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.text() : 'Отчёт не найден.')).then((t) => { pre.textContent = t; }).catch(() => { pre.textContent = 'Не удалось загрузить отчёт.'; });
    } else if (open && !fr.firstChild) {
      const doc = document.createElement('div'); doc.className = 'ml-au-doc'; doc.textContent = 'Загрузка…'; fr.appendChild(doc);
      fetch('/api/ml/audit/file/' + encodeURIComponent(id) + '.html', { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error('http'))))
        .then((t) => { doc.textContent = ''; auCopy(new DOMParser().parseFromString(t, 'text/html').body, doc); })
        .catch(() => { doc.textContent = 'Не удалось загрузить отчёт.'; });
    }
  }
  // «Изменения за неделю» (changes.json): вердикт, дельты по K, по клику — MLB с «Что дало»; base=true — только текст.
  function chTone(v) { const t = String(v || '').toLowerCase(); return /лучш|улучш|рост/.test(t) ? 'good' : /хуж|ухудш|паден/.test(t) ? 'bad' : 'neutral'; }
  // Округление чисел до 2 знаков (в данных бывает 83.26500000000001); строки как есть, «+» сохраняется.
  const chNum = (v) => { if (v == null || v === '') return v; const s = String(v).trim(); if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return v; const n = Math.round(Number(s) * 100) / 100; return (s.startsWith('+') && n > 0 ? '+' : '') + n; };
  function chDeltas(list) {
    if (!Array.isArray(list) || !list.length) return '';
    // 10.11: строки без данных (нет ни было, ни стало) скрываем, технические пояснения не показываем
    const rows = list.filter((d) => d && (d.prev != null || d.cur != null || (d.delta != null && d.delta !== '')));
    if (!rows.length) return '';
    return `<div class="ml-ch-ds">${rows.map((d) => {
      const tone = d.good === true ? 'good' : d.good === false ? 'bad' : 'neutral';
      const arrow = d.arrow === '▲' || d.arrow === '▼' ? d.arrow : '';
      const val = (d.prev != null || d.cur != null) ? ` ${esc(chNum(d.prev) ?? '—')} → ${esc(chNum(d.cur) ?? '—')}` : '';
      const dl = d.delta != null && d.delta !== '' ? ` <b>${arrow}${esc(chNum(d.delta))}</b>` : (arrow ? ` <b>${arrow}</b>` : '');
      return `<span class="ml-ch-d ml-ch-${tone}">${esc(d.name || '')}:${val}${dl}</span>`;
    }).join('')}</div>`;
  }
  const CH_KD = { units: 'Продано шт', orders_paid: 'Заказы оплач.', revenue_brl: 'Выручка, R$', visits: 'Визиты', ads_cost_brl: 'Реклама, R$', margin: 'Итог, R$' };
  function chList(v) { return (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x ?? '').trim()).filter(Boolean); }
  function chCauses(v, label) {
    const l = chList(v);
    return l.length ? `<div class="ml-ch-cause"><b>${label || 'Что дало:'}</b>${l.length === 1 ? ' ' + esc(l[0]) : `<ul>${l.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`}</div>` : '';
  }
  function chKDeltas(d) {
    if (Array.isArray(d)) return chDeltas(d);
    if (!d || typeof d !== 'object') return '';
    return chDeltas(Object.entries(d).filter(([, v]) => v != null && v !== 0).map(([k, v]) => ({ name: CH_KD[k] || k, delta: v > 0 ? '+' + v : v, good: k === 'ads_cost_brl' ? v < 0 : v > 0 })));
  }
  function chMlb(mlb, info) {
    const i = info || {};
    return `<div class="ml-ch-mlb"><div class="ml-ch-mh"><b>${esc(mlb)}</b> <span class="ml-ch-v ml-ch-${chTone(i.verdict)}">${esc(i.verdict || '—')}</span></div>`
      + (i.text ? `<div class="ml-small">${esc(i.text)}</div>` : '') + chDeltas(i.deltas)
      + chCauses(i.changes, 'Что изменилось:') + chCauses(i.effect, 'Эффект:') + chCauses(i.causes) + '</div>';
  }
  function renderChanges(ch, meta) {
    if (!ch || typeof ch !== 'object') return '';
    const o = ch.overall || {}, byMlb = ch.by_mlb && typeof ch.by_mlb === 'object' ? ch.by_mlb : {};
    const upd = ch.updated_brt || (meta && meta.updated_brt) || '';
    let h = `<section class="ml-ch"><div class="ml-ch-top"><h3>Изменения за неделю</h3><span class="ml-muted ml-small">${upd ? 'Обновлено: ' + esc(upd) : ''}${ch.week ? ' · неделя ' + esc(String(ch.week).replace(/(\d{4})-(\d\d)-(\d\d)/g, '$3.$2').replace('..', '–')) : ''}</span></div>`;
    h += `<div class="ml-ch-verdict ml-ch-${ch.base ? 'neutral' : chTone(o.verdict)}">${esc(o.verdict || '—')}</div>`;
    if (o.text && !ch.base) h += `<p class="ml-ch-text">${esc(o.text)}</p>`;
    h += chCauses(o.causes);
    if (!ch.base) {
      h += chDeltas(o.deltas);
      const ks = Array.isArray(ch.by_k) ? ch.by_k : [];
      if (ks.length) h += `<div class="ml-ch-ks">${ks.map((k) => {
        const mlbs = Array.isArray(k.mlb) ? k.mlb : [];
        return `<details class="ml-ch-k"><summary><span class="ml-ch-kn">${esc(k.k ?? '')}</span><span class="ml-ch-v ml-ch-${chTone(k.verdict)}">${esc(k.verdict || '—')}</span>${k.text ? `<span class="ml-small ml-muted">${esc(k.text)}</span>` : ''}${chKDeltas(k.deltas)}</summary>`
          + chCauses(k.causes) + (mlbs.length ? mlbs.map((m) => chMlb(m, byMlb[m])).join('') : '<p class="ml-muted ml-small">Нет артикулов.</p>') + '</details>';
      }).join('')}</div>`;
    }
    return h + '</section>';
  }
  function renderAudit(res) {
    const box = $('ml-audit');
    if (!res || res.state !== 'ok') { box.innerHTML = `<p class="ml-muted">${res && res.state === 'waiting' ? 'Отчётов аудита пока нет.' : 'Не удалось загрузить отчёты аудита.'}</p>`; return; }
    const items = Array.isArray(res.items) ? res.items : [];
    // Одна карточка на артикул (MLB): доп. отчёты (-tiago, -baseline) — ссылками внутри основной карточки.
    const sum = items.filter((i) => i.summary); const rest = []; const byMlb = new Map();
    for (const i of items) {
      if (i.summary) continue;
      const prev = i.mlb && byMlb.get(i.mlb);
      const extra = /-(tiago|baseline)$/.test(i.id);
      if (!prev) { const c = { ...i, extra: [] }; rest.push(c); if (i.mlb) byMlb.set(i.mlb, c); continue; }
      if (extra) prev.extra.push(i);
      else { const c = { ...i, extra: [prev, ...prev.extra].map(({ extra: _x, ...r }) => r) }; rest[rest.indexOf(prev)] = c; byMlb.set(i.mlb, c); }
    }
    // координатор 10.11: одна карточка на товар. family_id/user_product_id в item.json пусты → ключ = K-код + корень SKU (TR50530).
    const groups = []; const byKey = new Map();
    for (const i of rest) {
      const root = String(i.sku || '').split('-')[0];
      const key = i.k && root && root !== i.sku ? i.k + '|' + root : 'mlb|' + (i.mlb || i.id);
      let g = byKey.get(key);
      if (!g) { g = { key, k: i.k, root, items: [] }; byKey.set(key, g); groups.push(g); }
      g.items.push(i);
    }
    const plRu = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
    const nb = groups.filter((g) => g.items.some((i) => /^(bad|cf)$/.test(auSt(i)))).length;
    const ng = groups.filter((g) => g.items.every((i) => auSt(i) === 'good')).length;
    $('ml-au-span').textContent = `— ${groups.length} ${plRu(groups.length, 'товар', 'товара', 'товаров')} (SKU) · ${rest.length} ${plRu(rest.length, 'карточка', 'карточки', 'карточек')}` + (res.status_file ? ` · товаров с плохими карточками ${nb} · товаров, где все карточки хорошие ${ng}` : ' · статусы ещё не готовы');
    auDataDate = (res.meta && (res.meta.data_date || res.meta.date || res.meta.updated_brt)) || '';
    box.innerHTML = renderChanges(res.changes, res.meta) + sum.map(auditCard).join('')
      + `<div class="ml-au-grid">${groups.map((g) => (g.items.length > 1 ? auditProduct(g) : auditCard(g.items[0]))).join('')}</div>`;
  }
  // Цифры варианта — тот же источник, что текст аудита (weekly_audit): реклама — карточка кампании (GET) за её 30 дн
  // (page.ads_campaigns.period_30d.by_item), продажи/выручка/комиссия/маржа — page.sku[].by_day за те же даты. Без запросов к ML.
  const AU_DAYS = 30;
  function auMetrics(mlb) {
    const s = (Array.isArray(page?.sku) ? page.sku : []).find((x) => x && x.mlb === mlb);
    if (!s || !s.by_day) return null;
    const ac = page?.ads_campaigns?.period_30d;
    const card = ac && Array.isArray(ac.by_item) ? ac : null;
    let dates;
    if (card) dates = Object.keys(s.by_day).filter((d) => d >= card.date_from && d <= card.date_to).sort();
    else { const today = todayBR(); dates = Object.keys(s.by_day).filter((d) => d < today).sort().slice(-AU_DAYS); }
    const t = { units: 0, revenue_brl: 0, fee_brl: 0, ads_cost_brl: 0, ads_sales_brl: 0, margin_brl: 0, cost_ok: 1 };
    for (const d of dates) {
      const r = s.by_day[d] || {};
      for (const k of ['units', 'revenue_brl', 'fee_brl', 'ads_cost_brl', 'ads_sales_brl', 'margin_brl']) if (has(r[k])) t[k] += Number(r[k]);
      // маржа с себестоимостью (collector: выручка − комиссия − реклама − шт × (себестоимость + доставка)); нет её в дне с продажей/рекламой — итог без себестоимости
      if ((Number(r.units) > 0 || Number(r.ads_cost_brl) > 0) && !has(r.margin_brl)) t.cost_ok = 0;
    }
    if (card) { // реклама дня есть в базе только с 29.10 — заменяем её расходом карточки кампании за всё окно
      const c = card.by_item.find((x) => x && x.item_id === mlb) || {};
      const cost = Number(c.cost_brl) || 0, sales = Number(c.sales_brl) || 0;
      t.margin_brl += t.ads_cost_brl - cost; t.ads_cost_brl = cost; t.ads_sales_brl = sales;
      t.from = card.date_from; t.to = card.date_to;
    }
    return t;
  }
  const auWin = (ms) => { const m = ms.find((x) => x && x.from); return m ? ` (${m.from.slice(8, 10)}.${m.from.slice(5, 7)}–${m.to.slice(8, 10)}.${m.to.slice(5, 7)})` : ''; };
  function auSum(list) {
    const t = { units: 0, revenue_brl: 0, fee_brl: 0, ads_cost_brl: 0, ads_sales_brl: 0, margin_brl: 0, cost_ok: 1 }; let any = false;
    for (const m of list) {
      if (!m) { t.cost_ok = 0; continue; }
      any = true; for (const k of Object.keys(t)) if (k !== 'cost_ok') t[k] += m[k];
      if (!m.cost_ok) t.cost_ok = 0;
    }
    return any ? t : null;
  }
  // «После рекламы» = маржа отчёта (с себестоимостью и доставкой). Если себестоимость к MLB не привязана — честно «без себестоимости».
  function auLine(m) {
    if (!m) return '<div class="ml-au-m ml-muted">Нет данных за 30 дней</div>';
    const after = m.cost_ok ? m.margin_brl : m.revenue_brl - m.fee_brl - m.ads_cost_brl;
    const lab = m.cost_ok ? 'После рекламы' : 'Выручка − комиссия − реклама (без себестоимости)';
    const acos = m.ads_sales_brl > 0 ? (m.ads_cost_brl / m.ads_sales_brl) * 100 : null;
    return `<div class="ml-au-m"><span>Продано <b>${esc(fmt.int(m.units))}</b></span><span>Выручка <b>${esc(fmt.brl0(m.revenue_brl))}</b></span>`
      + `<span>Реклама <b>${esc(fmt.brl0(m.ads_cost_brl))}</b></span><span>ACOS <b>${esc(acos == null ? '—' : fmt.pct(acos))}</b></span>`
      + `<span>${esc(lab)} <b class="${after < 0 ? 'ml-neg' : 'ml-pos'}">${esc(fmt.brl0(after))}</b></span></div>`;
  }
  function auColor(it) {
    const t = String(it.title || '');
    const m = t.match(/\bK\d+\s*(?:—\s*)?([^—]+?)\s*—\s*MLB/);
    if (m && !/^Аудит/i.test(m[1])) return m[1].trim();
    const p = String(it.sku || '').split('-');
    return p.length > 2 ? p.slice(1, -1).join('-') : (it.mlb || it.id);
  }
  function auditProduct(g) {
    const ms = g.items.map((i) => auMetrics(i.mlb));
    const bad = g.items.filter((i) => /^(bad|cf)$/.test(auSt(i))).length; const good = g.items.filter((i) => auSt(i) === 'good').length;
    const st = bad ? 'bad' : good === g.items.length ? 'good' : '';
    const first = g.items.find((i) => /^https:\/\//.test(i.thumb || ''));
    const img = first ? `<img class="ml-au-img" src="${esc(first.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="ml-au-img ml-au-ph" aria-hidden="true">📦</span>';
    const name = (g.items[0].name || g.items[0].title || '').replace(/\s*[—-]\s*(Preto|Bordô|Bege|Marrom[\w-]*|Branco|Caqui|Café)\b.*$/i, '');
    const vars = g.items.map((i, n) => auditCard({ ...i, name: 'Вариант: ' + auColor(i), verdict: '', reason: i.reason }).replace('\n        </div>\n      </div>\n      <div class="ml-au-full"', `${auLine(ms[n])}\n        </div>\n      </div>\n      <div class="ml-au-full"`)
      .replace('class="ml-au-card', 'class="ml-au-card ml-au-var')).join('');
    return `<section class="ml-au-prod${st ? ' ml-au-' + st : ''}" aria-label="${esc(g.k + ' ' + g.root)}">
      <div class="ml-au-ph2">${img}<div class="ml-au-body">
        <div class="ml-au-ids"><b>${esc(g.k)}</b> <span>${g.items.length} вариантов</span>${st ? `<span class="ml-au-badge ml-au-${st}">${st === 'good' ? 'хорошо' : `плохо ${bad} из ${g.items.length}`}</span>` : ''}</div>
        <div class="ml-au-sku">SKU: <b>${esc(g.root)}</b></div>
        <div class="ml-au-name">${esc(name)}</div>
        <div class="ml-au-tot"><b>Итог товара, ${AU_DAYS} дней${auWin(ms)}:</b>${auLine(auSum(ms))}</div>
      </div></div>
      <div class="ml-au-vars">${vars}</div>
    </section>`;
  }
  async function loadAudit() {
    auditLoaded = true;
    // Ошибки карточек нужны для бейджа «хорошо»; без них — как раньше.
    if (!cfItems) await loadCardFix().catch(() => {});
    try { const r = await fetch('/api/ml/audit', { cache: 'no-store', credentials: 'same-origin' }); renderAudit(await r.json()); }
    catch { renderAudit(null); }
  }

  // ---- Раздачи (T-ML-GIVEAWAY, 11.11) ----
  // Только показ. В ML ничего не пишется: заказ проверяется GET, выплата PIX — вручную человеком.
  // Отзыв не требуется и не упоминается участникам. Данные — /api/ml/giveaway (хранилище подключит Роман).
  let gvLoaded = false;
  const gvBRL = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
  const gvNa = '<span class="ml-muted">—</span>';
  function renderGiveaway(j) {
    const box = $('ml-gv'), sum = $('ml-gv-sum');
    const list = (j && Array.isArray(j.campaigns)) ? j.campaigns : null;
    if (!list || !list.length) {
      sum.textContent = 'Активных: 0';
      box.innerHTML = '<p class="ml-muted">' + (list ? 'Раздач пока нет.'
        : 'Раздач пока нет: хранилище участников и TG-бот ещё не подключены.') + '</p>';
      return;
    }
    const all = list.flatMap((c) => c.entries || []);
    const cnt = (st) => all.filter((e) => e.state === st);
    const pay = cnt('to_pay'), paid = cnt('paid');
    sum.innerHTML = 'Активных: <b>' + list.filter((c) => c.state === 'published').length + '</b>'
      + ' · мест занято: <b>' + list.reduce((a, c) => a + (c.taken || 0), 0) + ' / ' + list.reduce((a, c) => a + (c.slots || 0), 0) + '</b>'
      + ' · ждут доставки: <b>' + cnt('wait_delivery').length + '</b>'
      + ' · ждут оплаты: <b>' + pay.length + '</b> (' + gvBRL(pay.reduce((a, e) => a + (e.refund || 0), 0)) + ')'
      + ' · завершено: <b>' + paid.length + '</b> (' + gvBRL(paid.reduce((a, e) => a + (e.refund || 0), 0)) + ')';
    const td = (l, v, cls) => '<td data-l="' + l + '"' + (cls ? ' class="' + cls + '"' : '') + '>' + (v == null || v === '' ? gvNa : v) + '</td>';
    box.innerHTML = '<div class="ml-gv-grid">' + list.map((c) => {
      const rows = (c.entries || []).map((e) => '<tr>' + td('Участник', esc(e.user || '')) + td('Бронь', esc(e.booked || ''))
        + td('Заказ', esc(e.order || '')) + td('Проверка API', esc(e.check || '')) + td('Статус', esc(e.status || ''), 'ml-gv-st')
        + td('Действие', e.state === 'to_pay' && e.id ? '<button type="button" class="ml-gv-btn" data-gv-paid="' + esc(e.id) + '" title="Нажать после ручного перевода PIX — денег кнопка не переводит"' + (canEdit('giveaway') ? '' : ' disabled') + '>Оплатил</button>' : '') + '</tr>').join('');
      return '<article class="ml-card ml-pos-k"><header class="ml-pos-kh">' + gvImg(c.thumb, 56)
        + '<div class="ml-pos-kt"><div><b class="ml-pos-kc">' + esc(c.k || '') + '</b> <span class="ml-pos-tag">' + (c.state === 'published' ? 'опубликована' + (c.lang ? ' · ' + (c.lang === 'ru' ? 'RU' : 'PT-BR') : '') : c.state === 'closed' ? 'закончена' : 'черновик') + '</span></div>'
        + '<div class="ml-pos-kn">' + esc([c.mlb, c.sku, c.variant, c.title].filter(Boolean).join(' · ')) + '</div></div></header>'
        + '<div class="ml-gv-meta">' + (c.state === 'published' ? '<span>Мест: <b>' + (c.slots || 0) + '</b> (занято ' + (c.taken || 0) + ', свободно ' + Math.max(0, (c.slots || 0) - (c.taken || 0)) + ')</span>' : '')
        + '<span>Возврат: <b>' + (c.refund_full ? 'Полный возврат' : gvBRL(c.refund)) + '</b></span><span>Срок: <b>' + esc(String(c.until || '—').replace(/\s+\d{1,2}:\d{2}$/, '')) + '</b></span>'
        + (c.hold_h ? '<span>Бронь на покупку: <b>' + c.hold_h + ' ч</b></span>' : '')
        + '<span>Отслеживать: <b>' + esc((c.track || []).map((t) => GV_TRACK[t] || t).join(', ') || 'номер заказа') + '</b></span></div>'
        + (c.query ? '<p class="ml-small">Поисковый запрос: <b>' + esc(c.query) + '</b></p>' : '')
        + gvTexts(c)
        + (rows ? '<table class="ml-pos-qt ml-gv-qt"><thead><tr><th>Участник</th><th>Бронь</th><th>Заказ</th><th>Проверка API</th><th>Статус</th><th>Действие</th></tr></thead><tbody>' + rows + '</tbody></table>'
          : '<p class="ml-muted">' + (c.state === 'published' ? 'Участников пока нет.' : c.state === 'closed' ? 'Раздача закончена — опубликовать её снова нельзя. Для новой публикации нажмите «+ Добавить раздачу».' : 'Не опубликована.') + '</p>')
        + (c.state === 'draft' ? '<p><span class="ml-small">Пост: @halyava_mercado — RU, PT-группа — PT-BR</span> <button type="button" class="ml-btn" data-gv-pub="' + esc(c.k || '') + '"' + (canEdit('giveaway') ? '' : ' disabled title="Нужно право «менять» на вкладке «Раздачи»"') + '>Опубликовать в группу</button> <span class="ml-small" data-gv-pubmsg="' + esc(c.k || '') + '" role="status"></span></p>' : '')
        // владелец 28.11: «Закончить» — мест 0, пост в группе закрыт (после — неактивна); «Удалить» — пост из группы и раздача.
        + '<p>' + gvActBtn(c, 'finish', 'Закончить', c.state === 'closed') + ' ' + gvActBtn(c, 'delete', 'Удалить', false)
        + ' <span class="ml-small" data-gv-actmsg="' + esc(c.k || '') + '" role="status"></span></p>'
        + '</article>';
    }).join('') + '</div>';
  }
  function gvActBtn(c, act, label, done) {
    const off = done || !canEdit('giveaway');
    return '<button type="button" class="ml-btn-sm" data-gv-act="' + act + '" data-gv-k="' + esc(c.k || '') + '"'
      + (off ? ' disabled title="' + (done ? 'Раздача уже закончена' : 'Нужно право «менять» на вкладке «Раздачи»') + '"' : '') + '>' + label + '</button>';
  }
  // владелец 29.11: условия раздачи на обоих языках — RU-группе по-русски, PT-группе по-португальски.
  // Перевод делается при создании; здесь — сверка и правка, «Перевести заново». Публикация — только с обоими текстами.
  function gvTexts(c) {
    const k = esc(c.k || ''), edit = canEdit('giveaway') && c.state !== 'closed';
    const err = c.tr_error ? '<p class="ml-small ml-err">Перевод не получился: ' + esc(c.tr_error) + ' — поправьте вручную или «Перевести заново».</p>' : '';
    if (!edit) {
      const p = (l, v) => v ? '<p class="ml-small ml-gv-terms"><b>' + l + ':</b> ' + esc(v) + '</p>' : '';
      return err + p('Название RU', c.title_ru) + p('Условия RU', c.terms_ru || (c.terms_pt ? '' : c.terms)) + p('Условия PT', c.terms_pt);
    }
    const ta = (n, l, v, rows) => '<label>' + l + ' <textarea name="' + n + '" rows="' + rows + '" maxlength="' + (n.startsWith('terms') ? 1500 : 160) + '">' + esc(v || '') + '</textarea></label>';
    return err + '<details class="ml-gv-tr"' + (c.state === 'draft' ? ' open' : '') + '><summary class="ml-small">Тексты RU / PT-BR — сверьте перед публикацией</summary>'
      + '<form class="ml-gv-form" data-gv-tr="' + k + '">'
      + ta('title_ru', 'Название RU (в PT-посте — из Mercado Livre)', c.title_ru, 2)
      + (c.variant ? ta('variant_ru', 'Вариант RU (PT: ' + esc(c.variant) + ')', c.variant_ru, 1) : '')
      + (c.terms ? ta('terms_ru', 'Условия RU (группа @halyava_mercado)', c.terms_ru, 8) + ta('terms_pt', 'Условия PT-BR (группа @GratisNoMercadoLivre)', c.terms_pt, 8) : '')
      + '<div class="ml-gv-wide"><button type="submit" class="ml-btn-sm">Сохранить тексты</button> <button type="button" class="ml-btn-sm" data-gv-retr="' + k + '">Перевести заново</button> <span class="ml-small" data-gv-trmsg="' + k + '" role="status"></span></div>'
      + '</form></details>';
  }
  async function gvSaveTexts(k, body, m) {
    if (m) m.textContent = body.retranslate ? 'Перевожу… (до минуты)' : 'Сохраняю…';
    try {
      const r = await authJson('/api/ml/giveaway/texts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k, ...body }) });
      if (!r.ok || !r.j.ok) { if (m) m.textContent = 'Не сохранено: ' + (r.j.error || 'ошибка ' + r.status); return; }
      await loadGiveaway();
    } catch { if (m) m.textContent = 'Не сохранено: сеть недоступна'; }
  }
  const GV_TRACK = { review: 'отзыв', photo: 'фото в отзыве', rating: 'оценка' };
  // Форма «Добавить раздачу» (владелец 26.11): товар — из page.sku, сохраняется черновик, в TG ничего не уходит.
  // владелец 26.11 (P0): отдельного поля «Вариант» нет — в списке каждый вариант своей строкой, с фото из объявления ML.
  let gvOpts = [];
  const gvImg = (u, size) => u ? '<img src="' + esc(u) + '" alt="" loading="lazy" width="' + size + '" height="' + size + '">' : '<span class="ml-pos-noimg"></span>';
  function gvFillItems() {
    const skus = (Array.isArray(page?.sku) ? page.sku : []).filter((s) => s?.mlb);
    gvOpts = skus.flatMap((s) => {
      const vs = Array.isArray(s.variants) && s.variants.length ? s.variants : [null];
      return vs.map((v) => ({
        mlb: s.mlb, vid: v?.variation_id != null ? String(v.variation_id) : '', thumb: v?.thumb || s.thumb || '',
        name: [s.k, v?.sku || s.sku].filter(Boolean).join(' · '), title: s.title || '',
        stock: v ? v.stock : s.stock,
      }));
    });
    $('ml-gv-list').innerHTML = gvOpts.map((o, i) => '<li role="option" id="ml-gv-o' + i + '" data-i="' + i + '" aria-selected="false">' + gvImg(o.thumb, 40)
      + '<span><b>' + esc(o.name) + '</b><span class="ml-small ml-muted">' + esc(o.title.slice(0, 80)) + (o.stock != null ? ' · остаток ' + esc(o.stock) : '') + '</span></span></li>').join('')
      || '<li class="ml-muted">Каталог товаров ещё не загружен</li>';
    gvPick(-1);
  }
  function gvPick(i) {
    const f = $('ml-gv-form'), o = gvOpts[i], btn = $('ml-gv-pick');
    f.mlb.value = o ? o.mlb : ''; f.variation_id.value = o ? o.vid : '';
    btn.innerHTML = o ? gvImg(o.thumb, 40) + '<span><b>' + esc(o.name) + '</b><span class="ml-small ml-muted">' + esc(o.title.slice(0, 80)) + '</span></span>'
      : '<span class="ml-muted">— выберите товар —</span>';
    $('ml-gv-list').querySelectorAll('[role=option]').forEach((li) => li.setAttribute('aria-selected', String(li.dataset.i === String(i))));
    const prev = $('ml-gv-prev');
    prev.hidden = !o;
    prev.innerHTML = o ? gvImg(o.thumb, 120) + '<div><b>' + esc(o.name) + '</b><div class="ml-small">' + esc(o.title) + '</div>'
      + (o.stock != null ? '<div class="ml-small ml-muted">остаток ' + esc(o.stock) + '</div>' : '') + '</div>' : '';
  }
  function gvList(open) {
    const list = $('ml-gv-list'), btn = $('ml-gv-pick');
    list.hidden = !open; btn.setAttribute('aria-expanded', String(open));
    if (open) (list.querySelector('[aria-selected=true]') || list.querySelector('[role=option]'))?.scrollIntoView({ block: 'nearest' });
  }
  function gvInit() {
    const f = $('ml-gv-form'), add = $('ml-gv-add'), msg = $('ml-gv-msg');
    if (!f || f.dataset.ready) return;
    f.dataset.ready = '1';
    if (!canEdit('giveaway')) { add.disabled = true; add.title = 'Нужно право «менять» на вкладке «Раздачи»'; }
    add.addEventListener('click', () => { gvFillItems(); f.hidden = false; msg.textContent = ''; add.hidden = true; });
    $('ml-gv-cancel').addEventListener('click', () => { f.hidden = true; add.hidden = false; });
    // владелец 28.11: «Полный возврат» — сумму не вписать, сервер берёт всю цену покупки из каталога.
    const syncFull = () => { const on = f.refund_full.checked; f.refund.disabled = on; f.refund.required = !on; if (on) f.refund.value = ''; f.refund.placeholder = on ? 'вся цена покупки' : ''; };
    f.refund_full.addEventListener('change', syncFull);
    f.addEventListener('reset', () => setTimeout(syncFull));
    syncFull(); // владелец 29.11: «Полный возврат» включён по умолчанию — поле суммы сразу неактивно.
    const list = $('ml-gv-list'), pick = $('ml-gv-pick');
    pick.addEventListener('click', () => { if (!gvOpts.length) gvFillItems(); gvList(list.hidden); });
    list.addEventListener('click', (ev) => { const li = ev.target.closest('[role=option]'); if (li) { gvPick(Number(li.dataset.i)); gvList(false); pick.focus(); } });
    pick.addEventListener('keydown', (ev) => {
      if (!['ArrowDown', 'ArrowUp', 'Escape'].includes(ev.key)) return;
      ev.preventDefault();
      if (ev.key === 'Escape') { gvList(false); return; }
      const cur = gvOpts.findIndex((o) => o.mlb === f.mlb.value && o.vid === f.variation_id.value);
      const next = Math.max(0, Math.min(gvOpts.length - 1, cur + (ev.key === 'ArrowDown' ? 1 : -1)));
      if (gvOpts[next]) { gvPick(next); if (!list.hidden) list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }
    });
    document.addEventListener('click', (ev) => { if (!list.hidden && !ev.target.closest('.ml-gv-pick')) gvList(false); });
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (!f.mlb.value) { $('ml-gv-msg').textContent = 'Выберите товар'; pick.focus(); return; }
      const btn = f.querySelector('button[type=submit]');
      btn.disabled = true; msg.textContent = 'Сохраняю и перевожу на RU/PT… (до минуты)';
      const body = { mlb: f.mlb.value, variation_id: f.variation_id.value || null, slots: f.slots.value, refund: f.refund_full.checked ? null : f.refund.value, refund_full: f.refund_full.checked, until: f.until.value,
        hold_h: f.hold_h.value, query: f.query.value, terms: f.terms.value, track: [...f.querySelectorAll('input[name=track]:checked')].map((x) => x.value) };
      try {
        const r = await authJson('/api/ml/giveaway/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok || !r.j.ok) { msg.textContent = 'Не сохранено: ' + (r.j.error || 'ошибка ' + r.status); return; }
        f.reset(); gvPick(-1); f.hidden = true; add.hidden = false;
        await loadGiveaway();
        $('ml-gv-sum').insertAdjacentHTML('beforeend', ' · <b>черновик ' + esc(r.j.k) + ' сохранён</b>' + (r.j.tr_error ? ' — перевод не получился, см. карточку' : ' — сверьте тексты RU/PT'));
      } catch { msg.textContent = 'Не сохранено: сеть недоступна'; }
      finally { btn.disabled = false; }
    });
    $('ml-gv').addEventListener('submit', async (ev) => {
      const tf = ev.target.closest('[data-gv-tr]');
      if (!tf) return;
      ev.preventDefault();
      const k = tf.dataset.gvTr, body = {};
      for (const n of ['title_ru', 'variant_ru', 'terms_ru', 'terms_pt']) if (tf.elements[n]) body[n] = tf.elements[n].value;
      await gvSaveTexts(k, body, tf.querySelector('[data-gv-trmsg]'));
    });
    $('ml-gv').addEventListener('click', async (ev) => {
      const rb = ev.target.closest('[data-gv-retr]');
      if (rb && !rb.disabled) {
        rb.disabled = true;
        await gvSaveTexts(rb.dataset.gvRetr, { retranslate: true }, document.querySelector('[data-gv-trmsg="' + CSS.escape(rb.dataset.gvRetr) + '"]'));
        rb.disabled = false;
        return;
      }
      const pb = ev.target.closest('[data-gv-pub]');
      if (pb && !pb.disabled) {
        const k = pb.dataset.gvPub, m = document.querySelector('[data-gv-pubmsg="' + CSS.escape(k) + '"]');
        if (!confirm('Опубликовать раздачу ' + k + '? Два поста: @halyava_mercado — по-русски, PT-группа — по-португальски. Их увидят все участники групп.')) return;
        pb.disabled = true; pb.textContent = 'Публикую…';
        try {
          const r = await authJson('/api/ml/giveaway/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k }) });
          if (!r.ok || !r.j.ok) { if (m) m.textContent = 'Не опубликовано: ' + (r.j.error || 'ошибка ' + r.status); pb.disabled = false; pb.textContent = 'Опубликовать в группу'; return; }
          await loadGiveaway();
        } catch { pb.disabled = false; pb.textContent = 'Опубликовать в группу'; if (m) m.textContent = 'Не опубликовано: сеть недоступна'; }
        return;
      }
      const ab = ev.target.closest('[data-gv-act]');
      if (ab && !ab.disabled) {
        const k = ab.dataset.gvK, fin = ab.dataset.gvAct === 'finish', m = document.querySelector('[data-gv-actmsg="' + CSS.escape(k) + '"]');
        if (!confirm(fin ? 'Закончить раздачу ' + k + '? Мест станет 0, пост в группе закроется (без кнопки «Участвовать»).'
          : 'Удалить раздачу ' + k + '? Пост удалится из группы Telegram, раздача пропадёт со вкладки.')) return;
        ab.disabled = true;
        try {
          const r = await authJson('/api/ml/giveaway/' + (fin ? 'finish' : 'delete'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k }) });
          if (!r.ok || !r.j.ok) { if (m) m.textContent = 'Не выполнено: ' + (r.j.error || 'ошибка ' + r.status); ab.disabled = false; return; }
          if (r.j.info && /вручную/.test(r.j.info)) alert(r.j.info);
          await loadGiveaway();
        } catch { ab.disabled = false; if (m) m.textContent = 'Не выполнено: сеть недоступна'; }
        return;
      }
      const b = ev.target.closest('[data-gv-paid]');
      if (!b || b.disabled) return;
      if (!confirm('Перевод PIX уже сделан вручную? Статус станет «Завершён».')) return;
      b.disabled = true; b.textContent = 'Сохраняю…';
      try {
        const r = await authJson('/api/ml/giveaway/paid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: b.dataset.gvPaid }) });
        if (!r.ok || !r.j.ok) { alert('Не сохранено: ' + (r.j.error || 'ошибка ' + r.status)); b.disabled = false; b.textContent = 'Оплатил'; return; }
        await loadGiveaway();
      } catch { b.disabled = false; b.textContent = 'Оплатил'; }
    });
  }
  async function loadGiveaway() {
    gvLoaded = true;
    gvInit();
    try { const r = await fetch('/api/ml/giveaway', { cache: 'no-store', credentials: 'same-origin' }); renderGiveaway(r.ok ? await r.json() : null); }
    catch { renderGiveaway(null); }
  }

  // ---- Жалобы (T-ML-CLAIMS-TAB, поручение владельца 11.11) ----
  // Варианты готовят Лукас и Бруна; выбирает только владелец. Нажатие пишется в журнал и уведомляет Лукаса и координатора —
  // в Mercado Livre само ничего не уходит. Красная цифра — жалобы без выбора владельца, видна сразу при открытии /ml.
  let CL = null, clBusy = false;
  const clBRL = (v) => v == null ? '—' : 'R$ ' + Number(v).toFixed(2).replace('.', ',');
  const clWhen = (iso) => { const d = new Date(iso); return !iso || isNaN(d) ? '—' : d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }) + ' BRT'; };
  function clBadge(n) {
    const b = $('ml-cl-badge'); b.hidden = !n; b.textContent = n ? String(n) : '';
    b.title = n ? 'Жалоб без решения: ' + n : '';
  }
  // Текст посредника ML приходит с HTML (<span class="message-badge">, <a href>): показываем как обычный текст, без тегов.
  const CL_ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };
  const clPlain = (s) => String(s)
    .replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (_, k) => CL_ENT[k]).replace(/\n{3,}/g, '\n\n').trim();
  // Дата появления жалобы (владелец 12.11): date_created из данных Лукаса, пока его нет — время первого сообщения.
  const clBorn = (c) => c.created || (c.messages || []).map((m) => m.at).filter((t) => t && !isNaN(new Date(t))).sort((x, y) => new Date(x) - new Date(y))[0] || '';
  const clByNew = (a) => a.slice().sort((x, y) => (Date.parse(clBorn(y)) || 0) - (Date.parse(clBorn(x)) || 0));
  // Данные Лукаса не трогаем: убираем сырой markdown и служебную оговорку; голый код причины подписываем по-русски.
  const clMd = (t) => String(t == null ? '' : t).replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*\*/g, '').replace(/(^|\n)#{1,4}\s+/g, '$1').replace(/`([^`]+)`/g, '$1');
  const clReason = (r) => {
    const t = clMd(r).replace(/\s*\((?:[^()]*?)смысл кода не проверен(?:[^()]*?)\)/gi, '').replace(/\s*[—-]?\s*смысл кода не проверен\.?/gi, '').trim();
    return /^[A-Za-z]{2,5}[-_]?\d{2,6}$/.test(t) ? 'код причины ' + t : t;
  };
  // координатор 16.11: влияние жалобы на репутацию (affects-reputation ML)
  const CL_AFF = { affected: 'влияет', not_affected: 'не влияет' };
  function clCard(c, hist) {
    const it = c.item || {}, dec = c.decision, wait = !hist && !dec;
    const img = it.thumb ? '<img class="ml-cl-img" src="' + esc(it.thumb) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '';
    const msgs = (c.messages || []).length
      ? '<details class="ml-cl-msgs"' + (hist ? '' : ' open') + '><summary>Переписка (' + c.messages.length + ')</summary><ul>'
        + c.messages.map((m) => '<li><span class="ml-small ml-muted">' + clWhen(m.at) + ' · ' + esc(m.who || '') + '</span><div class="ml-cl-txt">' + esc(clMd(clPlain(m.text || ''))) + '</div></li>').join('') + '</ul></details>'
      : '<p class="ml-small ml-muted">' + esc(c.no_msgs ? c.no_msgs[0].toUpperCase() + c.no_msgs.slice(1) + '.' : 'Переписки в данных пока нет.') + '</p>';
    // координатор 14.11 P0: суть жалобы из /detail ML (перевод + оригинал), возврат, фото вложений.
    const dt = c.detail, rt = c.ret;
    const det = dt ? '<div class="ml-cl-det">'
      + (dt.problem ? '<p><span class="ml-muted">Что пишет ML:</span> <b>' + esc(dt.problem_ru || dt.problem) + '</b><br><span class="ml-small ml-muted">' + esc(dt.problem) + '</span></p>' : '')
      + (dt.title ? '<p><span class="ml-muted">Что происходит сейчас:</span> ' + esc(dt.title_ru || dt.title) + (dt.description ? ' — ' + esc(dt.description_ru || dt.description) : '') + '</p>' : '')
      + '</div>' : '';
    const ret = rt ? '<div class="ml-cl-meta"><span>Возврат №' + esc(rt.id || '—') + ': <b>' + esc(rt.status_ru || '—') + '</b></span>'
      + '<span>Деньги: <b>' + esc(rt.money_ru || '—') + '</b>' + (rt.refund_at_ru ? ' (вернутся покупателю ' + esc(rt.refund_at_ru) + ')' : '') + '</span>'
      + (rt.dest_ru ? '<span>Куда идёт возврат: <b>' + esc(rt.dest_ru) + '</b></span>' : '') + '<span>Посылка: <b>' + esc(rt.ship_ru || '—') + '</b></span><span>Трек: <b>' + esc(rt.tracking || 'ещё нет') + '</b></span></div>' : '';
    const pics = (c.photos || []).length ? '<div class="ml-cl-pics">' + c.photos.map((f) => { const u = '/api/ml/claims/att/' + encodeURIComponent(c.id) + '/' + encodeURIComponent(f); return '<a href="' + u + '" target="_blank" rel="noopener"><img src="' + u + '" alt="фото покупателя" loading="lazy" class="ml-cl-pic"></a>'; }).join('') + '</div>' : '';
    // владелец 14.11 «нужно всё»: все данные ML по жалобе — разделы по-русски + «Все поля ML» по каждому ответу (путь, код).
    const fl = c.full, tbl = (rows) => '<table class="ml-small ml-cl-full">' + (rows || []).map((r) => '<tr><td class="ml-muted ml-cl-k">' + esc(r[0] || '') + '</td><td class="ml-cl-v">' + esc(r[1] == null ? '—' : r[1]) + '</td></tr>').join('') + '</table>';
    const full = fl ? '<div class="ml-cl-full">' + (fl.sections || []).map((x) => '<details' + (hist ? '' : ' open') + '><summary><b>' + esc(x.t || '') + '</b></summary>' + tbl(x.rows) + '</details>').join('')
      + '<details><summary><b>Все поля ML</b> <span class="ml-small ml-muted">(получено ' + clWhen(fl.fetched) + ')</span></summary>'
      + (fl.raw || []).map((x) => '<details class="ml-cl-raw"><summary>' + esc(x.t || '') + ' <span class="ml-small ml-muted">' + esc(x.path || '') + ' · код ' + esc(x.status ?? '—') + ' · полей ' + (x.rows || []).length + '</span></summary>' + tbl(x.rows) + '</details>').join('')
      + '</details></div>' : (hist ? '<p class="ml-small ml-muted">Полные данные ML по этой жалобе ещё загружаются.</p>' : '');
    const opts = (c.options || []).map((o) => {
      const chosen = dec && dec.option === o.id;
      return '<li class="ml-cl-opt' + (chosen ? ' ml-cl-chosen' : '') + '"><div class="ml-cl-oh"><b>' + esc(o.id) + '. ' + esc(o.title || '') + '</b><span class="ml-cl-cost">' + clBRL(o.cost_brl) + '</span></div>'
        + (o.what ? '<p><span class="ml-muted">Что делаем:</span> ' + esc(clMd(o.what)) + '</p>' : '')
        + (o.proof ? '<p><span class="ml-muted">Чем доказываем:</span> ' + esc(clMd(o.proof)) + '</p>' : '')
        + (o.claims_effect ? '<p><span class="ml-muted">Claims:</span> ' + esc(clMd(o.claims_effect)) + '</p>' : '')
        + (o.mediation_effect ? '<p><span class="ml-muted">Медиация:</span> ' + esc(clMd(o.mediation_effect)) + '</p>' : '')
        + (chosen ? '<p class="ml-cl-ok">✓ Выбрано ' + clWhen(dec.at) + (dec.executed ? ' · исполнено' : ' · ждёт исполнения') + '</p>'
          : wait && canEdit('claims') ? '<button type="button" class="ml-btn-sm ml-cl-btn" data-cl="' + esc(c.id) + '" data-opt="' + esc(o.id) + '">Выбрать</button>' : '')
        + '</li>';
    }).join('');
    return '<article class="ml-card ml-cl-card' + (wait ? ' ml-cl-wait' : '') + '"><div class="ml-cl-head">' + img
      + '<div><div><b>Жалоба №' + esc(c.id) + '</b>' + (wait ? ' <span class="ml-badge-red">ждёт выбора</span>' : '') + (c.excluded ? ' <span class="ml-cl-excl">' + esc(c.excluded) + '</span>' : '') + '</div>'
      + '<div class="ml-small"><b>' + esc(it.k || '—') + '</b> · ' + esc(it.sku || '—') + ' · ' + esc(it.mlb || '—') + '</div>'
      + '<div class="ml-small ml-muted">' + esc(it.title || '') + '</div></div></div>'
      + (c.to_dispute_h != null && !hist ? '<div class="ml-cl-med' + (c.near_dispute ? ' ml-cl-red' : '') + '">до медиации ' + Math.round(c.to_dispute_h) + ' ч</div>' : '')
      + '<div class="ml-cl-meta"><span>' + (c.created ? 'Создана: <b>' + clWhen(c.created) : 'Появилась: <b>' + (clBorn(c) ? clWhen(clBorn(c)) + ' <span class="ml-muted">(1-е сообщение)</span>' : '—')) + '</b></span><span>Причина: <b>' + esc(clReason(c.reason_ru || c.reason) || '—') + '</b></span><span>Стадия: <b>' + esc(c.stage_ru || c.stage || '—') + '</b></span>'
      + (c.order ? '<span>Заказ: <b>' + esc(c.order.id) + '</b>' + (c.order.pack_id ? ' <span class="ml-muted">(Venda №' + esc(c.order.pack_id) + ')</span>' : '') + '</span><span>Сумма: <b>' + clBRL(c.order.amount) + '</b></span>' : '')
      + '<span>Репутация: <b' + (c.affects === 'affected' ? ' class="ml-cl-red"' : '') + '>' + esc(CL_AFF[c.affects] || 'ещё неизвестно') + '</b></span>'
      + (c.due_done ? '<span class="ml-muted">Срок: ' + clWhen(c.due) + ' (закрыт)</span>' : (c.due ? '<span>Срок: <b>' + clWhen(c.due) + '</b></span>' : hist ? '' : '<span>Срок: <b>обязательных действий нет</b></span>')) + '<span>Обновлено: <b>' + clWhen(c.updated) + '</b></span>'
      + (hist && c.closed_seen ? '<span>Закрыта (замечено): <b>' + clWhen(c.closed_seen) + '</b></span>' : '') + '</div>'
      + det + ret + pics + msgs + full
      + (opts ? '<h3 class="ml-cl-h">Варианты' + (c.options_by ? ' <span class="ml-small ml-muted">(готовил(а): ' + esc(c.options_by) + ')</span>' : '') + '</h3><ol class="ml-cl-opts">' + opts + '</ol>'
        : c.rec ? '<div class="ml-cl-rec"><h3 class="ml-cl-h">Рекомендация' + (c.rec.by ? ' <span class="ml-small ml-muted">(' + esc(c.rec.by) + ')</span>' : '') + '</h3><p><b>' + esc(c.rec.text || '') + '</b></p>' + (c.rec.why ? '<p class="ml-small"><span class="ml-muted">Почему:</span> ' + esc(c.rec.why) + '</p>' : '') + '</div>'
        : hist ? '' : '<p class="ml-muted">Вариантов решения нет — их никто не подготовил.</p>')
      + '<p class="ml-small ml-cl-msg" data-clmsg="' + esc(c.id) + '" role="status"></p></article>';
  }
  function renderClaims() {
    const j = CL;
    clBadge(j?.ok ? j.pending : 0);
    if (!j || !j.ok) { $('ml-cl-sum').textContent = ''; $('ml-cl').innerHTML = '<p class="ml-muted">' + esc(j?.error || 'Нет данных по жалобам.') + '</p>'; $('ml-cl-hist').innerHTML = ''; return; }
    const nd = j.near_dispute;
    $('ml-cl-near') && ($('ml-cl-near').innerHTML = nd && nd.near > 0 ? '<div class="ml-cl-near">Близко к медиации: <b>' + nd.near + '</b>' + (nd.min_h != null ? ' (мин. ' + Math.round(nd.min_h) + ' ч)' : '') + '</div>' : '');
    $('ml-cl-sum').innerHTML = 'Открытых: <b>' + j.open.length + '</b> · ждут вашего выбора: <b' + (j.pending ? ' class="ml-cl-red"' : '') + '>' + j.pending + '</b> · данные: ' + clWhen(j.generated_at);
    $('ml-cl').innerHTML = j.open.length ? clByNew(j.open).map((c) => clCard(c, false)).join('') : '<p class="ml-muted">Открытых жалоб нет.</p>';
    $('ml-cl-hist').innerHTML = j.history.length ? clByNew(j.history).map((c) => clCard(c, true)).join('') : '<p class="ml-muted">Закрытых жалоб в истории пока нет.</p>';
  }
  async function loadClaims() {
    try { const r = await authJson('/api/ml/claims'); CL = r.ok ? r.j : { ok: false, error: r.j.error || 'Нет доступа' }; }
    catch { CL = { ok: false, error: 'Нет связи с сервером' }; }
    renderClaims();
  }
  async function chooseClaim(e) {
    const b = e.target.closest('[data-cl]'); if (!b || clBusy) return;
    const c = CL?.open?.find((x) => x.id === b.dataset.cl), o = c?.options.find((x) => x.id === b.dataset.opt);
    if (!c || !o || !confirm('Жалоба №' + c.id + ': выбрать вариант ' + o.id + ' «' + o.title + '» (' + clBRL(o.cost_brl) + ')?\nВ Mercado Livre само ничего не уйдёт — выбор получат Лукас и координатор.')) return;
    clBusy = true; b.disabled = true;
    let r; try { r = await authJson('/api/ml/claims/choose', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ claim_id: c.id, option: o.id }) }); }
    catch { r = { ok: false, j: { error: 'Нет связи с сервером' } }; }
    clBusy = false;
    if (!r.ok) { b.disabled = false; const m = document.querySelector('[data-clmsg="' + CSS.escape(c.id) + '"]'); if (m) m.textContent = r.j.error || 'Не сохранилось'; return; }
    await loadClaims();
  }

  // ---- «Контент» — студия (владелец через координатора, 09.12): генератор на aigen + личная галерея истории аккаунта ----
  // Редактор и выбор в Истории включаются вместе с рестартом бэкенда (П0 10.12: на проде не показывать недостроенное)
  const CT_SEL_ON = true;
  let ctCont = null, ctSel = [], ctJobs = [], ctBusy = false, ctPoll = null, ctImage = null, ctFilter = 'all', ctAccount = '', ctViewId = null;
  const ctMine = new Map(); // свои задачи с этой страницы для оверлея «генерация…»: id → { mode, at }
  // i2v1312 (14.12): клиент muselab-1312 сам выходит с polling timeout через ~15,5 мин — оверлей держим дольше,
  // чтобы человек увидел понятную ошибку сервера, а не «дольше обычного».
  const CT_OV_LIMIT = { t2i: 5 * 60e3, i2i: 5 * 60e3, t2v: 12 * 60e3, i2v: 12 * 60e3, i2v1312: 20 * 60e3, slides: 20 * 60e3, edit: 40 * 60e3 };
  let ctOvFails = 0, ctOvClock = null;
  const ctCards = new Map(); // id → { sig, el } — не перерисовываем готовые карточки при опросе (видео/картинки не мигают)
  const CT_MODE_RU = { t2i: 'Изображение', i2i: 'Правка фото', t2v: 'Видео', i2v: 'Оживление фото', slides: 'Слайд-шоу', edit: 'Видеоредактор', batch: 'Массовая генерация фото' };
  const CT_HINT = {
    t2i: 'Опишите, что должно быть на картинке: объект, фон, свет, стиль. Обычно 10–40 секунд.',
    i2i: 'Загрузите фото и опишите, что изменить. Важно: точный редактор фото у провайдера сейчас недоступен, работает запасной — он рисует НОВУЮ картинку по описанию, исходное фото учитывается слабо или почти никак. Фото автоматически уменьшается до 512 px.',
    t2v: 'Опишите сцену и движение камеры. Короткий ролик, генерация 2–6 минут.',
    i2v: 'Загрузите фото и опишите, как оно должно ожить (движение, камера). Фото будет обрезано под формат по центру; 9:16 — максимальное качество. «Как у фото» — без обрезки, видео в пропорциях фото. Генерация 2–6 минут.',
    slides: 'Добавьте до 15 картинок, расставьте по порядку и выберите длительность показа и переход. Каждая картинка показывается целиком, без обрезки — по краям размытый фон из неё же. Музыка — по желанию. Собирается на сервере за 1–5 минут.',
    batch: 'Одно фото и до 10 промптов: каждый промпт — отдельная правка этого фото (как «Правка фото»). Задачи идут в очередь по одной, чтобы не перегружать сервер; каждая готовая картинка появляется в истории своей карточкой с подписью промпта. Ошибка одной не останавливает остальные.',
    edit: 'Соберите ролик из своих видео: из истории или с устройства. Порядок — перетаскиванием, видео разных форматов вписываются в кадр на размытом фоне. Два ползунка: громкость музыки и звука самих видео. Сборка на сервере примерно в 5–7 раз дольше длины ролика.',
  };
  // Подсказка под выбранный движок (координатор 14.12): текст CT_HINT.i2i про 512 px верен только для aigen.
  const CT_HINT_ENGINE = {
    'i2i:muselab': 'Загрузите фото и опишите, что изменить. Фото уходит в muselab оригиналом, без уменьшения; muselab сам перекомпонует кадр и не растягивает его.',
    'i2i:muselab-1312': 'Загрузите фото и опишите, что изменить: muselab-1312 сохраняет товар и меняет сцену, выход 9:16 1536×2752. Вторая фото (реф) — по желанию: одежда, предмет, стиль.',
  };
  // Формат: у t2i/t2v — родной набор aigen, у i2v — свой (сервер режет фото под него, см. prepI2v).
  // Выбор помним отдельно для каждого режима, чтобы переключение режимов не сбивало значение.
  const CT_ASPECTS = {
    t2: [['', 'по умолчанию'], ['1:1', '1:1 квадрат'], ['4:5', '4:5 пост'], ['9:16', '9:16 сторис / Reels'], ['16:9', '16:9 широкий'], ['3:2', '3:2'], ['2:3', '2:3']],
    edit: [['auto', 'как у первого видео'], ['9:16', '9:16 сторис / Reels'], ['1:1', '1:1 квадрат'], ['4:5', '4:5 пост'], ['16:9', '16:9 широкий']],
    slides: [['9:16', '9:16 сторис / Reels (1080×1920)'], ['1:1', '1:1 квадрат (1080×1080)'], ['4:5', '4:5 пост (1080×1350)'], ['16:9', '16:9 широкий (1920×1080)']],
    i2v: [['orig', 'как у фото (без обрезки)'], ['9:16', '9:16 сторис / Reels — лучшее качество'], ['1:1', '1:1 квадрат'], ['4:5', '4:5 пост'], ['3:4', '3:4'], ['16:9', '16:9 широкий']],
  };
  const ctAspectBy = { t2i: '', t2v: '', i2v: '9:16', slides: '9:16', edit: 'auto' };
  // Выбор движка (владелец 14.12): i2i — muselab/muselab-1312/aigen, t2i и i2v — aigen/muselab-1312.
  // Первый в списке — дефолт («всё как сейчас»); выбор помним по режимам, как формат.
  const CT_ENGINES = {
    i2i: [['muselab', 'muselab (старый)'], ['muselab-1312', 'muselab-1312 (новый)'], ['aigen', 'aigen']],
    t2i: [['aigen', 'aigen'], ['muselab-1312', 'muselab-1312 (новый)']],
    i2v: [['aigen', 'aigen'], ['muselab-1312', 'muselab-1312 (новый)']],
  };
  const ctEngineBy = { i2i: 'muselab', t2i: 'aigen', i2v: 'aigen' };
  let ctRefImage = null; // вторая фото (реф) для i2i muselab-1312
  const ctEngineOf = (mode) => CT_ENGINES[mode] ? (CT_ENGINES[mode].some(([k]) => k === ctEngineBy[mode]) ? ctEngineBy[mode] : CT_ENGINES[mode][0][0]) : null;
  function ctSetRef(dataUrl) {
    ctRefImage = dataUrl || null;
    $('ml-ct-ref-prev').hidden = !ctRefImage; $('ml-ct-ref-txt').hidden = !!ctRefImage; $('ml-ct-ref-clear').hidden = !ctRefImage;
    $('ml-ct-ref-prev').innerHTML = ctRefImage ? `<img src="${esc(ctRefImage)}" alt="Вторая фото (реф)">` : '';
    if (!ctRefImage) $('ml-ct-ref').value = '';
  }
  const ctAspectSet = (mode) => (mode === 'i2v' || mode === 'slides' || mode === 'edit' ? mode : mode === 't2i' || mode === 't2v' ? 't2' : null);
  function ctSetAspect(mode, v) {
    const set = ctAspectSet(mode);
    if (set && CT_ASPECTS[set].some(([k]) => k === (v || ''))) ctAspectBy[mode] = v || '';
  }
  // Рамка кропа поверх превью: что останется от фото в выбранном формате (та же геометрия, что
  // на сервере: бока — по центру, верх/низ — срез 1/3 сверху, 2/3 снизу).
  function ctDrawCrop() {
    const img = $('ml-ct-img-prev').querySelector('img'), fr = $('ml-ct-img-prev').querySelector('.ml-ct-crop');
    const note = $('ml-ct-crop-note'), mode = $('ml-ct-mode').value, a = mode === 'i2v' ? ctAspectBy.i2v : '';
    if (!fr || !img) { note.hidden = true; return; }
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!a || !iw || !ih) { fr.hidden = true; note.hidden = true; return; }
    if (a === 'orig') { fr.hidden = true; note.hidden = false; note.textContent = 'Сохраняется формат фото — ничего не обрезается'; return; }
    const [w, h] = a.split(':').map(Number), r = w / h;
    let fx = 0, fy = 0, fw = 1, fh = 1;
    if (iw / ih > r) { fw = (ih * r) / iw; fx = (1 - fw) / 2; } else { fh = iw / r / ih; fy = (1 - fh) / 3; }
    const cut = fw < 0.995 || fh < 0.995;
    fr.hidden = !cut;
    Object.assign(fr.style, { left: fx * 100 + '%', top: fy * 100 + '%', width: fw * 100 + '%', height: fh * 100 + '%' });
    note.hidden = false;
    note.textContent = cut ? `Видео ${a}: в кадр попадёт область в рамке` : `Фото уже ${a} — обрезки нет`;
  }
  const CT_STATUS_RU = { queued: 'в очереди', running: 'создаётся…', done: 'готово', error: 'ошибка' };
  const ctIsVid = (m) => m === 't2v' || m === 'i2v' || m === 'slides' || m === 'edit';
  const ctNeedsImg = (m) => m === 'i2i' || m === 'i2v' || m === 'batch';
  function ctSetImage(dataUrl) {
    ctImage = dataUrl || null;
    $('ml-ct-img-prev').hidden = !ctImage; $('ml-ct-drop-txt').hidden = !!ctImage; $('ml-ct-img-clear').hidden = !ctImage;
    $('ml-ct-img-prev').innerHTML = ctImage ? `<span class="ml-ct-crop-wrap"><img src="${esc(ctImage)}" alt="Исходное фото"><i class="ml-ct-crop" hidden></i></span>` : '';
    if (!ctImage) $('ml-ct-img').value = '';
    const img = $('ml-ct-img-prev').querySelector('img');
    if (img) img.addEventListener('load', ctDrawCrop);
    ctDrawCrop();
  }
  function ctSyncForm() {
    const mode = $('ml-ct-mode').value;
    document.querySelectorAll('[data-ct-mode]').forEach((b) => { const on = b.dataset.ctMode === mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
    $('ml-ct-mode-hint').textContent = CT_HINT[mode] || '';
    $('ml-ct-img-l').hidden = !ctNeedsImg(mode);
    $('ml-ct-img-hist').hidden = !ctNeedsImg(mode);
    const bt = mode === 'batch';
    $('ml-ct-bt').hidden = !bt; $('ml-ct-prompt').hidden = bt;
    if (bt) ctBtRender();
    const eng = ctEngineOf(mode);
    $('ml-ct-engine-row').hidden = !eng;
    if (eng && $('ml-ct-engine').dataset.mode !== mode) {
      $('ml-ct-engine').innerHTML = CT_ENGINES[mode].map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('');
      $('ml-ct-engine').dataset.mode = mode;
    }
    if (eng) $('ml-ct-engine').value = eng;
    $('ml-ct-mode-hint').textContent = CT_HINT_ENGINE[mode + ':' + eng] || CT_HINT[mode] || '';
    const is1312 = eng === 'muselab-1312';
    $('ml-ct-ref-l').hidden = !(mode === 'i2i' && is1312);
    $('ml-ct-duration-row').hidden = !(mode === 'i2v' && is1312);
    $('ml-ct-t2i-opts').hidden = mode !== 't2i' || is1312;
    $('ml-ct-quality-l').hidden = mode !== 't2i' || is1312;
    const set = ctAspectSet(mode);
    $('ml-ct-aspect-row').hidden = !set || (mode === 't2i' && is1312); // t2i-1312: формат не передаём (команда — текст + --output)
    if (set && $('ml-ct-aspect').dataset.set !== set) {
      $('ml-ct-aspect').innerHTML = CT_ASPECTS[set].map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('');
      $('ml-ct-aspect').dataset.set = set;
    }
    if (set) $('ml-ct-aspect').value = ctAspectBy[mode];
    ctDrawCrop();
    const sl = mode === 'slides', ed = mode === 'edit';
    $('ml-ct-sl').hidden = !sl; $('ml-ct-ed').hidden = !ed;
    $('ml-ct-prompt-l').textContent = sl || ed ? 'Подпись (необязательно)' : bt ? 'Промпты — каждый станет отдельной картинкой' : 'Описание (промпт)';
    $('ml-ct-prompt').placeholder = sl || ed ? 'Например: новая коллекция сумок — для себя, в истории' : 'Например: сумка из коричневой кожи на мраморном столе, мягкий дневной свет, студийная фотография';
    if (sl) ctSlRender();
    if (ed) ctEdRender();
    $('ml-ct-go').textContent = bt ? 'Старт' : sl ? 'Собрать видео' : ed ? 'Склеить видео' : ctIsVid(mode) ? 'Создать видео' : 'Создать изображение';
  }
  // Массовая генерация фото (владелец 12.12): одно фото + до 10 промптов → столько же задач i2i в штатную
  // очередь (полоса серийная — muselab получает их по одной). ctBtRun — счётчик готово N/M по id своих задач.
  const CT_BT_MAX = 10;
  let ctBt = [''], ctBtRun = null;
  function ctBtRender() {
    const box = $('ml-ct-bt-list'), n = ctBt.length;
    box.innerHTML = ctBt.map((v, k) => `<div class="ml-ct-bt-it"><span aria-hidden="true">${k + 1}</span><textarea data-bt="${k}" rows="2" maxlength="2000" aria-label="Промпт ${k + 1}" placeholder="${k ? 'Ещё вариант: что изменить на фото' : 'Например: тот же товар на мраморном столе, мягкий дневной свет'}">${esc(v)}</textarea>`
      + (n > 1 ? `<button type="button" class="ml-ct-x" data-bt-x="${k}" aria-label="Убрать промпт ${k + 1}" title="Убрать">×</button>` : '') + '</div>').join('');
    $('ml-ct-bt-add').disabled = n >= CT_BT_MAX;
    $('ml-ct-bt-add-n').textContent = n >= CT_BT_MAX ? `максимум ${CT_BT_MAX} промптов` : `ещё промпт · ${n}/${CT_BT_MAX}`;
  }
  // «В форму» в этом режиме: промпт карточки — в первое пустое поле (или новое, если есть место)
  function ctBtPut(text) {
    let k = ctBt.findIndex((v) => !v.trim());
    if (k < 0 && ctBt.length < CT_BT_MAX) { ctBt.push(''); k = ctBt.length - 1; }
    if (k < 0) k = ctBt.length - 1;
    ctBt[k] = text || ''; ctBtRender();
  }
  function ctBtStatus() {
    const st = $('ml-ct-bt-st');
    if (!ctBtRun) { st.hidden = true; return false; }
    let done = 0, err = ctBtRun.fail, gone = 0;
    for (const id of ctBtRun.ids) { const j = ctJobs.find((x) => x.id === id); if (!j) { gone++; continue; } if (j.status === 'done') { if (j.note) err++; else done++; } else if (j.status === 'error') err++; }
    const left = ctBtRun.sending ? 1 : ctBtRun.m - done - err - gone; // удалённую из истории задачу не ждём
    st.hidden = false;
    st.textContent = `Готово ${done}/${ctBtRun.m}` + (err ? ` · ошибок: ${err}` : '') + (ctBtRun.sending ? ' · отправка…' : left > 0 ? ` · в очереди и в работе: ${left}` : ' — все задачи завершены, результаты в истории ниже');
    return left > 0;
  }
  // «Из истории» для исходного фото: готовые картинки своего аккаунта, выбор одним нажатием
  function ctImgPick() {
    const list = ctJobs.filter((j) => j.status === 'done' && j.result && !j.note && !ctIsVid(j.mode));
    $('ml-ct-ipick-list').innerHTML = list.length
      ? list.map((j) => `<button type="button" class="ml-ct-pick-it" data-ipick="${esc(j.id)}" title="${esc(j.prompt || '')}"><img src="${esc(j.result)}" alt="${esc(j.prompt || CT_MODE_RU[j.mode] || '')}" loading="lazy"><small>${esc(CT_MODE_RU[j.mode] || j.mode)} · ${esc(when(j.created_at) || '')}</small></button>`).join('')
      : '<p class="ml-muted">В истории пока нет готовых картинок.</p>';
    const d = $('ml-ct-ipick'); if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  }
  async function ctImgPickTake(id) {
    const j = ctJobs.find((x) => x.id === id); if (!j) return;
    $('ml-ct-msg').textContent = 'Подставляю картинку из истории…';
    try {
      const r = await fetch(j.result, { credentials: 'same-origin' }); if (!r.ok) throw new Error();
      const im = await ctImgNorm(await r.blob(), 'картинка из истории');
      ctSetImage(await ctReadImage(new Blob([im.blob], { type: im.type }))); ctCont = null;
      $('ml-ct-msg').textContent = 'Фото из истории подставлено';
    } catch { $('ml-ct-msg').textContent = 'Не удалось загрузить картинку из истории'; }
  }
  function ctReadImage(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('read'));
      fr.readAsDataURL(file);
    });
  }
  async function ctTakeFile(f) {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { $('ml-ct-msg').textContent = 'Нужен jpeg, png или webp'; return; }
    if (f.size > 12 * 1024 * 1024) { $('ml-ct-msg').textContent = 'Фото больше 12 МБ'; return; }
    try { ctSetImage(await ctReadImage(f)); $('ml-ct-msg').textContent = ''; }
    catch { $('ml-ct-msg').textContent = 'Не удалось прочитать файл'; }
  }
  const ctDl = (u) => u + (u.includes('?') ? '&' : '?') + 'dl=1';
  // ---- «Слайд-шоу»: кадры по порядку (drag, стрелки, ×), музыка с громкостью; файлы уходят в POST /upload при сборке ----
  const CT_SL_MAX = 15;
  // переходы слайд-шоу (владелец через координатора, 12.12): порядок = порядок плиток в выборе; GIF — /api/ml/content/trans/<имя>.gif
  const CT_SL_TT = { fade: 'плавно', dissolve: 'растворение', fadeblack: 'через чёрный', fadewhite: 'через белый',
    wipeleft: 'шторка ←', wiperight: 'шторка →', wipeup: 'шторка ↑', wipedown: 'шторка ↓',
    slideleft: 'сдвиг ←', slideright: 'сдвиг →', slideup: 'сдвиг ↑', slidedown: 'сдвиг ↓', smoothleft: 'мягкий сдвиг ←', smoothright: 'мягкий сдвиг →',
    circleopen: 'круг раскрытие', circleclose: 'круг закрытие', radial: 'радар', diagtl: 'диагональ',
    pixelize: 'пиксели', zoomin: 'увеличение', hblur: 'размытие', squeezeh: 'сжатие', hlslice: 'полосы',
    kenburns: 'наезд и растворение', none: 'встык, без перехода' };
  const ctTtGif = (t) => '/api/ml/content/trans/' + t + '.gif';
  // ctSlides[k].tt — свой переход на смене (k−1)→k (едет вместе с кадром при перестановке), '' = общий
  let ctSlides = [], ctMusic = null, ctSlDrag = -1, ctTpickK = -1;
  // превью — уменьшенный data:-URL: CSP страницы пускает картинки только 'self' и data:, blob: она режет (были чёрные кадры)
  const ctSlItem = (blob, name) => { const it = { blob, name: name || 'кадр', url: '' }; ctSlThumb(it); return it; };
  async function ctSlThumb(it) {
    try {
      const bm = await createImageBitmap(it.blob), k = Math.min(1, 240 / Math.max(bm.width, bm.height)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bm.width * k)); c.height = Math.max(1, Math.round(bm.height * k));
      c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height); bm.close?.();
      it.url = c.toDataURL('image/jpeg', 0.8);
    } catch { return; }
    if (ctSlides.includes(it)) ctSlRender();
  }
  function ctSlAdd(files) {
    const msg = [];
    for (const f of files) {
      if (ctSlides.length >= CT_SL_MAX) { msg.push(`не больше ${CT_SL_MAX} картинок`); break; }
      if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { msg.push(`${f.name || 'файл'}: нужен jpeg, png или webp`); continue; }
      if (f.size > 12 * 1024 * 1024) { msg.push(`${f.name || 'файл'}: больше 12 МБ`); continue; }
      ctSlides.push(ctSlItem(f, f.name));
    }
    $('ml-ct-msg').textContent = msg.join('; ');
    ctSlRender();
  }
  function ctSlMove(from, to) {
    if (from === to || from < 0 || to < 0 || from >= ctSlides.length || to >= ctSlides.length) return;
    const [it] = ctSlides.splice(from, 1); ctSlides.splice(to, 0, it); ctSlRender();
  }
  function ctSlRemove(k) { ctSlides.splice(k, 1); ctSlRender(); }
  function ctSlClear() { ctSlides = []; ctSetMusic(null); ctSlRender(); }
  function ctSetMusic(blob, name) {
    ctMusic = blob ? { blob, name: name || 'музыка' } : null;
    $('ml-ct-sl-mus-n').textContent = ctMusic ? ctMusic.name : '';
    $('ml-ct-sl-mus-x').hidden = !ctMusic; $('ml-ct-sl-vol-l').hidden = !ctMusic;
    $('ml-ct-sl-mus-b').textContent = ctMusic ? 'Заменить' : 'Выбрать файл';
    if (!ctMusic) $('ml-ct-sl-mus').value = '';
    ctSlTotal();
  }
  function ctSlTotal() {
    const n = ctSlides.length, dur = Number($('ml-ct-sl-dur').value) || 3, tt = $('ml-ct-sl-tt').value;
    $('ml-ct-sl-tt-b').innerHTML = `<img src="${ctTtGif(tt)}" alt=""><span>${esc(CT_SL_TT[tt] || tt)}</span><small>сменить</small>`;
    $('ml-ct-sl-tr-l').hidden = tt === 'none' && !ctSlides.some((it, k) => k && it.tt && it.tt !== 'none');
    $('ml-ct-sl-total').textContent = n ? `Итог: ${n} кадр. × ${dur} с ≈ ${Math.round(n * dur * 10) / 10} с видео${ctMusic ? ', музыка обрежется по длине и плавно затихнет в конце' : ''}` : '';
  }
  function ctSlRender() {
    const n = ctSlides.length;
    const gt = $('ml-ct-sl-tt').value;
    $('ml-ct-sl-list').innerHTML = ctSlides.map((it, k) => (k ? `<button type="button" class="ml-ct-sl-tc${it.tt ? ' own' : ''}" data-tc="${k}" aria-label="Переход между кадрами ${k} и ${k + 1}: ${esc(CT_SL_TT[it.tt || gt] || '')}${it.tt ? '' : ' (общий)'}">`
      + `<img src="${ctTtGif(it.tt || gt)}" alt=""><span>⇄</span><small>${it.tt ? esc(CT_SL_TT[it.tt] || it.tt) : 'общий'}</small></button>` : '')
      + `<div class="ml-ct-sl-it" draggable="true" data-sl="${k}" title="${esc(it.name)}">`
      + (it.url ? `<img src="${esc(it.url)}" alt="Кадр ${k + 1}">` : '') + `<span class="ml-ct-sl-n">${k + 1}</span><span class="ml-ct-sl-bar">`
      + `<button type="button" data-sl-mv="-1" aria-label="Раньше" ${k ? '' : 'disabled'}>←</button>`
      + `<button type="button" data-sl-x aria-label="Убрать кадр ${k + 1}">×</button>`
      + `<button type="button" data-sl-mv="1" aria-label="Позже" ${k < n - 1 ? '' : 'disabled'}>→</button></span></div>`).join('')
      + (n < CT_SL_MAX ? `<label for="ml-ct-sl-in" class="ml-ct-sl-add"><b>+</b><span class="ml-small">${n ? 'ещё фото' : 'добавить фото'}</span><span class="ml-small ml-muted">${n}/${CT_SL_MAX}</span></label>` : '');
    ctSlTotal();
  }
  // выбор перехода: k = −1 — общий, k ≥ 1 — смена (k−1)→k; плитка = GIF 96 px + подпись
  function ctTpick(k) {
    ctTpickK = k;
    const gt = $('ml-ct-sl-tt').value, cur = k < 0 ? gt : ctSlides[k]?.tt || '';
    $('ml-ct-tpick-t').textContent = k < 0 ? 'Общий переход — для всех смен без своего' : `Переход: кадр ${k} → кадр ${k + 1}`;
    const tile = (t, lbl, on) => `<button type="button" class="ml-ct-tp-it${on ? ' on' : ''}" data-tp="${t}" aria-pressed="${on}"><img src="${ctTtGif(t || gt)}" alt="" loading="lazy" width="96" height="96"><span>${esc(lbl)}</span></button>`;
    $('ml-ct-tpick-list').innerHTML = (k < 0 ? '' : tile('', 'как общий: ' + (CT_SL_TT[gt] || gt), !cur))
      + Object.keys(CT_SL_TT).map((t) => tile(t, CT_SL_TT[t], cur === t)).join('');
    $('ml-ct-tpick').showModal();
    $('ml-ct-tpick-list').querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  function ctTpickTake(t) {
    const k = ctTpickK;
    if (k < 0) $('ml-ct-sl-tt').value = t || 'fade'; else if (ctSlides[k]) ctSlides[k].tt = t;
    $('ml-ct-tpick').close(); ctSlRender();
  }
  // П0 10.12: у владельца кадр с расширением .jpg внутри был другим форматом — браузер ставит тип по расширению,
  // сервер сверяет сигнатуру и отвечал «файл не похож на картинку jpg», сборка обрывалась. Теперь тип берём
  // по первым байтам; не jpeg/png/webp (avif, gif, bmp…) — перекодируем в JPEG; не читается — ошибка с именем кадра.
  // Кадр слайд-шоу: тип по сигнатуре (не по расширению) и пережатие до 1920 px, JPEG 0,85 —
  // на медленной исходящей сети (у владельца ~40 КБ/с) это секунды вместо ~10 с на фото.
  async function ctImgNorm(blob, name) {
    const h = new Uint8Array(await blob.slice(0, 12).arrayBuffer()), t = (a, b) => String.fromCharCode(...h.slice(a, b));
    const real = h[0] === 0xff && h[1] === 0xd8 ? 'image/jpeg' : t(1, 4) === 'PNG' ? 'image/png' : t(0, 4) === 'RIFF' && t(8, 12) === 'WEBP' ? 'image/webp' : '';
    if (real && blob.size <= 250e3) return { blob, type: real };
    try {
      const bm = await createImageBitmap(blob), k = Math.min(1, 1920 / Math.max(bm.width, bm.height)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bm.width * k)); c.height = Math.max(1, Math.round(bm.height * k));
      const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bm, 0, 0, c.width, c.height); bm.close?.();
      const jb = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
      if (jb && jb.size && (!real || jb.size < blob.size)) return { blob: jb, type: 'image/jpeg' };
    } catch {}
    if (real) return { blob, type: real };
    throw new Error(`«${name || 'кадр'}»: формат картинки не поддерживается — сохраните её как JPEG или PNG`);
  }
  async function ctSlUpload(blob, type) {
    const r = await authJson('/api/ml/content/upload', { method: 'POST', headers: { 'Content-Type': type || blob.type || 'application/octet-stream' }, body: blob });
    if (!r.ok || !r.j.ok) throw new Error(r.j.error || 'ошибка ' + r.status);
    return r.j.id;
  }
  // Тип музыки по расширению, если браузер его не дал (бывает у .m4a/.aac)
  const ctAudioType = (b, name) => b.type || ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac' })[String(name || '').split('.').pop().toLowerCase()] || '';
  // ---- «Видеоредактор» (владелец через координатора, 10.12): клипы из истории ({job}) и с устройства ({u}) по порядку,
  // переход, музыка и два ползунка — громкость музыки и родного звука видео (микс на сервере, не мьют).
  // Файл с устройства грузится сразу при добавлении: сервер отдаёт длительность, размер, звук и постер.
  // Метка загрузки одноразовая — после удачной склейки файл при следующей сборке грузится заново.
  const CT_ED_MAX = 20, CT_ED_TOTAL = 300, CT_ED_MB = 100;
  let ctEd = [], ctEdMusic = null, ctEdDrag = -1, ctEdVnatTouched = false, ctEdKey = 0, ctEdQ = Promise.resolve(), ctEdPicked = [];
  const ctFmtSec = (t) => { const s = Math.round(Number(t) || 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const ctVidType = (f) => f.type || ({ mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' })[String(f.name || '').split('.').pop().toLowerCase()] || '';
  const ctEdSetRange = (id, v) => { $(id).value = v; $(id + '-o').textContent = $(id).value + ' %'; };
  function ctEdAddFiles(files) {
    const msg = [];
    for (const f of files) {
      if (ctEd.length >= CT_ED_MAX) { msg.push(`не больше ${CT_ED_MAX} видео`); break; }
      const type = ctVidType(f);
      if (!/^video\/(mp4|quicktime|webm)$/.test(type)) { msg.push(`${f.name || 'файл'}: нужен mp4, mov или webm`); continue; }
      if (f.size > CT_ED_MB * 1024 * 1024) { msg.push(`${f.name || 'файл'}: больше ${CT_ED_MB} МБ`); continue; }
      const it = { key: ++ctEdKey, src: 'file', blob: f, type, name: f.name || 'видео' };
      ctEd.push(it); ctEdUpload(it);
    }
    $('ml-ct-msg').textContent = msg.join('; ');
    ctEdRender();
  }
  // загрузки идут по одной: десяток файлов по 100 МБ разом забил бы канал и сервер
  function ctEdUpload(it) {
    it.state = 'wait'; it.err = ''; it.u = null;
    it.p = ctEdQ.then(async () => {
      if (!ctEd.includes(it)) return;
      it.state = 'up'; ctEdRender();
      try {
        // тип по сигнатуре, а не по расширению/заголовку: webm, отданный сервером обратно («В форму»), иначе уходил как mp4
        const h = new Uint8Array(await it.blob.slice(0, 4).arrayBuffer());
        if (h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3) it.type = 'video/webm';
        else if (it.type === 'video/webm') it.type = 'video/mp4';
        const r = await authJson('/api/ml/content/upload', { method: 'POST', headers: { 'Content-Type': it.type }, body: it.blob });
        if (!r.ok || !r.j.ok) throw new Error(r.j.error || (r.status === 413 ? `файл больше ${CT_ED_MB} МБ` : 'ошибка ' + r.status));
        Object.assign(it, { u: r.j.id, used: false, dur: r.j.dur, w: r.j.w, h: r.j.h, audio: r.j.audio, poster: r.j.poster || it.poster, state: 'ok' });
      } catch (e) { it.state = 'err'; it.err = e.message === '401' ? 'нужен вход' : e.message || 'нет связи'; }
      if (ctEd.includes(it)) ctEdRender();
    });
    ctEdQ = it.p.catch(() => {});
    return it.p;
  }
  function ctEdAddJobs(ids) {
    let skip = 0, full = false;
    for (const id of ids) {
      const j = ctJobs.find((x) => x.id === id);
      if (!j || j.status !== 'done' || !j.result || !ctIsVid(j.mode)) { skip++; continue; }
      if (ctEd.length >= CT_ED_MAX) { full = true; break; }
      ctEd.push({ key: ++ctEdKey, src: 'job', job: j.id, url: j.result, name: j.prompt || CT_MODE_RU[j.mode] || 'видео', dur: j.mode === 'edit' ? j.params?.total || null : null, state: 'ok' });
    }
    ctEdRender();
    $('ml-ct-msg').textContent = full ? `Не больше ${CT_ED_MAX} видео — лишние не добавлены` : skip ? `${skip} не добавлено: нужны готовые видео` : 'Видео добавлено в редактор';
  }
  function ctEdMove(from, to) {
    if (from === to || from < 0 || to < 0 || from >= ctEd.length || to >= ctEd.length) return;
    const [it] = ctEd.splice(from, 1); ctEd.splice(to, 0, it); ctEdRender();
  }
  function ctEdRemove(k) { ctEd.splice(k, 1); ctEdRender(); }
  function ctEdSetMusic(blob, name) {
    ctEdMusic = blob ? { blob, name: name || 'музыка' } : null;
    $('ml-ct-ed-mus-n').textContent = ctEdMusic ? ctEdMusic.name : '';
    $('ml-ct-ed-mus-x').hidden = !ctEdMusic; $('ml-ct-ed-vol-l').hidden = !ctEdMusic;
    $('ml-ct-ed-mus-b').textContent = ctEdMusic ? 'Заменить' : 'Выбрать файл';
    if (!ctEdMusic) $('ml-ct-ed-mus').value = '';
    // родной звук: под музыку 20 %, без неё 100 % — пока человек сам не тронул ползунок
    if (!ctEdVnatTouched) ctEdSetRange('ml-ct-ed-vnat', ctEdMusic ? 20 : 100);
    ctEdTotal();
  }
  function ctEdTotal() {
    const n = ctEd.length, tt = $('ml-ct-ed-tt').value, el = $('ml-ct-ed-total');
    $('ml-ct-ed-tr-l').hidden = tt === 'none';
    if (!n) { el.textContent = ''; el.classList.remove('ml-warn'); return; }
    const durs = ctEd.map((it) => Number(it.dur) || 0), known = durs.every((d) => d > 0);
    const tr = tt === 'none' || n < 2 ? 0 : Math.min(Number($('ml-ct-ed-tr').value) || 0.5, Math.min(...durs) / 2);
    const total = durs.reduce((a, b) => a + b, 0) - tr * (n - 1), over = known && total > CT_ED_TOTAL + 0.5;
    el.textContent = `${n} видео · ` + (known ? `итог ≈ ${ctFmtSec(total)}` : 'длительность уточняется…')
      + (over ? ` — больше ${ctFmtSec(CT_ED_TOTAL)}, уберите часть видео` : '') + (ctEdMusic ? ' · музыка обрежется по длине и плавно затихнет в конце' : '');
    el.classList.toggle('ml-warn', over);
  }
  function ctEdRender() {
    const n = ctEd.length;
    $('ml-ct-ed-list').innerHTML = ctEd.map((it, k) => `<div class="ml-ct-sl-it" draggable="true" data-ed="${k}" title="${esc(it.name)}">`
      + (it.src === 'job' ? `<video src="${esc(it.url)}#t=0.1" preload="metadata" muted playsinline data-ed-v="${it.key}"></video>` : it.poster ? `<img src="${esc(it.poster)}" alt="Видео ${k + 1}">` : '')
      + `<span class="ml-ct-sl-n">${k + 1}</span>` + (it.dur ? `<span class="ml-ct-ed-d">${ctFmtSec(it.dur)}</span>` : '')
      + (it.state === 'err' ? `<span class="ml-ct-ed-st err">${esc(it.err)}</span>` : it.state === 'up' ? '<span class="ml-ct-ed-st">загрузка…</span>' : it.state === 'wait' ? '<span class="ml-ct-ed-st">в очереди</span>' : '')
      + `<span class="ml-ct-sl-bar"><button type="button" data-ed-mv="-1" aria-label="Раньше" ${k ? '' : 'disabled'}>←</button>`
      + `<button type="button" data-ed-x aria-label="Убрать видео ${k + 1}">×</button>`
      + `<button type="button" data-ed-mv="1" aria-label="Позже" ${k < n - 1 ? '' : 'disabled'}>→</button></span></div>`).join('')
      + (n < CT_ED_MAX ? `<label for="ml-ct-ed-in" class="ml-ct-sl-add"><b>+</b><span class="ml-small">${n ? 'ещё видео' : 'видео с устройства'}</span><span class="ml-small ml-muted">${n}/${CT_ED_MAX}</span></label>` : '');
    ctEdTotal();
  }
  // «Из истории»: готовые видео своего аккаунта с галочками; порядок добавления — порядок отметки
  function ctEdPick() {
    const list = ctJobs.filter((j) => j.status === 'done' && j.result && ctIsVid(j.mode));
    ctEdPicked = [];
    $('ml-ct-pick-list').innerHTML = list.length
      ? list.map((j) => `<label class="ml-ct-pick-it" title="${esc(j.prompt || '')}"><video src="${esc(j.result)}#t=0.1" preload="metadata" muted playsinline></video><input type="checkbox" value="${esc(j.id)}" aria-label="${esc(j.prompt || CT_MODE_RU[j.mode] || '')}"><small>${esc(CT_MODE_RU[j.mode] || j.mode)} · ${esc(when(j.created_at) || '')}</small></label>`).join('')
      : '<p class="ml-muted">В истории пока нет готовых видео.</p>';
    ctEdPickSync();
    const d = $('ml-ct-pick'); if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  }
  function ctEdPickSync() {
    $('ml-ct-pick-list').querySelectorAll('.ml-ct-pick-it').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
    const room = CT_ED_MAX - ctEd.length, n = ctEdPicked.length;
    $('ml-ct-pick-n').textContent = room <= 0 ? `В редакторе уже ${CT_ED_MAX} видео` : n ? `Выбрано: ${n}${n > room ? ` — поместится ${room}` : ''}. Добавятся в порядке отметки.` : 'Отметьте видео галочками';
    $('ml-ct-pick-go').disabled = !n || room <= 0;
  }
  // «В форму» для задачи редактора: клипы, порядок и настройки возвращаются. Клип из истории, который ещё
  // жив, — ссылкой на задачу; остальное скачивается и загружается заново (метки одноразовые).
  let ctEdFillSeq = 0;
  async function ctEdFill(j) {
    const seq = ++ctEdFillSeq, p = j.params || {};
    $('ml-ct-ed-tt').value = p.ttype || 'none'; $('ml-ct-ed-tr').value = p.trans || 0.5;
    ctEdSetRange('ml-ct-ed-vol', p.vol ?? 70);
    $('ml-ct-msg').textContent = 'Подставляю видео…';
    const get = (u) => fetch(u, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    const items = []; let lost = 0;
    for (const [k, c] of (j.clips || []).entries()) {
      const src = c.from && ctJobs.find((x) => x.id === c.from && x.status === 'done' && x.result);
      if (src) { items.push({ key: ++ctEdKey, src: 'job', job: src.id, url: src.result, name: src.prompt || 'видео', dur: c.dur, state: 'ok' }); continue; }
      const b = await get(c.url);
      if (seq !== ctEdFillSeq) return;
      if (!b) { lost++; continue; }
      const type = /^video\/(mp4|quicktime|webm)$/.test(b.type) ? b.type : 'video/mp4';
      items.push({ key: ++ctEdKey, src: 'file', blob: b, type, name: 'видео ' + (k + 1), dur: c.dur });
    }
    const mus = j.audio ? await get(j.audio) : null;
    if (seq !== ctEdFillSeq) return;
    ctEd = items;
    for (const it of items) if (it.src === 'file') ctEdUpload(it);
    ctEdSetMusic(mus, mus ? 'музыка из ролика' : '');
    ctEdVnatTouched = true; ctEdSetRange('ml-ct-ed-vnat', p.vnat ?? (mus ? 20 : 100));
    ctEdRender();
    $('ml-ct-msg').textContent = lost ? `Подставлено, но ${lost} видео загрузить не удалось` : 'Видео и настройки подставлены — можно поправить и склеить';
  }
  function ctParamsTxt(j) {
    const p = j.params || {}, out = [];
    if (j.mode === 'slides') {
      if (p.count) out.push(p.count + ' кадр.');
      if (p.dur) out.push(p.dur + ' с на кадр');
      if (p.ttypes && p.trans) out.push('переходы: ' + p.ttypes.map((t) => CT_SL_TT[t || p.ttype] || t || p.ttype).join(' · ') + ', ' + p.trans + ' с');
      else out.push(p.ttype === 'none' || !p.trans ? 'без переходов' : 'переход ' + (CT_SL_TT[p.ttype] || p.ttype) + ' ' + p.trans + ' с');
      if (j.audio) out.push('с музыкой');
    }
    if (j.mode === 'edit') {
      if (p.count) out.push(p.count + ' видео');
      if (p.total) out.push('итог ' + ctFmtSec(p.total));
      out.push(p.ttype === 'none' || !p.trans ? 'встык' : 'переход ' + (CT_SL_TT[p.ttype] || p.ttype) + ' ' + p.trans + ' с');
      if (j.audio) out.push('музыка ' + (p.vol ?? 70) + ' %');
      out.push('звук видео ' + (p.vnat ?? 100) + ' %');
    }
    if (p.engine) out.push('движок ' + p.engine);
    if (p.duration) out.push('длительность ' + p.duration + ' с');
    if (p.has_ref) out.push('со второй фото (реф)');
    if (p.aspect) out.push('формат ' + (p.aspect === 'orig' ? 'как у фото' : p.aspect === 'auto' ? 'как у первого видео' : p.aspect));
    if (p.quality) out.push('качество ' + p.quality);
    if (p.model) out.push('модель ' + p.model);
    if (p.seed != null) out.push('seed ' + p.seed);
    if (p.negative) out.push('без: ' + p.negative);
    return out.join(' · ');
  }
  function ctDur(j) {
    if (!j.started_at || !j.finished_at) return '';
    const s = Math.round((new Date(j.finished_at) - new Date(j.started_at)) / 1000);
    return s > 0 ? (s >= 60 ? Math.floor(s / 60) + ' мин ' + (s % 60) + ' с' : s + ' с') : '';
  }
  // «Удалить»: идущую генерацию сервер не удаляет (409) — кнопка видна, но выключена до завершения
  function ctDelBtn(j) {
    const run = j.status === 'running';
    return `<button type="button" class="ml-btn-sm ml-ct-ghost ml-ct-del" data-ct-del="${esc(j.id)}"${run ? ' disabled title="Задача ещё создаётся — удалить можно после завершения"' : ' title="Удалить задачу и её файлы"'}>Удалить</button>`;
  }
  function ctCardHtml(j) {
    const vid = ctIsVid(j.mode);
    let media;
    if (j.status === 'done' && j.result) {
      media = vid
        ? `<video src="${esc(j.result)}#t=0.1" preload="metadata" muted playsinline></video><span class="ml-ct-play" aria-hidden="true">▶</span>`
        : `<img src="${esc(j.result)}" alt="" loading="lazy">`;
    } else if (j.status === 'error') {
      media = `<span class="ml-ct-ph ml-ct-ph-err">⚠<small>${esc(j.error || 'ошибка генерации')}</small></span>`;
    } else {
      media = `<span class="ml-ct-ph"><span class="ml-ct-spin" aria-hidden="true"></span><small>${esc(CT_STATUS_RU[j.status] || j.status)}</small></span>`;
    }
    const open = j.status === 'done' ? ` data-ct-open="${esc(j.id)}" role="button" tabindex="0" aria-label="Открыть крупно"` : '';
    const act = (j.status === 'done' ? `<a class="ml-btn-sm" href="${esc(ctDl(j.result))}" download>Скачать</a>` : '')
      + (j.status === 'done' || j.status === 'error' ? `<button type="button" class="ml-btn-sm" data-ct-repeat="${esc(j.id)}">Повторить</button>` : '')
      + `<button type="button" class="ml-btn-sm ml-ct-ghost" data-ct-form="${esc(j.id)}" title="Подставить в открытую форму: описание, а для «Правки фото» / «Оживить фото» — и эту картинку (у видео — предпоследний кадр) как исходник">В форму</button>`
      + (j.status === 'done' && j.result && !vid ? `<button type="button" class="ml-btn-sm ml-ct-ghost" data-ct-sl="${esc(j.id)}" title="Добавить кадром в слайд-шоу">В слайд-шоу</button>` : '')
      + ctDelBtn(j);
    return `<div class="ml-ct-thumb${vid ? ' is-vid' : ''}"${open}>${media}`
      + `<span class="ml-ct-badge m-${esc(j.mode)}">${esc(j.splice ? 'Склейка-продолжение' : CT_MODE_RU[j.mode] || j.mode)}</span>`
      + (j.status !== 'done' ? `<span class="ml-ct-st st-${esc(j.status)}">${esc(CT_STATUS_RU[j.status] || j.status)}</span>` : '')
      + (j.input ? `<img class="ml-ct-src" src="${esc(j.input)}" alt="исходник" loading="lazy">` : '')
      + (CT_SEL_ON && j.status !== 'running' ? `<label class="ml-ct-selbox" title="Выбрать"><input type="checkbox" data-ct-sel="${esc(j.id)}" aria-label="Выбрать"${ctSel.includes(j.id) ? ' checked' : ''}></label>` : '')
      + `</div><div class="ml-ct-info"><p class="ml-ct-prompt" title="${esc(j.prompt || '')}">${esc(j.prompt || '')}</p>`
      + `<p class="ml-ct-date">${esc(when(j.created_at) || '')}${ctDur(j) ? ' · ' + esc(ctDur(j)) : ''}</p>`
      + (j.status === 'done' && j.note ? `<p class="ml-ct-note" style="margin:4px 0 0;font-size:12.5px;line-height:1.35;color:var(--bad)">⚠ ${esc(j.note)}</p>` : '')
      + `<div class="ml-ct-act">${act}</div></div>`;
  }
  function renderContentJobs() {
    const box = $('ml-ct-jobs');
    $('ml-ct-account').textContent = ctAccount ? '— ' + ctAccount : '';
    const list = ctJobs.filter((j) => ctFilter === 'all' || (ctFilter === 'vid') === ctIsVid(j.mode));
    ctSel = ctSel.filter((id) => ctJobs.some((j) => j.id === id && j.status !== 'running'));
    if (!list.length) {
      ctCards.clear(); ctSelSync();
      box.innerHTML = `<p class="ml-muted ml-ct-empty">${ctJobs.length ? 'В этом фильтре пока ничего нет.' : 'Здесь появятся ваши изображения и видео. Создайте первое в форме выше.'}</p>`;
      return;
    }
    for (const n of [...box.children]) if (!n.classList.contains('ml-ct-card')) n.remove();
    const seen = new Set();
    let prev = null;
    for (const j of list) {
      seen.add(j.id);
      const sig = j.status + '|' + (j.error || '') + '|' + (j.result || '') + '|' + (j.finished_at || '');
      let c = ctCards.get(j.id);
      if (!c || c.sig !== sig) {
        const el = document.createElement('article');
        el.className = 'ml-ct-card st-' + j.status; el.dataset.id = j.id; el.innerHTML = ctCardHtml(j);
        if (c) c.el.replaceWith(el);
        c = { sig, el }; ctCards.set(j.id, c);
      }
      // порядок: новые сверху
      if (prev ? prev.nextSibling !== c.el : box.firstChild !== c.el) (prev ? prev.after(c.el) : box.prepend(c.el));
      prev = c.el;
    }
    for (const [id, c] of ctCards) if (!seen.has(id)) { c.el.remove(); ctCards.delete(id); }
    for (const [id, c] of ctCards) { const on = ctSel.includes(id), cb = c.el.querySelector('[data-ct-sel]'); c.el.classList.toggle('sel', on); if (cb) cb.checked = on; }
    ctSelSync();
  }
  async function loadContentJobs() {
    let fresh = false;
    try { const r = await authJson('/api/ml/content/jobs'); if (r.ok && r.j.ok) { ctJobs = r.j.jobs; ctAccount = r.j.account || ME.user?.email || ''; fresh = true; } }
    catch { /* тихо, покажем в следующий раз */ }
    ctOvFails = fresh ? 0 : ctOvFails + 1;
    renderContentJobs();
    ctOvUpdate();
    const btLeft = ctBtStatus();
    const busy = btLeft || ctMine.size > 0 || ctJobs.some((j) => j.status === 'queued' || j.status === 'running');
    clearTimeout(ctPoll);
    if (busy && curTab === 'content') ctPoll = setTimeout(loadContentJobs, 4000);
  }
  // Оверлей «генерация…» (печать как у рестарта) над формой — только пока идёт задача, отправленная
  // С ЭТОЙ страницы (чужие/старые задачи аккаунта видны карточками). Снимается по done и по error;
  // предохранители (владелец 10.12: «висит и всё»): потолок времени и потеря связи — оверлей не вечный.
  function ctGenOv(on) { const o = $('ml-ct-genov'); if (o && o.hidden === !!on) o.hidden = !on; }
  function ctMineAdd(id, mode) { if (id) ctMine.set(id, { mode, at: Date.now() }); ctOvUpdate(); }
  function ctOvUpdate() {
    const now = Date.now();
    for (const [id, m] of ctMine) {
      const j = ctJobs.find((x) => x.id === id);
      if (j && (j.status === 'done' || j.status === 'error')) {
        ctMine.delete(id);
        $('ml-ct-msg').textContent = j.status === 'done' ? (j.note ? 'Не получилось: ' + j.note : 'Готово — результат в истории ниже') : 'Ошибка генерации: ' + (j.error || 'неизвестная') + '. Попробуйте ещё раз.';
      } else if (now - m.at > (CT_OV_LIMIT[m.mode] || CT_OV_LIMIT.t2i)) {
        ctMine.delete(id);
        $('ml-ct-msg').textContent = 'Генерация идёт дольше обычного — результат появится в истории, когда будет готов. Можно попробовать ещё раз.';
      }
    }
    if (ctMine.size && ctOvFails >= 5) {
      ctMine.clear();
      $('ml-ct-msg').textContent = 'Нет связи с сервером — статус генерации неизвестен. Обновите страницу; результат сохранится в истории.';
    }
    ctGenOv(ctMine.size > 0);
    if (ctMine.size) {
      const [id, m] = [...ctMine][0];
      const j = ctJobs.find((x) => x.id === id);
      const s = Math.floor((now - m.at) / 1000);
      // Реальный прогресс движка (владелец 10.12): проценты отдаёт только i2v; остальные — честно этап.
      // Таймер идёт всегда — даже если провайдер стоит на 66%, видно, что живо.
      const pr = j && j.status === 'running' ? j.progress : null;
      const clock = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      $('ml-ct-genov-st').textContent = j && j.status === 'queued' ? 'в очереди' : pr && pr.stage === 'render' ? 'сборка видео' : pr && pr.stage === 'finishing' ? 'обработка видео' : pr && pr.stage === 'generating' ? (j.mode === 'i2v' && j.params?.engine === 'muselab-1312' ? 'генерация muselab-1312 (до ~16 мин)' : 'генерация') : 'подбор модели';
      $('ml-ct-genov-t').textContent = pr && pr.percent != null ? pr.percent + '% · ' + clock : clock;
      if (!ctOvClock) ctOvClock = setInterval(ctOvUpdate, 1000);
    } else if (ctOvClock) { clearInterval(ctOvClock); ctOvClock = null; }
  }
  // «В форму»: режим НЕ меняем — кладём карточку в открытую сейчас форму.
  // Промпт — всегда; если форма с фото (Правка фото / Оживить фото): готовая картинка — её результат становится исходником,
  // готовое видео — его предпоследний кадр (владелец 10.12: последний часто смазан).
  function ctFillForm(j) {
    const p = j.params || {}, mode = $('ml-ct-mode').value;
    // в открытом редакторе готовое видео другой задачи добавляется клипом в конец; подпись не трогаем
    if (mode === 'edit' && j.mode !== 'edit') { ctEdAddJobs([j.id]); $('ml-ct-form').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (mode === 'batch') ctBtPut(j.prompt); else $('ml-ct-prompt').value = j.prompt || '';
    if (mode === j.mode) {
      if (p.engine && CT_ENGINES[mode]?.some(([k]) => k === p.engine)) ctEngineBy[mode] = p.engine;
      if (p.duration) $('ml-ct-duration').value = p.duration;
      ctSetAspect(mode, p.aspect || (mode === 'i2v' ? '9:16' : '')); ctSyncForm(); $('ml-ct-quality').value = p.quality || '';
      $('ml-ct-model').value = p.model || ''; $('ml-ct-seed').value = p.seed ?? ''; $('ml-ct-negative').value = p.negative || '';
      if (j.ref && mode === 'i2i') fetch(j.ref, { credentials: 'same-origin' }).then((r) => r.ok ? r.blob() : null).then(async (b) => { if (b) ctSetRef(await ctReadImage(b)); }).catch(() => {});
    }
    if (mode === 'edit') { ctEdFill(j); $('ml-ct-form').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (mode === 'slides' && j.mode === 'slides') { ctSlFill(j); $('ml-ct-form').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const photo = ctNeedsImg(mode) && j.status === 'done' && j.result;
    if (photo) {
      // видео-результат: старт-кадр = предпоследний кадр ролика (сервер извлекает; последний часто смазан)
      const vid = ctIsVid(j.mode);
      $('ml-ct-msg').textContent = vid ? 'Беру предпоследний кадр ролика как исходное фото…' : 'Подставляю картинку как исходное фото…';
      // кадр ролика + его номер (X-Frame-Index «n/всего») — скрытое поле cont: когда новое i2v готово, сервер
      // сам склеит исходный ролик до этого кадра с новым («склейка-продолжение»). Другое фото — поле не уходит.
      let fi = null; ctCont = null;
      fetch(vid ? '/api/ml/content/frame/' + encodeURIComponent(j.id) : j.result, { credentials: 'same-origin' }).then((r) => { fi = vid && r.ok ? /^(\d+)\//.exec(r.headers.get('X-Frame-Index') || '') : null; return r.ok ? r.blob() : null; }).then((b) => b && ctReadImage(b))
        .then((u) => { if (u) { ctSetImage(u); if (fi && +fi[1] > 0) ctCont = { job: j.id, n: +fi[1], img: u }; $('ml-ct-msg').textContent = vid ? 'Описание и предпоследний кадр ролика подставлены — можно поправить и создать' : 'Описание и фото подставлены — можно поправить и создать'; } else $('ml-ct-msg').textContent = 'Описание подставлено, картинку загрузить не удалось'; })
        .catch(() => { $('ml-ct-msg').textContent = 'Описание подставлено, картинку загрузить не удалось'; });
    } else $('ml-ct-msg').textContent = 'Описание подставлено — можно поправить и создать';
    $('ml-ct-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  // «В форму» для слайд-шоу: кадры, порядок, параметры и музыка подставляются обратно
  let ctSlFillSeq = 0;
  async function ctSlFill(j) {
    // двойной клик «В форму»: доживает только последний вызов, набор кадров всегда заменяется, не дописывается
    const seq = ++ctSlFillSeq;
    const p = j.params || {};
    $('ml-ct-sl-dur').value = p.dur ?? 3; $('ml-ct-sl-tt').value = p.ttype || 'fade'; $('ml-ct-sl-tr').value = p.trans ?? 0.5;
    $('ml-ct-sl-vol').value = p.vol ?? 70; $('ml-ct-sl-vol-o').textContent = ($('ml-ct-sl-vol').value) + ' %';
    $('ml-ct-msg').textContent = 'Подставляю кадры…';
    const get = (u) => fetch(u, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    const blobs = await Promise.all((j.slides || []).map(get));
    if (seq !== ctSlFillSeq) return;
    ctSlClear();
    blobs.forEach((b, k) => { if (b) { const it = ctSlItem(b, 'кадр ' + (k + 1)); it.tt = (k && p.ttypes?.[k - 1]) || ''; ctSlides.push(it); } });
    if (j.audio) { const a = await get(j.audio); if (seq !== ctSlFillSeq) return; if (a) ctSetMusic(a, 'музыка из ролика'); }
    ctSlRender();
    const lost = blobs.filter((b) => !b).length;
    $('ml-ct-msg').textContent = lost ? `Подставлено, но ${lost} кадр. загрузить не удалось` : 'Кадры и настройки подставлены — можно поправить и собрать';
  }
  async function ctRepeat(id, btn) {
    if (btn) btn.disabled = true;
    let r; try { r = await authJson('/api/ml/content/repeat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); }
    catch { r = { ok: false, j: { error: 'нет связи с сервером' } }; }
    if (btn) btn.disabled = false;
    // до рестарта сервера эндпоинта /repeat ещё нет — подставляем параметры в форму, человек жмёт «Создать»
    if (!r.ok && r.status !== 410 && r.j.error !== 'нет такой задачи') { const j = ctJobs.find((x) => x.id === id); if (j) { if ($('ml-ct-view').open) $('ml-ct-view').close(); ctFillForm(j); return; } }
    $('ml-ct-msg').textContent = r.ok && r.j.ok ? 'Повтор поставлен в очередь' : 'Не повторено: ' + (r.j.error || 'ошибка ' + r.status);
    if (r.ok && r.j.ok) { if ($('ml-ct-view').open) $('ml-ct-view').close(); const pj = ctJobs.find((x) => x.id === id); ctMineAdd(r.j.id, pj?.mode === 'i2v' && pj.params?.engine === 'muselab-1312' ? 'i2v1312' : pj?.mode); await loadContentJobs(); }
  }
  function ctDelAsk(btn) {
    btn.hidden = true;
    btn.insertAdjacentHTML('afterend', `<span class="ml-ct-del-ask">Удалить?<button type="button" class="ml-btn-sm" data-ct-del-no>Отмена</button><button type="button" class="ml-btn-sm ml-ct-danger" data-ct-del-yes="${esc(btn.dataset.ctDel)}">Удалить</button></span>`);
  }
  function ctDelCancel(ask) { const b = ask.previousElementSibling; ask.remove(); if (b) b.hidden = false; }
  async function ctDelete(id, btn) {
    btn.disabled = true;
    let r; try { r = await authJson('/api/ml/content/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); }
    catch { r = { ok: false, j: { error: 'нет связи с сервером' } }; }
    // 404 «нет такой задачи» — её уже нет на сервере: тоже убираем карточку
    if ((r.ok && r.j.ok) || r.j.error === 'нет такой задачи') {
      ctJobs = ctJobs.filter((x) => x.id !== id); ctMine.delete(id);
      if (ctViewId === id && $('ml-ct-view').open) $('ml-ct-view').close();
      renderContentJobs(); ctOvUpdate();
      $('ml-ct-msg').textContent = 'Удалено';
      return;
    }
    const ask = btn.closest('.ml-ct-del-ask'); if (ask) ctDelCancel(ask);
    $('ml-ct-msg').textContent = 'Не удалено: ' + (r.j.error || 'ошибка ' + r.status);
  }
  // ---- История: выбор галочками (владелец через координатора, 10.12) — «Добавить в редактор», «Объединить», пакетное «Удалить».
  // Порядок выбранного — порядок отметки (так видео и склеиваются).
  // ctSel объявлен рядом с ctJobs
  const ctDims = new Map(); // id → [w, h] готового видео: из метаданных <video> карточки или params.size у редактора
  const ctSelJobs = () => ctSel.map((id) => ctJobs.find((j) => j.id === id)).filter(Boolean);
  const ctSelVids = () => ctSelJobs().filter((j) => j.status === 'done' && j.result && ctIsVid(j.mode));
  function ctJoinWhy() {
    const all = ctSelJobs(), vids = ctSelVids();
    if (all.length < 2) return 'Объединить: отметьте минимум два видео';
    if (vids.length !== all.length) return 'Объединить можно только готовые видео — снимите галочки с картинок и незавершённых задач';
    const d = vids.map((j) => ctDims.get(j.id) || (j.params?.size?.length === 2 ? j.params.size : null));
    if (d.some((x) => !x)) return 'Объединить: узнаю размер видео…';
    const k = (x) => x[0] + '×' + x[1];
    if (new Set(d.map(k)).size > 1) return `Объединить можно только видео одного формата и разрешения (сейчас: ${[...new Set(d.map(k))].join(', ')}). Разные — через «Добавить в редактор»: там они впишутся в один кадр.`;
    if (vids.length > CT_ED_MAX) return `Объединить: не больше ${CT_ED_MAX} видео`;
    return '';
  }
  function ctSelSync() {
    const n = ctSel.length, bar = $('ml-ct-selbar');
    if (!bar) return;
    bar.hidden = !n;
    if (!n) { $('ml-ct-sel-ask').hidden = true; $('ml-ct-sel-del').hidden = false; return; }
    const vids = ctSelVids().length, why = ctJoinWhy();
    $('ml-ct-sel-n').textContent = `Выбрано: ${n}`;
    $('ml-ct-sel-ed').disabled = !vids;
    $('ml-ct-sel-ed').title = vids ? `Добавить ${vids} видео в редактор в порядке отметки` : 'В редактор добавляются только готовые видео';
    const imgs = ctSelImgs().length, slb = $('ml-ct-sel-sl');
    if (slb) { slb.disabled = !imgs; slb.textContent = imgs ? `В слайд-шоу (${imgs})` : 'В слайд-шоу'; slb.title = imgs ? `Добавить ${imgs} картинок кадрами слайд-шоу в порядке отметки (не больше ${CT_SL_MAX})` : 'В слайд-шоу добавляются только готовые картинки'; }
    $('ml-ct-sel-join').disabled = !!why;
    $('ml-ct-sel-join').title = why || 'Склеить встык в порядке отметки — новым элементом истории';
    $('ml-ct-sel-hint').textContent = why && n >= 2 && vids ? why : '';
  }
  function ctSelToggle(id, on) {
    ctSel = ctSel.filter((x) => x !== id); if (on) ctSel.push(id);
    const c = ctCards.get(id); if (c) c.el.classList.toggle('sel', on);
    ctSelSync();
  }
  function ctSelClear() { ctSel = []; renderContentJobs(); }
  function ctSelToEditor() {
    const ids = ctSelVids().map((j) => j.id); if (!ids.length) return;
    $('ml-ct-mode').value = 'edit'; ctSyncForm();
    ctEdAddJobs(ids); ctSelClear();
    $('ml-ct-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  // «В слайд-шоу» (владелец через координатора, 12.12): готовые картинки из истории дописываются кадрами в порядке отметки;
  // тип и размер кадра нормализует ctImgNorm при сборке, здесь — только лимит CT_SL_MAX
  const ctSelImgs = () => ctSelJobs().filter((j) => j.status === 'done' && j.result && !ctIsVid(j.mode));
  let ctToSlSeq = 0;
  async function ctToSlides(jobs) {
    const seq = ++ctToSlSeq;
    jobs = jobs.filter((j) => j && j.status === 'done' && j.result && !ctIsVid(j.mode));
    if (!jobs.length) return;
    if ($('ml-ct-view').open) $('ml-ct-view').close();
    if ($('ml-ct-mode').value !== 'slides') { $('ml-ct-mode').value = 'slides'; ctSyncForm(); }
    $('ml-ct-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    const room = CT_SL_MAX - ctSlides.length, take = jobs.slice(0, Math.max(0, room));
    if (!take.length) { $('ml-ct-msg').textContent = `В слайд-шоу уже ${CT_SL_MAX} кадров — больше нельзя`; return; }
    $('ml-ct-msg').textContent = `Добавляю в слайд-шоу: ${take.length}…`;
    const get = (u) => fetch(u, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    const blobs = await Promise.all(take.map((j) => get(j.result)));
    if (seq !== ctToSlSeq) return;
    let added = 0;
    blobs.forEach((b, k) => { if (b && b.size && ctSlides.length < CT_SL_MAX) { ctSlides.push(ctSlItem(b, (take[k].prompt || 'картинка').slice(0, 40))); added++; } });
    ctSlRender();
    const lost = take.length - added, over = jobs.length - take.length;
    $('ml-ct-msg').textContent = `В слайд-шоу добавлено: ${added} (всего кадров ${ctSlides.length} из ${CT_SL_MAX})`
      + (lost ? `; не загрузилось: ${lost}` : '') + (over ? `; не влезло: ${over} — лимит ${CT_SL_MAX}` : '');
  }
  function ctSelToSlides() { const js = ctSelImgs(); if (!js.length) return; ctSelClear(); ctToSlides(js); }
  async function ctSelJoin(btn) {
    if (ctJoinWhy()) return;
    const ids = ctSelVids().map((j) => j.id);
    btn.disabled = true;
    let r; try { r = await authJson('/api/ml/content/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'edit', prompt: '', clips: ids.map((job) => ({ job })), aspect: 'auto', ttype: 'none', vnat: 100 }) }); }
    catch { r = { ok: false, j: { error: 'нет связи с сервером' } }; }
    btn.disabled = false;
    if (!r.ok || !r.j.ok) { $('ml-ct-sel-hint').textContent = 'Не объединено: ' + (r.j.error || 'ошибка ' + r.status); return; }
    $('ml-ct-msg').textContent = `Объединяю ${ids.length} видео — результат появится в истории новым элементом, исходные останутся`;
    ctSelClear(); ctMineAdd(r.j.id, 'edit'); await loadContentJobs();
  }
  function ctSelDelAsk() {
    const n = ctSel.length; if (!n) return;
    $('ml-ct-sel-del').hidden = true;
    const ask = $('ml-ct-sel-ask'); ask.hidden = false;
    ask.innerHTML = `Удалить ${n} шт. вместе с файлами?<button type="button" class="ml-btn-sm" data-sel-no>Отмена</button><button type="button" class="ml-btn-sm ml-ct-danger" data-sel-yes>Удалить</button>`;
  }
  function ctSelDelCancel() { $('ml-ct-sel-ask').hidden = true; $('ml-ct-sel-ask').innerHTML = ''; $('ml-ct-sel-del').hidden = false; }
  // одним запросом { ids } (по 100); сервер без пакетного удаления (до рестарта) отвечает 404 — тогда по одной
  async function ctSelDelete(btn) {
    btn.disabled = true;
    const ids = [...ctSel], gone = [], fail = [];
    const post = (b) => authJson('/api/ml/content/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).catch(() => ({ ok: false, j: { error: 'нет связи с сервером' } }));
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100), r = await post({ ids: part });
      if (r.ok && Array.isArray(r.j.deleted)) {
        gone.push(...r.j.deleted);
        for (const s of r.j.skipped || []) (s.error === 'нет такой задачи' ? gone.push(s.id) : fail.push(s));
      } else if (r.status === 404) {
        for (const id of part) { const o = await post({ id }); if ((o.ok && o.j.ok) || o.j.error === 'нет такой задачи') gone.push(id); else fail.push({ id, error: o.j.error || 'ошибка ' + o.status }); }
      } else fail.push(...part.map((id) => ({ id, error: r.j.error || 'ошибка ' + r.status })));
    }
    ctJobs = ctJobs.filter((x) => !gone.includes(x.id));
    for (const id of gone) ctMine.delete(id);
    if (ctViewId && gone.includes(ctViewId) && $('ml-ct-view').open) $('ml-ct-view').close();
    ctSel = fail.map((f) => f.id).filter((id) => ctJobs.some((j) => j.id === id));
    ctSelDelCancel(); btn.disabled = false;
    renderContentJobs(); ctOvUpdate();
    $('ml-ct-msg').textContent = `Удалено: ${gone.length}` + (fail.length ? `; не удалено ${fail.length}: ${[...new Set(fail.map((f) => f.error))].join('; ')}` : '');
    $('ml-ct-sel-hint').textContent = fail.length ? $('ml-ct-msg').textContent : '';
  }
  function ctOpen(id) {
    const j = ctJobs.find((x) => x.id === id); if (!j || !j.result) return;
    ctViewId = id;
    $('ml-ct-view-media').innerHTML = ctIsVid(j.mode)
      ? `<video src="${esc(j.result)}" controls autoplay playsinline loop></video>`
      : `<img src="${esc(j.result)}" alt="">`;
    $('ml-ct-view-badges').innerHTML = `<span class="ml-ct-badge m-${esc(j.mode)}">${esc(j.splice ? 'Склейка-продолжение' : CT_MODE_RU[j.mode] || j.mode)}</span>`;
    $('ml-ct-view-prompt').textContent = j.prompt || '';
    $('ml-ct-view-meta').textContent = [when(j.created_at), ctDur(j) && 'создано за ' + ctDur(j), ctParamsTxt(j)].filter(Boolean).join(' · ');
    $('ml-ct-view-input').innerHTML = j.input ? `<span class="ml-small ml-muted">Исходник:</span><img src="${esc(j.input)}" alt="исходное фото">` : '';
    $('ml-ct-view-act').innerHTML = `<a class="ml-btn" href="${esc(ctDl(j.result))}" download>Скачать</a>`
      + `<button type="button" class="ml-btn-sm" data-ct-repeat="${esc(j.id)}">Повторить</button>`
      + `<button type="button" class="ml-btn-sm" data-ct-form="${esc(j.id)}">В форму</button>`
      + (ctIsVid(j.mode) ? '' : `<button type="button" class="ml-btn-sm" data-ct-sl="${esc(j.id)}" title="Добавить кадром в слайд-шоу">В слайд-шоу</button>`)
      + ctDelBtn(j);
    const d = $('ml-ct-view'); if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  }
  // «Старт» массовой генерации: M отдельных задач i2i с одним и тем же фото, отправляются по одной.
  // Отказ одной (сеть/сервер) не останавливает остальные — считается ошибкой в счётчике.
  async function ctBtStart() {
    const prompts = ctBt.map((v) => v.trim()).filter(Boolean);
    if (!ctImage) { $('ml-ct-msg').textContent = 'Загрузите исходное фото или выберите из истории'; return; }
    if (!prompts.length) { $('ml-ct-msg').textContent = 'Впишите хотя бы один промпт'; $('ml-ct-bt-list').querySelector('textarea')?.focus(); return; }
    ctBusy = true; $('ml-ct-go').disabled = true;
    // фото сжимаем один раз (до 1920 px, jpeg) — иначе одно и то же тяжёлое фото ушло бы M раз
    let image = ctImage;
    try { const im = await ctImgNorm(await (await fetch(ctImage)).blob(), 'исходное фото'); image = await ctReadImage(new Blob([im.blob], { type: im.type })); } catch { /* шлём как есть */ }
    ctBtRun = { ids: [], m: prompts.length, fail: 0, sending: true };
    const errs = [];
    for (const [k, prompt] of prompts.entries()) {
      $('ml-ct-msg').textContent = `Отправляю ${k + 1}/${prompts.length}…`; ctBtStatus();
      const btBody = { mode: 'i2i', prompt, image, engine: ctEngineOf('i2i') };
      let r; try { r = await authJson('/api/ml/content/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(btBody) }); }
      catch { r = { ok: false, j: { error: 'нет связи с сервером' } }; }
      if (r.ok && r.j.ok) ctBtRun.ids.push(r.j.id);
      else { ctBtRun.fail++; errs.push(`№${k + 1}: ${r.j?.error || 'ошибка ' + r.status}`); }
      if (k === 0) loadContentJobs();
    }
    ctBtRun.sending = false; ctBusy = false; $('ml-ct-go').disabled = false;
    $('ml-ct-msg').textContent = ctBtRun.ids.length
      ? `Принято задач: ${ctBtRun.ids.length} из ${prompts.length} — картинки появятся в истории ниже по мере готовности` + (errs.length ? '. Не отправлено: ' + errs.join('; ') : '')
      : 'Не отправлено: ' + errs.join('; ');
    await loadContentJobs();
  }
  async function initContentUi() {
    // Сохранённые настройки приходят асинхронно. Всё, что человек уже успел выбрать руками
    // (режим, формат, качество, модель), они НЕ перетирают — иначе быстрый клик по «Оживить фото»
    // сразу после открытия откатывался к прошлому режиму, и задача уходила не тем режимом.
    const touched = new Set();
    document.querySelectorAll('[data-ct-mode]').forEach((b) => b.addEventListener('click', () => { touched.add('mode'); $('ml-ct-mode').value = b.dataset.ctMode; ctSyncForm(); }));
    $('ml-ct-aspect').addEventListener('change', () => { touched.add('aspect:' + $('ml-ct-mode').value); ctSetAspect($('ml-ct-mode').value, $('ml-ct-aspect').value); ctDrawCrop(); });
    $('ml-ct-engine').addEventListener('change', () => { const m = $('ml-ct-mode').value; if (CT_ENGINES[m]) { ctEngineBy[m] = $('ml-ct-engine').value; ctSyncForm(); } });
    $('ml-ct-quality').addEventListener('change', () => touched.add('quality'));
    $('ml-ct-model').addEventListener('input', () => touched.add('model'));
    try {
      const r = await authJson('/api/ml/content/settings');
      if (r.ok && r.j.ok) {
        const s = r.j.settings;
        if (s.mode && CT_MODE_RU[s.mode] && !touched.has('mode')) $('ml-ct-mode').value = s.mode;
        if (s.aspect && s.mode && !touched.has('aspect:' + s.mode)) ctSetAspect(s.mode, s.aspect);
        if (s.quality && !touched.has('quality')) $('ml-ct-quality').value = s.quality;
        if (s.model && !touched.has('model')) $('ml-ct-model').value = s.model;
      }
    } catch { /* свои настройки — необязательны, работаем с пустой формой */ }
    ctSyncForm();
    $('ml-ct-img').addEventListener('change', () => ctTakeFile($('ml-ct-img').files[0]));
    $('ml-ct-ref').addEventListener('change', async () => {
      const f = $('ml-ct-ref').files[0]; if (!f) return;
      if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { $('ml-ct-msg').textContent = 'Вторая фото: нужен jpeg, png или webp'; return; }
      if (f.size > 12 * 1024 * 1024) { $('ml-ct-msg').textContent = 'Вторая фото больше 12 МБ'; return; }
      try { ctSetRef(await ctReadImage(f)); $('ml-ct-msg').textContent = ''; } catch { $('ml-ct-msg').textContent = 'Не удалось прочитать вторую фото'; }
    });
    $('ml-ct-ref-clear').addEventListener('click', () => ctSetRef(null));
    $('ml-ct-img-clear').addEventListener('click', () => ctSetImage(null));
    $('ml-ct-img-hist').addEventListener('click', ctImgPick);
    const ipick = $('ml-ct-ipick');
    $('ml-ct-ipick-x').addEventListener('click', () => ipick.close());
    ipick.addEventListener('click', (e) => { if (e.target === ipick) { ipick.close(); return; } const b = e.target.closest('[data-ipick]'); if (b) { ipick.close(); ctImgPickTake(b.dataset.ipick); } });
    ipick.addEventListener('close', () => { $('ml-ct-ipick-list').innerHTML = ''; });
    $('ml-ct-bt-list').addEventListener('input', (e) => { const k = e.target.dataset?.bt; if (k != null) ctBt[+k] = e.target.value; });
    $('ml-ct-bt-list').addEventListener('click', (e) => { const x = e.target.closest('[data-bt-x]'); if (!x) return; ctBt.splice(+x.dataset.btX, 1); if (!ctBt.length) ctBt = ['']; ctBtRender(); });
    $('ml-ct-bt-add').addEventListener('click', () => { if (ctBt.length >= CT_BT_MAX) return; ctBt.push(''); ctBtRender(); const ta = $('ml-ct-bt-list').querySelectorAll('textarea'); ta[ta.length - 1]?.focus(); });
    const drop = $('ml-ct-drop');
    ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (e) => { e.preventDefault(); ctTakeFile(e.dataTransfer?.files?.[0]); });
    const sl = $('ml-ct-sl-list');
    $('ml-ct-sl-in').addEventListener('change', (e) => { ctSlAdd([...e.target.files]); e.target.value = ''; });
    sl.addEventListener('click', (e) => {
      const tc = e.target.closest('[data-tc]'); if (tc) { ctTpick(Number(tc.dataset.tc)); return; }
      const it = e.target.closest('[data-sl]'); if (!it) return;
      const k = Number(it.dataset.sl), mv = e.target.closest('[data-sl-mv]');
      if (mv) ctSlMove(k, k + Number(mv.dataset.slMv)); else if (e.target.closest('[data-sl-x]')) ctSlRemove(k);
    });
    sl.addEventListener('dragstart', (e) => { const it = e.target.closest('[data-sl]'); if (!it) return; ctSlDrag = Number(it.dataset.sl); it.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(ctSlDrag)); });
    sl.addEventListener('dragend', () => { ctSlDrag = -1; sl.classList.remove('over'); sl.querySelectorAll('.drag,.tgt').forEach((x) => x.classList.remove('drag', 'tgt')); });
    sl.addEventListener('dragover', (e) => {
      e.preventDefault();
      sl.querySelectorAll('.tgt').forEach((x) => x.classList.remove('tgt'));
      const it = e.target.closest('[data-sl]');
      if (ctSlDrag >= 0) { if (it) it.classList.add('tgt'); } else sl.classList.add('over');
    });
    sl.addEventListener('dragleave', (e) => { if (!sl.contains(e.relatedTarget)) sl.classList.remove('over'); });
    sl.addEventListener('drop', (e) => {
      e.preventDefault(); sl.classList.remove('over');
      if (ctSlDrag < 0) { ctSlAdd([...(e.dataTransfer?.files || [])]); return; }
      const it = e.target.closest('[data-sl]');
      ctSlMove(ctSlDrag, it ? Number(it.dataset.sl) : ctSlides.length - 1);
    });
    $('ml-ct-sl-mus').addEventListener('change', (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      if (!ctAudioType(f, f.name).startsWith('audio/')) { $('ml-ct-msg').textContent = 'Музыка: нужен mp3, m4a, wav, ogg, aac или flac'; e.target.value = ''; return; }
      if (f.size > 20 * 1024 * 1024) { $('ml-ct-msg').textContent = 'Музыка больше 20 МБ'; e.target.value = ''; return; }
      $('ml-ct-msg').textContent = ''; ctSetMusic(f, f.name);
    });
    $('ml-ct-sl-mus-x').addEventListener('click', () => ctSetMusic(null));
    $('ml-ct-sl-tt-b').addEventListener('click', () => ctTpick(-1));
    $('ml-ct-tpick-x').addEventListener('click', () => $('ml-ct-tpick').close());
    $('ml-ct-tpick').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
    $('ml-ct-tpick-list').addEventListener('click', (e) => { const b = e.target.closest('[data-tp]'); if (b) ctTpickTake(b.dataset.tp); });
    $('ml-ct-sl-vol').addEventListener('input', (e) => { $('ml-ct-sl-vol-o').textContent = e.target.value + ' %'; });
    ['ml-ct-sl-dur', 'ml-ct-sl-tt', 'ml-ct-sl-tr'].forEach((x) => $(x).addEventListener('input', ctSlTotal));
    // видеоредактор: те же жесты, что у кадров слайд-шоу
    const ed = $('ml-ct-ed-list');
    $('ml-ct-ed-in').addEventListener('change', (e) => { ctEdAddFiles([...e.target.files]); e.target.value = ''; });
    ed.addEventListener('click', (e) => {
      const it = e.target.closest('[data-ed]'); if (!it) return;
      const k = Number(it.dataset.ed), mv = e.target.closest('[data-ed-mv]');
      if (mv) ctEdMove(k, k + Number(mv.dataset.edMv)); else if (e.target.closest('[data-ed-x]')) ctEdRemove(k);
    });
    ed.addEventListener('dragstart', (e) => { const it = e.target.closest('[data-ed]'); if (!it) return; ctEdDrag = Number(it.dataset.ed); it.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(ctEdDrag)); });
    ed.addEventListener('dragend', () => { ctEdDrag = -1; ed.classList.remove('over'); ed.querySelectorAll('.drag,.tgt').forEach((x) => x.classList.remove('drag', 'tgt')); });
    ed.addEventListener('dragover', (e) => {
      e.preventDefault();
      ed.querySelectorAll('.tgt').forEach((x) => x.classList.remove('tgt'));
      const it = e.target.closest('[data-ed]');
      if (ctEdDrag >= 0) { if (it) it.classList.add('tgt'); } else ed.classList.add('over');
    });
    ed.addEventListener('dragleave', (e) => { if (!ed.contains(e.relatedTarget)) ed.classList.remove('over'); });
    ed.addEventListener('drop', (e) => {
      e.preventDefault(); ed.classList.remove('over');
      if (ctEdDrag < 0) { ctEdAddFiles([...(e.dataTransfer?.files || [])]); return; }
      const it = e.target.closest('[data-ed]');
      ctEdMove(ctEdDrag, it ? Number(it.dataset.ed) : ctEd.length - 1);
    });
    // длительность клипа из истории узнаём по метаданным его <video> (событие не всплывает — ловим на захвате)
    ed.addEventListener('loadedmetadata', (e) => {
      const it = ctEd.find((x) => String(x.key) === e.target.dataset?.edV);
      if (it && !it.dur && e.target.duration > 0 && isFinite(e.target.duration)) { it.dur = Math.round(e.target.duration * 1000) / 1000; ctEdRender(); }
    }, true);
    $('ml-ct-ed-hist').addEventListener('click', ctEdPick);
    const pick = $('ml-ct-pick');
    $('ml-ct-pick-list').addEventListener('change', (e) => {
      const c = e.target; if (!c.matches('input[type=checkbox]')) return;
      ctEdPicked = ctEdPicked.filter((x) => x !== c.value); if (c.checked) ctEdPicked.push(c.value);
      ctEdPickSync();
    });
    $('ml-ct-pick-go').addEventListener('click', () => { const ids = ctEdPicked.slice(0, Math.max(0, CT_ED_MAX - ctEd.length)); pick.close(); ctEdAddJobs(ids); });
    $('ml-ct-pick-x').addEventListener('click', () => pick.close());
    pick.addEventListener('click', (e) => { if (e.target === pick) pick.close(); });
    pick.addEventListener('close', () => { $('ml-ct-pick-list').innerHTML = ''; ctEdPicked = []; });
    $('ml-ct-ed-mus').addEventListener('change', (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      if (!ctAudioType(f, f.name).startsWith('audio/')) { $('ml-ct-msg').textContent = 'Музыка: нужен mp3, m4a, wav, ogg, aac или flac'; e.target.value = ''; return; }
      if (f.size > 20 * 1024 * 1024) { $('ml-ct-msg').textContent = 'Музыка больше 20 МБ'; e.target.value = ''; return; }
      $('ml-ct-msg').textContent = ''; ctEdSetMusic(f, f.name);
    });
    $('ml-ct-ed-mus-x').addEventListener('click', () => ctEdSetMusic(null));
    $('ml-ct-ed-vol').addEventListener('input', (e) => { $('ml-ct-ed-vol-o').textContent = e.target.value + ' %'; });
    $('ml-ct-ed-vnat').addEventListener('input', (e) => { ctEdVnatTouched = true; $('ml-ct-ed-vnat-o').textContent = e.target.value + ' %'; });
    ['ml-ct-ed-tt', 'ml-ct-ed-tr'].forEach((x) => $(x).addEventListener('input', ctEdTotal));
    $('ml-ct-filter').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ct-f]'); if (!b) return;
      ctFilter = b.dataset.ctF;
      $('ml-ct-filter').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      renderContentJobs();
    });
    const onAct = (e) => {
      if (e.target.closest('.ml-ct-selbox')) return;
      const dy = e.target.closest('[data-ct-del-yes]'); if (dy) { ctDelete(dy.dataset.ctDelYes, dy); return; }
      const dn = e.target.closest('[data-ct-del-no]'); if (dn) { ctDelCancel(dn.closest('.ml-ct-del-ask')); return; }
      const dl = e.target.closest('[data-ct-del]'); if (dl) { ctDelAsk(dl); return; }
      const rep = e.target.closest('[data-ct-repeat]'); if (rep) { ctRepeat(rep.dataset.ctRepeat, rep); return; }
      const sl = e.target.closest('[data-ct-sl]'); if (sl) { ctToSlides([ctJobs.find((x) => x.id === sl.dataset.ctSl)]); return; }
      const fm = e.target.closest('[data-ct-form]'); if (fm) { const j = ctJobs.find((x) => x.id === fm.dataset.ctForm); if (j) { if ($('ml-ct-view').open) $('ml-ct-view').close(); ctFillForm(j); } return; }
      if (e.target.closest('a')) return;
      const op = e.target.closest('[data-ct-open]'); if (op) ctOpen(op.dataset.ctOpen);
    };
    $('ml-ct-jobs').addEventListener('click', onAct);
    $('ml-ct-jobs').addEventListener('change', (e) => { const c = e.target.closest('[data-ct-sel]'); if (c) ctSelToggle(c.dataset.ctSel, c.checked); });
    // размер готового видео — для «Объединить» (только одного формата и разрешения)
    $('ml-ct-jobs').addEventListener('loadedmetadata', (e) => {
      const v = e.target, id = v.closest?.('.ml-ct-card')?.dataset.id;
      if (id && v.videoWidth) { ctDims.set(id, [v.videoWidth, v.videoHeight]); if (ctSel.includes(id)) ctSelSync(); }
    }, true);
    $('ml-ct-sel-ed').addEventListener('click', ctSelToEditor);
    $('ml-ct-sel-sl')?.addEventListener('click', ctSelToSlides);
    $('ml-ct-sel-join').addEventListener('click', (e) => ctSelJoin(e.currentTarget));
    $('ml-ct-sel-del').addEventListener('click', ctSelDelAsk);
    $('ml-ct-sel-x').addEventListener('click', ctSelClear);
    $('ml-ct-sel-ask').addEventListener('click', (e) => { if (e.target.closest('[data-sel-no]')) ctSelDelCancel(); else { const y = e.target.closest('[data-sel-yes]'); if (y) ctSelDelete(y); } });
    $('ml-ct-jobs').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-ct-open]')) { e.preventDefault(); ctOpen(e.target.dataset.ctOpen); } });
    const view = $('ml-ct-view');
    $('ml-ct-view-act').addEventListener('click', onAct);
    $('ml-ct-view-x').addEventListener('click', () => view.close());
    view.addEventListener('click', (e) => { if (e.target === view) view.close(); });
    view.addEventListener('close', () => { $('ml-ct-view-media').innerHTML = ''; ctViewId = null; });
    $('ml-ct-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (ctBusy) return;
      if ($('ml-ct-mode').value === 'batch') { ctBtStart(); return; }
      const mode = $('ml-ct-mode').value, prompt = $('ml-ct-prompt').value.trim();
      if (ctNeedsImg(mode) && !ctImage) { $('ml-ct-msg').textContent = 'Загрузите исходное фото'; return; }
      if (mode === 'slides' && !ctSlides.length) { $('ml-ct-msg').textContent = 'Добавьте хотя бы одну картинку'; return; }
      if (mode === 'edit' && !ctEd.length) { $('ml-ct-msg').textContent = 'Добавьте хотя бы одно видео — из истории или с устройства'; return; }
      if (!prompt && mode !== 'slides' && mode !== 'edit') { $('ml-ct-msg').textContent = 'Опишите, что создать'; $('ml-ct-prompt').focus(); return; }
      const body = { mode, prompt };
      const engSel = ctEngineOf(mode);
      if (engSel) body.engine = engSel;
      if (mode === 'i2i' && engSel === 'muselab-1312' && ctRefImage) body.image2 = ctRefImage;
      if (mode === 'i2v' && engSel === 'muselab-1312') {
        const d = Number($('ml-ct-duration').value);
        if (!Number.isInteger(d) || d < 8 || d > 15) { $('ml-ct-msg').textContent = 'Длительность: от 8 до 15 секунд'; return; }
        body.duration = d;
      }
      if (ctNeedsImg(mode)) body.image = ctImage;
      if (mode === 'i2v' && ctCont && ctCont.img === ctImage) body.cont = { job: ctCont.job, n: ctCont.n };
      if (mode === 't2i' && engSel !== 'muselab-1312') {
        if ($('ml-ct-model').value.trim()) body.model = $('ml-ct-model').value.trim();
        if ($('ml-ct-quality').value) body.quality = $('ml-ct-quality').value;
        if ($('ml-ct-negative').value.trim()) body.negative = $('ml-ct-negative').value.trim();
        if ($('ml-ct-seed').value !== '') body.seed = Number($('ml-ct-seed').value);
      }
      if ((mode === 't2i' || mode === 't2v' || mode === 'i2v' || mode === 'slides' || mode === 'edit') && $('ml-ct-aspect').value) body.aspect = $('ml-ct-aspect').value;
      ctBusy = true; $('ml-ct-go').disabled = true; $('ml-ct-msg').textContent = 'Отправляю…'; $('ml-ct-genov-st').textContent = 'отправка'; $('ml-ct-genov-t').textContent = ''; ctGenOv(true);
      if (mode === 'slides') {
        // каждый файл — отдельным запросом (лимит тела generate); метки одноразовые, поэтому грузим при каждой сборке
        Object.assign(body, { dur: Number($('ml-ct-sl-dur').value), ttype: $('ml-ct-sl-tt').value, trans: Number($('ml-ct-sl-tr').value), vol: Number($('ml-ct-sl-vol').value) });
        if (ctSlides.some((it, k) => k && it.tt)) body.ttypes = ctSlides.slice(1).map((it) => it.tt || '');
        try {
          body.slides = [];
          for (const [k, it] of ctSlides.entries()) { $('ml-ct-genov-st').textContent = `загрузка кадра ${k + 1}/${ctSlides.length}`; const im = await ctImgNorm(it.blob, `кадр ${k + 1} (${it.name})`); body.slides.push(await ctSlUpload(im.blob, im.type).catch((e) => { throw new Error(e.message === '401' ? '401' : `кадр ${k + 1}: ${e.message}`); })); }
          if (ctMusic) { $('ml-ct-genov-st').textContent = 'загрузка музыки'; body.audio = await ctSlUpload(ctMusic.blob, ctAudioType(ctMusic.blob, ctMusic.name)); }
        } catch (err) {
          ctBusy = false; $('ml-ct-go').disabled = false; ctGenOv(ctMine.size > 0);
          $('ml-ct-msg').textContent = 'Не отправлено: ' + (err.message === '401' ? 'нужен вход' : err.message || 'нет связи с сервером'); return;
        }
        $('ml-ct-genov-st').textContent = 'отправка';
      }
      let eds = null;
      if (mode === 'edit') {
        Object.assign(body, { ttype: $('ml-ct-ed-tt').value, trans: Number($('ml-ct-ed-tr').value), vol: Number($('ml-ct-ed-vol').value), vnat: Number($('ml-ct-ed-vnat').value) });
        eds = [...ctEd];
        try {
          // уже склеенные (метка израсходована) и не загрузившиеся файлы — грузим заново
          for (const it of eds) if (it.src === 'file' && (it.used || it.state === 'err')) ctEdUpload(it);
          $('ml-ct-genov-st').textContent = 'загрузка видео';
          await Promise.all(eds.map((it) => it.p));
          const bad = eds.find((it) => it.src === 'file' && it.state !== 'ok');
          if (bad) throw new Error(`видео ${eds.indexOf(bad) + 1} не загрузилось (${bad.err || 'нет связи'})`);
          body.clips = eds.map((it) => (it.src === 'job' ? { job: it.job } : { u: it.u }));
          if (ctEdMusic) { $('ml-ct-genov-st').textContent = 'загрузка музыки'; body.audio = await ctSlUpload(ctEdMusic.blob, ctAudioType(ctEdMusic.blob, ctEdMusic.name)); }
        } catch (err) {
          ctBusy = false; $('ml-ct-go').disabled = false; ctGenOv(ctMine.size > 0);
          $('ml-ct-msg').textContent = 'Не отправлено: ' + (err.message === '401' ? 'нужен вход' : err.message || 'нет связи с сервером'); return;
        }
        $('ml-ct-genov-st').textContent = 'отправка';
      }
      let r; try { r = await authJson('/api/ml/content/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
      catch { r = { ok: false, j: { error: 'нет связи с сервером' } }; }
      ctBusy = false; $('ml-ct-go').disabled = false;
      if (!r.ok || !r.j.ok) {
        // сервер не нашёл загрузку (устарела/убрана) — при следующей сборке файлы уйдут заново
        if (eds && /добавьте заново/.test(r.j.error || '')) for (const it of eds) if (it.src === 'file') it.used = true;
        ctGenOv(ctMine.size > 0); $('ml-ct-msg').textContent = 'Не отправлено: ' + (r.j.error || 'ошибка ' + r.status); return;
      }
      $('ml-ct-msg').textContent = 'Принято — результат появится в истории ниже' + (body.cont ? '; когда видео будет готово, оно само склеится с исходным роликом отдельным элементом истории' : '');
      if (eds) for (const it of eds) if (it.src === 'file') it.used = true;
      ctMineAdd(r.j.id, mode === 'i2v' && body.engine === 'muselab-1312' ? 'i2v1312' : mode);
      await loadContentJobs();
    });
  }

  // ---- Вход Google, роли, журнал, доступ (T-ML-GOOGLE-LOGIN, 11.11) ----
  // Сервер проверяет каждый /api/ml/*; здесь только показ: скрыть недоступное и кнопки записи у наблюдателя.
  let ME = { enabled: false, can_write: true, tabs: null, perms: null, admin: false, user: null };
  // #162 (владелец 11.11): права по разделам «смотреть / менять»; экран «Доступ» — только администратор.
  const canEdit = (t) => (ME.perms ? ME.perms[t] === 'edit' : ME.can_write !== false);
  const PERM_RU = { '': 'нет', view: 'смотреть', edit: 'менять' };
  const MODE_RU = { open: 'принимать всех', allowlist: 'только разрешённых' };
  const ROLE_RU = { owner: 'владелец', manager: 'менеджер', viewer: 'наблюдатель' };
  const TAB_RU = {}; // заполняется в initAuthUi (DOM готов)
  const authJson = async (url, init) => {
    const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init });
    if (r.status === 401) { location.href = '/ml/auth/login'; throw new Error('401'); }
    let j = null; try { j = await r.json(); } catch {}
    return { ok: r.ok, status: r.status, j: j || {} };
  };
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };

  // ---- «Сводка»: вопросы без ответа и сторож (T-ML-QUESTIONS, задание Лукаса 11.11) ----
  // Решение владельца 11.11: ответ уходит в ML только по нажатию владельца, один вопрос за раз.
  // Черновики готовит Лукас; владелец выбирает вариант (★ рекомендованный выбран сразу), при желании правит и жмёт «Применить».
  let qaLoaded = false, QA = null, qaIdx = 0, qaBusy = false;
  const qaOwner = () => !ME.enabled || ME.user?.role === 'owner';
  function renderQuestions() {
    const box = $('ml-qa-body'), list = (QA?.drafts || []).filter((q) => !q.sent);
    $('ml-qa-n').textContent = QA ? String(list.length) : '';
    if (!QA) { box.innerHTML = '<p class="ml-muted">Не удалось загрузить вопросы.</p>'; return; }
    if (!list.length) { box.innerHTML = '<p class="ml-muted">Вопросов без ответа нет.</p>'; return; }
    qaIdx = Math.min(Math.max(qaIdx, 0), list.length - 1);
    const q = list[qaIdx], max = QA.max_len || 2000;
    const def = q.variants.length ? Math.max(0, q.variants.findIndex((v) => String(v.label || '').startsWith('★'))) : -1;
    const paused = !!(q.item && !q.item.active), queued = q.queued === true;
    const why = !canEdit('summary') ? ['нужно право «менять» на вкладке «Сводка»'] : QA.can_send ? [] : (QA.blockers || []);
    box.innerHTML = (list.length > 1 ? `<div class="ml-qa-nav"><button type="button" class="ml-btn-sm" data-qa-step="-1"${qaIdx ? '' : ' disabled'}>←</button> <span>${qaIdx + 1} из ${list.length}</span> <button type="button" class="ml-btn-sm" data-qa-step="1"${qaIdx < list.length - 1 ? '' : ' disabled'}>→</button></div>` : '')
      + `<div class="ml-qa-meta"><b>${esc(q.k || '')}</b>${q.mlb ? ' · ' + esc(q.mlb) : ''}${q.asked_at ? ' · задан ' + esc(when(q.asked_at) || q.asked_at) : ''}</div>`
      + (q.age_note ? `<div class="ml-warn ml-small">${esc(q.age_note)}</div>` : '')
      + `<blockquote class="ml-qa-q">${esc(q.question || '')}</blockquote>`
      + (q.variants.length ? `<fieldset class="ml-qa-vars"><legend class="ml-small ml-muted">Вариант ответа</legend>${q.variants.map((v, i) => `<label><input type="radio" name="ml-qa-v" value="${i}"${i === def ? ' checked' : ''}> ${esc(v.label || 'Вариант ' + (i + 1))}</label>`).join('')}</fieldset>` : '')
      + (queued ? '<p class="ml-small ml-warn" role="status">Ответ в очереди: он уйдёт в Mercado Livre автоматически, когда объявление станет активным.</p>'
        : paused ? `<p class="ml-small ml-warn" role="status">Объявление на паузе${q.item.reason ? ' (' + esc(q.item.reason) + ')' : ''}. ML принимает ответ только у активного объявления — ответ уйдёт автоматически, когда оно станет активным.</p>` : '')
      + `<textarea id="ml-qa-text" class="ml-qa-text" maxlength="${max}" rows="5" placeholder="Выберите вариант или напишите ответ">${def >= 0 ? esc(q.variants[def].text || '') : ''}</textarea>`
      + `<div class="ml-qa-foot"><span id="ml-qa-len" class="ml-small ml-muted">0 / ${max}</span><button type="button" id="ml-qa-send" class="ml-gv-btn" disabled>${queued ? 'В очереди' : paused ? 'Отправить, когда станет активным' : 'Применить'}</button></div>`
      + (why.length ? `<p class="ml-small ml-warn">Отправка недоступна: ${why.map(esc).join('; ')}</p>` : '')
      + '<p id="ml-qa-res" class="ml-small" role="status"></p>';
    const ta = $('ml-qa-text'), btn = $('ml-qa-send');
    const sync = () => { const n = ta.value.trim().length; $('ml-qa-len').textContent = `${ta.value.length} / ${max}`; btn.disabled = qaBusy || queued || why.length > 0 || n < 1 || ta.value.length > max; };
    box.querySelectorAll('input[name="ml-qa-v"]').forEach((r) => r.addEventListener('change', () => { ta.value = q.variants[+r.value].text; sync(); }));
    box.querySelectorAll('[data-qa-step]').forEach((b) => b.addEventListener('click', () => { qaIdx += +b.dataset.qaStep; renderQuestions(); }));
    ta.addEventListener('input', sync); sync();
    btn.addEventListener('click', async () => {
      const text = ta.value.trim();
      if (!text || !confirm(`${paused ? 'Поставить в очередь ответ покупателю (уйдёт в Mercado Livre, когда объявление станет активным)' : 'Отправить ответ покупателю в Mercado Livre'} (${q.k || q.mlb || 'вопрос'})?\n\n${text.slice(0, 300)}${text.length > 300 ? '…' : ''}`)) return;
      qaBusy = true; sync(); $('ml-qa-res').textContent = paused ? 'Ставлю в очередь…' : 'Отправляю…';
      let r;
      try { r = await authJson('/api/ml/questions/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question_id: q.question_id, text }) }); }
      catch { r = { ok: false, j: { error: 'нет связи с сервером' } }; }
      qaBusy = false;
      if (r.ok && r.j.ok && r.j.queued) { q.queued = true; renderQuestions(); return; }
      if (r.ok && r.j.ok) { q.sent = true; renderQuestions(); $('ml-qa-res') && ($('ml-qa-res').textContent = 'Ответ отправлен.'); return; }
      const em = String(r.j.error || ''); $('ml-qa-res').textContent = 'Не отправлено: ' + (/active|paused|inactive/i.test(em) ? 'объявление на паузе — ML принимает ответ только у активного объявления' : /[а-яё]/i.test(em) ? em : em ? 'ML не принял ответ, попробуйте позже' : 'ошибка ' + r.status); $('ml-qa-res').className = 'ml-small ml-warn'; sync();
    });
  }
  async function loadQuestions() {
    qaLoaded = true;
    try { const r = await authJson('/api/ml/questions'); QA = r.ok ? r.j : null; } catch { QA = null; }
    renderQuestions();
  }
  async function loadWatch() {
    let w = null;
    try { const r = await authJson('/api/ml/watch'); w = r.ok ? r.j : null; } catch {}
    const box = $('ml-watch-body');
    $('ml-watch-at').textContent = w?.generated_at ? 'обновлено ' + (when(w.generated_at) || w.generated_at) : '';
    if (!w?.ok) { box.innerHTML = `<p class="ml-muted">${esc(w?.error || 'Сводки сторожа нет.')}</p>`; return; }
    const pct = (v) => (v == null ? '—' : String(v).replace('.', ',') + '%');
    const rate = (name, key) => {
      const r = w.rep[key], lim = w.limits[key], over = r?.pct != null && lim != null && r.pct > lim;
      return `<tr${over ? ' class="ml-watch-over"' : ''}><td>${name}</td><td>${pct(r?.pct)}${r?.n != null ? ` <span class="ml-muted ml-small">(${r.n})</span>` : ''}</td><td>${pct(lim)}</td></tr>`;
    };
    box.innerHTML = `<p>Уровень: <b>${esc(w.rep.level || '—')}</b>${w.rep.power_seller ? ' · ' + esc(w.rep.power_seller) : ''} · продаж за 60 дн.: <b>${esc(w.rep.sales_60d ?? '—')}</b>${w.status ? ` · статус: <b>${esc(w.status)}</b>` : ''}</p>`
      + `<table class="ml-jt ml-watch-t"><thead><tr><th>Показатель</th><th>Сейчас</th><th>Лимит</th></tr></thead><tbody>${rate('Споры', 'claims')}${rate('Отмены', 'cancellations')}${rate('Задержка отправки', 'delayed_handling_time')}</tbody></table>`
      + `<p>Открытых споров: <b>${w.claims_open.length}</b>${w.claims_open.length ? '<br>' + w.claims_open.map((c) => `<span class="ml-small">${esc(c.id || '')} · ${esc([c.type, c.stage, c.reason].filter(Boolean).join(' · '))}${c.due ? ' · до ' + esc(when(c.due) || c.due) : ''}</span>`).join('<br>') : ''}</p>`
      + `<p>Вопросов без ответа дольше 12 ч: <b${w.questions_unanswered_12h ? ' class="ml-warn"' : ''}>${esc(w.questions_unanswered_12h ?? '—')}</b></p>`
      + (w.last_alerts.length ? `<details><summary class="ml-small">Последние тревоги (${w.last_alerts.length})</summary><ul class="ml-small">${w.last_alerts.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></details>` : '');
  }

  function tabAllowed(t) {
    if (t === 'access') return ME.enabled && ME.admin === true;
    return !Array.isArray(ME.tabs) || ME.tabs.includes(t);
  }
  async function loadMe() {
    try { const r = await authJson('/api/ml/me'); if (r.ok) ME = { ...ME, ...r.j }; } catch { return; }
    for (const b of document.querySelectorAll('[data-tab]')) b.hidden = !tabAllowed(b.dataset.tab);
    applyRo();
    if (ME.enabled && ME.user) {
      $('ml-me-who').innerHTML = esc(ME.user.name || ME.user.email) + ' <small>' + esc(ROLE_RU[ME.user.role] || ME.user.role) + '</small>';
      $('ml-me-who').title = ME.user.email;
      $('ml-me').hidden = false;
    }
  }

  let curTab = '';
  function applyRo() {
    // Кнопки записи (.ml-w) прячем там, где у человека «смотреть»; сервер всё равно проверяет сам.
    document.body.classList.toggle('ml-ro', curTab === 'access' ? !ME.admin : curTab ? !canEdit(curTab) : ME.can_write === false);
  }

  async function loadJournal() {
    const who = $('ml-jr-who').value;
    let r; try { r = await authJson('/api/ml/journal' + (who ? '?who=' + encodeURIComponent(who) : '')); } catch { return; }
    const sel = $('ml-jr-who');
    const people = Array.isArray(r.j.people) ? r.j.people : [];
    sel.innerHTML = '<option value="">Все</option>' + people.map((p) => `<option${p === who ? ' selected' : ''}>${esc(p)}</option>`).join('');
    const list = Array.isArray(r.j.entries) ? r.j.entries : [];
    if (!list.length) { $('ml-jr').innerHTML = '<p class="ml-muted">Записей нет.</p>'; return; }
    $('ml-jr').innerHTML = '<table class="ml-jt"><thead><tr><th>Время</th><th>Кто</th><th>Вкладка</th><th>Действие</th><th>Было → стало</th><th>Результат</th></tr></thead><tbody>'
      + list.map((e) => `<tr><td>${esc(when(e.at))}</td><td title="${esc(e.email || '')}">${esc(e.name || e.email || '')}</td><td>${esc(TAB_RU[e.tab] || e.tab || '')}</td><td>${esc(e.action || '')}</td>`
        + `<td class="ml-jt-ch">${e.before || e.after ? `<span class="ml-jt-old">${esc(e.before || '—')}</span> → <span class="ml-jt-new">${esc(e.after || '—')}</span>` : ''}</td><td>${esc(e.result || '')}</td></tr>`).join('')
      + '</tbody></table>';
  }

  let acUsers = [], acTabs = [];
  const acPerms = (u) => {
    if (!u) return { summary: 'view', orders: 'view', ads: 'view', analytics: 'view', sku: 'view' };
    if (u.role === 'owner') return Object.fromEntries(acTabs.map((t) => [t, 'edit']));
    if (u.perms) return u.perms;
    const all = (u.tabs || []).includes('*');
    return Object.fromEntries(acTabs.filter((t) => all || (u.tabs || []).includes(t)).map((t) => [t, u.role === 'viewer' ? 'view' : 'edit']));
  };
  function acFill(u) {
    $('ml-ac-title').textContent = u ? 'Изменить: ' + u.email : 'Добавить человека';
    $('ml-ac-email').value = u?.email || ''; $('ml-ac-email').readOnly = !!u;
    $('ml-ac-role').value = u?.role || 'viewer';
    $('ml-ac-disabled').checked = !!u?.disabled;
    const pm = acPerms(u);
    for (const r of document.querySelectorAll('#ml-ac-tabs input[type=radio]')) r.checked = (pm[r.name.slice(6)] || '') === r.value;
    $('ml-ac-msg').textContent = ''; $('ml-ac-msg').className = 'ml-small';
  }
  const acState = (u) => (u.pending ? 'ждёт одобрения' : u.disabled ? 'закрыт' : 'открыт');
  async function loadAccess() {
    let r; try { r = await authJson('/api/ml/access'); } catch { return; }
    acUsers = Array.isArray(r.j.users) ? r.j.users : [];
    acTabs = (Array.isArray(r.j.tabs) ? r.j.tabs : []).filter((t) => t !== 'access');
    if (!$('ml-ac-tabs').children.length) {
      $('ml-ac-tabs').innerHTML = '<table class="ml-ac-pt"><thead><tr><th>Раздел</th>' + Object.values(PERM_RU).map((x) => `<th>${x}</th>`).join('') + '</tr></thead><tbody>'
        + acTabs.map((t) => `<tr><td>${esc(TAB_RU[t] || t)}</td>` + Object.keys(PERM_RU).map((v) => `<td><input type="radio" name="ml-pm-${esc(t)}" value="${v}" aria-label="${esc((TAB_RU[t] || t) + ': ' + PERM_RU[v])}"></td>`).join('') + '</tr>').join('')
        + '</tbody></table>';
      acFill(null);
    }
    const mode = r.j.mode === 'allowlist' ? 'allowlist' : 'open';
    for (const x of document.querySelectorAll('input[name="ml-ac-mode"]')) x.checked = x.value === mode;
    const pend = acUsers.filter((u) => u.pending);
    $('ml-ac-pend').hidden = !pend.length;
    $('ml-ac-pend').innerHTML = '<h3>Ожидают одобрения (' + pend.length + ')</h3><ul class="ml-ac-plist">'
      + pend.map((u) => `<li><span>${esc(u.email)}${u.name ? ' <span class="ml-muted ml-small">' + esc(u.name) + '</span>' : ''}${u.added_at ? ' <span class="ml-muted ml-small">' + esc(when(u.added_at)) + '</span>' : ''}</span>`
        + `<button type="button" class="ml-btn-sm" data-ac-on="${esc(u.email)}">Одобрить</button></li>`).join('') + '</ul>';
    const permTxt = (u) => {
      if (u.role === 'owner') return 'все — менять';
      const pm = acPerms(u), ks = Object.keys(pm);
      return ks.length ? ks.map((t) => esc(TAB_RU[t] || t) + (pm[t] === 'edit' ? ' ✎' : '')).join(', ') : '—';
    };
    $('ml-ac').innerHTML = !acUsers.length ? '<p class="ml-muted">Список пуст.</p>'
      : '<table class="ml-jt"><thead><tr><th>Email</th><th>Роль</th><th>Разделы (✎ — менять)</th><th>Доступ</th><th>Добавил</th></tr></thead><tbody>'
        + acUsers.map((u, i) => `<tr data-ac="${i}" tabindex="0" class="${u.disabled ? 'ml-off' : ''}" title="Нажмите, чтобы изменить"><td>${esc(u.email)}${u.name ? '<br><span class="ml-muted ml-small">' + esc(u.name) + '</span>' : ''}${u.email === r.j.admin ? ' <span class="ml-muted ml-small">(администратор)</span>' : ''}</td><td>${esc(ROLE_RU[u.role] || u.role)}</td>`
          + `<td class="ml-small">${permTxt(u)}</td>`
          + `<td class="ml-ac-st"><span class="ml-small">${acState(u)}</span>${u.email === ME.user?.email ? '' : `<br><button type="button" class="ml-btn-sm" data-ac-${u.disabled ? 'on' : 'off'}="${esc(u.email)}">${u.pending ? 'Одобрить' : u.disabled ? 'Открыть доступ' : 'Закрыть доступ'}</button>`}</td>`
          + `<td class="ml-small">${esc(u.added_by || '')}${u.added_at ? '<br>' + esc(when(u.added_at)) : ''}</td></tr>`).join('')
        + '</tbody></table>';
  }
  async function acPost(url, body, msgEl) {
    let r; try { r = await authJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
    catch { r = { ok: false, status: 0, j: { error: 'Нет связи с сервером' } }; }
    if (msgEl) { msgEl.textContent = r.ok ? 'Сохранено, записано в журнал' : (r.j.error || 'Ошибка ' + r.status); msgEl.className = 'ml-small ' + (r.ok ? 'ml-ac-msg-ok' : 'ml-ac-msg-bad'); }
    return r;
  }
  async function toggleAccess(e) {
    const b = e.target.closest('[data-ac-on],[data-ac-off]'); if (!b) return false;
    e.stopPropagation();
    const on = b.hasAttribute('data-ac-on'), email = on ? b.dataset.acOn : b.dataset.acOff;
    if (!confirm((on ? 'Открыть доступ: ' : 'Закрыть доступ: ') + email + '?')) return true;
    b.disabled = true;
    const r = await acPost('/api/ml/access/toggle', { email, disabled: !on }, $('ml-ac-mmsg'));
    if (r.ok) await loadAccess(); else b.disabled = false;
    return true;
  }
  async function setMode(e) {
    const mode = e.target.value;
    if (mode === 'allowlist' && !confirm('Только разрешённых: новые аккаунты увидят «нет доступа» и попадут в список ожидающих. Включить?')) { loadAccess(); return; }
    const r = await acPost('/api/ml/access/mode', { mode }, $('ml-ac-mmsg'));
    if (!r.ok) loadAccess();
  }
  async function saveAccess(e) {
    e.preventDefault();
    const msg = $('ml-ac-msg');
    const perms = {};
    for (const x of document.querySelectorAll('#ml-ac-tabs input[type=radio]:checked')) if (x.value) perms[x.name.slice(6)] = x.value;
    const body = { email: $('ml-ac-email').value.trim(), role: $('ml-ac-role').value, disabled: $('ml-ac-disabled').checked, perms, tabs: Object.keys(perms) };
    msg.textContent = 'Сохраняю…'; msg.className = 'ml-small';
    const r = await acPost('/api/ml/access', body, null);
    if (!r.ok) { msg.textContent = r.j.error || 'Ошибка ' + r.status; msg.className = 'ml-small ml-ac-msg-bad'; return; }
    await loadAccess(); acFill(r.j.user);
    msg.textContent = 'Сохранено, записано в журнал'; msg.className = 'ml-small ml-ac-msg-ok';
  }

  async function loadUserNotes() {
    let r; try { r = await authJson('/api/ml/notes'); } catch { return; }
    const list = Array.isArray(r.j.notes) ? r.j.notes : [];
    const me = ME.user?.email;
    $('ml-un').innerHTML = !list.length ? '<p class="ml-muted">Примечаний пока нет.</p>'
      : '<ul class="ml-unlist">' + list.map((n) => `<li><div class="ml-un-meta">${esc(n.name || n.email || '')} · ${esc(when(n.at))}</div><div class="ml-un-text">${esc(n.text || '')}</div>`
        + ((canEdit('notes') || n.email === me) ? `<button type="button" class="ml-btn-sm ml-w" data-un-del="${esc(n.id)}">Удалить</button>` : '') + '</li>').join('') + '</ul>';
  }
  async function addUserNote(e) {
    e.preventDefault();
    const text = $('ml-un-text').value.trim(); if (!text) return;
    try {
      const r = await authJson('/api/ml/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      if (!r.ok) { alert(r.j.error || 'Ошибка ' + r.status); return; }
    } catch { return; }
    $('ml-un-text').value = ''; loadUserNotes();
  }
  async function delUserNote(e) {
    const b = e.target.closest('[data-un-del]'); if (!b || !confirm('Удалить примечание?')) return;
    try {
      const r = await authJson('/api/ml/notes/' + encodeURIComponent(b.dataset.unDel), { method: 'DELETE' });
      if (!r.ok) { alert(r.j.error || 'Ошибка ' + r.status); return; }
    } catch { return; }
    loadUserNotes();
  }
  function initAuthUi() {
    for (const x of document.querySelectorAll('[data-tab]')) TAB_RU[x.dataset.tab] = x.textContent.trim();
    $('ml-jr-who').addEventListener('change', loadJournal);
    $('ml-ac-form').addEventListener('submit', saveAccess);
    $('ml-ac-reset').addEventListener('click', (e) => { e.preventDefault(); acFill(null); });
    const pickRow = (tr) => { const u = acUsers[Number(tr.dataset.ac)]; if (u) { acFill(u); $('ml-ac-form').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } };
    $('ml-ac').addEventListener('click', async (e) => { if (await toggleAccess(e)) return; const tr = e.target.closest('tr[data-ac]'); if (tr) pickRow(tr); });
    $('ml-ac').addEventListener('keydown', (e) => { const tr = e.target.closest('tr[data-ac]'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pickRow(tr); } });
    $('ml-ac-pend').addEventListener('click', toggleAccess);
    for (const x of document.querySelectorAll('input[name="ml-ac-mode"]')) x.addEventListener('change', setMode);
    $('ml-un-form').addEventListener('submit', addUserNote);
    $('ml-un').addEventListener('click', delUserNote);
    $('ml-cf').addEventListener('click', cardFixClick);
    $('ml-pr-cf').addEventListener('click', cardFixClick);
    $('ml-cf').addEventListener('toggle', cfToggle, true);
    $('ml-pr-cf').addEventListener('toggle', cfToggle, true);
  }

  // ---- #168 «Ошибки карточек» + «Исправить» (владелец 12.11: «Без исправить ничего не делать») ----
  // Список/план — только чтение (card_fix.py list/plan). Запись в ML — только POST после клика владельца
  // и двух подтверждений «что → на что»; ни автоприменения, ни «исправить всё».
  // Решение владельца 12.11: строки «рекомендация:…» — «Применить» только записывает решение в журнал /ml.
  let cfItems = null; let cfCanFix = false; const cfRes = {}; let cfBusy = false; const cfExp = new Set((() => { try { return JSON.parse(localStorage.getItem('ml-cf-exp') || '[]'); } catch { return []; } })()); let cfOnlyFix = false;
  // Раскрытые группы «Ошибок товара» (16.11) — запоминаем между заходами; details не всплывает toggle, ловим на захвате.
  const cfToggle = (e) => { const d = e.target; if (!d.matches?.('details[data-cf-g]')) return; const k = d.dataset.cfG;
    if (d.open) cfExp.add(k); else cfExp.delete(k); try { localStorage.setItem('ml-cf-exp', JSON.stringify([...cfExp].slice(-200))); } catch { /* private mode */ } };
  const cfRec = (it) => !it.can_apply && /^рекомендация/i.test(String(it.status || ''));
  const cfRisk = (r) => { const w = String(r || '').toLowerCase(); return w.startsWith('высок') ? 'hi' : w.startsWith('сред') ? 'mid' : 'lo'; };
  function cfState(it) {
    const r = cfRes[it.id];
    if (it.applied || r?.ok) return ['done', 'исправлено'];
    if (r?.dec) return ['done', 'решение записано · в ML ничего не отправлено'];
    if (r?.err) return ['err', 'ошибка: ' + r.err];
    if (it.can_apply) return ['prop', 'предложено'];
    if (cfRec(it)) return ['prop', 'рекомендация · в ML ничего не пишется'];
    return ['wait', svcNote(it.status) || 'нет исправления'];
  }
  function cfBtn(it) {
    const [st] = cfState(it);
    if (st === 'done') return '';
    if (cfRec(it)) return canEdit('notes') ? `<button type="button" class="ml-btn-sm ml-cf-btn" data-cf-dec="${esc(it.id)}"${cfBusy ? ' disabled' : ''}>Применить</button>` : '<span class="ml-muted ml-small">решает владелец</span>';
    if (!it.can_apply) return '';
    if (!cfCanFix || !canEdit('notes')) return '<span class="ml-muted ml-small">исправляет владелец</span>';
    return `<button type="button" class="ml-btn-sm ml-cf-btn" data-cf-fix="${esc(it.id)}"${cfBusy ? ' disabled' : ''}>Исправить</button>`;
  }
  // 12.11 (A4): служебные коды полей ML → человеческие подписи; артикул SKU в карточке не показываем.
  const CF_FIELD = { HAND_STRAPS_COLOR: 'цвет ручек', FABRIC_DESIGN: 'рисунок ткани', title: 'заголовок', description: 'описание', HARDWARE_FINISH: 'цвет фурнитуры', MODEL: 'модель', BRAND: 'бренд', EXTERNAL_MATERIAL: 'внешний материал', HANDBAG_TYPE: 'тип сумки', WITH_BRAND_LOGO: 'логотип бренда', COLOR: 'цвет', GENDER: 'пол', MATERIAL: 'материал', stock_full: 'остаток на складе Full', fulfillment: 'склад Full', sku: 'артикул' };
  const cfField = (f) => String(f || '').replace(/\bCOLOR против SKU\b/, 'цвет против артикула').replace(/[\p{L}_]+/gu, (w) => CF_FIELD[w] || (/^[\p{Lu}_]+$/u.test(w) ? w.toLowerCase().replace(/_/g, ' ') : w));
  const cfSt = (it) => { const [c, t] = cfState(it); return `<span class="ml-cf-st ml-cf-st-${c}">${esc(t)}</span>`; };
  // P1 владельца 12.11: «нет нашего sku, нет фото» — фото варианта, наш SKU, название и ссылка.
  // Сначала поля из API (Лукас), затем уже загруженные данные страницы (page.sku → вариант по variation_id/SKU); запросов к ML нет.
  const https = (u) => (typeof u === 'string' ? (/^http:\/\/[\w.-]*mlstatic\.com\//.test(u) ? 'https://' + u.slice(7) : /^https:\/\//.test(u) ? u : '') : '');
  function cfInfo(it) {
    const s = (Array.isArray(page?.sku) ? page.sku : []).find((x) => x?.mlb === it.mlb) || {};
    const vs = Array.isArray(s.variants) ? s.variants : [];
    const v = vs.find((x) => x && it.variation_id && String(x.variation_id) === String(it.variation_id))
      || vs.find((x) => x && it.sku && x.sku === it.sku) || {};
    const feed = (Array.isArray(page?.orders_hourly?.feed) ? page.orders_hourly.feed : []).find((o) => o?.mlb === it.mlb && https(o.thumb));
    return {
      thumb: https(it.thumb) || https(it.picture) || https(v.thumb) || https(s.thumb) || https(feed?.thumb),
      sku: it.seller_sku || it.sku || v.sku || '', title: it.title || s.title || '',
      link: https(it.permalink) || https(s.permalink), variant: it.variant || v.label || [v.attrs?.cor, v.attrs?.tamanho].filter(Boolean).join(' / '),
    };
  }
  const cfImg = (inf, cls) => (inf.thumb ? `<img class="${cls}" src="${esc(inf.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="${cls} ml-thumb-ph" aria-hidden="true">📦</span>`);
  const cfWhat = (it) => { const inf = cfInfo(it); return `${inf.sku ? `<b class="ml-cf-sku">${esc(inf.sku)}</b><br>` : ''}${esc(it.code || '')}${it.group ? ' · ' + esc(it.group) : ''}<br><span class="ml-muted ml-small">${esc(it.mlb || '')}${inf.variant ? ' · ' + esc(inf.variant) : ''}</span>`; };
  const cfVal = (v) => cfField(String(v ?? '').replace(/^\s*[\p{Lu}_]+\s*=\s*/u, '')); // «HAND_STRAPS_COLOR = Bordô» → «Bordô»
  // Своё окно вместо confirm(): resolve(true) только по «Применить»; для правки в ML — ещё и галочка «проверил».
  function cfModal(it, o) {
    return new Promise((done) => {
      const inf = cfInfo(it);
      let d = document.getElementById('ml-cfm');
      if (!d) { d = document.createElement('dialog'); d.id = 'ml-cfm'; d.className = 'ml-aa-dlg ml-cfm'; document.body.appendChild(d); }
      const row = (k, v) => (v ? dRow(k, v) : '');
      d.innerHTML = `<form method="dialog"><h3>${esc(o.head)}</h3>`
        + `<div class="ml-cfm-top"><button type="button" class="ml-cfm-pic" title="${inf.thumb ? 'Показать крупно' : 'Фото нет'}"${inf.thumb ? '' : ' disabled'}>${cfImg(inf, 'ml-cfm-img')}</button>`
        + `<div class="ml-cfm-id"><div class="ml-cfm-sku">${inf.sku ? 'Наш SKU: <b>' + esc(inf.sku) + '</b>' : '<span class="ml-muted">SKU не найден</span>'}</div>`
        + (inf.title ? `<div class="ml-cfm-title">${esc(inf.title)}</div>` : '')
        + `<div class="ml-muted ml-small">${esc(it.mlb || '')}${inf.variant ? ' · вариант: ' + esc(inf.variant) : ''}${it.group ? ' · ' + esc(it.group) : ''}</div>`
        + (inf.link ? `<a class="ml-small" href="${esc(inf.link)}" target="_blank" rel="noopener noreferrer">Открыть на ML ↗</a>` : '') + '</div></div><dl>'
        + o.rows.map(([k, v]) => row(k, v ? esc(v) : '')).join('') + '</dl>'
        + (o.warn ? `<p class="ml-cfm-warn ml-cf-risk-${cfRisk(it.risk)}">${esc(o.warn)}</p>` : '')
        + (o.check ? `<label class="ml-cfm-chk"><input type="checkbox"> ${esc(o.check)}</label>` : '')
        + `<div class="ml-aa-dbtns"><button value="no" class="ml-aa-q2">Отмена</button><button value="yes" class="ml-aa-go"${o.check ? ' disabled' : ''}>${esc(o.ok || 'Применить')}</button></div></form>`;
      const pic = d.querySelector('.ml-cfm-pic'); pic.addEventListener('click', () => d.classList.toggle('ml-cfm-big'));
      const chk = d.querySelector('.ml-cfm-chk input'); const go = d.querySelector('button[value="yes"]');
      if (chk) chk.addEventListener('change', () => { go.disabled = !chk.checked; });
      d.classList.remove('ml-cfm-big'); d.returnValue = '';
      d.addEventListener('close', () => done(d.returnValue === 'yes' && (!chk || chk.checked)), { once: true });
      d.showModal(); d.querySelector('button[value="no"]').focus();
    });
  }
  function renderCardFix() {
    const box = $('ml-cf'); const pbox = $('ml-pr-cf');
    if (!cfItems) return;
    const ph = (it) => cfImg(cfInfo(it), 'ml-thumb');
    const n = cfItems.length; const nOk = cfItems.filter((i) => i.can_apply).length;
    const span = n ? `${n} · можно исправить кнопкой: ${nOk}` : '';
    $('ml-cf-span').textContent = ''; $('ml-pr-cf-span').textContent = '';
    if (!n) { box.innerHTML = pbox.innerHTML = '<p class="ml-muted">Ошибок карточек нет</p>'; return; }
    // 14.11 (владелец): «Открытые» сверху (высокий риск первым), «Исправленные» одной строкой-счётчиком, пополнение — отдельный блок-таблица;
    // карточка — одна строка (фото, SKU, цвет, «поле: было → надо», бейдж риска), подробности по нажатию.
    const isStock = (it) => it.field === 'остаток' || /пополнить|^остатки$/i.test(String(it.group || ''));
    const tidy = (s) => String(s ?? '').replace(/\s*\((?:[^()]*ml\.db[^()]*|снимок[^()]*)\)/gi, '').replace(/;\s*$/, '').trim();
    const cut = (v) => { const t = String(v).replace(/^[^→]{0,40}→\s*/, '').replace(/\s*\[черновик.*$/is, '').replace(/\s*;.*$/s, '').replace(/\s*\(.*$/s, '').replace(/\s+у \d+ вариаци.*$/s, '').trim(); return t.length > 110 ? t.slice(0, 108) + '…' : t; };
    const seen = new Set();
    const errs = cfItems.filter((it) => !isStock(it)).filter((it) => { const k = [it.mlb, it.variant, it.field, it.proposal].join('|'); if (seen.has(k)) return false; seen.add(k); return true; });
    const isDone = (it) => cfState(it)[0] === 'done';
    const rank = (it) => ({ hi: 0, mid: 1, lo: 2 })[cfRisk(it.risk)];
    const byRisk = (a, b) => rank(a) - rank(b);
    const open = errs.filter((it) => !isDone(it)).sort(byRisk); const fixed = errs.filter(isDone);
    const RL = { hi: 'высокий', mid: 'средний', lo: 'низкий' };
    const kOf = (it) => { const g = (x) => (/^K\d+$/i.test(String(x.group || '')) ? String(x.group).toUpperCase() : ''); return g(it) || g(cfItems.find((x) => x.mlb === it.mlb && g(x)) || {}) || g({ group: (Array.isArray(page?.sku) ? page.sku : []).find((x) => x?.mlb === it.mlb)?.k }); };
    const skuLbl = (it, inf) => {
      const raw = String(inf.sku || '').trim();
      if (raw) { const t = raw.split(/[\s\/-]+/).filter(Boolean); const k = (t.find((x) => /^k\d+$/i.test(x)) || kOf(it)).toUpperCase(); return (raw.match(/^[A-Za-z]+-?\d+[A-Za-z]*/) || [t[0]])[0] + (k ? ' · ' + k : ''); }
      const nm = String(inf.title || '').split(/\s+/).slice(0, 3).join(' ');
      return [kOf(it), nm].filter(Boolean).join(' · ') || it.mlb || '';
    };
    const row = (it, j, k, more) => {
      const inf = cfInfo(it); const rk = cfRisk(it.risk);
      const refs = /разнесено/i.test(String(it.proposal)) ? [...String(it.proposal).matchAll(/строк[аи]\s+(\w+)/g)].map((m) => cfItems.find((x) => x.mlb === it.mlb && x.code === m[1])).filter(Boolean) : null;
      const what = refs ? (refs.length ? refs.map((r) => `${esc(cfField(r.field))}: <s>${esc(cut(r.current ?? '—'))}</s> → <b>${esc(cut(cfVal(r.proposal)))}</b>`).join('; ') : 'см. подробнее') : it.field ? `${esc(cfField(it.field))}: <s>${esc(cut(it.current ?? '—'))}</s> → <b>${esc(cut(cfVal(it.proposal)))}</b>` : esc(tidy(it.proposal) || tidy(it.fact));
      return `<details class="ml-cf2${j ? ' ml-cf-sub' : ''}" data-cf="${esc(it.id)}"${j ? ` data-cf-grp="${esc(k)}"${cfExp.has(k) ? '' : ' hidden'}` : ''}><summary>${ph(it)}`
        + `<span class="ml-cf2-id"><b class="ml-cf-sku">${esc(skuLbl(it, inf))}</b>${inf.variant ? `<span class="ml-muted"> · ${esc(inf.variant)}</span>` : ''}</span>`
        + `<span class="ml-cf2-what">${what}</span><span class="ml-cf2-risk ml-cf-risk-${rk}">${RL[rk]}</span>${j ? '' : more}</summary>`
        + `<div class="ml-cf2-body"><p>${esc(tidy(it.fact))}</p>${it.field ? `<p><b>Как исправить:</b> ${esc(cfVal(it.proposal))}</p>` : ''}<p class="ml-small ml-cf-risk-${rk}"><b>Риск:</b> ${esc(it.risk || '—')}</p>`
        + `<p class="ml-muted ml-small">${esc(it.mlb || '')}${it.group ? ' · ' + esc(it.group) : ''}${inf.title ? ' · ' + esc(inf.title) : ''}${inf.link ? ` · <a href="${esc(inf.link)}" target="_blank" rel="noopener noreferrer">на ML ↗</a>` : ''}</p>`
        + `<div class="ml-cf-foot">${cfSt(it)} ${cfBtn(it)}</div></div></details>`;
    };
    // 16.11 (владелец): «группировать по артикулу и сворачивать». Группа = K-номер (kOf), иначе база SKU, иначе MLB —
    // у K11 пять MLB в одной группе. Свёрнутая строка: фото, «K11 · BG80608», число ошибок, макс. риск, поля ×N.
    // Внутри — подгруппы по полю и строки вариаций. Группы по макс. риску, внутри — по риску; по умолчанию всё свёрнуто.
    const skuBase = (it) => { const m = String(cfInfo(it).sku || '').trim().match(/^[A-Za-z]+-?\d+[A-Za-z]*/); return m ? m[0].toUpperCase() : ''; };
    const fldOf = (it) => (it.field ? cfField(it.field) : (it.group && !/^K\d+$/i.test(String(it.group)) ? String(it.group) : 'прочее'));
    const list = (arr, pre) => {
      const g = new Map();
      arr.forEach((it) => { const k = kOf(it) || skuBase(it) || String(it.mlb || it.id); if (!g.has(k)) g.set(k, []); g.get(k).push(it); });
      const top = (a) => Math.min(...a.map(rank));
      return [...g].map(([k, a]) => [k, a.slice().sort(byRisk)]).sort((x, y) => top(x[1]) - top(y[1]) || y[1].length - x[1].length).map(([k, a]) => {
        const key = pre + k; const rk = ['hi', 'mid', 'lo'][top(a)];
        const base = a.map(skuBase).find(Boolean) || ''; const lbl = [kOf(a[0]), base && base !== k ? base : ''].filter(Boolean).join(' · ') || k;
        const flds = new Map(); a.forEach((it) => { const f = fldOf(it); if (!flds.has(f)) flds.set(f, []); flds.get(f).push(it); });
        const sum = [...flds].map(([f, x]) => esc(f) + (x.length > 1 ? ' ×' + x.length : '')).join(', ');
        const nMlb = new Set(a.map((it) => it.mlb)).size; const open = cfExp.has(key);
        return `<details class="ml-cf2 ml-cf-grp" data-cf-g="${esc(key)}"${open ? ' open' : ''}><summary>${ph(a.find((it) => cfInfo(it).thumb) || a[0])}`
          + `<span class="ml-cf2-id"><b class="ml-cf-sku">${esc(lbl)}</b><span class="ml-muted ml-small"> · ${nMlb > 1 ? nMlb + ' объявл.' : esc(a[0].mlb || '')}</span></span>`
          + `<span class="ml-cf2-what">${sum}</span><span class="ml-cf2-risk ml-cf-risk-${rk}">${RL[rk]}</span><span class="ml-cf-gn" aria-label="ошибок">${a.length}</span></summary>`
          + `<div class="ml-cf-gbody">${[...flds].map(([f, x]) => `<div class="ml-cf-fh">${esc(f)} · ${x.length}</div>` + x.map((it) => row(it, 0, key, '')).join('')).join('')}</div></details>`;
      }).join('');
    };
    // Пополнение: «цвет | сейчас | продано | нужно» из текста proposal («Preto 24 шт. (сейчас 0, продано всего 130)»); остальное — в строке под таблицей.
    const stock = cfItems.filter(isStock);
    const need = stock.filter((it) => /пополнить/i.test(String(it.group || '')));
    const stkRows = (it) => [...String(it.proposal || '').matchAll(/([^\s;—:]+)\s+(\d+)\s*шт\.\s*\(сейчас\s+(\d+),\s*продано всего\s+(\d+)\)/g)].map((m) => `<tr><td>${esc(m[1])}</td><td>${m[3]}</td><td>${m[4]}</td><td><b>${m[2]}</b></td></tr>`);
    const stkOne = (it) => { const inf = cfInfo(it); const r = stkRows(it);
      return `<div class="ml-cf-stk-h">${ph(it)}<span><b>${esc([kOf(it), inf.title].filter(Boolean).join(' · ') || it.mlb)}</b><br><span class="ml-muted ml-small">${esc(it.mlb || '')}</span></span></div>`
        + (r.length ? `<table class="ml-cf-stk"><thead><tr><th>цвет</th><th>сейчас</th><th>продано</th><th>нужно</th></tr></thead><tbody>${r.join('')}</tbody></table>` : `<p class="ml-small ml-cf-risk-hi">${esc(it.proposal || '')}</p>`); };
    const check = stock.filter((it) => !/пополнить/i.test(String(it.group || '')));
    const stockHtml = stock.length ? `<section class="ml-cf-stock"><h3>Пополнение склада</h3>` + need.map(stkOne).join('')
      + (check.length ? `<details><summary class="ml-small">К сверке остатков: ${check.length}</summary>${check.map((it) => `<p class="ml-small"><b>${esc(it.mlb || '')}</b> · ${esc(it.current ?? '')}</p>`).join('')}</details>` : '') + '</section>' : '';
    const nFix = open.filter((it) => it.can_apply).length;
    const shown = cfOnlyFix ? open.filter((it) => it.can_apply) : open;
    const html = stockHtml + `<div class="ml-cf2-head"><h3 class="ml-cf2-h">Ошибки товара · ${open.length} открытых</h3>`
      + (nFix ? `<button type="button" class="ml-cf-tog" data-cf-only aria-pressed="${cfOnlyFix}">${cfOnlyFix ? 'показать все' : 'исправить ' + nFix + ' кнопкой'}</button>` : '') + '</div>'
      + (shown.length ? list(shown, '') : '<p class="ml-muted">Открытых ошибок нет</p>')
      + (fixed.length ? `<details class="ml-cf2-fixed"${cfExp.has('fixed') ? ' open' : ''} data-cf-g="fixed"><summary>Исправленные · ${fixed.length}</summary>${list(fixed, 'f:')}</details>` : '');
    box.innerHTML = pbox.innerHTML = html;
  }
  async function loadCardFix() {
    const r = await authJson('/api/ml/card-fix').catch(() => null);
    if (!r || !r.ok) {
      const m = `<p class="ml-err">Не удалось загрузить ошибки карточек${r?.j?.error ? ': ' + esc(r.j.error) : ''}</p>`;
      $('ml-cf').innerHTML = $('ml-pr-cf').innerHTML = m; return;
    }
    cfItems = Array.isArray(r.j.items) ? r.j.items : []; cfCanFix = r.j.can_fix === true;
    renderCardFix();
  }
  async function cardFixDecision(b) {
    const id = b.dataset.cfDec; const it = (cfItems || []).find((x) => x.id === id); if (!it) return;
    if (!await cfModal(it, { head: 'Принять рекомендацию?', rows: [['Что меняем', it.field ? cfField(it.field) : ''], ['Сейчас указано', cfVal(it.current)], ['Рекомендация', it.field ? cfVal(it.proposal) : cfField(it.proposal || '')], ['Почему', it.fact || '']],
      warn: 'Решение запишется в журнал. В Mercado Livre ничего не отправляется — правка вручную.' })) return;
    cfBusy = true; b.disabled = true;
    try {
      const r = await authJson('/api/ml/decision', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, item: [it.sku || it.mlb, it.field ? cfField(it.field) : 'заголовок'].filter(Boolean).join(' — '), proposal: it.proposal || '' }) });
      cfRes[id] = r.ok && r.j.ok ? { dec: true } : { err: r.j.error || ('код ' + r.status) };
    } catch (err) { cfRes[id] = { err: String(err?.message || err) }; }
    finally { cfBusy = false; renderCardFix(); }
  }
  async function cardFixClick(e) {
    if (e.target.closest('[data-cf-only]')) { cfOnlyFix = !cfOnlyFix; return renderCardFix(); }
    const tg = e.target.closest('[data-cf-tog]');
    if (tg) { const k = tg.dataset.cfTog; if (cfExp.has(k)) cfExp.delete(k); else cfExp.add(k); return renderCardFix(); }
    const d = e.target.closest('[data-cf-dec]'); if (d && !cfBusy) return cardFixDecision(d);
    const b = e.target.closest('[data-cf-fix]'); if (!b || cfBusy) return;
    const id = b.dataset.cfFix; const it = (cfItems || []).find((x) => x.id === id); if (!it) return;
    cfBusy = true; b.disabled = true;
    try {
      const p = await authJson('/api/ml/card-fix/plan/' + encodeURIComponent(id));
      if (!p.ok || p.j.can_apply !== true) { cfRes[id] = { err: (p.j.reasons || []).join('; ') || p.j.error || 'исправление недоступно' }; return; }
      const isTitle = (p.j.kind || it.kind) === 'title'; // kind=title (Лукас, 12.11): правка заголовка — старый → новый
      const risk = cfRisk(it.risk) === 'hi' ? '⚠ Высокий риск: ' + it.risk + '. Проверьте фото и описание перед изменением. ' : (it.risk ? 'Риск: ' + it.risk + '. ' : '');
      // Вторым подтверждением вместо второго confirm() — обязательная галочка в том же окне.
      if (!await cfModal(it, {
        head: isTitle ? 'Исправить заголовок в Mercado Livre?' : 'Исправить карточку в Mercado Livre?',
        rows: [['Что меняем', isTitle ? 'заголовок' : cfField(it.field)], ['Сейчас указано', cfVal(p.j.current ?? it.current)], ['Станет', cfVal(p.j.proposal ?? it.proposal)], ['Почему', it.fact || '']],
        warn: risk + 'Изменение сразу уйдёт в Mercado Livre и запишется в журнал.', check: 'Проверил фото и SKU — это нужный товар', ok: 'Применить',
      })) return;
      const r = await authJson('/api/ml/card-fix', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
      cfRes[id] = r.ok && r.j.ok !== false ? { ok: true } : { err: r.j.error || r.j.reason || ('код ' + r.status) };
    } catch (err) { cfRes[id] = { err: String(err?.message || err) }; }
    finally { cfBusy = false; renderCardFix(); }
  }

  // ---- Tabs (hash, no reload) ----
  const NO_PERIOD = ['positions', 'notes', 'problems', 'audit', 'giveaway', 'claims', 'content', 'journal', 'access'];
  function showTab() {
    const h = location.hash.replace('#', '');
    const ok = (t) => TABS.includes(t) && tabAllowed(t);
    const tab = ok(h) ? h : ok('orders') ? 'orders' : TABS.find(ok) || 'orders'; // 08.11: «Заказы» по умолчанию
    for (const b of document.querySelectorAll('[data-tab]')) {
      const on = b.dataset.tab === tab;
      b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
      if (on && b.scrollIntoView) b.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
    for (const t of TABS) $('tab-' + t).hidden = t !== tab;
    curTab = tab; applyRo();
    // 10.11 (T-ML-PERIOD): период только там, где данные за период
    $('ml-bar').hidden = NO_PERIOD.includes(tab);
    if (tab === 'audit' && !auditLoaded) loadAudit();
    if (tab === 'giveaway' && !gvLoaded) loadGiveaway();
    if (tab === 'claims') loadClaims();
    if (tab === 'content') loadContentJobs();
    if (tab === 'summary' && !qaLoaded) { loadQuestions(); loadWatch(); }
    if (tab === 'journal') loadJournal();
    if (tab === 'access') loadAccess();
    if (tab === 'notes') loadUserNotes();
    if (tab === 'notes' || tab === 'problems') loadCardFix();
    $('ml-tip').hidden = true;
  }

  function setUpdated(text) { $('ml-updated').textContent = text; }

  async function load() {
    let res;
    try {
      const r = await fetch('/api/ml/page', { cache: 'no-store', credentials: 'same-origin' });
      if (r.status === 401) { location.href = '/ml/auth/login'; return; }
      res = await r.json();
    } catch {
      setUpdated('Нет связи с сервером — повтор через 60 с');
      return;
    }
    if (res.state === 'waiting' || res.state === 'error') {
      $('ml-content').hidden = true; $('ml-waiting').hidden = false;
      $('ml-waiting').querySelector('h2').textContent = res.state === 'waiting' ? 'Ждём токен' : 'Отчёт недоступен';
      $('ml-checked').textContent = (res.error ? res.error + ' · ' : '') + 'Проверено: ' + plus7(res.checked_at);
      setUpdated('Обновлено: —');
      return;
    }
    const firstPage = !page;
    page = res.data || {};
    $('ml-waiting').hidden = true; $('ml-content').hidden = false;
    const acc = page.account || {};
    $('ml-account').textContent = acc.nickname || 'Продажи, реклама, маржа';
    // Одна метка времени (08.11) — «Обновлено в» только в блоке заказов сверху.
    setUpdated('');
    renderAll();
    loadProblems();
    if (cfItems && firstPage) renderCardFix(); // фото/SKU «Ошибок карточек» берутся из page — список мог прийти раньше страницы
  }

  // Hint on «i» / tap (touch has no hover title).
  function tipFor(target) {
    const el = target.closest?.('[data-tip]');
    const tip = $('ml-tip');
    if (!el) { tip.hidden = true; return; }
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth; const th = tip.offsetHeight;
    tip.style.left = Math.max(6, Math.min(window.innerWidth - tw - 6, r.left + r.width / 2 - tw / 2)) + 'px';
    tip.style.top = (r.top - th - 6 > 4 ? r.top - th - 6 : r.bottom + 6) + 'px';
  }

  // ---- «Фото → 3D» (Trellis 2) — только владелец (владелец 15.12.2026). Сервер отдаёт 403 остальным. ----
  let P3D = { models: {}, publicReady: false, model: 'trellis2', upload: null, sel: [], items: [], timers: {} };
  const p3dSpec = () => P3D.models[P3D.model] || null;
  const p3dIsMulti = () => !!p3dSpec()?.multiview;
  const p3dMax = () => p3dSpec()?.maxImages || 1;
  const p3dMin = () => p3dSpec()?.minImages || 1;
  const p3dMsg = (t, warn) => { const el = $('ml-p3d-msg'); if (el) { el.textContent = t || ''; el.classList.toggle('ml-warn', !!warn); } };
  async function p3dOnMe() {
    if (!(ME.enabled && ME.admin === true)) { const b = $('ml-p3d'); if (b) b.hidden = true; return; }
    const box = $('ml-p3d'); if (!box) return; box.hidden = false;
    try { const r = await authJson('/api/ml/photo3d/config'); if (r.ok && r.j.ok) { P3D.models = r.j.models || {}; P3D.publicReady = !!r.j.publicReady; } } catch {}
    p3dRenderModels();
    if (!P3D.publicReady) p3dMsg('Публичный URL панели не настроен — Trellis не сможет забрать картинку. Сообщите об этом.', true);
    p3dLoadJobs();
  }
  function p3dRenderModels() {
    const box = $('ml-p3d-models'); if (!box) return;
    const ents = Object.entries(P3D.models);
    box.innerHTML = ents.map(([id, m]) => {
      const cost = m.credits == null ? '<small class="ml-muted">цена по факту</small>' : `<small>${m.credits} кр</small>`;
      const dis = m.ready ? '' : ' disabled';
      const tag = m.multiview ? '<small class="ml-muted">2–4 фото</small>' : (m.ready ? '' : '<small class="ml-muted">недоступно</small>');
      return `<button type="button" role="radio" data-p3d-model="${esc(id)}"${id === P3D.model ? ' aria-checked="true"' : ''}${dis}><b>${esc(m.label)}</b>${cost}${tag}</button>`;
    }).join('');
    p3dCost();
  }
  // При смене модели подрезаем выбор под лимит и минимум текущей модели.
  function p3dSyncSel() {
    const max = p3dMax();
    if (P3D.sel.length > max) P3D.sel = P3D.sel.slice(0, max);
    if (!p3dIsMulti() && P3D.sel.length > 1) P3D.sel = P3D.sel.slice(0, 1);
    P3D.upload = P3D.sel[0] || null;
  }
  function p3dCost() {
    const m = p3dSpec(); const el = $('ml-p3d-cost');
    if (el) {
      const n = P3D.sel.length;
      const price = m && m.credits != null ? `Стоимость: ${m.credits} кредитов` : 'Стоимость определится по факту';
      const pick = p3dIsMulti() ? ` · выбрано ${n} из ${p3dMax()} (нужно от ${p3dMin()})` : (n ? ' · 1 фото' : '');
      el.textContent = m ? price + pick : '';
    }
    const ok = m && m.ready && (p3dIsMulti() ? P3D.sel.length >= p3dMin() : P3D.sel.length >= 1);
    const go = $('ml-p3d-go'); if (go) go.disabled = !ok;
  }
  async function p3dUploadFile(file) {
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) { p3dMsg(/\.zip$/i.test(file.name) ? 'Архив больше 100 МБ' : 'Фото больше 100 МБ', true); return; }
    p3dMsg('Загрузка…');
    const type = file.type || (/\.zip$/i.test(file.name) ? 'application/zip' : 'application/octet-stream');
    let r; try { r = await authJson('/api/ml/photo3d/upload', { method: 'POST', headers: { 'Content-Type': type }, body: file }); }
    catch { p3dMsg('Нет связи с сервером', true); return; }
    if (!r.ok || !r.j.ok) { p3dMsg(r.j.error || 'Не удалось загрузить', true); return; }
    // Накапливаем фото (одиночные догружаются к списку; архив заменяет список).
    if (r.j.kind === 'zip') { P3D.items = r.j.items || []; P3D.sel = []; }
    else { const ex = new Set(P3D.items.map((x) => x.id)); for (const it of (r.j.items || [])) if (!ex.has(it.id)) P3D.items.push(it); }
    // автоподбор выбора
    if (!P3D.sel.length) P3D.sel = P3D.items.slice(0, p3dIsMulti() ? Math.min(p3dMin(), P3D.items.length) : 1).map((x) => x.id);
    p3dSyncSel();
    p3dRenderThumbs();
    p3dMsg(r.j.kind === 'zip' ? `В архиве ${P3D.items.length} фото — отметьте нужные` : (p3dIsMulti() ? 'Отметьте 2–4 ракурса' : ''));
    p3dCost();
  }
  function p3dRenderThumbs() {
    const box = $('ml-p3d-thumbs'); if (!box) return;
    if (!P3D.items.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    const multi = p3dIsMulti();
    box.innerHTML = P3D.items.map((it) => {
      const on = P3D.sel.includes(it.id);
      const ord = multi && on ? `<span class="ml-p3d-ord">${P3D.sel.indexOf(it.id) + 1}</span>` : '';
      return `<button type="button" class="ml-p3d-thumb${on ? ' sel' : ''}" data-p3d-pick-id="${esc(it.id)}" aria-pressed="${on}"><img src="/api/ml/photo3d/thumb/${encodeURIComponent(it.id)}" alt="${esc(it.name || '')}" loading="lazy">${ord}</button>`;
    }).join('');
  }
  function p3dToggleSel(id) {
    const multi = p3dIsMulti();
    if (!multi) { P3D.sel = [id]; }
    else {
      const i = P3D.sel.indexOf(id);
      if (i >= 0) P3D.sel.splice(i, 1);
      else { if (P3D.sel.length >= p3dMax()) { p3dMsg(`Не больше ${p3dMax()} фото для этой модели`, true); return; } P3D.sel.push(id); }
    }
    p3dSyncSel(); p3dRenderThumbs(); p3dCost();
  }
  async function p3dGenerate() {
    const multi = p3dIsMulti();
    if (multi ? P3D.sel.length < p3dMin() : !P3D.sel.length) { p3dMsg(multi ? `Выберите от ${p3dMin()} фото` : 'Сначала выберите фото', true); return; }
    const go = $('ml-p3d-go'); if (go) go.disabled = true;
    p3dMsg('Отправка задачи в Trellis…');
    const payload = multi ? { uploadIds: P3D.sel, model: P3D.model } : { uploadId: P3D.sel[0], model: P3D.model };
    let r; try { r = await authJson('/api/ml/photo3d/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); }
    catch { p3dMsg('Нет связи с сервером', true); if (go) go.disabled = false; return; }
    if (!r.ok || !r.j.ok) { p3dMsg(r.j.error || 'Не удалось создать задачу', true); if (go) go.disabled = false; return; }
    p3dMsg('Задача создана, идёт обработка…');
    await p3dLoadJobs();
    p3dPoll(r.j.job.id);
    p3dCost();
  }
  async function p3dLoadJobs() {
    let r; try { r = await authJson('/api/ml/photo3d/jobs'); } catch { return; }
    if (r.ok && r.j.ok) { p3dRenderJobs(r.j.jobs || []); for (const j of r.j.jobs || []) if (j.status === 'processing') p3dPoll(j.id); }
  }
  function p3dJobCard(j) {
    const st = j.status === 'completed' ? '<span class="ml-ok">готово</span>' : j.status === 'failed' ? `<span class="ml-warn">ошибка${j.error ? ': ' + esc(j.error) : ''}</span>` : '<span class="ml-muted">обработка…</span>';
    let body = '';
    if (j.status === 'completed' && j.glb) {
      const viewer = window.customElements && customElements.get('model-viewer')
        ? `<model-viewer class="ml-p3d-viewer" src="/api/ml/photo3d/glb/${encodeURIComponent(j.id)}" camera-controls auto-rotate ar touch-action="pan-y"></model-viewer>`
        : (j.preview ? `<img class="ml-p3d-prev" src="${esc(j.preview)}" alt="превью">` : '<p class="ml-small ml-muted">Модель готова. 3D-просмотр появится позже — пока скачайте файл.</p>');
      body = viewer + `<div class="ml-p3d-dl"><a class="ml-btn ml-btn-sm" href="/api/ml/photo3d/glb/${encodeURIComponent(j.id)}?dl=1" download>Скачать GLB</a></div>`;
    } else if (j.status === 'processing') {
      body = '<div class="ml-p3d-spin" aria-hidden="true"></div>';
    }
    return `<div class="ml-p3d-job" data-p3d-job="${esc(j.id)}"><div class="ml-p3d-job-h"><b>${esc(P3D.models[j.model]?.label || j.model)}</b> <small class="ml-muted">${j.images > 1 ? j.images + ' фото · ' : ''}${j.credits != null ? j.credits + ' кр · ' : ''}ключ ${esc(j.keyMask || '')}</small> ${st}</div>${body}</div>`;
  }
  function p3dRenderJobs(list) {
    const box = $('ml-p3d-jobs'); if (!box) return;
    box.innerHTML = list.length ? list.map(p3dJobCard).join('') : '';
  }
  function p3dUpdateJob(j) {
    const box = $('ml-p3d-jobs'); if (!box) return;
    const el = box.querySelector(`[data-p3d-job="${CSS.escape(j.id)}"]`);
    if (el) el.outerHTML = p3dJobCard(j); else box.insertAdjacentHTML('afterbegin', p3dJobCard(j));
  }
  function p3dPoll(id) {
    if (P3D.timers[id]) return;
    const tick = async () => {
      let r; try { r = await authJson('/api/ml/photo3d/task/' + encodeURIComponent(id)); } catch { P3D.timers[id] = setTimeout(tick, 6000); return; }
      if (r.ok && r.j.ok) {
        p3dUpdateJob(r.j.job);
        if (r.j.job.status === 'processing') { P3D.timers[id] = setTimeout(tick, 4000); return; }
      }
      delete P3D.timers[id];
    };
    P3D.timers[id] = setTimeout(tick, 1500);
  }
  // Настройки ключей
  async function p3dLoadKeys() {
    let r; try { r = await authJson('/api/ml/photo3d/keys'); } catch { return; }
    if (r.ok && r.j.ok) p3dRenderKeys(r.j.keys || []);
  }
  function p3dKeyStatus(k) {
    const bal = (k.lastBalance != null) ? ` <small class="ml-muted">· баланс ${k.lastBalance} кр</small>` : '';
    if (k.enabled === false) return '<span class="ml-muted">выключен</span>' + bal;
    if (k.exhausted) return '<span class="ml-warn">нет кредитов</span>' + bal;
    return '<span class="ml-ok">активен</span>' + bal;
  }
  function p3dRenderKeys(keys) {
    const box = $('ml-p3d-keys'); if (!box) return;
    box.innerHTML = keys.length ? keys.map((k) => `<div class="ml-p3d-key" data-p3d-key="${esc(k.id)}"><span class="ml-p3d-key-m"><b>${esc(k.mask)}</b>${k.label ? ' · ' + esc(k.label) : ''}</span> ${p3dKeyStatus(k)} <span class="ml-p3d-key-a"><button type="button" class="ml-btn-sm" data-p3d-key-act="check">Проверить</button><button type="button" class="ml-btn-sm" data-p3d-key-act="toggle">${k.enabled === false ? 'Включить' : 'Выключить'}</button><button type="button" class="ml-btn-sm" data-p3d-key-act="delete">Удалить</button></span></div>`).join('') : '<p class="ml-small ml-muted">Ключей нет — добавьте ниже.</p>';
  }
  async function p3dKeyAction(id, action, extra) {
    const body = { action, id, ...(extra || {}) };
    let r; try { r = await authJson('/api/ml/photo3d/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch { return; }
    if (r.ok && r.j.ok) p3dRenderKeys(r.j.keys || []);
  }
  function initPhoto3d() {
    const box = $('ml-p3d'); if (!box) return;
    $('ml-p3d-models')?.addEventListener('click', (e) => { const b = e.target.closest('[data-p3d-model]'); if (!b || b.disabled) return; P3D.model = b.dataset.p3dModel; p3dSyncSel(); p3dRenderModels(); p3dRenderThumbs(); });
    $('ml-p3d-pick')?.addEventListener('click', () => $('ml-p3d-file')?.click());
    $('ml-p3d-file')?.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) p3dUploadFile(f); e.target.value = ''; });
    $('ml-p3d-thumbs')?.addEventListener('click', (e) => { const b = e.target.closest('[data-p3d-pick-id]'); if (!b) return; p3dToggleSel(b.dataset.p3dPickId); });
    $('ml-p3d-form')?.addEventListener('submit', (e) => { e.preventDefault(); p3dGenerate(); });
    $('ml-p3d-gear')?.addEventListener('click', () => { const s = $('ml-p3d-settings'); if (!s) return; s.hidden = !s.hidden; if (!s.hidden) p3dLoadKeys(); });
    $('ml-p3d-keyadd')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const key = $('ml-p3d-key-val').value.trim(); const label = $('ml-p3d-key-label').value.trim();
      if (!key) return;
      await p3dKeyAction(null, 'add', { key, label });
      $('ml-p3d-key-val').value = ''; $('ml-p3d-key-label').value = '';
    });
    $('ml-p3d-keys')?.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-p3d-key-act]'); if (!b) return;
      const row = b.closest('[data-p3d-key]'); const id = row?.dataset.p3dKey; const act = b.dataset.p3dKeyAct;
      if (act === 'delete') { if (!confirm('Удалить ключ?')) return; p3dKeyAction(id, 'delete'); }
      else if (act === 'toggle') { const on = row.querySelector('[data-p3d-key-act="toggle"]').textContent === 'Включить'; p3dKeyAction(id, 'toggle', { enabled: on }); }
      else if (act === 'check') { b.textContent = '…'; const r = await authJson('/api/ml/photo3d/keys/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }).catch(() => null); if (r?.ok) p3dLoadKeys(); }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    wbSync(); // «Заказы» стартуют с тем же периодом, что и верхний #ml-period
    $('ml-period')?.addEventListener('change', (e) => {
      const m = e.target.value; if (!Object.hasOwn(MODES, m)) return;
      if (m === 'custom' && M && !range.from) { range.from = M.start; range.to = M.end; }
      range.mode = m; daysShown = 0; saveRange();
      if (m === 'week' || m === 'month') adsP = MODES[m];
      wbSync();
      if (page) renderAll();
    });
    for (const id of ['ml-from', 'ml-to']) {
      $(id)?.addEventListener('change', () => {
        const f = $('ml-from').value; const t = $('ml-to').value;
        if (!/^\d{4}-\d\d-\d\d$/.test(f) || !/^\d{4}-\d\d-\d\d$/.test(t)) return;
        range = { mode: 'custom', from: f, to: t }; daysShown = 0; saveRange(); wbSync();
        if (page) renderAll();
      });
    }
    for (const b of document.querySelectorAll('[data-tab]')) {
      b.addEventListener('click', () => { history.replaceState(null, '', '#' + b.dataset.tab); showTab(); });
    }
    $('ml-tabs').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const vis = TABS.filter(tabAllowed);
      const cur = vis.indexOf(location.hash.replace('#', '')); const i = ((cur < 0 ? 0 : cur) + (e.key === 'ArrowRight' ? 1 : vis.length - 1)) % vis.length;
      history.replaceState(null, '', '#' + vis[i]); showTab(); document.querySelector(`[data-tab="${vis[i]}"]`).focus();
    });
    window.addEventListener('hashchange', showTab);
    $('ml-audit').addEventListener('click', (e) => {
      const card = e.target.closest('.ml-au-card'); if (!card || e.target.closest('a')) return;
      if (e.target.closest('.ml-au-close')) return auditToggle(card, false);
      if (e.target.closest('.ml-au-head')) auditToggle(card);
    });
    $('ml-audit').addEventListener('keydown', (e) => {
      const head = e.target.closest('.ml-au-head'); if (!head || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault(); auditToggle(head.closest('.ml-au-card'));
    });
    $('ml-days-more').addEventListener('click', () => { daysShown = (daysShown || (mq.matches ? 7 : 14)) + (mq.matches ? 7 : 14); renderDays(); });
    $('ml-sku-idle').addEventListener('click', () => { showIdleSku = !showIdleSku; renderSku(); });
    const varToggle = (tr) => { const k = tr.dataset.var; if (openVars.has(k)) openVars.delete(k); else openVars.add(k); renderSku(); $('ml-sku').querySelector(`tr[data-var="${CSS.escape(k)}"]`)?.focus(); };
    $('ml-sku').addEventListener('click', (e) => { const tr = e.target.closest('tr.ml-has-var'); if (tr && !e.target.closest('a, details')) varToggle(tr); });
    $('ml-sku').addEventListener('keydown', (e) => { const tr = e.target.closest('tr.ml-has-var'); if (tr && !e.target.closest('details') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); varToggle(tr); } });
    $('ml-sku-cards').addEventListener('toggle', (e) => { const d = e.target; if (!d.matches?.('details.ml-sc-var')) return; if (d.open) openVars.add(d.dataset.var); else openVars.delete(d.dataset.var); }, true);
    initAuthUi();
    initContentUi();
    initPhoto3d();
    $('ml-cl').addEventListener('click', chooseClaim);
    mq.addEventListener('change', () => { if (page) { renderWb(); renderCharts(); renderDays(); } });
    document.addEventListener('click', (e) => tipFor(e.target));
    $('ml-wb').addEventListener('click', wbClick);
    $('ml-theme').addEventListener('click', () => applyTheme(!isDark(), true));
    applyTheme(isDark(), false);
    window.addEventListener('scroll', () => { $('ml-tip').hidden = true; }, { passive: true });
    loadMe().then(() => { showTab(); load(); if (tabAllowed('claims')) loadClaims(); p3dOnMe(); });
    setInterval(() => { if (!document.hidden) { load(); checkVer(); if (tabAllowed('claims')) loadClaims(); } }, REFRESH_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { load(); verAt = 0; checkVer(); } });
  });
})();


// /ml — позиции артикулов в поиске ML (T-ML-POS, 08.11.2026).
// Данные (формат согласован с Лукасом): page.positions = { generated_at, schedule, depth,
//   runs: [{ at, item_id, sku, title, query, organic, ads, page, source, status }] }
// source: search | highlights (топ-20 бестселлеров категории, query = "category:MLB…"); status: ok | blocked_search_403 | …
// null с status ok = нет в выдаче/топе; status ≠ ok = замер невозможен. До живых данных — демо по ?posmock=1.
// Вкладка «Позиции»: все замеры, фильтры, сортировка; во «Товарах» — краткая сводка с мини-графиком за 7 дней.
(() => {
  'use strict';
  // Пометки из данных → по-русски (копия из блока рекламы).
  function tidy(t) {
    let x = String(t == null ? '' : t)
      .replace(/\s*\[сверить\]/gi, ' (нужно сверить)').replace(/\s*\[грубо\]/gi, ' (грубая оценка)')
      .replace(/Кампания\s+active\b/g, 'Кампания активна').replace(/Кампания\s+paused\b/g, 'Кампания на паузе')
      .replace(/\bpaused\b/g, 'на паузе').replace(/\bactive\b/g, 'активна')
      .replace(/(\d)\.(\d)/g, '$1,$2');
    return x.replace(/([.!?]\s+)([a-zа-яё])/g, (m, a, b) => a + b.toUpperCase());
  }
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAY = 86_400_000;
  const PAGE = 50;
  const MOCK = /[?&]posmock=1\b/.test(location.search);

  let data = null; // { runs, depth, schedule, mock }
  let shown = PAGE;
  let sort = { key: 'at', dir: -1 };

  // Время: только Бразилия (09.11).
  const brFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  function br(iso) { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : brFmt.format(d).replace(',', ''); }

  // ---- Демо-данные (до пилота Лукаса) ----
  function mock() {
    const items = [
      { item_id: 'MLB3912204411', sku: 'KM-001', title: 'Organizador de gaveta 6 divisórias', queries: ['category:MLB1574', 'organizador de gaveta'] },
      { item_id: 'MLB3912207720', sku: 'KM-014', title: 'Porta talheres bambu expansível', queries: ['category:MLB1574', 'porta talheres'] },
      { item_id: 'MLB4022101953', sku: 'KM-027', title: 'Kit potes herméticos 10 peças', queries: ['category:MLB269958', 'pote hermético'] },
    ];
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const day0 = Math.floor(Date.now() / DAY) * DAY;
    const times = [];
    for (let d = day0 - 30 * DAY; d <= day0; d += DAY) for (const h of [11, 17, 23]) { const t = d + h * 3_600_000; if (t <= Date.now()) times.push(t); }
    const runs = [];
    for (const it of items) {
      for (const q of it.queries) {
        let o = 2 + Math.floor(rnd() * 16); let a = it.sku === 'KM-001' && q.startsWith('category:') ? 4 : null;
        for (const t of times) {
          o = Math.max(1, Math.min(26, o + Math.round((rnd() - 0.5) * 4)));
          if (a !== null) a = Math.max(1, Math.min(10, a + Math.round((rnd() - 0.5) * 2)));
          if (q.startsWith('category:') && Math.floor((t - day0) / DAY) % 9 === -4) { runs.push({ at: new Date(t).toISOString(), item_id: it.item_id, sku: it.sku, title: it.title, query: q, organic: null, ads: null, page: null, source: 'highlights', status: 'error_timeout' }); continue; }
          if (q.startsWith('category:')) runs.push({ at: new Date(t).toISOString(), item_id: it.item_id, sku: it.sku, title: it.title, query: q, organic: o > 20 ? null : o, ads: a, page: 1, source: 'highlights', status: 'ok' });
          else runs.push({ at: new Date(t).toISOString(), item_id: it.item_id, sku: it.sku, title: it.title, query: q, organic: null, ads: null, page: null, source: 'search', status: 'blocked_search_403' });
        }
      }
    }
    return { runs, depth: 20, schedule: '11,17,23 UTC', mock: true };
  }

  function prepare(page) {
    if (MOCK) return mock();
    const p = page && page.positions;
    if (!p || !Array.isArray(p.runs)) return null;
    const runs = p.runs.filter((r) => r && r.at && r.query && (r.sku || r.item_id));
    return { runs, depth: p.depth || null, schedule: p.schedule || '', rotation: p.rotation || null, status_now: p.status_now && typeof p.status_now === 'object' ? p.status_now : {}, vis: p.vis || {}, weekly: Array.isArray(p.weekly) ? p.weekly : [], top5: Array.isArray(p.top5) ? p.top5 : [], sku: Array.isArray(page.sku) ? page.sku : [], mock: false };
  }

  const code = (r) => r.sku || r.item_id;
  const nul = (v) => v === null || v === undefined;
  const ok = (r) => !r.status || r.status === 'ok';
  // Запрос для человека: category:MLB… — это топ бестселлеров категории.
  const qName = (q) => (/^category:/.test(q) ? `Топ-${(data && data.depth) || 20} категории ${q.slice(9)}` : q);
  // Почему позиции нет — словами, не «—» (координатор 08.11).
  // T-ML-POS-VIS (координатор 09.11): поиск ML закрыт (403) — вместо этого косвенная видимость из доступных GET.
  // Реклама — доли показов кампании за 7 дн.; органика — место в топ-20 категории + органические продажи 30 дн.
  const pct = (v) => (nul(v) ? 'н/д' : Math.round(v) + '%');
  function visText(r, field) {
    const v = data && data.vis && data.vis[r.item_id];
    if (!v) return '';
    if (field === 'ads') {
      if (!('is_pct' in v)) return '';
      return `доля показов ${pct(v.is_pct)} · верх ${pct(v.top_is_pct)} · потеря: бюджет ${pct(v.lost_is_by_budget_pct)} / рейтинг ${pct(v.lost_is_by_ad_rank_pct)} (7 дн.)`;
    }
    const top = !v.cat_ok ? '' : nul(v.cat_pos) ? `вне топ-${(data && data.depth) || 20} категории` : `№${v.cat_pos} в топе категории`;
    const units = nul(v.organic_units_30d) ? '' : `органич. продажи 30 дн.: ${v.organic_units_30d}`;
    return [top, units].filter(Boolean).join(' · ');
  }
  function why(r, field) {
    if (/^blocked/.test(r.status || '')) return 'поиск закрыт ML'; // в списке заменяется visText (posHtml); в графике — как было
    if (/timeout/.test(r.status || '')) return 'ML не ответил';
    if (r.status === 'skipped_budget') return 'пропуск: лимит';
    if (/^http_\d+/.test(r.status || '')) return (r.source === 'geckoapi' ? 'ошибка gecko ' : 'ошибка ML ') + r.status.slice(5);
    if (r.status === 'no_run') return 'нет замера';
    if (!ok(r)) return 'замер не удался';
    if (field === 'ads' && (r.source === 'highlights' || r.source === 'geckoapi')) return 'не измеряется';
    if (r.source === 'geckoapi') return r.depth ? `нет в первых ${r.depth}` : 'не найден'; // T-POS-ЗАМЕР 11.11
    if (r.source === 'highlights') return `нет в топ-${(data && data.depth) || 20}`;
    return data && data.depth ? `нет в первых ${data.depth}` : 'не найден';
  }
  const posHtml = (r, field) => {
    if (!nul(r[field])) return esc(r[field]);
    const vt = /^blocked/.test(r.status || '') || (r.source === 'geckoapi' && field === 'ads') ? visText(r, field) : '';
    if (vt) return `<span class="ml-pos-na ml-wrap" title="место в рекламе по запросу не измеряется — доля показов кампании (Ads API)">${esc(vt)}</span>`;
    return `<span class="ml-pos-na${ok(r) ? '' : ' blk'}">${esc(why(r, field))}</span>`;
  };

  // Изменение к прошлому замеру: меньше место = лучше (↑).
  // cur/prev — значения только из успешных замеров (status ok); undefined = прошлого замера нет.
  function delta(cur, prev) {
    if (prev === undefined) return '';
    if (nul(cur)) return nul(prev) ? '' : `<span class="ml-pos-d bad" title="было ${prev}">↓ выпал</span>`;
    if (nul(prev)) return '<span class="ml-pos-d ok" title="появился в выдаче">новый</span>';
    const d = prev - cur;
    if (!d) return '<span class="ml-pos-d">=</span>';
    return `<span class="ml-pos-d ${d > 0 ? 'ok' : 'bad'}" title="было ${prev}">${d > 0 ? '↑' : '↓'} ${Math.abs(d)}</span>`;
  }

  // Мини-график: место 1 — сверху; пропуск — разрыв линии.
  function spark(pts, from) {
    const W = 96; const H = 26; const vals = pts.map((x) => x.v).filter((v) => v !== null && v !== undefined);
    if (!vals.length) return '<span class="ml-muted ml-small">нет данных</span>';
    const lo = Math.min(...vals); const hi = Math.max(...vals); const span = Math.max(hi - lo, 1);
    let d = ''; let pen = false; let last = null;
    for (const x of pts) {
      if (x.v === null || x.v === undefined) { pen = false; continue; }
      const px = ((x.t - from) / (7 * DAY)) * (W - 4) + 2; const py = 2 + ((x.v - lo) / span) * (H - 4);
      d += `${pen ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`; pen = true; last = [px, py];
    }
    return `<svg class="ml-pos-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="место за 7 дней: от ${lo} до ${hi}"><path d="${d}"/>${last ? `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.2"/>` : ''}</svg>`;
  }

  // ---- Сводка во «Товарах» ----
  function renderSummary() {
    const box = $('ml-pos-sum-box');
    if (!box) return;
    if (!data || !data.runs.length) {
      box.hidden = false;
      $('ml-pos-sum').innerHTML = '<p class="ml-muted ml-small">Замеров пока нет — позиции появятся после первого замера (каждые 6 ч).</p>';
      return;
    }
    box.hidden = false;
    const pairs = new Map();
    for (const r of data.runs) {
      const k = code(r) + '\u0000' + r.query;
      if (!pairs.has(k)) pairs.set(k, []);
      pairs.get(k).push(r);
    }
    const now = Date.now(); const from = now - 7 * DAY;
    const bySku = new Map();
    for (const list of pairs.values()) {
      list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const cur = list[list.length - 1];
      const okList = list.filter(ok);
      const prev = ok(cur) ? okList[okList.length - 2] || null : null;
      const pts = okList.filter((r) => Date.parse(r.at) >= from).map((r) => ({ t: Date.parse(r.at), v: r.organic }));
      const k = code(cur);
      if (!bySku.has(k)) bySku.set(k, { cur, rows: [] });
      bySku.get(k).rows.push({ cur, prev, pts });
    }
    const rank = (v) => (nul(v) ? 1e9 : v);
    const html = [...bySku.values()].sort((a, b) => Math.min(...a.rows.map((x) => rank(x.cur.organic))) - Math.min(...b.rows.map((x) => rank(x.cur.organic)))).map(({ cur, rows }) => {
      rows.sort((a, b) => rank(a.cur.organic) - rank(b.cur.organic));
      return `<article class="ml-pos-sku"><div class="ml-sct">${esc(cur.title || code(cur))}</div><div class="ml-muted ml-small">${esc(code(cur))}${cur.sku && cur.item_id ? ' · ' + esc(cur.item_id) : ''}</div>`
        + `<ul class="ml-pos-q">${rows.map(({ cur: c, prev, pts }) => `<li><span class="ml-pos-qt" title="${esc(c.query)}">${esc(qName(c.query))}</span>`
          + `<span class="ml-pos-now"><b>${posHtml(c, 'organic')}</b>${ok(c) ? delta(c.organic, prev ? prev.organic : undefined) : ''}</span>`
          + `<span class="ml-pos-ad" title="рекламная позиция">Реклама: ${posHtml(c, 'ads')}</span>`
          + `<span class="ml-pos-sp">${ok(c) || pts.length ? spark(pts, from) : ''}</span></li>`).join('')}</ul></article>`;
    }).join('');
    $('ml-pos-sum').innerHTML = html;
  }

  // ---- Динамика: 1 точка в день, период 7/14/30 (08.11) ----
  // Точка дня — замер 14:00 BRT (17:00Z), иначе ближайший успешный того же дня (день — по Бразилии).
  let period = 7; let dynShown = 12;
  const brDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayKey = (t) => brDay.format(new Date(t));
  function daysBack(n) {
    const out = []; const today = dayKey(Date.now());
    for (let i = n - 1; i >= 0; i--) out.push(dayKey(Date.parse(today + 'T15:00:00Z') - i * DAY));
    return out;
  }
  function daily(list) {
    const by = new Map();
    for (const r of list) {
      const k = dayKey(r.at); const diff = Math.abs(Date.parse(r.at) - Date.parse(k + 'T17:00:00Z'));
      const was = by.get(k);
      // успешный замер важнее неуспешного; среди равных — ближе к 17:00Z
      if (!was || (ok(r) && !ok(was.r)) || (ok(r) === ok(was.r) && diff < was.diff)) by.set(k, { r, diff });
    }
    return by;
  }
  function chart(days, by) {
    const W = 320; const H = 124; const L = 24; const R = 8; const T = 8; const B = 20;
    const pts = days.map((k, i) => { const e = by.get(k); return { k, i, r: e ? e.r : null }; });
    const val = (p, f) => (p.r && ok(p.r) && !nul(p.r[f]) ? p.r[f] : null);
    const all = pts.flatMap((p) => [val(p, 'organic'), val(p, 'ads')]).filter((v) => v !== null);
    const lo = all.length ? Math.min(...all) : 1; const hi = all.length ? Math.max(...all) : 20; const span = Math.max(hi - lo, 1);
    const x = (i) => L + (days.length === 1 ? (W - L - R) / 2 : (i / (days.length - 1)) * (W - L - R));
    const y = (v) => T + ((v - lo) / span) * (H - T - B); // 1 место — сверху
    let g = `<line class="ax" x1="${L}" y1="${y(lo).toFixed(1)}" x2="${W - R}" y2="${y(lo).toFixed(1)}"/><line class="ax" x1="${L}" y1="${y(hi).toFixed(1)}" x2="${W - R}" y2="${y(hi).toFixed(1)}"/>`
      + `<text class="yl" x="${L - 4}" y="${(y(lo) + 4).toFixed(1)}">${lo}</text>` + (hi !== lo ? `<text class="yl" x="${L - 4}" y="${(y(hi) + 4).toFixed(1)}">${hi}</text>` : '');
    // разрывы: подряд идущие дни без данных — полоса с подписью status
    const gaps = []; let cur = null;
    for (const p of pts) {
      const miss = val(p, 'organic') === null;
      const lab = !p.r ? 'нет замера' : why(p.r, 'organic');
      if (miss) { if (cur && cur.lab === lab && cur.to === p.i - 1) cur.to = p.i; else gaps.push(cur = { from: p.i, to: p.i, lab }); } else cur = null;
    }
    const step = days.length > 1 ? (W - L - R) / (days.length - 1) : W - L - R;
    for (const gp of gaps) {
      const x0 = Math.max(L, x(gp.from) - step / 2); const x1 = Math.min(W - R, x(gp.to) + step / 2); const wd = x1 - x0;
      g += `<rect class="gap" x="${x0.toFixed(1)}" y="${T}" width="${wd.toFixed(1)}" height="${H - T - B}"><title>${esc(gp.lab)}</title></rect>`;
      if (wd >= gp.lab.length * 5.6) g += `<text class="gl" x="${((x0 + x1) / 2).toFixed(1)}" y="${(T + (H - T - B) / 2 + 4).toFixed(1)}">${esc(gp.lab)}</text>`;
    }
    for (const [f, cls] of [['organic', 'o'], ['ads', 'a']]) {
      let prev = null;
      for (const p of pts) {
        const v = val(p, f);
        if (v === null) { prev = null; continue; }
        if (prev) g += `<line class="ln ${cls} ${v < prev.v ? 'up' : v > prev.v ? 'dn' : 'eq'}" x1="${x(prev.i).toFixed(1)}" y1="${y(prev.v).toFixed(1)}" x2="${x(p.i).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`;
        g += `<circle class="pt ${cls}" cx="${x(p.i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${days.length > 14 ? 1.8 : 2.6}"><title>${esc(p.k.slice(8, 10) + '.' + p.k.slice(5, 7))}: ${f === 'ads' ? 'реклама' : 'органика'} ${v}</title></circle>`;
        prev = { i: p.i, v };
      }
    }
    const dl = (k) => k.slice(8, 10) + '.' + k.slice(5, 7);
    const mid = Math.floor((days.length - 1) / 2);
    g += [0, mid, days.length - 1].filter((v, i, a) => a.indexOf(v) === i).map((i) => `<text class="xl" x="${x(i).toFixed(1)}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}">${dl(days[i])}</text>`).join('');
    return { svg: `<svg class="ml-pos-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="динамика позиций, 1 место сверху">${g}</svg>`, gaps, pts };
  }
  function change(pts, f) {
    const vs = pts.map((p) => (p.r && ok(p.r) && !nul(p.r[f]) ? p.r[f] : null)).filter((v) => v !== null);
    if (vs.length < 2) return '';
    const d = vs[0] - vs[vs.length - 1];
    const nm = f === 'ads' ? 'реклама' : 'органика';
    if (!d) return `<span class="ml-pos-d">${nm} =</span>`;
    return `<span class="ml-pos-d ${d > 0 ? 'ok' : 'bad'}" title="${nm}: было ${vs[0]}, стало ${vs[vs.length - 1]}">${nm} ${d > 0 ? '▲' : '▼'} ${Math.abs(d)}</span>`;
  }
  function renderDyn() {
    const box = $('ml-pos-dyn-box');
    if (!box) return;
    if (!data || !data.runs.length) { box.hidden = true; return; }
    box.hidden = false;
    document.querySelectorAll('#ml-pos-per [data-per]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.per) === period)));
    const fs = $('ml-pos-f-sku').value; const fq = $('ml-pos-f-q').value;
    const days = daysBack(period); const first = days[0];
    const pairs = new Map();
    for (const r of data.runs) {
      if ((fs && code(r) !== fs) || (fq && r.query !== fq) || dayKey(r.at) < first) continue;
      const k = code(r) + '\u0000' + r.query;
      if (!pairs.has(k)) pairs.set(k, []);
      pairs.get(k).push(r);
    }
    const list = [...pairs.values()].sort((a, b) => code(a[0]).localeCompare(code(b[0])) || (a[0].query.startsWith('category:') ? -1 : 1));
    const html = list.slice(0, dynShown).map((rs) => {
      const r0 = rs[0]; const c = chart(days, daily(rs));
      const note = c.gaps.length ? `<div class="ml-muted ml-small ml-pos-gaps">Разрывы: ${c.gaps.map((gp) => `${esc(days[gp.from].slice(8, 10) + '.' + days[gp.from].slice(5, 7))}${gp.to > gp.from ? '–' + esc(days[gp.to].slice(8, 10) + '.' + days[gp.to].slice(5, 7)) : ''} — ${esc(gp.lab)}`).join('; ')}</div>` : '';
      return `<article class="ml-pos-dc"><div class="ml-pos-dct"><b>${esc(qName(r0.query))}</b><span class="ml-muted ml-small">${esc(code(r0))}${r0.title ? ' · ' + esc(r0.title) : ''}</span></div>`
        + `<div class="ml-pos-chg">${change(c.pts, 'organic')}${change(c.pts, 'ads')}</div>${c.svg}${note}</article>`;
    }).join('');
    $('ml-pos-dyn').innerHTML = html || '<p class="ml-muted">Нет замеров за период</p>';
    const more = $('ml-pos-dyn-more');
    more.hidden = list.length <= dynShown;
    more.textContent = `Показать ещё графики (${list.length - dynShown})`;
  }

  // ---- Карточки товаров × 5 топ-запросов SKU (владелец 11.11, T-POS-CARDS; таблица отклонена) ----
  // Карточка = MLB: фото, K, MLB, название, лучшее место по его запросам (последний замер) и ▲▼.
  // Раскрытие: 5 запросов из top5 (+ ежедневный запрос его K, если не входит в 5): место и страница (до стр. 5 = топ-240),
  // дата, ▲▼ к прошлому дню замера, история; график — только при 2+ днях с местом.
  const gk = () => (data ? data.runs.filter((r) => r.source === 'geckoapi') : []);
  const dl2 = (k) => k.slice(8, 10) + '.' + k.slice(5, 7);
  const PP = 48; // мест на странице выдачи (gecko)
  function kRows() {
    const by = new Map();
    for (const s of (data && data.sku) || []) {
      if (!s.k) continue;
      const e = by.get(s.k) || { k: s.k, items: [] };
      e.items.push(s); by.set(s.k, e);
    }
    for (const e of by.values()) e.main = e.items.find((s) => s.status === 'active') || e.items[0];
    return [...by.values()].sort((a, b) => Number(a.k.slice(1)) - Number(b.k.slice(1)));
  }
  // день BRT → { depth, err, best, okRun } по паре (MLB, запрос); depth — сколько мест проверено
  function itemDays(mlb, q) {
    const days = new Map();
    for (const r of gk()) {
      if (r.query !== q) continue;
      const d = dayKey(r.at);
      const e = days.get(d) || { depth: 0, err: null, best: null, okRun: false };
      if (!ok(r)) e.err = e.err || r.status; else e.okRun = true;
      if (r.depth) e.depth = Math.max(e.depth, r.depth);
      if (r.item_id === mlb && ok(r) && !nul(r.organic) && (e.best === null || r.organic < e.best)) { e.best = r.organic; e.bestMlb = mlb; e.res = nul(r.res) ? null : r.res; e.adAbove = r.ad_above ?? null; }
      // Лукас 11.11 (T-POS): рекламные места Gecko на странице — косвенно, не позиция
      if (ok(r) && !e.adSlots && Array.isArray(r.ad_slots)) e.adSlots = r.ad_slots;
      // владелец 11.11 (через координатора, K9): рекламное место — отдельно от органики, только если источник его дал
      if (r.item_id === mlb && ok(r) && !nul(r.ads) && (nul(e.ads) || r.ads < e.ads)) e.ads = r.ads;
      days.set(d, e);
    }
    return [...days.entries()].filter(([, e]) => e.okRun || e.err).sort((a, b) => a[0].localeCompare(b[0]));
  }
  // [1,2,3,4,13] → «1–4, 13»
  function slotRanges(a) {
    const n = [...new Set(a.filter(Number.isFinite))].sort((x, y) => x - y), out = [];
    for (let i = 0; i < n.length; i++) {
      let j = i; while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
      out.push(j > i ? `${n[i]}–${n[j]}` : `${n[i]}`); i = j;
    }
    return out.join(', ');
  }
  // ячейка «Реклама»: место, если источник его дал; иначе косвенные данные (T-POS)
  function adCell(e, v) {
    if (e && !nul(e.ads)) return `место ${e.ads}`;
    const ls = [];
    if (e && !nul(e.adAbove)) ls.push(`над нами ${e.adAbove} рекл. мест`);
    if (e && Array.isArray(e.adSlots) && e.adSlots.length) ls.push(`рекл. места на стр.: ${slotRanges(e.adSlots)}`);
    if (!ls.length) return '<span class="ml-muted" title="место в рекламе по запросу источник не отдаёт">нет данных</span>';
    return ls.map((x) => `<div>${esc(x)}</div>`).join('') + '<div class="ml-muted"><small>не позиция, косвенно</small></div>';
  }
  function itemQueries(s) {
    const qs = ((data && data.top5) || []).filter((t) => t.mlb === s.mlb).map((t) => ({ q: t.query, daily: false }));
    for (const w of (data && data.weekly) || []) {
      if (w.k !== s.k) continue;
      const x = qs.find((t) => t.q === w.query);
      if (x) x.daily = true; else qs.push({ q: w.query, daily: true, extra: true });
    }
    return qs.map((t) => ({ ...t, ds: itemDays(s.mlb, t.q) }));
  }
  // T-POS-NORM (владелец 11.11 через координатора: «сделайте нормально, читабельно»): карточка на артикул K,
  // внутри таблица его запросов: Запрос | Органика сейчас | Было вчера | ▲▼ | Реклама.
  // владелец 11.11: запрос — в оригинале, на португальском, без перевода (ни в тексте, ни в title).
  // место → «стр. 2 · место 7 (#55)»; не найден — «Нет на стр. 1–5 (топ-240)» (или «Нет на стр. 1 (топ-48)», дальше не проверяли)
  function placeHtml(e, big, paused) {
    if (!e) return '<span class="ml-pos-na">не замеряли</span>';
    if (!e.okRun) return `<span class="ml-pos-na blk">ошибка gecko ${esc(String(e.err).replace(/^http_/, ''))}</span>`;
    if (!nul(e.best)) {
      const pg = Math.ceil(e.best / PP), on = ((e.best - 1) % PP) + 1;
      return `<span class="ml-pos-pl${big ? ' big' : ''}">стр. ${pg} · место ${on}</span> <span class="ml-pos-abs">(#${e.best})</span>${e.bestMlb ? ` · <span class="ml-pos-mlb" title="артикул объявления, занявшего это место">${esc(e.bestMlb)}</span>` : ''}`;
    }
    if (paused) return '<span class="ml-pos-na">на паузе — в органике не показывается</span>';
    const dp = Math.min(e.depth || PP, 5 * PP);
    if (dp >= 5 * PP) return `<span class="ml-pos-na">нет в топ-${dp}</span>`;
    const np = Math.max(1, Math.ceil(dp / PP));  // владелец 11.11: «Нет на стр. 1–5 (топ-240)»
    return `<span class="ml-pos-na">Нет на стр. ${np > 1 ? '1–' + np : '1'} (топ-${dp})</span>${dp < 5 * PP ? '<span class="ml-pos-dd">глубже не проверяли</span>' : ''}`;
  }
  function arrow(cur, prev) {
    if (!cur || !prev || !cur.okRun || !prev.okRun) return '<span class="ml-muted">—</span>';
    const c = cur.best, p = prev.best;
    if (nul(c) && nul(p)) return '<span class="ml-muted">—</span>';
    if (nul(c)) return '<span class="ml-pos-ar bad" title="выпал из проверенной глубины">▼ выпал</span>';
    if (nul(p)) return '<span class="ml-pos-ar ok" title="появился в выдаче">▲ новый</span>';
    const d = p - c;
    if (!d) return '<span class="ml-muted">=</span>';
    return `<span class="ml-pos-ar ${d > 0 ? 'ok' : 'bad'}" title="было #${p}, стало #${c}">${d > 0 ? '▲' : '▼'} ${Math.abs(d)}</span>`;
  }
  // запросы артикула: объединение по всем его MLB; по каждому дню — лучшее место среди MLB
  function kQueries(g) {
    const m = new Map();
    for (const s of g.items) {
      for (const t of itemQueries(s)) {
        const x = m.get(t.q) || { q: t.q, daily: false, days: new Map() };
        x.daily = x.daily || t.daily;
        for (const [d, e] of t.ds) {
          const y = x.days.get(d) || { depth: 0, err: null, best: null, bestMlb: null, okRun: false, ads: null, adAbove: null, adSlots: null };
          y.okRun = y.okRun || e.okRun; y.err = y.err || e.err; y.depth = Math.max(y.depth, e.depth || 0);
          // adAbove и bestMlb — с той же строки, что и лучшее место: какой именно MLB занял место (T-POS, Лукас 11.11; MLB — владелец 20.12)
          if (!nul(e.best) && (nul(y.best) || e.best < y.best)) { y.best = e.best; y.bestMlb = e.bestMlb || null; y.adAbove = e.adAbove ?? null; }
          if (!y.adSlots && e.adSlots) y.adSlots = e.adSlots;
          if (!nul(e.ads) && (nul(y.ads) || e.ads < y.ads)) y.ads = e.ads;
          x.days.set(d, y);
        }
        m.set(t.q, x);
      }
    }
    return [...m.values()].map((x) => {
      const ds = [...x.days.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      const okd = ds.filter(([, e]) => e.okRun);
      const cur = ds.length ? ds[ds.length - 1] : null;
      const prev = cur && okd.filter(([d]) => d < cur[0]).pop();
      return { q: x.q, daily: x.daily, cur: cur && cur[1], curD: cur && cur[0], prev: prev && prev[1], prevD: prev && prev[0] };
    }).sort((a, b) => (nul(a.cur && a.cur.best) ? 1e9 : a.cur.best) - (nul(b.cur && b.cur.best) ? 1e9 : b.cur.best));
  }
  // «Было вчера»: prev не вчера — с датой; без prev — расписание замера из positions.rotation (T-POS, Лукас 11.11)
  const ddmm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '');
  function prevCell(t, paused) {
    const y = dayKey(Date.now() - 864e5);
    if (t.prev) return t.prevD === y ? placeHtml(t.prev, false, paused) : `${placeHtml(t.prev, false, paused)} <span class="ml-muted">(${esc(ddmm(t.prevD))})</span>`;
    const rq = data && data.rotation && data.rotation.queries && data.rotation.queries[t.q];
    if (!rq) return '<span class="ml-muted">—</span>';
    if (rq.every == null) return `<span class="ml-muted" title="${esc(rq.why || '')}">не замеряем: нас нет в топ-240</span>`;
    if (rq.every > 1) return `<span class="ml-muted">замер раз в ${esc(rq.every)} дн.${rq.next ? `, след. ${esc(ddmm(rq.next))}` : ''}</span>`;
    return '<span class="ml-muted">—</span>';
  }
  function renderCards() {
    const box = $('ml-pos-cards-box');
    if (!box) return;
    const groups = kRows();
    if (!groups.length || !((data && data.top5) || []).length) { box.hidden = true; return; }
    box.hidden = false;
    const last = gk().map((r) => r.at).sort().pop();
    const full = gk().filter((r) => (r.depth || 0) > PP).map((r) => r.at).sort().pop();
    $('ml-pos-cards-src').textContent = 'Органическая выдача Mercado Livre (gecko): 48 мест на странице, глубина до 5 страниц (топ-240). '
      + 'Место «стр. 2 · место 7 (#55)» — среди всех товаров выдачи, #55 — сквозной номер. Ежедневный замер — 14:00 BRT. '
      + `Последний полный замер стр. 1–5: ${full ? br(full) + ' BRT' : 'ещё не было'}. `
      + '«Было вчера» и ▲▼ — к предыдущему дню замера (▲ — поднялся). Реклама: место в рекламе по запросу gecko не отдаёт — показываем, только если оно есть; '
      + 'доля показов кампании (Ads API, 7 дн.) — в шапке карточки. Плоский список всех замеров — в «Журнале замеров» внизу.';
    let n48 = 0, n240 = 0, nNo = 0;
    const cards = groups.map((g) => {
      const qs = kQueries(g);
      const bests = qs.map((t) => t.cur && t.cur.okRun ? t.cur.best : null).filter((v) => !nul(v));
      const best = bests.length ? Math.min(...bests) : null;
      if (qs.some((t) => t.cur)) { if (nul(best)) nNo++; else { n240++; if (best <= PP) n48++; } }
      const s = g.main;
      // 14.11 (Лукас/координатор): свежий статус из positions.status_now (GET при замере) важнее статуса из sku
      const sNow = (x) => { const f = data && data.status_now && data.status_now[x.mlb]; return f && f.status ? f.status : x.status; };
      const v = data && data.vis && g.items.map((x) => data.vis[x.mlb]).find((x) => x && 'is_pct' in x);
      const vis = v ? `<span class="ml-pos-vs" title="Ads API, окно 7 дней">реклама: доля показов ${pct(v.is_pct)}</span>` : '';
      const st = g.items.every((x) => sNow(x) && sNow(x) !== 'active') ? ` <span class="ml-pos-tag">${esc(tidy(sNow(s)))}</span>` : '';
      const more = g.items.length > 1 ? ` <span class="ml-pos-tag" title="${esc(g.items.map((x) => x.mlb).join(', '))}">${g.items.length} объявл.</span>` : '';
      const paused = g.items.every((x) => sNow(x) === 'paused');
      const rows = qs.map((t) => `<tr><td class="ml-pos-qc" data-l="Запрос"><span>${esc(t.q)}</span>${t.daily ? ' <span class="ml-pos-tag" title="замеряется ежедневно">ежедн.</span>' : ''}</td>`
        + `<td class="ml-pos-now" data-l="Органика сейчас">${placeHtml(t.cur, true, paused)}</td>`
        + `<td data-l="Было вчера">${prevCell(t, paused)}</td>`
        + `<td data-l="Изменение">${arrow(t.cur, t.prev)}</td>`
        + `<td data-l="Реклама">${adCell(t.cur, v)}</td></tr>`).join('');
      return `<article class="ml-card ml-pos-k"><header class="ml-pos-kh">`
        + (s.thumb ? `<img src="${esc(s.thumb)}" alt="" loading="lazy" width="56" height="56">` : '<span class="ml-pos-noimg"></span>')
        + `<div class="ml-pos-kt"><div><b class="ml-pos-kc">${esc(g.k)}</b>${s.mlb ? ` <span class="ml-pos-mlb" title="артикул основного объявления${g.items.length > 1 ? '; все: ' + esc(g.items.map((x) => x.mlb).join(', ')) : ''}">${esc(s.mlb)}</span>` : ''}${st}${more}</div><div class="ml-pos-kn" title="${esc(s.title || '')}">${esc(s.title || '')}</div>${vis}</div></header>`
        + (qs.length ? `<table class="ml-pos-qt"><thead><tr><th>Запрос</th><th>Органика сейчас</th><th>Было вчера</th><th>Изм.</th><th>Реклама</th></tr></thead><tbody>${rows}</tbody></table>`
          : '<p class="ml-muted">Запросы не подобраны</p>') + '</article>';
    });
    $('ml-pos-line').innerHTML = `Товаров: <b>${groups.length}</b> · в топ-48: <b>${n48}</b> · в топ-240: <b>${n240}</b> <span class="ml-muted">(вкл. топ-48)</span> · нет: <b>${nNo}</b>`
      + (last ? ` · <span class="ml-muted">последний замер ${br(last)} BRT</span>` : '');
    $('ml-pos-grid').innerHTML = cards.join('');
  }
  // Внизу мелко: видимость рекламы и топ категории — это не позиция в поиске.
  function renderVisSmall() {
    const box = $('ml-pos-vis');
    if (!box) return;
    const v = (data && data.vis) || {};
    const rows = kRows().flatMap((e) => e.items.filter((s) => v[s.mlb]).map((s) => ({ k: e.k, mlb: s.mlb, x: v[s.mlb] })));
    if (!rows.length) { box.hidden = true; return; }
    box.hidden = false;
    // T-POS-SRC: блок «Косвенно» рядом с таблицей мест — визиты 7 дн. с Δ и тренды ML в титуле.
    const visits = (x) => {
      if (nul(x.visits_7d)) return '—';
      const p = x.visits_prev7d, d = p ? Math.round((x.visits_7d - p) / p * 100) : null;
      return esc(x.visits_7d) + (d === null ? '' : ` <span class="ml-muted">(${d > 0 ? '+' : ''}${d}%)</span>`);
    };
    const trends = (x) => (x.trend_kw && x.trend_kw.length) ? x.trend_kw.length + ': ' + x.trend_kw.slice(0, 2).map(esc).join(', ') + (x.trend_kw.length > 2 ? '…' : '') : '0';
    // T-HL-PARENT: место в топ-20 категории объявления; пустой лист → родительская категория с пометкой «родит.»
    const top = (x) => (!x.cat_ok ? 'н/д' : nul(x.cat_pos) ? 'вне топ-20' : '№' + esc(x.cat_pos))
      + (x.cat_name ? `<br><span class="ml-muted">${esc(x.cat_name)}${x.cat_parent ? ' (родит.)' : ''}</span>` : '');
    $('ml-pos-vis-t').innerHTML = '<thead><tr><th>K</th><th>MLB</th><th>Топ-20 категории</th><th>Доля показов Ads</th><th>Верх выдачи Ads</th><th>Потеря: бюджет</th><th>Потеря: ранг</th><th>Визиты 7 дн. (к пред. 7)</th><th>Тренды ML в титуле</th></tr></thead><tbody>'
      + rows.map(({ k, mlb, x }) => `<tr><td>${esc(k)}</td><td>${esc(mlb)}</td><td>${top(x)}</td>`
        + `<td>${pct(x.is_pct)}</td><td>${pct(x.top_is_pct)}</td><td>${pct(x.lost_is_by_budget_pct)}</td><td>${pct(x.lost_is_by_ad_rank_pct)}</td>`
        + `<td>${visits(x)}</td><td>${trends(x)}</td></tr>`).join('') + '</tbody>';
  }

  // ---- Вкладка «Позиции» ----
  const COLS = [
    ['Дата и время', 'at'], ['Артикул', 'sku'], ['Запрос', 'query'], ['Органика', 'organic'], ['Реклама', 'ads'],
  ];
  function cmp(a, b) {
    const k = sort.key;
    if (k === 'at') return (Date.parse(a.at) - Date.parse(b.at)) * sort.dir;
    if (k === 'organic' || k === 'ads') {
      const x = a[k]; const y = b[k];
      if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1; // «вне выдачи» всегда внизу
      if (y === null || y === undefined) return -1;
      return (x - y) * sort.dir;
    }
    return String(k === 'sku' ? code(a) : a[k]).localeCompare(String(k === 'sku' ? code(b) : b[k]), 'ru') * sort.dir;
  }
  function fillFilters() {
    const sel = $('ml-pos-f-sku'); const qs = $('ml-pos-f-q');
    const cur = sel.value; const curQ = qs.value;
    const skus = [...new Map(data.runs.map((r) => [code(r), r.title || ''])).entries()].sort((a, b) => a[0].localeCompare(b[0]));
    sel.innerHTML = '<option value="">Все артикулы</option>' + skus.map(([k, t]) => `<option value="${esc(k)}">${esc(k)}${t ? ' — ' + esc(t.length > 28 ? t.slice(0, 27) + '…' : t) : ''}</option>`).join('');
    sel.value = skus.some(([k]) => k === cur) ? cur : '';
    const qList = [...new Set(data.runs.filter((r) => !sel.value || code(r) === sel.value).map((r) => r.query))].sort((a, b) => a.localeCompare(b, 'ru'));
    qs.innerHTML = '<option value="">Все запросы</option>' + qList.map((q) => `<option value="${esc(q)}">${esc(qName(q))}</option>`).join('');
    qs.value = qList.includes(curQ) ? curQ : '';
  }
  // Расписание приходит как «11,17,23 UTC» — показываем только BRT (UTC−3), без «UTC» (09.11).
  const schedBrt = (s) => { const m = /^\s*([\d,\s]+?)\s*UTC\s*$/i.exec(s); return m ? m[1].split(',').map(h => String((Number(h) + 21) % 24).padStart(2, '0') + ':00').join(', ') + ' BRT' : String(s).replace(/\s*UTC\b/gi, ''); };
  function renderTab() {
    const tab = $('tab-positions');
    if (!tab) return;
    $('ml-pos-demo').hidden = !(data && data.mock);
    $('ml-pos-src').textContent = data && data.runs.length
      ? `Замеры${data.schedule ? ' в ' + schedBrt(data.schedule) : ''}. Время — Бразилии (BRT). Органика — место в выдаче по 5 топ-запросам каждого SKU (gecko, до 5 страниц = топ-240) и топ-${data.depth || 20} бестселлеров категории; реклама — доля показов кампании (Ads API, обновление ежедневно, окно 7 дн.).`
      : '';
    if (!data || !data.runs.length) {
      $('ml-pos-tools').hidden = true;
      $('ml-pos-table').innerHTML = ''; $('ml-pos-cards').innerHTML = '';
      $('ml-pos-count').textContent = '';
      $('ml-pos-empty').hidden = false;
      $('ml-pos-more').hidden = true;
      return;
    }
    $('ml-pos-empty').hidden = true; $('ml-pos-tools').hidden = false;
    fillFilters();
    const fs = $('ml-pos-f-sku').value; const fq = $('ml-pos-f-q').value;
    const rows = data.runs.filter((r) => (!fs || code(r) === fs) && (!fq || r.query === fq)).sort(cmp);
    const vis = rows.slice(0, shown);
    $('ml-pos-count').textContent = `${rows.length} замеров`;
    const arrow = (k) => (sort.key === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : '');
    const head = `<thead><tr>${COLS.map(([h, k]) => `<th><button type="button" class="ml-pos-sort" data-sort="${k}" aria-sort="${sort.key === k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}">${esc(h)}${arrow(k)}</button></th>`).join('')}</tr></thead>`;
    const body = vis.map((r) => `<tr><td>${esc(br(r.at))} BRT</td>`
      + `<td class="t" title="${esc(r.title || '')}">${esc(code(r))}${r.title ? `<br><span class="ml-muted ml-small">${esc(r.title)}</span>` : ''}</td>`
      + `<td class="t" title="${esc(r.query)}">${esc(qName(r.query))}</td><td>${posHtml(r, 'organic')}</td><td>${posHtml(r, 'ads')}</td></tr>`).join('');
    $('ml-pos-table').innerHTML = head + `<tbody>${body || '<tr><td colspan="5">Нет замеров по фильтру</td></tr>'}</tbody>`;
    $('ml-pos-cards').innerHTML = vis.map((r) => `<article class="ml-card ml-pos-card"><div class="ml-pos-ct"><span>${esc(br(r.at))} BRT</span></div>`
      + `<div class="ml-pos-cq">${esc(qName(r.query))}</div><div class="ml-muted ml-small ml-pos-cs">${esc(code(r))}${r.title ? ' · ' + esc(r.title) : ''}</div>`
      + `<div class="ml-pos-cn"><div><span>Органика</span><b>${posHtml(r, 'organic')}</b></div><div><span>Реклама</span><b>${posHtml(r, 'ads')}</b></div></div></article>`).join('') || '<p class="ml-muted">Нет замеров по фильтру</p>';
    const more = $('ml-pos-more');
    more.hidden = rows.length <= shown;
    more.textContent = `Показать ещё (${rows.length - shown})`;
    $('ml-pos-sortm').value = `${sort.key}:${sort.dir}`;
  }

  function render(page) {
    data = prepare(page);
    renderSummary(); renderTab(); renderDyn(); renderCards(); renderVisSmall();
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('ml-pos-f-sku').addEventListener('change', () => { $('ml-pos-f-q').value = ''; shown = PAGE; dynShown = 12; renderTab(); renderDyn(); });
    $('ml-pos-f-q').addEventListener('change', () => { shown = PAGE; dynShown = 12; renderTab(); renderDyn(); });
    $('ml-pos-per').addEventListener('click', (e) => { const b = e.target.closest('[data-per]'); if (!b) return; period = Number(b.dataset.per); renderDyn(); });
    $('ml-pos-dyn-more').addEventListener('click', () => { dynShown += 12; renderDyn(); });
    $('ml-pos-more').addEventListener('click', () => { shown += PAGE; renderTab(); });
    $('ml-pos-table').addEventListener('click', (e) => {
      const b = e.target.closest('[data-sort]'); if (!b) return;
      const k = b.dataset.sort;
      sort = sort.key === k ? { key: k, dir: -sort.dir } : { key: k, dir: k === 'at' ? -1 : 1 };
      renderTab();
    });
    $('ml-pos-sortm').addEventListener('change', (e) => { const [k, d] = e.target.value.split(':'); sort = { key: k, dir: Number(d) }; renderTab(); });
  });

  window.MLPos = { render };
})();

// 13.11: имя владельца на /ml не показываем (решение 10.11): страховка для текстов из данных/API — подмена в отрисованном тексте и атрибутах.
(function () {
  const RE = [[/\s*\((?:решение\s+)?владелец[а-я]*\s*\d[^)]*\)/gi, ''], [/владельца/g, 'владельца'], [/владельцу/g, 'владельцу'], [/владельцем/g, 'владельцем'], [/владелец/g, 'владелец'], [/owner/g, 'owner']];
  const fix = (t) => { let x = t; for (const [r, v] of RE) x = x.replace(r, v); return x; };
  const T = /владелец|owner/;
  function walk(n) {
    if (n.nodeType === 3) { if (T.test(n.nodeValue)) n.nodeValue = fix(n.nodeValue); return; }
    if (n.nodeType !== 1 || /^(SCRIPT|STYLE)$/.test(n.tagName)) return;
    for (const a of ['title', 'placeholder', 'alt', 'aria-label']) { const v = n.getAttribute(a); if (v && T.test(v)) n.setAttribute(a, fix(v)); }
    for (let c = n.firstChild; c; c = c.nextSibling) walk(c);
  }
  let busy = false;
  const mo = new MutationObserver((ms) => { if (busy) return; busy = true; try { for (const m of ms) { if (m.type === 'characterData') walk(m.target); else if (m.type === 'attributes') walk(m.target); else m.addedNodes.forEach(walk); } } finally { busy = false; } });
  function start() { walk(document.body); mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'alt', 'aria-label'] }); }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
