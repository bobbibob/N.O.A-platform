(() => {
  const dialog = document.querySelector('#chat-dialog');
  const open = document.querySelector('#chat-open');
  const close = document.querySelector('#chat-close');
  // #83: close button collapses chat to a floating bubble (FAB) instead of destroying the dialog.
  const fab = document.querySelector('#chat-fab');
  const fabAvatar = document.querySelector('#chat-fab-avatar');
  const FAB_KEY = 'noa-chat-collapsed';
  function loadCollapsedMap() { try { return JSON.parse(localStorage.getItem(FAB_KEY) || '{}'); } catch { return {}; } }
  function saveCollapsed(sessionId, collapsed) {
    if (!sessionId) return;
    const map = loadCollapsedMap();
    if (collapsed) map[sessionId] = true; else delete map[sessionId];
    try { localStorage.setItem(FAB_KEY, JSON.stringify(map)); } catch {}
  }
  // владелец 03.11: свёрнутое состояние переживает перезагрузку — какой чат (агент/комната) свёрнут и чем его рисовать.
  const FAB_STATE_KEY = 'noa-chat-fab-v1';
  function fabState() { try { return JSON.parse(localStorage.getItem(FAB_STATE_KEY) || '{}') || {}; } catch { return {}; } }
  let chatStarted = false;
  function saveFabState(state) { try { if (state) localStorage.setItem(FAB_STATE_KEY, JSON.stringify(state)); else localStorage.removeItem(FAB_STATE_KEY); } catch {} }
  // Platform logo → the main page of the panel: chat and side drawers closed, top of the page.
  window.noaGoHome = () => {
    if (dialog.open) dialog.close();
    document.querySelectorAll('.side-drawer:not([hidden])').forEach(drawer => { drawer.hidden = true; });
    const backdrop = document.querySelector('#side-backdrop'); if (backdrop) backdrop.hidden = true;
    window.scrollTo({ top: 0 });
  };
  document.querySelector('#platform-logo-home')?.addEventListener('click', event => { event.preventDefault(); window.noaGoHome(); });
  const list = document.querySelector('#chat-messages');
  const status = document.querySelector('#chat-status');
  const form = document.querySelector('#chat-form');
  const input = document.querySelector('#chat-input');
  // владелец 13.12 (№583): Enter отправляет только в полной версии (ноутбук/десктоп); в мобильной — новая строка.
  // Мобильной считаем узкую раскладку или голосовое устройство без мыши; сенсорный ноут (coarse+fine) — полная версия.
  const isMobileComposer = () => matchMedia('(max-width:600px)').matches
    || (matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches);
  // One line by default; grows with multi-line text up to 160px (then scrolls) — also when the text is set by code.
  function autosize() {
    if (!input) return;
    if (!input.offsetWidth) return;   // hidden: measured again when it gets its width
    if (!input.value) { input.style.height = '40px'; input.style.overflowY = 'hidden'; return; }
    input.style.height = 'auto';
    const height = Math.min(Math.max(input.scrollHeight, 40), 160);
    input.style.height = height + 'px';
    input.style.overflowY = input.scrollHeight > 160 ? 'auto' : 'hidden';
  }
  if (input) {
    const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    Object.defineProperty(input, 'value', { configurable: true, get() { return value.get.call(this); }, set(text) { value.set.call(this, text); requestAnimationFrame(autosize); } });
    input.addEventListener('input', autosize);
    if ('ResizeObserver' in window) { let width = 0; new ResizeObserver(() => { if (input.offsetWidth !== width) { width = input.offsetWidth; autosize(); } }).observe(input); }
    else window.addEventListener('resize', () => requestAnimationFrame(autosize));
  }
  const send = document.querySelector('#chat-send');
  const historyCache = new Map();
  // One request in flight per URL plus a short shared cache, so the chat, the agent map and the polling
  // timers never fetch the same list several times at once (also used by agents.js).
  const shared = window.noaShared ||= (() => {
    const inflight = new Map(), cache = new Map();
    return {
      json(url, maxAgeMs = 0) {
        const hit = cache.get(url);
        if (hit && Date.now() - hit.at <= maxAgeMs) return Promise.resolve(hit.value);
        if (!inflight.has(url)) inflight.set(url, fetch(url).then(async response => {
          const value = { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) };
          if (response.ok) cache.set(url, { at: Date.now(), value });
          return value;
        }).finally(() => inflight.delete(url)));
        return inflight.get(url);
      },
      put(url, data) { cache.set(url, { at: Date.now(), value: { ok: true, status: 200, data } }); },
    };
  })();
  // Keep icons on the same-origin URL. The page CSP intentionally permits
  // img-src 'self' but not blob:, so object URLs would silently fall back to 🤖.
  function iconSource(id) {
    return Promise.resolve(`/api/chat/files/${encodeURIComponent(id)}`);
  }
  const pendingMessages = new Map();
  // Used by ✨ image generation: the current chat and a refresh after the picture is published.
  window.noaActiveSession = () => activeSession;
  window.noaRefreshChat = () => { signature = ''; refresh(); refreshOutbox?.(activeSession, chatEpoch); };
  // Used by «Большой файл»: a message with the file card/path goes to the chat where the upload started.
  window.noaChatSend = async (session, text) => {
    const target = session || activeSession;
    const response = await fetch(`/api/chat/messages?session_id=${encodeURIComponent(target)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, files: [], request_id: crypto.randomUUID() }) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (target === activeSession) { signature = ''; refresh(); }
    return true;
  };
  // chat-response:start — the tunnel/proxy may answer with an HTML page; never show a raw JSON SyntaxError.
  async function readChatResponse(response) {
    let data = null;
    if (/^application\/json\b/i.test(response.headers.get('content-type') || '')) { try { data = JSON.parse(await response.text()); } catch {} }
    const json = Boolean(data) && typeof data === 'object' && !Array.isArray(data);
    return { ok: response.ok && json, status: response.status, json, data: json ? data : {} };
  }
  function describeChatResponse(result, fallback) {
    return result.json ? result.data.error || fallback : `Сервер или туннель ответил не JSON (HTTP ${result.status}).`;
  }
  // Only explicit JSON rejections are definite; 5xx, HTML or a lost connection may hide an accepted send.
  function sendOutcome(result) {
    if (result.ok) return 'accepted';
    return result.json && [400, 401, 403, 404, 405, 409, 413, 415, 429].includes(result.status) ? 'rejected' : 'uncertain';
  }
  // chat-response:end
  let streamSource, streamFlush, streamMessage = '', streamText = '', streamSession = '', streamStatus;
  // Вывод «печатью»: дельты приходят пачками быстрее чтения, показываем их плавно (streamShown — сколько символов уже на экране).
  let streamShown = 0;
  const typeInstant = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function streamTarget() {
    const cached = historyCache.get(activeSession)?.messages?.find(item => item.id === streamMessage)?.text || '';
    return cached.length > streamText.length ? cached : streamText;
  }
  function typeTick() {
    streamFlush = null;
    if (!streamSource || !dialog.open) return;
    const total = streamTarget().length;
    streamShown = typeInstant ? total : Math.min(total, streamShown + Math.max(3, Math.ceil((total - streamShown) / 20)));
    render(historyCache.get(activeSession) || { messages: [], activity: 'running' });
    if (streamShown < total) streamFlush = setTimeout(typeTick, 40);
  }
  function closeStream() {
    streamSource?.close(); streamSource = null;
    clearTimeout(streamFlush); streamFlush = null;
    streamMessage = ''; streamText = ''; streamShown = 0; streamStatus = undefined;
  }
  let streamRetry = 1000;
  function startStream() {
    closeStream();
    streamSession = activeSession;
    if (!streamSession || !window.EventSource) return;
    const source = new EventSource(`/api/chat/stream?session_id=${encodeURIComponent(streamSession)}`);
    streamSource = source;
    source.addEventListener('status', event => {
      if (source !== streamSource || !dialog.open) return;
      try { streamStatus = JSON.parse(event.data); } catch { return; }
      const data = historyCache.get(activeSession);
      showActivity(data?.permissions?.length || data?.forms?.length ? 'approval' : streamStatus.state === 'running' ? 'running' : streamStatus.state === 'queued' ? 'queued' : streamStatus.state === 'error' ? 'unknown' : 'idle');
      if (data) updateMessageStatuses(withStream(data));
      if (streamStatus.state === 'idle' || streamStatus.state === 'error') refresh();
    });
    source.addEventListener('text', event => {
      if (source !== streamSource || !dialog.open) return;
      let chunk; try { chunk = JSON.parse(event.data); } catch { return; }
      if (!/^msg_[a-zA-Z0-9_-]+$/.test(chunk.message) || typeof chunk.delta !== 'string') return;
      if (streamMessage !== chunk.message) {
        streamMessage = chunk.message;
        streamText = historyCache.get(activeSession)?.messages?.find(item => item.id === chunk.message)?.text || '';
        streamShown = streamText.length;
      }
      streamText += chunk.delta;
      if (!streamFlush) streamFlush = setTimeout(typeTick, 40);
    });
    source.addEventListener('refresh', () => {
      if (source === streamSource && dialog.open) { signature = ''; refresh(); }
    });
    source.onerror = () => {
      /* History polling remains the fallback; EventSource retries itself, and if the browser gave up (CLOSED) reconnect with backoff. */
      if (source !== streamSource || source.readyState !== EventSource.CLOSED) return;
      streamRetry = Math.min(streamRetry * 2, 30000);
      setTimeout(() => { if (source === streamSource && dialog.open && streamSession === activeSession) startStream(); }, streamRetry);
    };
    source.onopen = () => { streamRetry = 1000; };
  }
  function withStream(data) {
    if (streamSession !== activeSession || !streamMessage || !streamText) return data;
    let found = false;
    const messages = data.messages.map(message => {
      if (message.id !== streamMessage) return message;
      found = true;
      const full = streamText.length > message.text.length ? streamText : message.text;
      if (streamShown < full.length) {
        if (!streamFlush) streamFlush = setTimeout(typeTick, 40);
        return { ...message, text: full.slice(0, streamShown), status: 'streaming' };
      }
      return streamText.length > message.text.length ? { ...message, text: streamText, status: 'streaming' } : message;
    });
    if (!found) messages.push({ id: streamMessage, role: 'assistant', text: streamText.slice(0, streamShown), created: Date.now(), status: 'streaming' });
    return { ...data, messages, activity: streamStatus?.state === 'running' ? 'running' : data.activity };
  }
  let chatEpoch = 0, deletingSession = false;
  const cacheKey = session => 'noa-chat-history-v1:' + session;
  // Background check: a thin 2px line at the top of the message list; never text, never blocks reading/scrolling.
  let bgTimer = 0;
  function bgSync(on = true) { clearTimeout(bgTimer); dialog.classList.toggle('chat-bgsync', on); if (on) bgTimer = setTimeout(() => bgSync(false), 8000); }
  function restoreHistory() {
    if (!activeSession) return;
    let data = historyCache.get(activeSession);
    if (!data) { try { const saved = JSON.parse(localStorage.getItem(cacheKey(activeSession))); if (saved?.session === activeSession && Array.isArray(saved.messages)) { data = saved; historyCache.set(activeSession, data); } } catch {} }
    if (data) { render(data); bgSync(); }
    else window.noaChatCache?.get(activeSession).then(saved => {
      const target = activeSession;
      if (!saved || saved.session !== target || !Array.isArray(saved.messages) || historyCache.has(target) || !dialog.open) return;
      historyCache.set(target, saved); signature = ''; render(saved); bgSync();
    });
  }
  // Live window and prefetch take the last FIRST_LIMIT messages: a light first load; scrolling up pages back with before=.
  const FIRST_LIMIT = '100';
  function mergeHistory(session, data) {
    const previous = historyCache.get(session);
    if (data.incremental && !previous) throw new Error('Не найден кеш переписки. Обновите чат.');
    const messages = data.incremental ? new Map(previous.messages.map(message => [message.id, message])) : new Map();
    for (const id of data.removed || []) messages.delete(id);
    for (const message of data.messages) messages.set(message.id, message);
    const ordered = data.incremental ? data.order.map(id => messages.get(id)).filter(Boolean) : data.messages;
    const full = { ...data, messages: ordered }; historyCache.set(session, full);
    const record = { session, revision: data.revision, messages: ordered, pending: data.pending, history_limited: data.history_limited };
    (window.noaChatCache ? window.noaChatCache.put(record) : Promise.resolve(false)).then(saved => {
      if (saved) { try { localStorage.removeItem(cacheKey(session)); } catch {} }
      else { try { localStorage.setItem(cacheKey(session), JSON.stringify(record)); } catch { /* Live chat still works when browser storage is unavailable. */ } }
    });
    return full;
  }
  const permissionPanel = document.querySelector('#chat-permissions');
  const questionPanel = document.querySelector('#chat-questions');
  let questionSignature = '', questionReplying = false;
  function renderQuestions(forms) {
    if (questionReplying) return;
    const next = JSON.stringify(forms); if (next === questionSignature) return;
    questionSignature = next; questionPanel.replaceChildren(); questionPanel.hidden = !forms?.length;
    for (const item of forms || []) {
      const form = document.createElement('form'); form.className = 'chat-permission';
      const heading = document.createElement('strong'); heading.textContent = item.title || 'Вопрос агента'; form.append(heading);
      const controls = new Map();
      for (const field of item.fields || []) {
        const group = document.createElement('fieldset');
        const legend = document.createElement('legend'); legend.textContent = field.title || field.key; group.append(legend);
        if (field.description) { const description = document.createElement('p'); description.textContent = field.description; group.append(description); }
        const choices = [];
        for (const option of field.options || []) {
          const label = document.createElement('label'); const input = document.createElement('input');
          input.type = field.type === 'multiselect' ? 'checkbox' : 'radio'; input.name = `question-${item.id}-${field.key}`; input.value = option.value;
          label.append(input, document.createTextNode(option.label)); group.append(label); choices.push(input);
        }
        let free = null, custom = null;
        if (!field.options?.length || field.custom) {
          if (field.options?.length && field.type !== 'multiselect') { custom = document.createElement('input'); custom.type = 'radio'; custom.name = `question-${item.id}-${field.key}`; custom.value = '__custom__'; group.append(custom, document.createTextNode('Свой ответ')); }
          free = document.createElement('input'); free.type = field.type === 'number' || field.type === 'integer' ? 'number' : field.type === 'boolean' ? 'checkbox' : 'text';
          if (field.type === 'integer') free.step = '1';
          if (field.placeholder) free.placeholder = field.placeholder;
          if (custom) free.addEventListener('focus', () => { custom.checked = true; });
          group.append(free);
        }
        form.append(group); controls.set(field.key, { field, choices, free, custom });
      }
      const feedback = document.createElement('p'); feedback.setAttribute('role', 'status');
      const button = document.createElement('button'); button.type = 'submit'; button.textContent = 'Ответить агенту'; form.append(button, feedback);
      form.addEventListener('submit', async event => {
        event.preventDefault(); if (questionReplying) return;
        const answer = {};
        for (const [key, { field, choices, free, custom }] of controls) {
          let value;
          if (field.type === 'multiselect') value = [...choices.filter(input => input.checked).map(input => input.value), ...(free?.value.trim() ? [free.value.trim()] : [])];
          else if (field.type === 'boolean') value = Boolean(free?.checked);
          else if (choices.length && !custom?.checked) value = choices.find(input => input.checked)?.value;
          else value = free?.value.trim();
          if (field.required && (value === undefined || value === '' || Array.isArray(value) && !value.length)) { feedback.textContent = `Ответьте на вопрос «${field.title || key}».`; return; }
          if (value !== undefined && value !== '') answer[key] = ['number', 'integer'].includes(field.type) ? Number(value) : value;
        }
        questionReplying = true; button.disabled = true; feedback.textContent = 'Отправляю ответ…'; const session = activeSession;
        try {
          const response = await fetch(chatEndpoint('/api/chat/forms/reply'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id, answer }) });
          const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Ответ не принят');
          if (session === activeSession) { form.remove(); questionPanel.hidden = !questionPanel.children.length; }
        } catch (error) { if (session === activeSession) feedback.textContent = error.message || 'Не удалось отправить ответ.'; }
        finally { questionReplying = false; questionSignature = ''; button.disabled = false; refresh(); }
      });
      questionPanel.append(form);
    }
  }
  let permissionSignature = '', permissionReplying = false;
  function renderPermissions(permissions) {
    if (permissionReplying) return;
    const next = JSON.stringify(permissions); if (next === permissionSignature) return;
    permissionSignature = next; permissionPanel.replaceChildren(); permissionPanel.hidden = !permissions?.length;
    for (const permission of permissions || []) {
      const card = document.createElement('article'); card.className = 'chat-permission';
      const heading = document.createElement('strong'); heading.textContent = 'Нужно ваше разрешение';
      const description = document.createElement('p'); description.textContent = `${permission.action}${permission.message ? ' · ' + permission.message : ''}`;
      const resources = document.createElement('pre'); resources.textContent = (permission.resources || []).join('\n');
      const actions = document.createElement('div'); const feedback = document.createElement('p'); feedback.setAttribute('role', 'status');
      for (const [decision, title] of [['once', 'Разрешить один раз'], ['reject', 'Отклонить']]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = title;
        button.addEventListener('click', async () => {
          if (permissionReplying) return; permissionReplying = true; const session = activeSession;
          permissionPanel.querySelectorAll('button').forEach(item => { item.disabled = true; }); feedback.textContent = 'Отправляю решение…';
          try {
            const response = await fetch(chatEndpoint('/api/chat/permissions/reply'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: permission.id, decision }) });
            const data = await response.json(); if (!response.ok) throw new Error(data.error);
            if (session === activeSession) { card.remove(); permissionPanel.hidden = !permissionPanel.children.length; }
          } catch (error) { if (session === activeSession) feedback.textContent = error.message || 'Не удалось подтвердить решение.'; }
          finally { permissionReplying = false; permissionSignature = ''; permissionPanel.querySelectorAll('button').forEach(item => { item.disabled = false; }); refresh(); }
        }); actions.append(button);
      }
      card.append(heading, description, resources, actions, feedback); permissionPanel.append(card);
    }
  }
  const menu = document.querySelector('#chat-menu');
  const drawer = document.querySelector('#chat-drawer');
  const drawerBackdrop = document.querySelector('#chat-drawer-backdrop');
  function toggleDrawer(show) {
    drawer.hidden = !show; drawer.inert = !show; drawerBackdrop.hidden = !show;
    menu.setAttribute('aria-expanded', String(show));
    if (show) document.querySelector('#chat-drawer-close').focus(); else if (dialog.open) menu.focus();
  }
  menu.addEventListener('click', () => toggleDrawer(drawer.hidden));
  const drawerTabs = [...document.querySelectorAll('.chat-drawer-tabs button')];
  const DRAWER_VIEWS = ['agents', 'rooms', 'projects', 'studio', 'providers'];
  // #96/#469 (владелец, 29 окт 2026): отменяет #149 — «Агенты» и «Комнаты» снова взаимоисключающие
  // табы, как studio/providers, а не показываются вместе.
  function showDrawerView(view) {
    for (const tab of drawerTabs) tab.setAttribute('aria-selected', String(tab.dataset.view === view));
    for (const name of DRAWER_VIEWS) {
      const section = document.querySelector('#chat-view-' + name);
      if (section) section.hidden = name !== view;
    }
    if (view === 'projects') mountProjects();
    try { localStorage.setItem('noa-drawer-view', view); } catch {}
  }
  // «📁 Проекты» (владелец 14.10, координатор 21.11): вкладка была пустой — секции не было. Содержимое рисует
  // модуль «Отделы» (NOADepartments.mountPanel): отделы, их агенты, перенос, создание. При каждом
  // открытии вкладки панель перерисовывается со свежими данными.
  let unmountProjects = null;
  function mountProjects() {
    const host = document.querySelector('#chat-projects-panel');
    if (!host) return;
    if (unmountProjects) { try { unmountProjects(); } catch {} unmountProjects = null; }
    const ctx = { id: 'departments', base: '/api/departments' };
    const t0 = Date.now();
    const tryMount = () => {
      const fn = window.NOADepartments?.mountPanel;
      if (typeof fn === 'function') { host.textContent = ''; unmountProjects = fn(host, ctx) || null; return; }
      if (host.closest('.chat-view')?.hidden) return;
      if (Date.now() - t0 > 15000) { host.textContent = 'Модуль «Отделы» не подключён — проекты недоступны.'; return; }
      host.textContent = 'Загружаю проекты…';
      setTimeout(tryMount, 250);
    };
    tryMount();
  }
  drawerTabs.forEach(tab => tab.addEventListener('click', () => showDrawerView(tab.dataset.view)));
  const ACCORDION_KEY = 'noa-accordion-collapsed';
  function loadCollapsedAccordions() {
    try { return new Set(JSON.parse(localStorage.getItem(ACCORDION_KEY) || '[]')); } catch { return new Set(); }
  }
  const collapsedAccordions = loadCollapsedAccordions();
  function applyAccordion(name) {
    const collapsed = collapsedAccordions.has(name);
    const body = document.querySelector('#chat-accordion-' + name);
    const toggle = document.querySelector('.chat-accordion-toggle[data-accordion="' + name + '"]');
    if (body) body.hidden = collapsed;
    if (toggle) { toggle.setAttribute('aria-expanded', String(!collapsed)); toggle.textContent = collapsed ? '▸' : '▾'; }
  }
  document.querySelectorAll('.chat-accordion-toggle').forEach(toggle => {
    applyAccordion(toggle.dataset.accordion);
    toggle.addEventListener('click', event => {
      event.stopPropagation();
      const name = toggle.dataset.accordion;
      if (collapsedAccordions.has(name)) collapsedAccordions.delete(name); else collapsedAccordions.add(name);
      try { localStorage.setItem(ACCORDION_KEY, JSON.stringify([...collapsedAccordions])); } catch {}
      applyAccordion(name);
    });
  });
  window.noaOpenDrawer = (view) => { toggleDrawer(true); if (view) showDrawerView(view); refreshRooms(); refreshSessions(); refreshActivity(); refreshAgentQuestions(); };
  try { const saved = localStorage.getItem('noa-drawer-view'); if (DRAWER_VIEWS.includes(saved)) showDrawerView(saved); else showDrawerView('agents'); } catch {}
  // Studio shortcuts: close the chat and its drawer, then open the target side drawer (never toggle it shut).
  function studioGo(drawerId, opener) {
    toggleDrawer(false); if (dialog.open) dialog.close();
    const side = document.querySelector(drawerId);
    if (side?.hidden) document.querySelector(opener).click();
    return side;
  }
  window.noaStudioGo = studioGo; // кнопки «Студии» подключает модуль studio.age
  document.querySelector('#studio-vps').addEventListener('click', () => studioGo('#vps-drawer', '#vps-open'));
  document.querySelector('#studio-tasks').addEventListener('click', () => studioGo('#tasks-drawer', '#tasks-open'));
  document.querySelector('#studio-terminal').addEventListener('click', () => { toggleDrawer(false); if (dialog.open) dialog.close(); document.querySelector('#terminal-open').click(); });
  (() => {
    const toggle = document.querySelector('#pc-access-toggle');
    if (!toggle) return;
    const steps = document.querySelector('#pc-access-steps');
    const info = document.querySelector('#pc-access-platform');
    const link = document.querySelector('#pc-access-download');
    const ua = (navigator.userAgentData?.platform || navigator.platform || '') + ' ' + (navigator.userAgent || '');
    // pc-detect-os begin
    function detectOs(ua) {
      ua = String(ua || '').toLowerCase();
      if (/android/.test(ua)) return 'android';
      if (/iphone|ipad|ipod/.test(ua)) return 'ios';
      if (/mac/.test(ua)) return 'mac';
      if (/win/.test(ua)) return 'win';
      if (/linux|x11|cros/.test(ua)) return 'linux';
      return 'other';
    }
    // pc-detect-os end
    const os = detectOs(ua);
    const names = { mac: 'macOS', win: 'Windows', linux: 'Linux', android: 'Android (Termux)', ios: 'iPhone/iPad', other: 'неизвестная система' };
    const MAC_STEPS = ['Нажми «Скачать установщик» — файл сохранится в «Загрузки».', 'Открой его <b>правой кнопкой → «Открыть»</b> (один раз, из-за карантина macOS), подтверди «Открыть».', 'В окне Терминала дождись установки и подтверди вход в аккаунт Claude в браузере.'];
    const extra = document.createElement('div'); extra.id = 'pc-access-extra'; steps.append(extra);
    const list = steps.querySelector('ol');
    const others = document.createElement('div'); others.id = 'pc-access-others'; others.className = 'chat-nav-hint'; info.after(others);
    let st = {};
    const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    function showSteps(p) {
      if (os !== 'mac') list.innerHTML = (p.steps || []).map(t => `<li>${t.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])}</li>`).join('');
      else list.innerHTML = MAC_STEPS.map(t => `<li>${t}</li>`).join('');
      extra.textContent = '';
      if (p.note) { const n = document.createElement('p'); n.className = 'chat-nav-hint'; n.textContent = p.note; extra.append(n); }
      if (p.command) {
        const cmd = `curl -fsSL ${location.origin}/api/pc-access/android-install.sh -o noa.sh && NOA_BASE=${location.origin} bash noa.sh`;
        link.hidden = true;
        const b = document.createElement('button'); b.type = 'button'; b.textContent = '📋 Скопировать команду для Termux';
        b.addEventListener('click', async () => { try { await navigator.clipboard.writeText(cmd); b.textContent = '✅ Скопировано — вставь в Termux'; } catch { b.textContent = cmd; } });
        extra.append(b);
      } else if (p.file) { link.hidden = false; link.href = `/api/pc-access/${p.file}`; } else { link.hidden = false; link.href = `/api/pc-access/${os}/installer.command`; }
    }
    function revokeUi(p, key) {
      const wrap = document.createElement('p');
      const b = document.createElement('button'); b.type = 'button'; b.textContent = '⛔ Отключить доступ';
      b.addEventListener('click', async () => {
        if (!confirm('Снять отметку «подключён» на панели? Чтобы удалить Claude Code и скиллы с самого устройства, скачай деинсталлятор или выполни команду из шага ниже.')) return;
        await post('/api/pc-access/revoke', { os: key }).catch(() => {});
        toggle.checked = false; refresh();
      });
      wrap.append(b);
      if (p.uninstall && !p.command) { const a = document.createElement('a'); a.href = `/api/pc-access/${p.uninstall}`; a.download = ''; a.textContent = ' ⬇ Скачать деинсталлятор'; wrap.append(a); }
      else if (p.command) { const t = document.createElement('span'); t.className = 'chat-nav-hint'; t.textContent = ` Удаление с устройства: curl -fsSL ${location.origin}/api/pc-access/${p.uninstall} -o u.sh && NOA_BASE=${location.origin} bash u.sh`; wrap.append(t); }
      return wrap;
    }
    async function refresh() {
      try { st = (await (await fetch('/api/pc-access/status')).json()).platforms || {}; } catch {}
      const p = st[os];
      const conn = p?.connected;
      others.textContent = Object.entries(st).filter(([k, v]) => v.connected && k !== os).map(([k, v]) => `✅ ${names[k] || k}: подключён (${new Date(v.connected.at).toLocaleString('ru', { timeZone: globalThis.NOA_TZ })})`).join('\n');
      others.style.whiteSpace = 'pre-line';
      toggle.disabled = !p?.ready;
      if (!p?.ready) {
        toggle.checked = false; steps.hidden = true;
        info.textContent = os === 'ios' ? 'Обнаружены iPhone/iPad: доступ к ним невозможен. Открой панель на компьютере (Mac, Windows, Linux) или на Android.' : `Обнаружена система: ${names[os]}. Поддерживаются Mac, Windows, Linux и Android.`;
        return;
      }
      showSteps(p);
      document.querySelector('#pc-access-revoke')?.remove();
      if (conn) { toggle.checked = true; steps.hidden = true; info.textContent = `✅ Компьютер подключён (${names[os]}, ${new Date(conn.at).toLocaleString('ru', { timeZone: globalThis.NOA_TZ })}).`; const r = revokeUi(p, os); r.id = 'pc-access-revoke'; info.after(r); }
      else { steps.hidden = !toggle.checked; info.textContent = `Обнаружен ${names[os]}. Каждое действие агента подтверждает сам Claude Code.`; }
    }
    toggle.addEventListener('change', () => { steps.hidden = !toggle.checked; });
    document.querySelector('#studio-tab, [data-view="studio"]')?.addEventListener('click', refresh);
    refresh(); setInterval(() => { if (!steps.hidden && !document.hidden) refresh(); }, 5000);
  })();
  drawerBackdrop.addEventListener('click', () => toggleDrawer(false));
  document.querySelector('#chat-drawer-close').addEventListener('click', () => toggleDrawer(false));
  // #83-redo: Escape с закрытой шторкой раньше делал настоящее закрытие (минуя collapseChat),
  // и FAB не появлялся — в отличие от кнопки ✕. Теперь Escape ведёт себя как ✕: сворачивает в FAB.
  dialog.addEventListener('cancel', event => {
    if (!drawer.hidden) { event.preventDefault(); toggleDrawer(false); return; }
    event.preventDefault();
    collapseChat();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !drawer.hidden && !dialog.open) toggleDrawer(false); });
  let navPadCache = null;
  function navPad() {
    if (navPadCache !== null) return navPadCache;
    const forced = Number(localStorage.getItem('noa-nav-pad'));
    if (localStorage.getItem('noa-nav-pad') !== null && Number.isFinite(forced)) return (navPadCache = Math.max(0, Math.min(120, forced)));
    const android = /Android/i.test(navigator.userAgent);
    const installed = ['standalone', 'fullscreen', 'minimal-ui'].some(m => matchMedia(`(display-mode: ${m})`).matches);
    let inset = 0;
    try { const probe = document.createElement('div'); probe.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:0;padding-bottom:env(safe-area-inset-bottom);visibility:hidden'; document.body.append(probe); inset = probe.offsetHeight; probe.remove(); } catch (_) {}
    return (navPadCache = android && installed && inset < 4 ? 48 : 0);
  }
  function applyPhoneClass() {
    // screen.width/height stay fixed across rotation, unlike innerWidth, so a phone in
    // landscape still gets the fullscreen chat layout instead of falling back to the windowed one.
    const shortSide = Math.min(window.screen?.width || 0, window.screen?.height || 0);
    document.documentElement.classList.toggle('chat-phone', shortSide > 0 && shortSide <= 600);
  }
  function fitViewport() {
    applyPhoneClass();
    const viewport = window.visualViewport;
    if (!viewport) return;
    // Never let the dialog be taller than the layout viewport or sit below it (stale offsetTop after the keyboard closes, WebView quirks).
    const layoutH = window.innerHeight || viewport.height;
    const zoomed = Math.abs((viewport.scale || 1) - 1) > 0.01;
    // Android PWA/fullscreen (3-button nav): the layout viewport can extend under the opaque system nav bar while env(safe-area-inset-bottom) reads 0,
    // so the composer is clipped. Reserve the bar height ourselves; localStorage 'noa-nav-pad' (px, 0 = off) overrides the default.
    let height = (zoomed ? layoutH : Math.min(viewport.height, layoutH)) - navPad();
    let top = zoomed ? 0 : Math.max(0, Math.min(viewport.offsetTop, layoutH - height));
    // Keep the top bar (modules, agent orbs) visible and tappable above the open chat; a tap there folds the chat into its avatar icon.
    // Skipped while the on-screen keyboard is up (viewport much shorter than the layout) so the composer keeps its room.
    const bar = document.querySelector('header.topbar')?.getBoundingClientRect();
    const barH = !zoomed && bar && viewport.height > layoutH * 0.75 ? Math.max(0, Math.min(Math.round(bar.bottom), 160)) : 0;
    dialog.style.setProperty('--chat-bar', `${barH}px`);
    if (barH > top) { height -= barH - top; top = barH; }
    dialog.style.setProperty('--chat-vh', `${height}px`);
    dialog.style.setProperty('--chat-top', `${top}px`);
    dialog.style.setProperty('--chat-left', `${zoomed ? 0 : viewport.offsetLeft}px`);
    dialog.style.setProperty('--chat-vw', `${zoomed ? window.innerWidth : viewport.width}px`);
  }
  window.visualViewport?.addEventListener('resize', fitViewport);
  window.visualViewport?.addEventListener('scroll', fitViewport);
  window.addEventListener('resize', fitViewport); window.addEventListener('orientationchange', fitViewport); window.addEventListener('scroll', () => { if (dialog.open) fitViewport(); }, { passive: true });
  window.addEventListener('pageshow', fitViewport); document.addEventListener('visibilitychange', fitViewport);
  // 12.12 P0 (разработчик): скрытая вкладка 10с-цикл/prefetch пропускает (if document.hidden return); при возврате — немедленный refresh с джиттером 0–600мс против стада флота.
  document.addEventListener('visibilitychange', () => { if (document.hidden || !dialog.open) return; setTimeout(() => { if (document.hidden || !dialog.open) return; if (activeRoom) { refreshRoom(); refreshActivity(); } else { refresh(); refreshSessions(); refreshActivity(); } refreshAgentQuestions(); refreshRooms(); }, Math.random() * 600); });
  dialog.addEventListener('focusout', () => setTimeout(fitViewport, 120));
  setInterval(() => { if (dialog.open) fitViewport(); }, 500);
  fitViewport();
  const topTabs = document.querySelector('#chat-top-tabs');
  const roomView = document.querySelector('#chat-room-view');
  const roomMessages = document.querySelector('#room-messages');
  const roomListNode = document.querySelector('#chat-room-list');
  let roomList = [], roomsLoaded = false, activeRoom = '', roomLoading = false, roomSending = false, roomRefreshQueued = false, roomSwiping = false, roomRenderPending = null;
  // A torn-off chat window (?chat-window=id) keeps its own tab list, so it does not rewrite the main window's tabs.
  const openTabsKey = document.documentElement.classList.contains('chat-solo') ? 'noa-chat-open-tabs-solo-v1' : 'noa-chat-open-tabs-v1';
  let openTabIds = [];
  try { const stored = JSON.parse(localStorage.getItem(openTabsKey)); if (Array.isArray(stored)) openTabIds = stored.filter(id => typeof id === 'string').slice(0, 30); } catch {}
  function saveOpenTabs() { try { localStorage.setItem(openTabsKey, JSON.stringify(openTabIds)); } catch {} }
  // owner, 7 Oct 2026: every tab except the coordinator's can be closed, pinned rooms too; a closed pinned room stays closed until opened again.
  const closedPinnedKey = `${openTabsKey}-closed-pinned`;
  let closedPinned = new Set();
  try { const stored = JSON.parse(localStorage.getItem(closedPinnedKey)); if (Array.isArray(stored)) closedPinned = new Set(stored.filter(id => typeof id === 'string').slice(0, 30)); } catch {}
  function saveClosedPinned() { try { localStorage.setItem(closedPinnedKey, JSON.stringify([...closedPinned])); } catch {} }
  // owner, 7 Oct 2026: pin on the left of every tab (agents too), close on the right; the coordinator's tab has neither — always in place.
  // Rooms keep their shared server pin; agent pins live in this browser.
  const pinnedTabsKey = `${openTabsKey}-pinned`;
  let pinnedTabs = new Set();
  try { const stored = JSON.parse(localStorage.getItem(pinnedTabsKey)); if (Array.isArray(stored)) pinnedTabs = new Set(stored.filter(id => typeof id === 'string').slice(0, 30)); } catch {}
  function savePinnedTabs() { try { localStorage.setItem(pinnedTabsKey, JSON.stringify([...pinnedTabs])); } catch {} }
  const tabUnreadKey = 'noa-chat-tab-unread-v1';
  let tabUnread = {};
  try { const stored = JSON.parse(localStorage.getItem(tabUnreadKey)); if (stored && typeof stored === 'object') for (const [id, count] of Object.entries(stored)) if (Number.isInteger(count) && count > 0) tabUnread[id] = Math.min(count, 99); } catch {}
  function saveTabUnread() { try { localStorage.setItem(tabUnreadKey, JSON.stringify(tabUnread)); } catch {} }
  const agentList = document.querySelector('#chat-agent-list');
  let sessionListSignature = '';
  const agentSearchInput = document.querySelector('#chat-agent-search');
  const agentSearchClear = document.querySelector('#chat-agent-search-clear');
  const agentSearchEmpty = document.querySelector('#chat-agent-search-empty');
  function applyAgentSearchFilter() {
    const query = (agentSearchInput?.value || '').trim().toLocaleLowerCase();
    if (agentSearchClear) agentSearchClear.hidden = !query;
    let anyVisible = false;
    agentList.querySelectorAll('.agent-zone-header').forEach(zoneHeader => {
      const zoneList = zoneHeader.querySelector('.agent-zone-list');
      let zoneHasVisible = false;
      Array.from(zoneList?.children || []).forEach(agentItem => {
        const name = agentItem.dataset.searchName || '';
        const match = !query || name.includes(query);
        agentItem.hidden = !match;
        if (match) zoneHasVisible = true;
      });
      zoneHeader.hidden = !zoneHasVisible;
      if (zoneHasVisible) anyVisible = true;
    });
    if (agentSearchEmpty) agentSearchEmpty.hidden = anyVisible || !query;
  }
  if (agentSearchInput) {
    agentSearchInput.addEventListener('input', applyAgentSearchFilter);
    agentSearchInput.addEventListener('keydown', e => { if (e.key === 'Escape' && agentSearchInput.value) { agentSearchInput.value = ''; applyAgentSearchFilter(); e.stopPropagation(); } });
  }
  if (agentSearchClear) agentSearchClear.addEventListener('click', () => { agentSearchInput.value = ''; applyAgentSearchFilter(); agentSearchInput.focus(); });
  const headerIcon = document.querySelector('#chat-header-icon');
  const headerIconInput = headerIcon.querySelector('input');
  headerIconInput.addEventListener('change', () => { const file = headerIconInput.files?.[0]; headerIconInput.value = ''; saveIcon(file, activeSession); });
  function iconImage(id, className = '') {
    const image = document.createElement('img'); image.alt = ''; image.className = className;
    const fallback = () => { const symbol = document.createElement('span'); symbol.setAttribute('aria-hidden', 'true'); symbol.textContent = '🤖'; image.replaceWith(symbol); };
    image.addEventListener('error', fallback, { once: true });
    iconSource(id).then(url => { image.src = url; }, fallback);
    return image;
  }
  function renderHeaderIcon() {
    const session = sessionData.find(item => item.id === activeSession);
    headerIcon.hidden = !session || session.kind === 'chat';
    headerIcon.title = session ? `Выбрать иконку: ${session.title}` : 'Выбрать иконку агента';
    headerIconInput.setAttribute('aria-label', headerIcon.title);
    const iconKey = session && session.kind !== 'chat' ? session.icon_id || 'none' : 'hidden';
    if (headerIcon.dataset.icon === iconKey && headerIcon.querySelector('img, span')) return; // unchanged: keep the element
    headerIcon.dataset.icon = iconKey;
    headerIcon.querySelector('img, span')?.remove();
    if (session?.icon_id) {
      headerIcon.prepend(iconImage(session.icon_id));
    } else {
      const symbol = document.createElement('span'); symbol.setAttribute('aria-hidden', 'true'); symbol.textContent = '🤖'; headerIcon.prepend(symbol);
    }
  }
  // владелец 03.11: FAB показывает аватарку ТЕКУЩЕГО чата — открытой комнаты (🏠) или агента (его icon_id);
  // до загрузки списка сессий (после перезагрузки страницы) — сохранённые в FAB_STATE_KEY icon/title.
  function fabTarget() {
    if (activeRoom) {
      const room = roomList.find(item => item.id === activeRoom);
      return { icon: '', emoji: '🏠', title: room?.title || fabState().title || 'комнаты' };
    }
    const session = sessionData.find(item => item.id === activeSession) || sessionData.find(item => item.id === mainId);
    if (!session) { const saved = fabState(); return { icon: saved.icon || '', emoji: saved.emoji || '🤖', title: saved.title || mainTitle || 'агента' }; }
    return { icon: session.icon_id || '', emoji: '🤖', title: session.title || mainTitle || 'агента' };
  }
  function renderFabAvatar(target = fabTarget()) {
    if (!fab || !fabAvatar) return;
    const label = `Развернуть чат ${target.title}`;
    fab.setAttribute('aria-label', label);
    fab.title = label;
    const iconKey = target.icon || `emoji:${target.emoji}`;
    if (fabAvatar.dataset.icon === iconKey && fabAvatar.querySelector('img, span')) return;
    fabAvatar.dataset.icon = iconKey;
    fabAvatar.querySelector('img, span')?.remove();
    if (target.icon) {
      fabAvatar.append(iconImage(target.icon));
    } else {
      const symbol = document.createElement('span'); symbol.setAttribute('aria-hidden', 'true'); symbol.textContent = target.emoji; fabAvatar.append(symbol);
    }
  }
  let iconUpdating = false;
  async function saveIcon(file, target) {
    if (!file || !target || iconUpdating) return;
    if (file.size > 1024 * 1024 || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) { sessionStatus.textContent = 'Иконка: PNG, JPEG, GIF или WebP, не больше 1 МБ.'; return; }
    iconUpdating = true; headerIconInput.disabled = true; sessionStatus.textContent = 'Сохраняю иконку…';
    try {
      const uploaded = await fetch('/api/chat/files', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-File-Type': file.type }, body: file });
      const uploadedData = await uploaded.json(); if (!uploaded.ok) throw new Error(uploadedData.error);
      const response = await fetch('/api/chat/agents/icon', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: target, file_id: uploadedData.file.id }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      chatEpoch++; renderSessions({ ...data, main_id: mainId, main_title: mainTitle }); sessionStatus.textContent = 'Иконка сохранена.';
    } catch (error) { sessionStatus.textContent = error.message || 'Не удалось сохранить иконку.'; }
    finally { iconUpdating = false; headerIconInput.disabled = false; }
  }
  const sessionStatus = document.querySelector('#chat-session-status');
  const sessionContext = document.querySelector('#chat-session-context');
  const activityLabel = document.querySelector('#chat-activity');
  // Header: collapsed by default (name + activity in one line); a tap on it shows the details (session, model), a second
  // tap hides them; remembered on this device (as in the app 0.8.2).
  {
    const header = document.querySelector('.chat-header'), details = header?.querySelector('#chat-title')?.parentElement;
    if (header && details) {
      details.classList.add('chat-head-text'); details.setAttribute('role', 'button'); details.tabIndex = 0;
      const apply = open => { header.classList.toggle('expanded', open); details.setAttribute('aria-expanded', String(open)); details.title = open ? 'Свернуть подробности' : 'Показать подробности (модель, сессия)'; };
      // На телефоне шапку всегда открываем свёрнутой (экономим вертикаль; тап разворачивает на эту сессию). На десктопе помним выбор устройства.
      const isPhone = !!(window.matchMedia && window.matchMedia('(max-width:600px)').matches);
      let open = false; try { open = !isPhone && localStorage.getItem('noa-chat-header') === 'open'; } catch {}
      apply(open);
      const toggle = () => { open = !open; apply(open); try { localStorage.setItem('noa-chat-header', open ? 'open' : 'closed'); } catch {} };
      details.addEventListener('click', toggle);
      details.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } });
    }
  }
  let sessionData = [], agentActivities = {}, agentHealth = {}, agentSleep = [], agentNight = {}, mainTitle = 'Главный агент', mainAgentIds = [];
  let agentQuestions = {};
  function activeAssistantName() {
    const session = sessionData.find(item => item.id === activeSession);
    return session?.kind === 'chat' ? 'Ассистент' : session?.main ? mainTitle : session?.title || mainTitle;
  }
  function updateChatLabels() {
    const name = activeAssistantName();
    document.querySelector('#chat-title').textContent = name;
    form.querySelector('label[for="chat-input"]').textContent = `Сообщение: ${name}`;
    input.placeholder = `Написать: ${name}`;
    list.querySelectorAll('.chat-message.assistant .chat-role').forEach(label => { label.textContent = `${name}:`; });
  }
  const DEFAULT_PROJECT = 'default';
  const currentProject = () => localStorage.getItem('selectedProject') || DEFAULT_PROJECT;
  // #25.1: server already filters /api/chat/sessions by ?project= (server.mjs); this keeps the client in sync.
  const sessionsUrl = () => `/api/chat/sessions?project=${encodeURIComponent(currentProject())}`;
  window.noaSessionsUrl = sessionsUrl;
  window.noaCurrentProject = currentProject;
  // Решение владельца 29.10.2026: список шторки больше не фильтруется по выбранному проекту (агенты
  // пропадали при переключении отдела) — всегда запрашиваем всех и группируем по item.project на клиенте.
  // sessionsUrl()/window.noaSessionsUrl остаются нетронутыми — от них зависит карта сети (agents.js).
  const drawerSessionsUrl = () => '/api/chat/sessions?project=all';
  // P1 2026-10-26: a selected project/department with no agents attached must never blank the whole map/sessions list — fall back to 'default'.
  function noaResetProjectIfEmpty(data) {
    if (currentProject() !== DEFAULT_PROJECT && (!data || !Array.isArray(data.sessions) || !data.sessions.length)) {
      localStorage.setItem('selectedProject', DEFAULT_PROJECT);
      return true;
    }
    return false;
  }
  window.noaResetProjectIfEmpty = noaResetProjectIfEmpty;
  // T045: the head agent of the selected project (server flag project_main) shows in the header; the default project keeps the main agent.
  const projectHead = () => { const project = currentProject(); return sessionData.find(item => item.project_main && item.project === project) || null; };
  function applyMainTitle(title) {
    mainTitle = title || 'Главный агент';
    const headTitle = projectHead()?.title || mainTitle;
    open.textContent = headTitle;
    document.querySelector('#chat-drawer-title').textContent = headTitle;
    updateChatLabels();
    showSessionContext();
    const mainTab = topTabs.querySelector(`[data-id="${CSS.escape(mainId)}"] .chat-tab-label`);
    if (mainTab) mainTab.textContent = mainTitle;
    renderFabAvatar();
  }
  function showSessionContext() {
    const session = sessionData.find(item => item.id === activeSession);
    const kind = session?.kind || 'agent';
    sessionContext.textContent = !session ? '' : (kind === 'chat' ? `💬 Чат · ${session.title}` : session.parent_id ? `🤖 Подагент · ${session.title} · Родитель: ${session.parent_title || session.parent_id}` : `🤖 ${session.title}`) + (session.engine === 'claude' ? ' · Claude Code' : '');
    sessionContext.title = session?.parent_id ? `Родительская сессия: ${session.parent_id}` : activeSession;
  }
  const stopButton = document.createElement('button'); stopButton.type = 'button'; stopButton.id = 'chat-stop'; stopButton.textContent = '■ Остановить'; stopButton.hidden = true;
  stopButton.title = 'Остановить текущий ответ этого агента'; stopButton.setAttribute('aria-label', stopButton.title);
  activityLabel.after(stopButton);
  const activeEngine = () => sessionData.find(item => item.id === activeSession)?.engine;
  stopButton.addEventListener('click', async () => {
    const session = activeSession; stopButton.disabled = true;
    try {
      const response = await fetch('/api/chat/agents/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: session }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Не удалось остановить ответ.');
      if (session === activeSession) note('Ответ остановлен.');
    } catch (error) { if (session === activeSession) note(error.message || 'Не удалось остановить ответ.', true); }
    finally { stopButton.disabled = false; refresh(); }
  });
  function showActivity(activity) {
    stopButton.hidden = activity !== 'running';
    activityLabel.dataset.state = activity;
    const detail = streamStatus && Date.now() - streamStatus.at < 30000 && streamSession === activeSession && activity !== 'approval' && activity !== 'loading' ? streamStatus : null;
    activityLabel.textContent = detail?.state === 'running' ? `● ${detail.label}${detail.detail ? ' · ' + detail.detail : ''}` : detail?.state === 'error' ? '✕ Ошибка выполнения' : ({ running: '● Работает…', approval: '◷ Ждёт вашего разрешения', queued: '◷ Сообщение в очереди', idle: '○ Свободен', unknown: 'Статус работы недоступен', loading: 'Проверяю статус…' })[activity] || 'Статус работы недоступен';
    activityLabel.title = 'Активность выбранного агента.';
  }
  let activeSession = '', sessionsLoading = false, creatingSession = false;
  const newSubagent = document.querySelector('#chat-new-subagent');
  const subagentForm = document.querySelector('#chat-subagent-form');
  const subagentParent = document.querySelector('#chat-subagent-parent');
  const subagentName = document.querySelector('#chat-subagent-name');
  const subagentStatus = document.querySelector('#chat-subagent-status');
  let subagentParentSignature = '';
  function updateSubagentParents() {
    const parents = sessionData.filter(item => item.isAgentMain && item.app_managed);
    const signature = JSON.stringify(parents.map(item => [item.id, item.title]));
    if (signature !== subagentParentSignature) {
      subagentParentSignature = signature;
      const previous = subagentParent.value;
      subagentParent.replaceChildren(...parents.map(item => {
        const option = document.createElement('option'); option.value = item.id; option.textContent = item.title; return option;
      }));
      const candidate = sessionData.find(item => item.id === activeSession);
      const preferred = candidate?.kind === 'subagent' ? candidate.parent_id : candidate?.id;
      subagentParent.value = parents.some(item => item.id === previous) ? previous : parents.some(item => item.id === preferred) ? preferred : parents[0]?.id || '';
    }
    newSubagent.disabled = !parents.length || creatingSession;
    newSubagent.title = parents.length ? '' : 'Сначала создайте агента с собственной папкой';
  }
  newSubagent.addEventListener('click', () => {
    if (newSubagent.disabled) return;
    updateSubagentParents(); subagentForm.hidden = false; subagentStatus.textContent = ''; subagentName.focus();
  });
  document.querySelector('#chat-subagent-cancel').addEventListener('click', () => { if (!creatingSession) subagentForm.hidden = true; });
  subagentForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (creatingSession || sending || uploading || switching || deletingSession || !subagentParent.value) return;
    const title = subagentName.value.trim(); if (!title) { subagentName.focus(); return; }
    const parent_id = subagentParent.value;
    creatingSession = true; newSubagent.disabled = true; subagentForm.querySelector('button[type=submit]').disabled = true;
    subagentStatus.textContent = 'Создаю подагента…';
    try {
      const response = await fetch('/api/chat/agents/subagents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parent_id, title }) });
      const data = await response.json().catch(() => ({}));
      if (response.status === 405 || response.status === 404 && !data.error) throw new Error('Создание подагентов пока не подключено на сервере. Нужен POST /api/chat/agents/subagents.');
      if (!response.ok) throw new Error(data.error || 'Не удалось создать подагента.');
      if (!data.session?.id || !Array.isArray(data.sessions)) throw new Error('Сервер не подтвердил создание. Проверьте список перед повтором.');
      chatEpoch++; creatingSession = false; expandedAgents.add(parent_id);
      renderSessions({ ...data, main_id: data.main_id || mainId, main_title: data.main_title || mainTitle });
      changeSession(data.session.id); showDrawerView('agents'); toggleDrawer(true);
      subagentForm.hidden = true; subagentName.value = ''; sessionStatus.textContent = 'Подагент создан.';
    } catch (error) { subagentStatus.textContent = error.message || 'Не удалось создать подагента.'; }
    finally { creatingSession = false; subagentForm.querySelector('button[type=submit]').disabled = false; updateSubagentParents(); }
  });
  const drafts = new Map();
  const chatEndpoint = route => route + (activeSession ? `?session_id=${encodeURIComponent(activeSession)}` : '');
  const deletionErrors = new Map();
  const agentNameDialog = document.createElement('dialog'); agentNameDialog.className = 'chat-delete-dialog';
  const agentNameForm = document.createElement('form'); agentNameForm.method = 'dialog';
  const agentNameHeading = document.createElement('h3'); agentNameHeading.textContent = 'Имя агента';
  const agentNameInput = document.createElement('input'); agentNameInput.type = 'text'; agentNameInput.maxLength = 100; agentNameInput.required = true; agentNameInput.setAttribute('aria-label', 'Новое имя агента');
  const agentNameSave = document.createElement('button'); agentNameSave.type = 'submit'; agentNameSave.textContent = 'Сохранить';
  const agentNameCancel = document.createElement('button'); agentNameCancel.type = 'button'; agentNameCancel.textContent = 'Отмена';
  const agentNameFeedback = document.createElement('p'); agentNameFeedback.setAttribute('role', 'alert');
  agentNameForm.append(agentNameHeading, agentNameInput, agentNameSave, agentNameCancel, agentNameFeedback); agentNameDialog.append(agentNameForm); document.body.append(agentNameDialog);
  let agentNameTarget, renamingAgent = false;
  agentNameCancel.addEventListener('click', () => { if (!renamingAgent) agentNameDialog.close(); });
  agentNameDialog.addEventListener('cancel', event => { if (renamingAgent) event.preventDefault(); });
  agentNameForm.addEventListener('submit', async event => {
    event.preventDefault(); if (renamingAgent || !agentNameTarget) return;
    renamingAgent = true; agentNameSave.disabled = true; agentNameCancel.disabled = true; agentNameFeedback.textContent = 'Сохраняю…';
    try {
      const response = await fetch('/api/chat/agents/name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: agentNameTarget, title: agentNameInput.value.trim() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      chatEpoch++; renderSessions({ ...data, main_id: mainId, main_title: mainTitle });
      agentNameDialog.close();
    } catch (error) { agentNameFeedback.textContent = error.message || 'Не удалось изменить имя.'; }
    finally { renamingAgent = false; agentNameSave.disabled = false; agentNameCancel.disabled = false; }
  });
  const settingsDialog = document.createElement('dialog'); settingsDialog.id = 'agent-settings-dialog'; settingsDialog.className = 'chat-delete-dialog agent-settings-dialog'; settingsDialog.setAttribute('aria-labelledby', 'agent-settings-heading');
  const settingsForm = document.createElement('form'); settingsForm.method = 'dialog';
  const settingsHeading = document.createElement('h3'); settingsHeading.id = 'agent-settings-heading'; settingsHeading.textContent = 'Настройки агента';
  const settingsSubject = document.createElement('p'); settingsSubject.className = 'agent-settings-subject';
  const settingsField = (text, control) => { const label = document.createElement('label'); label.append(document.createTextNode(text), control); return label; };
  const settingsName = document.createElement('input'); settingsName.type = 'text'; settingsName.required = true; settingsName.maxLength = 100; settingsName.id = 'agent-settings-name';
  const settingsInstructions = document.createElement('textarea'); settingsInstructions.rows = 6; settingsInstructions.maxLength = 8000; settingsInstructions.id = 'agent-settings-instructions'; settingsInstructions.placeholder = 'Например: отвечай кратко, проверяй факты.';
  const settingsInstructionsNote = document.createElement('p'); settingsInstructionsNote.className = 'agent-settings-note';
  const engineSet = document.createElement('fieldset'); const engineLegend = document.createElement('legend'); engineLegend.textContent = 'Движок'; engineSet.append(engineLegend);
  const engineInputs = {};
  for (const [value, text] of [['opencode', 'OpenCode'], ['claude', 'Claude Code (подписка)']]) {
    const label = document.createElement('label'); const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'agent-settings-engine'; radio.value = value;
    radio.addEventListener('change', updateSettingsEngine); engineInputs[value] = radio; label.append(radio, document.createTextNode(' ' + text)); engineSet.append(label);
  }
  const settingsEngineNote = document.createElement('p'); settingsEngineNote.className = 'agent-settings-note'; engineSet.append(settingsEngineNote);
  const settingsModelBox = document.createElement('div'); settingsModelBox.className = 'agent-settings-model';
  const settingsModel = document.createElement('select'); settingsModel.id = 'agent-settings-model';
  const settingsVariant = document.createElement('select'); settingsVariant.id = 'agent-settings-variant';
  const settingsModelNote = document.createElement('p'); settingsModelNote.className = 'agent-settings-note';
  settingsModelBox.append(settingsField('Модель OpenCode', settingsModel), settingsField('Вариант', settingsVariant), settingsModelNote);
  const settingsFeedback = document.createElement('p'); settingsFeedback.setAttribute('role', 'alert');
  const settingsSave = document.createElement('button'); settingsSave.type = 'submit'; settingsSave.textContent = 'Сохранить';
  const settingsCancel = document.createElement('button'); settingsCancel.type = 'button'; settingsCancel.textContent = 'Отмена';
  const settingsTabs = document.createElement('div'); settingsTabs.className = 'agent-settings-tabs'; settingsTabs.setAttribute('role', 'tablist');
  const settingsTabButtons = {};
  for (const [key, text] of [['basic', 'Основное'], ['tools', 'Инструменты']]) {
    const tabButton = document.createElement('button'); tabButton.type = 'button'; tabButton.className = 'agent-settings-tab'; tabButton.textContent = text; tabButton.dataset.tab = key; tabButton.setAttribute('role', 'tab');
    tabButton.addEventListener('click', () => selectSettingsTab(key));
    settingsTabButtons[key] = tabButton; settingsTabs.append(tabButton);
  }
  const settingsBasicPanel = document.createElement('div'); settingsBasicPanel.className = 'agent-settings-panel'; settingsBasicPanel.dataset.panel = 'basic';
  settingsBasicPanel.append(settingsSubject, settingsField('Имя', settingsName), settingsField('Инструкции', settingsInstructions), settingsInstructionsNote, engineSet, settingsModelBox);
  const settingsToolsPanel = document.createElement('div'); settingsToolsPanel.className = 'agent-settings-panel'; settingsToolsPanel.dataset.panel = 'tools'; settingsToolsPanel.hidden = true;
  const settingsToolsList = document.createElement('div'); settingsToolsList.className = 'agent-settings-tools-list';
  const settingsToolsNote = document.createElement('p'); settingsToolsNote.className = 'agent-settings-note';
  settingsToolsPanel.append(settingsToolsNote, settingsToolsList);
  function selectSettingsTab(key) {
    for (const [tabKey, button] of Object.entries(settingsTabButtons)) { button.classList.toggle('active', tabKey === key); button.setAttribute('aria-selected', tabKey === key ? 'true' : 'false'); }
    settingsBasicPanel.hidden = key !== 'basic'; settingsToolsPanel.hidden = key !== 'tools';
    if (key === 'tools') loadAgentTools();
  }
  selectSettingsTab('basic');
  let settingsToolsLoad = 0, settingsToolsBusy = false;
  async function loadAgentTools() {
    const id = settingsTarget; if (!id) return;
    const load = ++settingsToolsLoad;
    settingsToolsNote.textContent = 'Загружаю инструменты…'; settingsToolsList.replaceChildren();
    try {
      const response = await fetch(`/api/agents/${encodeURIComponent(id)}/tools`);
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Инструменты недоступны.');
      if (load !== settingsToolsLoad || settingsTarget !== id) return;
      const tools = Array.isArray(data.tools) ? data.tools : [];
      if (!tools.length) { settingsToolsNote.textContent = 'Нет доступных инструментов.'; return; }
      settingsToolsNote.textContent = '';
      for (const tool of tools) {
        const row = document.createElement('label'); row.className = 'agent-settings-tool-row';
        const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = Boolean(tool.enabled);
        const text = document.createElement('span'); text.className = 'agent-settings-tool-text';
        const title = document.createElement('strong'); title.textContent = tool.title || tool.id;
        text.append(title);
        if (tool.description) { const desc = document.createElement('small'); desc.textContent = tool.description; text.append(document.createElement('br'), desc); }
        row.append(checkbox, text);
        // enforced:false — инструмент выдаёт платформа: галочка показывает фактическую выдачу и не переключается.
        if (tool.enforced === false) { checkbox.disabled = true; row.title = 'Выдаётся платформой; отключение пока не применяется.'; settingsToolsList.append(row); continue; }
        checkbox.addEventListener('change', async () => {
          if (settingsToolsBusy) return; settingsToolsBusy = true; checkbox.disabled = true;
          try {
            const r = await fetch(`/api/agents/${encodeURIComponent(id)}/tools`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool: tool.id, enabled: checkbox.checked }) });
            const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Не удалось сохранить.');
          } catch (error) { checkbox.checked = !checkbox.checked; settingsToolsNote.textContent = error.message || 'Не удалось сохранить.'; }
          finally { settingsToolsBusy = false; checkbox.disabled = false; }
        });
        settingsToolsList.append(row);
      }
    } catch (error) { if (load === settingsToolsLoad) settingsToolsNote.textContent = error.message || 'Не удалось загрузить инструменты.'; }
  }
  settingsForm.append(settingsHeading, settingsTabs, settingsBasicPanel, settingsToolsPanel, settingsFeedback, settingsSave, settingsCancel);
  settingsDialog.append(settingsForm); document.body.append(settingsDialog);
  let settingsTarget = '', settingsLoaded, settingsLoad = 0, settingsSaving = false;
  const settingsModelKey = model => model ? JSON.stringify([model.providerID, model.id, model.variant || '']) : '';
  function selectedSettingsEngine() { return engineInputs.claude.checked ? 'claude' : 'opencode'; }
  function settingsModelInfo() {
    const value = settingsModel.value ? JSON.parse(settingsModel.value) : null;
    return settingsLoaded?.opencode?.models?.find(item => item.id === value?.id && item.providerID === value?.providerID);
  }
  function renderSettingsVariants(preferred = '') {
    const model = settingsModelInfo();
    const automatic = document.createElement('option'); automatic.value = ''; automatic.textContent = 'По умолчанию';
    settingsVariant.replaceChildren(automatic, ...(model?.variants || []).map(variant => { const option = document.createElement('option'); option.value = variant.id; option.textContent = variant.name; return option; }));
    settingsVariant.value = [...settingsVariant.options].some(option => option.value === preferred) ? preferred : '';
    settingsVariant.disabled = settingsSaving || !model?.variants?.length;
  }
  settingsModel.addEventListener('change', () => { const current = settingsLoaded?.opencode?.current; const model = settingsModelInfo(); renderSettingsVariants(model && model.id === current?.id && model.providerID === current?.providerID ? current.variant : ''); });
  function renderSettingsModels() {
    const data = settingsLoaded?.opencode;
    settingsModel.replaceChildren();
    if (!data) { settingsModelNote.textContent = settingsLoaded?.opencode_error || 'Модели OpenCode не загружены.'; settingsModel.disabled = true; renderSettingsVariants(); return; }
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = data.current ? 'Выберите модель' : 'По умолчанию'; settingsModel.append(empty);
    for (const providerID of [...new Set(data.models.map(model => model.providerID))].sort()) {
      const group = document.createElement('optgroup'); group.label = providerName(providerID);
      for (const model of data.models.filter(item => item.providerID === providerID)) { const option = document.createElement('option'); option.value = JSON.stringify({ id: model.id, providerID: model.providerID }); option.textContent = model.name; group.append(option); }
      settingsModel.append(group);
    }
    const key = data.current ? JSON.stringify({ id: data.current.id, providerID: data.current.providerID }) : '';
    settingsModel.value = [...settingsModel.options].some(option => option.value === key) ? key : '';
    settingsModel.disabled = settingsSaving;
    renderSettingsVariants(data.current?.variant || '');
    settingsModelNote.textContent = 'Модель и вариант меняются только в сессии этого агента.';
  }
  function updateSettingsEngine() {
    const engine = selectedSettingsEngine();
    settingsModelBox.hidden = engine !== 'opencode';
    const account = settingsLoaded?.claude_account;
    const claudeState = !account ? 'Статус входа Claude Code проверяется…' : account.installed === false ? 'Claude Code не установлен на сервере.' : account.connected === true ? `Claude Code подключён${account.auth_method ? ` (${account.auth_method})` : ''}. Одновременно выполняется не более ${account.max_concurrent || 2} запросов Claude, остальные ждут в очереди.` : account.connected === false ? 'Claude Code на сервере не авторизован: выполните вход в терминале сервера.' : 'Статус входа Claude Code не подтверждён.';
    settingsEngineNote.textContent = engine === 'claude'
      ? `${claudeState} У агента своя постоянная Claude-сессия; работает в текстовом режиме без инструментов и вложений. История OpenCode сохраняется.`
      : 'OpenCode: инструменты, вложения и выбор модели. История Claude-сессии этого агента сохраняется.';
    settingsInstructionsNote.textContent = engine === 'claude' ? 'Инструкции передаются Claude Code с каждым ответом этого агента.'
      : ({
        main: 'Главный агент на OpenCode следует AGENTS.md проекта; эти инструкции сохраняются и применяются, когда выбран Claude Code.',
        no_folder: 'У этого агента нет собственной управляемой папки: для OpenCode инструкции сохраняются, но не применяются автоматически.',
        user_agents_md: 'В папке агента собственный AGENTS.md пользователя: сайт его не перезаписывает, для OpenCode инструкции не применяются автоматически.',
      })[settingsLoaded?.opencode_instructions] || 'Для OpenCode инструкции записываются в AGENTS.md папки этого агента.';
  }
  function setSettingsBusy(busy) {
    settingsSaving = busy;
    for (const control of [settingsName, settingsInstructions, settingsSave, ...Object.values(engineInputs)]) control.disabled = busy;
    settingsModel.disabled = busy || !settingsLoaded?.opencode; renderSettingsVariants(settingsVariant.value);
    settingsCancel.disabled = busy;
  }
  async function openAgentSettings(id) {
    if (settingsSaving) return;
    const session = sessionData.find(item => item.id === id);
    settingsTarget = id; settingsLoaded = undefined; const load = ++settingsLoad;
    settingsSubject.textContent = `${session?.main ? mainTitle : session?.title || 'Агент'} · ${id.slice(-6)}`;
    settingsName.value = session?.main ? mainTitle : session?.title || ''; settingsName.maxLength = session?.main ? 50 : 100;
    settingsInstructions.value = ''; engineInputs[session?.engine === 'claude' ? 'claude' : 'opencode'].checked = true;
    settingsFeedback.textContent = 'Загружаю настройки…'; setSettingsBusy(true); settingsSaving = false; settingsCancel.disabled = false; renderSettingsModels(); updateSettingsEngine();
    settingsToolsLoad++; settingsToolsList.replaceChildren(); settingsToolsNote.textContent = ''; selectSettingsTab('basic');
    settingsDialog.dataset.agentId = id;
    if (!settingsDialog.open) settingsDialog.showModal();
    try {
      const [response, account] = await Promise.all([
        fetch(`/api/chat/agents/settings?session_id=${encodeURIComponent(id)}`),
        fetch('/api/chat/claude/status').then(result => result.ok ? result.json() : null).catch(() => null),
      ]);
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Настройки недоступны.');
      if (load !== settingsLoad) return;
      settingsLoaded = { ...data.settings, claude_account: account };
      settingsName.value = data.settings.title; settingsInstructions.value = data.settings.instructions || '';
      engineInputs[data.settings.engine === 'claude' ? 'claude' : 'opencode'].checked = true;
      settingsFeedback.textContent = data.settings.claude?.busy ? 'У агента есть незавершённый запрос Claude Code: движок можно сменить после ответа или остановки.' : '';
      setSettingsBusy(false); renderSettingsModels(); updateSettingsEngine(); settingsName.focus();
    } catch (error) { if (load === settingsLoad) { settingsFeedback.textContent = error.message || 'Не удалось загрузить настройки.'; setSettingsBusy(false); settingsSave.disabled = true; } }
  }
  settingsCancel.addEventListener('click', () => { if (!settingsSaving) { settingsLoad++; settingsDialog.close(); } });
  settingsDialog.addEventListener('cancel', event => { if (settingsSaving) event.preventDefault(); else settingsLoad++; });
  settingsForm.addEventListener('submit', async event => {
    event.preventDefault(); if (settingsSaving || !settingsLoaded || !settingsTarget) return;
    const target = settingsTarget, loaded = settingsLoaded, changes = {};
    const title = settingsName.value.trim(); if (!title) { settingsFeedback.textContent = 'Укажите имя агента.'; settingsName.focus(); return; }
    if (title !== loaded.title) changes.title = title;
    if (settingsInstructions.value !== (loaded.instructions || '')) changes.instructions = settingsInstructions.value;
    const engine = selectedSettingsEngine(); if (engine !== loaded.engine) changes.engine = engine;
    if (engine === 'opencode' && loaded.opencode && settingsModel.value) {
      const model = { ...JSON.parse(settingsModel.value), ...(settingsVariant.value ? { variant: settingsVariant.value } : {}) };
      if (settingsModelKey(model) !== settingsModelKey(loaded.opencode.current)) changes.model = model;
    }
    if (!Object.keys(changes).length) { settingsDialog.close(); return; }
    setSettingsBusy(true); settingsFeedback.textContent = changes.engine === 'claude' ? 'Проверяю Claude Code и сохраняю…' : 'Сохраняю…';
    try {
      const response = await fetch('/api/chat/agents/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: target, ...changes }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Настройки не сохранены.');
      if (!Array.isArray(data.sessions)) throw new Error('Сервер не подтвердил настройки. Откройте их снова перед повтором.');
      chatEpoch++; renderSessions({ ...data, main_id: data.main_id || mainId, main_title: data.main_title || mainTitle });
      settingsSaving = false; settingsDialog.close();
      sessionStatus.textContent = `Настройки сохранены: ${data.session?.title || title}${data.session?.engine === 'claude' ? ' · Claude Code' : ' · OpenCode'}.`;
      if (target === activeSession) { signature = ''; modelSignature = ''; historyCache.delete(target); updateChatLabels(); showSessionContext(); refresh(); refreshModels(); refreshCapabilities(); startStream(); }
    } catch (error) { settingsFeedback.textContent = error.message || 'Настройки не сохранены.'; }
    finally { if (settingsDialog.open) setSettingsBusy(false); else settingsSaving = false; }
  });
  const deleteDialog = document.createElement('dialog'); deleteDialog.id = 'chat-delete-dialog'; deleteDialog.className = 'chat-delete-dialog';
  const deleteHeading = document.createElement('h3'); deleteHeading.textContent = 'Удалить сессию?';
  const deleteDescription = document.createElement('p');
  const deleteFeedback = document.createElement('p'); deleteFeedback.setAttribute('role', 'alert');
  const deleteConfirm = document.createElement('button'); deleteConfirm.type = 'button'; deleteConfirm.textContent = 'Подтвердить удаление';
  const deleteCancel = document.createElement('button'); deleteCancel.type = 'button'; deleteCancel.textContent = 'Отмена';
  deleteDialog.append(deleteHeading, deleteDescription, deleteFeedback, deleteConfirm, deleteCancel); document.body.append(deleteDialog);
  deleteDialog.setAttribute('aria-labelledby', 'chat-delete-heading'); deleteHeading.id = 'chat-delete-heading';
  let deleteTarget;
  deleteCancel.addEventListener('click', () => { if (!deletingSession) deleteDialog.close(); });
  deleteDialog.addEventListener('cancel', event => { if (deletingSession) event.preventDefault(); });
  function showDeletion(session) {
    if (deletingSession || sending || uploading || switching || creatingSession || permissionReplying) return;
    deleteTarget = { id: session.id, title: session.title };
    deleteDescription.textContent = session.app_managed
      ? `«${session.title}» (${session.id})\nСессия и её дочерние сессии будут удалены. Рабочая папка агента и все файлы в ней будут удалены без восстановления. Это действие нельзя отменить.`
      : `«${session.title}» (${session.id})\nСессия и её дочерние сессии будут удалены. Это действие нельзя отменить. Файлы outbox сохраняются на сервере.`;
    deleteFeedback.textContent = deletionErrors.get(session.id) || '';
    deleteDialog.showModal(); deleteCancel.focus();
  }
  deleteConfirm.addEventListener('click', async () => {
    if (!deleteTarget || deletingSession || sending || uploading || switching || creatingSession || permissionReplying) return;
    const target = deleteTarget;
    if (target.id === mainId) return;
    const before = [...sessionData];
    deletingSession = true; chatEpoch++; controller?.abort();
    deleteConfirm.disabled = true; deleteCancel.disabled = true; deleteFeedback.textContent = 'Удаляю…';
    try {
      // Таймаут + сверка списка: если ответ потерялся (обрыв связи), а сессия уже удалена — считаем удаление выполненным.
      const askList = async () => { const r = await fetch('/api/chat/sessions', { cache: 'no-store', signal: AbortSignal.timeout(15000) }); return r.ok ? r.json() : null; };
      let data;
      try {
        const response = await fetch(`/api/chat/sessions?session_id=${encodeURIComponent(target.id)}`, { method: 'DELETE', signal: AbortSignal.timeout(45000) });
        data = await response.json();
        if (response.status === 404) data = await askList();
        else if (!response.ok) throw new Error(data.error || `Удаление отклонено (HTTP ${response.status}).`);
      } catch (netError) {
        if (/^Удаление отклонено|^Достигнут|^Главного/.test(netError.message || '')) throw netError;
        deleteFeedback.textContent = 'Нет ответа, проверяю результат…';
        let list = null; try { list = await askList(); } catch {}
        if (list && Array.isArray(list.sessions) && !list.sessions.some(item => item.id === target.id)) data = list;
        else if (list) throw new Error('Не удалось удалить: сервер не ответил вовремя. Сессия сохранена — повторите.');
        else throw new Error('Нет связи с сервером — не удалось подтвердить удаление. Проверьте связь и обновите страницу: если агент уже удалён, он исчезнет из списка.');
      }
      if (!data || !data.sessions?.length) throw new Error('Не удалось получить список после удаления. Обновите страницу.');
      if (data.sessions.some(item => item.id === target.id)) throw new Error('Сессия ещё в списке — удаление не подтверждено. Повторите.');
      if (!Array.isArray(data.sessions) || !data.main_id) throw new Error('Сервер не подтвердил обновлённый список. Обновите страницу перед повтором.');
      const remaining = new Set(data.sessions.map(item => item.id));
      const removed = new Set(before.filter(item => !remaining.has(item.id)).map(item => item.id)); removed.add(target.id);
      // Also evict cached descendants if the polling snapshot was incomplete.
      let size;
      do { size = removed.size; for (const item of before) if (removed.has(item.parent_id)) removed.add(item.id); } while (removed.size !== size);
      for (const id of removed) {
        historyCache.delete(id); drafts.delete(id); deletionErrors.delete(id);
        pendingMessages.delete(id);
        try { localStorage.removeItem(cacheKey(id)); } catch {}
        window.noaChatCache?.remove(id);
      }
      const next = remaining.has(activeSession) ? activeSession : data.main_id;
      deletingSession = false;
      renderSessions(data);
      // Reset all per-session media/permissions/model state; never render the deleted session's outbox.
      changeSession(next, { restore: false, save: false });
      deleteDialog.close();
    } catch (error) {
      const message = error.message || 'Не удалось удалить. Сессия сохранена; повторите после проверки связи.';
      deletionErrors.set(target.id, message); deleteFeedback.textContent = message;
      document.querySelectorAll('[data-delete-error]').forEach(node => { if (node.dataset.deleteError === target.id) { node.textContent = message; node.hidden = false; } });
    } finally {
      deletingSession = false; deleteConfirm.disabled = false; deleteCancel.disabled = false;
    }
  });
  function sessionButton(session) {
    const item = document.createElement('li');
    const button = document.createElement('button'); button.type = 'button'; button.dataset.id = session.id;
    const dot = document.createElement('span'); dot.className = 'chat-dot'; dot.setAttribute('aria-hidden', 'true');
    const bell = document.createElement('span'); bell.className = 'chat-bell'; bell.textContent = '🔔'; bell.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span'); label.className = 'chat-item-title'; label.textContent = session.title;
    button.append(dot, bell);
    if (session.icon_id && session.kind !== 'chat') button.append(iconImage(session.icon_id, 'chat-agent-icon'));
    button.append(label);
    if (session.engine === 'claude') { const badge = document.createElement('span'); badge.className = 'chat-engine-badge'; badge.textContent = 'Claude'; badge.title = 'Движок: Claude Code'; button.append(badge); }
    if (session.kind === 'agent' || session.isAgentMain || session.kind === 'subagent') { button.classList.add(session.kind === 'subagent' ? 'subagent' : 'agent'); const running = Boolean(agentActivities[session.id]); dot.dataset.running = running ? 'true' : 'false'; button.title = running ? 'Агент сейчас работает' : 'Агент сейчас не работает'; }
    else { dot.dataset.running = 'none'; button.title = 'Обычный чат: вопрос — ответ'; }
    if (session.id === activeSession) { button.classList.add('active'); button.setAttribute('aria-current', 'true'); }
    if (deletingSession || sending || uploading || switching || creatingSession || permissionReplying) button.disabled = true;
    button.addEventListener('click', async () => { if (!dialog.open) { activeSession = session.id; await openChat(); } changeSession(session.id); });
    item.append(button);
    if (session.main || ['agent', 'subagent'].includes(session.kind)) {
      // Settings of exactly this agent: name, instructions, engine and OpenCode model.
      const gear = document.createElement('button'); gear.type = 'button'; gear.className = 'chat-icon-edit chat-agent-settings-open'; gear.textContent = '⚙';
      gear.title = `Настройки агента: ${session.title}`; gear.setAttribute('aria-label', gear.title); gear.dataset.settingsFor = session.id;
      gear.addEventListener('click', event => { event.stopPropagation(); openAgentSettings(session.id); });
      item.append(gear);
    }
    if (!session.main && ['agent', 'subagent'].includes(session.kind)) {
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'chat-icon-edit'; edit.textContent = '✎'; edit.title = `Изменить имя: ${session.title}`; edit.setAttribute('aria-label', edit.title);
      edit.addEventListener('click', () => { if (renamingAgent) return; agentNameTarget = session.id; agentNameInput.value = session.title; agentNameFeedback.textContent = ''; agentNameDialog.showModal(); agentNameInput.focus(); agentNameInput.select(); });
      item.append(edit);
    }
    if (session.kind === 'agent' || session.kind === 'subagent') {
      const iconEdit = document.createElement('label'); iconEdit.className = 'chat-icon-edit chat-icon-picker'; iconEdit.title = `Выбрать иконку: ${session.title}`; iconEdit.textContent = '🖼';
      const picker = document.createElement('input'); picker.type = 'file'; picker.accept = 'image/png,image/jpeg,image/gif,image/webp'; picker.setAttribute('aria-label', iconEdit.title);
      picker.addEventListener('change', () => { const file = picker.files?.[0]; picker.value = ''; saveIcon(file, session.id); });
      iconEdit.append(picker);
      item.append(iconEdit);
    }
    if (!session.main) {
      const del = document.createElement('button'); del.type = 'button'; del.className = 'chat-delete'; del.textContent = '×'; del.title = 'Удалить';
      del.setAttribute('aria-label', `Удалить: ${session.title}`);
      del.disabled = deletingSession;
      del.addEventListener('click', () => showDeletion(session));
      item.append(del);
      const feedback = document.createElement('p'); feedback.className = 'chat-delete-error'; feedback.dataset.deleteError = session.id; feedback.setAttribute('role', 'alert');
      feedback.textContent = deletionErrors.get(session.id) || ''; feedback.hidden = !feedback.textContent; item.append(feedback);
    }
    return item;
  }
  function renderTopTabs(sessions) {
    const available = new Map(sessions.map(session => [session.id, session]));
    for (const room of roomList) available.set(room.id, { ...room, kind: 'room' });
    const isPinned = id => available.get(id)?.kind === 'room' ? Boolean(available.get(id).pinned) : pinnedTabs.has(id);
    const pinnedIds = [...roomList.filter(room => room.pinned).map(room => room.id), ...pinnedTabs].filter(id => !closedPinned.has(id));
    const all = [...new Set([mainId, ...pinnedIds, ...openTabIds])].filter(id => available.has(id) || !roomsLoaded && /^room_[a-f0-9-]{36}$/.test(id));
    const valid = [mainId, ...all.filter(id => id !== mainId && isPinned(id)), ...all.filter(id => id !== mainId && !isPinned(id))].filter(id => all.includes(id));
    if (JSON.stringify(valid) !== JSON.stringify(openTabIds)) { openTabIds = valid; saveOpenTabs(); }
    topTabs.replaceChildren(...openTabIds.map(id => {
      const session = available.get(id) || { id, kind: 'room', title: 'Комната' };
      const tab = document.createElement('span'); tab.className = 'chat-top-tab';
      const pinned = session.id !== mainId && isPinned(session.id);
      if (session.id !== mainId) {
        const pin = document.createElement('button'); pin.type = 'button'; pin.className = 'chat-tab-pin'; pin.textContent = '📌';
        pin.dataset.pinned = String(pinned); pin.setAttribute('aria-pressed', String(pinned));
        pin.setAttribute('aria-label', `${pinned ? 'Открепить' : 'Закрепить'} вкладку: ${session.title}`); pin.title = pinned ? 'Открепить' : 'Закрепить';
        pin.addEventListener('click', () => {
          closedPinned.delete(session.id); saveClosedPinned();
          if (session.kind === 'room') { updateRoomSetting('pin', { pinned: !pinned }, session.id); return; }
          if (pinned) pinnedTabs.delete(session.id); else pinnedTabs.add(session.id);
          savePinnedTabs(); renderTopTabs(sessionData);
        });
        tab.append(pin);
      }
      const button = document.createElement('button'); button.type = 'button'; button.dataset.id = session.id;
      button.className = 'chat-tab-select';
      button.title = session.title;
      const icon = document.createElement('span'); icon.setAttribute('aria-hidden', 'true');
      // A chat tab carries the small platform logo (mandatory, do not change or hide — owner, 6 Oct 2026).
      // A tap on the logo opens the main page of the panel (owner).
      if (session.kind === 'chat') { const logo = document.createElement('img'); logo.className = 'platform-logo-small'; logo.src = '/logo-seal-small.svg?v=2'; logo.alt = 'Главная'; logo.title = 'Главная'; logo.width = 18; logo.height = 18; logo.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); window.noaGoHome?.(); }); icon.removeAttribute('aria-hidden'); icon.append(logo); }
      else icon.textContent = session.kind === 'room' ? '🏠' : '🤖';
      const label = document.createElement('span'); label.className = 'chat-tab-label'; label.textContent = session.title;
      const dot = document.createElement('span'); dot.className = 'chat-dot chat-tab-dot'; dot.hidden = session.kind === 'room';
      const bell = document.createElement('span'); bell.className = 'chat-bell'; bell.textContent = '🔔'; bell.setAttribute('aria-hidden', 'true'); bell.hidden = session.kind === 'room';
      const badge = document.createElement('span'); badge.className = 'chat-tab-unread';
      button.append(icon, label, dot, bell, badge);
      button.addEventListener('click', () => session.kind === 'room' ? openRoom(session.id) : changeSession(session.id));
      tab.append(button);
      if (session.id !== mainId) {
        const close = document.createElement('button'); close.type = 'button'; close.className = 'chat-tab-close'; close.textContent = '×';
        close.setAttribute('aria-label', `Закрыть вкладку: ${session.title}`);
        close.addEventListener('click', () => {
          if (deletingSession || sending || uploading || switching || creatingSession || permissionReplying) return;
          const index = openTabIds.indexOf(session.id);
          openTabIds.splice(index, 1); saveOpenTabs();
          if (pinned) { closedPinned.add(session.id); saveClosedPinned(); }
          delete tabUnread[session.id]; saveTabUnread();
          if (session.id === (activeRoom || activeSession)) {
            const next = openTabIds[Math.max(0, index - 1)];
            if (next?.startsWith('room_')) openRoom(next); else changeSession(next || mainId);
          }
          renderTopTabs(sessionData);
        });
        tab.append(close);
      }
      return tab;
    }));
    topTabs.hidden = !openTabIds.length;
    updateTopTabs();
  }
  function openTopTab(id) {
    if (closedPinned.delete(id)) saveClosedPinned();
    if (!openTabIds.includes(id)) { openTabIds.push(id); saveOpenTabs(); renderTopTabs(sessionData); }
  }
  function updateTopTabs(scroll = false) {
    for (const button of topTabs.querySelectorAll('.chat-tab-select')) {
      const current = button.dataset.id === (activeRoom || activeSession);
      if (current && tabUnread[button.dataset.id]) { delete tabUnread[button.dataset.id]; saveTabUnread(); }
      const running = Boolean(agentActivities[button.dataset.id]), unread = tabUnread[button.dataset.id] || 0;
      const dot = button.querySelector('.chat-tab-dot'), badge = button.querySelector('.chat-tab-unread');
      if (dot) { dot.dataset.running = running ? 'true' : 'false'; dot.title = running ? 'Работает' : 'Не работает'; }
      if (badge) { badge.textContent = unread ? String(unread) : ''; badge.hidden = !unread; }
      button.setAttribute('aria-label', `${button.title}${running ? ', работает' : ''}${unread ? `, непрочитано: ${unread}` : ''}`);
      button.classList.toggle('active', current);
      if (current) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      button.disabled = deletingSession || sending || uploading || switching || creatingSession || permissionReplying;
      if (button.nextElementSibling) button.nextElementSibling.disabled = button.disabled;
      if (current && scroll) {
        const tabs = topTabs.getBoundingClientRect(), selected = button.getBoundingClientRect();
        if (selected.left < tabs.left) topTabs.scrollLeft -= tabs.left - selected.left;
        else if (selected.right > tabs.right) topTabs.scrollLeft += selected.right - tabs.right;
      }
    }
  }
  function renderSessions(data) {
    shared.put(drawerSessionsUrl(), data);
    sessionData = data.sessions;
    activeSession ||= data.main_id;
    mainId = data.main_id || mainId;
    dialog.dataset.sessionId = activeSession || '';  // техник 03.11: banners.js читает текущую сессию при поздней загрузке
    document.dispatchEvent(new CustomEvent("noa:session-change", { detail: { id: activeSession } }));
    renderHeaderIcon();
    renderFabAvatar();
    if (!window.noaProjectDone && data.sessions.some(item => item.project_main)) { window.noaProjectDone = true; setTimeout(() => window.noaApplyProject?.(), 0); }
    const nextListSignature = JSON.stringify(data.sessions);
    if (nextListSignature !== sessionListSignature) {
    sessionListSignature = nextListSignature;
    // Build agent tree: main agents with their subagents
    const mainAgents = data.sessions.filter(item => item.isAgentMain || (item.kind === 'agent' && !item.parent_id));
    const subagentsByParent = new Map();
    for (const s of data.sessions.filter(item => item.kind === 'subagent')) {
      if (!subagentsByParent.has(s.parent_id)) subagentsByParent.set(s.parent_id, []);
      subagentsByParent.get(s.parent_id).push(s);
    }
    // Render chats
    // Решение владельца 29.10.2026 (#96): шторка показывает ВСЕХ агентов, группировка — по реальному
    // отделу агента (item.project), а не по эвристике ключевых слов в названии; переключение отдела
    // остаётся только на главной странице с картой сети, здесь оно больше не нужно.
    function zoneLabel(id) {
      if (id === 'default') return 'Без отдела'; // модуль «Отделы» подписывает default как «default»
      if (typeof window.NOADepartments?.label === 'function') { const label = window.NOADepartments.label(id); if (label) return label; }
      return id === 'default' ? 'Без отдела' : id;
    }
    const agentsByZone = new Map();
    for (const agent of mainAgents) {
      // Решение владельца 08.11.2026: агент с extra_projects показывается и в дополнительных отделах.
      for (const key of new Set([agent.project || 'default', ...(Array.isArray(agent.extra_projects) ? agent.extra_projects : [])])) {
        if (!agentsByZone.has(key)) agentsByZone.set(key, []);
        agentsByZone.get(key).push(agent);
      }
    }
    const orderHint = typeof window.NOADepartments?.order === 'function' ? window.NOADepartments.order() : [];
    const otherKeys = [...agentsByZone.keys()].filter(id => !orderHint.includes(id) && id !== 'default').sort();
    const zoneKeys = [...orderHint.filter(id => agentsByZone.has(id)), ...otherKeys, ...(agentsByZone.has('default') ? ['default'] : [])];
    const zones = zoneKeys.map(key => ({ key, label: zoneLabel(key), icon: key === 'default' ? '📦' : '🏷' }));
    const agentItems = [];
    for (const zone of zones) {
      const zoneAgents = agentsByZone.get(zone.key);
      if(!zoneAgents.length) continue;
      // Zone header
      const zoneHeader = document.createElement('li'); zoneHeader.className = 'agent-zone-header';
      const zoneButton = document.createElement('button'); zoneButton.type = 'button'; zoneButton.className = 'agent-zone-toggle'; zoneButton.setAttribute('aria-expanded','true');
      zoneButton.dataset.agentIds = zoneAgents.map(a => a.id).join(',');
      zoneButton.dataset.zoneKey = zone.key;
      const runningInZone = zoneAgents.filter(a=>agentActivities[a.id]).length;
      const avatarUrl = zone.avatarFileId ? '/api/chat/files/' + encodeURIComponent(zone.avatarFileId) : '';
      zoneButton.innerHTML = (avatarUrl ? '<img class="agent-zone-avatar" src="' + avatarUrl + '" width="36" height="36" alt="" aria-hidden="true" loading="lazy">' : '<span class="agent-zone-icon-fallback" aria-hidden="true">' + zone.icon + '</span>') + '<span class="agent-zone-title">' + zone.label + '</span><span class="agent-zone-count" aria-label="' + zoneAgents.length + ' агентов, ' + runningInZone + ' работают">' + zoneAgents.length + '/' + runningInZone + '</span><span class="agent-zone-chevron" aria-hidden="true">▾</span>';
      const zoneList = document.createElement('ul'); zoneList.className = 'agent-zone-list'; zoneList.setAttribute('role','list');
      // Restore collapsed state from localStorage; задача А координатора (30.10.2026): отделы развёрнуты по
      // умолчанию (иначе видно только заголовки зон, 0 карточек агентов), пока пользователь не свернул
      // их явно (только явное true в localStorage сворачивает).
      const collapsed = JSON.parse(localStorage.getItem('noa-agent-zones')||'{}');
      const zoneCollapsed = zone.key in collapsed ? collapsed[zone.key] : false;
      if(zoneCollapsed){ zoneList.hidden = true; zoneButton.setAttribute('aria-expanded','false'); zoneButton.classList.add('collapsed'); }
      zoneButton.addEventListener('click', (e)=>{ e.stopPropagation(); zoneList.hidden = !zoneList.hidden; zoneButton.setAttribute('aria-expanded',String(!zoneList.hidden)); zoneButton.classList.toggle('collapsed',zoneList.hidden); const c=JSON.parse(localStorage.getItem('noa-agent-zones')||'{}'); c[zone.key]=zoneList.hidden; localStorage.setItem('noa-agent-zones',JSON.stringify(c)); });
      zoneHeader.append(zoneButton, zoneList);
      // Agents in this zone
      for (const agent of zoneAgents) {
        const agentItem = sessionButton(agent);
        agentItem.dataset.searchName = (agent.title || '').toLocaleLowerCase();
        const subagents = subagentsByParent.get(agent.id) || [];
        if (subagents.length) {
          agentItem.classList.add('has-subagents');
          const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'subagent-toggle';
          const subList = document.createElement('ul'); subList.className = 'subagent-list'; subList.hidden = !expandedAgents.has(agent.id);
          const updateToggle = () => { toggle.textContent = subList.hidden ? '+ ' + subagents.length : '−'; toggle.setAttribute('aria-expanded', String(!subList.hidden)); toggle.setAttribute('aria-label', (subList.hidden ? 'Раскрыть' : 'Свернуть') + ' подагентов: ' + agent.title); };
          updateToggle();
          for (const sub of subagents) subList.append(sessionButton(sub));
          const mainBtn = agentItem.querySelector('button[data-id]');
          if (mainBtn) mainBtn.after(toggle);
          agentItem.append(subList);
          toggle.addEventListener('click', (e) => { e.stopPropagation(); subList.hidden = !subList.hidden; if (subList.hidden) expandedAgents.delete(agent.id); else expandedAgents.add(agent.id); updateToggle(); });
        }
        zoneList.append(agentItem);
      }
      agentItems.push(zoneHeader);
    }
    agentList.replaceChildren(...agentItems);
    mainAgentIds = mainAgents.map(a => a.id);
    const toggleAllBtn = document.querySelector('#chat-agent-zones-toggle-all');
    if (toggleAllBtn) {
      const zoneButtons = () => Array.from(agentList.querySelectorAll('.agent-zone-toggle'));
      const updateToggleAllLabel = () => {
        const buttons = zoneButtons();
        if (!buttons.length) { toggleAllBtn.hidden = true; return; }
        toggleAllBtn.hidden = false;
        const anyCollapsed = buttons.some(b => b.getAttribute('aria-expanded') === 'false');
        toggleAllBtn.textContent = anyCollapsed ? 'Развернуть все' : 'Свернуть все';
      };
      updateToggleAllLabel();
      if (!toggleAllBtn.dataset.wired) {
        toggleAllBtn.dataset.wired = '1';
        toggleAllBtn.addEventListener('click', () => {
          const buttons = zoneButtons();
          const anyCollapsed = buttons.some(b => b.getAttribute('aria-expanded') === 'false');
          const collapseAll = !anyCollapsed;
          const stored = JSON.parse(localStorage.getItem('noa-agent-zones') || '{}');
          buttons.forEach(btn => {
            const zoneList = btn.nextElementSibling;
            if (zoneList && zoneList.classList.contains('agent-zone-list')) zoneList.hidden = collapseAll;
            btn.setAttribute('aria-expanded', String(!collapseAll));
            btn.classList.toggle('collapsed', collapseAll);
            if (btn.dataset.zoneKey) stored[btn.dataset.zoneKey] = collapseAll;
          });
          localStorage.setItem('noa-agent-zones', JSON.stringify(stored));
          updateToggleAllLabel();
        });
      }
    }
    const totalEl = document.querySelector('#chat-agent-total');
    if (totalEl) {
      const totalRunning = mainAgentIds.filter(id => agentActivities[id]).length;
      totalEl.textContent = mainAgents.length ? '(' + mainAgents.length + '/' + totalRunning + ')' : '';
      totalEl.setAttribute('aria-label', mainAgents.length + ' агентов всего, ' + totalRunning + ' работают');
    }
    }
    applyAgentSearchFilter();
    renderTopTabs(data.sessions);
    document.querySelector('#chat-new-agent').disabled = false;
    updateSubagentParents();
    if (data.main_title) applyMainTitle(data.main_title); else { updateChatLabels(); showSessionContext(); }
    try { localStorage.setItem('noa-chat-sessions-v1', JSON.stringify(data)); } catch {}
    const active = data.sessions.find(item => item.id === activeSession);
    sessionStatus.textContent = active?.kind === 'chat' ? 'Обычный чат: вопрос — ответ, без заданий.' : 'Агенты выполняют работу: дубляж, сборки, задачи.';
  }
  const expandedAgents = new Set();
  const roomPicker = document.querySelector('#room-picker');
  const roomPickerAgents = document.querySelector('#room-picker-agents');
  const roomPickerStatus = document.querySelector('#room-picker-status');
  const roomStatus = document.querySelector('#room-status');
  const roomTo = document.querySelector('#room-to');
  const roomInput = document.querySelector('#room-input');
  let roomRequest, roomCreateRequest;
  const roomPending = new Map(); // roomId -> [{request_id,text,to,files,created,status,error}]: sent at once, confirmed by the server later
  const roomMessageCache = new Map(); // roomId -> messages[] ascending by seq, merged from /messages?after_seq= deltas (#97: avoids refetching the full room on every poll)
  function mergeRoomMessages(id, incoming) {
    if (!incoming.length) return roomMessageCache.get(id) || [];
    const bySeq = new Map((roomMessageCache.get(id) || []).map(message => [message.seq, message]));
    for (const message of incoming) bySeq.set(message.seq, message);
    const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    roomMessageCache.set(id, merged);
    return merged;
  }
  // Room attachments reuse the personal-chat store (POST /api/chat/files); the room message carries only file ids, the server resolves them.
  const roomAttach = document.querySelector('#room-attach'), roomFileInput = document.querySelector('#room-files'), roomAttachedList = document.querySelector('#room-attached');
  const roomDrafts = new Map(); // roomId -> uploaded files not sent yet
  let roomUploading = false;
  const roomSubmit = () => document.querySelector('#room-form button[type=submit]');
  // Upload placeholder: only a spinner with the file name while the file is being sent; the file card replaces it once the server answers.
  // owner 01.12 («всегда 99%»): the percent was one shared variable clamped to 99 and refreshed only in the room tray, so the
  // personal chat showed a stale 99% for the whole upload. Now each tray passes its own value: 0–100% while the bytes go out,
  // then a plain spinner «Сохраняю на сервере…» until the server confirms (the file card replaces it).
  const uploadMb = bytes => (bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0);
  function paintUploadItem(item, name, pct, loaded = 0, total = 0) {
    const server = pct >= 100;
    item.querySelector('.upload-pct').textContent = pct >= 0 && !server ? pct + '%' : '';
    item.querySelector('.upload-name').textContent = server ? `Сохраняю ${name} на сервере…`
      : pct >= 0 ? `Загрузка ${name}: ${pct}%${total ? ` · ${uploadMb(loaded)} из ${uploadMb(total)} МБ` : ''}` : `Загружаю ${name}…`;
    item.classList.toggle('upload-server', server);
  }
  function uploadingItem(name, pct = -1) {
    const item = document.createElement('li'); item.className = 'upload-pending'; item.setAttribute('role', 'status');
    const spin = document.createElement('span'); spin.className = 'upload-spin'; spin.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span'); label.className = 'upload-name';
    const out = document.createElement('span'); out.className = 'upload-pct';
    spin.append(out); item.append(spin, label); paintUploadItem(item, name, pct); return item;
  }
  function paintUpload(list, name, ...progress) { const item = list.querySelector('.upload-pending'); if (item) paintUploadItem(item, name, ...progress); }
  function roomFileNodes(files) {
    if (!files?.length) return null;
    const box = document.createElement('div'); box.className = 'room-message-files';
    for (const file of files) box.append(fileCard(file));
    return box;
  }
  let roomPendingName = '', roomPendingRoom = '', roomPendingPct = -1;
  function renderRoomAttached() {
    const files = roomDrafts.get(activeRoom) || [], pending = roomPendingName && roomPendingRoom === activeRoom ? [uploadingItem(roomPendingName, roomPendingPct)] : [];
    roomAttachedList.replaceChildren(...files.map(file => {
      const item = document.createElement('li'); item.append(fileCard(file, true));
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Убрать'; remove.disabled = roomUploading;
      remove.addEventListener('click', () => { roomDrafts.set(activeRoom, (roomDrafts.get(activeRoom) || []).filter(value => value.id !== file.id)); renderRoomAttached(); });
      item.append(remove); return item;
    }), ...pending);
    roomAttachedList.hidden = !files.length && !pending.length;
  }
  // Network-error retry (x3) for attachment POSTs. Only a failed fetch (no HTTP answer) is retried; files already
  // accepted earlier in the batch are never resent. HTTP errors (413, 401...) are returned as-is.
  // fetch has no upload progress, so the body goes through XMLHttpRequest; the result is a Response, so callers are unchanged.
  function xhrPost(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open('POST', '/api/chat/files'); xhr.responseType = 'text';
      for (const [key, value] of Object.entries({ 'X-Upload-Key': file.uploadKey, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-File-Type': file.type || 'application/octet-stream' })) xhr.setRequestHeader(key, value);
      onProgress(0, 0, file.size);
      xhr.upload.onprogress = event => { if (event.lengthComputable && event.total) onProgress(Math.min(100, Math.floor(event.loaded / event.total * 100)), event.loaded, event.total); };
      xhr.upload.onload = () => onProgress(100); // all bytes are out: from here on it is the server's part
      xhr.onload = () => resolve(new Response(xhr.responseText, { status: xhr.status, headers: { 'Content-Type': xhr.getResponseHeader('Content-Type') || 'application/json' } }));
      xhr.onerror = xhr.onabort = xhr.ontimeout = () => reject(new TypeError('network'));
      xhr.send(file);
    });
  }
  async function postFileRetry(file, onProgress = () => {}) {
    let last;
    // One key per file (not per attempt): the server returns the already-stored file if only the response was lost.
    if (!file.uploadKey) file.uploadKey = (crypto.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2));
    // owner 20.11 (Android 10, Chrome): a file the browser cannot read (content:// from «Загрузки», APK, revoked access) failed
    // inside xhr.send with no request at all and was reported as «нет связи». Read it first: a read error is its own message;
    // files up to 50 МБ are copied to memory so the upload (and its retries) no longer depends on the phone's file access.
    let body = file;
    try {
      if (file.size <= 50 * 1024 * 1024) body = new Blob([await file.arrayBuffer()], { type: file.type || 'application/octet-stream' });
      else { await file.slice(0, 1).arrayBuffer(); await file.slice(file.size - 1).arrayBuffer(); }
    } catch (error) {
      throw Object.assign(new Error(`Телефон не дал браузеру прочитать файл «${file.name}» (${error?.name || 'ошибка чтения'}). Выберите его заново через «Файлы»/«Галерею» или сначала скопируйте в другую папку.`), { readError: true, cause: error });
    }
    const sendable = body === file ? file : Object.assign(body, { name: file.name, uploadKey: file.uploadKey });
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await xhrPost(sendable, onProgress); }
      catch (error) { last = error; await new Promise(resolve => setTimeout(resolve, 700 * (attempt + 1))); }
    }
    throw Object.assign(new Error('Не удалось загрузить файл: нет связи. Попробуйте ещё раз.'), { network: true, cause: last });
  }
  function addRetryButton(container, retry) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Повторить'; button.className = 'upload-retry';
    button.addEventListener('click', () => { button.remove(); retry(); });
    container.append(' ', button);
  }
  async function roomUploadFiles(files) {
    const id = activeRoom; if (!id || roomUploading || !files.length) return;
    const draft = roomDrafts.get(id) || [];
    if (draft.length + files.length > 5 || files.some(file => file.size > 100 * 1024 * 1024 || !file.size)) { roomStatus.textContent = 'Можно прикрепить до 5 непустых файлов по 100 МБ.'; return; }
    roomUploading = true; roomAttach.disabled = true; roomSubmit().disabled = true;
    let roomRest = files;
    try {
      for (const file of files) {
        roomRest = files.slice(files.indexOf(file));
        roomStatus.textContent = `Сохраняю ${file.name}…`; roomPendingName = file.name; roomPendingRoom = id; roomPendingPct = 0; renderRoomAttached();
        const response = await postFileRetry(file, (pct, ...bytes) => {
          if (roomPendingPct >= 100 !== pct >= 100 && activeRoom === id) roomStatus.textContent = pct >= 100 ? `Сохраняю ${file.name} на сервере…` : `Сохраняю ${file.name}…`;
          roomPendingPct = pct; if (activeRoom === id) paintUpload(roomAttachedList, file.name, pct, ...bytes);
        });
        if (response.status === 401) throw new Error('Сессия входа истекла. Войдите снова и повторите загрузку.');
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.file) throw new Error(data.error || 'Не удалось загрузить файл.');
        roomPendingName = ''; roomPendingPct = -1; roomRest = files.slice(files.indexOf(file) + 1); roomDrafts.set(id, [...(roomDrafts.get(id) || []), data.file]);
        if (activeRoom === id) renderRoomAttached();
      }
      roomStatus.textContent = 'Вложения сохранены. Нажмите «↑», чтобы отправить их в комнату.';
    } catch (error) {
      roomStatus.textContent = error.message || 'Не удалось загрузить файл.';
      if (error.network && roomRest.length) { const rest = roomRest; addRetryButton(roomStatus, () => roomUploadFiles(rest)); }
    }
    finally { roomUploading = false; roomPendingName = ''; roomAttach.disabled = false; roomSubmit().disabled = false; renderRoomAttached(); }
  }
  const roomAttachMenu = document.querySelector('#room-attach-menu');
  function closeRoomAttachMenu() { roomAttachMenu.hidden = true; roomAttach.setAttribute('aria-expanded', 'false'); }
  roomAttach.addEventListener('click', () => { roomAttachMenu.hidden = !roomAttachMenu.hidden; roomAttach.setAttribute('aria-expanded', String(!roomAttachMenu.hidden)); });
  roomAttachMenu.addEventListener('click', event => {
    const button = event.target.closest('button[data-kind]');
    if (!button || button.disabled) return;
    roomFileInput.accept = ({ image: 'image/png,image/jpeg,image/gif,image/webp', video: 'video/*', audio: 'audio/*', file: '' })[button.dataset.kind];
    closeRoomAttachMenu(); roomFileInput.click();
  });
  document.addEventListener('click', event => { if (!event.target.closest('#room-attach-menu') && event.target !== roomAttach) closeRoomAttachMenu(); });
  roomFileInput.addEventListener('change', () => { const files = [...roomFileInput.files]; roomFileInput.value = ''; roomUploadFiles(files); });
  roomInput.addEventListener('paste', event => { const files = [...(event.clipboardData?.files ?? [])]; if (files.length) { event.preventDefault(); event.stopPropagation(); roomUploadFiles(files); } });
  // @-mentions (#98 этап 3): чисто текстовая подсказка над адресатом-select; при выборе переключает roomTo, не меняет механизм доставки.
  const roomMentionMenu = document.querySelector('#room-mention-menu');
  let roomMentionMatches = [], roomMentionActive = -1, roomMentionRange = null;
  function closeRoomMentionMenu() { roomMentionMenu.hidden = true; roomMentionMatches = []; roomMentionActive = -1; roomMentionRange = null; }
  function renderRoomMentionMenu() {
    roomMentionMenu.replaceChildren(...roomMentionMatches.map((participant, index) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = participant.name;
      if (index === roomMentionActive) button.classList.add('room-mention-active');
      button.addEventListener('click', () => applyRoomMention(participant));
      li.append(button); return li;
    }));
    roomMentionMenu.hidden = !roomMentionMatches.length;
  }
  function applyRoomMention(participant) {
    if (!roomMentionRange) return;
    const { start, end } = roomMentionRange, value = roomInput.value, insert = `@${participant.name} `;
    roomInput.value = value.slice(0, start) + insert + value.slice(end);
    roomInput.selectionStart = roomInput.selectionEnd = start + insert.length;
    roomTo.value = participant.id;
    closeRoomMentionMenu(); roomInput.focus();
  }
  function updateRoomMentionMenu() {
    const cursor = roomInput.selectionStart, value = roomInput.value.slice(0, cursor);
    const match = /@([^\s@]*)$/.exec(value);
    if (!match || !lastRoom) { closeRoomMentionMenu(); return; }
    const query = match[1].toLowerCase();
    roomMentionRange = { start: cursor - match[0].length, end: cursor };
    roomMentionMatches = (lastRoom.participants || []).filter(item => item.active && item.name.toLowerCase().includes(query)).slice(0, 8);
    roomMentionActive = roomMentionMatches.length ? 0 : -1;
    renderRoomMentionMenu();
  }
  roomInput.addEventListener('input', updateRoomMentionMenu);
  roomInput.addEventListener('click', updateRoomMentionMenu);
  roomInput.addEventListener('keydown', event => {
    if (roomMentionMenu.hidden) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); roomMentionActive = Math.min(roomMentionActive + 1, roomMentionMatches.length - 1); renderRoomMentionMenu(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); roomMentionActive = Math.max(roomMentionActive - 1, 0); renderRoomMentionMenu(); }
    else if (event.key === 'Enter' || event.key === 'Tab') { if (roomMentionActive >= 0) { event.preventDefault(); applyRoomMention(roomMentionMatches[roomMentionActive]); } }
    else if (event.key === 'Escape') { closeRoomMentionMenu(); }
  });
  roomInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.defaultPrevented || !roomMentionMenu.hidden) return;
    const touch = isMobileComposer();
    if (event.ctrlKey || event.metaKey || (!event.shiftKey && !event.altKey && !touch)) { event.preventDefault(); document.querySelector('#room-form').requestSubmit(); }
  });
  roomInput.addEventListener('blur', () => setTimeout(closeRoomMentionMenu, 150));
  function roomTime(iso) {
    const date = new Date(iso), now = new Date();
    if (!Number.isFinite(date.getTime())) return '';
    if (now - date >= 0 && now - date < 86_400_000) return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ });
    return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ });
  }
  function renderRoomList() {
    roomListNode.replaceChildren(...[...roomList].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))).map(room => {
      const item = document.createElement('li');
      const button = document.createElement('button'); button.type = 'button'; button.textContent = `${room.pinned ? '📌' : '🏠'} ${room.title}`;
      button.addEventListener('click', () => openRoom(room.id)); button.style.flex = '1'; item.style.display = 'flex'; item.style.gap = '4px';
      const del = document.createElement('button'); del.type = 'button'; del.textContent = '🗑'; del.title = `Удалить комнату «${room.title}»`; del.setAttribute('aria-label', del.title); del.style.width = 'auto'; del.style.flex = '0 0 auto';
      del.addEventListener('click', () => deleteRoomFlow(room)); item.append(button, del); return item;
    }));
    if (!roomList.length) { const empty = document.createElement('li'); empty.textContent = 'Пока нет комнат'; roomListNode.append(empty); }
  }
  async function deleteRoomFlow(room) {
    const confirm = window.prompt(`Чтобы удалить только комнату «${room.title}» (не агентов), введите её название:`);
    if (confirm !== room.title) return;
    try {
      const response = await fetch(`/api/rooms/${room.id}/delete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      openTabIds = openTabIds.filter(id => id !== room.id); saveOpenTabs();
      roomList = roomList.filter(item => item.id !== room.id); renderRoomList(); renderTopTabs(sessionData);
      if (activeRoom === room.id) changeSession(mainId);
    } catch (error) { roomStatus.textContent = error.message || 'Не удалось удалить комнату.'; window.alert(error.message || 'Не удалось удалить комнату.'); }
  }
  async function refreshRooms() {
    if (!dialog.open && drawer.hidden) return;
    try {
      const response = await fetch('/api/rooms'); const data = await response.json();
      if (!response.ok || !Array.isArray(data.rooms)) throw new Error(data.error || 'Комнаты недоступны');
      roomList = data.rooms; roomsLoaded = true;
      renderRoomList(); renderTopTabs(sessionData);
      if (activeRoom && !roomList.some(room => room.id === activeRoom)) changeSession(mainId);
    } catch { /* Existing chats remain usable if rooms are temporarily unavailable. */ }
  }
  // History window shared by rooms (owner, 7.10): last hour, or the last hour of
  // activity; older messages appear while scrolling up, keeping the position.
  function historyWindow(box, timeOf, rerender) {
    const HOUR = 3600000, MORE = 20; let start = null, hidden = 0, all = [], loading = false;
    const time = message => { const value = timeOf(message); return typeof value === 'number' ? value : Date.parse(value) || 0; };
    function filter(messages) {
      all = messages;
      if (!messages.length) { hidden = 0; return messages; }
      if (start === null) { const newest = Math.max(...messages.map(time)); start = (newest >= Date.now() - HOUR ? Date.now() : newest) - HOUR; }
      const shown = messages.filter(message => time(message) >= start);
      hidden = messages.length - shown.length;
      return shown;
    }
    function loadOlder() {
      if (loading || !hidden || !box.clientHeight) return;
      loading = true;
      const older = all.map(time).filter(value => value < start).sort((a, b) => b - a);
      start = Math.min(start - HOUR, older[Math.min(MORE, older.length) - 1]);
      const fromBottom = box.scrollHeight - box.scrollTop;
      rerender();
      box.scrollTop = box.scrollHeight - fromBottom;
      loading = false;
    }
    box.addEventListener('scroll', () => { if (box.scrollTop < 150) loadOlder(); }, { passive: true });
    return {
      filter,
      reset() { start = null; hidden = 0; all = []; },
      fill() { if (hidden && !loading && box.clientHeight && box.scrollHeight <= box.clientHeight + 150) requestAnimationFrame(loadOlder); },
    };
  }
  let lastRoom = null;
  const roomWindow = historyWindow(roomMessages, message => message.created_at, () => { if (lastRoom) renderRoom(lastRoom); });
  function renderRoom(room) {
    // Replacing the messages mid touch detaches the node under the finger; render after the gesture.
    if (roomSwiping) { roomRenderPending = room; return; }
    document.querySelector('#room-title').textContent = room.title;
    const chiefLine = document.querySelector('#room-chief') || (() => {
      const line = document.createElement('small'); line.id = 'room-chief'; line.className = 'room-chief';
      document.querySelector('#room-title').after(line); return line;
    })();
    chiefLine.textContent = room.chief_name ? `Главный: ${room.chief_name}` : '';
    chiefLine.hidden = !room.chief_name;
    document.querySelector('#chat-title').textContent = room.title;
    const headingToggle = document.querySelector('#room-heading-toggle');
    if (headingToggle && !headingToggle.dataset.wired) {
      headingToggle.dataset.wired = '1';
      const heading = headingToggle.closest('.room-heading');
      const applyCollapsed = (collapsed) => {
        heading.classList.toggle('room-heading-collapsed', collapsed);
        headingToggle.textContent = collapsed ? '⌄' : '⌃';
        headingToggle.setAttribute('aria-expanded', String(!collapsed));
        headingToggle.setAttribute('aria-label', collapsed ? 'Показать участников и действия' : 'Скрыть участников и действия');
      };
      applyCollapsed(localStorage.getItem('noa-room-heading-collapsed') !== '0');
      headingToggle.addEventListener('click', () => {
        const collapsed = !heading.classList.contains('room-heading-collapsed');
        applyCollapsed(collapsed);
        localStorage.setItem('noa-room-heading-collapsed', collapsed ? '1' : '0');
      });
    }
    const pin = document.querySelector('#room-pin');
    pin.textContent = room.pinned ? '📌' : '♧';
    pin.setAttribute('aria-label', room.pinned ? 'Открепить комнату' : 'Закрепить комнату');
    pin.title = pin.getAttribute('aria-label'); pin.setAttribute('aria-pressed', String(Boolean(room.pinned)));
    const activeParticipants = room.participants.filter(item => item.active);
    document.querySelector('#room-participants').replaceChildren(...activeParticipants.flatMap((item, index) => {
      const running = Boolean(agentActivities[item.id]);
      const dot = document.createElement('span'); dot.className = 'chat-dot room-participant-dot'; dot.setAttribute('aria-hidden', 'true');
      const hint = paintDot(dot, item.id);
      const bell = document.createElement('span'); bell.className = 'chat-bell'; bell.textContent = '🔔'; bell.setAttribute('aria-hidden', 'true');
      paintBell(bell, item.id);
      const label = document.createElement('span'); label.textContent = `${item.name} · ${item.kind === 'subagent' ? 'подагент' : 'агент'} · ${item.id.slice(-6)}`;
      const wrap = document.createElement('span'); wrap.className = 'room-participant'; wrap.dataset.id = item.id; wrap.title = hint || (running ? 'Работает сейчас' : 'Не занят');
      wrap.append(dot, bell, label);
      return index === 0 ? [wrap] : [document.createTextNode(' · '), wrap];
    }));
    const previous = roomTo.value;
    const all = document.createElement('option'); all.value = 'all'; all.textContent = 'Всем участникам';
    roomTo.replaceChildren(all, ...room.participants.filter(item => item.active).map(item => {
      const option = document.createElement('option'); option.value = item.id; option.textContent = `${item.name} · ${item.id.slice(-6)}`; return option;
    }));
    roomTo.value = [...roomTo.options].some(item => item.value === previous) ? previous : 'all';
    if (lastRoom?.id !== room.id) roomWindow.reset();
    lastRoom = room;
    const follow = roomAutoFollow, oldScroll = roomMessages.scrollTop;
    roomMessages.replaceChildren(...roomWindow.filter(room.messages || []).map(message => {
      const item = document.createElement('article');
      const fromOwner = message.from?.kind === 'user';
      const toOwner = message.to === 'user';
      const isMine = message.from?.id === mainId;
      const toMe = !isMine && message.to === mainId;
      item.className = `room-message${fromOwner ? ' room-message-owner' : ''}${toOwner ? ' room-message-to-owner' : ''}${toMe ? ' room-message-to-me' : ''}`;
      const heading = document.createElement('div'); heading.className = 'room-message-meta';
      const author = isMine ? 'Вы' : (message.from?.name || 'Участник');
      const destination = message.to === 'all' ? 'всем' : message.to === 'user' ? 'владельцу' : message.to === mainId ? 'Вам' : room.participants.find(member => member.id === message.to)?.name || 'участнику';
      heading.textContent = `${author}${!isMine && message.from?.id ? ' · ' + message.from.id.slice(-6) : ''} → ${destination} · ${roomTime(message.created_at)}`;
      item.dataset.id = message.id; item.dataset.author = author;
      const content = document.createElement('div'); content.className = 'room-message-text'; content.textContent = message.text;
      item.append(heading);
      if (message.reply_to) {
        const original = (room.messages || []).find(entry => entry.id === message.reply_to);
        const quote = document.createElement('div'); quote.className = 'room-message-reply';
        const quoteAuthor = document.createElement('span'); quoteAuthor.className = 'room-message-reply-author';
        quoteAuthor.textContent = original ? (original.from?.id === mainId ? 'Вы' : (original.from?.name || 'Участник')) : 'Сообщение';
        const quoteText = document.createElement('span'); quoteText.className = 'room-message-reply-text';
        quoteText.textContent = message.quote ? `«${message.quote}»` : original ? original.text : 'не найдено (возможно, не загружено выше)';
        quote.append(quoteAuthor, quoteText);
        quote.addEventListener('click', () => scrollToRoomMessage(message.reply_to));
        item.append(quote);
      }
      item.append(content);
      const attachedFiles = roomFileNodes(message.files); if (attachedFiles) item.append(attachedFiles);
      const actions = document.createElement('div'); actions.className = 'room-message-actions';
      const replyButton = document.createElement('button'); replyButton.type = 'button'; replyButton.className = 'room-message-reply-btn'; replyButton.textContent = '↩ Ответить';
      replyButton.addEventListener('click', () => setRoomReplyTo({ id: message.id, author, text: message.text }));
      actions.append(replyButton);
      item.append(actions);
      if (Object.keys(message.receipts || {}).length) {
        const receipt = document.createElement('div'); receipt.className = 'room-receipts';
        receipt.textContent = Object.entries(message.receipts).map(([id, value]) => `${room.participants.find(member => member.id === id)?.name || id.slice(-6)}: ${({ queued: 'в очереди', accepted: 'доставлено, ждём ответ', completed: 'ответил', blocked: 'блокер' })[value.status] || value.status}${value.reason ? ' (' + value.reason + ')' : ''}`).join(' · ');
        item.append(receipt);
      }
      return item;
    }));
    if ((room.messages || []).length && room.messages[0].seq > 1) {
      const older = document.createElement('button'); older.type = 'button'; older.className = 'room-older'; older.textContent = 'Показать ранее'; older.style.cssText = 'display:block;margin:6px auto';
      older.addEventListener('click', async () => {
        const id = activeRoom; older.disabled = true;
        try {
          const response = await fetch(`/api/rooms/${id}/messages?before_seq=${room.messages[0].seq}&limit=50`); const delta = await response.json();
          if (!response.ok) throw new Error(delta.error || 'Не удалось загрузить');
          roomAutoFollow = false; mergeRoomMessages(id, delta.messages || []); if (activeRoom === id) refreshRoom();
        } catch (error) { older.disabled = false; roomStatus.textContent = error.message; }
      });
      roomMessages.prepend(older);
    }
    roomMessages.append(...pendingRoomNodes(room));
    if (follow) { roomMessages.scrollTop = roomMessages.scrollHeight; roomAutoFollow = true; } else roomMessages.scrollTop = oldScroll;
    roomWindow.fill();
    applyRoomFlash();
  }
  let roomAutoFollow = true;
  roomMessages.addEventListener('scroll', () => { roomAutoFollow = roomMessages.scrollHeight - roomMessages.scrollTop - roomMessages.clientHeight < 90; }, { passive: true });
  let roomReplyTo = null;
  const roomReplyPreview = document.querySelector('#room-reply-preview');
  const roomReplyPreviewText = document.querySelector('#room-reply-preview-text');
  function setRoomReplyTo(target) {
    roomReplyTo = target;
    if (target) {
      roomReplyPreviewText.textContent = ''; const bold = document.createElement('b'); bold.textContent = `${target.author}: `;
      roomReplyPreviewText.append(bold, document.createTextNode(target.quote ? `«${target.quote.slice(0, 140)}»` : target.text.slice(0, 140)));
      roomReplyPreview.hidden = false;
    } else roomReplyPreview.hidden = true;
    roomInput.focus();
  }
  document.querySelector('#room-reply-cancel').addEventListener('click', () => setRoomReplyTo(null));
  let flashMessageId = null, flashMessageUntil = 0;
  // Survives re-render: a live room poll (refreshRoom, every 10s) rebuilds the whole
  // message list via replaceChildren, which would otherwise wipe the flash mid-animation.
  function applyRoomFlash() {
    if (!flashMessageId || Date.now() >= flashMessageUntil) { flashMessageId = null; return; }
    const target = roomMessages.querySelector(`[data-id="${flashMessageId}"]`);
    if (!target) return;
    target.classList.remove('room-message-flash'); void target.offsetWidth; target.classList.add('room-message-flash');
    target.addEventListener('animationend', () => target.classList.remove('room-message-flash'), { once: true });
  }
  // #98: the quoted original can live outside the currently loaded window (older than the
  // last "Показать ранее" click) - fetch older pages the same way that button does until
  // the target id shows up, instead of silently doing nothing.
  async function scrollToRoomMessage(id) {
    let target = roomMessages.querySelector(`[data-id="${id}"]`);
    if (!target) {
      const roomId = activeRoom;
      if (!roomId) return;
      roomStatus.textContent = 'Загружаю историю…';
      try {
        for (let i = 0; i < 10; i++) {
          const cached = roomMessageCache.get(roomId) || [];
          if (cached.some(message => message.id === id) || !cached.length || cached[0].seq <= 1) break;
          const response = await fetch(`/api/rooms/${roomId}/messages?before_seq=${cached[0].seq}&limit=50`);
          const delta = await response.json();
          if (!response.ok) throw new Error(delta.error || 'Не удалось загрузить историю');
          roomAutoFollow = false;
          mergeRoomMessages(roomId, delta.messages || []);
          if (!(delta.messages || []).length) break;
        }
        if (activeRoom === roomId) await refreshRoom();
        if (activeRoom !== roomId) return;
        target = roomMessages.querySelector(`[data-id="${id}"]`);
        roomStatus.textContent = target ? '' : 'Исходное сообщение не найдено в истории';
      } catch (error) { if (activeRoom === roomId) roomStatus.textContent = error.message; return; }
    }
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashMessageId = id; flashMessageUntil = Date.now() + 1600;
    applyRoomFlash();
  }
  // Optimistic room send: the message shows at once as «отправляется…»; the server copy (same request_id) replaces it.
  function pendingRoomNodes(room) {
    const seen = new Set((room.messages || []).map(message => message.request_id).filter(Boolean));
    return (roomPending.get(room.id) || []).filter(item => !seen.has(item.request_id)).map(item => {
      const node = document.createElement('article'); node.className = 'room-message room-message-pending'; node.dataset.status = item.status;
      const destination = item.to === 'all' ? 'всем' : room.participants.find(member => member.id === item.to)?.name || 'участнику';
      const heading = document.createElement('div'); heading.className = 'room-message-meta'; heading.textContent = `Вы → ${destination} · ${roomTime(new Date(item.created).toISOString())}`;
      const content = document.createElement('div'); content.className = 'room-message-text'; content.textContent = item.text;
      const state = document.createElement('div'); state.className = 'room-receipts'; state.setAttribute('role', 'status');
      state.textContent = item.status === 'sending' ? 'отправляется…' : item.status === 'failed' ? `не отправлено: ${item.error}` : `${item.error} Доставка не подтверждена — «Повторить» не создаст дубль.`;
      node.append(heading, content);
      const pendingFiles = roomFileNodes(item.files); if (pendingFiles) node.append(pendingFiles);
      node.append(state);
      if (item.status !== 'sending') {
        const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Повторить';
        const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Удалить';
        retry.addEventListener('click', () => sendRoomPending(room.id, item));
        remove.addEventListener('click', () => { roomPending.set(room.id, (roomPending.get(room.id) || []).filter(entry => entry !== item)); if (lastRoom?.id === room.id) renderRoom(lastRoom); });
        node.append(retry, ' ', remove);
      }
      return node;
    });
  }
  async function sendRoomPending(roomId, item) {
    if (item.busy) return; item.busy = true; item.status = 'sending';
    if (lastRoom?.id === roomId && activeRoom === roomId) renderRoom(lastRoom);
    let outcome = 'uncertain', reason = 'Нет связи с сервером.';
    try {
      const response = await fetch(`/api/rooms/${roomId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: item.request_id, text: item.text, to: item.to, ...(item.reply_to ? { reply_to: item.reply_to } : {}), ...(item.reply_to && item.quote ? { quote: item.quote } : {}), ...(item.files?.length ? { files: item.files.map(file => file.id) } : {}) }) });
      const data = await response.json().catch(() => ({}));
      if (response.ok) outcome = 'accepted'; else { reason = data.error || 'Сообщение не принято.'; outcome = response.status >= 500 ? 'uncertain' : 'failed'; }
    } catch {} finally { item.busy = false; }
    if (outcome === 'accepted') roomPending.set(roomId, (roomPending.get(roomId) || []).filter(entry => entry !== item));
    else { item.status = outcome; item.error = reason; }
    if (lastRoom?.id === roomId && activeRoom === roomId) renderRoom(lastRoom);
    if (outcome === 'accepted' && activeRoom === roomId) await refreshRoom();
  }
  async function refreshRoom() {
    if (!activeRoom) return;
    // A concurrent call (10s poll vs. post-send refresh) must not be dropped silently -
    // that left a just-sent message invisible until the next poll tick. Queue it instead.
    // A re-render mid swipe-to-reply would detach the dragged message; refresh after the gesture.
    if (roomLoading || roomSwiping) { roomRefreshQueued = true; return; }
    const id = activeRoom; roomLoading = true;
    try {
      const cached = roomMessageCache.get(id);
      const cursor = cached?.length ? cached.at(-1).seq : undefined;
      // #97: cursor read instead of pulling the whole room every 10s. First open has no cursor
      // yet, so ask for everything "before" a sentinel seq — delta() just returns the last page.
      const query = cursor === undefined ? 'before_seq=9999999999&limit=10' : `after_seq=${Math.max(0, cursor - 5)}`;
      const roomPromise = fetch(`/api/rooms/${id}`), messagesPromise = fetch(`/api/rooms/${id}/messages?${query}`);
      roomPromise.catch(() => {}); // handled below; avoid an unhandled rejection if messages fail first
      // Messages render as soon as they arrive; header/participants (/api/rooms/{id}) catch up after.
      const messagesResponse = await messagesPromise;
      const delta = await messagesResponse.json();
      if (!messagesResponse.ok) throw new Error(delta.error || 'Комната недоступна');
      const messages = mergeRoomMessages(id, delta.messages || []);
      const early = lastRoom?.id === id ? lastRoom : roomList.find(item => item.id === id);
      if (cursor === undefined && early && activeRoom === id) renderRoom({ ...early, messages });
      const roomResponse = await roomPromise;
      const data = await roomResponse.json();
      if (!roomResponse.ok) throw new Error(data.error || 'Комната недоступна');
      if (activeRoom === id) { renderRoom({ ...data.room, messages }); roomStatus.textContent = ''; }
    } catch (error) { if (activeRoom === id) roomStatus.textContent = error.message; }
    finally {
      roomLoading = false;
      if (roomRefreshQueued) { roomRefreshQueued = false; refreshRoom(); }
    }
  }
  async function openRoom(id) {
    if (!dialog.open) await openChat();
    if (!roomsLoaded) await refreshRooms();
    const room = roomList.find(item => item.id === id);
    if (!room) return;
    activeRoom = id; roomRequest = undefined; roomAutoFollow = true; setRoomReplyTo(null);
    controller?.abort(); closeStream();
    dialog.classList.add('room-active'); roomView.hidden = false; list.hidden = true; form.hidden = true;
    openTopTab(id); updateTopTabs(true); toggleDrawer(false);
    renderRoom(room); await refreshRoom();
  }
  function showRoomPicker() {
    document.querySelector('#room-picker-agents-details').open = false;
    const current = activeRoom ? roomList.find(item => item.id === activeRoom) : null;
    const selected = current ? new Set(current.participants.filter(item => item.active).map(item => item.id)) : new Set([activeSession]);
    const available = sessionData.filter(item => ['agent', 'subagent'].includes(item.kind) && !selected.has(item.id));
    roomPickerAgents.replaceChildren(...available.map(item => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = item.id;
      label.append(checkbox, document.createTextNode(`${item.title} · ${item.kind === 'subagent' ? 'подагент' : 'агент'} · ${item.id.slice(-6)}`));
      return label;
    }));
    roomPickerStatus.textContent = available.length ? '' : 'Других зарегистрированных участников нет.';
    document.querySelector('#room-picker-title').textContent = current ? 'Добавить участников' : 'Создать совместную комнату';
    document.querySelector('#room-picker-name-label').hidden = Boolean(current);
    document.querySelector('#room-picker-context-label').hidden = Boolean(current);
    document.querySelector('#room-picker-submit').textContent = current ? 'Добавить в комнату' : 'Создать комнату';
    document.querySelector('#room-picker-name').value = current ? current.title : `${activeAssistantName()} и агенты`;
    document.querySelector('#room-picker-context').value = '';
    roomCreateRequest = undefined;
    roomPicker.showModal();
  }
  document.querySelector('#room-picker-cancel').addEventListener('click', () => roomPicker.close());
  document.querySelector('#room-picker-form').addEventListener('submit', async event => {
    event.preventDefault();
    const ids = [...roomPickerAgents.querySelectorAll('input:checked')].map(input => input.value);
    if (!ids.length) { document.querySelector('#room-picker-agents-details').open = true; roomPickerStatus.textContent = 'Выберите хотя бы одного участника.'; return; }
    const button = document.querySelector('#room-picker-submit'); button.disabled = true;
    try {
      if (activeRoom) {
        for (const id of ids) {
          const response = await fetch(`/api/rooms/${activeRoom}/participants`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_id: id }) });
          const data = await response.json(); if (!response.ok) throw new Error(data.error);
        }
        await refreshRoom();
      } else {
        const input = { source_id: activeSession, participant_ids: ids, title: document.querySelector('#room-picker-name').value, context: document.querySelector('#room-picker-context').value };
        if (!roomCreateRequest || JSON.stringify(input) !== JSON.stringify(roomCreateRequest.input)) roomCreateRequest = { id: crypto.randomUUID(), input };
        const response = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, request_id: roomCreateRequest.id }) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error);
        roomCreateRequest = undefined;
        roomList.push(data.room); roomsLoaded = true; renderRoomList();
        roomPicker.close(); await openRoom(data.room.id);
      }
      roomPicker.close(); await refreshRooms();
    } catch (error) { roomPickerStatus.textContent = error.message || 'Не удалось добавить участника.'; }
    finally { button.disabled = false; }
  });
  document.querySelector('#room-add-agent')?.addEventListener('click', showRoomPicker);
  async function updateRoomSetting(action, payload, id = activeRoom) {
    if (!id) return;
    try {
      const response = await fetch(`/api/rooms/${id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Изменение не сохранено.');
      const index = roomList.findIndex(room => room.id === id);
      if (index >= 0) roomList[index] = { ...roomList[index], ...data.room };
      renderRoomList(); renderTopTabs(sessionData); if (id === activeRoom) renderRoom(data.room);
      roomStatus.textContent = '';
    } catch (error) { roomStatus.textContent = error.message || 'Изменение не сохранено.'; }
  }
  document.querySelector('#room-pin').addEventListener('click', () => {
    const room = roomList.find(item => item.id === activeRoom);
    if (room) { if (closedPinned.delete(room.id)) saveClosedPinned(); updateRoomSetting('pin', { pinned: !room.pinned }); }
  });
  document.querySelector('#room-rename').addEventListener('click', () => {
    const room = roomList.find(item => item.id === activeRoom);
    if (!room) return;
    const title = window.prompt('Новое название комнаты:', room.title);
    if (title !== null && title.trim() && title.trim() !== room.title) updateRoomSetting('rename', { title });
  });
  document.querySelector('#room-delete').addEventListener('click', async () => {
    const room = roomList.find(item => item.id === activeRoom); if (!room) return;
    await deleteRoomFlow(room);
  });
  document.querySelector('.room-menu')?.addEventListener('click', event => {
    if (event.target.closest('button')) document.querySelector('.room-menu').removeAttribute('open');
  });
  document.querySelector('#room-form').addEventListener('submit', event => {
    event.preventDefault();
    const text = roomInput.value.trim(); if (!activeRoom || !text) return;
    const id = activeRoom, files = roomDrafts.get(id) || [];
    const item = { request_id: crypto.randomUUID(), text, to: roomTo.value, files, created: Date.now(), status: 'sending', ...(roomReplyTo ? { reply_to: roomReplyTo.id, ...(roomReplyTo.quote ? { quote: roomReplyTo.quote } : {}) } : {}) };
    if (!roomPending.has(id)) roomPending.set(id, []);
    roomPending.get(id).push(item);
    roomInput.value = ''; roomAutoFollow = true;
    setRoomReplyTo(null);
    roomDrafts.delete(id); renderRoomAttached();
    if (lastRoom?.id === id) renderRoom(lastRoom);
    sendRoomPending(id, item);
  });
  // Fetches one session's messages into historyCache right away (bypassing prefetchTick's batching/delay),
  // so a tab that just went running -> idle has its text cached before the unread badge is even clicked.
  async function prefetchNow(id) {
    try {
      const url = new URL('/api/chat/messages', location.origin); url.searchParams.set('session_id', id); url.searchParams.set('limit', FIRST_LIMIT);
      const revision = historyCache.get(id)?.revision; if (revision) url.searchParams.set('revision', revision);
      const result = await readChatResponse(await fetch(url));
      if (result.ok && (id !== activeSession || !dialog.open)) mergeHistory(id, result.data);
    } catch {}
  }
  // Dot state from server health (ok|busy|degraded|down); without health (old core) — the old running/idle dot.
  const HEALTH_TEXT = { ok: 'Работает, модель отвечает', busy: 'Занят: идёт ход или отвечает медленно', degraded: 'Есть ошибки модели (лимит близок, таймауты)', down: 'Модель недоступна или лимиты исчерпаны' };
  function paintDot(dot, id) {
    const health = HEALTH_TEXT[agentHealth[id]] ? agentHealth[id] : '', running = Boolean(agentActivities[id]);
    if (health) dot.dataset.health = health; else delete dot.dataset.health;
    dot.dataset.running = running ? 'true' : 'false';
    const night = agentNight[id];   // T-SLEEP-1
    if (night) { dot.dataset.sleep = 'night'; return '🌙 Спит с ' + String(night.since || '').slice(11, 16) + ' UTC' + (night.wake_at ? ' до ' + night.wake_at : '') + ': сжимает память; отложено входящих ' + (night.held || 0) + ' — придут при пробуждении'; }
    if (agentSleep.includes(id)) { dot.dataset.sleep = 'true'; return 'Глубокий сон: сообщения от моделей не доставляются'; }
    delete dot.dataset.sleep;
    return health ? HEALTH_TEXT[health] : '';
  }
  function paintBell(bell, id) {
    const pending = agentQuestions[id];
    bell.dataset.pending = pending ? 'true' : 'false';
    if (pending) bell.title = 'Ждёт решения: ' + pending.count + (pending.count === 1 ? ' вопрос' : ' вопроса');
    else bell.removeAttribute('title');
    return pending;
  }
  async function refreshActivity() {
    if ((!dialog.open && drawer.hidden) || document.hidden) return;
    try {
      const { ok, data } = await shared.json('/api/chat/agents/activity');
      if (!ok) return;
      const nextHealth = data.health || {};
      const nextSleep = Array.isArray(data.deep_sleep) ? data.deep_sleep : [];
      const nextNight = data.sleep && typeof data.sleep === 'object' ? data.sleep : {};
      if (JSON.stringify(data.activities) === JSON.stringify(agentActivities) && JSON.stringify(nextHealth) === JSON.stringify(agentHealth) && JSON.stringify(nextSleep) === JSON.stringify(agentSleep) && JSON.stringify(nextNight) === JSON.stringify(agentNight)) return;
      const nextActivities = data.activities || {}, active = activeRoom || activeSession;
      for (const id of openTabIds) if (id !== active && agentActivities[id] === true && nextActivities[id] === false) prefetchNow(id);
      tabUnread = window.NoaChatTabs ? window.NoaChatTabs.nextUnread(agentActivities, nextActivities, openTabIds, active, tabUnread) : tabUnread; saveTabUnread();
      agentActivities = nextActivities; agentHealth = nextHealth; agentSleep = nextSleep; agentNight = nextNight;
      updateTopTabs();
      document.querySelectorAll('.agent-zone-toggle[data-agent-ids]').forEach(btn => {
        const ids = btn.dataset.agentIds ? btn.dataset.agentIds.split(',').filter(Boolean) : [];
        const running = ids.filter(id => agentActivities[id]).length;
        const countEl = btn.querySelector('.agent-zone-count');
        if (countEl) {
          countEl.textContent = ids.length + '/' + running;
          countEl.setAttribute('aria-label', ids.length + ' агентов, ' + running + ' работают');
        }
      });
      const totalEl = document.querySelector('#chat-agent-total');
      if (totalEl && mainAgentIds.length) {
        const totalRunning = mainAgentIds.filter(id => agentActivities[id]).length;
        totalEl.textContent = '(' + mainAgentIds.length + '/' + totalRunning + ')';
        totalEl.setAttribute('aria-label', mainAgentIds.length + ' агентов всего, ' + totalRunning + ' работают');
      }
      agentList.querySelectorAll('button[data-id]').forEach(button => {
        const running = Boolean(agentActivities[button.dataset.id]);
        const dot = button.querySelector('.chat-dot'); const hint = dot ? paintDot(dot, button.dataset.id) : '';
        button.title = hint || (running ? 'Агент сейчас работает' : 'Агент сейчас не работает');
      });
      document.querySelectorAll('#room-participants .room-participant[data-id]').forEach(wrap => {
        const running = Boolean(agentActivities[wrap.dataset.id]);
        const dot = wrap.querySelector('.chat-dot'); const hint = dot ? paintDot(dot, wrap.dataset.id) : '';
        wrap.title = hint || (running ? 'Работает сейчас' : 'Не занят');
      });
    } catch {}
  }
  async function refreshAgentQuestions() {
    if ((!dialog.open && drawer.hidden) || document.hidden) return;
    try {
      const { ok, data } = await shared.json('/api/agent-questions/pending');
      if (!ok) return;
      const nextQuestions = data.sessions || {};
      if (JSON.stringify(nextQuestions) === JSON.stringify(agentQuestions)) return;
      agentQuestions = nextQuestions;
      document.querySelectorAll('.chat-bell').forEach(bell => {
        const id = bell.closest('[data-id]')?.dataset.id;
        if (id) paintBell(bell, id);
      });
    } catch {}
  }
  async function refreshSessions() {
    if (sessionsLoading || creatingSession || deletingSession || renamingAgent) return; sessionsLoading = true;
    const epoch = chatEpoch;
    try {
      // Решение владельца 29.10.2026: шторка всегда запрашивает всех агентов (drawerSessionsUrl, project=all)
      // и группирует по item.project на клиенте — noaResetProjectIfEmpty тут не нужен (данные не фильтруются по project).
      const { ok, data } = await shared.json(drawerSessionsUrl());
      if (!ok) throw new Error(data.error);
      if (epoch === chatEpoch && !deletingSession) renderSessions(data);
    }
    catch (error) { sessionStatus.textContent = error.message || 'Не удалось загрузить сессии.'; }
    finally { sessionsLoading = false; if (window.noaReloadAgents) window.noaReloadAgents(); }
  }
  function changeSession(id, { restore = true, save = true, retriesLeft = 12 } = {}) {
    if (deletingSession || sending || uploading || switching || creatingSession || permissionReplying) {
      // #100: раньше любой вызов (включая клик по «координатор») тихо проигрывал этот guard
      // без следа — сообщения/переключение пропадали без ошибки. Тот же retry, что #133
      // уже применял снаружи вокруг этого вызова, теперь встроен сюда для всех вызовов сразу.
      if (retriesLeft > 0) setTimeout(() => changeSession(id, { restore, save, retriesLeft: retriesLeft - 1 }), 400);
      return;
    }
    chatEpoch++;
    if (save) drafts.set(activeSession, { text: input.value, attached, request });
    activeRoom = ''; dialog.classList.remove('room-active'); roomView.hidden = true; list.hidden = false; form.hidden = false;
    activeSession = id; autoFollow = true; const draft = drafts.get(id); input.value = draft?.text ?? ''; attached = draft?.attached ?? []; request = draft?.request;
    openTopTab(id);
    updateTopTabs(true);
    if (dialog.open) startStream();
    dialog.dataset.sessionId = activeSession || '';  // техник 03.11: banners.js читает текущую сессию при поздней загрузке
    document.dispatchEvent(new CustomEvent("noa:session-change", { detail: { id: activeSession } }));
    renderHeaderIcon();
    updateChatLabels();
    showSessionContext(); showActivity('loading');
    permissionSignature = ''; permissionPanel.replaceChildren(); permissionPanel.hidden = true;
    questionSignature = ''; questionPanel.replaceChildren(); questionPanel.hidden = true;
    outboxFiles = [];
    controller?.abort(); signature = ''; windowStart = null; windowHidden = 0; windowAll = []; modelSignature = ''; currentModel = ''; modelData = undefined; modelSelect.value = ''; variantSelect.value = ''; statusError = false; messageNodes.clear(); list.replaceChildren(); followResize?.disconnect(); followResize?.observe(list); renderAttached(); closeAttachmentMenu(); closeGenerateMenu(); updateAttachmentMenu(); updateGenerateMenu();
    document.querySelector('#chat-current-model').textContent = 'Модель: проверяю…';
    if (restore) restoreHistory();
    document.querySelectorAll('#chat-list button[data-id], #chat-agent-list button[data-id]').forEach(button => {
      const current = button.dataset.id === id;
      button.classList.toggle('active', current);
      if (current) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
    });
    const active = sessionData.find(item => item.id === id);
    sessionStatus.textContent = active?.kind === 'chat' ? 'Обычный чат: вопрос — ответ, без заданий.' : 'Агенты выполняют работу: дубляж, сборки, задачи.';
    const modelLabel = document.querySelector('#chat-model-session');
    if (modelLabel) modelLabel.textContent = active ? `Модель: ${active.main ? mainTitle : active.title} — действует только на его ответы` : 'Модель выбранного чата';
    refresh(); refreshModels(); refreshCapabilities();
    toggleDrawer(false);
  }
  async function createPlainChat() {
    const title = `Чат ${new Date().toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ })}`;
    const response = await fetch('/api/chat/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
    const data = await response.json(); if (!response.ok) throw new Error(data.error);
    renderSessions({ ...data, main_id: data.sessions[0].id });
    return data.session;
  }
  const newAgent = document.querySelector('#chat-new-agent');
  const agentWizard = document.querySelector('#agent-wizard');
  const wizardForm = document.querySelector('#agent-wizard-form');
  const wizardStepNum = document.querySelector('#agent-wizard-step-num');
  const wizardZoneInput = document.querySelector('#agent-wizard-zone');
  const wizardZonesList = document.querySelector('#agent-wizard-zones');
  const wizardNameInput = document.querySelector('#agent-wizard-name');
  const wizardNameHint = document.querySelector('#agent-wizard-name-hint');
  const wizardReports = document.querySelector('#agent-wizard-reports');
  const wizardSummary = document.querySelector('#agent-wizard-summary');
  const wizardStatusText = document.querySelector('#agent-wizard-status-text');
  const wizardBack = document.querySelector('#agent-wizard-back');
  const wizardNext = document.querySelector('#agent-wizard-next');
  const wizardSubmit = document.querySelector('#agent-wizard-submit');
  const WIZARD_STEPS = 6;
  let wizardStep = 1, wizardNameTouched = false, wizardSuggestedName = '', wizardNameRequest = 0;
  function showWizardStep(step) {
    wizardStep = step;
    wizardStepNum.textContent = String(step);
    for (const section of wizardForm.querySelectorAll('[data-step]')) section.hidden = Number(section.dataset.step) !== step;
    wizardBack.hidden = step === 1;
    wizardNext.hidden = step === WIZARD_STEPS;
    wizardSubmit.hidden = step !== WIZARD_STEPS;
    wizardStatusText.textContent = '';
    if (step === WIZARD_STEPS) renderWizardSummary();
  }
  async function refreshWizardNameSuggestion() {
    const requestId = ++wizardNameRequest;
    try {
      const response = await fetch(`/api/chat/agent/name-suggest?zone=${encodeURIComponent(wizardZoneInput.value.trim())}`);
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      if (requestId !== wizardNameRequest) return;
      wizardZonesList.replaceChildren(...(data.zones || []).map(zone => { const option = document.createElement('option'); option.value = zone; return option; }));
      wizardSuggestedName = data.name || '';
      if (!wizardNameTouched) { wizardNameInput.value = wizardSuggestedName; wizardNameHint.textContent = wizardSuggestedName ? `Подобрано автоматически: ${wizardSuggestedName}` : ''; }
      else wizardNameHint.textContent = wizardSuggestedName ? `Предложение: ${wizardSuggestedName}` : '';
    } catch (error) { if (requestId === wizardNameRequest) wizardNameHint.textContent = error.message || 'Не удалось подобрать имя.'; }
  }
  function wizardReportsOptions() {
    const available = sessionData.filter(item => item.kind === 'agent');
    wizardReports.replaceChildren(document.querySelector('#agent-wizard-reports-details summary'));
    wizardReports.append(...available.map(item => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = item.id;
      label.append(checkbox, document.createTextNode(` ${item.title} · ${item.id.slice(-6)}`));
      return label;
    }));
  }
  function wizardValues() {
    const reports_to = [...wizardReports.querySelectorAll('input:checked')].map(input => input.value);
    return {
      title: wizardNameInput.value.trim() || undefined,
      zone: wizardZoneInput.value.trim() || undefined,
      engine: document.querySelector('#agent-wizard-engine').value,
      project: document.querySelector('#agent-wizard-project').value || undefined,
      kit: document.querySelector('#agent-wizard-kit').value.trim() || undefined,
      forbidden: document.querySelector('#agent-wizard-forbidden').value.trim() || undefined,
      reports_to,
      push_access: document.querySelector('#agent-wizard-push').value,
      push_extra: document.querySelector('#agent-wizard-push-extra').value.trim() || undefined,
      status: document.querySelector('#agent-wizard-status').value,
    };
  }
  function renderWizardSummary() {
    const values = wizardValues();
    const engineLabel = values.engine === 'claude' ? 'Claude Code' : 'OpenCode';
    const projectLabel = !values.project ? 'Без отдела' : (typeof window.NOADepartments?.label === "function" ? window.NOADepartments.label(values.project) : values.project);
    const pushLabel = values.push_access === 'important' ? 'важные уведомления' : 'нет';
    const statusLabel = values.status === 'paused' ? 'на паузе' : 'активен';
    const reportsLabel = values.reports_to.length
      ? values.reports_to.map(id => sessionData.find(item => item.id === id)?.title || id).join(', ')
      : 'никому (только владельцу)';
    const rows = [
      ['Имя', values.title || wizardSuggestedName || '—'],
      ['Зона', values.zone || '—'],
      ['Движок', engineLabel],
      ['Проект', projectLabel],
      ['Kit', values.kit || '—'],
      ['Запрещено', values.forbidden || '—'],
      ['Подчиняется', reportsLabel],
      ['Push-доступ', pushLabel],
      ['Push — дополнительно', values.push_extra || '—'],
      ['Статус', statusLabel],
    ];
    wizardSummary.replaceChildren(...rows.map(([label, value]) => { const row = document.createElement('p'); row.textContent = `${label}: ${value}`; return row; }));
  }
  function fillWizardProjectOptions() {
    const select = document.querySelector('#agent-wizard-project');
    const deps = typeof window.NOADepartments?.list === 'function' ? window.NOADepartments.list() : [];
    // владелец 13.11.2026: агента можно создать без отдела — пункт «Без отдела» первый и выбран по умолчанию
    // (defaultSelected переживает wizardForm.reset()); пустой project не отправляется, сервер кладёт агента в default.
    const none = Object.assign(document.createElement('option'), { value: '', textContent: 'Без отдела', defaultSelected: true, selected: true });
    select.replaceChildren(none, ...deps.filter(d => d.id && d.id !== 'default').map(d => Object.assign(document.createElement('option'), { value: d.id, textContent: d.name })));
  }
  function openAgentWizard() {
    wizardStep = 1; wizardNameTouched = false; wizardSuggestedName = '';
    fillWizardProjectOptions();
    wizardForm.reset();
    wizardReportsOptions();
    showWizardStep(1);
    refreshWizardNameSuggestion();
    agentWizard.showModal();
  }
  wizardNameInput.addEventListener('input', () => { wizardNameTouched = true; });
  wizardZoneInput.addEventListener('change', refreshWizardNameSuggestion);
  document.querySelector('#agent-wizard-cancel').addEventListener('click', () => agentWizard.close());
  wizardNext.addEventListener('click', () => { if (wizardStep < WIZARD_STEPS) showWizardStep(wizardStep + 1); });
  wizardBack.addEventListener('click', () => { if (wizardStep > 1) showWizardStep(wizardStep - 1); });
  wizardForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (creatingSession) return;
    const values = wizardValues();
    const title = values.title || wizardSuggestedName;
    if (!title) { wizardStatusText.textContent = 'Не удалось подобрать имя. Укажите имя вручную.'; showWizardStep(1); return; }
    creatingSession = true; wizardSubmit.disabled = true; wizardStatusText.textContent = 'Создаю нового агента и его папку…';
    try {
      const payload = { kind: 'agent', ...values, title };
      const response = await fetch('/api/chat/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      renderSessions(data); changeSession(data.session.id);
      agentWizard.close();
      sessionStatus.textContent = 'Агент создан и работает в своей папке.';
    } catch (error) { wizardStatusText.textContent = error.message || 'Не удалось создать агента.'; wizardStatusText.scrollIntoView({ block: 'nearest' }); }
    finally { creatingSession = false; wizardSubmit.disabled = false; }
  });
  newAgent.addEventListener('click', () => {
    if (creatingSession || sending || uploading || switching || permissionReplying) return;
    openAgentWizard();
  });
  let mainId = '';
  const renameForm = document.querySelector('#chat-rename-form');
  const renameInput = document.querySelector('#chat-rename-input');
  const renameStatus = document.querySelector('#chat-rename-status');
  document.querySelector('#chat-rename').addEventListener('click', () => { renameForm.hidden = false; renameInput.value = mainTitle; renameStatus.textContent = ''; renameInput.focus(); });
  document.querySelector('#chat-rename-cancel').addEventListener('click', () => { renameForm.hidden = true; renameStatus.textContent = ''; });
  renameForm.addEventListener('submit', async event => {
    event.preventDefault();
    renameStatus.textContent = 'Сохраняю…';
    try {
      const response = await fetch('/api/chat/agent/name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: renameInput.value }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      applyMainTitle(data.main_title); renameForm.hidden = true; renameStatus.textContent = '';
    } catch (error) { renameStatus.textContent = error.message || 'Не удалось сохранить имя.'; }
  });
  const drawerHome = document.querySelector('#side-backdrop');
  function dockDrawer() {
    // Inside an open modal dialog the body-level drawer would fall behind the
    // top layer, so dock it into the dialog while chatting and back afterwards.
    if (dialog.open) dialog.append(drawerBackdrop, drawer);
    else drawerHome.after(drawerBackdrop, drawer);
  }
  // Task C (non-modal show() for the floating window) caused #61 (chat drifts off-viewport
  // on desktop) because outside the top layer position:fixed is no longer reliable. Reverted
  // to always showModal() until that's redone more carefully.
  function openChatDialog() {
    dialog.showModal();
  }
  async function openChat(mode) {
    if (fab) fab.hidden = true;
    chatStarted = true; saveFabState(null);
    openChatDialog(); dockDrawer(); document.body.classList.add('chat-visible'); fitViewport();   // the drawer opens only from ☰ (owner 06.10)
    try { const saved = JSON.parse(localStorage.getItem('noa-chat-sessions-v1')); if (Array.isArray(saved?.sessions)) renderSessions(saved); } catch {}
    restoreHistory(); await refreshSessions();
    if ((sessionData.find(item => item.id === activeSession)?.kind || 'agent') === 'chat') activeSession = mainId;
    if (mode) {
      try { localStorage.setItem('noa-chat-mode', mode); } catch {}
      if (mode === 'chat') {
        try {
          let target = sessionData.find(item => (item.kind || 'agent') === 'chat');
          if (!target) { creatingSession = true; target = await createPlainChat(); creatingSession = false; }
          if (target.id !== activeSession) changeSession(target.id);
        } catch (error) { sessionStatus.textContent = error.message || 'Не удалось открыть чат.'; creatingSession = false; }
      } else if (mainId && activeSession !== mainId) changeSession(mainId);
    }
    refresh(); refreshModels(); refreshCapabilities(); refreshActivity(); refreshAgentQuestions(); refreshRooms();
    openTopTab(activeSession);
    startStream();
    // Text and status arrive immediately over SSE. Polling is only a slow
    // recovery path; models are refreshed on open, session change or an
    // explicit settings change instead of on every tick.
    clearInterval(timer);
    timer = setInterval(() => { if (document.hidden) return; if (activeRoom) { refreshRoom(); refreshActivity(); } else { refresh(); refreshSessions(); refreshActivity(); } refreshAgentQuestions(); refreshRooms(); }, 10_000);
  }
  const fileInput = document.querySelector('#chat-files');
  const attachButton = document.querySelector('#chat-attach-button');
  const attachMenu = document.querySelector('#chat-attach-menu');
  const generateButton = document.querySelector('#chat-generate-button');
  const generateMenu = document.querySelector('#chat-generate-menu');
  const generateHint = document.querySelector('#chat-generate-hint');
  const attachedList = document.querySelector('#chat-attached');
  let attached = [], uploading = false;
  const currentAttachmentModel = () => modelData?.models.find(item => item.id === modelData.current?.id && item.providerID === modelData.current?.providerID);
  function updateAttachmentMenu() {
    const modes = currentAttachmentModel()?.input || [];
    for (const button of attachMenu.querySelectorAll('button[data-kind]')) {
      if (button.dataset.kind === 'large') { button.disabled = sending || switching; button.title = 'Любой файл до 2 ГБ: загрузка частями с докачкой'; continue; }
      if (button.dataset.kind === 'agent') {
        button.disabled = !['agent', 'subagent'].includes(sessionData.find(item => item.id === activeSession)?.kind) || sending || uploading;
        button.title = button.disabled ? 'Откройте чат агента или подагента' : 'Создать совместную комнату';
        continue;
      }
      // Any file type (owner, 2026-10-07): what the model cannot take directly reaches the agent as a server path.
      button.disabled = uploading || sending || switching;
      button.title = button.dataset.kind === 'image' && !modes.includes('image') ? 'Модель не видит изображения: агент получит путь к файлу' : '';
    }
  }
  function closeAttachmentMenu() { attachMenu.hidden = true; attachButton.setAttribute('aria-expanded', 'false'); }
  let generationCaps = null;
  function updateGenerateMenu() {
    const output = currentAttachmentModel()?.output || [];
    for (const button of generateMenu.querySelectorAll('button[data-output]')) {
      // Images: our own generator (Cloudflare Workers AI) for any chat model; audio/video: no free option — unavailable.
      // Pictures and video: the server generation registry decides (the same for Claude and OpenCode agents), not the chat model.
      if (['image', 'video'].includes(button.dataset.output)) {
        const info = generationCaps?.kinds?.[button.dataset.output], label = button.dataset.output === 'image' ? '🖼 Картинка' : '🎬 Видео';
        button.disabled = switching || (generationCaps ? !info?.available && button.dataset.output === 'image' : false);
        button.textContent = generationCaps && !info?.available ? `${label} · недоступно` : label;
        button.title = !generationCaps ? 'Проверяю сервисы генерации…' : info?.available ? `Сервис: ${info.providers.find(p => p.id === info.selected)?.title || info.selected}` : info?.reason || 'Недоступно';
        continue;
      }
      if (button.dataset.output === 'audio') { button.disabled = true; button.title = 'Недоступно: сервис не подключён'; continue; }
      const supported = output.includes(button.dataset.output);
      const implemented = button.dataset.output === 'text';
      button.disabled = !supported || !implemented || switching;
      button.title = !supported ? 'Текущая модель не поддерживает этот формат вывода' : implemented ? 'Напишите запрос и отправьте сообщение' : 'Модель заявляет поддержку, но вывод этого формата через сайт пока не подключён';
    }
    generateHint.textContent = 'Картинки и видео делает сервер — для любого агента; сервис выбирается ⚙ в окне генерации.';
  }
  function closeGenerateMenu() { generateMenu.hidden = true; generateButton.setAttribute('aria-expanded', 'false'); }
  function fileCard(file, tray = false) {
    const card = document.createElement('div'); card.className = 'chat-file-card';
    const url = file.url ? file.url + (file.url.includes('?') ? '&' : '?') + `session_id=${encodeURIComponent(activeSession)}` : `/api/chat/files/${encodeURIComponent(file.id)}`;
    const mime = file.previewMime ?? (['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4', 'video/mp4', 'video/webm'].includes(file.mime) ? file.mime : null);
    if (mime?.startsWith('image/')) {
      const image = document.createElement('img'); image.src = url; image.alt = file.name; image.loading = 'lazy';
      image.addEventListener('load', () => { if (list.contains(image)) keepFollowing(); }, { once: true });
      const link = document.createElement('a'); link.href = url; link.target = '_blank'; link.rel = 'noopener'; link.append(image); card.append(link);
    } else if (mime?.startsWith('audio/') || mime?.startsWith('video/')) {
      const media = document.createElement(mime.startsWith('audio/') ? 'audio' : 'video'); media.src = url; media.controls = true; media.preload = 'metadata';
      if (media.tagName === 'VIDEO') media.playsInline = true;
      media.addEventListener('error', () => { caption.textContent += ' · браузер не поддерживает этот кодек; скачайте файл'; }, { once: true }); card.append(media);
    }
    const extension = /\.([^.]+)$/.exec(file.name)?.[1]?.toUpperCase();
    const caption = document.createElement('p'); caption.textContent = `${file.name} · ${extension || file.mime || 'без расширения'} · ${(file.size / 1024 / 1024).toFixed(2)} МБ`; card.append(caption);
    if (!tray) {
      const download = document.createElement('a'); download.href = url + (url.includes('?') ? '&' : '?') + 'download=1'; download.textContent = 'Скачать'; download.download = file.name; card.append(download);
    }
    return card;
  }
  let pendingName = '', pendingPct = -1;
  function renderAttached() {
    attachedList.replaceChildren();
    for (const file of attached) {
      const item = document.createElement('li'); item.append(fileCard(file, true));
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Убрать из сообщения'; remove.disabled = sending;
      remove.addEventListener('click', () => { attached = attached.filter(value => value.id !== file.id); request = undefined; renderAttached(); });
      item.append(remove); attachedList.append(item);
    }
    if (pendingName) attachedList.append(uploadingItem(pendingName, pendingPct));
  }
  async function uploadFiles(files) {
    if (uploading || sending) return;
    if (attached.length + files.length > 5 || files.some(file => file.size > 100 * 1024 * 1024 || !file.size)) { note('Можно прикрепить до 5 непустых файлов по 100 МБ. Для больших — «Большой файл».', true); return; }
    uploading = true; fileInput.disabled = true; attachButton.disabled = true; send.disabled = true;
    updateAttachmentMenu();
    let rest = files;
    try {
      for (const file of files) {
        rest = files.slice(files.indexOf(file));
        note(`Сохраняю ${file.name}…`); pendingName = file.name; pendingPct = 0; renderAttached();
        const response = await postFileRetry(file, (pct, ...bytes) => {
          if (pendingPct >= 100 !== pct >= 100) note(pct >= 100 ? `Сохраняю ${file.name} на сервере…` : `Сохраняю ${file.name}…`);
          pendingPct = pct; paintUpload(attachedList, file.name, pct, ...bytes);
        });
        if (response.status === 401) throw new Error('Сессия входа истекла. Войдите снова и повторите загрузку.');
        const result = await readChatResponse(response); if (!result.ok) throw new Error(describeChatResponse(result, 'Не удалось загрузить файл.'));
        const data = result.data;
        pendingName = ''; rest = files.slice(files.indexOf(file) + 1); attached.push(data.file); request = undefined; renderAttached();
      }
      note('Вложения сохранены. Нажмите «Отправить», чтобы передать их выбранному агенту.');
    } catch (error) {
      note(error.message || 'Не удалось загрузить файл.', true);
      if (error.network && rest.length) { const left = rest; addRetryButton(status, () => uploadFiles(left)); }
    }
    finally { uploading = false; if (pendingName) { pendingName = ''; renderAttached(); } fileInput.disabled = false; attachButton.disabled = false; send.disabled = sending || switching; updateAttachmentMenu(); }
  }
  attachButton.addEventListener('click', () => { closeGenerateMenu(); attachMenu.hidden = !attachMenu.hidden; attachButton.setAttribute('aria-expanded', String(!attachMenu.hidden)); updateAttachmentMenu(); });
  attachMenu.addEventListener('click', event => {
    const button = event.target.closest('button[data-kind]');
    if (!button || button.disabled) return;
    if (button.dataset.kind === 'agent') { closeAttachmentMenu(); showRoomPicker(); return; }
    if (button.dataset.kind === 'large') { closeAttachmentMenu(); window.noaLargeUpload?.pick(activeSession); return; }
    fileInput.accept = ({ image: 'image/png,image/jpeg,image/gif,image/webp', video: 'video/*', audio: 'audio/*', file: '' })[button.dataset.kind];
    closeAttachmentMenu(); fileInput.click();
  });
  async function refreshGenerationCaps() {
    try { const response = await fetch(chatEndpoint('/api/chat/generate/capabilities')); if (response.ok) generationCaps = await response.json(); } catch {}
    updateGenerateMenu();
  }
  generateButton.addEventListener('click', () => { closeAttachmentMenu(); generateMenu.hidden = !generateMenu.hidden; generateButton.setAttribute('aria-expanded', String(!generateMenu.hidden)); updateGenerateMenu(); if (!generateMenu.hidden) refreshGenerationCaps(); });
  generateMenu.addEventListener('click', event => {
    const button = event.target.closest('button[data-output]');
    if (button && !button.disabled && ['image', 'video'].includes(button.dataset.output)) { closeGenerateMenu(); window.noaGenImage?.open(input.value, button.dataset.output); return; }
    if (!button || button.disabled || button.dataset.output !== 'text') return;
    closeGenerateMenu(); input.focus();
  });
  document.addEventListener('click', event => { if (!event.target.closest('.chat-attach-wrap')) closeAttachmentMenu(); if (!event.target.closest('.chat-generate-wrap')) closeGenerateMenu(); });
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape' && (!attachMenu.hidden || !generateMenu.hidden)) { event.preventDefault(); event.stopPropagation(); if (!attachMenu.hidden) { closeAttachmentMenu(); attachButton.focus(); } else { closeGenerateMenu(); generateButton.focus(); } } });
  fileInput.addEventListener('change', () => { const files = [...fileInput.files]; fileInput.value = ''; uploadFiles(files); });
  dialog.addEventListener('paste', event => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length) { event.preventDefault(); uploadFiles(files); }
  });
  dialog.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); dialog.classList.add('chat-drop'); } });
  dialog.addEventListener('dragleave', () => dialog.classList.remove('chat-drop'));
  dialog.addEventListener('drop', event => { event.preventDefault(); dialog.classList.remove('chat-drop'); const files = [...event.dataTransfer.files]; if (files.length) uploadFiles(files); });
  const modelForm = document.querySelector('#chat-model-form');
  const modelSearch = document.querySelector('#chat-model-search');
  const modelSelect = document.querySelector('#chat-model');
  const variantSelect = document.querySelector('#chat-model-variant');
  const modelApply = document.querySelector('#chat-model-apply');
  const modelStatus = document.querySelector('#chat-model-status');
  const modelCapabilities = document.createElement('p'); modelCapabilities.id = 'chat-model-capabilities'; modelCapabilities.setAttribute('role', 'status'); modelStatus.after(modelCapabilities);
  let modelsLoading = false, switching = false, modelSignature = '', currentModel = '', modelFilter = '';
  let modelData;
  const providerName = id => ({ openai: 'OpenAI', opencode: 'OpenCode', anthropic: 'Anthropic (подписка)' })[id] || id;
  const modelKey = model => JSON.stringify({ id: model.id, providerID: model.providerID, ...(model.variant !== undefined ? { variant: model.variant } : {}) });
  const matchesModelFilter = model => !modelFilter || `${model.name} ${model.id} ${providerName(model.providerID)} ${model.providerID} ${(model.variants || []).map(variant => `${variant.name} ${variant.id}`).join(' ')}`.toLowerCase().includes(modelFilter);
  function selectedModel() {
    if (!modelSelect.value) return null;
    return { ...JSON.parse(modelSelect.value), ...(variantSelect.value ? { variant: variantSelect.value } : {}) };
  }
  function selectedModelInfo() {
    const selected = selectedModel();
    return modelData?.models.find(item => item.id === selected?.id && item.providerID === selected?.providerID);
  }
  function displayModelCapabilities() {
    const model = selectedModelInfo();
    if (!model) { modelCapabilities.textContent = 'Выберите модель, чтобы увидеть поддерживаемые форматы.'; return; }
    if (model.providerID === 'anthropic') { modelCapabilities.textContent = model.unavailable ? 'Claude Code на сервере сейчас не авторизован: выбор недоступен.' : 'Claude Code через нашу подписку Anthropic (вход claude.ai на сервере): текстовые сообщения; вложения пока не поддерживаются. История агента сохраняется, обратно — выбором любой модели OpenCode/OpenAI.'; return; }
    const inputModes = model.input || [];
    modelCapabilities.textContent = `По каталогу OpenCode: вход — ${inputModes.join(', ') || 'не указано'}; выход — ${(model.output || []).join(', ') || 'не указано'}. Через сайт передаются изображения PNG/JPEG/GIF/WebP и текстовые файлы до 20 МБ; PDF, аудио и видео пока недоступны.`;
  }
  function updateModelApply() { const selected = selectedModel(); modelApply.disabled = switching || !selected || modelKey(selected) === currentModel; }
  function renderVariants(preferred = '') {
    const selected = modelSelect.value ? JSON.parse(modelSelect.value) : null;
    const model = modelData?.models.find(item => item.id === selected?.id && item.providerID === selected?.providerID);
    variantSelect.replaceChildren();
    const automatic = document.createElement('option'); automatic.value = ''; automatic.textContent = 'По умолчанию'; variantSelect.append(automatic);
    const variants = (model?.variants ?? []).filter(variant => !modelFilter || `${variant.name} ${variant.id}`.toLowerCase().includes(modelFilter));
    for (const variant of variants) { const option = document.createElement('option'); option.value = variant.id; option.textContent = variant.name; variantSelect.append(option); }
    variantSelect.value = [...variantSelect.options].some(option => option.value === preferred) ? preferred : '';
    variantSelect.disabled = !model || !model.variants.length || switching;
    updateModelApply();
  }
  function renderModelOptions(preferred) {
    modelSelect.replaceChildren();
    const filtered = modelData.models.filter(matchesModelFilter);
    for (const providerID of [...new Set(filtered.map(model => model.providerID))].sort()) {
      const group = document.createElement('optgroup'); group.label = providerName(providerID);
      for (const model of filtered.filter(item => item.providerID === providerID)) {
        const option = document.createElement('option'); option.value = modelKey(model); option.textContent = model.name; group.append(option);
      }
      modelSelect.append(group);
    }
    const key = preferred ? modelKey({ id: preferred.id, providerID: preferred.providerID }) : '';
    if ([...modelSelect.options].some(option => option.value === key)) modelSelect.value = key;
    else { const empty = document.createElement('option'); empty.value = ''; empty.textContent = modelSelect.options.length ? 'Выберите модель' : (modelFilter ? 'Ничего не найдено' : 'Выберите провайдера'); modelSelect.prepend(empty); modelSelect.value = ''; }
    modelSelect.disabled = !modelSelect.options.length || switching;
    renderVariants(preferred?.variant ?? '');
    displayModelCapabilities();
  }
  function renderModels(data) {
    const next = JSON.stringify(data);
    if (next === modelSignature) return;
    const previous = selectedModel();
    const dirty = previous && modelKey(previous) !== currentModel;
    modelData = data;
    const activeModel = data.models.find(item => item.id === data.current?.id && item.providerID === data.current?.providerID);
    document.querySelector('#chat-current-model').textContent = data.current
      ? `Модель: ${activeModel?.name || `${data.current.providerID}/${data.current.id}`}${data.current.variant ? ` · ${data.current.variant}` : ''}`
      : 'Модель: по умолчанию';
    currentModel = data.current ? modelKey(data.current) : '';
    renderModelOptions(dirty ? previous : data.current);
    updateAttachmentMenu(); updateGenerateMenu();
    modelStatus.textContent = `Текущая: ${data.current ? `${data.current.providerID}/${data.current.id}${data.current.variant ? ` · ${data.current.variant}` : ''}` : 'по умолчанию'}. Изменение действует на следующие ответы общей сессии, не на голоса ElevenLabs.`;
    if (data.engine === 'claude') {
      document.querySelector('#chat-current-model').textContent = 'Модель: Claude Code · подписка Anthropic';
      modelStatus.textContent = 'Сейчас отвечает Claude Code через нашу подписку Anthropic. Чтобы вернуться, выберите любую модель OpenCode/OpenAI — история сохранится.';
    }
    modelSignature = next;
  }
  async function refreshModels() {
    if (modelsLoading || switching || !dialog.open) return;
    modelsLoading = true;
    const session = activeSession;
    try {
      const response = await fetch(chatEndpoint('/api/chat/models')); const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (session === activeSession) renderModels(data);
    } catch (error) { if (session === activeSession) { modelData = undefined; document.querySelector('#chat-current-model').textContent = 'Модель: не удалось проверить'; updateAttachmentMenu(); updateGenerateMenu(); modelStatus.textContent = error.message || 'Не удалось загрузить модели.'; } }
    finally { modelsLoading = false; if (session !== activeSession && dialog.open) refreshModels(); }
  }
  let capabilitiesLoading = false;
  async function refreshCapabilities() {
    if (capabilitiesLoading || !dialog.open || !activeSession) return;
    capabilitiesLoading = true;
    const session = activeSession;
    const note = document.querySelector('#chat-capabilities');
    try {
      const response = await fetch(chatEndpoint('/api/chat/capabilities')); const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (session !== activeSession || !note) return;
      if (data.generation) { generationCaps = data.generation; updateGenerateMenu(); }
      const parts = [`текст: ${data.text ? 'да' : 'нет'}`, `картинки на вход: ${data.image_input ? 'да' : 'нет'}`, `генерация картинок (✨, сервер): ${data.image_output ? 'да' : 'нет'}`, `генерация видео: ${data.video_output ? 'да' : 'нет — сервис не подключён'}`];
      note.textContent = `Возможности подключения (проверено ${data.models_checked} моделей): ${parts.join(' · ')}. ${data.note || ''}`;
    } catch (error) { if (note && session === activeSession) note.textContent = error.message || 'Не удалось проверить возможности генерации.'; }
    finally { capabilitiesLoading = false; }
  }
  modelSelect.addEventListener('change', () => { const selected = modelSelect.value ? JSON.parse(modelSelect.value) : null; const current = modelData?.current; renderVariants(selected?.id === current?.id && selected?.providerID === current?.providerID ? current.variant : ''); displayModelCapabilities(); });
  variantSelect.addEventListener('change', updateModelApply);
  modelSearch.addEventListener('input', () => {
    modelFilter = modelSearch.value.trim().toLowerCase();
    if (modelData) renderModelOptions(selectedModel() ?? modelData.current);
  });
  document.addEventListener('noa-providers-updated', () => { modelSignature = ''; refreshModels(); });
  modelForm.addEventListener('submit', async event => {
    event.preventDefault(); if (switching || !modelSelect.value) return;
    switching = true; modelApply.disabled = true; modelSelect.disabled = true; variantSelect.disabled = true; send.disabled = true;
    closeAttachmentMenu(); closeGenerateMenu(); updateAttachmentMenu(); updateGenerateMenu();
    modelStatus.textContent = 'Переключаю модель…';
    try {
      const response = await fetch(chatEndpoint('/api/chat/models'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: selectedModel() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      modelSignature = ''; currentModel = ''; modelSelect.value = ''; variantSelect.value = ''; renderModels(data);
      // Choosing Anthropic or back switches the agent's engine: refresh badges/engine-dependent controls.
      if (typeof refreshSessions === 'function') refreshSessions();
    } catch (error) { modelStatus.textContent = error.message || 'Не удалось переключить модель.'; modelSignature = ''; }
    finally { switching = false; modelSelect.disabled = !modelSelect.value; renderVariants(variantSelect.value); send.disabled = sending || uploading; updateAttachmentMenu(); updateGenerateMenu(); }
  });
  let timer, loading = false, sending = false, request, controller;
  let signature = '', statusError = false, statusErrorKind = '';
  const messageNodes = new Map();
  const chatSwipeText = new WeakMap(); // .chat-message -> raw text, quoted by swipe-to-reply
  // Follow new and streaming messages only while the reader stays at the bottom;
  // scrolling up turns it off and keeps the position, returning down turns it on.
  const nearBottom = node => node.scrollHeight - node.scrollTop - node.clientHeight < 90;
  let autoFollow = true;
  list.addEventListener('scroll', () => { autoFollow = nearBottom(list); }, { passive: true });
  // History window (owner, 7.10): show the last hour (or the last hour of
  // activity when the chat was quiet); older messages appear while scrolling up.
  const HOUR = 3600000, MORE_MIN = 20;
  let windowStart = null, windowHidden = 0, windowLoading = false, windowAll = [];
  function windowMessages(messages) {
    if (!messages.length) { windowHidden = 0; return messages; }
    if (windowStart === null) {
      const newest = Math.max(...messages.map(message => Number(message.created) || 0));
      windowStart = (newest >= Date.now() - HOUR ? Date.now() : newest) - HOUR;
    }
    windowAll = messages;
    const shown = messages.filter(message => !(Number(message.created) < windowStart));
    windowHidden = messages.length - shown.length;
    return shown;
  }
  // The server sends only the last messages (has_more); older pages come with before= once the local window is used up.
  const olderPages = new Map();
  const serverMore = () => Boolean(historyCache.get(activeSession)?.has_more) && olderPages.get(activeSession)?.more !== false;
  function withOlder(messages) {
    const page = olderPages.get(activeSession);
    if (!page?.messages.length) return messages;
    const seen = new Set(messages.map(message => message.id));
    return [...page.messages.filter(message => !seen.has(message.id)), ...messages];
  }
  async function loadServerOlder() {
    const session = activeSession, page = olderPages.get(session) || { messages: [], more: true };
    const oldest = page.messages[0] || historyCache.get(session)?.messages?.[0];
    if (!oldest?.id) return;
    windowLoading = true;
    try {
      const url = new URL('/api/chat/messages', location.origin); if (session) url.searchParams.set('session_id', session);
      url.searchParams.set('before', oldest.id); url.searchParams.set('limit', '300');
      const result = await readChatResponse(await fetch(url));
      if (session !== activeSession) return;
      olderPages.set(session, result.ok ? { messages: [...result.data.messages, ...page.messages], more: Boolean(result.data.has_more) } : { ...page, more: false });
    } catch { if (session === activeSession) olderPages.set(session, { ...page, more: false }); }
    finally { windowLoading = false; }
    if (session === activeSession) { signature = ''; render(historyCache.get(session) || { messages: [] }); loadOlder(); }
  }
  function loadOlder() {
    if (windowLoading || list.hidden || !list.clientHeight) return;
    if (!windowHidden) { if (serverMore()) loadServerOlder(); return; }
    windowLoading = true;
    const older = windowAll.filter(message => Number(message.created) < windowStart).map(message => Number(message.created)).sort((a, b) => b - a);
    // One more hour back, but at least MORE_MIN messages per step.
    windowStart = Math.min(windowStart - HOUR, older[Math.min(MORE_MIN, older.length) - 1]);
    const fromBottom = list.scrollHeight - list.scrollTop;
    signature = ''; render(historyCache.get(activeSession) || { messages: [] });
    list.scrollTop = list.scrollHeight - fromBottom;
    windowLoading = false;
  }
  list.addEventListener('scroll', () => { if (list.scrollTop < 150) loadOlder(); }, { passive: true });
  function keepFollowing() { if (autoFollow && !list.hidden) list.scrollTop = list.scrollHeight; }
  // Messages that grow after rendering (markdown, images, fonts) keep the view at the bottom while following;
  // browser scroll anchoring is off for the list (chat-layout.css), so such growth never looks like the reader scrolling up.
  const followResize = window.ResizeObserver ? new ResizeObserver(() => keepFollowing()) : null;
  followResize?.observe(list);
  function note(text, error = false, kind = '') { statusError = error; statusErrorKind = kind; status.textContent = text; status.classList.toggle('error', error); }
  function textWithLinks(target, text) {
    // Own images (![caption](/api/chat/files/<uuid>)) are shown inline; everything else stays plain text.
    const parts = window.NoaChatImages ? window.NoaChatImages.imageParts(text) : [{ type: 'text', text }];
    for (const part of parts) part.type === 'image' ? target.append(inlineImage(part)) : plainWithLinks(target, part.text);
  }
  function inlineImage({ alt, src }) {
    const url = `${src}?session_id=${encodeURIComponent(activeSession)}`;
    const figure = document.createElement('figure'); figure.className = 'chat-inline-image';
    const link = document.createElement('a'); link.href = url; link.target = '_blank'; link.rel = 'noopener'; link.title = 'Открыть полностью';
    const image = document.createElement('img'); image.src = url; image.alt = alt || 'Картинка'; image.loading = 'lazy';
    image.addEventListener('load', () => { if (list.contains(image)) keepFollowing(); }, { once: true });
    image.addEventListener('error', () => { figure.classList.add('broken'); caption.textContent = `${alt ? alt + ' · ' : ''}картинка недоступна`; }, { once: true });
    link.append(image);
    const caption = document.createElement('figcaption');
    if (alt) caption.append(document.createTextNode(alt + ' · '));
    const save = document.createElement('a'); save.href = `${url}&download=1`; save.textContent = 'скачать'; save.setAttribute('download', '');
    caption.append(save);
    figure.append(link, caption);
    return figure;
  }
  // «Копировать»: the clipboard (https/localhost) or the old selection fallback; the toast «Скопировано».
  function toast(text) {
    let node = document.querySelector('#chat-toast');
    if (!node) { node = document.createElement('div'); node.id = 'chat-toast'; node.className = 'chat-toast'; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite'); document.body.append(node); }
    node.textContent = text; node.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => node.classList.remove('show'), 1600);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch { const area = document.createElement('textarea'); area.value = text; area.setAttribute('readonly', ''); area.style.cssText = 'position:fixed;opacity:0;top:0'; document.body.append(area); area.select(); document.execCommand('copy'); area.remove(); }
    toast('Скопировано');
  }
  function copyButton(getText, label = '⧉ Копировать') {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'chat-copy'; button.textContent = label; button.setAttribute('aria-label', 'Копировать');
    button.addEventListener('click', event => { event.stopPropagation(); copyText(getText()); });
    return button;
  }
  // Agent replies: safe Markdown (own renderer; text only through textContent, links only http(s), own images only).
  function markdownInto(target, text) {
    const md = window.NoaMarkdown;
    if (!md) { textWithLinks(target, text); return; }
    const box = document.createElement('div'); box.className = 'chat-md';
    const inlineInto = (parent, nodes) => {
      for (const node of nodes) {
        if (node.t === 'text') parent.append(document.createTextNode(node.v));
        else if (node.t === 'br') parent.append(document.createElement('br'));
        else if (node.t === 'code') { const code = document.createElement('code'); code.textContent = node.v; parent.append(code); }
        else if (node.t === 'img') parent.append(inlineImage(node));
        else if (node.t === 'link') {
          if (!/^https?:\/\//.test(node.href)) { inlineInto(parent, node.c); continue; }
          const link = document.createElement('a'); link.href = node.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; inlineInto(link, node.c); parent.append(link);
        } else { const el = document.createElement({ b: 'strong', i: 'em', s: 'del' }[node.t] || 'span'); inlineInto(el, node.c || []); parent.append(el); }
      }
    };
    const blocksInto = (parent, blocks) => {
      for (const block of blocks) {
        let el;
        if (block.t === 'p') { el = document.createElement('p'); inlineInto(el, block.c); }
        else if (block.t === 'h') { el = document.createElement(`h${block.level + 2}`); inlineInto(el, block.c); }
        else if (block.t === 'hr') el = document.createElement('hr');
        else if (block.t === 'pre') {
          // ```text … ``` — «Текст» for forwarding: a card in the normal font with its own «Копировать» (as in ChatGPT);
          // ```lang … ``` — code (monospace) with «Копировать». Each block copies only its own content.
          const plainText = /^(text|txt)$/i.test(block.lang);
          el = document.createElement('div'); el.className = plainText ? 'chat-md-textcard' : 'chat-md-code';
          const head = document.createElement('div'); head.className = 'chat-md-blockhead';
          const title = document.createElement('span'); title.textContent = plainText ? 'Текст' : block.lang || 'Код';
          head.append(title, copyButton(() => block.v, 'Копировать'));
          if (plainText) { const body = document.createElement('div'); body.className = 'chat-md-textbody'; body.textContent = block.v; el.append(head, body); }
          else { const pre = document.createElement('pre'), code = document.createElement('code'); code.textContent = block.v; pre.append(code); el.append(head, pre); }
        }
        else if (block.t === 'quote') { el = document.createElement('blockquote'); blocksInto(el, block.c); }
        else if (block.t === 'ul' || block.t === 'ol') {
          el = document.createElement(block.t);
          const first = block.items.find(item => item.n != null); if (block.t === 'ol' && first && first.n !== 1) el.start = first.n;
          for (const item of block.items) { const li = document.createElement('li'); if (item.level) li.className = 'nested'; inlineInto(li, item.c); el.append(li); }
        } else if (block.t === 'table') {
          el = document.createElement('div'); el.className = 'chat-md-table';
          const table = document.createElement('table'), head = document.createElement('tr');
          for (const cell of block.head) { const th = document.createElement('th'); inlineInto(th, cell); head.append(th); }
          const thead = document.createElement('thead'); thead.append(head); const tbody = document.createElement('tbody');
          for (const row of block.rows) { const tr = document.createElement('tr'); for (const cell of row) { const td = document.createElement('td'); inlineInto(td, cell); tr.append(td); } tbody.append(tr); }
          table.append(thead, tbody); el.append(table);
        }
        if (el) parent.append(el);
      }
    };
    blocksInto(box, md.markdown(text));
    target.append(box);
  }
  function plainWithLinks(target, text) {
    // Plain text, not unsanitized Markdown/HTML. HTTPS links remain clickable.
    const pattern = /https:\/\/[^\s<>]+/g;
    let offset = 0;
    for (const match of text.matchAll(pattern)) {
      const url = match[0].replace(/[)\].,;:!?*_`'"»]+$/, ''); // trailing punctuation/markdown is not part of the link
      target.append(document.createTextNode(text.slice(offset, match.index)));
      const link = document.createElement('a'); link.href = url; link.textContent = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; target.append(link);
      offset = match.index + url.length;
    }
    target.append(document.createTextNode(text.slice(offset)));
  }
  let outboxFiles = [];
  async function refreshOutbox(session, epoch) {
    try {
      const response = await fetch(chatEndpoint('/api/chat/outbox')); const data = await response.json();
      if (response.ok && session === activeSession && epoch === chatEpoch && !deletingSession) { outboxFiles = data.files || []; return true; }
    } catch {}
    return false;
  }
  function withOutbox(data) {
    if (!outboxFiles.length) return data;
    const extra = outboxFiles.map(file => ({ id: `outbox-${file.id}`, role: 'assistant', text: file.text || `Файл: ${file.name}`, files: [file], created: file.created, status: 'completed' }));
    return { ...data, messages: [...data.messages, ...extra].sort((a, b) => a.created - b.created) };
  }
  // Message time (owner, 7.10): today — HH:MM, earlier — DD.MM HH:MM, full date on hover.
  function messageTime(value) {
    const date = new Date(Number(value));
    if (!Number(value) || !Number.isFinite(date.getTime())) return null;
    // Время владельца — только бразильское (решение 09.11), независимо от пояса браузера.
    const hm = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ });
    const day = d => d.toLocaleDateString('en-CA', { timeZone: globalThis.NOA_TZ });
    const today = day(date) === day(new Date());
    return { short: today ? hm : `${date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: globalThis.NOA_TZ })} ${hm}`, full: date.toLocaleString('ru-RU', { timeZone: globalThis.NOA_TZ }) };
  }
  function render(data) {
    data = withStream(withOutbox(data));
    const pending = pendingMessages.get(activeSession);
    if (pending?.size) {
      const received = new Set(data.messages.map(message => message.id));
      for (const id of received) { if (pending.get(id)?.status === 'uncertain' && !statusErrorKind) statusError = false; pending.delete(id); }
      data = { ...data, messages: [...data.messages, ...pending.values()].sort((a, b) => a.created - b.created) };
    }
    data = { ...data, messages: windowMessages(withOlder(data.messages)) };
    const next = JSON.stringify(data.messages);
    if (signature !== next) {
      const follow = autoFollow;
      const oldScroll = list.scrollTop;
      list.querySelectorAll('.empty').forEach(node => node.remove());
      if (!data.messages.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'Напишите мне здесь. Сообщение попадёт в ту же сессию, где выполняется дубляж.'; list.append(empty); }
      let position = 0;
      const ids = new Set(data.messages.map(message => message.id));
      for (const [id, item] of messageNodes) if (!ids.has(id)) { followResize?.unobserve(item.node); item.node.remove(); messageNodes.delete(id); }
      for (let message of data.messages) {
        if (message.role === 'system' && /^⚠ Сервер был перезапущен/.test(message.text || '')) continue;
        if (message.role === 'user' && typeof message.text === 'string') { // служебное: набор Архивариуса и переписка агентов не показываются в чате
          const t = message.text.replace(/^\s*\[\[ARCHIVIST_KIT[\s\S]*?\[\[\/ARCHIVIST_KIT[^\]]*\]\]\s*/, '');
          // Пустой текст скрываем, только если нет и вложений: видео/фото без подписи — обычное сообщение (P1 24.11).
          if ((!t.trim() && !(message.files || []).length) || /^\[Сообщение от веб-агента [^\]]*\]/.test(t)) continue;
          if (t !== message.text) message = { ...message, text: t };
        }
        const messageSignature = JSON.stringify(message);
        const existing = messageNodes.get(message.id);
        if (existing?.signature === messageSignature) { if (list.children[position] !== existing.node) list.insertBefore(existing.node, list.children[position] ?? null); position++; continue; }
        const wrapper = document.createElement('div'); wrapper.className = `chat-message ${message.role}`;
        if (typeof message.text === 'string') chatSwipeText.set(wrapper, message.text);
        const text = document.createElement('div'); text.className = 'chat-text';
        // Ответ на комнатный prompt: полный текст лежит в ленте комнаты, в личном чате он свёрнут.
        const roomFold = message.role === 'assistant' && message.room === true && typeof message.text === 'string';
        const roleLabel = document.createElement('span'); roleLabel.className = 'chat-role'; roleLabel.textContent = message.role === 'user' ? 'Вы:' : `${activeAssistantName()}:`;
        text.append(roleLabel);
        const stamp = messageTime(message.created);
        if (stamp) { const time = document.createElement('time'); time.className = 'chat-time'; time.dateTime = new Date(Number(message.created)).toISOString(); time.textContent = stamp.short; time.title = stamp.full; text.append(time); }
        text.append(document.createTextNode(' '));
        // P3: the agent-to-agent prompt this reply answers — folded «от агента X», opened by a click.
        if (message.role === 'assistant' && Array.isArray(message.fromAgent) && message.fromAgent.length) {
          const fold = document.createElement('details'); fold.className = 'chat-agent-fold';
          const head = document.createElement('summary');
          const names = [...new Set(message.fromAgent.map(item => String(item?.name || 'агент')))];
          head.textContent = `${names.length > 1 ? '🤝 от агентов' : '🤝 от агента'} ${names.join(', ')}`;
          head.title = 'Сообщение агента, на которое это ответ';
          fold.append(head);
          // Long prompts arrive cut (cut: true); the full text is loaded once, when the fold is opened.
          const cutBodies = [];
          message.fromAgent.forEach((item, index) => { const body = document.createElement('div'); body.className = 'chat-agent-fold-body'; const who = names.length > 1 ? `${item?.name || 'агент'}: ` : ''; const fill = value => { body.replaceChildren(); if (who) { const b = document.createElement('b'); b.textContent = who; body.append(b); } userTextInto(body, value); }; fill(item?.cut ? `${String(item?.text || '')}…` : String(item?.text || '')); if (item?.cut) cutBodies.push({ index, fill }); fold.append(body); });
          if (cutBodies.length) { const session = activeSession, id = message.id; let loaded = false; fold.addEventListener('toggle', () => { if (!fold.open || loaded) return; loaded = true; for (const { index, fill } of cutBodies) { const url = new URL('/api/chat/from-agent', location.origin); if (session) url.searchParams.set('session_id', session); url.searchParams.set('id', id); url.searchParams.set('i', index); fetch(url).then(response => response.ok ? response.json() : null).then(data => { if (typeof data?.text === 'string') fill(data.text); else loaded = false; }).catch(() => { loaded = false; }); } }); }
          text.append(fold);
        }
        if (roomFold) { const fold = document.createElement('details'); fold.className = 'chat-room-fold'; const head = document.createElement('summary'); const label = typeof message.roomName === 'string' && message.roomName ? `💬 комната «${message.roomName}»: ` : '💬 комната: '; head.textContent = `${label}${message.text.replace(/\s+/g, ' ').slice(0, 80)}`; const body = document.createElement('div'); markdownInto(body, message.text); fold.append(head, body); text.append(fold); }
        else if (message.role === 'user') userTextInto(text, message.text); else markdownInto(text, message.text);
        // A waiting batch is one accumulating entry; the count tells how many messages it holds.
        if (message.batch > 1) { const count = document.createElement('span'); count.className = 'chat-batch-count'; count.textContent = `×${message.batch}`; text.append(' ', count); }
        // 1–3 emoji alone are shown large (as in WhatsApp).
        const emojiOnly = window.noaEmojiOnly ? window.noaEmojiOnly(message.text) : 0;
        if (emojiOnly && !(message.files || []).length) wrapper.classList.add('chat-emoji-only', `emoji-${emojiOnly}`);
        for (const file of message.files ?? []) text.append(fileCard(file));
        const statusDiv = document.createElement('span');
        statusDiv.className = 'chat-message-status';
        statusDiv.setAttribute('role', 'status');
        statusDiv.setAttribute('aria-live', 'polite');
        text.append(document.createElement('br'), statusDiv);
        if (message.status === 'failed' || message.status === 'uncertain') {
          const alert = document.createElement('button'); alert.type = 'button'; alert.className = 'chat-delivery-error'; alert.textContent = message.status === 'failed' ? '!' : '?'; alert.setAttribute('aria-label', message.status === 'failed' ? 'Не доставлено. Показать действия' : 'Доставка не подтверждена. Показать действия');
          const actions = document.createElement('span'); actions.hidden = true;
          const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Повторить';
          const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Удалить';
          alert.addEventListener('click', () => { actions.hidden = !actions.hidden; });
          retry.addEventListener('click', () => sendPending(activeSession, message.id));
          remove.addEventListener('click', () => { pendingMessages.get(activeSession)?.delete(message.id); signature = ''; render(historyCache.get(activeSession) || { messages: [] }); });
          actions.append(retry, remove); text.append(alert, actions);
        }
        wrapper.append(text);
        // ⧉ under every agent reply: the text as seen (without Markdown marks).
        if (message.role !== 'user' && String(message.text || '').trim()) { const copy = copyButton(() => window.NoaMarkdown?.plain ? window.NoaMarkdown.plain(message.text) : message.text); copy.classList.add('chat-copy-reply'); wrapper.append(copy); }
        if (existing) { followResize?.unobserve(existing.node); existing.node.replaceWith(wrapper); } else list.insertBefore(wrapper, list.children[position] ?? null);
        followResize?.observe(wrapper);
        messageNodes.set(message.id, { node: wrapper, signature: messageSignature, statusDiv }); position++;
      }
      updateMessageStatuses(data);
      if (follow) { list.scrollTop = list.scrollHeight; autoFollow = true; } else list.scrollTop = oldScroll;
      signature = next;
    }
    // Nothing to scroll yet: pull in older messages until scrolling up is possible.
    if ((windowHidden || serverMore()) && !windowLoading && list.clientHeight && list.scrollHeight <= list.clientHeight + 150) requestAnimationFrame(loadOlder);
    if (!sending && !uploading && !statusError) note(data.pending ? 'Сообщение отправлено.' : attached.length ? 'Вложения сохранены. Нажмите «Отправить», чтобы передать их выбранному агенту.' : '');
  }
  function updateMessageStatuses(data) {
    const activity = data.activity;
    const permissions = data.permissions || [];
    const hasPermissionRequest = permissions.length > 0;
    // Find the last assistant message that is still streaming/pending
    const assistantIds = [...messageNodes.keys()].filter(id => {
      const msg = data.messages.find(m => m.id === id);
      return msg && msg.role === 'assistant';
    });
    const lastAssistantId = assistantIds.length ? assistantIds[assistantIds.length - 1] : null;
    for (const [id, entry] of messageNodes) {
      const statusDiv = entry.statusDiv;
      if (!statusDiv) continue;
      const msg = data.messages.find(m => m.id === id);
      if (!msg) continue;
      let text = '';
      let isActive = false;
      if (msg.role === 'assistant') {
        const isLast = id === lastAssistantId;
        if (isLast && (activity === 'running' || msg.status === 'streaming')) {
          text = streamStatus?.state === 'running' && streamSession === activeSession ? `● ${streamStatus.label.toLowerCase()}${streamStatus.detail ? ' · ' + streamStatus.detail : ''}` : '● думает…';
          isActive = true;
        } else if (isLast && activity === 'approval') {
          text = '◷ ждёт вашего разрешения';
          isActive = true;
        } else if (isLast && activity === 'queued') {
          text = '◷ в очереди';
          isActive = true;
        } else if (msg.status === 'queued') {
          text = '◷ ждёт доставки';
          isActive = true;
        } else if (msg.status === 'completed') {
          text = '✓';
          isActive = true;
        }
      } else if (msg.role === 'user') {
        if (msg.status === 'sending') {
          text = '◷ отправляется';
          isActive = true;
        } else if (msg.status === 'queued') {
          text = '✓ отправлено';
          isActive = true;
        } else if (msg.status === 'uncertain') {
          text = '? доставка не подтверждена';
          isActive = true;
        }
      }
      statusDiv.textContent = text;
      statusDiv.classList.toggle('active', isActive);
    }
  }
  async function refresh() {
    if (!dialog.open || loading || document.hidden || deletingSession) return;
    loading = true;
    const session = activeSession;
    const epoch = chatEpoch;
    controller = new AbortController();
    try {
      const url = new URL(chatEndpoint('/api/chat/messages'), location.origin); url.searchParams.set('limit', FIRST_LIMIT); const revision = historyCache.get(session)?.revision;
      if (revision) url.searchParams.set('revision', revision);
      const response = await fetch(url, { signal: controller.signal }); const result = await readChatResponse(response); const data = result.data;
      if (response.status === 401) { open.disabled = true; dialog.close(); document.dispatchEvent(new CustomEvent('noa-login-required')); return; }
      if (!result.ok) throw new Error(describeChatResponse(result, 'Нет связи с сервером.'));
      await refreshOutbox(session, epoch);
      if (session === activeSession && epoch === chatEpoch && !deletingSession) { const full = mergeHistory(session, data); renderPermissions(full.permissions); renderQuestions(full.forms); showActivity(full.permissions?.length || full.forms?.length ? 'approval' : full.activity || 'unknown'); if (statusErrorKind === 'connection') statusError = false; render(full); }
    } catch (error) { if (error.name !== 'AbortError' && session === activeSession && epoch === chatEpoch) { showActivity('unknown'); note(error.message || 'Нет связи с сервером.', true, 'connection'); } }
    finally { loading = false; bgSync(false); }
  }
  // Background prefetch: while the page is visible, quietly pull new messages of chats that are running or already cached,
  // into the same historyCache/IndexedDB (mergeHistory is idempotent by message id). Few chats per tick, backoff on errors.
  let prefetchDelay = 30000, prefetchBusy = false, prefetchRound = 0;
  async function prefetchTick() {
    if (!document.hidden && !open.disabled && !prefetchBusy && !deletingSession && sessionData.length) {
      prefetchBusy = true;
      try {
        const ids = [...new Set([...sessionData.filter(item => item.status === 'running').map(item => item.id), ...historyCache.keys()])]
          .filter(id => !(dialog.open && id === activeSession) && sessionData.some(item => item.id === id));
        const batch = ids.length > 3 ? Array.from({ length: 3 }, (_, i) => ids[(prefetchRound * 3 + i) % ids.length]) : ids; prefetchRound++;
        for (const id of new Set(batch)) {
          if (document.hidden) break;
          const url = new URL('/api/chat/messages', location.origin); url.searchParams.set('session_id', id); url.searchParams.set('limit', FIRST_LIMIT);
          const revision = historyCache.get(id)?.revision; if (revision) url.searchParams.set('revision', revision);
          const result = await readChatResponse(await fetch(url));
          if (!result.ok) throw new Error('prefetch');
          if (id !== activeSession || !dialog.open) mergeHistory(id, result.data);
        }
        prefetchDelay = 30000;
      } catch { prefetchDelay = Math.min(prefetchDelay * 2, 300000); }
      finally { prefetchBusy = false; }
    }
    setTimeout(prefetchTick, prefetchDelay);
  }
  setTimeout(prefetchTick, 8000);
  document.addEventListener('noa-auth', event => {
    open.disabled = !event.detail.authenticated;
    if (open.disabled && dialog.open) dialog.close();
  });
  // app.js may announce the session before this script has loaded (a fresh
  // chat.js download is slower than /api/session) — ask once more ourselves.
  fetch('/api/session', { cache: 'no-store' }).then(response => response.json()).then(session => { if (session.authenticated) open.disabled = false; }).catch(() => {});
   const savedMode = () => 'agent';
   open.addEventListener('click', () => openChat('agent'));
  document.querySelector('#noa-block')?.addEventListener('click', (e) => { e.preventDefault(); openChat('agent'); });
  document.querySelector('#noa-block')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChat('agent'); } });
  document.querySelector('#btn-app-refresh')?.addEventListener('click', () => location.reload());
  document.querySelector('#btn-app-logout')?.addEventListener('click', () => {
    fetch('/api/session', { method: 'DELETE' }).catch(() => {}).then(() => location.reload());
  });
  window.noaOpenAgent = async (id) => {
    if (!dialog.open) await openChat();
    for (let attempt = 0; attempt < 12 && activeSession !== id; attempt++) {
      changeSession(id);
      if (activeSession === id) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    if (activeSession === id) { openTopTab(id); updateTopTabs(true); }
  };
  window.noaOpenRoom = id => openRoom(id);
  window.noaCloseChat = () => dialog.close();
  // P1 #109: if the page is reloaded/recreated while hidden (Android file picker, APK WebView restoreState),
  // reopen the same agent chat instead of dropping the user on the home page. Kept 10 min, used once.
  const REOPEN_KEY = 'noa-chat-reopen-v1';
  function rememberOpenChat() {
    try {
      if (dialog.open && activeSession && !dialog.classList.contains('room-active')) localStorage.setItem(REOPEN_KEY, JSON.stringify({ id: activeSession, at: Date.now() }));
      else localStorage.removeItem(REOPEN_KEY);
    } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) rememberOpenChat(); });
  window.addEventListener('pagehide', rememberOpenChat);
  try {
    const reopen = JSON.parse(localStorage.getItem(REOPEN_KEY) || 'null'); localStorage.removeItem(REOPEN_KEY);
    if (reopen?.id && Date.now() - reopen.at < 600000 && !/^#chat=/.test(location.hash)) setTimeout(() => { if (!dialog.open) window.noaOpenAgent(reopen.id); }, 300);
  } catch {}
   document.querySelector('#choose-chat')?.addEventListener('click', () => openChat('chat'));
   document.querySelector('#choose-agent')?.addEventListener('click', () => openChat('agent'));
  // #83: ✕ collapses to a FAB (no teardown, state kept); the FAB's own ✕ does a real full close.
  // владелец 03.11: сворачивание/разворачивание анимировано — окно чата «втягивается» в иконку и вырастает из неё.
  let collapsingToFab = false;
  const FAB_MS = 260;
  const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function fabMorph(rect) {
    const box = dialog.getBoundingClientRect();
    const scale = Math.max(0.04, rect.width / Math.max(box.width, 1));
    const dx = rect.left + rect.width / 2 - (box.left + box.width / 2);
    const dy = rect.top + rect.height / 2 - (box.top + box.height / 2);
    return `translate(${dx}px, ${dy}px) scale(${scale})`;
  }
  function fabRect() {
    const hidden = fab.hidden; fab.hidden = false;
    const rect = fab.getBoundingClientRect(); fab.hidden = hidden;
    return rect;
  }
  function morphDialog(rect, collapse) {
    const frames = [{ transform: fabMorph(rect), opacity: 0 }, { transform: 'none', opacity: 1 }];
    if (collapse) frames.reverse();
    const timing = { duration: FAB_MS, easing: collapse ? 'cubic-bezier(.4,0,1,1)' : 'cubic-bezier(0,0,.2,1)' };
    try { dialog.animate([{ opacity: collapse ? 1 : 0 }, { opacity: collapse ? 0 : 1 }], { ...timing, pseudoElement: '::backdrop' }); } catch {}
    return dialog.animate(frames, timing);
  }
  function popFab() {
    if (!fab || reducedMotion() || !fab.animate) return;
    fab.animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.08)', opacity: 1, offset: .7 }, { transform: 'scale(1)', opacity: 1 }], { duration: 220, easing: 'ease-out' });
  }
  function collapseChat(after) {
    if (!dialog.open || collapsingToFab) return;
    collapsingToFab = true;
    saveCollapsed(activeSession, true);
    const target = fabTarget();
    saveFabState({ session: activeSession, room: activeRoom, ...target });
    renderFabAvatar(target);
    const finish = () => {
      if (!dialog.open) { collapsingToFab = false; return; }
      if (fab) fab.hidden = false;
      dialog.close(); popFab();
      if (typeof after === 'function') after();
    };
    if (!fab || reducedMotion() || !dialog.animate) { finish(); return; }
    const animation = morphDialog(fabRect(), true);
    animation.onfinish = finish; animation.oncancel = finish;
  }
  async function expandChat() {
    const from = fab && !fab.hidden ? fab.getBoundingClientRect() : null;
    const state = fabState();
    if (fab) fab.hidden = true;
    saveCollapsed(activeSession, false); saveFabState(null);
    if (dialog.open) return;
    if (!chatStarted) {
      // После перезагрузки страницы чат ещё не поднимался: полный openChat, затем тот же агент/комната, что были свёрнуты.
      const opening = openChat();
      if (from && !reducedMotion() && dialog.animate) morphDialog(from, false);
      await opening;
      if (state.room) openRoom(state.room);
      else if (state.session && state.session !== activeSession && sessionData.some(item => item.id === state.session)) changeSession(state.session);
      return;
    }
    openChatDialog(); dockDrawer(); document.body.classList.add('chat-visible'); fitViewport();
    if (from && !reducedMotion() && dialog.animate) morphDialog(from, false);
    startStream(); refresh(); refreshModels(); refreshCapabilities(); refreshActivity(); refreshAgentQuestions(); refreshRooms();
    clearInterval(timer);
    timer = setInterval(() => { if (document.hidden) return; if (activeRoom) { refreshRoom(); refreshActivity(); } else { refresh(); refreshSessions(); refreshActivity(); } refreshAgentQuestions(); refreshRooms(); }, 10_000);
    beat();
  }
  close.addEventListener('click', () => collapseChat());
  // владелец 03.11: верхняя панель (модули, шарики) кликабельна при открытом чате — тап мимо окна сворачивает чат
  // в иконку и доставляет тот же тап элементу под ним (страница под модальным окном inert, пока оно открыто).
  dialog.addEventListener('click', event => {
    if (event.target !== dialog || !event.isTrusted) return;
    const box = dialog.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return;
    collapseChat(() => { const under = document.elementFromPoint(x, y); if (under && under !== fab && !fab?.contains(under)) under.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y })); });
  });
  // #83-redo: draggable FAB — pointer events with a distance threshold so a genuine tap still expands
  // the chat, while a real drag repositions the plaque and stays clamped inside the viewport.
  (function setupFabDrag() {
    if (!fab) return;
    const DRAG_THRESHOLD = 8;
    let dragging = false, moved = false, suppressClick = false;
    let startX = 0, startY = 0, startLeft = 0, startTop = 0;
    function clamp(left, top) {
      const w = fab.offsetWidth, h = fab.offsetHeight;
      const maxLeft = Math.max(window.innerWidth - w, 0);
      const maxTop = Math.max(window.innerHeight - h, 0);
      return { left: Math.min(Math.max(left, 0), maxLeft), top: Math.min(Math.max(top, 0), maxTop) };
    }
    function pinCurrentPosition() {
      const rect = fab.getBoundingClientRect();
      fab.style.right = 'auto'; fab.style.bottom = 'auto';
      const { left, top } = clamp(rect.left, rect.top);
      fab.style.left = `${left}px`; fab.style.top = `${top}px`;
    }
    fab.addEventListener('pointerdown', event => {
      if (fab.hidden || event.button > 0) return;
      dragging = true; moved = false;
      startX = event.clientX; startY = event.clientY;
      const rect = fab.getBoundingClientRect();
      startLeft = rect.left; startTop = rect.top;
      fab.setPointerCapture?.(event.pointerId);
    });
    fab.addEventListener('pointermove', event => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        moved = true;
        fab.classList.add('chat-fab-dragging');
        fab.style.right = 'auto'; fab.style.bottom = 'auto';
      }
      const { left, top } = clamp(startLeft + dx, startTop + dy);
      fab.style.left = `${left}px`; fab.style.top = `${top}px`;
    });
    function endDrag(event) {
      if (!dragging) return;
      dragging = false;
      fab.releasePointerCapture?.(event.pointerId);
      if (moved) {
        moved = false;
        suppressClick = true;
        fab.classList.remove('chat-fab-dragging');
        setTimeout(() => { suppressClick = false; }, 0);
      }
    }
    fab.addEventListener('pointerup', endDrag);
    fab.addEventListener('pointercancel', endDrag);
    window.addEventListener('resize', () => { if (!fab.hidden && fab.style.left) pinCurrentPosition(); });
    window.addEventListener('orientationchange', () => { if (!fab.hidden && fab.style.left) pinCurrentPosition(); });
    fab.addEventListener('click', event => {
      if (suppressClick) { event.preventDefault(); event.stopPropagation(); return; }
      expandChat();
    });
  })();
  { const saved = fabState(); if (fab && (saved.session || saved.room)) { renderFabAvatar(fabTarget()); fab.hidden = false; } }
  dialog.addEventListener('close', () => {
    // #83 fix: dockDrawer()/toggleDrawer(false)/chat-visible must run on EVERY close, including a FAB-collapse —
    // otherwise #chat-drawer stays stranded inside the now-closed (display:none) dialog and the ☰ drawer stops responding.
    toggleDrawer(false); dockDrawer(); document.body.classList.remove('chat-visible');
    if (collapsingToFab) { collapsingToFab = false; return; }
    saveFabState(null);
    clearInterval(timer); controller?.abort(); closeStream(); open.focus();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); beat(); });
  // Background delivery: tell the server which chat is on screen so its reply is not pushed to a device already looking at it.
  let watched = '';
  async function beat() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const want = !document.hidden && dialog.open && activeSession ? activeSession : '';
    if (!want && !watched) return;
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (!sub) return;
      watched = want;
      await fetch('/api/webpush/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint, session_id: want || null }), keepalive: true });
    } catch {}
  }
  setInterval(beat, 30000);
  dialog.addEventListener('close', beat);
  window.addEventListener('pagehide', () => { if (watched) { watched = ''; beacon(); } });
  function beacon() { navigator.serviceWorker.ready.then(r => r.pushManager.getSubscription()).then(sub => sub && fetch('/api/webpush/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint, session_id: null }), keepalive: true })).catch(() => {}); }
  async function sendPending(session, id) {
    const message = pendingMessages.get(session)?.get(id);
    // #18: sends run in parallel and never lock the composer: the message is in the chat at once, further ones can follow.
    if (!message || message.busy) return;
    message.busy = true;
    message.status = 'sending'; if (session === activeSession) { signature = ''; render(historyCache.get(session) || { messages: [] }); }
    let outcome = 'uncertain', reason = 'Нет связи с сервером.', result;
    try {
      result = await readChatResponse(await fetch(chatEndpoint('/api/chat/messages'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message.request) }));
      outcome = sendOutcome(result); reason = describeChatResponse(result, 'Сообщение не принято.');
    } catch {} finally { message.busy = false; }
    if (outcome === 'accepted') {
      message.status = result.data.message?.status || 'queued';
      if (session === activeSession) note('Сообщение отправлено.');
    } else {
      // No automatic resend: «Повторить» reuses the same request_id, which the server deduplicates.
      message.status = outcome === 'rejected' ? 'failed' : 'uncertain';
      if (session === activeSession) note(outcome === 'rejected' ? reason : `${reason} Доставка не подтверждена — проверьте историю; «Повторить» не создаст дубль.`, true);
    }
    if (session === activeSession) { signature = ''; render(historyCache.get(session) || { messages: [] }); }
    // History is the source of truth: an actually accepted message replaces the pending copy.
    if (session === activeSession) await refresh();
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    let text = input.value.trim(); if ((!text && !attached.length) || switching || uploading) return;
    // #108: a selected fragment goes ahead of the text as a Markdown quote, so the agent sees it in the prompt.
    if (chatQuote) { text = `${chatQuote.split('\n').map(line => `> ${line}`).join('\n')}\n\n${text}`; setChatQuote(null); }
    const payload = { text, files: attached.map(file => file.id), request_id: crypto.randomUUID() };
    const id = `msg_chat_${payload.request_id.replaceAll('-', '')}`;
    const session = activeSession;
    if (!pendingMessages.has(session)) pendingMessages.set(session, new Map());
    pendingMessages.get(session).set(id, { id, role: 'user', text, files: [...attached], created: Date.now(), status: 'sending', request: payload });
    input.value = ''; attached = []; request = undefined; renderAttached();
    autoFollow = true; signature = ''; render(historyCache.get(session) || { messages: [] });
    sendPending(session, id);
  });
  // #108 (владелец): reply to a selected fragment, as in ChatGPT/Claude. Selecting text inside one
  // message (chat or room) shows a floating «↩ Ответить»; the fragment becomes a quote above the input.
  let chatQuote = null;
  const chatQuotePreview = document.createElement('div'); chatQuotePreview.className = 'room-reply-preview chat-quote-preview'; chatQuotePreview.hidden = true;
  const chatQuotePreviewText = document.createElement('span'); chatQuotePreviewText.className = 'chat-quote-preview-text';
  const chatQuoteCancel = document.createElement('button'); chatQuoteCancel.type = 'button'; chatQuoteCancel.textContent = '✕'; chatQuoteCancel.setAttribute('aria-label', 'Убрать цитату');
  chatQuotePreview.append(chatQuotePreviewText, chatQuoteCancel); form.prepend(chatQuotePreview);
  function setChatQuote(quote) {
    chatQuote = quote || null; chatQuotePreview.hidden = !chatQuote;
    chatQuotePreviewText.textContent = chatQuote ? `«${chatQuote.replace(/\s+/g, ' ').slice(0, 160)}»` : '';
    if (chatQuote) input.focus();
  }
  chatQuoteCancel.addEventListener('click', () => setChatQuote(null));
  const flat = value => String(value || '').replace(/\s+/g, ' ').trim();
  // A user message that starts with "> ..." lines shows them as a clickable quote of the earlier message.
  function userTextInto(target, value) {
    const lines = String(value || '').split('\n'); let count = 0;
    while (count < lines.length && /^>\s?/.test(lines[count])) count++;
    if (!count) return textWithLinks(target, value);
    const quote = lines.slice(0, count).map(line => line.replace(/^>\s?/, '')).join('\n').trim();
    const block = document.createElement('span'); block.className = 'room-message-reply chat-quote-ref'; block.textContent = `«${quote}»`; block.title = 'Показать исходное сообщение';
    block.addEventListener('click', () => scrollToChatQuote(block, quote));
    target.append(block); textWithLinks(target, lines.slice(count).join('\n').replace(/^\n+/, ''));
  }
  function scrollToChatQuote(block, quote) {
    const own = block.closest('.chat-message'); const needle = flat(quote).slice(0, 80);
    const earlier = [...list.querySelectorAll('.chat-message')].filter(node => node !== own && (own.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING));
    const target = earlier.reverse().find(node => flat(node.textContent).includes(needle));
    if (!target) { note('Исходное сообщение не найдено в загруженной истории.', true); return; }
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('room-message-flash'); void target.offsetWidth; target.classList.add('room-message-flash');
    target.addEventListener('animationend', () => target.classList.remove('room-message-flash'), { once: true });
  }
  const selectionReply = document.createElement('button'); selectionReply.type = 'button'; selectionReply.className = 'selection-reply'; selectionReply.textContent = '↩ Ответить'; selectionReply.hidden = true;
  document.body.append(selectionReply);
  let selectionTarget = null, selectionPressed = false, selectionTimer = 0;
  function selectionMessage(selection) {
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const quote = selection.toString().trim(); if (!quote) return null;
    const range = selection.getRangeAt(0);
    const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const end = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    const room = start?.closest('#room-messages article[data-id], #room-messages [data-id]');
    if (room) return room === end?.closest('#room-messages [data-id]') ? { kind: 'room', node: room, quote: quote.slice(0, 1000), range } : null;
    const chat = start?.closest('#chat-messages .chat-message');
    return chat && chat === end?.closest('#chat-messages .chat-message') ? { kind: 'chat', node: chat, quote: quote.slice(0, 1000), range } : null;
  }
  function placeSelectionReply() {
    const found = selectionMessage(window.getSelection());
    if (!found) { if (!selectionPressed) { selectionReply.hidden = true; selectionTarget = null; } return; }
    selectionTarget = found;
    // The chat is a modal <dialog> (top layer, rest of the page inert): the button must live inside it.
    const host = found.node.closest('dialog') || document.body;
    if (selectionReply.parentElement !== host) host.append(selectionReply);
    selectionReply.hidden = false;
    // A transformed/backdrop-filtered dialog becomes the containing block of position:fixed — measure its origin.
    selectionReply.style.top = '0px'; selectionReply.style.left = '0px';
    const origin = selectionReply.getBoundingClientRect();
    const rect = found.range.getBoundingClientRect(); const width = selectionReply.offsetWidth || 110, height = selectionReply.offsetHeight || 32;
    // Touch: below the selection, so it doesn't cover Android's own copy/select menu that sits above.
    const touch = matchMedia('(pointer: coarse)').matches;
    let top = touch ? rect.bottom + 28 : rect.top - height - 8;
    if (top < 8) top = rect.bottom + 8; if (top + height > innerHeight - 8) top = Math.max(8, rect.top - height - 8);
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), innerWidth - width - 8);
    selectionReply.style.top = `${Math.round(top - origin.top)}px`; selectionReply.style.left = `${Math.round(left - origin.left)}px`;
  }
  document.addEventListener('selectionchange', () => { clearTimeout(selectionTimer); selectionTimer = setTimeout(placeSelectionReply, 200); });
  // Keep the selection (desktop) and the remembered target (touch) while the button is pressed.
  selectionReply.addEventListener('pointerdown', event => { selectionPressed = true; event.preventDefault(); });
  selectionReply.addEventListener('click', () => {
    const found = selectionTarget; selectionPressed = false; selectionReply.hidden = true; selectionTarget = null;
    if (!found) return;
    if (found.kind === 'room') {
      const id = found.node.dataset.id; const message = (roomMessageCache.get(activeRoom) || []).find(entry => entry.id === id);
      setRoomReplyTo({ id, author: found.node.dataset.author || message?.from?.name || 'Участник', text: message?.text || found.node.textContent, quote: found.quote });
    } else setChatQuote(found.quote);
    window.getSelection()?.removeAllRanges();
  });
  document.addEventListener('pointerdown', event => { if (event.target !== selectionReply) selectionPressed = false; });
  for (const scroller of [list, roomMessages]) scroller?.addEventListener('scroll', () => { if (!selectionReply.hidden) placeSelectionReply(); }, { passive: true });
  // owner 08.11.2026: on a phone, swipe a message to the right to reply (as in Telegram/WhatsApp).
  // The message follows the finger with a ↩ icon; past 60px it vibrates and, on release, quotes the
  // message above the input and springs back. A mostly vertical move stays a normal scroll.
  function swipeReply(scroller, selector, onReply, onBusy = () => {}) {
    const THRESHOLD = 60, MAX = 96;
    let swipe = null;
    const finish = () => {
      const current = swipe; swipe = null; if (!current) return;
      onBusy(false); if (!current.active) return;
      const { node, icon } = current;
      node.classList.add('swipe-reply-back'); node.style.transform = '';
      setTimeout(() => { node.classList.remove('swipe-reply-on', 'swipe-reply-back'); icon.remove(); }, 260);
      if (current.ready) onReply(node);
    };
    scroller?.addEventListener('touchstart', event => {
      swipe = null;
      if (event.touches.length !== 1) return;
      const node = event.target.closest?.(selector);
      if (!node || event.target.closest('a,button,summary,input,textarea,select,audio,video')) return;
      swipe = { node, x: event.touches[0].clientX, y: event.touches[0].clientY, active: false, ready: false, icon: null };
      onBusy(true);
    }, { passive: true });
    scroller?.addEventListener('touchmove', event => {
      if (!swipe) return;
      const dx = event.touches[0].clientX - swipe.x, dy = event.touches[0].clientY - swipe.y;
      if (!swipe.active) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (dx <= 0 || Math.abs(dy) >= Math.abs(dx) || window.getSelection()?.toString()) { swipe = null; onBusy(false); return; }
        swipe.active = true; swipe.node.classList.add('swipe-reply-on');
        swipe.icon = document.createElement('span'); swipe.icon.className = 'swipe-reply-icon'; swipe.icon.textContent = '↩'; swipe.icon.setAttribute('aria-hidden', 'true');
        swipe.node.append(swipe.icon);
      }
      event.preventDefault();
      const shift = Math.max(0, dx < THRESHOLD ? dx : Math.min(MAX, THRESHOLD + (dx - THRESHOLD) * 0.4));
      swipe.node.style.transform = `translateX(${shift}px)`;
      swipe.icon.style.opacity = String(Math.min(1, shift / THRESHOLD));
      const ready = shift >= THRESHOLD;
      if (ready && !swipe.ready) { try { navigator.vibrate?.(10); } catch {} }
      swipe.ready = ready; swipe.icon.classList.toggle('ready', ready);
    }, { passive: false });
    scroller?.addEventListener('touchend', finish);
    scroller?.addEventListener('touchcancel', () => { if (swipe) swipe.ready = false; finish(); });
  }
  swipeReply(roomMessages, 'article[data-id]', node => {
    const id = node.dataset.id; const message = (roomMessageCache.get(activeRoom) || []).find(entry => entry.id === id);
    setRoomReplyTo({ id, author: node.dataset.author || message?.from?.name || 'Участник', text: message?.text || node.querySelector('.room-message-text')?.textContent || '' });
  }, busy => {
    roomSwiping = busy; if (busy) return;
    // Wait out the 260 ms return animation before catching up on renders deferred during the touch.
    setTimeout(() => {
      if (roomSwiping) return;
      const pending = roomRenderPending; roomRenderPending = null;
      if (pending && activeRoom === pending.id) renderRoom(pending);
      if (roomRefreshQueued && !roomLoading) { roomRefreshQueued = false; refreshRoom(); }
    }, 300);
  });
  swipeReply(list, '.chat-message', node => {
    const text = chatSwipeText.get(node) ?? node.querySelector('.chat-text')?.innerText ?? '';
    if (text.trim()) setChatQuote(text.trim().slice(0, 1000));
  });
  // Enter (Return on Mac) sends only in the full layout (desktop/laptop); on mobile Enter is a new line
  // (owner 13.12, №583). Ctrl/Cmd+Enter always sends; Shift+Enter is a new line; IME is never interrupted.
  input.addEventListener('keydown', event => { if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return; if (event.ctrlKey || event.metaKey || (!event.shiftKey && !event.altKey && !isMobileComposer())) { event.preventDefault(); form.requestSubmit(); } });
  const expandBtn = document.querySelector('#chat-expand');
  function autoGrow() {
    input.style.height = 'auto';
    const lineHeight = 1.5 * 16; // line-height * font-size
    const minH = Math.ceil(3 * lineHeight + 22);
    const maxH = Math.min(Math.ceil(8 * lineHeight + 22), window.innerHeight * 0.45);
    const sh = input.scrollHeight;
    input.style.height = Math.max(minH, Math.min(sh, maxH)) + 'px';
    // Show expand button if content exceeds maxH
    if (expandBtn) expandBtn.hidden = sh <= maxH;
  }
  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', autoGrow);
  if (expandBtn) {
    expandBtn.addEventListener('click', () => {
      const expanded = expandBtn.getAttribute('aria-expanded') === 'true';
      expandBtn.setAttribute('aria-expanded', String(!expanded));
      expandBtn.setAttribute('aria-label', expanded ? 'Развернуть поле ввода' : 'Свернуть поле ввода');
      expandBtn.textContent = expanded ? '⤢' : '⤡';
      if (!expanded) {
        input.style.maxHeight = 'min(16 * 1.5em + 22px, 70vh)';
        autoGrow();
      } else {
        input.style.maxHeight = '';
        autoGrow();
      }
    });
  }
  autoGrow();
  fetch(sessionsUrl()).then(response => response.json()).then(data => {
    if (noaResetProjectIfEmpty(data)) return fetch(sessionsUrl()).then(response => response.json());
    return data;
  }).then(data => { if (data.main_title) applyMainTitle(data.main_title); }).catch(() => {});

  // Project selector logic
  // Решение владельца 29.10.2026: выбор проекта/отдела живёт только на главной странице (карта сети);
  // #project-selector в шторке/чате удалён, но updateMainAgentForProject/window.noaApplyProject
  // остаются безусловными — их вызывают dept-map.js (через NOADepartments.select) и project-turn.js
  // (поворот «ока» при переключении отдела), плюс renderSessions() на старте страницы (строка 1108).
  const projectSelector = document.querySelector('#project-selector');
  const projectRadios = projectSelector?.querySelectorAll('input[name="project"]');
  if (projectRadios) {
    const savedProject = localStorage.getItem('selectedProject') || DEFAULT_PROJECT;
    const savedRadio = projectSelector.querySelector(`input[name="project"][value="${savedProject}"]`);
    if (savedRadio) savedRadio.checked = true;
  }

  function updateMainAgentForProject(project) {
    localStorage.setItem('selectedProject', project);
    refreshSessions().then(async () => {
      applyMainTitle(mainTitle);
      // #133: activeSession может указывать на сессию, которую сервер уже отфильтровал
      // под новый project= (её нет в sessionData) — раньше это тихо оставляло чат открытым
      // на невидимой сессии. Всегда считаем валидный target (глава проекта → mainId →
      // первая видимая сессия) и retry-ем changeSession, т.к. он молча return при занятых
      // флагах (sending/switching/...) — без retry переключение могло не произойти вовсе,
      // а вкладка тем временем показывала бы контент не той сессии, что заявлена в заголовке.
      const headId = projectHead()?.id || (project === DEFAULT_PROJECT ? mainId : '');
      const target = [headId, mainId, sessionData[0]?.id].find(id => id && sessionData.some(item => item.id === id)) || '';
      if (target && activeSession !== target) {
        for (let attempt = 0; attempt < 12 && activeSession !== target; attempt++) {
          changeSession(target);
          if (activeSession === target) break;
          await new Promise(resolve => setTimeout(resolve, 400));
        }
      }
    });
    if (window.noaReloadAgents) window.noaReloadAgents();
  }
  window.noaApplyProject = () => updateMainAgentForProject(localStorage.getItem('selectedProject') || DEFAULT_PROJECT);

  if (projectRadios) {
    projectRadios.forEach(radio => {
      radio.addEventListener('change', () => {
        if (radio.checked) updateMainAgentForProject(radio.value);
      });
    });
  }

  // #91: silent toast over the chat header when the active project is switched
  // (noa:project-turn is dispatched by project-turn.js, e.g. the eye selector).
  const projectSwitchToast = document.querySelector('#chat-project-switch');
  if (projectSwitchToast) {
    const projectDisplayName = id => (typeof window.NOADepartments?.label === "function" ? window.NOADepartments.label(id) : id);
    let projectSwitchTimer = null;
    document.addEventListener('noa:project-turn', event => {
      projectSwitchToast.textContent = projectDisplayName(event.detail?.to);
      projectSwitchToast.classList.add('show');
      clearTimeout(projectSwitchTimer);
      projectSwitchTimer = setTimeout(() => projectSwitchToast.classList.remove('show'), 1600);
    });
  }
})();
