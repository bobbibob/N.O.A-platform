(() => {
  // Shared task-progress render layer (#45 unification): progress bars, group/item rows,
  // cover/play buttons. Consumed by tasks.js (#tasks-drawer card list, only while the drawer
  // is open) and public-task.js (/share/youtube|instagram page). chat.js does NOT render this
  // layer — rooms/#chat-room-view have no task-progress banner. Load this file's <script>
  // before tasks.js — it reads window.NoaTaskProgress at parse time.
  //
  // Line shape fed into bar()/progressHtml(): a plain { progress, status, note, ... } object
  // per item/group, same shape /api/tasks already returns. `progress` is 0–100 or absent/null
  // (renders as task-bar-none, no fake 0%). All text passes through escText() before reaching
  // the DOM — never interpolate a label/state/note into markup unescaped.
  const OPEN_GROUPS_KEY = 'noa-open-groups';
  function loadOpenGroups() {
    try { return new Set(JSON.parse(localStorage.getItem(OPEN_GROUPS_KEY) || '[]')); }
    catch { return new Set(); }
  }
  function saveOpenGroups(set) {
    try { localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify([...set])); } catch {}
  }
  const openGroups = loadOpenGroups();
  // Server clock, fed in by callers via setServerNow() (tasks.js does this from /api/tasks's
  // server_time) — so "+N за 30 минут" is measured against the server's time, not a possibly
  // skewed client clock.
  let serverNow = Date.now();
  const RECENT_MS = 30 * 60 * 1000;
  const DONE_STATUSES = new Set(['опубликовано', 'готово', 'завершено', 'completed', 'done', 'published']);
  const itemDone = it => (typeof it.progress === 'number' && it.progress >= 100) || DONE_STATUSES.has((it.status || '').trim().toLowerCase());
  const itemRecent = it => {
    if (!it.done_at) return false;
    const t = new Date(it.done_at).getTime();
    return Number.isFinite(t) && serverNow - t >= 0 && serverNow - t <= RECENT_MS;
  };
  const pct = value => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null);
  const escText = str => String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function bar(value, label) {
    const v = pct(value);
    if (v === null) return '<span class="task-bar-none"></span>';
    return `<span class="task-bar" role="progressbar" aria-label="${escText(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${v}"><i data-pct="${v}"></i></span><span class="task-pct">${v}%</span>`;
  }
  // CSP (style-src 'self') drops inline style="", so bar widths are set through CSSOM after every render.
  const fillBars = root => root.querySelectorAll?.('.task-bar>i[data-pct]').forEach(i => { i.style.width = i.dataset.pct + '%'; });
  if (typeof MutationObserver === "function") new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1) { if (n.matches('.task-bar>i[data-pct]')) fillBars(n.parentNode); else fillBars(n); } }))).observe(document.documentElement, { childList: true, subtree: true });
  // «🖼» next to a video/language opens its cover (owner, 7 Oct 2026); only our /api/covers/… URLs are accepted.
  const COVER = /^\/api\/covers\/[A-Za-z0-9_-]{11}\/[A-Za-z0-9-]{1,20}\.jpg$/;
  const coverBtn = (url, label) => (typeof url === 'string' && COVER.test(url)
    ? `<button type="button" class="task-cover" data-cover="${escText(url)}" data-label="${escText(label)}" aria-label="Обложка: ${escText(label)}" title="Обложка">🖼</button>` : '');
  // «▶» (T033): плеер с переключением озвучек; код видео берётся из адреса обложки.
  const playBtn = (cover, label, lang = '') => {
    const m = typeof cover === 'string' && COVER.exec(cover); if (!m) return '';
    const code = cover.split('/')[3];
    return `<button type="button" class="task-play" data-code="${escText(code)}" data-lang="${escText(lang)}" data-label="${escText(label)}" aria-label="Смотреть: ${escText(label)}" title="Смотреть с переключением озвучки">▶</button>`;
  };
  // «▶» для Instagram: ролик из локальной библиотеки канала; id — только цифры (одиночный или пара через «_»).
  const IG = /^\d{15,25}(?:_\d{15,25})?$/;
  const igPlayBtn = (ig, label) => (typeof ig === 'string' && IG.test(ig)
    ? `<button type="button" class="task-play" data-ig="${escText(ig)}" data-label="${escText(label)}" aria-label="Смотреть: ${escText(label)}" title="Смотреть (оригинал + озвучка)">▶</button>` : '');
  let viewer;
  function showCover(url, label) {
    if (!viewer) {
      viewer = document.createElement('dialog'); viewer.className = 'cover-viewer';
      viewer.innerHTML = '<figure><img alt=""><figcaption></figcaption></figure><button type="button" class="cover-viewer-close" aria-label="Закрыть обложку">×</button>';
      viewer.addEventListener('click', () => viewer.close());   // a tap anywhere closes it
      viewer.querySelector('img').addEventListener('error', () => { viewer.querySelector('figcaption').textContent = 'Обложка пока недоступна.'; });
      document.body.append(viewer);
    }
    const img = viewer.querySelector('img'); img.alt = `Обложка: ${label}`; img.src = url;
    viewer.querySelector('figcaption').textContent = label;
    viewer.showModal();
  }
  document.addEventListener?.("click", event => {
    const play = event.target.closest?.('.task-play');
    if (play) {
      event.stopPropagation();
      if (play.dataset.ig) window.NoaVideoPlayer?.openIg(play.dataset.ig, play.dataset.label);
      else window.NoaVideoPlayer?.openCode(play.dataset.code, play.dataset.lang, play.dataset.label);
      return;
    }
    const button = event.target.closest?.('.task-cover');
    if (button) { event.stopPropagation(); showCover(button.dataset.cover, button.dataset.label); }
  });
  function progressHtml(task, open = openGroups) {
    const overall = pct(task.progress);
    const groups = Array.isArray(task.groups) ? task.groups : [];
    if (overall === null && !groups.length) return '';
    const rows = groups.map((group, index) => {
      const key = `${task.id}:${group.id || index}`;
      const items = Array.isArray(group.items) ? group.items : [];
      const expanded = open.has(key);
      const toggle = items.length
        ? `<button type="button" class="task-group-toggle" data-group="${escText(key)}" aria-expanded="${expanded}" aria-label="${expanded ? 'Свернуть' : 'Показать строки'}: ${escText(group.title)}" title="${expanded ? 'Свернуть' : 'Показать строки'}">${expanded ? '－' : '＋'}</button>`
        : '<span class="task-group-toggle-none"></span>';
      const state = group.state ? `<span class="task-group-state">${escText(group.state)}</span>` : '';
      // «готово / всего» под каждым видео + зелёная «+N» за последние 30 минут (владелец, 7 окт 2026).
      const total = items.length;
      const done = items.filter(itemDone).length;
      const recent = items.filter(itemRecent).length;
      const count = total ? `<span class="task-group-count"><b>${done}</b> / ${total}</span>` : '';
      const fresh = recent ? `<span class="task-group-recent" title="Добавлено языков за последние 30 минут">+${recent}</span>` : '';
      const list = expanded ? `<ul class="task-items">${items.map(item => `<li class="task-item"><span class="task-item-name">${coverBtn(item.cover, item.name)}${playBtn(item.cover, item.name, item.name.replace(/\s*\([^)]*\)\s*$/, ''))}${igPlayBtn(item.ig, item.name)}${escText(item.name)}</span>${bar(item.progress, item.name)}<span class="task-item-status">${escText(item.status || '')}</span>${item.note ? `<span class="task-item-note">${escText(item.note)}</span>` : ''}</li>`).join('')}</ul>` : '';
      return `<div class="task-group"><div class="task-group-row">${toggle}${coverBtn(group.cover, group.title)}${playBtn(group.cover, group.title)}${igPlayBtn(group.ig, group.title)}<span class="task-group-title">${escText(group.title)}</span>${state}${count}${fresh}${bar(group.progress, group.title)}</div>${list}</div>`;
    }).join('');
    // owner, 7 Oct 2026: only the overall bar by default; «＋» next to it unfolds the groups as before.
    const allKey = `${task.id}:*`;
    const showGroups = !!rows && open.has(allKey);
    const allToggle = rows
      ? `<button type="button" class="task-group-toggle" data-group="${escText(allKey)}" aria-expanded="${showGroups}" aria-label="${showGroups ? 'Свернуть подробности' : 'Показать подробности'}" title="${showGroups ? 'Свернуть подробности' : 'Показать подробности'}">${showGroups ? '－' : '＋'}</button>`
      : '';
    const head = overall === null && !allToggle ? '' : `<div class="task-progress-overall">${allToggle}${overall === null ? '<span class="task-group-title">Подробности</span>' : bar(overall, 'Общий прогресс')}</div>`;
    return `<div class="task-progress">${head}${showGroups ? `<div class="task-groups">${rows}</div>` : ''}</div>`;
  }
  function setServerNow(ts) { serverNow = Number.isFinite(ts) ? ts : Date.now(); }
  window.NoaTaskProgress = { progressHtml, bar, escText, openGroups, saveOpenGroups, setServerNow };
})();
