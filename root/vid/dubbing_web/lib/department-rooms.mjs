// Задача #149: сопоставление room_id -> department id по картам отделов (/opt/noa/status/departments/*.md).
// Формат карты: заголовок "... (id <slug>)" и строка "Чат отдела: room_<uuid> ...". Кэш по mtime каталога.
import fs from 'node:fs';
import path from 'node:path';

const DIR = '/opt/noa/status/departments';
const HEADER = /\(id\s+([a-z0-9-]+)\)/i;
const ROOM = /\broom_[a-f0-9-]{36}\b/;

let cache = { stamp: '', map: new Map() };

function scan() {
  let entries;
  try { entries = fs.readdirSync(DIR, { withFileTypes: true }); } catch { return new Map(); }
  const files = entries.filter(e => e.isFile() && e.name.endsWith('.md')).map(e => e.name).sort();
  const stamp = files.map(name => { try { return `${name}:${fs.statSync(path.join(DIR, name)).mtimeMs}`; } catch { return name; } }).join('|');
  if (stamp === cache.stamp) return cache.map;
  const map = new Map();
  for (const name of files) {
    let text;
    try { text = fs.readFileSync(path.join(DIR, name), 'utf8'); } catch { continue; }
    const deptId = text.match(HEADER)?.[1];
    const roomId = text.match(ROOM)?.[0];
    if (deptId && roomId) map.set(roomId, deptId);
  }
  cache = { stamp, map };
  return map;
}

export function departmentForRoom(roomId) {
  return scan().get(roomId) ?? null;
}

// P-DEPROOM: обратный поиск (department id -> room_id по картам) — только для разовой миграции старых комнат.
export function roomForDepartment(deptId) {
  for (const [roomId, id] of scan()) if (id === deptId) return roomId;
  return null;
}
