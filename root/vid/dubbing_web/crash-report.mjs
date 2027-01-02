// Приём crash.txt от APK («Око сети»/виджет): POST /api/crash-report, text/plain, ≤64 КБ, 5/ч на IP.
// Файл → work/crash-reports/<UTC>-<версия>.txt (0600). Токены/куки не читаются и не логируются.
import { mkdir, writeFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

export const MAX_BYTES = 64 * 1024;
const PER_HOUR = 5;
const KEEP_FILES = 200;
const SECRET = /((?:token|secret|password|passwd|api[_-]?key|authorization|bearer|cookie)\s*[=:]\s*)\S+/gi;

export function createCrashReports({ dir, now = () => Date.now() } = {}) {
  const hits = new Map(); // ip -> [ts]
  function limited(ip) {
    const t = now(), list = (hits.get(ip) || []).filter((x) => t - x < 3600_000);
    if (list.length >= PER_HOUR) { hits.set(ip, list); return true; }
    list.push(t); hits.set(ip, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < 3600_000)) hits.delete(k);
    return false;
  }
  async function handle(req, res, send) {
    if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
    if (!String(req.headers['content-type'] || '').startsWith('text/plain')) return send(res, 415, { error: 'Ожидается text/plain.' });
    const len = Number(req.headers['content-length'] || 0);
    if (len > MAX_BYTES) return send(res, 413, { error: 'Слишком большой отчёт.' });
    const ip = String(req.headers['x-real-ip'] || req.socket?.remoteAddress || '?');
    if (limited(ip)) return send(res, 429, { error: 'Слишком часто.' });
    const chunks = []; let size = 0;
    try {
      for await (const c of req) { size += c.length; if (size > MAX_BYTES) return send(res, 413, { error: 'Слишком большой отчёт.' }); chunks.push(c); }
    } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
    if (!size) return send(res, 400, { error: 'Пустой отчёт.' });
    const text = Buffer.concat(chunks).toString('utf8').replace(SECRET, '$1[скрыто]');
    const ver = String(req.headers['x-app-version'] || 'unknown').replace(/[^\w.-]/g, '').slice(0, 24) || 'unknown';
    const name = `${new Date(now()).toISOString().replace(/[:.]/g, '-')}-${ver}.txt`;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(path.join(dir, name), text, { mode: 0o600 });
      const files = (await readdir(dir)).filter((f) => f.endsWith('.txt')).sort();
      for (const f of files.slice(0, Math.max(0, files.length - KEEP_FILES))) await unlink(path.join(dir, f)).catch(() => {});
    } catch { return send(res, 503, { error: 'Не удалось сохранить отчёт.' }); }
    console.log(`[crash-report] ${name} ${size} Б`);
    return send(res, 200, { saved: true });
  }
  return { handle };
}
