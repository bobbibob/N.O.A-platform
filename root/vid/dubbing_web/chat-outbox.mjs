import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

function sniff(bytes) {
  const ascii = (s, e) => bytes.toString('ascii', s, e);
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(4, 8) === 'ftyp') return 'video/mp4';
  if (bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))) return 'video/webm';
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  return null;
}

const guessMime = name => {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.apk') return 'application/vnd.android.package-archive';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'application/octet-stream';
};

export function createChatOutbox({ directory = '/opt/noa/chat_outbox' } = {}) {
  const fail = (message, status) => { const error = new Error(message); error.status = status; throw error; };
  const listed = new Map();
  const sessionDir = sessionId => {
    if (!/^ses[a-zA-Z0-9_-]+$/.test(sessionId)) fail('Чат не найден.', 404);
    return path.join(directory, sessionId);
  };
  return {
    async publish(sessionId, srcPath, { text = '', name } = {}) {
      const clean = path.basename(String(name || srcPath).replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200);
      if (!clean || clean === '.' || clean === '..') fail('Укажите имя файла.', 400);
      if (typeof text !== 'string' || text.length > 2000) fail('Некорректная подпись.', 400);
      const id = randomUUID();
      const folder = path.join(sessionDir(sessionId), id);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const data = await readFile(srcPath);
      if (!data.length) fail('Пустой файл.', 400);
      if (data.length > 200 * 1024 * 1024) fail('Файл больше 200 МБ.', 413);
      const storage = 'content' + (/^\.[a-zA-Z0-9]{1,12}$/.test(path.extname(clean)) ? path.extname(clean) : '');
      await writeFile(path.join(folder, storage), data, { flag: 'wx', mode: 0o600 });
      const record = { id, name: clean, mime: sniff(data.subarray(0, 32)) || guessMime(clean), size: data.length, sha256: createHash('sha256').update(data).digest('hex'), text, created: Date.now(), storage_name: storage };
      await writeFile(path.join(folder, 'metadata.json'), JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      const { storage_name, ...publicRecord } = record;
      return publicRecord;
    },
    async list(sessionId) {
      let ids;
      try { ids = await readdir(sessionDir(sessionId)); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      // metadata.json пишется один раз (flag wx) и не меняется — кэшируем по id, с диска читаем только новые и параллельно.
      const files = await Promise.all(ids.filter(id => /^[a-f0-9-]{36}$/.test(id)).map(async id => {
        const key = `${sessionId}/${id}`;
        if (listed.has(key)) return { ...listed.get(key) };
        try {
          const record = JSON.parse(await readFile(path.join(sessionDir(sessionId), id, 'metadata.json'), 'utf8'));
          if (record.id !== id) return null;
          const { storage_name, ...publicRecord } = record;
          const item = { ...publicRecord, outbox: true, url: `/api/chat/outbox/files/${id}` };
          listed.set(key, item);
          return { ...item };
        } catch { return null; }
      }));
      return files.filter(Boolean).sort((a, b) => a.created - b.created);
    },
    async get(sessionId, id) {
      if (!/^[a-f0-9-]{36}$/.test(id)) fail('Файл не найден.', 404);
      let record;
      try { record = JSON.parse(await readFile(path.join(sessionDir(sessionId), id, 'metadata.json'), 'utf8')); }
      catch { fail('Файл не найден.', 404); }
      const filename = path.join(sessionDir(sessionId), id, record.storage_name);
      if ((await stat(filename)).size !== record.size) fail('Файл повреждён.', 409);
      return { ...record, path: filename };
    },
    async clearSession(sessionId) {
      if (!/^ses[a-zA-Z0-9_-]+$/.test(sessionId)) return;
      await rm(path.join(directory, sessionId), { recursive: true, force: true });
      for (const key of listed.keys()) if (key.startsWith(`${sessionId}/`)) listed.delete(key);
    },
  };
}
