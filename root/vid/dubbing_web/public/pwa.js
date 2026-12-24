(() => {
  // Installed site (PWA): service worker, «обновлено» notice, «🔔 Уведомления» (Web Push; iOS needs a tap and an installed
  // app — Safari → Поделиться → На экран Домой), opening the chat from a notification (#chat=<session> or a message).
  const button = document.querySelector('#push-enable');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (standalone) document.documentElement.classList.add('pwa-standalone');
  function toast(text) {
    const note = document.createElement('div'); note.className = 'pwa-toast'; note.setAttribute('role', 'status'); note.textContent = text;
    document.body.append(note); setTimeout(() => note.remove(), 5000);
  }
  // A file picker is open from the click on <input type=file> (also fileInput.click()) until change/cancel; 10 min cap.
  // Окно модуля — iframe: клик по input внутри него не виден родителю, поэтому метка общая (localStorage, тот же origin).
  const setPicker = ms => { try { localStorage.setItem('noa-picker-until', String(Date.now() + ms)); } catch {} };
  const pickerOpen = () => { try { return Date.now() < Number(localStorage.getItem('noa-picker-until') || 0); } catch { return false; } };
  document.addEventListener('click', event => { if (event.target?.matches?.('input[type=file]')) setPicker(600000); }, true);
  for (const type of ['change', 'cancel']) document.addEventListener(type, event => { if (event.target?.matches?.('input[type=file]')) setPicker(5000); }, true);
  // Если страницу всё же перезагрузило во время выбора фото — «Студия фото» открывается заново (черновик хранит сама студия).
  try {
    const at = Number(localStorage.getItem('noa-reopen-ps') || 0); localStorage.removeItem('noa-reopen-ps');
    if (at && Date.now() - at < 600000 && !new URLSearchParams(location.search).get('embed')) {
      let n = 0; const t = setInterval(() => { if (window.NOAModuleWindow) { clearInterval(t); window.NOAModuleWindow.open('photo-studio', '/?noa-open=photo-studio&embed=1', 'Студия фото'); } else if (++n > 30) clearInterval(t); }, 500);
    }
  } catch {}
  function updateBanner() {
    // Passive toast was too easy to miss on a long-lived installed PWA session (#61/#76): show a persistent
    // banner with an explicit button, and reload on its own once the composer is empty/unfocused.
    if (document.querySelector('.pwa-update-banner')) return;
    const bar = document.createElement('div'); bar.className = 'pwa-update-banner'; bar.setAttribute('role', 'status');
    bar.innerHTML = '<span>Доступно обновление</span><button type="button">Обновить</button>';
    bar.querySelector('button').addEventListener('click', () => location.reload());
    document.body.append(bar);
    // P1 #109: an auto-reload while the Android file picker was open (page hidden, composer empty and unfocused)
    // threw the user back to the home page and lost the attachment — never reload under an open chat/picker.
    const safeToReload = () => {
      if (document.visibilityState !== 'visible' || pickerOpen()) return false;
      if (document.querySelector('.nmw-box, #chat-dialog[open], #chat-attached > *, #room-attached > *')) return false;
      const field = document.querySelector('#chat-input, textarea:focus');
      return !field || (field !== document.activeElement && !field.value.trim());
    };
    const timer = setInterval(() => { if (safeToReload()) { clearInterval(timer); location.reload(); } }, 20000);
  }
  function openChat(session) { if (session && window.noaOpenAgent) window.noaOpenAgent(session); }
  const hash = /^#chat=([A-Za-z0-9_-]{1,120})$/.exec(location.hash);
  if (hash) { history.replaceState(null, '', location.pathname); window.addEventListener('load', () => setTimeout(() => openChat(hash[1]), 1500)); }
  if (!('serviceWorker' in navigator)) { if (button) button.hidden = true; return; }
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'noa-updated') updateBanner();
    if (event.data?.type === 'noa-open') openChat(event.data.session_id);
  });
  if (!button) return;
  const supported = 'PushManager' in window && 'Notification' in window;
  const key64 = text => { const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, c => c.charCodeAt(0)); };
  async function current() { const reg = await navigator.serviceWorker.ready; return reg.pushManager.getSubscription(); }
  async function paint() {
    if (!supported) { button.hidden = !ios; button.textContent = '🔔 Уведомления'; button.title = 'На iPhone уведомления работают в установленном приложении (iOS 16.4+)'; return; }
    const sub = await current().catch(() => null);
    button.hidden = false;
    button.textContent = sub && Notification.permission === 'granted' ? '🔔 Уведомления: вкл' : '🔕 Уведомления: выкл';
    button.dataset.on = sub && Notification.permission === 'granted' ? 'true' : 'false'; button.setAttribute('aria-pressed', button.dataset.on);
  }
  button.addEventListener('click', async () => {
    if (!supported || (ios && !standalone)) { alert('На iPhone: Safari → «Поделиться» → «На экран Домой», затем откройте приложение с иконки и нажмите «Включить уведомления».'); return; }
    if (button.dataset.on === 'true') {   // on → off: unsubscribe this device
      try { const sub = await current(); if (sub) { await fetch('/api/webpush/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe(); } toast('Уведомления выключены'); }
      catch (error) { toast(`Не удалось выключить уведомления: ${error.message || error}`); }
      paint(); return;
    }
    try {
      const permission = await Notification.requestPermission();   // must be inside the tap (iOS)
      if (permission !== 'granted') { toast('Уведомления не разрешены — включите их в настройках устройства.'); return; }
      const { publicKey } = await (await fetch('/api/webpush/key')).json();
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key64(publicKey) });
      const { main_id } = await (await fetch('/api/chat/sessions')).json();
      const response = await fetch('/api/webpush/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), session_id: main_id }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `HTTP ${response.status}`);
      toast('Уведомления включены'); paint();
    } catch (error) { toast(`Не удалось включить уведомления: ${error.message || error}`); }
  });
  async function ensureFresh() {
    // Reinstall/update can leave the push subscription missing or unregistered on the server while
    // permission stays 'granted'; refresh it quietly on load — never prompt (only the button tap may).
    if (!supported || Notification.permission !== 'granted') return;
    try {
      let sub = await current();
      if (!sub) {
        const { publicKey } = await (await fetch('/api/webpush/key')).json();
        const reg = await navigator.serviceWorker.ready;
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key64(publicKey) });
      }
      const { main_id } = await (await fetch('/api/chat/sessions')).json();
      await fetch('/api/webpush/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), session_id: main_id }) });
      paint();
    } catch (error) { /* quiet: background maintenance, user already granted permission */ }
  }
  paint();
  ensureFresh();
})();

