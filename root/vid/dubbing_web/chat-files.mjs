import { mkdir, open, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

function mediaType(bytes) {
  const ascii = (start, end) => bytes.toString('ascii', start, end);
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(4, 8) === 'ftyp') return ['M4A ', 'M4B '].includes(ascii(8, 12)) ? 'audio/mp4' : 'video/mp4';
  if (bytes.subarray(0, 4).equals(Buffer.from([26,69,223,163]))) return 'video/webm';
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(0, 4) === 'fLaC') return 'audio/flac';
  return null;
}

const BATCH_BYTES = 4 * 1024 * 1024;
async function writeAll(handle, buffer) {
  let offset = 0;
  while (offset < buffer.length) { const result = await handle.write(buffer, offset, buffer.length - offset); offset += result.bytesWritten; }
}
export function createChatFiles({ directory = '/opt/noa/chat_uploads', maxBytes = 100 * 1024 * 1024, quotaBytes = 2 * 1024 * 1024 * 1024 } = {}) {
  const fail = (message, status) => { const error = new Error(message); error.status = status; throw error; };
  // metadata.json and the first bytes never change after upload: remember them, so opening a chat with N pictures costs
  // N stat() calls instead of ~6N fs ops queued in the libuv pool (5 s per picture under load, 30.12). stat stays per
  // request: a file removed from disk still answers 404, a damaged one 409.
  const known = new Map();
  async function get(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) fail('Некорректный файл.', 400);
    const hit = known.get(id);
    if (hit) {
      let size; try { size = (await stat(hit.path)).size; } catch { known.delete(id); fail('Файл не найден.', 404); }
      if (size !== hit.size) { known.delete(id); fail('Файл повреждён.', 409); }
      return { ...hit };
    }
    let record;
    try { record = JSON.parse(await readFile(path.join(directory, id, 'metadata.json'), 'utf8')); }
    catch { fail('Файл не найден.', 404); }
    const filename = path.join(directory, id, record.storage_name);
    if ((await stat(filename)).size !== record.size) fail('Файл повреждён.', 409);
    // Older files also get safe preview classification from bytes, not browser MIME.
    const handle = await open(filename, 'r');
    let previewMime;
    try { const bytes = Buffer.alloc(32); const result = await handle.read(bytes, 0, 32, 0); previewMime = mediaType(bytes.subarray(0, result.bytesRead)); }
    finally { await handle.close(); }
    const result = { ...record, previewMime, path: filename };
    if (known.size >= 5000) known.delete(known.keys().next().value);
    known.set(id, result);
    return { ...result };
  }
  // Cached total size of `directory`, refreshed at most every REFRESH_MS. Scanning every stored
  // attachment's metadata.json + stat on every single upload (previously done unconditionally)
  // took minutes once the folder held hundreds of files under disk load — the exact "can't attach
  // anything" symptom reported 2026-10-29. The TTL still lets a manual disk cleanup be picked up
  // without a server restart, just not instantly.
  const REFRESH_MS = 5 * 60 * 1000;
  let usedPromise = null, usedAt = 0, refreshing = false;
  let usedBytes = 0, activeUploads = 0, generation = 0;
  async function scanUsed() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    let used = 0;
    for (const id of await readdir(directory)) {
      if (!/^[a-f0-9-]{36}$/.test(id)) continue;
      try { const metadata = JSON.parse(await readFile(path.join(directory, id, 'metadata.json'), 'utf8')); used += (await stat(path.join(directory, id, metadata.storage_name))).size; } catch {}
    }
    return used;
  }
  // Warm the quota total in the background: otherwise the first upload after a restart waits for the full scan
  // (23 s for 1748 folders under load, 30.12).
  const warm = setTimeout(() => {
    if (usedPromise) return;
    usedPromise = scanUsed().then(total => { usedBytes = total; usedAt = Date.now(); })
      .catch(error => { usedPromise = null; throw error; });
    usedPromise.catch(() => {});
  }, 20000);
  warm.unref?.();
  const uploadKeys = new Map();
  return {
    get,
    // Idempotent upload: the client sends one X-Upload-Key per FILE (same across network retries). If a file already
    // arrived (or is still being written) and only the response was lost, a retry gets the same record back instead
    // of creating a duplicate.
    async upload(req) {
      const key = typeof req.headers['x-upload-key'] === 'string' && /^[\w-]{8,128}$/.test(req.headers['x-upload-key']) ? req.headers['x-upload-key'] : null;
      const length = Number(req.headers['content-length']);
      // Key is bound to name + declared size (+ session cookie): another file or chat reusing a key is never merged.
      if (!key || !Number.isFinite(length) || length <= 0) return doUpload(req);
      const scope = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || '';
      const mapKey = [key, scope, req.headers['x-file-name'] ?? '', length].join('|');
      const now = Date.now();
      for (const [k, v] of uploadKeys) if (now - v.at > 60 * 60 * 1000) uploadKeys.delete(k);
      while (uploadKeys.size >= 500) uploadKeys.delete(uploadKeys.keys().next().value);
      const known = uploadKeys.get(mapKey);
      if (known) { req.resume(); return known.promise; }
      const entry = { at: now };
      entry.promise = doUpload(req);
      uploadKeys.set(mapKey, entry);
      entry.promise.catch(() => { if (uploadKeys.get(mapKey) === entry) uploadKeys.delete(mapKey); });
      return entry.promise;
    },
  };
  async function doUpload(req) {
    {
      // Reserve bytes synchronously before each write. Uploads remain concurrent,
      // but all of them count against the same quota, including unfinished files.
      let name;
      try { name = decodeURIComponent(req.headers['x-file-name'] ?? ''); } catch { fail('Некорректное имя файла.', 400); }
      name = path.basename(name.replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200);
      if (!name || name === '.' || name === '..') fail('Укажите имя файла.', 400);
      if (Number(req.headers['content-length']) > maxBytes) fail('Максимум 100 МБ на файл.', 413);
      const mime = typeof req.headers['x-file-type'] === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(req.headers['x-file-type']) ? req.headers['x-file-type'] : 'application/octet-stream';
      let handle, filename, reserved = 0, registered = false, writing = Promise.resolve(), batch = [], batchBytes = 0;
      try {
        // Only the very first upload after start waits for a scan; later refreshes run in the background
        // and the request uses the last known total (never blocks on a ~870-folder scan).
        if (!usedPromise) {
          usedPromise = scanUsed().then(total => { usedBytes = total; usedAt = Date.now(); })
            .catch(error => { usedPromise = null; throw error; });
        }
        await usedPromise;
        activeUploads++; generation++; registered = true;
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const id = randomUUID(), folder = path.join(directory, id);
        const extension = path.extname(name);
        const storage_name = 'content' + (/^\.[a-zA-Z0-9]{1,12}$/.test(extension) ? extension : '');
        await mkdir(folder, { mode: 0o700 }); filename = path.join(folder, storage_name);
        handle = await open(filename, 'wx', 0o600);
        let size = 0, prefix = Buffer.alloc(0); const hash = createHash('sha256');
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxBytes) fail('Максимум 100 МБ на файл.', 413);
          if (usedBytes + chunk.length > quotaBytes) fail('Папка вложений заполнена. Нужно освободить место.', 507);
          usedBytes += chunk.length; reserved += chunk.length;
          hash.update(chunk);
          if (prefix.length < 32) prefix = Buffer.concat([prefix, chunk.subarray(0, 32 - prefix.length)]);
          // техник 30.12 (P0, 14 МБ у владельца шли 258 с): раньше каждый кусок сети (16–64 КБ) ждал записи на диск, и при занятом
          // пуле потоков libuv чтение вставало на ~0,3 с на кусок. Теперь копим до 4 МБ и пишем, не останавливая чтение (одна запись в полёте).
          batch.push(chunk); batchBytes += chunk.length;
          if (batchBytes >= BATCH_BYTES) { await writing; writing = writeAll(handle, Buffer.concat(batch, batchBytes)); writing.catch(() => {}); batch = []; batchBytes = 0; }
        }
        await writing;
        if (batchBytes) await writeAll(handle, Buffer.concat(batch, batchBytes));
        if (!size) fail('Пустой файл.', 400);
        await handle.close(); handle = null; // no fsync on the hot path: it stalled uploads under disk load
        const record = { id, name, mime: mediaType(prefix) || mime, previewMime: mediaType(prefix), size, sha256: hash.digest('hex'), created: Date.now() };
        await writeFile(path.join(folder, 'metadata.json'), JSON.stringify({ ...record, storage_name }), { flag: 'wx', mode: 0o600 });
        return record;
      } catch (error) {
        await writing.catch(() => {}); // не закрываем файл под незавершённой записью
        await handle?.close().catch(() => {});
        // Release quota only after removal; failed cleanup must stay accounted for.
        if (filename) {
          try { await unlink(filename); usedBytes -= reserved; }
          catch (cleanupError) { if (cleanupError.code === 'ENOENT') usedBytes -= reserved; }
        }
        throw error;
      } finally {
        if (registered) activeUploads--;
        if (registered && activeUploads === 0 && Date.now() - usedAt > REFRESH_MS && !refreshing) {
          refreshing = true;
          const scannedGeneration = generation;
          scanUsed().then(total => {
            // A scan racing any upload is not a consistent snapshot.
            if (generation === scannedGeneration && activeUploads === 0) {
              usedBytes = total; usedAt = Date.now();
            }
          }).catch(() => {}).finally(() => { refreshing = false; });
        }
      }
    }
  }
}
