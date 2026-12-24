// Выбор модели в настройках агента: секции провайдеров (свёрнуты по умолчанию) + поиск по всем провайдерам.
// Надстройка над скрытым <select id="agent-settings-model">: chat.js работает с ним как раньше.
(() => {
  const init = sel => {
  if (sel.dataset.picker) return;
  sel.dataset.picker = '1';
  const box = document.createElement('div'); box.className = 'mp';
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'mp-btn';
  const pop = document.createElement('div'); pop.className = 'mp-pop'; pop.hidden = true;
  const q = document.createElement('input'); q.type = 'search'; q.className = 'mp-q'; q.placeholder = 'Поиск модели…'; q.autocomplete = 'off';
  const list = document.createElement('div'); list.className = 'mp-list';
  pop.append(q, list); box.append(btn, pop);
  sel.hidden = true; sel.after(box);
  const open = new Set();
  const label = () => { const o = sel.selectedOptions[0]; btn.textContent = (o && o.value ? (o.parentElement.label ? o.parentElement.label + ' · ' : '') : '') + (o ? o.textContent : '—'); btn.disabled = sel.disabled; };
  const pick = o => { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); pop.hidden = true; label(); };
  function render() {
    const f = q.value.trim().toLowerCase();
    list.replaceChildren();
    const plain = [...sel.children].filter(c => c.tagName === 'OPTION');
    for (const o of plain) { const b = document.createElement('button'); b.type = 'button'; b.className = 'mp-opt'; b.textContent = o.textContent; b.onclick = () => pick(o); if (!f) list.append(b); }
    for (const g of sel.querySelectorAll('optgroup')) {
      const opts = [...g.children].filter(o => !f || (o.textContent + ' ' + g.label).toLowerCase().includes(f));
      if (!opts.length) continue;
      const exp = f ? true : open.has(g.label);
      const h = document.createElement('button'); h.type = 'button'; h.className = 'mp-grp'; h.setAttribute('aria-expanded', exp);
      h.textContent = (exp ? '▾ ' : '▸ ') + g.label + ' (' + opts.length + ')';
      h.onclick = () => { if (f) return; open.has(g.label) ? open.delete(g.label) : open.add(g.label); render(); };
      list.append(h);
      if (exp) for (const o of opts) { const b = document.createElement('button'); b.type = 'button'; b.className = 'mp-opt' + (o.value === sel.value ? ' on' : ''); b.textContent = o.textContent; b.onclick = () => pick(o); list.append(b); }
    }
    if (!list.children.length) { const e = document.createElement('p'); e.className = 'mp-empty'; e.textContent = 'Ничего не найдено'; list.append(e); }
  }
  btn.onclick = () => { pop.hidden = !pop.hidden; if (!pop.hidden) { q.value = ''; render(); q.focus(); } };
  q.oninput = render;
  document.addEventListener('click', e => { if (!box.contains(e.target)) pop.hidden = true; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden) { pop.hidden = true; e.stopPropagation(); } }, true);
  new MutationObserver(() => { label(); if (!pop.hidden) render(); }).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  sel.addEventListener('change', label);
  label();
  };
  const f = () => { const s = document.getElementById('agent-settings-model'); if (s) { init(s); return true; } };
  if (!f()) { const o = new MutationObserver(() => { if (f()) o.disconnect(); }); o.observe(document.documentElement, { childList: true, subtree: true }); }
})();
