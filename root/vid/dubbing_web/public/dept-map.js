// #78/#115 (owner через аналитик·MK-1): карта отделов — панель справа сверху топбара, открывается
// кликом по логотипу (#platform-logo-home), третий независимый листенер рядом с drawers.js/chat.js.
// Клик по пункту списка вызывает ТОЛЬКО window.NOADepartments.select(id) — сам разворот пирамиды
// уже встроен в departments.js (select -> spin), здесь никакой собственной анимации логотипа нет.
// Модуль "Отделы" может быть отключён в рантайме: window.NOADepartments проверяется на каждый клик.
(() => {
  let panel = null;
  let list = null;
  let open = false;

  function buildPanel() {
    const el = document.createElement('div');
    el.id = 'dept-map-panel';
    el.setAttribute('role', 'menu');
    el.hidden = true;
    const title = document.createElement('div');
    title.className = 'dept-map-title';
    title.textContent = 'Отделы';
    const items = document.createElement('div');
    items.className = 'dept-map-items';
    el.append(title, items);
    document.body.appendChild(el);
    return { el, items };
  }

  function render() {
    if (!panel) return;
    const api = window.NOADepartments;
    panel.items.replaceChildren();
    if (!api) {
      const empty = document.createElement('div');
      empty.className = 'dept-map-empty';
      empty.textContent = 'Модуль «Отделы» отключён';
      panel.items.appendChild(empty);
      return;
    }
    const order = api.order();
    const deps = api.list();
    const byId = new Map(deps.map((d) => [d.id, d]));
    const current = api.current;
    if (!order.length) {
      const empty = document.createElement('div');
      empty.className = 'dept-map-empty';
      empty.textContent = 'Отделов пока нет';
      panel.items.appendChild(empty);
      return;
    }
    for (const id of order) {
      const d = byId.get(id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dept-map-item';
      btn.setAttribute('role', 'menuitem');
      if (id === current) btn.classList.add('current');
      const name = document.createElement('span');
      name.textContent = api.label(id);
      btn.appendChild(name);
      const head = d && d.head_name;
      if (head) {
        const headEl = document.createElement('span');
        headEl.className = 'dept-map-head';
        headEl.textContent = head;
        btn.appendChild(headEl);
      }
      btn.addEventListener('click', () => {
        const api2 = window.NOADepartments;
        if (api2) api2.select(id);
        close();
      });
      panel.items.appendChild(btn);
    }
  }

  function open_() {
    const api = window.NOADepartments;
    if (!api) return;
    if (!panel) panel = buildPanel();
    render();
    panel.el.hidden = false;
    requestAnimationFrame(() => panel.el.classList.add('is-open'));
    open = true;
    document.addEventListener('click', onOutsideClick, true);
    document.addEventListener('keydown', onKeydown, true);
    document.addEventListener('noa:department-change', render);
  }

  function close() {
    if (!open) return;
    open = false;
    if (panel) {
      panel.el.classList.remove('is-open');
      panel.el.hidden = true;
    }
    document.removeEventListener('click', onOutsideClick, true);
    document.removeEventListener('keydown', onKeydown, true);
    document.removeEventListener('noa:department-change', render);
  }

  function onOutsideClick(e) {
    if (!panel) return;
    if (panel.el.contains(e.target)) return;
    if (e.target.closest && e.target.closest('#platform-logo-home')) return;
    close();
  }

  function onKeydown(e) {
    if (e.key === 'Escape') close();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const logo = document.getElementById('platform-logo-home');
    if (!logo) return;
    logo.addEventListener('click', (e) => {
      if (!window.NOADepartments) return;
      e.preventDefault();
      if (open) close();
      else open_();
    });
  });
})();
