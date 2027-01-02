// Видеоредактор (разработчик 25.11, задача владельца через координатора): монтаж и экспорт целиком в браузере (WebCodecs + Mediabunny),
// сервер только отдаёт страницу и даёт ЧИТАТЬ готовые файлы из dubbing_output/*/ready. Загрузки на сервер нет.
import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const MEDIA = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.srt': 'text/plain; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
// Локальные файлы открываются через blob:, готовый MP4 скачивается по blob:-ссылке.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'";
const ASSETS = { 'index.html': 'text/html; charset=utf-8', 'editor.js': 'text/javascript; charset=utf-8', 'editor-render.js': 'text/javascript; charset=utf-8', 'editor-export.js': 'text/javascript; charset=utf-8', 'editor.css': 'text/css; charset=utf-8', 'mediabunny.min.mjs': 'text/javascript; charset=utf-8', 'mediabunny.LICENSE.txt': 'text/plain; charset=utf-8' };

export function createVideoEditor({ publicDir, readyRoot }) {
  const dir = path.join(publicDir, 'editor');

  async function listReady() {
    const out = [];
    let projects = [];
    try { projects = await readdir(readyRoot, { withFileTypes: true }); } catch { return out; }
    for (const p of projects) {
      if (!p.isDirectory()) continue;
      let files = [];
      try { files = await readdir(path.join(readyRoot, p.name, 'ready'), { withFileTypes: true }); } catch { continue; }
      for (const f of files) {
        const ext = path.extname(f.name).toLowerCase();
        if (!f.isFile() || !MEDIA[ext] || f.name.startsWith('.')) continue;
        const st = await stat(path.join(readyRoot, p.name, 'ready', f.name)).catch(() => null);
        if (st) out.push({ project: p.name, name: f.name, size: st.size, mtime: st.mtimeMs, type: MEDIA[ext] });
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  // Только <readyRoot>/<проект>/ready/<файл> с разрешённым расширением; симлинки наружу отсекаются realpath.
  async function resolveReady(project, name) {
    if (typeof project !== 'string' || typeof name !== 'string' || !project || !name) return null;
    if ([project, name].some((s) => s.includes('/') || s.includes('\\') || s.includes('\0') || s === '.' || s === '..')) return null;
    const ext = path.extname(name).toLowerCase();
    if (!MEDIA[ext]) return null;
    try {
      const real = await realpath(path.join(readyRoot, project, 'ready', name));
      const base = await realpath(readyRoot);
      const rel = path.relative(base, real).split(path.sep);
      if (rel.length !== 3 || rel[1] !== 'ready' || rel.includes('..')) return null;
      const st = await stat(real);
      return st.isFile() ? { file: real, size: st.size, type: MEDIA[ext] } : null;
    } catch { return null; }
  }

  function sendFile(req, res, { file, size, type }) {
    res.setHeader('Content-Type', type); res.setHeader('Accept-Ranges', 'bytes'); res.setHeader('Cache-Control', 'private, max-age=300');
    const range = req.headers.range;
    let start = 0; let end = size - 1;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (!m[1] && !m[2])) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), size - 1); } else { start = Math.max(0, size - Number(m[2])); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      res.statusCode = 206; res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    } else res.statusCode = 200;
    res.setHeader('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') return res.end();
    createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }

  // true — запрос обработан.
  async function handle(req, res, pathname, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    if (pathname === '/editor' || pathname === '/editor/') {
      res.setHeader('Content-Security-Policy', CSP);
      res.writeHead(200, { 'Content-Type': ASSETS['index.html'], 'Cache-Control': 'no-cache' });
      return res.end(await readFile(path.join(dir, 'index.html'))), true;
    }
    if (pathname.startsWith('/editor/')) {
      const name = pathname.slice('/editor/'.length);
      if (!Object.hasOwn(ASSETS, name)) return false;
      res.writeHead(200, { 'Content-Type': ASSETS[name], 'Cache-Control': 'no-cache' });
      return res.end(await readFile(path.join(dir, name))), true;
    }
    if (pathname === '/api/editor/ready') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ files: await listReady() })), true;
    }
    if (pathname === '/api/editor/ready/file') {
      const f = await resolveReady(url.searchParams.get('project'), url.searchParams.get('name'));
      if (!f) { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'Файл не найден' })), true; }
      return sendFile(req, res, f), true;
    }
    return false;
  }

  return { handle, listReady, resolveReady };
}
