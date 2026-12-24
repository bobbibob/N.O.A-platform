// Кнопка «🧩 Модули» + кнопки модулей в шапке. Включённый модуль добавляет свою кнопку, отключённый — убирается полностью
// (кнопка удаляется из DOM; API, страницы и скрипты модуля закрывает серверный шлюз).
// «Модули» — сам монтирует и верхнюю кнопку, и запись в шторке; восстанавливает их, если шапку перерисовали.
// На узком экране (≤600px) шапка прокручивается по горизонтали — кнопка ставится сразу после логотипа (а не до него,
// чтобы не отодвигать и не обрезать обязательный логотип при добавлении кнопок модулей, #80).
// #83 (владелец): порядок слева направо — логотип (неприкосновенный) → чат координатора (#noa-block) → кнопки модулей
// (между собой кнопки модулей можно переставлять). Якорь — блок координатора, а не сам логотип.
if (!window.NOAModuleWindow && !document.querySelector('script[data-module-window]')) { const sc = document.createElement('script'); sc.src = '/modules/module-window.js?v=14'; sc.dataset.moduleWindow = '1'; document.head.appendChild(sc); }
// Окно модуля поверх текущего экрана (module-window.js); без него — прежний переход.
const openModule = (id, url, title, opts) => {
  if (window.NOAModuleWindow) return window.NOAModuleWindow.open(id, url, title, opts);
  // module-window.js ещё грузится (на главной под нагрузкой — 6-25 с) — ждём его load, а не уходим страницей через 3 с.
  // Уход страницей — только при ошибке скрипта или через 30 с, и с noa-nowin=1: иначе modules-theme.js страницы модуля
  // снова отправит на /?noa-window=… и получится круг (Ревизор 12.11: /one-shot-task.html ↔ /, окно только на ~20 с).
  const away = () => { location.href = url + (url.includes('?') ? '&' : '?') + 'noa-nowin=1'; };
  const sc = document.querySelector('script[data-module-window]'); if (!sc) { away(); return; }
  let done = false; const go = () => { if (done) return; done = true; if (window.NOAModuleWindow) window.NOAModuleWindow.open(id, url, title, opts); else away(); };
  sc.addEventListener('load', go); sc.addEventListener('error', go); setTimeout(go, 30000);
};
const goModules = () => openModule('__modules', '/modules/', 'Модули');
function mountModules() {
  const bar = document.querySelector('.topbar');
  if (bar) {
    let b = document.getElementById('modules-open');
    if (!b) { b = document.createElement('button'); b.id = 'modules-open'; b.type = 'button'; b.className = 'topbar-button'; b.title = 'Модули'; b.textContent = '🧩 Модули'; bar.append(b); }
    if (!b.dataset.wired) { b.dataset.wired = '1'; b.addEventListener('click', goModules); }
    const afterAnchor = document.getElementById('noa-block') || document.getElementById('platform-logo-home'), narrow = matchMedia('(max-width:600px)').matches;
    if (narrow && afterAnchor && afterAnchor.nextElementSibling !== b) afterAnchor.after(b);
    else if (!narrow && b.parentElement !== bar) bar.append(b);
    b.hidden = false; b.style.display = '';
  }
  const sec = document.querySelector('#chat-view-studio > section');
  if (sec && !document.getElementById('studio-modules')) {
    const e = document.createElement('button'); e.id = 'studio-modules'; e.type = 'button'; e.className = document.getElementById('studio-tasks')?.className || 'topbar-button'; e.textContent = '🧩 Модули';
    e.addEventListener('click', goModules);
    const ref = document.getElementById('studio-teach') || sec.lastElementChild; ref ? ref.after(e) : sec.append(e);
  }
}
mountModules();
// Прямая ссылка на страницу модуля (?noa-window=/путь.html&t=Название) → окно-оверлей поверх главной.
try { const q = new URLSearchParams(location.search), w = q.get('noa-window'), tt = q.get('t'); if (w && /^\/(?!\/)[^\s]*$/.test(w)) { q.delete('noa-window'); q.delete('t'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); openModule('w:' + w.split('?')[0], w, tt || w.split('?')[0].replace(/^\/|\.html$/g, ''), { autoTitle: !tt }); } } catch {}
addEventListener('DOMContentLoaded', mountModules); addEventListener('load', mountModules);
matchMedia('(max-width:600px)').addEventListener('change', mountModules);
{ const bar = document.querySelector('.topbar'); if (bar) new MutationObserver(() => { if (!document.getElementById('modules-open') || document.getElementById('modules-open').hidden) mountModules(); }).observe(bar, { childList: true }); }
// Раскладка (#69): шторка = ВСЕ установленные модули; верх = выбранное подмножество (pins, хранится на сервере: /api/modules/pins).
// Пока выбора не было (pins=null) наверху показаны все — как раньше. Кнопка «Модули» и логотип не затрагиваются.
// href кнопки модуля бывает «не настоящим» (напр. banners: /#chat — клиентский хеш-роут SPA без своей страницы);
// openModule грузит его в iframe с ?embed=1, а хеш-роут этот параметр не видит → открывается вся главная (связной, net2).
// Таким href доверяем только если это реальный путь: не /#.../#... и не уже /modules/view.html.
const moduleHref = m => {
  const h = m.ui?.button?.href;
  if (h && !/^\/?#/.test(h) && !/^\/modules\/view\.html/.test(h)) return h;
  return (m.web?.scripts?.length || m.web?.fragments?.length) ? '/?noa-open=' + encodeURIComponent(m.id) : '/modules/view.html?id=' + encodeURIComponent(m.id);
};
let rtTimer = 0, rtTries = 0;
async function layoutModules() {
  window.__modRtPoll = false;
  try {
    const [r, pr] = await Promise.all([fetch('/api/modules', { credentials: 'same-origin' }), fetch('/api/modules/pins', { credentials: 'same-origin' }).catch(() => null)]);
    if (!r.ok) return;
    let pins = null; try { if (pr?.ok) pins = (await pr.json()).pins; } catch {}
    const bar = document.querySelector('.topbar'), anchor = document.getElementById('modules-open'), sec = document.querySelector('#chat-view-studio > section');
    const sample = document.getElementById('studio-tasks')?.className || 'topbar-button';
    for (const m of (await r.json()).modules || []) {
      if (m.kind === 'theme' || m.id === 'theme-loader' || m.id === 'demo-mod') continue; // темы и служебные — не в шторке/шапке, только через селектор тем
      for (const hid of m.ui?.hide || []) { const h = document.getElementById(hid); if (h) { h.hidden = !m.enabled; h.style.display = m.enabled ? '' : 'none'; } }
      const bt = m.ui?.button;
      // шторка: ЛЮБОЙ установленный модуль получает запись #studio-mod-<id> (с иконкой), даже без ui.button (#73).
      // Встроенные со своей кнопкой (studio-<x> ↔ <x>-open) — через уже существующую кнопку, не дублируем.
      const dr = bt?.id && document.getElementById('studio-' + bt.id.replace(/-open$/, ''));
      if (dr && dr.id !== 'studio-modules') { dr.hidden = !m.enabled; dr.style.display = m.enabled ? '' : 'none'; }
      else if (!m.builtin && sec) {
        let d = document.getElementById('studio-mod-' + m.id);
        if (!m.enabled) d?.remove();
        else {
          const href = moduleHref(m);
          if (!d) {
            d = document.createElement('button'); d.id = 'studio-mod-' + m.id; d.type = 'button'; d.className = sample; d.dataset.module = m.id;
            d.style.cssText = 'display:flex;align-items:center;gap:8px';
            const ic = document.createElement(m.icon ? 'img' : 'span'); ic.style.cssText = 'width:20px;height:20px;border-radius:5px;object-fit:cover;flex:none';
            if (m.icon) { ic.src = m.icon; ic.alt = ''; } else { ic.textContent = '🧩'; ic.style.cssText += ';font-size:16px;line-height:20px;text-align:center'; }
            const lab = document.createElement('span'); lab.textContent = bt?.label || m.name;
            d.append(ic, lab);
            d.addEventListener('click', () => openModule(m.id, href, bt?.label || m.name));
            (document.getElementById('studio-modules') || sec.lastElementChild)?.before(d);
          }
          if (d) {
            // Состояние загрузки серверной части: ⏳ загружается → ✓ готов / ⚠ ошибка (из runtime в /api/modules).
            let bg = d.querySelector('.mod-rt'); const rt = m.runtime;
            if (!rt) bg?.remove();
            else {
              if (!bg) { bg = document.createElement('span'); bg.className = 'mod-rt'; bg.style.cssText = 'margin-left:auto;font-size:13px'; d.append(bg); }
              bg.textContent = rt.state === 'ready' ? '✓' : rt.state === 'error' ? '⚠' : '⏳';
              bg.title = rt.state === 'ready' ? 'Модуль загружен' + (rt.ms != null ? ' (' + rt.ms + ' мс)' : '') : rt.state === 'error' ? 'Ошибка загрузки: ' + (rt.error || '') : 'Модуль загружается…';
              if (rt.state === 'loading') window.__modRtPoll = true;
            }
          }
        }
      }
      if (!bt) continue;
      const pinned = m.enabled && (pins ? pins.includes(m.id) : true);
      let el = bt.id && document.getElementById(bt.id);
      if (!m.enabled) { el?.remove(); continue; }
      if (!pinned) { if (m.builtin) { if (el) { el.hidden = true; el.style.display = 'none'; } } else el?.remove(); continue; }
      if (m.builtin) { if (el) { el.hidden = false; el.style.display = ''; } continue; }
      if (!el && bar) {
        el = document.createElement('button'); el.type = 'button'; el.className = 'topbar-button'; el.dataset.module = m.id; el.textContent = bt.label;
        el.addEventListener('click', () => openModule(m.id, moduleHref(m), bt.label || m.name)); bar.insertBefore(el, anchor);
      }
    }
  } catch {}
  clearTimeout(rtTimer); if (window.__modRtPoll && rtTries++ < 12) rtTimer = setTimeout(layoutModules, 5000); else if (!window.__modRtPoll) rtTries = 0;
}
layoutModules();
// Веб-часть включённых модулей: фрагменты → стили → скрипты (по порядку). У отключённых ничего не подгружается.
// embed=1 (окно модуля — module-window.js грузит сюда /?noa-open=<id>&embed=1): грузим ТОЛЬКО целевой модуль,
// чтобы его диалог открылся сразу, а не после последовательной загрузки скриптов всех установленных модулей (#90-перф, приоритет владельца).
(async () => {
  try {
    const r = await fetch('/api/modules/web', { credentials: 'same-origin' });
    if (!r.ok) return;
    const all = (await r.json()).modules || [];
    const eq = new URLSearchParams(location.search), embedId = eq.get('embed') === '1' ? eq.get('noa-open') : null;
    const mods = embedId ? all.filter(m => m.id === embedId) : all;
    for (const m of mods) for (const f of m.fragments) {
      const at = document.querySelector(f.mount); if (!at) continue;
      const t = document.createElement('template'); t.innerHTML = f.html;
      // Скрипты внутри фрагмента в template инертны — вынимаем их и подключаем настоящими элементами:
      // так модуль может стартовать сразу (фрагменты грузятся раньше скриптов модулей). координатор, 01.11.2026.
      const fragScripts = [...t.content.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
      for (const s of [...t.content.querySelectorAll('script[src]')]) s.remove();
      for (const n of t.content.children) n.dataset.module = m.id;
      ({ beforeend: () => at.append(t.content), afterbegin: () => at.prepend(t.content), beforebegin: () => at.before(t.content), afterend: () => at.after(t.content) })[f.position]();
      for (const src of fragScripts) {
        const s = document.createElement('script'); s.src = src; s.async = false; s.dataset.module = m.id;
        document.body.append(s);
      }
    }
    for (const m of mods) for (const u of m.styles) { if (document.head.querySelector(`link[href="${u}"]`)) continue; const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = u; l.dataset.module = m.id; document.head.append(l); }
    if (embedId) { for (const m of mods) for (const u of m.scripts) { const s = document.createElement('script'); s.src = u; s.async = false; s.dataset.module = m.id; document.body.append(s); } return; } // embed: параллельная загрузка с сохранением порядка
    // Скрипты модулей грузим параллельно, но выполняем в порядке модулей: у динамически
    // вставленных <script> с async=false выполнение идёт в порядке вставки (спецификация HTML).
    // Раньше был последовательный await onload — на медленной сети модуль в конце списка
    // подключался через десятки секунд (координатор, 01.11.2026, для audio-mode).
    const scriptJobs = [];
    for (const m of mods) for (const u of m.scripts) {
      const s = document.createElement('script'); s.src = u; s.async = false; s.dataset.module = m.id;
      document.body.append(s);
      scriptJobs.push(new Promise(ok => { s.onload = s.onerror = () => ok(); setTimeout(ok, 4000); }));
    }
    await Promise.all(scriptJobs);
  } catch {}
})();

// Чистый демонтаж без перезагрузки: всё, что модуль внёс в DOM (кнопки, фрагменты, стили, скрипты), помечено data-module.
// Страница «Модули» после включения/отключения шлёт событие — остальные вкладки демонтируют/перемонтируют модуль.
window.NOA_MODULES = { unmount: id => document.querySelectorAll(`[data-module="${id}"]`).forEach(n => n.remove()) };
try {
  const ch = new BroadcastChannel('noa-modules');
  // P0 (владелец): модуль, открытый оверлеем (NOAModuleWindow), не должен терять его из-за фонового reload —
  // если есть открытое/свёрнутое окно модуля, обновляем только раскладку кнопок, страницу не перезагружаем.
  ch.onmessage = e => { const d = e.data || {}; if (d.pins) { layoutModules(); return; } if (d.enabled === false) window.NOA_MODULES.unmount(d.id); layoutModules(); if (window.NOAModuleWindow && window.NOAModuleWindow.list().length) return; location.reload(); };
} catch {}

// Переход со страницы «Модули» (☰ → /#menu): открыть шторку
if (location.hash === '#menu') {
  let n = 0;
  const t = setInterval(() => {
    if (window.noaOpenDrawer) { clearInterval(t); history.replaceState(null, '', location.pathname + location.search); window.noaOpenDrawer('studio'); }
    else if (++n > 50) clearInterval(t);
  }, 100);
}

// Красный бейдж «доступно обновлений» на кнопках «Модули» (решение владельца 26.10: кнопка «Обновить» + бейдж + вкладка «Обновления»).
(function () {
  if (window.__nmUpdBadge) return; window.__nmUpdBadge = true;
  const vn = v => String(v || '0').split(/[-+]/)[0].split('.').map(x => parseInt(x, 10) || 0);
  const lt = (a, b) => { a = vn(a); b = vn(b); for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d < 0; } return false; };
  const j = u => fetch(u, { cache: 'no-store', credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).catch(() => null);
  // стили .nm-upd — во внешнем chat-layout.css (CSP: inline <style> блокируется)
  let n = 0;
  const paint = () => { for (const id of ['modules-open', 'studio-modules']) { const b = document.getElementById(id); if (!b) continue;
    let s = b.querySelector('.nm-upd'); if (!s) { s = document.createElement('span'); s.className = 'nm-upd'; s.setAttribute('aria-label', 'Доступны обновления модулей'); b.append(s); }
    s.textContent = n > 99 ? '99+' : n; s.hidden = !n; s.title = n ? 'Обновлений модулей: ' + n : ''; } };
  const tick = () => Promise.all([j('/api/modules'), j('/catalog/catalog.json'), j('/catalog/pkg/index.json')]).then(r => {
    if (!r[0] || !r[1] || !r[2]) return;
    const inst = {}; (r[0].modules || []).forEach(m => { if (!m.builtin) inst[m.id] = m.version; });
    n = 0; (r[1].modules || []).forEach(m => { if (r[2][m.id] && inst[m.id] && lt(inst[m.id], m.version)) n++; });
    paint(); });
  tick(); setInterval(tick, 60000); setInterval(paint, 3000);
  window.addEventListener('noa:modules-changed', tick);
})();
