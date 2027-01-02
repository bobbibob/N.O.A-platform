(() => {
  const slug = document.body.dataset.publicTask;
  if (!['youtube', 'instagram'].includes(slug)) return;
  const card = document.querySelector('#share-task');
  const status = document.querySelector('#share-status');
  const expanded = new Set();
  const known = new Set();
  let task, refreshing = false;
  function render() {
    if (!task || !window.NoaTaskProgress) return;
    // Full list on first view; user's collapses survive auto-refresh.
    for (const key of [`${task.id}:*`, ...task.groups.map((g, i) => `${task.id}:${g.id || i}`)]) {
      if (!known.has(key)) { known.add(key); expanded.add(key); }
    }
    card.innerHTML = window.NoaTaskProgress.progressHtml(task, expanded);
  }
  async function refresh() {
    if (refreshing || document.hidden) return;
    refreshing = true;
    try {
      const response = await fetch(`/api/public-tasks/${slug}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json(); task = data.task;
      if (!task || !Array.isArray(task.groups)) throw new Error('Неверный ответ');
      render();
      status.textContent = `${task.groups.length} групп · ${task.groups.reduce((n, g) => n + g.items.length, 0)} строк · Обновлено ${new Date().toLocaleTimeString('ru-RU', { timeZone: globalThis.NOA_TZ })}`;
    } catch (error) { status.textContent = `Не удалось обновить список: ${error.message}. Ранее загруженные данные оставлены.`; }
    finally { refreshing = false; }
  }
  card.addEventListener('click', event => {
    const button = event.target.closest('.task-group-toggle');
    if (!button) return;
    const key = button.dataset.group;
    if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
    render();
  });
  document.addEventListener('visibilitychange', refresh);
  refresh(); setInterval(refresh, 30_000);
})();