(() => {
  // Back button / gesture (owner, 7 Oct 2026): while a chat, dialog or drawer is open, «Назад» returns to the main page
  // instead of leaving the installed app. One guard history entry is kept while anything is open and dropped when it closes.
  const OVERLAY = 'dialog[open], .side-drawer:not([hidden]), #chat-drawer:not([hidden])';
  const isOpen = () => !!document.querySelector(OVERLAY);
  let guarded = history.state?.noaGuard === true, skipPop = false;
  function goHome() {
    const cover = document.querySelector('dialog.cover-viewer[open]');   // a cover over «Задачи»: close only the picture
    if (cover) { cover.close(); return; }
    const chatDrawer = document.querySelector('#chat-drawer');
    if (chatDrawer && !chatDrawer.hidden) document.querySelector('#chat-drawer-close')?.click();
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    if (window.noaGoHome) window.noaGoHome();
    else { document.querySelectorAll('.side-drawer').forEach(drawer => { drawer.hidden = true; }); const backdrop = document.querySelector('#side-backdrop'); if (backdrop) backdrop.hidden = true; }
  }
  function sync() {
    if (isOpen() && !guarded) { history.pushState({ noaGuard: true }, ''); guarded = true; }
    else if (!isOpen() && guarded && history.state?.noaGuard) { skipPop = true; guarded = false; history.back(); }   // closed by ×: drop the guard
  }
  addEventListener('popstate', () => {
    guarded = false;
    if (skipPop) { skipPop = false; return; }
    if (isOpen()) goHome();
  });
  new MutationObserver(list => { if (list.some(m => m.target.matches?.('dialog, .side-drawer, #chat-drawer'))) sync(); })
    .observe(document.body, { attributes: true, attributeFilter: ['open', 'hidden'], subtree: true });
  sync();
})();
