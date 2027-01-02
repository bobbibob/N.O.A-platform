// Guest room links (owner, 7 Oct 2026: «Только их комната»): /g/<token> opens ONE room and nothing else.
// The token maps to a single room in a private file; the guest API exposes only that room's title,
// participant names and messages since the link was created, and posts only into that room.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const TOKEN = /^[A-Za-z0-9_-]{24,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function createGuestRooms({ groupRooms, publicDir, send, body, rate, file = process.env.GUEST_ROOM_LINKS || '/root/.config/noa/guest-room-links.json' }) {
  async function link(token) {
    if (!TOKEN.test(token || '')) return null;
    try { const all = JSON.parse(await readFile(file, 'utf8')); const item = all[token]; return item && /^room_[a-f0-9-]{36}$/.test(item.room_id) && !item.disabled ? item : null; }
    catch { return null; }
  }
  // The guest sees nothing before their own first message (owner: «комната пуста… ожидание администратора»).
  const fromGuest = (m, item) => m.from?.kind === 'user' && m.text.startsWith(`${item.guest_label || 'Гость по ссылке'}: `);
  const view = (room, item) => {
    const first = room.messages.findIndex(m => (!item.since || m.created_at >= item.since) && fromGuest(m, item));
    return {
    title: room.title,
    waiting: item.waiting || 'Ожидание…',
    participants: room.participants.filter(p => p.active !== false).map(p => ({ id: p.id, name: p.name })),
    messages: (first < 0 ? [] : room.messages.slice(first)).slice(-300).map(m => ({
      id: m.id, created_at: m.created_at, text: m.text,
      from: m.from?.kind === 'agent' ? { kind: 'agent', name: m.from.name } : { kind: 'user', name: item.guest_name || 'Вы' },
    })),
    };
  };
  const page = { '/g/guest.js': ['guest-room.js', 'text/javascript'], '/g/guest.css': ['guest-room.css', 'text/css'] };

  return {
    async handle(req, res, pathname) {
      if (req.method === 'GET' && page[pathname]) {
        const [name, mime] = page[pathname];
        res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-cache' });
        res.end(await readFile(path.join(publicDir, name))); return true;
      }
      const pageMatch = /^\/g\/([^/]+)$/.exec(pathname);
      if (pageMatch) {
        if (req.method !== 'GET' || !(await link(pageMatch[1]))) { send(res, 404, { error: 'Ссылка недействительна.' }); return true; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        res.end(await readFile(path.join(publicDir, 'guest-room.html'))); return true;
      }
      const apiMatch = /^\/api\/guest\/([^/]+)(\/messages)?$/.exec(pathname);
      if (!apiMatch) return false;
      res.setHeader('Cache-Control', 'no-store');
      const item = await link(apiMatch[1]);
      if (!item || !groupRooms) { send(res, 404, { error: 'Ссылка недействительна.' }); return true; }
      try {
        if (req.method === 'GET' && !apiMatch[2]) { send(res, 200, view(await groupRooms.get(item.room_id), item)); return true; }
        if (req.method === 'POST' && apiMatch[2]) {
          if (!req.headers['content-type']?.startsWith('application/json')) { send(res, 415, { error: 'Ожидается JSON.' }); return true; }
          let input; try { input = await body(req); } catch { send(res, 400, { error: 'Некорректный запрос.' }); return true; }
          if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['text', 'to', 'request_id'].includes(k)) || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 4000 || !UUID.test(input.request_id || '')) { send(res, 400, { error: 'Некорректное сообщение.' }); return true; }
          const room = await groupRooms.get(item.room_id);
          const to = input.to === undefined || input.to === 'all' ? 'all' : room.participants.some(p => p.id === input.to && p.active !== false) ? input.to : null;
          if (!to) { send(res, 400, { error: 'Нет такого участника.' }); return true; }
          if (!rate(`guest-send:${apiMatch[1]}`, input.request_id, 10, 60_000)) { send(res, 429, { error: 'Слишком много сообщений. Подождите минуту.' }); return true; }
          const label = item.guest_label || 'Гость по ссылке';
          const message = await groupRooms.send(item.room_id, { request_id: input.request_id, to, text: `${label}: ${input.text.trim()}` });
          send(res, 202, { id: message.id }); return true;
        }
        send(res, 405, { error: 'Метод не поддерживается.' }); return true;
      } catch (error) { send(res, error.status || 503, { error: error.status ? error.message : 'Комната недоступна.' }); return true; }
    },
    newToken: () => randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 8),
  };
}
