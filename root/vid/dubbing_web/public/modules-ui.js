// Фронтенд скелета для модулей: window.NOA.registerModule, вкладка «🧩 Модули» (список/установка/доверие),
// автоматическая подгрузка вкладок установленных модулей. Подключается одной строкой в index.html.
(() => {
  const NOA = window.NOA = window.NOA || {}; const registry = {}; const pending = {};
  NOA.registerModule = (id, impl) => { registry[id] = impl; if (pending[id]) pending[id](); };
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); kids.flat().forEach(k => e.append(k)); return e; };
  const api = async (path, opt) => { const r = await fetch(path, opt); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  NOA.api = api;
  const loadScript = src => new Promise((ok, no) => { const s = el('script', { src, onload: ok, onerror: () => no(new Error('не загрузился ' + src)) }); document.head.append(s); });
  const panels = {};

  async function mountModule(m) {
    if (!m.tab || panels[m.id]) return;
    const bar = document.querySelector('.chat-tabs, #chat-tabs, [data-tabs]') || document.querySelector('[data-view]')?.parentElement;
    const host = el('div', { id: 'module-view-' + m.id, hidden: true, className: 'module-view' });
    (document.querySelector('#chat-view-studio')?.parentElement || document.body).append(host);
    if (m.css) document.head.append(el('link', { rel: 'stylesheet', href: m.css }));
    if (m.script) await new Promise(async (ok) => { pending[m.id] = ok; try { await loadScript(m.script); if (registry[m.id]) ok(); } catch { ok(); } });
    panels[m.id] = host;
    const btn = el('button', { type: 'button', textContent: `${m.icon} ${m.tab.label}`, className: bar?.querySelector('button')?.className || '' }); btn.dataset.view = 'module-' + m.id;
    btn.addEventListener('click', () => { document.querySelectorAll('.chat-view, .chat-nav, .module-view').forEach(v => { v.hidden = v !== host; }); registry[m.id]?.mount?.(host, { api, id: m.id, base: `/api/modules/${m.id}` }); });
    if (bar && !bar.dataset.mxWired) { bar.dataset.mxWired = '1'; bar.addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.dataset.view?.startsWith('module-')) document.querySelectorAll('.module-view').forEach(v => { v.hidden = true; }); }); }
    bar?.append(btn);
  }
  const CSS = `.mx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;margin:12px 0}
.mx-card{border:1px solid #8884;border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:6px;background:#8881}
.mx-card.off{opacity:.65}.mx-head{display:flex;align-items:center;gap:8px}.mx-ico{font-size:26px}.mx-title{font-weight:600;flex:1}
.mx-desc{font-size:13px;opacity:.85;flex:1}.mx-meta{font-size:12px;opacity:.7}.mx-err{color:#e55;font-size:12px}
.mx-actions{display:flex;gap:6px;flex-wrap:wrap}.mx-actions button{cursor:pointer}
.mx-sw{position:relative;width:40px;height:22px;flex:none}.mx-sw input{opacity:0;width:0;height:0}
.mx-sw span{position:absolute;inset:0;background:#888;border-radius:22px;cursor:pointer;transition:.2s}
.mx-sw span:before{content:"";position:absolute;width:16px;height:16px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.2s}
.mx-sw input:checked+span{background:#3b82f6}.mx-sw input:checked+span:before{transform:translateX(18px)}
.mx-form{display:flex;flex-direction:column;gap:6px;border-top:1px solid #8883;padding-top:8px}.mx-form label{display:flex;flex-direction:column;font-size:12px;gap:2px}.mx-form small{opacity:.6}`;
  NOA.openModules = async root => {
    if (!document.getElementById('mx-css')) document.head.append(el('style', { id: 'mx-css', textContent: CSS }));
    root.replaceChildren(el('p', { textContent: 'Загрузка…' }));
    const msg = el('p'); const say = t => { msg.textContent = t; };
    const draw = async () => {
      const { modules, trusted } = await api('/api/modules');
      const file = el('input', { type: 'file', accept: '.age', hidden: true });
      file.addEventListener('change', async () => {
        const f = file.files[0]; if (!f) return; const buf = await f.arrayBuffer();
        try {
          const pv = await api('/api/modules/preview', { method: 'POST', body: buf });
          const info = `${pv.manifest.title} ${pv.manifest.version}\n${pv.manifest.description || ''}\nПодпись: ${pv.signature.signed ? (pv.signature.trusted ? 'доверенная ' : 'НЕ доверенная ') + pv.signature.signer : 'нет'}`;
          if (!confirm(info + '\n\nУстановить?')) return;
          if (pv.needsTrust && confirm('Ключ ' + pv.signature.signer + ' не в списке доверенных. Доверять ему (разработчик из вашей сети)?')) await api('/api/modules/trust', { method: 'POST', body: JSON.stringify({ signer: pv.signature.signer, label: pv.manifest.title }) });
          await api('/api/modules/install?confirm=1', { method: 'POST', body: buf }); await draw(); say('Установлено. Обновите страницу, чтобы увидеть вкладку модуля.');
        } catch (e) { say('Ошибка: ' + e.message); }
      });
      const act = (id, a, q = '') => async () => { try { await api(`/api/modules/manage/${id}/${a}${q}`, { method: 'POST' }); await draw(); } catch (e) { say('Ошибка: ' + e.message); } };
      const settingsForm = m => {
        const form = el('div', { className: 'mx-form' }); const inputs = {};
        for (const f of m.settingsSchema) {
          const v = m.settings[f.key]; let inp;
          if (f.type === 'bool') inp = el('input', { type: 'checkbox', checked: !!v });
          else if (f.type === 'select') { inp = el('select'); (f.options || []).forEach(o => inp.append(el('option', { value: o.value ?? o, textContent: o.label ?? o, selected: String(o.value ?? o) === String(v) }))); }
          else inp = el('input', { type: f.type === 'number' ? 'number' : f.type === 'secret' ? 'password' : 'text', value: v ?? '' });
          inputs[f.key] = [f, inp]; form.append(el('label', {}, f.label || f.key, inp, f.help ? el('small', { textContent: f.help }) : ''));
        }
        form.append(el('button', { textContent: 'Сохранить', onclick: async () => {
          const body = {}; for (const [k, [f, i]] of Object.entries(inputs)) body[k] = f.type === 'bool' ? i.checked : i.value;
          try { await api(`/api/modules/manage/${m.id}/settings`, { method: 'POST', body: JSON.stringify(body) }); await draw(); say('Настройки сохранены.'); } catch (e) { say('Ошибка: ' + e.message); }
        } }));
        return form;
      };
      const card = m => {
        const sw = el('input', { type: 'checkbox', checked: m.enabled, onchange: act(m.id, m.enabled ? 'disable' : 'enable') });
        const form = m.settingsSchema?.length ? settingsForm(m) : null; if (form) form.hidden = true;
        return el('div', { className: 'mx-card' + (m.enabled ? '' : ' off') },
          el('div', { className: 'mx-head' }, el('span', { className: 'mx-ico', textContent: m.icon || '🧩' }), el('span', { className: 'mx-title', textContent: m.title }),
            el('label', { className: 'mx-sw', title: m.enabled ? 'Выключить' : 'Включить' }, sw, el('span'))),
          el('div', { className: 'mx-desc', textContent: m.description || '' }),
          el('div', { className: 'mx-meta', textContent: `v${m.version} · ${m.enabled ? (m.running || !m.hasServer ? 'включён' : 'не запущен') : 'выключен'} · подпись: ${m.signer ? (m.trusted ? 'доверенная' : 'не доверенная') : 'нет'}` }),
          m.error ? el('div', { className: 'mx-err', textContent: m.error }) : '',
          el('div', { className: 'mx-actions' },
            form ? el('button', { textContent: '⚙ Настроить', onclick: () => { form.hidden = !form.hidden; } }) : '',
            m.previous ? el('button', { textContent: 'Откатить', onclick: act(m.id, 'rollback') }) : '',
            el('button', { textContent: 'Удалить', onclick: () => { if (!confirm(`Удалить модуль «${m.title}»?`)) return; const purge = confirm('Удалить также данные модуля?\nOK — удалить данные, Отмена — оставить.'); act(m.id, 'remove', purge ? '?purge=1' : '')(); } })),
          form || '');
      };
      root.replaceChildren(el('h3', { textContent: '🧩 Модули' }),
        el('div', { className: 'mx-actions' }, el('button', { textContent: '＋ Установить модуль (.age)', onclick: () => file.click() }), file), msg,
        el('div', { className: 'mx-grid' }, ...(modules.length ? modules.map(card) : [el('p', { textContent: 'Модулей нет. Установите файл .age.' })])),
        el('details', {}, el('summary', { textContent: `Доверенные ключи (${trusted.length})` }), ...trusted.map(k => el('div', { textContent: `${k.signer} ${k.label || ''}` }))));
    };
    await draw();
  };
  fetch('/api/modules').then(r => r.ok ? r.json() : null).then(j => j && j.ui.forEach(mountModule)).catch(() => {});
})();
