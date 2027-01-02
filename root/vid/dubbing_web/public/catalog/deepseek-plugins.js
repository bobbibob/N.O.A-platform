(() => {
  'use strict';
  const PAGE_SIZE = 48;
  const state = { items: [], categories: {}, source: 'all', category: 'all', query: '', sort: 'name', page: 1, meta: null, mine: false };
  const $ = selector => document.querySelector(selector);
  const els = { list: $('#plugin-list'), search: $('#search'), category: $('#category'), sort: $('#sort'), reset: $('#reset'), mine: $('#mine'), count: $('#result-count'), empty: $('#empty'), error: $('#load-error'), pagination: $('#pagination'), prev: $('#prev'), next: $('#next'), page: $('#page-label') };
  const collator = new Intl.Collator(['ru', 'en'], { sensitivity: 'base', numeric: true });
  let searchTimer;

  function unpack(row, index) {
    return { id: index, name: row[0], category: row[1], description: row[2], url: row[3], source: row[4] === 0 ? 'official' : 'community', version: row[5], license: row[6] };
  }

  function normalize(value) { return String(value || '').toLocaleLowerCase('ru').replace(/ё/g, 'е'); }
  function categoryLabel(item) { return state.categories[item.category] || item.category; }
  function sourceLabel(item) { return item.source === 'official' ? 'Официальный' : 'Community'; }
  // npm-версия есть только у официальных записей (точные версии вида 0.2.1-rc.2) — берём пакет с registry.npmjs.org
  // напрямую, с проверкой integrity. Без версии (community) ставим из GitHub по ссылке из каталога как есть:
  // для подкаталога монорепозитория backend заберёт весь репозиторий (может упереться в лимит размера —
  // это ожидаемая чистая ошибка, не порча данных), для корня репозитория — ровно то, что нужно.
  // #73: установленные модули (id из /api/modules); для npm-пакетов id = npm-<имя без @, / → ->.
  const installed = new Set();
  const moduleId = item => item.version ? 'npm-' + item.name.replace(/^@/, '').replace(/\//g, '-').replace(/[^a-zA-Z0-9._-]/g, '-') : null;
  const openModule = (btn, id) => { btn.disabled = false; btn.textContent = 'Открыть'; btn.onclick = () => { location.href = '/modules/view.html?id=' + encodeURIComponent(id); }; };
  fetch('/api/modules', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { modules: [] }).then(j => { (j.modules || []).forEach(m => installed.add(m.id)); if (state.items.length) render(); }).catch(() => {});
  function installSource(item) { return item.version ? `npm:${item.name}@${item.version}` : item.url; }

  function filtered() {
    const needle = normalize(state.query).trim();
    const tokens = needle.split(/\s+/).filter(Boolean);
    const found = state.items.filter(item => {
      if (state.source !== 'all' && item.source !== state.source) return false;
      if (state.category !== 'all' && item.category !== state.category) return false;
      if (state.mine) { const mid = moduleId(item); if (!mid || !installed.has(mid)) return false; }
      if (!tokens.length) return true;
      const haystack = normalize(`${item.name} ${item.description} ${categoryLabel(item)}`);
      return tokens.every(token => haystack.includes(token));
    });
    found.sort((a, b) => {
      if (state.sort === 'category') return collator.compare(categoryLabel(a), categoryLabel(b)) || collator.compare(a.name, b.name);
      if (state.sort === 'source') return (a.source === b.source ? 0 : a.source === 'official' ? -1 : 1) || collator.compare(a.name, b.name);
      return collator.compare(a.name, b.name);
    });
    return found;
  }

  const selected = new Set();
  fetch('/api/catalog/selected').then(r => r.ok ? r.json() : { selected: [] }).then(d => { d.selected.forEach(n => selected.add(n)); render(); }).catch(() => {});

  function card(item) {
    const article = document.createElement('article'); article.className = 'plugin-card';
    const top = document.createElement('div'); top.className = 'card-top';
    const badge = document.createElement('span'); badge.className = `source-badge ${item.source}`; badge.textContent = sourceLabel(item);
    top.append(badge); article.append(top);
    const title = document.createElement('h3'); title.textContent = item.name; article.append(title);
    const category = document.createElement('div'); category.className = 'category'; category.textContent = categoryLabel(item); article.append(category);
    const details = document.createElement('details');
    const summary = document.createElement('summary'); summary.textContent = 'Что делает'; details.append(summary);
    const body = document.createElement('div'); body.className = 'detail';
    const description = document.createElement('p'); description.textContent = item.description || 'Описание доступно в репозитории.'; body.append(description);
    const facts = document.createElement('dl'); facts.className = 'facts';
    for (const [k, v] of [['Пакет', item.name], ['Раздел', categoryLabel(item)], ['Источник', item.source === 'official' ? 'официальный (DeepSeek AI)' : 'сообщество — проверяйте код'], ['Установка', item.version ? `npm ${item.name}@${item.version} → модуль .age` : 'по ссылке на репозиторий']]) { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; facts.append(dt, dd); }
    body.append(facts);
    const meta = document.createElement('div'); meta.className = 'meta';
    if (item.version) { const version = document.createElement('span'); version.textContent = `v${item.version}`; meta.append(version); }
    if (item.license) { const license = document.createElement('span'); license.textContent = item.license; meta.append(license); }
    const trust = document.createElement('span'); trust.textContent = item.source === 'official' ? 'DeepSeek AI' : 'сторонний код'; meta.append(trust); body.append(meta);
    const link = document.createElement('a'); link.className = 'repo-link'; link.href = item.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Открыть исходник'; body.append(link);
    const pick = document.createElement('button'); pick.type = 'button'; pick.className = 'pick-btn';
    const paint = () => { const on = selected.has(item.name); pick.textContent = on ? '✓ Выбрано' : 'Выбрать'; pick.setAttribute('aria-pressed', on); };
    pick.addEventListener('click', async () => {
      const want = !selected.has(item.name);
      if (want && !confirm(`Выбрать плагин «${item.name}»?`)) return;
      pick.disabled = true;
      try { const r = await fetch('/api/catalog/select', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: item.name, selected: want }) });
        if (!r.ok) throw new Error(r.status); want ? selected.add(item.name) : selected.delete(item.name); } catch { pick.textContent = 'Не удалось сохранить'; pick.disabled = false; return; }
      pick.disabled = false; paint();
    });
    paint(); body.append(pick);
    body.append(installControl(item));
    details.append(body); article.append(details); return article;
  }

  function installControl(item) {
    const wrap = document.createElement('div'); wrap.className = 'install-wrap';
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'install-btn'; btn.textContent = 'Установить';
    const bar = document.createElement('div'); bar.className = 'install-bar'; bar.hidden = true;
    const fill = document.createElement('div'); fill.className = 'install-fill'; bar.append(fill);
    const status = document.createElement('p'); status.className = 'install-status'; status.hidden = true;
    const setProgress = (pct, stage) => { bar.hidden = false; fill.style.width = `${pct}%`; status.hidden = false; status.textContent = stage; };
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Установка…'; setProgress(0, 'Отправка запроса…');
      try {
        const r = await fetch('/api/modules/install/catalog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: installSource(item) }) });
        const started = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(started?.error || `HTTP ${r.status}`);
        const result = await pollInstall(started.job, setProgress);
        const done = result?.id || null;
        status.textContent = 'Готово — модуль установлен.'; openModule(btn, done || moduleId(item)); installed.add(done || moduleId(item));
      } catch (error) {
        btn.disabled = false; btn.textContent = 'Повторить установку'; status.hidden = false; status.textContent = `Ошибка: ${error.message || error}`; bar.hidden = true;
        return;
      }
      btn.disabled = true;
    });
    const mid = moduleId(item); if (mid && installed.has(mid)) openModule(btn, mid);
    wrap.append(btn, bar, status); return wrap;
  }

  function pollInstall(jobId, onProgress) {
    return new Promise((resolve, reject) => {
      const tick = async () => {
        let job;
        try { const r = await fetch(`/api/modules/install/jobs/${jobId}`); job = await r.json(); if (!r.ok) throw new Error(job?.error || `HTTP ${r.status}`); }
        catch (error) { reject(error); return; }
        onProgress(job.progress || 0, stageLabel(job.stage));
        if (job.state === 'done') { resolve(job.result); return; }
        if (job.state === 'error') { reject(new Error(job.error || 'Установка не удалась.')); return; }
        setTimeout(tick, 700);
      };
      tick();
    });
  }

  function stageLabel(stage) {
    const labels = { start: 'Подготовка…', download: 'Загрузка пакета…', package: 'Упаковка…', verify: 'Проверка подписи…', install: 'Установка…', done: 'Готово' };
    return labels[stage] || stage || 'Выполняется…';
  }

  function updateUrl() {
    const params = new URLSearchParams();
    if (state.query) params.set('q', state.query); if (state.source !== 'all') params.set('source', state.source); if (state.category !== 'all') params.set('category', state.category); if (state.sort !== 'name') params.set('sort', state.sort); if (state.mine) params.set('mine', '1'); if (state.page > 1) params.set('page', state.page);
    history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
  }

  function render() {
    const result = filtered(); const pages = Math.max(1, Math.ceil(result.length / PAGE_SIZE)); state.page = Math.min(Math.max(1, state.page), pages);
    const start = (state.page - 1) * PAGE_SIZE; const visible = result.slice(start, start + PAGE_SIZE);
    els.list.replaceChildren(...visible.map(card)); els.list.setAttribute('aria-busy', 'false');
    els.count.textContent = new Intl.NumberFormat('ru-RU').format(result.length) + ' найдено';
    els.empty.hidden = result.length !== 0; els.pagination.hidden = result.length <= PAGE_SIZE;
    els.prev.disabled = state.page <= 1; els.next.disabled = state.page >= pages; els.page.textContent = `Страница ${state.page} из ${pages}`;
    updateUrl();
  }

  function populateCategories() {
    const options = Object.entries(state.categories).sort((a, b) => collator.compare(a[1], b[1]));
    const current = state.category; els.category.replaceChildren(new Option('Все категории', 'all'), ...options.map(([key, label]) => new Option(label, key)));
    els.category.value = options.some(([key]) => key === current) ? current : 'all'; state.category = els.category.value;
  }

  function bind() {
    document.querySelectorAll('[data-source]').forEach(button => button.addEventListener('click', () => { state.source = button.dataset.source; state.page = 1; document.querySelectorAll('[data-source]').forEach(other => other.setAttribute('aria-pressed', String(other === button))); populateCategories(); render(); }));
    els.search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.query = els.search.value; state.page = 1; render(); }, 130); });
    els.category.addEventListener('change', () => { state.category = els.category.value; state.page = 1; render(); });
    els.sort.addEventListener('change', () => { state.sort = els.sort.value; state.page = 1; render(); });
    els.prev.addEventListener('click', () => { state.page--; render(); document.querySelector('.catalog-heading').scrollIntoView(); });
    els.next.addEventListener('click', () => { state.page++; render(); document.querySelector('.catalog-heading').scrollIntoView(); });
    els.mine.addEventListener('click', () => { state.mine = !state.mine; els.mine.setAttribute('aria-pressed', String(state.mine)); state.page = 1; render(); });
    els.reset.addEventListener('click', () => { state.source = 'all'; state.category = 'all'; state.query = ''; state.sort = 'name'; state.mine = false; state.page = 1; els.search.value = ''; els.sort.value = 'name'; els.mine.setAttribute('aria-pressed', 'false'); document.querySelectorAll('[data-source]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.source === 'all'))); populateCategories(); render(); });
    document.addEventListener('keydown', event => { if (event.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) { event.preventDefault(); els.search.focus(); } });
  }

  function restoreParams() {
    const params = new URLSearchParams(location.search); state.query = params.get('q') || ''; state.source = ['official', 'community'].includes(params.get('source')) ? params.get('source') : 'all'; state.category = params.get('category') || 'all'; state.sort = ['name', 'category', 'source'].includes(params.get('sort')) ? params.get('sort') : 'name'; state.mine = params.get('mine') === '1'; state.page = Math.max(1, Number(params.get('page')) || 1);
    els.search.value = state.query; els.sort.value = state.sort; els.mine.setAttribute('aria-pressed', String(state.mine)); document.querySelectorAll('[data-source]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.source === state.source)));
  }

  async function start() {
    try {
      const response = await fetch('./deepseek-plugins-data.json', { cache: 'no-store' }); if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json(); state.meta = data.meta; state.categories = data.categories; state.items = data.items.map(unpack);
      $('#stat-total').textContent = new Intl.NumberFormat('ru-RU').format(data.meta.total); $('#stat-official').textContent = new Intl.NumberFormat('ru-RU').format(data.meta.official); $('#stat-community').textContent = new Intl.NumberFormat('ru-RU').format(data.meta.community); $('#stat-categories').textContent = Object.keys(data.categories).length; $('#updated').textContent = `Срез источников: ${data.meta.generated}`;
      const links = $('#source-links'); data.meta.sources.forEach(source => { const link = document.createElement('a'); link.href = source.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = source.name; links.append(link); });
      restoreParams(); populateCategories(); bind(); render();
    } catch (error) { console.error(error); els.list.hidden = true; els.error.hidden = false; els.count.textContent = 'Ошибка загрузки'; }
  }
  start();
})();
