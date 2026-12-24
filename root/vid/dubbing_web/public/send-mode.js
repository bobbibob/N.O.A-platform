// Способ отправки: Enter или Ctrl+Enter. Один выбор на все чаты и комнаты (localStorage 'noa-send-mode').
// chat.js не меняется: в режиме «Ctrl+Enter» обычный Enter не доходит до его обработчика и даёт перенос строки.
(() => {
  const KEY = 'noa-send-mode';
  const read = () => { try { return localStorage.getItem(KEY) === 'ctrl' ? 'ctrl' : 'enter'; } catch { return 'enter'; } };
  let mode = read();
  document.addEventListener('keydown', event => {
    if (mode !== 'ctrl' || event.key !== 'Enter' || event.ctrlKey || event.metaKey) return;
    const t = event.target;
    if (!t || (t.id !== 'chat-input' && t.id !== 'room-input')) return;
    const menu = document.querySelector('#room-mention-menu');
    if (t.id === 'room-input' && menu && !menu.hidden) return; // выбор упоминания по Enter не трогаем
    event.stopImmediatePropagation();
  }, true);
  const widget = () => {
    const w = document.createElement('div');
    w.className = 'send-mode'; w.setAttribute('role', 'radiogroup'); w.setAttribute('aria-label', 'Способ отправки');
    const name = 'send-mode-' + Math.random().toString(36).slice(2, 7);
    w.innerHTML = ['enter', 'ctrl'].map(v => `<label><input type="radio" name="${name}" value="${v}"> ${v === 'enter' ? 'Enter' : 'Ctrl+Enter'}</label>`).join('');
    w.addEventListener('change', event => { mode = event.target.value === 'ctrl' ? 'ctrl' : 'enter'; try { localStorage.setItem(KEY, mode); } catch {} sync(); });
    return w;
  };
  const sync = () => document.querySelectorAll('.send-mode input').forEach(i => { i.checked = i.value === mode; });
  const mount = () => {
    for (const [formSel, composeSel] of [['#chat-form', '.chat-compose'], ['#room-form', '.room-compose']]) {
      const form = document.querySelector(formSel);
      const compose = form && form.querySelector(composeSel);
      if (!form || !compose || form.querySelector(':scope > .send-mode')) continue;
      compose.insertAdjacentElement('afterend', widget());
    }
    sync();
  };
  window.addEventListener('storage', e => { if (e.key === KEY) { mode = read(); sync(); } });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
