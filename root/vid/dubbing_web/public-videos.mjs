// НЕ ЖИВОЙ — живая копия в .noa/modules/studio/src
// Публичная страница-список: видео канала и языки их озвучки.
// Внешняя ссылка «только список видео с языком из задач» (просьба владельца 8.10).
// Источник — карточка задачи «Публикация на YouTube (маркетолог)»: каждая группа = одно видео
// (group.id — код YouTube, group.title — название, group.cover — обложка), каждый item = один язык
// (item.name, item.status). Страница read-only, отдаёт ТОЛЬКО название, язык, статус и обложку —
// никаких внутренних полей задач. Печать «Novus Ordo Agentum» обязательна и неизменна.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ESC[ch]);
const CODE = /^[A-Za-z0-9_-]{11}$/;
// Статусы, которые считаем «готово» — для зелёной отметки.
const DONE = /опубликовано|готов|ready|published/i;

// Берём карточку публикации (единственный источник видео+языков). Возвращаем только безопасные поля.
export function pickVideos(tasks) {
  const card = (Array.isArray(tasks) ? tasks : []).find(
    task => /Публикаци[яи] на YouTube/i.test(task?.title || '') && Array.isArray(task?.groups),
  );
  if (!card) return [];
  const videos = [];
  for (const group of card.groups) {
    if (!group || !CODE.test(String(group.id || ''))) continue;
    const langs = (Array.isArray(group.items) ? group.items : [])
      .filter(item => item && typeof item.name === 'string' && item.name.trim())
      .map(item => ({ name: item.name.trim(), status: typeof item.status === 'string' ? item.status.trim() : '' }));
    if (!langs.length) continue;
    videos.push({
      title: typeof group.title === 'string' && group.title.trim() ? group.title.trim() : 'Видео',
      cover: `/api/covers/${group.id}/main.jpg`,   // публичный эндпоинт обложек
      langs,
    });
  }
  return videos;
}

export function renderVideosPage(tasks, { updatedAt = new Date() } = {}) {
  const videos = pickVideos(tasks);
  const when = esc(new Date(updatedAt).toLocaleString('ru-RU', { timeZone: 'America/Sao_Paulo' }));
  const cards = videos.map(video => {
    const chips = video.langs
      .map(lang => {
        const done = DONE.test(lang.status);
        const label = esc(lang.name) + (lang.status ? ` <span class="vl-st">· ${esc(lang.status)}</span>` : '');
        return `<li class="vl-lang${done ? ' vl-done' : ''}">${label}</li>`;
      })
      .join('');
    return `<article class="vl-card">
        <img class="vl-cover" src="${esc(video.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">
        <div class="vl-body">
          <h2 class="vl-title">${esc(video.title)}</h2>
          <ul class="vl-langs">${chips}</ul>
        </div>
      </article>`;
  }).join('\n');

  const empty = '<p class="vl-empty">Пока нет опубликованных видео.</p>';
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Видео и языки озвучки — Novus Ordo Agentum</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    background: #0b0e14; color: #e6e9ef; }
  .vl-wrap { max-width: 920px; margin: 0 auto; padding: 24px 16px 64px; }
  .vl-brand { display: flex; align-items: center; gap: 14px; padding: 8px 0 20px; border-bottom: 1px solid #1e2634; }
  .vl-brand img { width: 72px; height: 72px; flex: none; }
  .vl-brand .vl-name { font-size: 20px; font-weight: 700; letter-spacing: .5px; }
  .vl-brand .vl-sub { color: #9aa4b4; font-size: 13px; }
  h1 { font-size: 22px; margin: 22px 0 4px; }
  .vl-upd { color: #7c8699; font-size: 13px; margin: 0 0 18px; }
  .vl-card { display: flex; gap: 14px; padding: 14px; margin: 12px 0; background: #121722;
    border: 1px solid #1e2634; border-radius: 12px; }
  .vl-cover { width: 160px; height: 90px; flex: none; object-fit: cover; border-radius: 8px; background: #0b0e14; }
  .vl-body { min-width: 0; flex: 1; }
  .vl-title { font-size: 16px; margin: 0 0 10px; }
  .vl-langs { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
  .vl-lang { background: #1a2130; border: 1px solid #28324a; border-radius: 999px; padding: 4px 11px; font-size: 13px; }
  .vl-lang.vl-done { border-color: #2f6b45; background: #15291d; }
  .vl-st { color: #9aa4b4; }
  .vl-empty { color: #9aa4b4; }
  .vl-foot { margin-top: 36px; padding-top: 16px; border-top: 1px solid #1e2634; color: #7c8699;
    font-size: 13px; display: flex; align-items: center; gap: 10px; }
  .vl-foot img { width: 30px; height: 30px; }
  @media (max-width: 560px) { .vl-card { flex-direction: column; } .vl-cover { width: 100%; height: auto; aspect-ratio: 16/9; } }
</style>
</head>
<body>
  <main class="vl-wrap">
    <div class="vl-brand">
      <img src="/logo-seal.svg" alt="Печать Novus Ordo Agentum" width="72" height="72">
      <div>
        <div class="vl-name">Novus Ordo Agentum</div>
        <div class="vl-sub">Студия озвучки — публичный список</div>
      </div>
    </div>
    <h1>Видео и языки озвучки</h1>
    <p class="vl-upd">Обновлено: ${when}</p>
    ${videos.length ? cards : empty}
    <div class="vl-foot">
      <img src="/logo-seal-small.svg" alt="Novus Ordo Agentum">
      <span>Novus Ordo Agentum · список видео и языков из задач студии</span>
    </div>
  </main>
</body>
</html>`;
}
