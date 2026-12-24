// НЕ ЖИВОЙ — живая копия в .noa/modules/studio/src
// Прокси плеера доски задач (T033): оригинал видео без звука (yt-dlp, ≤720p) + MP3-озвучки с Drive
// (videos/youtube/<КОД>/<Язык[ — Страна]>/ready/*.mp3). Всё лежит в локальном кэше (LRU, по умолчанию 3 ГБ), отдаётся с Range.
// Адреса фиксированные: /api/player/<КОД>/info | video | audio/<папка>. КОД — 11 символов YouTube; папка берётся только из листинга Drive.
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const CODE = /^[A-Za-z0-9_-]{11}$/;
const ROUTE = /^\/api\/player\/([A-Za-z0-9_-]{11})\/(info|video|audio\/([^/]{1,100}))$/;
// Instagram: id — только цифры (одиночный или пара через «_»), без точек и слэшей → без обхода путей.
const IG_ROUTE = /^\/api\/igplayer\/(\d{15,25}(?:_\d{15,25})?)\/(info|video|audio\/en)$/;
const run = (cmd, args, timeout) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (e, out, err) => e ? reject(Object.assign(e, { stderr: String(err).slice(-300) })) : resolve(String(out))));

export function createPlayerProxy({
  cacheDir = process.env.PLAYER_CACHE_DIR || '/var/cache/alina-player', limitBytes = Number(process.env.PLAYER_CACHE_BYTES) || 3 * 1024 ** 3,
  drive = process.env.PLAYER_DRIVE_ROOT || 'gdrive:videos/youtube', exec = run, now = () => Date.now(),
  igRoot = process.env.PLAYER_IG_ROOT || '/opt/noa/social_media/brazil_pasport/library',
} = {}) {
  const jobs = new Map();      // ключ -> Promise (single-flight)
  const failed = new Map();    // ключ -> {at, message}
  const infoCache = new Map(); // код -> {at, tracks}
  const folderCache = new Map(); // код -> {at, dir} (на Drive две схемы имён: «<КОД>» и «<Название> — <КОД>»)
  const once = (key, fn) => { if (!jobs.has(key)) jobs.set(key, fn().finally(() => jobs.delete(key))); return jobs.get(key); };

  // Папка ролика на Drive. Сначала ищем точную «<КОД>», иначе «…<разделитель> <КОД>» (напр. «✅ Название — Be9xlhD_h7I»).
  // Если ничего не нашли — возвращаем «<drive>/<КОД>» (как раньше), чтобы поведение для старых роликов не менялось.
  async function resolveFolder(code) {
    const hit = folderCache.get(code);
    if (hit && now() - hit.at < 300_000) return hit.dir;
    let dir = `${drive}/${code}`;
    try {
      const names = (await exec('rclone', ['lsf', drive, '--dirs-only'], 90_000))
        .split('\n').map(s => s.replace(/\/+\s*$/, '').trim()).filter(Boolean);
      const found = names.find(n => n === code)
        || names.find(n => n.endsWith(code) && /[\s—–-]/.test(n[n.length - code.length - 1] || ''));
      if (found) dir = `${drive}/${found}`;
    } catch { /* листинг недоступен — остаётся «<drive>/<КОД>» */ }
    folderCache.set(code, { at: now(), dir });
    return dir;
  }

  async function listTracks(code) {
    const hit = infoCache.get(code);
    if (hit && now() - hit.at < 60_000) return hit.tracks;
    const base = await resolveFolder(code);
    const lines = (await exec('rclone', ['lsf', base, '-R', '--files-only', '--include', '*/ready/*.mp3'], 90_000)).split('\n');
    const byDir = new Map();
    for (const line of lines) { const m = /^([^/]+)\/ready\/([^/]+\.mp3)$/i.exec(line); if (m && m[1] !== 'reports' && m[1] !== '..') byDir.set(m[1], [...(byDir.get(m[1]) || []), m[2]]); }
    const tracks = [...byDir].filter(([, f]) => f.length === 1).map(([dir, f]) => ({ id: dir, label: dir, file: f[0] })).sort((x, y) => x.id.localeCompare(y.id, 'ru'));
    infoCache.set(code, { at: now(), tracks });
    return tracks;
  }
  const cachePath = (kind, code, name = '') => path.join(cacheDir, kind === 'video' ? `${code}.mp4` : `a-${code}-${createHash('sha1').update(name).digest('hex').slice(0, 16)}.mp3`);
  const have = async file => { const s = await stat(file).catch(() => null); return s?.isFile() && s.size > 0 ? s : null; };

  async function evict() {
    const names = await readdir(cacheDir).catch(() => []);
    const files = [];
    for (const n of names) { if (n.includes('.dl') || n.endsWith('.tmp')) continue; const s = await stat(path.join(cacheDir, n)).catch(() => null); if (s?.isFile()) files.push({ n, size: s.size, t: s.atimeMs > s.mtimeMs ? s.atimeMs : s.mtimeMs }); }
    let total = files.reduce((a, f) => a + f.size, 0);
    for (const f of files.sort((a, b) => a.t - b.t)) { if (total <= limitBytes) break; await rm(path.join(cacheDir, f.n), { force: true }); total -= f.size; }
  }
  // Привести видео к прогрессивному MP4 с moov в начале (faststart), НЕ перекодируя (решение владельца «ничего не перекодировать»).
  // Видеопоток только копируется. Если это не H.264 ≤720p (AV1/VP9/HEVC или >720p), браузер-совместимый файл так получить нельзя —
  // бросаем ошибку, и вызывающий код берёт готовую H.264-версию с YouTube. Звук (копия, иначе дешёвый AAC) на диск/скорость почти не влияет.
  async function repackage(dl, file, keep = false) {
    let vc = '', h = 0, ac = '';
    try { const [c, hh] = (await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,height', '-of', 'csv=p=0', dl], 60_000)).trim().split(','); vc = c || ''; h = Number(hh) || 0; } catch {}
    try { ac = (await exec('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', dl], 60_000)).trim(); } catch {}
    if (vc !== 'h264' || h === 0 || h > 720) throw new Error(`not-browser-h264:${vc || '?'}:${h}`);   // не перекодируем — пусть сработает запасной путь
    const args = ['-y', '-v', 'error', '-i', dl, '-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'copy'];
    if (!ac || ac === 'aac') args.push('-c:a', 'copy'); else args.push('-c:a', 'aac', '-b:a', '128k');
    args.push('-movflags', '+faststart', '-f', 'mp4', `${file}.tmp`);
    await exec('ffmpeg', args, 10 * 60_000); if (!keep) await rm(dl, { force: true }); await rename(`${file}.tmp`, file);
  }
  // Есть ли на диске место под временный файл размером size (×1.3 на faststart-ремукс + запас 512 МБ)? Защита от переполнения диска.
  async function diskHasRoom(size) {
    try { const out = await exec('df', ['-B1', '--output=avail', cacheDir], 10_000); const avail = Number(out.trim().split('\n').pop()); return Number.isFinite(avail) && avail > size * 1.3 + 512 * 1024 ** 2; } catch { return false; }
  }
  function prepareVideo(code) {
    const file = cachePath('video', code);
    return once(`v:${code}`, async () => {
      await mkdir(cacheDir, { recursive: true });
      const dl = path.join(cacheDir, `${code}.dl.mp4`);
      // Сначала — сохранённый оригинал с Drive (videos/youtube/<код>/Оригинал.mp4): без скачивания с YouTube на лету.
      // Берём его ТОЛЬКО если он помещается на диск и это уже H.264 ≤720p (repackage лишь ремуксит, не перекодирует). Иначе — запасной путь ниже.
      try {
        const base = await resolveFolder(code);
        const info = JSON.parse(await exec('rclone', ['lsjson', `${base}/Оригинал.mp4`], 60_000).catch(() => '[]'));
        const size = info?.[0]?.Size || 0;
        if (size > 0 && await diskHasRoom(size)) {
          await exec('rclone', ['copyto', `${base}/Оригинал.mp4`, dl], 10 * 60_000);
          try { await repackage(dl, file); failed.delete(`v:${code}`); await evict(); return; }
          catch { await rm(dl, { force: true }); await rm(`${file}.tmp`, { force: true }); }   // не H.264/не помещается — ниже возьмём версию с YouTube
        }
      } catch { await rm(dl, { force: true }); await rm(`${file}.tmp`, { force: true }); }   // оригинала на Drive нет/не читается — запасной путь ниже
      try {
        // Готовая браузерная версия: H.264 ≤720p + AAC. Маленькая, помещается на диск, ремуксится копированием (без перекодирования).
        await exec('yt-dlp', ['--no-playlist', '--no-progress', '-f', 'bv*[height<=720][vcodec^=avc1][ext=mp4]+ba[ext=m4a]/b[height<=720][vcodec^=avc1][ext=mp4]/bv*[height<=720][vcodec^=avc1]+ba', '-o', dl, `https://www.youtube.com/watch?v=${code}`], 20 * 60_000);
        // yt-dlp часто отдаёт фрагментированный (DASH) MP4 — moov без таблиц сэмплов + moof/mdat. Его проигрывает десктоп, но не мобильный Chrome.
        // Переупаковываем копированием потока в обычный прогрессивный MP4 с faststart (moov в начале), чтобы видео открывалось и на телефоне.
        try { await repackage(dl, file); }
        catch { await rm(`${file}.tmp`, { force: true }); await rename(dl, file); }   // если ремукс не удался — отдаём как есть (H.264 уже выбран форматом)
        failed.delete(`v:${code}`); await evict();
      } catch (e) { await rm(dl, { force: true }); await rm(`${file}.tmp`, { force: true }); failed.set(`v:${code}`, { at: now(), message: 'Не удалось получить видео.' }); }
    });
  }
  async function prepareAudio(code, track) {
    const file = cachePath('audio', code, track.id);
    if (await have(file)) return file;
    await once(`a:${code}:${track.id}`, async () => {
      await mkdir(cacheDir, { recursive: true });
      const tmp = `${file}.tmp`;
      const base = await resolveFolder(code);
      await exec('rclone', ['copyto', `${base}/${track.id}/ready/${track.file}`, tmp], 10 * 60_000);
      await rename(tmp, file); await evict();
    });
    return file;
  }
  async function serve(req, res, file, type) {
    const s = await have(file); if (!s) return false;
    const t = new Date(); utimes(file, t, s.mtime).catch(() => {});
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let start = 0, end = s.size - 1, code = 200;
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), s.size - 1); } else { start = Math.max(0, s.size - Number(m[2])); }
      if (start > end || start >= s.size) { res.writeHead(416, { 'Content-Range': `bytes */${s.size}` }); res.end(); return true; }
      code = 206;
    }
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'private, max-age=3600' };
    if (code === 206) headers['Content-Range'] = `bytes ${start}-${end}/${s.size}`;
    res.writeHead(code, headers);
    if (req.method === 'HEAD') { res.end(); return true; }
    const stream = createReadStream(file, { start, end }); res.on('close', () => stream.destroy());
    await new Promise(resolve => { stream.on('error', () => { res.destroy(); resolve(); }); stream.on('end', resolve); stream.pipe(res); });
    return true;
  }

  // --- Instagram (локальная библиотека канала, без Drive/YouTube) ---------------------------------
  // Видео и готовые en.mp4 лежат в /opt/noa/social_media/<канал>/library/<id>/. Модель плеера та же,
  // что и для YouTube: «Оригинал» — видео со своим (русским) звуком; «Английский (en)» — отдельная
  // MP3-дорожка, извлечённая из en.mp4, но только если в en.mp4 реально есть аудио (у немых роликов её нет).
  // Файлы библиотеки уже H.264+AAC (mp4) — играются в браузере напрямую. Ничего не перекодируем:
  // «Оригинал» — сам original.mp4 (с русским звуком); «Английский (en)» — аудиодорожка en.mp4,
  // которую элемент <audio> воспроизводит из того же mp4-контейнера. Кэш/ffmpeg не нужны.
  const igSrc = (id, which) => path.join(igRoot, id, which === 'en' ? 'en.mp4' : 'original.mp4');
  const igHasAudio = async file => { try { return !!(await exec('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], 60_000)).trim(); } catch { return false; } };
  async function igTracks(id) {
    const en = igSrc(id, 'en');
    return (await have(en)) && (await igHasAudio(en)) ? [{ id: 'en', label: 'Английский (en)' }] : [];
  }
  async function igHandle(req, res, pathname, send) {
    const m = IG_ROUTE.exec(pathname); if (!m) return false;
    if (!['GET', 'HEAD'].includes(req.method)) { send(res, 405, { error: 'Метод не поддерживается.' }); return true; }
    const id = m[1];
    try {
      if (m[2] === 'info') {
        const tracks = await igTracks(id);
        const state = (await have(igSrc(id, 'original'))) ? 'ready' : 'error';
        send(res, 200, { code: id, video: `/api/igplayer/${id}/video`, video_state: state, tracks: tracks.map(t => ({ id: t.id, label: t.label, url: `/api/igplayer/${id}/audio/en` })) });
        return true;
      }
      if (m[2] === 'video') { if (!(await serve(req, res, igSrc(id, 'original'), 'video/mp4'))) send(res, 404, { error: 'Видео не найдено.' }); return true; }
      const en = igSrc(id, 'en');
      if (!(await have(en)) || !(await igHasAudio(en))) { send(res, 404, { error: 'Английской дорожки нет.' }); return true; }
      await serve(req, res, en, 'video/mp4');
    } catch { if (!res.headersSent) send(res, 503, { error: 'Плеер временно недоступен.' }); }
    return true;
  }

  // Возвращает true, если путь принадлежит плееру (ответ уже отправлен).
  async function handle(req, res, pathname, send) {
    const m = ROUTE.exec(pathname); if (!m) return false;
    if (!['GET', 'HEAD'].includes(req.method)) { send(res, 405, { error: 'Метод не поддерживается.' }); return true; }
    const code = m[1];
    try {
      if (m[2] === 'info') {
        const tracks = await listTracks(code);
        const videoFile = cachePath('video', code);
        let state = (await have(videoFile)) ? 'ready' : jobs.has(`v:${code}`) ? 'preparing' : 'idle';
        if (state === 'idle') { const f = failed.get(`v:${code}`); if (f && now() - f.at < 120_000) state = 'error'; else { prepareVideo(code); state = 'preparing'; } }
        send(res, 200, { code, video: `/api/player/${code}/video`, video_state: state, tracks: tracks.map(t => ({ id: t.id, label: t.label, url: `/api/player/${code}/audio/${encodeURIComponent(t.id)}` })) });
        return true;
      }
      if (m[2] === 'video') { if (!(await serve(req, res, cachePath('video', code), 'video/mp4'))) { prepareVideo(code); send(res, 404, { error: 'Видео ещё готовится.' }); } return true; }
      const name = decodeURIComponent(m[3]);
      const track = (await listTracks(code)).find(t => t.id === name);
      if (!track) { send(res, 404, { error: 'Такой озвучки нет.' }); return true; }
      const file = await prepareAudio(code, track);
      await serve(req, res, file, 'audio/mpeg');
    } catch { if (!res.headersSent) send(res, 503, { error: 'Плеер временно недоступен.' }); }
    return true;
  }
  return { handle, igHandle, listTracks, prepareVideo, evict, cachePath };
}
