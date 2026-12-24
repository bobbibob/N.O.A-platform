// Единое окно модуля поверх текущего экрана (iframe-оверлей): «свернуть» (чип внизу), «закрыть», Esc.
// NOAModuleWindow.open(id, url, title) — один экземпляр на модуль; повторный клик разворачивает свёрнутое.
// Стиль — как у окон чатов: стеклянный фон на переменных темы, скруглённые углы, тень, drag+resize (desktop),
// фуллскрин без drag на мобильных. Позиция/размер запоминаются в localStorage по id модуля.
(function () {
  if (window.NOAModuleWindow) return;
  const wins = new Map();
  const MOBILE = () => window.innerWidth <= 680;
  const GKEY = id => 'nmw-geom:' + id;
  if (!document.getElementById('nmw-css')) { const st = document.createElement('style'); st.id = 'nmw-css';
    st.textContent = `
@keyframes nmw-in{from{opacity:0;transform:scale(.94) translateY(6px)}to{opacity:1;transform:none}}
@keyframes nmw-out{to{opacity:0;transform:scale(.96) translateY(4px)}}
@keyframes nmw-spin{to{transform:rotate(360deg)}}
.nmw-backdrop{position:fixed;inset:0;z-index:2147483000;background:color-mix(in srgb,var(--ink,#000) 14%,transparent);pointer-events:none}
[data-module-window]{position:fixed;display:flex;flex-direction:column;z-index:2147483001;border:1px solid var(--line,var(--border,#333));border-radius:18px;box-shadow:0 24px 80px color-mix(in srgb,var(--ink,#000) 35%,transparent),0 2px 10px color-mix(in srgb,var(--ink,#000) 20%,transparent);background:color-mix(in srgb,var(--paper,var(--bg,#111)) 86%,transparent);-webkit-backdrop-filter:blur(18px) saturate(1.3);backdrop-filter:blur(18px) saturate(1.3);color:var(--ink,var(--fg,#eee));overflow:hidden;animation:nmw-in .26s cubic-bezier(.2,.8,.2,1)}
[data-module-window].nmw-full{inset:0 !important;left:0 !important;top:0 !important;width:100% !important;height:100% !important;border-radius:0;box-shadow:none}
[data-module-window].nmw-closing{animation:nmw-out .16s ease-in forwards}
[data-module-window].nmw-mini{animation:nmw-out .16s ease-in forwards}
.nmw-bar{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 14px;background:color-mix(in srgb,var(--surface,var(--panel,#1b1b1b)) 70%,transparent);border-bottom:1px solid var(--line,var(--border,#333));flex:none;cursor:grab;user-select:none;touch-action:none}
.nmw-bar.nmw-dragging{cursor:grabbing}
.nmw-btn{width:30px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:transparent;color:var(--muted,inherit);font-size:14px;line-height:1;cursor:pointer;transition:background .15s,color .15s}
.nmw-btn:hover,.nmw-btn:focus-visible{background:color-mix(in srgb,var(--ink,#000) 10%,transparent);color:var(--ink,inherit)}
.nmw-resize{position:absolute;right:2px;bottom:2px;width:16px;height:16px;cursor:nwse-resize;opacity:.55;touch-action:none}
.nmw-resize::after{content:"";position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-right:2px solid var(--muted,#888);border-bottom:2px solid var(--muted,#888);border-radius:0 0 3px 0}
.nmw-load{position:absolute;inset:48px 0 0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:color-mix(in srgb,var(--paper,var(--bg,#111)) 92%,transparent);pointer-events:none;transition:opacity .2s}
.nmw-load i{width:38px;height:38px;border:3px solid var(--line,var(--border,#444));border-top-color:currentColor;border-radius:50%;animation:nmw-spin .8s linear infinite}
@keyframes nmw-chip-in{from{opacity:0;transform:translateX(-16px) scale(.9)}to{opacity:1;transform:none}}
@keyframes nmw-chip-out{to{opacity:0;transform:translateX(-16px) scale(.9)}}
.nmw-chip-dock{animation:nmw-chip-in .22s cubic-bezier(.2,.8,.2,1)}
.nmw-chip-dock.nmw-chip-out{animation:nmw-chip-out .16s ease-in forwards}
.nmw-chip{display:flex;align-items:center;gap:6px;padding:7px 14px;border:1px solid var(--line,var(--border,#444));border-radius:999px;background:color-mix(in srgb,var(--surface,var(--panel,#1b1b1b)) 82%,transparent);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);box-shadow:0 10px 30px color-mix(in srgb,var(--ink,#000) 25%,transparent);color:inherit;cursor:pointer;width:140px;overflow:hidden}
.nmw-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (prefers-reduced-motion:reduce){[data-module-window],[data-module-window].nmw-closing,[data-module-window].nmw-mini,.nmw-chip-dock,.nmw-chip-dock.nmw-chip-out{animation:none}.nmw-load i{animation-duration:2.4s}}
`;
    try { const cs = new CSSStyleSheet(); cs.replaceSync(st.textContent); document.adoptedStyleSheets = [...document.adoptedStyleSheets, cs]; } catch { document.head.appendChild(st); } } // CSP style-src 'self' блокирует <style>; constructable sheet разрешён
  const css = 'position:fixed;z-index:2147483000;';
  const mk = (tag, st, txt) => { const e = document.createElement(tag); if (st) e.style.cssText = st; if (txt != null) e.textContent = txt; return e; };
  const embedUrl = u => u + (u.includes('?') ? '&' : '?') + 'embed=1';
  function dockAnchor() {
    const el = document.querySelector('#agent-tree-canvas') || document.querySelector('.agent-tree') || document.querySelector('.geo-scene');
    const r = el ? el.getBoundingClientRect() : null;
    if (r && r.left >= 136) return { left: 8, top: Math.max(72, r.top + 8), dir: 1 };
    return { left: 8, top: window.innerHeight - 56, dir: -1 };
  }
  function chips() { const a = dockAnchor(); let i = 0; for (const w of wins.values()) if (w.min) { w.chip.style.left = a.left + 'px'; w.chip.style.top = (a.top + i * a.dir * 48) + 'px'; i++; } }
  function loadGeom(id) { try { return JSON.parse(localStorage.getItem(GKEY(id)) || 'null'); } catch { return null; } }
  function saveGeom(id, g) { try { localStorage.setItem(GKEY(id), JSON.stringify(g)); } catch {} }
  function defaultGeom() {
    const width = Math.min(920, window.innerWidth - 40), height = Math.min(640, window.innerHeight - 64);
    return { left: Math.round((window.innerWidth - width) / 2), top: Math.round((window.innerHeight - height) / 2), width, height };
  }
  function clampGeom(g) {
    const width = Math.max(320, Math.min(g.width, window.innerWidth)), height = Math.max(240, Math.min(g.height, window.innerHeight));
    const left = Math.max(-width + 160, Math.min(g.left, window.innerWidth - 80));
    const top = Math.max(0, Math.min(g.top, window.innerHeight - 40));
    return { left, top, width, height };
  }
  function applyGeom(box, g) { box.style.left = g.left + 'px'; box.style.top = g.top + 'px'; box.style.width = g.width + 'px'; box.style.height = g.height + 'px'; }
  function applyMode(w) {
    if (MOBILE()) { w.box.classList.add('nmw-full'); w.resize.style.display = 'none'; }
    else { w.box.classList.remove('nmw-full'); w.resize.style.display = 'block'; applyGeom(w.box, clampGeom(w.geom)); }
  }
  window.addEventListener('resize', () => { chips(); for (const w of wins.values()) if (!w.min) applyMode(w); });
  function setMin(w, v) {
    w.min = v;
    if (v) {
      w.box.classList.add('nmw-mini');
      setTimeout(() => { w.box.style.display = 'none'; w.box.classList.remove('nmw-mini'); }, 160);
      w.chip.classList.remove('nmw-chip-out'); w.chip.classList.add('nmw-chip-dock'); w.chip.style.display = 'flex';
    } else {
      w.chip.classList.add('nmw-chip-out');
      setTimeout(() => { w.chip.style.display = 'none'; w.chip.classList.remove('nmw-chip-dock', 'nmw-chip-out'); }, 160);
      w.box.style.display = 'flex'; applyMode(w);
    }
    chips();
  }
  function close(id) { const w = wins.get(id); if (!w) return; wins.delete(id); w.chip.remove(); w.box.classList.add('nmw-closing'); setTimeout(() => w.box.remove(), 160); chips(); }
  function dragInit(w, bar) {
    let sx, sy, sg;
    bar.addEventListener('pointerdown', e => {
      if (e.target.closest('.nmw-btn') || MOBILE()) return;
      sx = e.clientX; sy = e.clientY; sg = { ...w.geom };
      bar.setPointerCapture(e.pointerId); bar.classList.add('nmw-dragging');
      const move = ev => { w.geom = clampGeom({ ...sg, left: sg.left + (ev.clientX - sx), top: sg.top + (ev.clientY - sy) }); applyGeom(w.box, w.geom); };
      const up = () => { bar.classList.remove('nmw-dragging'); bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); saveGeom(w.id, w.geom); };
      bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up);
    });
  }
  function resizeInit(w, handle) {
    handle.addEventListener('pointerdown', e => {
      if (MOBILE()) return;
      const sx = e.clientX, sy = e.clientY, sg = { ...w.geom };
      handle.setPointerCapture(e.pointerId);
      const move = ev => { w.geom = clampGeom({ ...sg, width: sg.width + (ev.clientX - sx), height: sg.height + (ev.clientY - sy) }); applyGeom(w.box, w.geom); };
      const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); saveGeom(w.id, w.geom); };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
    });
  }
  function open(id, url, title, opts) {
    const w0 = wins.get(id); if (w0) { setMin(w0, false); return; }
    const box = mk('div'); box.dataset.moduleWindow = id; box.setAttribute('role', 'dialog');
    const bar = mk('div'); bar.className = 'nmw-bar';
    const seal = mk('img', 'width:26px;height:26px;flex:none;border-radius:50%'); seal.src = '/logo-seal.svg?v=2'; seal.alt = 'Novus Ordo Agentum'; seal.width = 26; seal.height = 26;
    const ttl = mk('strong', 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px', title || id);
    const bMin = mk('button', null, '–'); bMin.type = 'button'; bMin.className = 'nmw-btn'; bMin.title = 'Свернуть'; bMin.setAttribute('aria-label', 'Свернуть');
    const bClose = mk('button', null, '✕'); bClose.type = 'button'; bClose.className = 'nmw-btn'; bClose.title = 'Закрыть (Esc)'; bClose.setAttribute('aria-label', 'Закрыть');
    bar.append(seal, ttl, bMin, bClose);
    const fr = mk('iframe', 'flex:1;width:100%;border:0;background:transparent'); fr.src = embedUrl(url); fr.title = title || id;
    // fragment-модуль открывается как /?noa-open=<id>: во фрейме грузится вся главная, поэтому прячем её, оставляем только диалог модуля.
    const isFrag = /(^|[?&])noa-open=/.test(url);
    // embed запоминаем здесь, а не читаем из location.search фрейма: модули (agent-monitor и др.) могут стереть query через replaceState.
    const wantPath = new URL(fr.src, location.href).pathname;
    const inFrame = () => { const l = fr.contentWindow.location; return l.href !== 'about:blank' && l.pathname === wantPath; };
    const embedCss = '.topbar,header.noa-ai-top nav{display:none!important}html[data-nmw-home] body>:not(dialog):not(.noa-dep-window):not(:has(dialog[open],.noa-dep-window)){display:none!important}html[data-nmw-embed]:has(dialog[open],.noa-dep-window) body>:not(dialog):not(.noa-dep-window):not(:has(dialog[open],.noa-dep-window)){display:none!important}html:has(dialog[open]) body{visibility:hidden!important;background:transparent!important}html:has(dialog[open]) dialog{visibility:visible!important}html:has(.noa-dep-window) body{visibility:hidden!important;background:transparent!important}html:has(.noa-dep-window) .noa-dep-window{visibility:visible!important;position:fixed!important;inset:0!important;padding:0!important;background:var(--paper,transparent)!important;display:block!important;overflow:auto!important}html[data-nmw-embed] .noa-dep-whead{display:none!important}html[data-nmw-embed] .noa-dep-window>.noa-dep-card{width:100%!important;max-height:none!important;border:0!important;border-radius:0!important;background:transparent!important;padding:0!important;overflow:visible!important}html[data-nmw-embed] .noa-dep-name{overflow:visible!important;text-overflow:clip!important;white-space:normal!important}html[data-nmw-embed] .noa-dep-card li{flex-wrap:wrap}';
    const styleFrame = () => { try { const d = fr.contentDocument; if (!d || !d.head || !inFrame() || d.documentElement.hasAttribute('data-nmw-embed')) return; const css = embedCss; const cs = new fr.contentWindow.CSSStyleSheet(); cs.replaceSync(css); d.adoptedStyleSheets = [...d.adoptedStyleSheets, cs]; d.documentElement.setAttribute('data-nmw-embed', '1'); if (fr.contentWindow.location.pathname === '/') d.documentElement.setAttribute('data-nmw-home', '1'); const sy = () => { const h = document.documentElement, f = d.documentElement; ['data-theme', 'data-mode', 'data-page-theme'].forEach(k => { const v = h.getAttribute(k); if (v == null) f.removeAttribute(k); else f.setAttribute(k, v); }); }; sy(); new MutationObserver(sy).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode', 'data-page-theme'] }); } catch {} };
    fr.addEventListener('load', styleFrame);
    const ld = mk('div'); ld.className = 'nmw-load'; ld.append(mk('i'), mk('span', 'opacity:.7', 'Запуск: ' + (title || id)));
    // Спиннер снимаем по факту готовности, не по load всего iframe: у фрагмент-модулей load фрейма — это загрузка главной
    // (до открытия диалога модуля), из-за чего пользователь видел вспышку главной страницы под спиннером (приоритет владельца, скрин net2).
    let ready = false;
    const removeLoader = () => { if (ready) return; ready = true; ld.style.opacity = '0'; setTimeout(() => ld.remove(), 220); };
    const checkReady = () => { if (ready) return true; try { if (!isFrag) { if (inFrame()) { removeLoader(); return true; } return false; } if (fr.contentDocument?.querySelector('dialog[open],.noa-dep-window')) { removeLoader(); return true; } } catch {} return false; };
    { let n = 0; const t = setInterval(() => { styleFrame(); if (checkReady() || ++n > (isFrag ? 600 : 150)) clearInterval(t); }, 100); }
    fr.addEventListener('load', () => { if (!isFrag) removeLoader(); });
    setTimeout(removeLoader, isFrag ? 60000 : 8000); // предохранитель (фрагмент-модуль под нагрузкой грузится 10-25 с — иначе пустое чёрное тело): диалог не появился (ошибка модуля) — не держим спиннер вечно
    const resize = mk('div'); resize.className = 'nmw-resize';
    box.append(bar, fr, ld, resize);
    const chip = mk('button'); chip.type = 'button'; chip.className = 'nmw-chip'; chip.style.cssText = css + 'display:none'; chip.append(mk('span', null, '▢ ' + (title || id)));
    // Прямая ссылка без t= (заголовок страницы ещё не разобран при переходе): берём <title> страницы модуля после загрузки.
    if (opts?.autoTitle) fr.addEventListener('load', () => { try { const dt = fr.contentDocument?.title?.trim(); if (dt && inFrame()) { ttl.textContent = dt; fr.title = dt; chip.firstChild.textContent = '▢ ' + dt; } } catch {} });
    const geom = clampGeom(loadGeom(id) || defaultGeom());
    const w = { id, box, chip, resize, min: false, geom }; wins.set(id, w);
    applyMode(w);
    bMin.addEventListener('click', () => setMin(w, true)); bClose.addEventListener('click', () => close(id)); chip.addEventListener('click', () => setMin(w, false));
    dragInit(w, bar); resizeInit(w, resize);
    document.body.append(box, chip);
  }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const vis = [...wins].filter(([, w]) => !w.min).pop(); if (vis) { close(vis[0]); e.stopPropagation(); }
  }, true);
  window.NOAModuleWindow = { open, close, list: () => [...wins.keys()] };
})();
