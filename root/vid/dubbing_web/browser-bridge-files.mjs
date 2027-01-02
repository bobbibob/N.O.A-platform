// техник 13.11 (мост 1.5.1): универсальные uploadFile / downloadFile. Файлы только внутри /opt/noa, без секретов, по белому списку расширений.
import { createReadStream } from 'node:fs';
import { open, realpath, stat, mkdir, rename, unlink } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';

const ROOT = '/opt/noa';
const CHUNK = 1024 * 1024, MAX_UP = 200 * 1024 * 1024, MAX_DOWN = 500 * 1024 * 1024, MAX_FILES = 6, MAX_WAIT = 300000;
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', pdf: 'application/pdf', txt: 'text/plain' };
const DOWN_EXT = new Set(['mp4', 'webm', 'mov', 'jpg', 'jpeg', 'png', 'webp', 'gif']);
const SECRET = /(^|[\\/._-])(env|secret|secrets|token|tokens|password|passwd|credentials?|id_rsa|id_ed25519|private|\.ssh|\.config|\.claude|\.git|browser-bridge)([\\/._-]|$)|\.(pem|key|crt|p12)$/i;
const extOf = p => path.extname(p).slice(1).toLowerCase();

async function safePath(p, { mustExist }) {
  if (typeof p !== 'string' || !p || p.length > 1000 || p.includes('\0')) throw new Error('path');
  const abs = path.resolve(ROOT, p);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) throw new Error('path outside /opt/noa');
  if (SECRET.test(path.relative(ROOT, abs))) throw new Error('path forbidden');
  if (mustExist) { const real = await realpath(abs); if (real !== ROOT && !real.startsWith(ROOT + path.sep)) throw new Error('path outside /opt/noa'); if (SECRET.test(path.relative(ROOT, real))) throw new Error('path forbidden'); return real; }
  return abs;
}

export function filesCommand(b) {
  if (b?.action !== 'uploadFile' && b?.action !== 'downloadFile') return null;
  const c = { action: b.action };
  const str = (k, n) => { if (b[k] !== undefined) { if (typeof b[k] !== 'string' || b[k].length > n) throw new Error(k); c[k] = b[k]; } };
  try {
    if (b.tabId !== undefined) { if (!Number.isFinite(b.tabId) || b.tabId < 0 || b.tabId > 2 ** 31) throw new Error('tabId'); c.tabId = b.tabId; }
    str('selector', 2000);
    if (b.action === 'uploadFile') {
      str('clickSelector', 2000); str('dropSelector', 2000);
      const paths = b.paths !== undefined ? b.paths : b.path !== undefined ? [b.path] : null;
      if (!Array.isArray(paths) || !paths.length || paths.length > MAX_FILES || paths.some(x => typeof x !== 'string' || x.length > 1000)) throw new Error('paths');
      c.paths = paths;
      if (!c.selector && !c.clickSelector && !c.dropSelector) throw new Error('target');
    } else {
      str('url', 4096); str('dest', 1000);
      if (typeof c.dest !== 'string' || !c.dest) throw new Error('dest');
      if (c.url !== undefined && !/^https?:\/\//i.test(c.url)) throw new Error('url');
      if (b.overwrite !== undefined) c.overwrite = !!b.overwrite;
      const w = b.waitMs === undefined ? MAX_WAIT : b.waitMs;
      if (!Number.isFinite(w) || w < 0 || w > MAX_WAIT) throw new Error('waitMs');
      c.waitMs = w;
    }
  } catch { return null; }
  return c;
}

export function createBridgeFiles() {
  const sessions = new Map(); // ref -> { kind, ...}
  const gc = () => { const t = Date.now(); for (const [k, s] of sessions) if (t - s.at > 20 * 60 * 1000) { sessions.delete(k); if (s.tmp) unlink(s.tmp).catch(() => {}); } };
  const sha256File = f => new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(f).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); });

  // -> cmd с полем files:[{ref,name,size,mime,sha256}] или (для download) dl:{ref,dest}; бросает при недопустимом пути
  async function prepare(cmd) {
    gc();
    if (cmd.action === 'uploadFile') {
      const files = [];
      for (const p of cmd.paths) {
        const real = await safePath(p, { mustExist: true }); const st = await stat(real);
        const ext = extOf(real);
        if (!st.isFile() || !MIME[ext]) throw new Error('file type');
        if (st.size < 1 || st.size > MAX_UP) throw new Error('file size');
        const sha256 = await sha256File(real), ref = randomBytes(16).toString('hex');
        sessions.set(ref, { kind: 'up', file: real, size: st.size, sha256, id: cmd.id, at: Date.now() });
        files.push({ ref, name: path.basename(real), size: st.size, mime: MIME[ext], sha256 });
      }
      delete cmd.paths; cmd.files = files; return;
    }
    const dest = await safePath(cmd.dest, { mustExist: false });
    if (!DOWN_EXT.has(extOf(dest))) throw new Error('dest type');
    if (!cmd.overwrite) { let ex = true; try { await stat(dest); } catch { ex = false; } if (ex) throw new Error('dest exists'); }
    await mkdir(path.dirname(dest), { recursive: true });
    const real = await realpath(path.dirname(dest)); if (real !== ROOT && !real.startsWith(ROOT + path.sep)) throw new Error('path outside /opt/noa');
    const ref = randomBytes(16).toString('hex'), tmp = dest + '.part-' + ref.slice(0, 8);
    sessions.set(ref, { kind: 'down', dest, tmp, id: cmd.id, at: Date.now(), size: 0 });
    delete cmd.dest; cmd.dl = { ref, name: path.basename(dest) };
  }
  const own = (ref, id, kind) => { const s = sessions.get(ref); return s && s.id === id && s.kind === kind ? s : null; };

  async function readChunk(ref, id, offset) {
    const s = own(ref, id, 'up'); if (!s || !Number.isSafeInteger(offset) || offset < 0 || offset >= s.size) throw new Error('range');
    const fh = await open(s.file, 'r'); try { const buf = Buffer.alloc(Math.min(CHUNK, s.size - offset)); const { bytesRead } = await fh.read(buf, 0, buf.length, offset); return buf.subarray(0, bytesRead); } finally { await fh.close(); }
  }
  // base64-кусок скачиваемого файла; последний (last:true) завершает и возвращает {path,bytes,sha256}
  async function writeChunk(ref, id, offset, b64, last) {
    const s = own(ref, id, 'down'); if (!s || offset !== s.size) throw new Error('range');
    const data = Buffer.from(String(b64 || ''), 'base64');
    if (s.size + data.length > MAX_DOWN) throw new Error('too big');
    const fh = await open(s.tmp, offset === 0 ? 'w' : 'a', 0o644); try { await fh.write(data); } finally { await fh.close(); }
    s.size += data.length;
    if (!last) return { ok: true, bytes: s.size };
    if (s.size < 1) throw new Error('empty');
    await rename(s.tmp, s.dest); sessions.delete(ref);
    return { ok: true, bytes: s.size, path: path.relative(ROOT, s.dest), sha256: await sha256File(s.dest) };
  }
  const revoke = id => { for (const [k, s] of sessions) if (s.id === id) { sessions.delete(k); if (s.tmp) unlink(s.tmp).catch(() => {}); } };
  return { prepare, readChunk, writeChunk, revoke };
}
