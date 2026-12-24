import fs from 'node:fs';
import path from 'node:path';
// Файловые комнаты агентов: JSONL на комнату в dir — общий чат между процессами, переживает перезапуск.
const safe = r => { if (!/^[\w.-]{1,64}$/.test(r) || r.startsWith('.')) throw new Error('bad room name'); return r; };
export function fileRooms(dir, now = () => Date.now()) {
  fs.mkdirSync(dir, { recursive: true });
  const file = r => path.join(dir, safe(r) + '.jsonl');
  return {
    post(room, from, text) { const m = { at: now(), from, text: String(text) }; fs.appendFileSync(file(room), JSON.stringify(m) + '\n'); return m; },
    read(room, { since = 0, limit = 50 } = {}) { let t = ''; try { t = fs.readFileSync(file(room), 'utf8'); } catch { return []; } return t.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(m => m && m.at > since).slice(-limit); },
    list() { return fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => f.slice(0, -6)); },
  };
}
export function roomTools(rooms, selfId) {
  return [
    { name: 'room_post', description: 'Написать в общую комнату агентов', schema: { type: 'object', properties: { room: { type: 'string' }, text: { type: 'string' } }, required: ['room', 'text'] }, async run({ room, text }) { return JSON.stringify(rooms.post(room, selfId, text)); } },
    { name: 'room_read', description: 'Прочитать последние сообщения комнаты', schema: { type: 'object', properties: { room: { type: 'string' }, since: { type: 'number' }, limit: { type: 'number' } }, required: ['room'] }, async run({ room, since, limit }) { return JSON.stringify(rooms.read(room, { since, limit })); } },
    { name: 'room_list', description: 'Список комнат', schema: { type: 'object', properties: {} }, async run() { return JSON.stringify(rooms.list()); } },
  ];
}
