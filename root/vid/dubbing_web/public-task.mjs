// Fixed read-only shares. Never accept a caller-supplied task ID or expose the whole board.
export const PUBLIC_TASKS = Object.freeze({
  youtube: { id: 'tsk_863d498d-6d9c-4f5d-9cfd-73a26a89e123', title: 'Публикация YouTube' },
  instagram: { id: 'tsk_b352d4f5-e26e-4b94-b8fe-d5252be9e362', title: 'Озвучка Instagram · brazil_pasport' },
});
const text = value => typeof value === 'string' ? value : '';
const pct = value => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : undefined;
const cover = value => /^\/api\/covers\/[A-Za-z0-9_-]{11}\/(main|[a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\.jpg$/.test(text(value)) ? value : undefined;
const ig = value => /^\d{15,25}(?:_\d{15,25})?$/.test(text(value)) ? value : undefined;
const esc = value => text(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function publicTask(tasks, slug) {
  if (!Object.hasOwn(PUBLIC_TASKS, slug)) return null;
  const config = PUBLIC_TASKS[slug];
  const task = tasks.find(t => t.id === config.id);
  if (!task) return null;
  // Explicit projection: no executor, links, descriptions, notes, blockers, local paths or credentials.
  return { id: task.id, title: config.title, status: text(task.status), progress: pct(task.progress), updated_at: text(task.updated_at),
    groups: (Array.isArray(task.groups) ? task.groups : []).map(g => ({
      id: text(g.id), title: text(g.title), state: text(g.state), progress: pct(g.progress), cover: cover(g.cover), ig: ig(g.ig),
      items: (Array.isArray(g.items) ? g.items : []).map(i => ({ name: text(i.name), status: text(i.status), progress: pct(i.progress),
        cover: cover(i.cover), ig: ig(i.ig), done_at: text(i.done_at) })),
    })) };
}
export function renderPublicTask(slug) {
  if (!Object.hasOwn(PUBLIC_TASKS, slug)) return null;
  const { title } = PUBLIC_TASKS[slug];
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} — Око сети</title>
<link rel="icon" href="/logo-seal-small.svg"><link rel="stylesheet" href="/task-banner.css"><link rel="stylesheet" href="/tasks.css"><link rel="stylesheet" href="/video-player.css">
<style>
:root{color-scheme:dark;--line:#335b41;--ink:#e4f1e8;--muted:#adc5b5;--green:#87d5a0;--soft:#223d2c}*{box-sizing:border-box}body{margin:0;background:#0b1510;color:#e4f1e8;font:16px/1.5 system-ui,sans-serif}
main{max-width:1120px;margin:auto;padding:24px 16px 64px}.share-brand{display:flex;gap:16px;align-items:center;border-bottom:1px solid #335b41;padding-bottom:20px}.share-brand img{width:72px;height:72px;flex:none}.share-brand p{margin:0;color:#9ec8ac;font-size:13px;letter-spacing:.12em}
h1{font-size:clamp(20px,3vw,30px);line-height:1.25;margin:4px 0}#share-status{color:#adc5b5;font-size:14px}.task-card{background:#12251a;border:1px solid #335b41;padding:16px;border-radius:12px}.task-group-row{flex-wrap:wrap}.task-group-title,.task-item-name{overflow-wrap:anywhere;min-width:0;white-space:normal;overflow:visible}.task-group-state{white-space:normal}.task-items{padding-left:12px}.task-item{grid-template-columns:minmax(120px,40%) minmax(48px,1fr) 34px minmax(70px,auto)}.task-item-status{white-space:normal}.task-item-note{display:none}button{cursor:pointer;color:inherit}#share-warning{color:#adc5b5;font-size:14px}a{color:#9aefb6}
@media(max-width:560px){main{padding:16px 10px 40px}.task-card{padding:10px}.task-item{grid-template-columns:minmax(48px,1fr) 34px minmax(70px,35%)}.task-item-name{grid-column:1/-1}.share-brand{gap:10px}.share-brand img{width:72px;height:72px}.task-items{padding-left:4px;margin-left:8px}}
</style><script src="/task-banner.js" defer></script><script src="/video-player.js" defer></script><script src="/tasks.js" defer></script><script src="/public-task.js" defer></script></head>
<body data-public-task="${slug}"><main><header class="share-brand"><img src="/logo-seal.svg" alt="Novus Ordo Agentum" width="72" height="72"><div><p>ОКО СЕТИ · СТУДИЯ</p><h1>${esc(title)}</h1></div></header>
<p id="share-warning">Только просмотр. ${slug === 'instagram' ? 'Публикация Reels на паузе. ' : ''}▶ — оригинал и доступные дорожки озвучки. Данные обновляются каждые 30 секунд.</p>
<p id="share-status" role="status">Загрузка…</p><article id="share-task" class="task-card" aria-label="Список видео и языков"></article>
</main></body></html>`;
}
