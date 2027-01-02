// Плагин «task-board» (часть status-banner): «укладка задач» строится из баннеров агентов.
// Строка баннера со статус-маркером = задача; chatLink открывает чат агента-исполнителя (формат панели: /#chat=<session_id>, pwa.js).
import fs from 'node:fs';

const MARKS = { '✅': 'completed', '🔄': 'running', '⏳': 'preparing', '❌': 'blocked', '⚠️': 'blocked' };
export const chatLink = (id, base = '') => `${base}/#chat=${encodeURIComponent(id)}`;

export function tasksFromBanners(banners, { names = {}, base = '' } = {}) {
  const tasks = [];
  for (const [agentId, text] of Object.entries(banners ?? {})) {
    const lines = String(text).split('\n');
    const agentName = names[agentId] ?? lines[0].split(' · ')[0].trim() ?? agentId;
    lines.forEach((ln, i) => {
      const mark = Object.keys(MARKS).find(m => ln.startsWith(m));
      if (!mark) return;
      tasks.push({ id: `${agentId}#${i}`, agentId, agentName, status: MARKS[mark], text: ln.slice(mark.length).trim(), chatLink: chatLink(agentId, base) });
    });
  }
  return tasks;
}

export function loadBanners(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } }

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export function renderTasksHtml(tasks) {
  const order = { running: 0, blocked: 1, preparing: 2, completed: 3 };
  return '<ul class="noa-tasks">' + [...tasks].sort((a, b) => order[a.status] - order[b.status]).map(t =>
    `<li class="noa-task ${t.status}"><a href="${esc(t.chatLink)}" data-agent="${esc(t.agentId)}">${esc(t.text)} <small>— ${esc(t.agentName)}</small></a></li>`).join('') + '</ul>';
}
