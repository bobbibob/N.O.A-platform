// NOA task-board (клиентская часть): задачи из баннеров агентов в панели «Задачи»; клик → чат исполнителя.
// Данные: /api/chat/sessions (поле pinned у каждой сессии). Сервер не меняется. Маркеры: ✅ 🔄 ⏳ ❌ ⚠️
(() => {
  const MARKS = { '✅': ['completed', 'Выполнено'], '🔄': ['running', 'В работе'], '⏳': ['preparing', 'В очереди'], '❌': ['blocked', 'Блокер'], '⚠️': ['blocked', 'Внимание'] };
  const ORDER = { running: 0, blocked: 1, preparing: 2, completed: 3 };
  const drawer = document.querySelector('#tasks-drawer'); const list = document.querySelector('#tasks-list');
  if (!drawer || !list) return;
  const box = document.createElement('section'); box.id = 'noa-banner-tasks'; box.className = 'tasks-section';
  box.innerHTML = '<div class="section-heading"><h2>Из баннеров агентов</h2><span class="noa-bt-count"></span></div><div class="noa-bt-list"></div>';
  list.before(box);
  const out = box.querySelector('.noa-bt-list'), count = box.querySelector('.noa-bt-count');
  function build(sessions) {
    const tasks = [];
    for (const s of sessions) {
      if (!s.pinned) continue;
      String(s.pinned).split('\n').forEach((ln, i) => {
        const m = Object.keys(MARKS).find(k => ln.startsWith(k));
        if (m) tasks.push({ id: s.id, name: s.title || s.id, status: MARKS[m][0], label: MARKS[m][1], text: ln.slice(m.length).trim(), key: s.id + i });
      });
    }
    return tasks.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  }
  function render(tasks) {
    out.replaceChildren(...tasks.map(t => {
      const a = document.createElement('article'); a.className = `task-card noa-bt ${t.status}`; a.tabIndex = 0; a.dataset.chatId = t.id; a.style.cursor = 'pointer';
      const h = document.createElement('strong'); h.textContent = t.text;
      const p = document.createElement('p'); p.textContent = `${t.label} · ${t.name}`;
      a.append(h, p); return a;
    }));
    count.textContent = tasks.length ? `${tasks.length}` : 'нет';
  }
  const open = el => { const a = el.closest('.noa-bt'); if (a && window.noaOpenAgent) window.noaOpenAgent(a.dataset.chatId); };
  out.addEventListener('click', e => open(e.target));
  out.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e.target); } });
  let busy = false;
  async function refresh() {
    if (document.hidden || busy || drawer.hidden) return; busy = true;
    try { const r = await fetch('/api/chat/sessions'); if (r.ok) { const d = await r.json(); render(build(Array.isArray(d) ? d : d.sessions || [])); } } catch {} finally { busy = false; }
  }
  document.addEventListener('noa-tasks-open', refresh);
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 30000);
})();
