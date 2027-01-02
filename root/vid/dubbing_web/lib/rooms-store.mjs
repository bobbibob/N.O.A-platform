// Хранение комнат по файлам: <dir>/rooms/<id>.json (метаданные + последние KEEP сообщений),
// <dir>/rooms/<id>.archive.jsonl (старые сообщения, только дозапись), <dir>/rooms/index.json (порядок комнат).
// Пишутся только изменившиеся комнаты (tmp+rename). Старый монолитный group-rooms.json при миграции не удаляется.
// Если миграция не удалась — работаем в старом формате (один файл), как раньше.
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, appendFile, unlink, copyFile, readdir } from 'node:fs/promises';
import { mkdirSync, writeFileSync, renameSync, appendFileSync, unlinkSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createThrottledSaver } from '../throttled-saver.mjs';

const ID = /^room_[a-f0-9-]{36}$/;
export const KEEP = 500, SLACK = 100;

export function createRoomsStore({ file, keep = KEEP, slack = SLACK, delay = Number(process.env.ROOMS_SAVE_DELAY ?? 1000), log = console } = {}) {
  const dir = path.join(path.dirname(file), 'rooms');
  const roomFile = id => path.join(dir, `${id}.json`);
  const archFile = id => path.join(dir, `${id}.archive.jsonl`);
  const indexFile = path.join(dir, 'index.json');
  let mode = 'files';            // 'files' | 'legacy'
  let value = null;
  let known = [];                // порядок id на диске (последний сохранённый/загруженный)
  const dirty = new Set(), gone = new Set();
  let indexDirty = false;
  const pending = new Map();     // id -> сообщения, ещё не дописанные в архив
  let inflight = new Map();      // то же, но уже взятые в запись
  let touched = new Set();

  // ---------- чтение ----------
  const parseLines = text => { const out = []; for (const line of text.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch {} } return out; };
  async function readDiskArchive(id) { try { return parseLines(await readFile(archFile(id), 'utf8')); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } }
  // Весь архив комнаты по возрастанию seq (диск + ещё не записанное), без дублей.
  async function readArchive(id) {
    const bySeq = new Map();
    for (const m of [...await readDiskArchive(id), ...(inflight.get(id) || []), ...(pending.get(id) || [])]) bySeq.set(m.seq, m);
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }

  async function loadFiles(index) {
    const rooms = [];
    for (const id of index.order) {
      if (!ID.test(id)) throw new Error(`Bad room id in index: ${id}`);
      const room = JSON.parse(await readFile(roomFile(id), 'utf8'));
      room.archived_count ??= 0;
      rooms.push(room);
    }
    return { rooms };
  }

  // ---------- запись ----------
  // План записи считается синхронно (stringify только изменённых комнат), выполняется async или sync.
  function plan() {
    const steps = { appends: [], files: [], unlinks: [] };
    const taken = { dirty: [...dirty], gone: [...gone], pending: new Map(pending), indexDirty };
    dirty.clear(); gone.clear(); pending.clear(); indexDirty = false;
    inflight = taken.pending;
    if (mode === 'legacy') { steps.files.push([file, JSON.stringify(value)]); return { steps, taken }; }
    for (const [id, msgs] of taken.pending) if (msgs.length) steps.appends.push([archFile(id), msgs.map(m => JSON.stringify(m)).join('\n') + '\n']);
    for (const id of taken.dirty) { const room = value.rooms.find(r => r.id === id); if (room) steps.files.push([roomFile(id), JSON.stringify(room)]); }
    if (taken.indexDirty || taken.dirty.length) steps.files.push([indexFile, JSON.stringify({ version: 1, order: value.rooms.map(r => r.id), saved_at: new Date().toISOString() })]);
    for (const id of taken.gone) steps.unlinks.push(roomFile(id), archFile(id));
    return { steps, taken };
  }
  function restore(taken) {
    for (const id of taken.dirty) dirty.add(id);
    for (const id of taken.gone) gone.add(id);
    for (const [id, msgs] of taken.pending) pending.set(id, [...msgs, ...(pending.get(id) || [])]);
    if (taken.indexDirty) indexDirty = true;
  }
  async function execute({ steps }) {
    if (mode !== 'legacy') await mkdir(dir, { recursive: true, mode: 0o700 });
    if (mode === 'legacy') await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    for (const [p, text] of steps.appends) await appendFile(p, text, { mode: 0o600 });
    for (const [p, text] of steps.files.filter(([p]) => p !== indexFile)) { const t = `${p}.${randomUUID()}.tmp`; await writeFile(t, text, { mode: 0o600, flag: 'wx' }); await rename(t, p); }
    for (const [p, text] of steps.files.filter(([p]) => p === indexFile)) { const t = `${p}.${randomUUID()}.tmp`; await writeFile(t, text, { mode: 0o600, flag: 'wx' }); await rename(t, p); }
    for (const p of steps.unlinks) { try { await unlink(p); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
  function executeSync({ steps }) {
    if (mode !== 'legacy') mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (mode === 'legacy') mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (const [p, text] of steps.appends) appendFileSync(p, text, { mode: 0o600 });
    for (const [p, text] of [...steps.files.filter(([p]) => p !== indexFile), ...steps.files.filter(([p]) => p === indexFile)]) { const t = `${p}.${randomUUID()}.tmp`; writeFileSync(t, text, { mode: 0o600, flag: 'wx' }); renameSync(t, p); }
    for (const p of steps.unlinks) { try { unlinkSync(p); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
  const idle = () => !dirty.size && !gone.size && !pending.size && !indexDirty;
  const saver = createThrottledSaver({
    delay,
    async write() { if (idle()) return; const p = plan(); try { await execute(p); inflight = new Map(); } catch (error) { restore(p.taken); throw error; } },
    writeSync() { if (idle()) return; const p = plan(); try { executeSync(p); inflight = new Map(); } catch (error) { restore(p.taken); throw error; } },
  });

  // ---------- изменения (вызывает group-rooms.mjs) ----------
  const touch = id => { touched.add(id); };
  // После операции: перенос лишних сообщений в архив, пометка изменённых/новых/удалённых комнат.
  function finish() {
    const ids = value.rooms.map(r => r.id);
    const idSet = new Set(ids);
    if (ids.length !== known.length || ids.some((id, i) => id !== known[i])) {
      indexDirty = true;
      const knownSet = new Set(known);
      for (const id of ids) if (!knownSet.has(id)) dirty.add(id);
      for (const id of known) if (!idSet.has(id)) { gone.add(id); dirty.delete(id); pending.delete(id); }
      known = ids;
    }
    for (const id of touched) {
      const room = value.rooms.find(r => r.id === id);
      if (!room) continue;
      if (mode === 'files' && room.messages.length > keep + slack) {
        const out = room.messages.splice(0, room.messages.length - keep);
        room.archived_count = (room.archived_count || 0) + out.length;
        pending.set(id, [...(pending.get(id) || []), ...out]);
      }
      dirty.add(id);
    }
    touched = new Set();
  }
  const save = () => saver.request();

  // ---------- загрузка и миграция ----------
  async function migrateLegacy(raw, prepare) {
    const legacy = JSON.parse(raw);
    if (!Array.isArray(legacy.rooms)) throw new Error('Invalid room store');
    legacy.rooms.forEach(prepare);
    const reference = legacy.rooms.map(room => ({ id: room.id, lines: room.messages.map(m => JSON.stringify(m)), meta: JSON.stringify({ ...room, messages: undefined }) }));
    const created = [];
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let backup = `${file}.bak-${date}`;
    if (existsSync(backup)) backup = `${file}.bak-${date}-${new Date().toISOString().slice(11, 16).replace(':', '')}`;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await copyFile(file, backup);
      for (const room of legacy.rooms) {
        const hot = room.messages.length > keep + slack ? keep : room.messages.length;
        const cut = room.messages.length - hot;
        const old = room.messages.slice(0, cut);
        if (old.length) { created.push(archFile(room.id)); await writeFile(archFile(room.id), old.map(m => JSON.stringify(m)).join('\n') + '\n', { mode: 0o600, flag: 'w' }); }
        created.push(roomFile(room.id));
        await writeFile(roomFile(room.id), JSON.stringify({ ...room, messages: room.messages.slice(cut), archived_count: cut }), { mode: 0o600, flag: 'w' });
      }
      // Сверка: перечитываем с диска, число комнат и каждое сообщение построчно совпадают с исходным.
      const report = { migrated_at: new Date().toISOString(), source: file, backup, rooms: legacy.rooms.length, messages_before: 0, messages_after: 0, per_room: [] };
      for (const ref of reference) {
        const room = JSON.parse(await readFile(roomFile(ref.id), 'utf8'));
        const all = [...await readDiskArchive(ref.id), ...room.messages];
        const lines = all.map(m => JSON.stringify(m));
        if (lines.length !== ref.lines.length || lines.some((l, i) => l !== ref.lines[i])) throw new Error(`Сверка не прошла: ${ref.id}`);
        const { messages, archived_count, ...meta } = room;
        if (JSON.stringify({ ...meta, messages: undefined }) !== ref.meta) throw new Error(`Метаданные не совпали: ${ref.id}`);
        report.messages_before += ref.lines.length; report.messages_after += lines.length;
        report.per_room.push({ id: ref.id, messages: lines.length, archived: archived_count });
      }
      if (report.per_room.length !== legacy.rooms.length) throw new Error('Сверка: число комнат');
      created.push(path.join(dir, 'migration-report.json'));
      await writeFile(path.join(dir, 'migration-report.json'), JSON.stringify(report, null, 1), { mode: 0o600 });
      const order = legacy.rooms.map(r => r.id);
      created.push(indexFile);
      await writeFile(`${indexFile}.tmp`, JSON.stringify({ version: 1, order, migrated_from: file, backup, saved_at: new Date().toISOString() }), { mode: 0o600 });
      await rename(`${indexFile}.tmp`, indexFile);   // индекс последним: до него хранилище считается не мигрированным
      log.log?.(`[rooms-store] миграция: ${report.rooms} комнат, ${report.messages_before} → ${report.messages_after} сообщений, бэкап ${backup}`);
      return await loadFiles({ order });
    } catch (error) {
      for (const p of created) { try { await unlink(p); } catch {} }
      try { await unlink(`${indexFile}.tmp`); } catch {}
      log.error?.(`[rooms-store] миграция не удалась, остаёмся на старом формате: ${error.message}`);
      mode = 'legacy';
      return legacy;
    }
  }

  async function load(prepare = () => {}) {
    let result;
    let index = null;
    try { index = JSON.parse(await readFile(indexFile, 'utf8')); } catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
    if (index) {
      if (!Array.isArray(index.order)) throw new Error('Invalid rooms index');
      result = await loadFiles(index);
      result.rooms.forEach(prepare);
    } else {
      let raw = null;
      try { raw = await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (raw === null) result = { rooms: [] };
      else result = await migrateLegacy(raw, prepare);
    }
    value = result;
    known = value.rooms.map(r => r.id);
    return value;
  }

  return { load, touch, finish, save, readArchive, flush: () => saver.flush(), get mode() { return mode; }, dir };
}

// Откат на старый формат: собирает group-rooms.json из rooms/ (с архивами). Старый файл переименовывается в .pre-export-<время>.
export async function exportLegacy({ file = '/root/.config/noa/group-rooms.json' } = {}) {
  const dir = path.join(path.dirname(file), 'rooms');
  const index = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8'));
  const rooms = [];
  for (const id of index.order) {
    const room = JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8'));
    let old = [];
    try { old = parseLinesSync(readFileSync(path.join(dir, `${id}.archive.jsonl`), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const bySeq = new Map();
    for (const m of [...old, ...room.messages]) bySeq.set(m.seq, m);
    const { archived_count, ...rest } = room;
    rooms.push({ ...rest, messages: [...bySeq.values()].sort((a, b) => a.seq - b.seq) });
  }
  if (existsSync(file)) await rename(file, `${file}.pre-export-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)}`);
  await writeFile(file, JSON.stringify({ rooms }), { mode: 0o600 });
  await rename(path.join(dir, 'index.json'), path.join(dir, `index.json.exported-${Date.now()}`));   // следующий старт нового кода мигрирует заново из этого файла
  return { rooms: rooms.length, messages: rooms.reduce((n, r) => n + r.messages.length, 0) };
}
function parseLinesSync(text) { const out = []; for (const line of text.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch {} } return out; }

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  exportLegacy({ file: process.argv[2] || undefined }).then(r => console.log('exported', r), e => { console.error(e); process.exit(1); });
}
