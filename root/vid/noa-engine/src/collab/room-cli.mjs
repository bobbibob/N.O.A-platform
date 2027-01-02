// CLI комнат: noa room create|join|post|read|log|members. Состояние — <home>/rooms.json (комнаты живут между вызовами).
import fs from 'node:fs';
import path from 'node:path';
import { createRooms } from './rooms.mjs';

export async function roomCli(argv, { home, who = process.env.NOA_USER || 'me', out = console.log } = {}) {
  const file = path.join(home, 'rooms.json'), rooms = createRooms(); // агентов из CLI не будим
  try { rooms.restore(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  const save = () => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(file, JSON.stringify(rooms.snapshot())); };
  const [cmd, id, ...rest] = argv, line = m => `#${m.n} ${m.from}: ${m.text}`;
  if (!id) throw new Error('usage: noa room create|join|post|read|log|members <комната> …');
  switch (cmd) {
    case 'create': if (id in rooms.snapshot()) throw new Error('комната уже есть'); rooms.create({ id, owner: who }); out('создана: ' + id); break;
    case 'join': rooms.join(id, rest[0] || who, { role: rest.includes('observer') ? 'observer' : 'member', kind: rest.includes('agent') ? 'agent' : 'human' }); out('ok'); break;
    case 'post': { if (!rest.length) throw new Error('usage: noa room post <комната> <текст>'); out((await rooms.post(id, who, rest.join(' '))).status); break; }
    case 'read': rooms.read(id, who).forEach(m => out(line(m))); break;
    case 'log': rooms.log(id).forEach(m => out(line(m))); break;
    case 'members': rooms.members(id).forEach(m => out(`${m.id}\t${m.role}\t${m.kind}`)); break;
    default: throw new Error('неизвестная команда: ' + cmd);
  }
  save();
}
