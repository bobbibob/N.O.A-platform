(() => {
  // Generic task progress (6 Oct 2026): optional `progress` 0–100 and `groups` [{ id, title, state, progress, items }].
  // Render layer (progressHtml, bar, escText, cover/play buttons, openGroups persistence) lives in
  // task-banner.js (#45 unification, shared with chat.js's pinned banner and public-task.js) — load
  // that <script> before this one. This file keeps only the card-list/drawer-specific UI below.
  const progress = window.NoaTaskProgress;
  if (!progress || typeof progress.setServerNow !== 'function') {
    // Устаревший кэш task-banner.js (shell JS, cache-first в sw.js) без setServerNow — не вешаем доску на "Загружаю…".
    const brokenList = document.querySelector('#tasks-list');
    const brokenStatus = document.querySelector('#tasks-status');
    if (brokenStatus) brokenStatus.textContent = 'Ошибка: доска устарела в кэше браузера — обновите страницу (Ctrl+Shift+R)';
    if (brokenList) brokenList.textContent = '';
    return;
  }
  const { progressHtml, openGroups, saveOpenGroups, setServerNow } = progress;
  // Server clock from /api/tasks, so staleBadge's "не обновлялась N ч" is measured against the
  // server's time (updated_at is stamped server-side), not a possibly-skewed client clock.
  let serverNow = Date.now();
  // «В работе», но без реального обновления карточки — видимый признак застоя: жёлтый >24ч, красный >72ч (владелец, #45, 18 окт 2026).
  const STALE_WARN_HOURS = 24;
  const STALE_CRITICAL_HOURS = 72;

  const list = document.querySelector('#tasks-list');
  if (!list) return;
  const status = document.querySelector('#tasks-status');
  const summary = document.querySelector('#tasks-summary');
  const filter = document.querySelector('#tasks-filter');

  const STATUS_LABELS = { preparing: 'Подготовка', running: 'В работе', blocked: 'Заблокировано', completed: 'Готово' };
  const SCOPE_LABELS = { first: 'Первый VPS', second: 'Второй VPS', shared: 'Общее' };
  const STATUSES = ['preparing', 'running', 'blocked', 'completed'];
  const SCOPES = ['first', 'second', 'shared'];

  let activeFilter = 'all';
  let tasksCache = [];
  let showArchive = false;
  const ARCHIVE_MS = 24 * 60 * 60 * 1000; // как на сервере: готовые старше суток — архив
  const isArchived = t => t.status === 'completed' && Number.isFinite(Date.parse(t.updated_at)) && Date.now() - Date.parse(t.updated_at) > ARCHIVE_MS;

  function esc(str) {
    return String(str).replace(/[&<>"']/g, c => {
      const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
      return map[c];
    });
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ });
  }
  function truncate(str, maxLen) {
    str = String(str);
    if (str.length <= maxLen) return str;
    return str.slice(0, maxLen - 1) + '…';
  }

  function card(task) {
    const article = document.createElement('article');
    article.className = `task-card ${esc(task.status)}`;
    const updatedAt = task.updated_at ? new Date(task.updated_at).getTime() : NaN;
    const staleHours = Number.isFinite(updatedAt) ? Math.floor((serverNow - updatedAt) / (60 * 60 * 1000)) : 0;
    const staleLevel = task.status !== 'running' ? null : staleHours >= STALE_CRITICAL_HOURS ? 'critical' : staleHours >= STALE_WARN_HOURS ? 'warn' : null;
    const staleBadge = staleLevel ? `<span class="task-badge stale stale-${staleLevel}" title="Карточка не обновлялась ${staleHours} ч: исполнитель не присылал прогресс через tasks-cli">застой ${staleHours >= 48 ? Math.floor(staleHours / 24) + ' дн.' : staleHours + ' ч'}</span>` : '';
    const desc = task.description ? `<details class="task-desc-wrap"><summary class="task-desc-summary">${esc(truncate(task.description, 140))}</summary><div class="task-description">${esc(task.description)}</div></details>` : '';
    const result = task.result ? `<div class="task-result"><strong>Результат:</strong> ${esc(task.result)}</div>` : '';
    const blocker = task.blocker ? `<div class="task-blocker"><strong>Блокер:</strong> ${esc(task.blocker)}</div>` : '';
    const links = task.links && task.links.length
      ? `<div class="task-links">${task.links.map(l => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('')}</div>`
      : '';
    article.innerHTML = `
      <div class="task-header">
        <h4 class="task-title">${esc(task.title)}</h4>
        <div class="task-badges">
          <span class="task-badge status ${esc(task.status)}">${esc(STATUS_LABELS[task.status] || task.status)}</span>
          <span class="task-badge scope">${esc(SCOPE_LABELS[task.scope] || task.scope)}</span>
          ${staleBadge}
        </div>
      </div>
      <div class="task-meta">
        <span class="task-executor" tabindex="0" role="button" title="Открыть чат исполнителя" data-chat-id="${task.chat_id ? esc(task.chat_id) : ''}">${esc(task.executor)}</span>
        <span class="task-scope">${esc(SCOPE_LABELS[task.scope] || task.scope)}</span>
        <span class="task-updated">v${task.version} · ${fmtDate(task.updated_at)}</span>
      </div>
      ${progressHtml(task)}
      ${desc}
      ${result}
      ${blocker}
      ${links}
    `;
    return article;
  }

  // Tap a task's executor name → open that agent's chat (#45 req. 3).
  // chat_id comes from the task itself (server resolves it via an exact
  // executor↔session-title match, #45 condition 5, Техник) — never guessed
  // client-side from the rendered name text.
  function openExecutorChat(chatId) {
    if (chatId && window.noaOpenAgent) window.noaOpenAgent(chatId);
  }
  list.addEventListener('click', event => {
    const span = event.target.closest('.task-executor');
    if (span) openExecutorChat(span.dataset.chatId);
  });
  list.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const span = event.target.closest('.task-executor');
    if (span) { event.preventDefault(); openExecutorChat(span.dataset.chatId); }
  });

  // Баннерные задачи (модуль banners) считаются вместе с карточками доски: «Показано N из M» по всем.
  const bannerStatuses = () => (Array.isArray(window.noaBannerTasks) ? window.noaBannerTasks : []);
  function setSummary(filteredN) {
    const b = bannerStatuses();
    const shownB = activeFilter === 'all' ? b.length : b.filter(s => s === activeFilter).length;
    summary.textContent = `Показано ${filteredN + shownB} из ${tasksCache.length + b.length}`;
  }
  document.addEventListener('noa-banner-tasks', () => render());
  function render() {
    const visible = showArchive ? tasksCache : tasksCache.filter(t => !isArchived(t));
    const filtered = activeFilter === 'all' ? visible : visible.filter(t => t.status === activeFilter);
    if (!filtered.length) {
      list.innerHTML = `<p class="task-empty">${
        activeFilter === 'all' ? 'Задач нет.' : `Нет задач со статусом «${STATUS_LABELS[activeFilter]}».`
      }</p>`;
      setSummary(filtered.length);
      return;
    }
    list.replaceChildren(...filtered.map(card));
    setSummary(filtered.length);
  }

  function buildFilter() {
    filter.innerHTML = '';
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.textContent = 'Все';
    allBtn.setAttribute('aria-pressed', activeFilter === 'all' ? 'true' : 'false');
    allBtn.addEventListener('click', () => { activeFilter = 'all'; buildFilter(); render(); });
    filter.append(allBtn);
    const arch = document.createElement('button');
    arch.type = 'button';
    arch.className = 'tasks-archive-toggle';
    arch.textContent = showArchive ? 'Скрыть архив' : `Показать архив (${tasksCache.filter(isArchived).length})`;
    arch.setAttribute('aria-pressed', showArchive ? 'true' : 'false');
    arch.addEventListener('click', () => { showArchive = !showArchive; buildFilter(); render(); });
    filter.append(arch);
    for (const s of STATUSES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = STATUS_LABELS[s];
      btn.setAttribute('aria-pressed', activeFilter === s ? 'true' : 'false');
      btn.addEventListener('click', () => { activeFilter = s; buildFilter(); render(); });
      filter.append(btn);
    }
  }

  let refreshing = false;
  async function refresh() {
    if (document.hidden || refreshing || document.querySelector('#tasks-drawer')?.hidden) return; // only while the drawer is open
    refreshing = true;
    try { await refreshNow(); } finally { refreshing = false; }
  }
  async function refreshNow() {
    try {
      // Вся доска: без фильтра по проекту (решение владельца 03.11.2026: модуль показывает все задачи, не пустоту).
      const res = await fetch('/api/tasks?all=1');
      if (!res.ok) throw new Error((await res.json()).error || `HTTP ${res.status}`);
      const { tasks, server_time } = await res.json();
      if (!Array.isArray(tasks)) throw new Error('Неверный формат ответа');
      serverNow = server_time ? new Date(server_time).getTime() : Date.now();
      if (!Number.isFinite(serverNow)) serverNow = Date.now();
      setServerNow(serverNow);
      tasksCache = tasks;
      buildFilter();
      render();
      status.textContent = `Обновлено ${new Date().toLocaleTimeString('ru-RU', { timeZone: globalThis.NOA_TZ })}`;
    } catch (err) {
      status.textContent = `Ошибка: ${err.message}`;
    }
  }

  list.addEventListener('click', event => {
    const button = event.target.closest?.('.task-group-toggle');
    if (!button) return;
    const key = button.dataset.group;
    if (openGroups.has(key)) openGroups.delete(key); else openGroups.add(key);
    saveOpenGroups(openGroups);
    render();
  });

  document.addEventListener('noa-auth', e => { if (e.detail.authenticated) refresh(); });
  document.addEventListener('noa-tasks-open', refresh);
  document.addEventListener('visibilitychange', refresh);
  buildFilter();
  refresh();
  setInterval(refresh, 30_000);
})();