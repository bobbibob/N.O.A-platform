// Chat as a desktop window (owner, 6 Oct 2026: «как у Photoshop или у Chrome»):
// drag the header to move, drag an edge or corner to resize, double-click the header to maximize/restore;
// drag a tab out of the tab strip to open that chat in its own browser window.
// Phones (narrow or short screens) keep the full-screen chat. Loaded before chat.js, runs after it (DOMContentLoaded).
(() => {
  const root = document.documentElement;
  const soloId = new URLSearchParams(location.search).get('chat-window');
  const validId = id => /^(ses_[A-Za-z0-9_]{6,80}|room_[a-f0-9-]{36})$/.test(id || '');
  const solo = validId(soloId);
  if (solo) root.classList.add('chat-solo');
  const desktop = matchMedia('(min-width: 761px) and (min-height: 500px)');
  // chat.js reads this to decide showModal() (blocks the whole page) vs show() (floating window only).
  window.noaChatFloating = () => desktop.matches && !solo;
  const geomKey = 'noa-chat-window-v1';
  const MIN_W = 420, MIN_H = 320, EDGE = 8;

  document.addEventListener('DOMContentLoaded', () => {
    const dialog = document.querySelector('#chat-dialog');
    const header = dialog?.querySelector('.chat-header');
    const tabs = document.querySelector('#chat-top-tabs');
    if (!dialog || !header || !tabs) return;

    if (solo) {
      document.title = 'Чат — ' + document.title;
      const open = () => soloId.startsWith('room_') ? window.noaOpenRoom?.(soloId) : window.noaOpenAgent?.(soloId);
      setTimeout(open, 200);
      dialog.addEventListener('close', () => window.close());
    }

    // ---- move / resize -------------------------------------------------------------------------
    const read = () => { try { return JSON.parse(localStorage.getItem(geomKey)) || null; } catch { return null; } };
    const save = g => { try { localStorage.setItem(geomKey, JSON.stringify(g)); } catch {} };
    const active = () => desktop.matches && !solo;
    function clamp(g) {
      const vw = innerWidth, vh = innerHeight;
      const w = Math.min(Math.max(g.w, MIN_W), vw), h = Math.min(Math.max(g.h, MIN_H), vh);
      return { x: Math.min(Math.max(g.x, 0), vw - w), y: Math.min(Math.max(g.y, 0), vh - h), w, h, max: Boolean(g.max) };
    }
    function apply(g) {
      if (!active() || !g) { dialog.classList.remove('chat-floating', 'chat-maximized'); dialog.style.cssText = ''; return; }
      dialog.classList.add('chat-floating'); dialog.classList.toggle('chat-maximized', g.max);
      const c = g.max ? { x: 0, y: 0, w: innerWidth, h: innerHeight } : clamp(g);
      Object.assign(dialog.style, { left: c.x + 'px', top: c.y + 'px', width: c.w + 'px', height: c.h + 'px' });
    }
    const current = () => { const r = dialog.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, max: false }; };
    new MutationObserver(() => { if (dialog.open) apply(read()); }).observe(dialog, { attributes: true, attributeFilter: ['open'] });
    addEventListener('resize', () => { if (dialog.open) apply(read()); });
    desktop.addEventListener('change', () => { if (dialog.open) apply(read()); });

    for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
      const handle = document.createElement('div'); handle.className = 'chat-resize'; handle.dataset.dir = dir; handle.setAttribute('aria-hidden', 'true');
      dialog.append(handle);
    }
    function track(event, target, onMove) {
      event.preventDefault();
      target.setPointerCapture(event.pointerId);
      dialog.classList.add('chat-dragging');
      const move = e => onMove(e);
      const up = () => {
        target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up);
        dialog.classList.remove('chat-dragging');
        const g = read(); if (g) save(clamp(g));
      };
      target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up);
    }
    dialog.addEventListener('pointerdown', event => {
      const handle = event.target.closest?.('.chat-resize');
      if (!handle || !active() || event.button !== 0) return;
      const start = read()?.max ? current() : (read() || current()), sx = event.clientX, sy = event.clientY, dir = handle.dataset.dir;
      track(event, handle, e => {
        const dx = e.clientX - sx, dy = e.clientY - sy, g = { ...start, max: false };
        if (dir.includes('e')) g.w = Math.max(MIN_W, start.w + dx);
        if (dir.includes('s')) g.h = Math.max(MIN_H, start.h + dy);
        if (dir.includes('w')) { g.w = Math.max(MIN_W, start.w - dx); g.x = start.x + start.w - g.w; }
        if (dir.includes('n')) { g.h = Math.max(MIN_H, start.h - dy); g.y = start.y + start.h - g.h; }
        save(g); apply(g);
      });
    });
    const interactive = 'button,a,input,select,textarea,label,summary,[role=button],[contenteditable]';
    // The title block (.chat-head-text, role=button: click expands details) fills most of the header,
    // so it is a drag handle too. The pointer is captured only after a 5px move: a plain click still reaches
    // the title; the click that follows a real drag is swallowed (the flag lives only until the next task).
    let dragged = false;
    header.addEventListener('click', c => { if (dragged) { c.preventDefault(); c.stopImmediatePropagation(); } }, { capture: true });
    header.addEventListener('pointerdown', event => {
      const title = event.target.closest('.chat-head-text');
      if (!active() || event.button !== 0 || (!title && event.target.closest(interactive))) return;
      const g0 = read() || current();
      const sx = event.clientX, sy = event.clientY;
      let start = null;
      const wait = e => {
        if (Math.hypot(e.clientX - sx, e.clientY - sy) < 5) return;
        stop();
        // Dragging a maximized window restores it under the pointer, like a desktop window.
        start = g0.max ? { ...g0, max: false, x: sx - Math.min(g0.w, innerWidth) / 2, y: 0 } : g0;
        dragged = true;
        track(e, header, m => { const g = { ...start, x: start.x + m.clientX - sx, y: start.y + m.clientY - sy }; save(g); apply(g); });
        header.addEventListener('pointerup', () => setTimeout(() => { dragged = false; }, 0), { once: true });
        header.addEventListener('pointercancel', () => { dragged = false; }, { once: true });
      };
      const stop = () => { removeEventListener('pointermove', wait); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop); };
      addEventListener('pointermove', wait); addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
    });
    header.addEventListener('dblclick', event => {
      if (!active() || event.target.closest(interactive)) return;
      const g = read() || current();
      if (g.max) { save({ ...g.restore, max: false }); apply(read()); }
      else { save({ ...g, max: true, restore: { x: g.x, y: g.y, w: g.w, h: g.h } }); apply(read()); }
    });

    // ---- tear-off tabs -------------------------------------------------------------------------
    if (solo) return;
    let drag = null;
    tabs.addEventListener('pointerdown', event => {
      const button = event.target.closest('.chat-tab-select');
      if (!button || !desktop.matches || event.button !== 0 || !validId(button.dataset.id)) return;
      drag = { button, id: button.dataset.id, sx: event.clientX, sy: event.clientY, moved: false, ghost: null };
      button.setPointerCapture(event.pointerId);
    });
    tabs.addEventListener('pointermove', event => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) < 8) return;
      if (!drag.moved) {
        drag.moved = true;
        drag.ghost = document.createElement('div'); drag.ghost.className = 'chat-tab-ghost';
        drag.ghost.textContent = drag.button.title || 'Чат'; dialog.append(drag.ghost);
      }
      const outside = isOutside(event);
      drag.ghost.classList.toggle('chat-tab-ghost-out', outside);
      drag.ghost.textContent = (outside ? '⧉ Новое окно: ' : '') + (drag.button.title || 'Чат');
      // The glass dialog (backdrop-filter) is the containing block of fixed children: position relative to it.
      const box = dialog.getBoundingClientRect();
      drag.ghost.style.transform = `translate(${event.clientX - box.left + 12}px, ${event.clientY - box.top + 12}px)`;
    });
    function isOutside(event) {
      const r = tabs.getBoundingClientRect();
      return event.clientY > r.bottom + 40 || event.clientY < r.top - 40 || event.clientX < 0 || event.clientY < 0 || event.clientX > innerWidth || event.clientY > innerHeight;
    }
    function finish(event) {
      if (!drag) return;
      const { button, id, moved, ghost } = drag; drag = null; ghost?.remove();
      if (!moved) return;
      // The drag is not a click: swallow the click that follows the pointerup.
      button.addEventListener('click', e => { e.preventDefault(); e.stopImmediatePropagation(); }, { capture: true, once: true });
      if (event.type !== 'pointerup' || !isOutside(event)) return;
      const w = Math.max(MIN_W, Math.round(dialog.offsetWidth * 0.8)), h = Math.max(MIN_H, Math.round(dialog.offsetHeight * 0.9));
      const left = Math.max(0, Math.round(event.screenX - 120)), top = Math.max(0, Math.round(event.screenY - 20));
      const win = window.open(`/?chat-window=${encodeURIComponent(id)}`, `noa-chat-${id}`, `popup,width=${w},height=${h},left=${left},top=${top}`);
      if (!win) return;
      // Like Chrome, the tab moves to the new window; the main agent tab always stays here too.
      const close = button.nextElementSibling;
      if (close?.classList.contains('chat-tab-close') && !close.disabled) setTimeout(() => close.click(), 0);
    }
    tabs.addEventListener('pointerup', finish);
    tabs.addEventListener('pointercancel', finish);
  });
})();
