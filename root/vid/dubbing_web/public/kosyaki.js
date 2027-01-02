// техник 30.12 (задача владельца через координатора): вкладка «Косяки». GET /api/kosyaki[?dept=], обновление раз в 60 с.
// Цвет закреплён за категорией (не за местом в топе), фильтр отдела цвета не перекрашивает.
(() => {
  const $ = (id) => document.getElementById(id);
  const COLOR = { 'срыв срока': 'var(--c1)', 'молчание': 'var(--c2)', 'нарушение запрета': 'var(--c3)', 'неверные цифры владельцу': 'var(--c4)', 'брак без проверки': 'var(--c5)', 'прочее': 'var(--c6)' };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  const when = (ts) => (ts ? `${ts.slice(8, 10)}.${ts.slice(5, 7)} ${ts.slice(11, 16)}Z` : '');
  const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
  const tip = $('kz-tip');
  const showTip = (e, html) => { tip.innerHTML = html; tip.hidden = false; const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8); tip.style.left = `${x}px`; tip.style.top = `${e.clientY + 14}px`; };
  document.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

  // Столбики по дням: series — [{key, color}], value(day,key). Округление верха 4px, зазор 2px между сегментами.
  function bars(el, rows, series, tipHtml) {
    const W = 1000, H = 220, L = 34, B = 24, T = 8, n = rows.length, bw = (W - L) / n;
    const max = Math.max(1, ...rows.map((r) => series.reduce((s, k) => s + (r[k.key] || 0), 0)));
    const step = max <= 5 ? 1 : Math.ceil(max / 5);
    const y = (v) => H - B - (v / (Math.ceil(max / step) * step)) * (H - B - T);
    let g = '';
    for (let v = 0; v <= Math.ceil(max / step) * step; v += step) g += `<line class="grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
    rows.forEach((r, i) => {
      const x = L + i * bw + bw * 0.18, w = bw * 0.64; let acc = 0;
      const segs = series.filter((k) => r[k.key] > 0);
      segs.forEach((k, j) => {
        const y0 = y(acc), y1 = y(acc + r[k.key]); acc += r[k.key];
        const h = Math.max(0, y0 - y1 - (j < segs.length - 1 ? 2 : 0)), top = j === segs.length - 1;
        g += top ? `<path fill="${k.color}" d="M${x},${y0} V${y0 - h + 4} q0,-4 4,-4 H${x + w - 4} q4,0 4,4 V${y0} Z"/>` : `<rect fill="${k.color}" x="${x}" y="${y0 - h}" width="${w}" height="${h}"/>`;
      });
      if (i % (n > 10 ? 2 : 1) === 0 || i === n - 1) g += `<text x="${L + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${dm(r.day)}</text>`;
      g += `<rect class="hit" data-i="${i}" x="${L + i * bw}" y="${T}" width="${bw}" height="${H - B - T}"/>`;
    });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Столбчатая диаграмма по дням">${g}</svg>`;
    el.querySelectorAll('.hit').forEach((h) => {
      h.addEventListener('mousemove', (e) => showTip(e, tipHtml(rows[+h.dataset.i])));
      h.addEventListener('mouseleave', () => { tip.hidden = true; });
    });
  }
  const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${head.length}" class="kz-empty">Записей нет</td></tr>`}</tbody></table>`;
  const topList = (el, list, fmt) => { el.innerHTML = list.length ? list.map((t) => `<li><span>${fmt(t)}</span><b>${t.count}</b></li>`).join('') : '<li class="kz-empty">За 7 дней записей нет</li>'; };
  const cat = (c) => `<span class="kz-cat"><i style="background:${COLOR[c] || COLOR['прочее']}"></i>${esc(c)}</span>`;

  function render(d) {
    const sel = $('kz-dept'), keep = sel.value;
    sel.innerHTML = '<option value="">Все отделы</option>' + d.depts.map((x) => `<option${x === keep ? ' selected' : ''}>${esc(x)}</option>`).join('');
    const training = d.perAgent.filter((a) => a.training).length;
    const last7 = d.byDay.slice(-7).reduce((s, r) => s + r.total, 0);
    $('kz-tiles').innerHTML = [[d.total, 'косяков всего (без снятых)'], [last7, 'за 7 дней'], [d.perAgent.length, 'агентов с косяками'], [training, 'на дообучении (3 и больше)']]
      .map(([v, t]) => `<div class="kz-tile"><b>${v}</b><span>${t}</span></div>`).join('');
    $('kz-legend').innerHTML = d.cats.map((c) => `<span><i style="background:${COLOR[c]}"></i>${esc(c)}</span>`).join('');
    const series = d.cats.map((c) => ({ key: c, color: COLOR[c] }));
    bars($('kz-chart'), d.byDay, series, (r) => `<b>${dm(r.day)}</b> · всего ${r.total}` + d.cats.filter((c) => r[c]).map((c) => `<div>${cat(c)}<b>${r[c]}</b></div>`).join(''));
    $('kz-chart-table').innerHTML = table(['День', ...d.cats, 'Всего'], d.byDay.map((r) => `<tr><td>${dm(r.day)}</td>${d.cats.map((c) => `<td class="num">${r[c]}</td>`).join('')}<td class="num">${r.total}</td></tr>`));
    topList($('kz-top-agents'), d.topAgents7, (t) => esc(t.name));
    topList($('kz-top-cats'), d.topCats7, (t) => cat(t.name));
    $('kz-agents').innerHTML = table(['Агент', 'Отдел', 'Косяков', 'Статус', 'Последний'], d.perAgent.map((a) => `<tr><td>${esc(a.agent)}</td><td>${esc(a.dept)}</td><td class="num">${a.count}</td><td>${a.deleted ? '<span class="kz-badge del">удалён</span>' : a.training ? '<span class="kz-badge train">дообучение</span>' : ''}</td><td>${when(a.last)}</td></tr>`));
    $('kz-recent').innerHTML = table(['Когда', 'Агент', 'Отдел', '№', 'Категория', 'Суть', 'Последствие'], d.recent.map((r) => {
      const flag = r.withdrawn ? ' <span class="kz-badge off">снят</span>' : r.event ? ' <span class="kz-badge off">служебная</span>' : r.deleted ? ' <span class="kz-badge del">удалён</span>' : '';
      return `<tr class="${r.withdrawn || r.event ? 'off' : ''}"><td>${when(r.ts)}</td><td>${esc(r.agent)}</td><td>${esc(r.dept)}</td><td class="num">${r.num ?? '—'}</td><td>${cat(r.cat)}</td><td>${esc(r.summary)}${flag}</td><td>${esc(r.effect)}</td></tr>`;
    }));
    const p = d.platform;
    const hours = (m) => (m >= 60 ? `${Math.floor(m / 60)} ч ${Math.round(m % 60)} мин` : `${Math.round(m)} мин`);
    $('kz-p-tiles').innerHTML = [[p.total, `${plural(p.total, 'инцидент', 'инцидента', 'инцидентов')} всего`], [hours(p.down_min), 'суммарный простой'],
      [p.permanent_pct === null ? '—' : `${p.permanent_pct} %`, `исправлено насовсем (${p.permanent}) против точечно (${p.spot})`]]
      .map(([v, t]) => `<div class="kz-tile"><b>${v}</b><span>${t}</span></div>`).join('');
    bars($('kz-p-chart'), p.byDay, [{ key: 'count', color: 'var(--c1)' }], (r) => `<b>${dm(r.day)}</b><div>инцидентов<b>${r.count}</b></div><div>простой<b>${hours(r.down_min)}</b></div>`);
    $('kz-p-chart-table').innerHTML = table(['День', 'Инцидентов', 'Простой, мин'], p.byDay.map((r) => `<tr><td>${dm(r.day)}</td><td class="num">${r.count}</td><td class="num">${Math.round(r.down_min)}</td></tr>`));
    $('kz-p-causes').innerHTML = p.topCauses.length ? p.topCauses.map((t) => `<li><span>${esc(t.name)}</span><b>${t.count}</b></li>`).join('') : '<li class="kz-empty">Инцидентов пока нет — данные даёт разработчик</li>';
    $('kz-p-recent').innerHTML = table(['Когда', 'Что', 'Простой', 'Исправление'], p.recent.map((r) => `<tr><td>${when(r.ts)}</td><td>${esc(r.summary)}</td><td class="num">${hours(Number(r.down_min) || 0)}</td><td>${r.fix === 'permanent' ? 'насовсем' : r.fix === 'spot' ? 'точечно' : '—'}</td></tr>`));
    $('kz-updated').textContent = `Обновлено ${new Date().toLocaleTimeString('ru-RU')} · раз в 60 с`;
  }

  async function load() {
    try {
      const dept = $('kz-dept').value;
      const r = await fetch(`/api/kosyaki${dept ? `?dept=${encodeURIComponent(dept)}` : ''}`, { cache: 'no-store', credentials: 'same-origin' });
      if (r.status === 401) { $('kz-updated').textContent = 'Нужен вход в панель'; return; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      render(await r.json());
    } catch (e) { $('kz-updated').textContent = `Не удалось обновить: ${e.message}`; }
  }
  $('kz-dept').addEventListener('change', load);
  load(); setInterval(load, 60000);
})();
