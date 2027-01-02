(() => {
  // CSP style-src 'self': inline style="" в innerHTML игнорируется, поэтому стили — через constructable stylesheet (без отдельного файла и рестарта).
  const sheet = new CSSStyleSheet(); sheet.replaceSync(`/* Browser Bridge: плашка и окно инструкции. CSP style-src 'self' — только классы, без inline style="" */
#bridge-ext-btn{position:fixed;right:8px;bottom:84px;z-index:34;display:inline-flex;align-items:center;gap:6px;font:12px/1 Inter,system-ui,sans-serif;padding:6px 9px;border-radius:14px;background:rgba(20,32,28,.72);color:#fff;text-decoration:none;opacity:.85;cursor:pointer}
/* Общий правый док плашек (Мост, Замок, Доступ): одна колонка снизу вверх, без наложений; левый нижний угол — док голоса техника (#am-dock). */
#noa-float-dock{position:fixed;right:max(8px,env(safe-area-inset-right));bottom:max(8px,env(safe-area-inset-bottom));z-index:34;display:flex;flex-direction:column-reverse;align-items:flex-end;gap:6px;pointer-events:none;max-width:calc(100vw - 16px)}
body:has(#chat-fab:not([hidden])) #noa-float-dock{bottom:calc(max(16px,env(safe-area-inset-bottom)) + 64px)}
#noa-float-dock>*{position:static!important;inset:auto!important;margin:0!important;pointer-events:auto}
#bridge-ext-btn:hover{opacity:1}#bridge-ext-btn .bx-dot{width:9px;height:9px;border-radius:50%;background:#cbd5c8}
#bridge-ext-btn.on .bx-dot{background:#4ade80}#bridge-ext-btn.off .bx-dot{background:#f87171}#bridge-ext-btn.wait .bx-dot{background:#cbd5c8}
#bridge-ext-modal .bx-state{margin:0 0 12px;padding:8px 12px;border-radius:10px;background:rgba(44,96,69,.1);font-weight:600}
#bridge-ext-modal{position:fixed;inset:0;z-index:100;background:rgba(20,32,28,.55);display:flex;align-items:center;justify-content:center;padding:16px}
#bridge-ext-modal .bx-card{max-width:560px;width:100%;max-height:90vh;overflow:auto;background:var(--paper,#fafbf7);color:var(--ink,#202d29);border:1px solid var(--line,#e1e6df);border-radius:16px;padding:22px 24px;font:15px/1.5 Inter,system-ui,sans-serif;box-shadow:0 18px 50px rgba(0,0,0,.3)}
#bridge-ext-modal h3{margin:0 0 12px;font-size:19px;color:var(--green,#2c6045)}
#bridge-ext-modal ol{padding-left:22px;margin:0 0 18px}#bridge-ext-modal li{margin:0 0 8px}
#bridge-ext-modal .bx-actions{display:flex;gap:10px;flex-wrap:wrap}
#bridge-ext-modal .bx-btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border-radius:12px;font:600 15px Inter,system-ui,sans-serif;text-decoration:none;cursor:pointer;border:1px solid var(--green,#2c6045)}
#bridge-ext-modal .bx-primary{background:var(--green,#2c6045);color:#fff}
#bridge-ext-modal .bx-close{background:transparent;color:var(--green,#2c6045)}
`); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  let stateText = 'Мост: проверяем…';
  const btn = document.createElement('a');
  btn.id = 'bridge-ext-btn'; btn.href = '#'; btn.className = 'wait'; btn.setAttribute('aria-live', 'polite');
  btn.innerHTML = '<span aria-hidden="true">🧩</span><span>Мост</span><i class="bx-dot"></i>';
  const show = (ok, text, wait, tip) => {
    btn.className = wait ? 'wait' : ok ? 'on' : 'off'; stateText = text;
    btn.title = text + (tip ? ' · ' + tip : '') + '. Нажмите — установка расширения Chrome и статус.';
    const st = document.querySelector('#bridge-ext-modal .bx-state'); if (st) st.textContent = text;
  };
  async function tick() {
    try {
      const s = await (await fetch('/api/browser-bridge/status', { cache: 'no-store' })).json();
      if (!s.lastSeen) { show(false, 'Мост: ждём расширение…', true, 'расширение ещё не подключалось'); return; }
      const ago = Math.round((Date.now() - Date.parse(s.lastSeen)) / 60000);
      const tip = 'последний опрос ' + new Date(s.lastSeen).toLocaleTimeString('ru-RU', { timeZone: globalThis.NOA_TZ });
      if (s.connected) show(true, 'Мост: подключён', false, tip); else show(false, 'Мост: нет связи ' + ago + ' мин', false, tip);
    } catch { show(false, 'Мост: нет ответа панели'); }
  }
  // Кнопка «Расширение Chrome»: скачать ZIP + инструкция установки (ключ моста внутри, настраивать ничего не нужно).
  btn.addEventListener('click', e => {
    e.preventDefault();
    if (document.getElementById('bridge-ext-modal')) return;
    const m = document.createElement('div');
    m.id = 'bridge-ext-modal';
    m.innerHTML = '<div class="bx-card" role="dialog" aria-modal="true">'
      + '<h3>Расширение Chrome (Browser Bridge)</h3><div class="bx-state"></div>'
      + '<ol><li>Нажмите «Скачать ZIP» и распакуйте архив — получится папка <b>noa-browser-bridge</b>.</li>'
      + '<li>В Chrome откройте <b>chrome://extensions</b> и включите «Режим разработчика».</li>'
      + '<li>Нажмите «Загрузить распакованное» и выберите папку <b>noa-browser-bridge</b>.</li>'
      + '<li>Всё: ключ и адрес уже внутри. Через несколько секунд индикатор «Мост» станет зелёным. Жёлтая полоска «отлаживается расширением» — это нормально.</li>'
      + '<li>Обновление: скачайте ZIP заново, замените папку и нажмите ⟳ у расширения на chrome://extensions.</li></ol>'
      + '<div class="bx-actions"><a class="bx-btn bx-primary" href="/api/browser-bridge/extension.zip" download="noa-browser-bridge.zip">Скачать ZIP</a>'
      + '<button type="button" class="bx-btn bx-close">Закрыть</button></div></div>';
    m.addEventListener('click', ev => { if (ev.target === m || ev.target.tagName === 'BUTTON') m.remove(); });
    document.body.appendChild(m); m.querySelector('.bx-state').textContent = stateText; tick();
  });
  const dock = document.createElement('div'); dock.id = 'noa-float-dock';
  document.body.appendChild(dock); dock.appendChild(btn); tick();
  // техник 30.12 (№10): опрос раз в 30 с и только на видимой вкладке — 29.12 при перегрузке VPS1 /status висел и обрывался (499).
  setInterval(() => { if (!document.hidden) tick(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  // Замок и Доступ создаются своими скриптами (bio-lock.js, access.js) в body — переносим в док снизу: Замок, Доступ, затем Мост.
  const adopt = () => ['access-panel', 'bio-panel'].forEach(id => { const el = document.getElementById(id); if (el && el.parentNode !== dock) dock.prepend(el); });
  adopt(); new MutationObserver(adopt).observe(document.body, { childList: true });
})();
