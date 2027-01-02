// «Большой файл»: one file up to 2 GB uploaded in 8 MB chunks with resume after a break, sha256-checked at the end.
// Stored in /opt/noa/chat_uploads_large/<id>/ (outside the attachment quota); folder budget 20 GB; files older than
// 14 days are removed unless an agent marked them "keep"; unfinished uploads are removed after 2 days.
// The agent gets the absolute path; the file is never put into a model's context.
import { mkdir, open, readFile, writeFile, rename, rm, readdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

export const CHUNK = 8 * 1024 * 1024;
export const MAX_FILE = 2 * 1024 * 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function safeName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 160);
  return base || 'file';
}

export function createLargeFiles({ root = '/opt/noa/chat_uploads_large', maxFile = MAX_FILE, budget = 20 * 1024 * 1024 * 1024, chunk = CHUNK,
  keepDays = 14, staleDays = 2, now = Date.now, autoCleanup = true } = {}) {
  const dir = id => { if (!ID.test(id)) throw fail(404, 'Загрузка не найдена.'); return path.join(root, id); };
  const metaFile = id => path.join(dir(id), 'meta.json');
  async function meta(id) {
    try { return JSON.parse(await readFile(metaFile(id), 'utf8')); } catch (error) { if (error.status) throw error; throw fail(404, 'Загрузка не найдена.'); }
  }
  async function saveMeta(id, value) { await writeFile(metaFile(id) + '.tmp', JSON.stringify(value), { mode: 0o600 }); await rename(metaFile(id) + '.tmp', metaFile(id)); }
  async function all() {
    const items = [];
    for (const name of await readdir(root).catch(() => [])) { if (!ID.test(name)) continue; try { items.push(await meta(name)); } catch {} }
    return items;
  }
  const locks = new Map();
  const locked = (id, fn) => { const next = (locks.get(id) || Promise.resolve()).then(fn, fn); locks.set(id, next.catch(() => {})); return next; };
  const status = m => ({ id: m.id, name: m.name, size: m.size, received: m.received, complete: m.complete, chunk_size: chunk, sha256: m.sha256 || null, keep: Boolean(m.keep),
    ...(m.complete ? { path: m.path } : {}), created: m.created });

  const api = {
    chunk, maxFile,
    async start({ name, size, session_id, mime } = {}) {
      if (!Number.isSafeInteger(size) || size < 1) throw fail(400, 'Укажите размер файла.');
      if (size > maxFile) throw fail(413, 'Большой файл — не больше 2 ГБ.');
      // Serialize only metadata reservation, not transfer of file contents.
      return locked('start', async () => {
      const used = (await all()).reduce((sum, m) => sum + m.size, 0);
      if (used + size > budget) throw fail(507, 'Папка больших файлов заполнена (20 ГБ). Удалите старые файлы.');
      const id = randomUUID();
      await mkdir(dir(id), { recursive: true, mode: 0o700 });
      const fileName = safeName(name);
      const value = { id, name: fileName, size, mime: typeof mime === 'string' ? mime.slice(0, 120) : '', session_id: typeof session_id === 'string' ? session_id.slice(0, 120) : '',
        received: 0, complete: false, keep: false, created: now(), path: path.join(dir(id), fileName) };
      await writeFile(path.join(dir(id), 'data.part'), '', { mode: 0o600 });
      await saveMeta(id, value);
      return status(value);
      });
    },
    async status(id) { return status(await meta(id)); },
    // A chunk must start exactly where the upload stopped; a repeated (already stored) chunk is accepted without rewriting.
    async put(id, offset, stream) {
      return locked(id, async () => {
        const m = await meta(id);
        if (m.complete) throw fail(409, 'Загрузка уже завершена.');
        if (!Number.isSafeInteger(offset) || offset < 0) throw fail(400, 'Некорректное смещение.');
        if (offset !== m.received) {
          for await (const _ of stream) { /* drain */ }
          if (offset < m.received) return status(m);
          throw fail(409, `Ожидается часть с позиции ${m.received}.`);
        }
        const file = await open(path.join(dir(id), 'data.part'), 'r+');
        let written = 0;
        try {
          for await (const piece of stream) {
            if (written + piece.length > chunk) throw fail(413, 'Часть больше 8 МБ.');
            if (m.received + written + piece.length > m.size) throw fail(400, 'Данных больше заявленного размера.');
            await file.write(piece, 0, piece.length, m.received + written);
            written += piece.length;
          }
        } finally { await file.close(); }
        m.received += written; await saveMeta(id, m);
        return status(m);
      });
    },
    async complete(id, expected) {
      return locked(id, async () => {
        const m = await meta(id);
        if (m.complete) return status(m);
        if (m.received !== m.size) throw fail(409, `Получено ${m.received} из ${m.size} байт.`);
        const hash = createHash('sha256');
        await new Promise((resolve, reject) => createReadStream(path.join(dir(id), 'data.part')).on('data', d => hash.update(d)).on('end', resolve).on('error', reject));
        const sha256 = hash.digest('hex');
        if (expected && expected !== sha256) throw fail(422, 'Контрольная сумма не совпала — загрузите файл заново.');
        // User filenames must not replace metadata (including its atomic-write
        // temporary file). Apply here also for uploads started before this fix.
        if (['meta.json', 'meta.json.tmp', 'data.part'].includes(path.basename(m.path))) {
          m.path = path.join(dir(id), 'uploaded-' + path.basename(m.path));
        }
        await rename(path.join(dir(id), 'data.part'), m.path);
        Object.assign(m, { complete: true, sha256, completed: now() }); await saveMeta(id, m);
        return status(m);
      });
    },
    async cancel(id) { await meta(id); await rm(dir(id), { recursive: true, force: true }); return { removed: id }; },
    async keep(id, value = true) {
      return locked(id, async () => {
        const m = await meta(id); m.keep = Boolean(value); await saveMeta(id, m); return status(m);
      });
    },
    async cleanup() {
      const removed = [];
      for (const m of await all()) {
        const age = now() - (m.completed || m.created);
        if ((m.complete && !m.keep && age > keepDays * 86_400_000) || (!m.complete && age > staleDays * 86_400_000)) { await rm(dir(m.id), { recursive: true, force: true }); removed.push(m.id); }
      }
      return removed;
    },
  };
  // Old files (14 days, unless marked "keep") and stale unfinished uploads (2 days): a minute after start, then every 6 h.
  if (autoCleanup) { setTimeout(() => api.cleanup().catch(() => {}), 60_000).unref?.(); setInterval(() => api.cleanup().catch(() => {}), 6 * 3_600_000).unref?.(); }
  return api;
}
