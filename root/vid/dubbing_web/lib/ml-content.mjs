// /ml «Контент» (владелец через координатора, 09.12.2026): UI-генератор на базе бинаря aigen (Роман),
// режимы t2i/i2i/t2v/i2v. Доступ к вкладке — явная выдача 'content' в ml-access.json (проверка в
// ml-auth.mjs/permsOf, централизованно). Мульти-тенант (уточнение владельца 09.12.2026): у каждого
// email — своя история задач, свои файлы результатов и свои настройки по умолчанию; чужое не видно
// и не отдаётся по прямой ссылке. Вызываем aigen только штатными флагами (content.md/recipe.md/
// help.txt) — его код не трогаем, бэкенды/модели не форсируем. HOME/кэш и бинарь общие для вкладки
// (это кэш самого инструмента, не пользовательские данные), но отдельные от Романа/K13.
import { execFile, spawn } from 'node:child_process';
import { copyFile, link, mkdir, open as fsOpen, readFile, readdir, rename, rm, writeFile, stat, unlink } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ML_CONTENT_DIR = process.env.ML_CONTENT_DIR || path.join(HERE, '..', 'data', 'ml-content');
// Бинарь появится позже (ждём сигнал координатора о месте на диске) — путь уже зафиксирован, копия отдельная от Романа/K13.
const AIGEN_BIN = process.env.ML_CONTENT_AIGEN_BIN || path.join(ML_CONTENT_DIR, 'bin', 'aigen-onefile');
const USERS_DIR = path.join(ML_CONTENT_DIR, 'users');
const HOME_DIR = path.join(ML_CONTENT_DIR, 'home');
const JOBS_FILE = path.join(ML_CONTENT_DIR, 'jobs.json');
const SETTINGS_FILE = path.join(ML_CONTENT_DIR, 'settings.json');

// i2i — бинарь muselab (владелец через координатора, 10.12: «Давай его в студию»), aigen остаётся для t2i/t2v/i2v.
// Вызов штатно по README (`muselab i2i <фото> --prompt … --output …`), внутренности не трогаем.
// Свой постоянный HOME: muselab пишет туда .muselab_identity.json — не в HOME сервиса и не в HOME aigen.
const MUSELAB_BIN = process.env.ML_CONTENT_MUSELAB_BIN || '/opt/noa/bin/muselab';
const MUSELAB_HOME = process.env.ML_CONTENT_MUSELAB_HOME || '/opt/noa/.muselab-home';
const MUSELAB_TIMEOUT = 300_000; // прогон ~25–140 с, первый запуск дольше
const MUSELAB_TRIES = 3; // README: «нет файла — запустите ещё раз» → до двух автоповторов

// muselab-1312 (владелец через координатора, 14.12): новый бинарь рядом со старым, старый (/opt/noa/bin/muselab)
// не трогаем и не заменяем. Вызов — ТОЛЬКО штатными командами из его ИНСТРУКЦИЯ.md, код бинаря не трогаем,
// --model-type не передаём (работает модель по умолчанию). Свой постоянный HOME, отдельный от старого
// muselab и по полосам — как у старого (laneEnv().muse1312).
const MUSELAB1312_BIN = process.env.ML_CONTENT_MUSELAB1312_BIN || '/opt/noa/bin/muselab-1312/muselab';
const MUSELAB1312_HOME = process.env.ML_CONTENT_MUSELAB1312_HOME || '/opt/noa/.muselab1312-home';
const MUSELAB1312_TIMEOUT = { i2i: 600_000, t2i: 600_000, i2v: 1_800_000 }; // i2v/1080p может готовиться долго — потолок выше
// Выбор движка на режим (порядок = порядок в UI; первый — default, «по умолчанию всё как сейчас»):
const ENGINES = { i2i: ['muselab', 'muselab-1312', 'aigen'], t2i: ['aigen', 'muselab-1312'], i2v: ['aigen', 'muselab-1312'] };
const engineOfJob = (job) => (ENGINES[job.mode]?.includes(job.engine) ? job.engine : ENGINES[job.mode]?.[0] || null);
// --aspect-ratio бинаря 1312 принимает только этот набор (muselab --help); формат UI переводим в него,
// неподдерживаемое (orig, 4:5) — без флага (бинарь отдаёт своё вертикальное), i2v 9:16 → 720:1280 по заданию.
const m1312Aspect = (a) => ({ '9:16': '720:1280', '16:9': '1280:720', '1:1': '1:1', '3:4': '3:4', '4:3': '4:3', '3:2': '3:2', '2:3': '2:3', '720:1280': '720:1280', '1280:720': '1280:720' }[a] || null);

const MODES = ['t2i', 'i2i', 't2v', 'i2v', 'slides', 'edit', 'auto'];

// Полосы (владелец через координатора, 10.12): студия генерирует отдельно от владельца и по функциям —
// у каждой полосы своя очередь, свой HOME aigen (кэш и output бинаря), свой HOME muselab и свой --device-id.
// robert — задачи его email-ов (lanes.json {"robert": [...]}), ровно как было: home, MUSELAB_HOME, argv без флагов.
// Остальные: i2i, i2v и content («на всё»: t2i, t2v, слайды, редактор, «Авто видео» со всеми его шагами).
// Квоту HF это не разводит (она по IP VPS) — разводятся файлы и ожидание друг друга.
const LANES = ['robert', 'i2i', 'i2v', 'content'];
const LANES_DIR = path.join(ML_CONTENT_DIR, 'lanes');
const robertEmails = () => {
  try { const l = JSON.parse(readFileSync(path.join(ML_CONTENT_DIR, 'lanes.json'), 'utf8')).robert; if (Array.isArray(l)) return l; } catch {}
  return ['owner@example.com'];
};
function laneOf(job) {
  if (LANES.includes(job.lane)) return job.lane;
  if (robertEmails().includes(job.who)) return 'robert';
  return job.mode === 'i2i' || job.mode === 'i2v' ? job.mode : 'content';
}
function laneEnv(lane) {
  if (lane === 'robert') return { home: HOME_DIR, muse: MUSELAB_HOME, muse1312: MUSELAB1312_HOME, dev: null };
  const d = path.join(LANES_DIR, lane), f = path.join(d, 'device-id');
  let dev = '';
  try { dev = readFileSync(f, 'utf8').trim(); } catch {}
  if (!dev) { mkdirSync(d, { recursive: true }); dev = 'studio-' + lane + '-' + crypto.randomUUID(); writeFileSync(f, dev + '\n'); }
  return { home: path.join(d, 'home'), muse: path.join(d, 'muselab-home'), muse1312: path.join(d, 'muselab1312-home'), dev };
}
const QUALITY = ['FAST', 'BALANCED', 'HIGH'];
const ASPECT = ['1:1', '4:5', '16:9', '9:16', '3:2', '2:3'];
// i2v: свой набор (владелец 10.12 — «выбор популярных соотношений и кроп под формат»), 9:16 по умолчанию.
const I2V_ASPECT = ['orig', '9:16', '1:1', '4:5', '3:4', '16:9']; // orig = «как у фото», без обрезки
const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_IMAGE = 12 * 1024 * 1024;
const TIMEOUT = { t2i: 120_000, i2i: 120_000, t2v: 480_000, i2v: 480_000, slides: 900_000, edit: 3_600_000 }; // edit: потолок, по факту от длины

// «Слайд-шоу» (владелец через координатора, 10.12): видео из своих картинок на ffmpeg, без провайдеров.
// Файлы (до 15 фото + музыка) не влезают в JSON generate — каждый грузится отдельно в POST /upload
// (сырое тело), получает метку u<hex>.<ext>; generate получает метки в нужном порядке и переименовывает
// файлы в <id>.sNN.<ext> / <id>.audio.<ext>. Брошенные загрузки старше суток чистятся при следующей.
const SLIDES_MAX = 15;
const SLIDES_SIZE = { '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '16:9': [1920, 1080] };
// Переходы слайд-шоу (владелец через координатора, 12.12): 23 штуки xfade + наезд + встык; у каждой смены кадров свой
// (job.ttypes[k] — смена k→k+1, null = общий job.ttype). GIF-иконки — public/ml-trans/<имя>.gif (work/ml-trans-gen).
const SLIDES_XFADE = ['fade', 'dissolve', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'slideup', 'slidedown', 'smoothleft', 'smoothright', 'circleopen', 'circleclose', 'radial', 'diagtl',
  'pixelize', 'zoomin', 'hblur', 'squeezeh', 'hlslice'];
const SLIDES_TRANS = [...SLIDES_XFADE, 'kenburns', 'none'];
const EDIT_TRANS = ['fade', 'dissolve', 'fadeblack', 'slideleft', 'none']; // монтаж видео — прежний набор
const TRANS_DIR = path.join(HERE, '..', 'public', 'ml-trans');
const KB_ZOOM = 0.09; // kenburns: кадр плавно наезжает 1.0 → 1.09 к центру, смена кадров — растворение (xfade fade)
const SLIDES_FPS = 30;
const AUDIO_EXT = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/flac': 'flac', 'audio/x-flac': 'flac',
};
const MAX_AUDIO = 20 * 1024 * 1024;
const UPLOAD_RE = /^u[0-9a-f]{12}\.(jpg|png|webp|mp3|m4a|aac|wav|ogg|webm|flac|mp4|mov)$/;
const IMG_EXTS = new Set(['jpg', 'png', 'webp']);
const UPLOAD_TTL = 24 * 3600e3;

// «Видеоредактор» (владелец через координатора, 10.12): склейка своих видео (из Истории и с устройства) в один ролик
// на ffmpeg — каждый клип вписывается в общий формат (размытый фон, не режем), 30 fps, звук 48 кГц стерео;
// склейка встык или с переходом; музыка + родной звук клипов двумя ползунками (amix, не мьют).
// Видео с устройства грузится в тот же POST /upload потоком на диск. Лимит 100 МБ — под client_max_body_size
// 110m в nginx. Суммарно ≤ 5 мин: на VPS кодирование 1080×1920 идёт ~6× медленнее реального времени.
const EDIT_MAX = 20;
const EDIT_MAX_TOTAL = 300;
const VIDEO_EXT = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
const VID_EXTS = new Set(['mp4', 'mov', 'webm']);
const MAX_VIDEO = 100 * 1024 * 1024;

// Папка на пользователя: data/ml-content/users/<email-safe>/{uploads,out} — чужая не видна и не читается.
const emailSafe = (email) => String(email || 'unknown').toLowerCase().replace(/[^a-z0-9.]/g, '_').slice(0, 120);
const uploadsDir = (email) => path.join(USERS_DIR, emailSafe(email), 'uploads');
const outDir = (email) => path.join(USERS_DIR, emailSafe(email), 'out');

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
function sameOrigin(req) {
  const origin = req.headers.origin || req.headers.referer;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
async function readBody(req, limit = 16 * 1024 * 1024) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too big'); parts.push(c); }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}
async function readRaw(req, limit) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too big'); parts.push(c); }
  return Buffer.concat(parts);
}
// Большое тело (видео) — сразу на диск, не в память. Превышение лимита — исключение, файл удаляет вызывающий.
async function readToFile(req, file, limit) {
  let size = 0;
  const ws = createWriteStream(file, { mode: 0o600 });
  const closed = once(ws, 'close').catch(() => {});
  try {
    for await (const c of req) {
      size += c.length;
      if (size > limit) throw new Error('too big');
      if (!ws.write(c)) await once(ws, 'drain');
    }
  } finally { ws.end(); await closed; }
  return size;
}
async function writeAtomic(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  // Уникальный tmp: параллельные save() (полосы заканчивают шаги, пока enqueue пишет) с одним
  // именем ловили ENOENT на rename — tmp уже ушёл в файл другим писателем (поймано тестом 1312-t2i).
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  await writeFile(tmp, text, { mode: 0o600 });
  await rename(tmp, file);
}

// i2i: фото пользователя уходит в aigen без пережатия — ровно как в README
// (`i2i -i <фото> -p <промпт> --out <файл>`).
// Но движки i2i (sdxlturbo, pix2pix) всегда отдают квадрат и вход другой формы РАСТЯГИВАЮТ в него —
// результат выходил сплющенным (проверено 10.12: 288x512 → 512x512). Поэтому не-квадратное фото
// дополняем полями до квадрата (каждое поле — цветом своего края фото, под фон), а из готового
// квадрата вырезаем обратно область исходного фото. Никакого растяжения, геометрия точная.
function edgeColor(file, crop) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `${crop},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      { timeout: 30_000, encoding: 'buffer' }, (err, out) => {
        if (err || !out || out.length < 3) return reject(err || new Error('цвет края не прочитан'));
        resolve('0x' + [...out.subarray(0, 3)].map((b) => b.toString(16).padStart(2, '0')).join(''));
      });
  });
}
// Квадратное фото не трогаем (null). Иначе пишем dst и возвращаем, где внутри квадрата лежит фото
// (доли стороны) — по этому потом режется результат.
async function prepI2i(file, dst) {
  const { w, h } = await probeSize(file);
  if (w === h) return null;
  const s = Math.max(w, h);
  const a = Math.floor((s - Math.min(w, h)) / 2), b = s - Math.min(w, h) - a;
  const wide = w > h;
  const [c1, c2] = await Promise.all(wide
    ? [edgeColor(file, 'crop=iw:4:0:0'), edgeColor(file, 'crop=iw:4:0:ih-4')]
    : [edgeColor(file, 'crop=4:ih:0:0'), edgeColor(file, 'crop=4:ih:iw-4:0')]);
  const pad = wide
    ? `pad=iw:ih+${a}:0:${a}:${c1},pad=iw:ih+${b}:0:0:${c2}`
    : `pad=iw+${a}:ih:${a}:0:${c1},pad=iw+${b}:ih:0:0:${c2}`;
  await new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-y', '-i', file, '-frames:v', '1', '-update', '1', '-vf', `${pad},setsar=1`, '-q:v', '2', dst],
      { timeout: 60_000 }, (err) => (err ? reject(err) : resolve()));
  });
  if (!((await stat(dst)).size > 0)) throw new Error('пустой файл');
  return wide ? { x: 0, y: a / s, w: 1, h: h / s } : { x: a / s, y: 0, w: w / s, h: 1 };
}
// Из готового квадрата вырезаем область исходного фото (в долях стороны — движок может отдать
// любой размер квадрата).
async function finishI2i(file, box) {
  const tmp = file.replace(/(\.[^./]+)$/, '.fmt$1');
  const crop = `crop=trunc(iw*${box.w}):trunc(ih*${box.h}):trunc(iw*${box.x}):trunc(ih*${box.y})`;
  await new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-y', '-i', file, '-frames:v', '1', '-update', '1', '-vf', `${crop},setsar=1`, '-q:v', '2', tmp],
      { timeout: 60_000 }, (err) => (err ? reject(err) : resolve()));
  });
  if (!((await stat(tmp)).size > 0)) throw new Error('пустой файл');
  await rename(tmp, file);
}

// i2v: провайдер всегда отдаёт 576x1024 (9:16), а вход другой формы СЖИМАЕТ под этот кадр —
// видео выходило сплющенным. Поэтому никакого растяжения. Фиксированный формат: копию фото режем
// (crop) ровно под него — бока по центру, верх/низ с упором вверх (срезаем 1/3 лишнего сверху,
// 2/3 снизу — головы не режем). «Как у фото» (orig): не режем вообще, берём родные пропорции.
// Если формат 9:16 — уходит провайдеру как есть (576x1024, родное качество). Иначе вписываем в
// 9:16 с полями (поля провайдер дорисовывает сценой, проверено 10.12), а готовое видео режем
// обратно в этот прямоугольник и поднимаем lanczos. Исходник пользователя не трогаем.
const I2V_W = 576, I2V_H = 1024;
const ratioOf = (a) => { const [w, h] = a.split(':').map(Number); return w / h; };
const even = (x) => Math.max(2, Math.round(x / 2) * 2);
// Прямоугольник формата r (ш/в) внутри кадра 576x1024: шире 9:16 — во всю ширину, уже — во всю высоту.
const i2vBox = (r) => (r >= I2V_W / I2V_H ? { w: I2V_W, h: Math.min(I2V_H, even(I2V_W / r)) } : { w: even(I2V_H * r), h: I2V_H });
function probeSize(file) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', file],
      { timeout: 30_000 }, (err, out) => {
        const m = /^(\d+)x(\d+)/.exec(String(out || '').trim());
        if (err || !m || !+m[1] || !+m[2]) reject(err || new Error('размер фото не прочитан')); else resolve({ w: +m[1], h: +m[2] });
      });
  });
}
// Возвращает прямоугольник формата {w,h} внутри 576x1024 — по нему потом режется видео.
async function prepI2v(file, dst, aspect) {
  let r, crop = '';
  if (aspect === 'orig') {
    const sz = await probeSize(file);
    r = sz.w / sz.h;
  } else {
    r = ratioOf(aspect);
    crop = `crop=w='trunc(min(iw,ih*${r})/2)*2':h='trunc(min(ih,iw/${r})/2)*2':x='(iw-ow)/2':y='(ih-oh)/3',`;
  }
  const box = i2vBox(r);
  const fit = box.w === I2V_W && box.h === I2V_H ? `scale=${I2V_W}:${I2V_H}`
    : `scale=${box.w}:${box.h},pad=${I2V_W}:${I2V_H}:(ow-iw)/2:(oh-ih)/2:black`;
  await new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-y', '-i', file, '-frames:v', '1', '-update', '1', '-vf', `${crop}${fit},setsar=1`, '-q:v', '2', dst],
      { timeout: 60_000 }, (err) => (err ? reject(err) : resolve()));
  });
  if (!((await stat(dst)).size > 0)) throw new Error('пустой файл');
  return box;
}

// Готовое видео не-9:16: срезаем первый кадр (это сам вход с полями — в просмотре по кругу поля
// мелькали бы), вырезаем прямоугольник формата из центра кадра и поднимаем: 1080 по ширине,
// а для форматов уже 9:16 (только «как у фото») — 1920 по высоте, чтобы не раздувать узкие.
async function finishI2v(file, box) {
  const tmp = file.replace(/(\.[^./]+)$/, '.fmt$1');
  const up = box.h === I2V_H ? 'scale=-2:1920:flags=lanczos' : 'scale=1080:-2:flags=lanczos';
  await new Promise((resolve, reject) => {
    execFile('nice', ['-n', '10', 'ffmpeg',
      '-y', '-i', file,
      '-vf', `trim=start_frame=1,setpts=PTS-STARTPTS,crop=trunc(iw*${box.w}/${I2V_W}/2)*2:trunc(ih*${box.h}/${I2V_H}/2)*2:(iw-ow)/2:(ih-oh)/2,${up},setsar=1`,
      '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-threads', '2',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp,
    ], { timeout: 180_000 }, (err) => (err ? reject(err) : resolve()));
  });
  if (!((await stat(tmp)).size > 0)) throw new Error('пустой файл');
  await rename(tmp, file);
}

let jobs = [];
const queues = Object.fromEntries(LANES.map((l) => [l, []]));
const running = {};
// В очередь — по полосе задачи (полоса закрепляется за задачей при первой постановке).
function qpush(id) {
  const job = jobs.find((j) => j.id === id);
  if (job) { job.lane = laneOf(job); queues[job.lane].push(id); }
}
function qremove(id) {
  for (const q of Object.values(queues)) { const i = q.indexOf(id); if (i >= 0) { q.splice(i, 1); return true; } }
  return false;
}
let loaded = null;
async function load() {
  if (loaded) return loaded;
  loaded = (async () => {
    try { const j = JSON.parse(await readFile(JOBS_FILE, 'utf8')); if (Array.isArray(j)) jobs = j; } catch {}
    let changed = false;
    for (const j of jobs) {
      // «Авто видео» после рестарта продолжает с той же стадии (прерванный шаг делается заново)
      if (j.status === 'running' && j.mode === 'auto') { j.status = 'queued'; delete j.progress; qpush(j.id); changed = true; }
      else if (j.status === 'running') { j.status = 'error'; j.error = 'сервер перезапущен во время генерации'; changed = true; }
      else if (j.status === 'queued') qpush(j.id);
    }
    if (changed) await save();
    tick();
  })();
  return loaded;
}
async function save() { await writeAtomic(JOBS_FILE, JSON.stringify(jobs.slice(-200), null, 1) + '\n'); }

let settings = {};
let settingsLoaded = null;
async function loadSettings() {
  if (settingsLoaded) return settingsLoaded;
  settingsLoaded = (async () => {
    try { const s = JSON.parse(await readFile(SETTINGS_FILE, 'utf8')); if (s && typeof s === 'object') settings = s; } catch {}
  })();
  return settingsLoaded;
}
async function saveSettings() { await writeAtomic(SETTINGS_FILE, JSON.stringify(settings, null, 1) + '\n'); }

// Полосы идут параллельно, внутри полосы — строго по одной задаче.
function tick() {
  for (const lane of LANES) {
    const q = queues[lane];
    if (running[lane] || !q.length) continue;
    const job = jobs.find((j) => j.id === q[0]);
    q.shift();
    if (!job) { tick(); return; }
    running[lane] = true;
    runJob(job).catch(() => {}).finally(() => { running[lane] = false; tick(); });
  }
}

function buildArgs(job, outFile, image = job.image) {
  const args = [job.mode];
  if (image) args.push('-i', image);
  args.push('-p', job.prompt);
  const dev = laneEnv(laneOf(job)).dev; // у полосы владельца null — его argv не меняется
  if (dev && (job.mode === 'i2v' || job.mode === 't2v')) args.push('--device-id', dev);
  if (job.mode === 't2i') {
    if (job.model) args.push('-M', job.model);
    if (job.quality) args.push('-q', job.quality);
    if (job.negative) args.push('--negative', job.negative);
    if (job.seed != null) args.push('--seed', String(job.seed));
  }
  if ((job.mode === 't2i' || job.mode === 't2v') && job.aspect) args.push('--aspect', job.aspect);
  args.push('--out', outFile);
  return args;
}

// Разбор stdout бинаря aigen: он печатает JSON с полями success/error/file. Возвращает текст
// причины, если движок ЯВНО сообщил о провале (success===false либо file===null), иначе null.
// Это только для внятного сообщения — жёсткая гарантия ниже всё равно факт существования файла.
function parseAigenFailure(stdout) {
  const s = String(stdout || '').trim();
  if (!s) return null;
  let obj;
  try { obj = JSON.parse(s); } catch { return null; } // не JSON — полагаемся на проверку файла
  if (!obj || typeof obj !== 'object') return null;
  const deepMsg = (o) => {
    try {
      const r = o.result || o.resp || o;
      return (r.resp && r.resp.error && r.resp.error.message)
        || (r.error && r.error.message) || r.message || o.message || null;
    } catch { return null; }
  };
  if (obj.success === false) return 'движок: ' + String(deepMsg(obj) || 'генерация не удалась');
  if (Object.prototype.hasOwnProperty.call(obj, 'file') && obj.file === null) {
    const m = deepMsg(obj);
    return 'движок не создал файл' + (m ? ': ' + m : '');
  }
  return null;
}

// Живой прогресс из вывода aigen (сам бинарь не трогаем, только читаем строки stdout/stderr).
// i2v опрашивает провайдера: «  [7/120] processing 71» — номер опроса и проценты провайдера.
// Остальные режимы процентов не отдают — только строки этапов («hf-… ->», «bing ->», «… unavailable»).
// stage: 'select' — перебор моделей/запасных путей, 'generating' — запрос ушёл к провайдеру.
function trackProgress(job, line) {
  const p = /\[(\d+)\/(\d+)\]\s+\S+\s+(\d{1,3})\s*$/.exec(line);
  if (p) {
    job.progress = { percent: Math.min(100, Number(p[3])), poll: Number(p[1]), stage: 'generating' };
  } else if (/unavailable|^\s*hf-/.test(line)) {
    job.progress = { percent: null, poll: null, stage: 'select' };
  } else if (/\bsubmit ->|^\s*bing ->|^\s*t2[iv] \S+ ->/.test(line)) {
    job.progress = { percent: null, poll: null, stage: 'generating' };
  }
}

// Замена execFile с тем же результатом {err, stdout, stderr}, но с построчным чтением на лету.
function runAigen(job, args, opts) {
  return new Promise((resolve) => {
    const out = { stdout: '', stderr: '' };
    const cap = opts.maxBuffer;
    let killed = false;
    let child;
    const bin = opts.bin || AIGEN_BIN;
    try { child = spawn(bin, args, { env: opts.env, cwd: opts.cwd }); }
    catch (err) { resolve({ err, stdout: '', stderr: '' }); return; }
    const timer = setTimeout(() => { killed = true; child.kill('SIGTERM'); }, opts.timeout);
    const pipe = (name) => {
      let rest = '';
      child[name].setEncoding('utf8');
      child[name].on('data', (chunk) => {
        if (out[name].length < cap) out[name] += chunk;
        const lines = (rest + chunk).split(/\r?\n|\r/);
        rest = lines.pop();
        for (const l of lines) trackProgress(job, l);
      });
      child[name].on('end', () => { if (rest) trackProgress(job, rest); });
    };
    pipe('stdout'); pipe('stderr');
    let done = false;
    const finish = (err) => { if (done) return; done = true; clearTimeout(timer); resolve({ err, ...out }); };
    child.on('error', (err) => finish(err));
    child.on('close', (code, signal) => {
      if (code === 0 && !killed) return finish(null);
      const name = path.basename(bin).replace(/-onefile$/, '');
      const err = new Error(killed ? `${name}: таймаут ${Math.round(opts.timeout / 1000)} с` : `${name}: код ${code}${signal ? ' ' + signal : ''}`);
      err.code = code; err.killed = killed; err.signal = signal;
      finish(err);
    });
  });
}

// i2i через muselab. Фото уходит оригиналом, без полей/обрезки: muselab сам перекомпоновывает кадр
// и не растягивает (pad/crop prepI2i/finishI2i — только для квадратных движков aigen).
// Нет файла после всех попыток — задача не падает: в результат кладём исходник и пишем note.
async function runMuselab(job, outFile) {
  const MUSELAB_HOME = laneEnv(laneOf(job)).muse;
  await mkdir(MUSELAB_HOME, { recursive: true });
  const fileExists = async () => { try { return (await stat(outFile)).size > 0; } catch { return false; } };
  const logs = [];
  let run = null, fileOk = false;
  for (let i = 0; i < MUSELAB_TRIES && !fileOk; i++) {
    if (i) job.retried = true;
    job.progress = { percent: null, poll: null, stage: 'generating' };
    run = await runAigen(job, ['i2i', job.image, '--prompt', job.prompt, '--output', outFile], {
      bin: MUSELAB_BIN, cwd: MUSELAB_HOME, timeout: MUSELAB_TIMEOUT, maxBuffer: 1024 * 1024,
      env: { ...process.env, HOME: MUSELAB_HOME, XDG_CACHE_HOME: path.join(MUSELAB_HOME, '.cache') },
    });
    fileOk = await fileExists();
    logs.push(`#${i + 1}: ` + ((String(run.stdout || '') + '\n' + String(run.stderr || '')).trim().slice(-600) || String(run.err?.message || '')));
    if (run.err?.killed) break; // таймаут не повторяем — это ещё 5 минут ожидания
  }
  job.log = logs.join('\n').slice(-2000) || null;
  if (fileOk) {
    job.status = 'done';
    job.out = path.basename(outFile);
  } else {
    const why = String(run?.err?.message || 'файл результата не создан').split('\n')[0].slice(0, 200);
    try {
      job.progress = { percent: null, poll: null, stage: 'finishing' };
      await new Promise((ok, fail) => execFile('ffmpeg', ['-v', 'error', '-y', '-i', job.image, '-frames:v', '1', '-q:v', '2', outFile],
        { timeout: 60_000 }, (e) => (e ? fail(e) : ok())));
      job.status = 'done';
      job.out = path.basename(outFile);
      job.note = `muselab не ответил (${why}) — в результате исходное фото без изменений, нажмите «Повторить»`;
    } catch (e) {
      job.status = 'error';
      job.error = 'muselab: ' + why;
    }
  }
  delete job.progress;
  job.finished_at = new Date().toISOString();
  await save();
}

// muselab-1312: только штатные команды ИНСТРУКЦИЯ.md и только флаги из задания владельца.
//   i2i: <фото> [--image-url вторая фото] --prompt --aspect-ratio --output
//   t2i: "<текст>" --output
//   i2v: <фото> --duration 8–15 --resolution --aspect-ratio 720:1280 --no-audio --output
// --model-type НЕ передаём. Нет файла после попыток — честная ошибка (подмену исходником, как у
// старого muselab, тут НЕ делаем: приёмка владельца — «даёт файл»).
async function runMuselab1312(job, outFile) {
  const home = laneEnv(laneOf(job)).muse1312;
  await mkdir(home, { recursive: true });
  const argsFor = () => {
    if (job.mode === 't2i') return ['t2i', job.prompt, '--output', outFile];
    if (job.mode === 'i2v') {
      const a = ['i2v', job.image, '--duration', String(job.duration ?? 10), '--resolution', '720p'];
      const ar = m1312Aspect(job.aspect);
      if (ar) a.push('--aspect-ratio', ar);
      a.push('--no-audio', '--output', outFile);
      return a;
    }
    const a = ['i2i', job.image];
    if (job.image2) a.push('--image-url', job.image2);
    a.push('--prompt', job.prompt);
    const ar = m1312Aspect(job.aspect);
    if (ar) a.push('--aspect-ratio', ar);
    a.push('--output', outFile);
    return a;
  };
  const fileExists = async () => { try { return (await stat(outFile)).size > 0; } catch { return false; } };
  const tries = job.mode === 'i2v' ? 2 : 3;
  const logs = [];
  let run = null, fileOk = false, pollTimeout = false;
  for (let i = 0; i < tries && !fileOk; i++) {
    if (i) job.retried = true;
    job.progress = { percent: null, poll: null, stage: 'generating' };
    const t0 = Date.now();
    run = await runAigen(job, argsFor(), {
      bin: MUSELAB1312_BIN, cwd: home, timeout: MUSELAB1312_TIMEOUT[job.mode] || 600_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(home, '.cache') },
    });
    fileOk = await fileExists();
    const text = (String(run.stdout || '') + '\n' + String(run.stderr || '')).trim();
    logs.push(`#${i + 1}: ` + (text.slice(-600) || String(run.err?.message || '')));
    if (run.err?.killed) break; // таймаут не повторяем
    // i2v-1312 (14.12, координатор): клиент сам выходит с polling timeout через ~15,5 мин без файла.
    // Повтор — ещё 15 мин того же: не повторяем, отдаём понятную ошибку. Долгий (>10 мин) пустой выход — то же.
    if (!fileOk && job.mode === 'i2v' && (/poll\w*[\s_-]*time[\s_-]*out/i.test(text) || Date.now() - t0 > 600_000)) { pollTimeout = true; break; }
  }
  job.log = logs.join('\n').slice(-2000) || null;
  if (fileOk) {
    job.status = 'done';
    job.out = path.basename(outFile);
  } else {
    job.status = 'error';
    job.error = pollTimeout
      ? 'muselab-1312 не отдал видео: сервис не вернул файл за ~15 мин (polling timeout). Это известная проблема i2v muselab-1312 — выберите движок aigen или повторите позже.'
      : run?.err?.killed
        ? `muselab-1312: нет результата за ${Math.round((MUSELAB1312_TIMEOUT[job.mode] || 600_000) / 60_000)} мин — запуск остановлен. Повторите позже или выберите другой движок.`
        : 'muselab-1312: файл результата не создан' + (run?.err ? ` (${String(run.err.message).split('\n')[0].slice(0, 120)})` : '') + ' — повторите или выберите другой движок.';
  }
  delete job.progress;
  job.finished_at = new Date().toISOString();
  await save();
}

// ---- Слайд-шоу: сборка на ffmpeg ----
// 1) Каждый кадр — в кадр видео W×H целиком, без обрезки: фото вписано по центру поверх размытой
//    и чуть затемнённой копии самого себя (вместо чёрных полос). Результат — PNG во временной папке.
// 2) Кадры склеиваются цепочкой xfade: кадр k виден с k·dur, переход длиной trans внутри показа,
//    итог ровно N·dur секунд. «none» — простая склейка concat.
// 3) Музыка (если есть) — с начала, обрезана по длине видео, в конце мягкое затухание.
// ffmpeg идёт с nice 10, чтобы сборка не тормозила веб. Прогресс — из -progress (out_time).
function ffRun(args, { timeout, onLine } = {}) {
  return new Promise((resolve) => {
    const p = spawn('nice', ['-n', '10', 'ffmpeg', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', buf = '', done = false;
    const t = setTimeout(() => { if (!done) { err += '\nпревышено время'; p.kill('SIGKILL'); } }, timeout || 300_000);
    p.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine?.(l); }
    });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => { err += '\n' + e.message; });
    p.on('close', (code) => { done = true; clearTimeout(t); resolve({ code, err: err.trim() }); });
  });
}
function audioDuration(file) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file],
      { timeout: 30_000 }, (err, out) => {
        try {
          const j = JSON.parse(String(out || '{}'));
          if (err || !(j.streams || []).length) return resolve(null);
          resolve(Number(j.format?.duration) || 0);
        } catch { resolve(null); }
      });
  });
}
async function runSlides(job, outFile) {
  const [W, H] = SLIDES_SIZE[job.aspect] || SLIDES_SIZE['9:16'];
  const slides = job.slides || [];
  const n = slides.length;
  const dur = job.dur;
  // переход на смене k→k+1: свой или общий; длительность общая, «встык» — 0
  const types = Array.from({ length: Math.max(0, n - 1) }, (_, k) => job.ttypes?.[k] || job.ttype);
  const trans = types.some((t) => t !== 'none') ? Math.min(job.trans || 0, dur / 2) : 0;
  const total = n * dur;
  const tmpDir = path.join(path.dirname(outFile), `.${job.id}-slides`);
  const tmpOut = path.join(path.dirname(outFile), `.${job.id}.tmp.mp4`);
  const fail = (msg) => { job.status = 'error'; job.error = msg; };
  try {
    await rm(tmpDir, { recursive: true, force: true });
    await mkdir(tmpDir, { recursive: true });
    job.progress = { percent: 0, poll: null, stage: 'render' };
    // 1) кадры под формат
    const bw = even(W / 8), bh = even(H / 8);
    const comp = [];
    for (let k = 0; k < n; k++) {
      const dst = path.join(tmpDir, `c${String(k).padStart(2, '0')}.png`);
      const fc = `[0:v]split[a][b];[a]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},gblur=sigma=5,scale=${W}:${H},eq=brightness=-0.07[bg];`
        + `[b]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=rgb24[o]`;
      const r = await ffRun(['-v', 'error', '-y', '-i', slides[k], '-filter_complex', fc, '-map', '[o]', '-frames:v', '1', dst], { timeout: 120_000 });
      if (r.code !== 0) { fail(`кадр ${k + 1}: не удалось прочитать картинку`); job.log = r.err.slice(-1500); return; }
      comp.push(dst);
      job.progress = { percent: Math.round(((k + 1) / n) * 10), poll: null, stage: 'render' };
    }
    // 2) музыка: проверяем, что это действительно звук
    let aDur = null;
    if (job.audio) {
      aDur = await audioDuration(job.audio);
      if (aDur == null) { fail('музыка: файл не распознан как аудио (mp3, m4a, wav, ogg)'); return; }
    }
    const args = ['-v', 'error', '-y', '-nostats', '-progress', 'pipe:1'];
    // каждый кадр декодируется ОДИН раз и размножается фильтром loop (-loop 1 декодировал бы PNG на каждом кадре)
    comp.forEach((f) => args.push('-framerate', String(SLIDES_FPS), '-i', f));
    if (job.audio) args.push('-i', job.audio);
    // круг (circleopen/close) у xfade меняет картинку только на 1/6…5/6 своей длины — на глаз ~0,35 с из 1 с:
    // играем его вдвое длиннее и на trans/2 раньше — замер на фото: круг идёт ~всё окно перехода (было 0,35 с из 1 с);
    // кадры по обе стороны удлиняются на trans/2 (картинка статична; trans ≤ dur/2 — соседние смены не наезжают), итог n·dur
    const circ = (t) => trans > 0 && (t === 'circleopen' || t === 'circleclose');
    const head = (k) => (k > 0 && circ(types[k - 1]) ? trans / 2 : 0), tail = (k) => (k < n - 1 && circ(types[k]) ? trans / 2 : 0);
    const frames = (k) => Math.round(((k < n - 1 ? dur + trans : dur) + head(k) + tail(k)) * SLIDES_FPS);
    // наезд — на кадрах по обе стороны смены «kenburns» (один кадр — по общему переходу)
    const kbAt = (k) => (n === 1 ? job.ttype === 'kenburns' : types[k - 1] === 'kenburns' || types[k] === 'kenburns');
    const kb = comp.some((_, k) => kbAt(k));
    // наезд на весь композит (фон + картинка без обрезки): perspective режет окно с точностью до 1/256 px,
    // zoompan округляет до целых пикселей и дёргается; easing — полусумма линейного и косинусного (мягкий старт/финиш)
    const kbf = (F) => {
      const p = `min(1,in/${Math.max(1, F - 1)})`, z = `(1+${KB_ZOOM}*(0.5*${p}+0.25*(1-cos(PI*${p}))))`;
      const hw = `W/2/${z}`, hh = `H/2/${z}`;
      return `,perspective=x0='W/2-${hw}':y0='H/2-${hh}':x1='W/2+${hw}':y1='H/2-${hh}':x2='W/2-${hw}':y2='H/2+${hh}':x3='W/2+${hw}':y3='H/2+${hh}':interpolation=linear:eval=frame`;
    };
    let fc = comp.map((_, k) => `[${k}:v]format=yuv420p,setsar=1,loop=loop=${frames(k) - 1}:size=1:start=0,setpts=N/${SLIDES_FPS}/TB${kbAt(k) ? kbf(frames(k)) : ''}[v${k}]`).join(';');
    let last = 'v0';
    if (n > 1 && trans > 0) {
      for (let k = 1; k < n; k++) {
        const o = k === n - 1 ? 'vout' : `x${k}`, t = types[k - 1];
        // kenburns: плавное растворение (fade); xfade=dissolve — точечный шум, «дёргает пиксели»;
        // «встык» внутри цепочки — fade длиной в один кадр (по таймингу то же, что резкая склейка)
        const name = t === 'kenburns' || t === 'none' ? 'fade' : t, d = t === 'none' ? 1 / SLIDES_FPS : circ(t) ? trans * 2 : trans;
        fc += `;[${last}][v${k}]xfade=transition=${name}:duration=${d.toFixed(3)}:offset=${(k * dur - head(k)).toFixed(3)}[${o}]`;
        last = o;
      }
    } else if (n > 1) {
      fc += ';' + comp.map((_, k) => `[v${k}]`).join('') + `concat=n=${n}:v=1:a=0[vout]`;
      last = 'vout';
    }
    if (job.audio) {
      const aEnd = Math.min(total, aDur || total), fd = Math.min(1, aEnd / 3), vol = (job.vol ?? 70) / 100;
      fc += `;[${n}:a]atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${vol.toFixed(2)},afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, aEnd - fd).toFixed(3)}:d=${fd.toFixed(3)}[aout]`;
    }
    args.push('-filter_complex', fc, '-map', `[${last}]`);
    if (job.audio) args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k');
    // veryfast: на CPU VPS x264 — самая дорогая часть (fast ≈0,2 с CPU на кадр 1080×1920); потолок битрейта —
    // dissolve даёт «шумные» кадры, без него файл раздувается до ~25 Мбит/с
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p', '-r', String(SLIDES_FPS),
      '-t', total.toFixed(3), '-movflags', '+faststart', tmpOut);
    const r = await ffRun(args, {
      // наезд считается покадрово (~5–7 кадров/с на VPS) — потолок от числа кадров
      timeout: kb ? Math.max(TIMEOUT.slides, Math.round(comp.reduce((a, _, k) => a + frames(k), 0) / 3 + 120) * 1000) : TIMEOUT.slides,
      onLine: (l) => {
        const m = /^out_time_us=(\d+)/.exec(l);
        if (m) job.progress = { percent: Math.min(99, 10 + Math.round((Number(m[1]) / 1e6 / total) * 89)), poll: null, stage: 'render' };
      },
    });
    let ok = false;
    try { ok = r.code === 0 && (await stat(tmpOut)).size > 0; } catch {}
    if (!ok) { fail('сборка видео не удалась'); job.log = r.err.slice(-1500) || null; return; }
    await rename(tmpOut, outFile);
    job.status = 'done';
    job.out = path.basename(outFile);
    job.log = null;
  } catch (e) {
    fail('сборка видео не удалась: ' + String(e?.message || e).split('\n')[0].slice(0, 200));
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    await unlink(tmpOut).catch(() => {});
    delete job.progress;
    job.finished_at = new Date().toISOString();
    await save();
  }
}

// Видео: длительность (видеопоток, иначе контейнер), размер с учётом поворота (телефонные mov), есть ли звук.
// null — не видео. Поворот ffmpeg применяет сам при декодировании, поэтому для формата берём повёрнутый размер.
function probeVideo(file) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,duration:stream_tags=rotate:stream_side_data=rotation:stream_disposition=attached_pic:format=duration', '-of', 'json', file],
      { timeout: 30_000 }, (err, out) => {
        try {
          const j = JSON.parse(String(out || '{}')), ss = j.streams || [];
          const v = ss.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
          if (err || !v || !(v.width > 0 && v.height > 0)) return resolve(null);
          const rot = Number(v.tags?.rotate ?? (v.side_data_list || []).find((d) => d.rotation != null)?.rotation ?? 0);
          const turned = Math.abs(rot) % 180 === 90;
          const dur = Number(v.duration) || Number(j.format?.duration) || 0;
          if (!(dur > 0.1)) return resolve(null);
          resolve({ dur: Math.round(dur * 1000) / 1000, w: turned ? v.height : v.width, h: turned ? v.width : v.height, audio: ss.some((s) => s.codec_type === 'audio') });
        } catch { resolve(null); }
      });
  });
}
// Маленький постер клипа (jpeg ≤240 px) data:-URL — превью в форме (CSP /ml не пускает blob:).
function posterOf(file, dur) {
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-v', 'error', '-ss', String(Math.min(0.5, dur / 2).toFixed(2)), '-i', file, '-frames:v', '1', '-vf', 'scale=240:240:force_original_aspect_ratio=decrease',
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '6', 'pipe:1'], { timeout: 30_000, encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 },
    (err, out) => resolve(!err && out?.length ? 'data:image/jpeg;base64,' + out.toString('base64') : null));
  });
}
// Формат «как у первого клипа»: его пропорции, длинная сторона ≤1920 и не больше 1920×1080 по площади.
function editAutoSize(i) {
  const s = Math.min(1, 1920 / Math.max(i.w, i.h), Math.sqrt((1920 * 1080) / (i.w * i.h)));
  return [even(i.w * s), even(i.h * s)];
}
// Склейка одним проходом ffmpeg:
// 1) каждый клип: 30 fps, ровно своей длины (короткий видеопоток добивается последним кадром), вписан в формат
//    на размытый фон (если пропорции совпадают — просто масштаб); звук 48 кГц стерео, нет звука — тишина;
// 2) встык (concat) или цепочкой xfade+acrossfade: клип k начинается в Σd(<k) − k·trans, итог Σd − (n−1)·trans;
// 3) родной звук × vnat; музыка — с начала, по длине видео, × vol, затухание в конце; amix без нормализации.
async function runEdit(job, outFile) {
  const clips = job.clips || [], n = clips.length;
  const tmpOut = path.join(path.dirname(outFile), `.${job.id}.tmp.mp4`);
  const fail = (msg) => { job.status = 'error'; job.error = msg; };
  try {
    job.progress = { percent: 0, poll: null, stage: 'render' };
    const inf = [];
    for (let k = 0; k < n; k++) {
      const i = job.clipInfo?.[k]?.dur ? job.clipInfo[k] : await probeVideo(clips[k]);
      if (!i) { fail(`клип ${k + 1}: файл не распознан как видео`); return; }
      inf.push(i);
    }
    // Формат задан явно — не крупнее самого крупного клипа: растягивать 720p до 1080×1920 = те же детали,
    // но в ~2 раза дольше сборка (сервер кодирует 1080×1920 примерно 8 кадров/с).
    let [W, H] = SLIDES_SIZE[job.aspect] || editAutoSize(inf[0]);
    if (SLIDES_SIZE[job.aspect]) {
      const k = Math.min(1, Math.max(...inf.map((i) => Math.max(i.w, i.h))) / Math.max(W, H));
      if (k < 1) [W, H] = [even(W * Math.max(k, 0.5)), even(H * Math.max(k, 0.5))];
    }
    const durs = inf.map((i) => i.dur);
    const trans = job.ttype === 'none' || n < 2 ? 0 : Math.min(job.trans, Math.min(...durs) / 2);
    const total = durs.reduce((a, b) => a + b, 0) - (n - 1) * trans;
    let aDur = null;
    if (job.audio) {
      aDur = await audioDuration(job.audio);
      if (aDur == null) { fail('музыка: файл не распознан как аудио (mp3, m4a, wav, ogg)'); return; }
    }
    const args = ['-v', 'error', '-y', '-nostats', '-progress', 'pipe:1'];
    clips.forEach((f) => args.push('-i', f));
    if (job.audio) args.push('-i', job.audio);
    const bw = even(W / 8), bh = even(H / 8), AF = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
    const fc = [];
    for (let k = 0; k < n; k++) {
      const d = durs[k].toFixed(3);
      const fit = Math.abs(inf[k].w / inf[k].h - W / H) < 0.01
        ? `scale=${W}:${H}`
        : `split[a${k}][b${k}];[a${k}]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},gblur=sigma=5,scale=${W}:${H},eq=brightness=-0.07[g${k}];`
          + `[b${k}]scale=${W}:${H}:force_original_aspect_ratio=decrease[f${k}];[g${k}][f${k}]overlay=(W-w)/2:(H-h)/2`;
      fc.push(`[${k}:v]fps=${SLIDES_FPS},tpad=stop_mode=clone:stop_duration=2,trim=duration=${d},setpts=PTS-STARTPTS,${fit},setsar=1,format=yuv420p[v${k}]`);
      fc.push(inf[k].audio
        ? `[${k}:a]aresample=48000,${AF},apad,atrim=duration=${d},asetpts=PTS-STARTPTS[a${k}]`
        : `anullsrc=r=48000:cl=stereo,atrim=duration=${d},${AF}[a${k}]`);
    }
    let lv = 'v0', la = 'a0';
    if (n > 1 && trans > 0) {
      let off = 0;
      for (let k = 1; k < n; k++) {
        off += durs[k - 1] - trans;
        fc.push(`[${lv}][v${k}]xfade=transition=${job.ttype}:duration=${trans.toFixed(3)}:offset=${off.toFixed(3)}[xv${k}]`);
        fc.push(`[${la}][a${k}]acrossfade=d=${trans.toFixed(3)}[xa${k}]`);
        lv = `xv${k}`; la = `xa${k}`;
      }
    } else if (n > 1) {
      fc.push(clips.map((_, k) => `[v${k}][a${k}]`).join('') + `concat=n=${n}:v=1:a=1[cv][ca]`);
      lv = 'cv'; la = 'ca';
    }
    const vnat = (job.vnat ?? (job.audio ? 20 : 100)) / 100;
    if (job.audio) {
      const aEnd = Math.min(total, aDur || total), fd = Math.min(1, aEnd / 3), vol = (job.vol ?? 70) / 100;
      fc.push(`[${la}]volume=${vnat.toFixed(2)}[nat]`);
      fc.push(`[${n}:a]atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,${AF},volume=${vol.toFixed(2)},afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, aEnd - fd).toFixed(3)}:d=${fd.toFixed(3)}[mus]`);
      fc.push('[nat][mus]amix=inputs=2:duration=first:normalize=0[aout]');
    } else fc.push(`[${la}]volume=${vnat.toFixed(2)}[aout]`);
    args.push('-filter_complex', fc.join(';'), '-map', `[${lv}]`, '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p', '-r', String(SLIDES_FPS),
      '-t', total.toFixed(3), '-movflags', '+faststart', tmpOut);
    const r = await ffRun(args, {
      timeout: Math.min(TIMEOUT.edit, Math.round(total * 12 + 300) * 1000),
      onLine: (l) => {
        const m = /^out_time_us=(\d+)/.exec(l);
        if (m) job.progress = { percent: Math.min(99, Math.round((Number(m[1]) / 1e6 / total) * 99)), poll: null, stage: 'render' };
      },
    });
    let ok = false;
    try { ok = r.code === 0 && (await stat(tmpOut)).size > 0; } catch {}
    if (!ok) { fail(/превышено время/.test(r.err) ? 'склейка не уложилась по времени — сократите ролик' : 'склейка видео не удалась'); job.log = r.err.slice(-1500) || null; return; }
    await rename(tmpOut, outFile);
    job.status = 'done';
    job.out = path.basename(outFile);
    job.total = Math.round(total * 10) / 10;
    job.size = [W, H];
    job.log = null;
  } catch (e) {
    fail('склейка видео не удалась: ' + String(e?.message || e).split('\n')[0].slice(0, 200));
  } finally {
    await unlink(tmpOut).catch(() => {});
    delete job.progress;
    job.finished_at = new Date().toISOString();
    await save();
  }
}

async function runJob(job) {
  job.status = 'running';
  if (!(job.mode === 'auto' && job.started_at)) job.started_at = new Date().toISOString(); // auto идёт шагами — время первого
  await save();
  const outExt = job.mode === 't2v' || job.mode === 'i2v' || job.mode === 'slides' || job.mode === 'edit' || job.mode === 'auto' ? 'mp4' : 'jpg';
  const out = outDir(job.who);
  const outFile = path.join(out, `${job.id}.${outExt}`);
  await mkdir(out, { recursive: true });
  delete job.note;
  if (job.mode === 'slides') return runSlides(job, outFile);
  if (job.mode === 'edit') return runEdit(job, outFile);
  if (job.mode === 'auto') return runAuto(job, outFile);
  const engine = engineOfJob(job);
  if (engine === 'muselab-1312') {
    let has = false;
    try { has = (await stat(MUSELAB1312_BIN)).isFile(); } catch {}
    if (!has) {
      job.status = 'error';
      job.error = 'muselab-1312 пока не установлен на сервере';
      job.finished_at = new Date().toISOString();
      await save();
      return;
    }
    return runMuselab1312(job, outFile);
  }
  if (job.mode === 'i2i' && engine === 'muselab' && job.image) {
    let has = false;
    try { has = (await stat(MUSELAB_BIN)).isFile(); } catch {}
    if (has) return runMuselab(job, outFile); // нет бинаря muselab — старый путь через aigen
  }
  const HOME_DIR = laneEnv(laneOf(job)).home;
  await mkdir(HOME_DIR, { recursive: true });
  try {
    await stat(AIGEN_BIN);
  } catch {
    job.status = 'error';
    job.error = 'aigen пока не установлен для этой вкладки (ждём отдельную копию бинаря)';
    job.finished_at = new Date().toISOString();
    await save();
    return;
  }
  // i2v: провайдеру уходит не исходник, а подготовленная копия под формат (см. prepI2v).
  // Не вышло подготовить — НЕ отправляем как есть (вышло бы снова сплющенное видео), а честная ошибка.
  let i2vIn = null, i2vBox = null;
  if (job.mode === 'i2v' && job.image) {
    if (!I2V_ASPECT.includes(job.aspect)) job.aspect = '9:16'; // старые задачи без формата («Повторить»)
    i2vIn = path.join(path.dirname(job.image), `${job.id}.i2v.jpg`);
    try {
      i2vBox = await prepI2v(job.image, i2vIn, job.aspect);
    } catch (e) {
      try { await unlink(i2vIn); } catch {}
      job.status = 'error';
      job.error = 'не удалось подготовить фото под формат: ' + String(e?.message || e).split('\n')[0].slice(0, 200);
      delete job.progress;
      job.finished_at = new Date().toISOString();
      await save();
      return;
    }
  }
  // i2i: не-квадратное фото уходит копией с полями до квадрата (см. prepI2i). Не вышло подготовить —
  // шлём исходник как раньше (результат будет растянут, но будет), причину пишем в лог.
  let i2iIn = null, i2iBox = null, i2iNote = '';
  if (job.mode === 'i2i' && job.image) {
    i2iIn = path.join(path.dirname(job.image), `${job.id}.i2i.jpg`);
    try {
      i2iBox = await prepI2i(job.image, i2iIn);
    } catch (e) {
      i2iNote = '\nprepI2i: ' + String(e?.message || e).split('\n')[0];
    }
    if (!i2iBox) { try { await unlink(i2iIn); } catch {} i2iIn = null; }
  }
  const exec = async () => {
    job.progress = { percent: null, poll: null, stage: 'select' };
    return runAigen(job, buildArgs(job, outFile, i2vIn || i2iIn || job.image), {
      timeout: TIMEOUT[job.mode] || 120_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, HOME: HOME_DIR, XDG_CACHE_HOME: path.join(HOME_DIR, '.cache') },
    });
  };
  const fileExists = async () => { try { return (await stat(outFile)).size > 0; } catch { return false; } };
  let run = await exec();
  let fileOk = await fileExists();
  // Запасной провайдер (bing) временами отвечает без картинки: движок выходит с кодом 0, а файла
  // нет. Повтор того же вызова обычно проходит — делаем ровно один автоповтор. Таймауты и
  // падения процесса (run.err) не повторяем: это долго и повтор вряд ли поможет.
  if (!run.err && !fileOk) {
    job.retried = true;
    run = await exec();
    fileOk = await fileExists();
  }
  // Хвост вывода движка — только для диагностики, наружу (pub) не отдаётся.
  job.log = ((String(run.stdout || '') + '\n' + String(run.stderr || '')).trim() + i2iNote).slice(-2000) || null;
  // Бинарь aigen может завершиться с кодом 0, но НЕ создать файл (напр. i2i: провайдер вернул
  // 404/file:null в JSON на stdout). Поэтому НЕ доверяем одному exit-коду: метим done только
  // если файл результата реально создан и непустой; иначе — error с внятной причиной.
  const jsonFail = parseAigenFailure(run.stdout);
  if (run.err) {
    job.status = 'error';
    job.error = String(run.stderr || run.err.message || run.err).trim().split('\n').pop().slice(0, 300) || 'ошибка генерации';
  } else if (jsonFail) {
    job.status = 'error';
    job.error = jsonFail.slice(0, 300);
  } else if (!fileOk) {
    job.status = 'error';
    job.error = 'движок завершился без ошибки, но файл результата не создан';
  } else {
    // i2v не-9:16: режем видео обратно в формат. Не вышло — оставляем как есть (9:16 с
    // дорисованными полями — это всё же целый кадр без искажений), причину пишем в лог.
    if (i2vBox && !(i2vBox.w === I2V_W && i2vBox.h === I2V_H)) {
      job.progress = { percent: null, poll: null, stage: 'finishing' };
      try { await finishI2v(outFile, i2vBox); }
      catch (e) { job.log = ((job.log || '') + '\nfinishI2v: ' + String(e?.message || e).split('\n')[0]).slice(-2000); }
    }
    if (i2iBox) {
      try { await finishI2i(outFile, i2iBox); }
      catch (e) { job.log = ((job.log || '') + '\nfinishI2i: ' + String(e?.message || e).split('\n')[0]).slice(-2000); }
    }
    job.status = 'done';
    job.out = path.basename(outFile);
  }
  if (i2vIn) { try { await unlink(i2vIn); } catch {} }
  if (i2iIn) { try { await unlink(i2iIn); } catch {} }
  delete job.progress;
  job.finished_at = new Date().toISOString();
  if (job.cont?.file) await spliceCont(job).catch((e) => { job.cont.error = String(e?.message || e).split('\n')[0].slice(0, 200); });
  await save();
}
// Авто-склейка «продолжение» (владелец через координатора, 10.12): видео B снято «В форму» с предпоследнего кадра
// ролика A (кадр n). Когда B готов — новая задача-склейка: A до кадра n (сам кадр n не берём — им начинается B)
// + B целиком, формат как у A, встык. A и B остаются. Копия A — жёсткая ссылка, сделанная при постановке B
// (A могли удалить, пока B создавался). Не вышло — B остаётся готовым, причина в job.cont.error.
// Отметки времени всех кадров ролика (от первого кадра).
function frameTimes(file) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', file],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
        const t = String(out || '').split('\n').map((l) => parseFloat(l)).filter((x) => Number.isFinite(x));
        if (err || !t.length) reject(err || new Error('в ролике нет кадров')); else resolve(t.map((x) => x - t[0]));
      });
  });
}
// Общая часть цепочек (A+B и «Авто видео»): клип, за которым идёт продолжение с его кадра n, берётся
// до кадра n (сам кадр n не берём — им начинается следующий). n по умолчанию — предпоследний кадр.
// Возвращает clipInfo для runEdit: { ...probeVideo, dur: cut, cut: n }.
async function chainCut(file, n) {
  const info = await probeVideo(file);
  if (!info) throw new Error('видео для склейки не читается');
  const t = await frameTimes(file);
  if (n == null) n = t.length - 2;
  if (!(n >= 1 && n < t.length)) throw new Error(`в ролике нет кадра ${n}`);
  const cut = Math.round(t[n] * 1000) / 1000;
  if (!(cut > 0.05)) throw new Error('в видео нет кадров до точки продолжения');
  return { ...info, dur: cut, cut: n };
}
async function spliceCont(b) {
  const aFile = b.cont.file;
  try {
    if (b.status !== 'done' || !b.out) return;
    const up = uploadsDir(b.who), bFile = path.join(outDir(b.who), b.out);
    const ia = await chainCut(aFile, b.cont.n), ib = await probeVideo(bFile);
    if (!ib) throw new Error('видео для склейки не читается');
    const cut = ia.dur, total = cut + ib.dur;
    if (total > EDIT_MAX_TOTAL + 0.5) throw new Error(`итог ${fmtSec(total)} — больше ${fmtSec(EDIT_MAX_TOTAL)}`);
    const id = crypto.randomBytes(5).toString('hex');
    const clips = [path.join(up, `${id}.c01.mp4`), path.join(up, `${id}.c02.mp4`)];
    await linkOrCopy(aFile, clips[0]);
    try { await linkOrCopy(bFile, clips[1]); } catch (e) { await unlink(clips[0]).catch(() => {}); throw e; }
    const job = {
      id, mode: 'edit', prompt: `Склейка-продолжение: #${b.cont.job} до кадра ${b.cont.n} + #${b.id}`, image: null,
      model: null, quality: null, aspect: 'auto', negative: null, seed: null,
      clips, clipInfo: [{ ...ia, from: b.cont.job }, { ...ib, from: b.id }], clipTotal: Math.round(total * 10) / 10,
      audio: null, trans: 0, ttype: 'none', vol: 70, vnat: 100, splice: { a: b.cont.job, n: b.cont.n, b: b.id },
      status: 'queued', out: null, error: null, created_at: new Date().toISOString(), who: b.who, lane: laneOf(b),
    };
    jobs.push(job);
    qpush(id); // runJob B ещё «running» — tick возьмёт склейку следом
    b.cont.splice = id;
  } finally {
    await unlink(aFile).catch(() => {});
    delete b.cont.file;
  }
}

// ---- «Авто видео» (владелец через координатора, 10.12; план status/shots/auto-video/PLAN.md) ----
// Фото + описание + длительность → N = ceil(dur/4) сцен по 4 с. Заказ идёт шагами через общую очередь
// (между шагами успевают задачи других), состояние в job.auto, после рестарта — с той же стадии:
//   story — ждём раскадровку scenes[N] (форма или агент); start — кадр 1 через i2i muselab;
//   clip k — i2v со старта k, предпоследний кадр клипа → старт k+1; final — склейка (runEdit):
//   клипы 1…N−1 до предпоследнего кадра (chainCut), последний целиком, итог не длиннее dur.
// Шаг упал — заказ стоит (error + auto.failed), «Повторить шаг» продолжает с него. Исходное фото вместо
// кадра muselab НЕ подставляем (правило владельца: «вживление, не вклейка»).
const AUTO_ASPECT = ['9:16', '1:1', '4:5', '16:9'];
const AUTO_SEC = 4, AUTO_MIN = 15, AUTO_MAX = 55, AUTO_DESC = 4000, AUTO_SCENE = 1000;
const autoN = (dur) => Math.ceil(dur / AUTO_SEC);
const pad2 = (k) => String(k).padStart(2, '0');
// «Авто видео» спит, пока нет файла-флага (включается/выключается без рестарта)
const autoOn = () => existsSync(path.join(ML_CONTENT_DIR, 'auto-on'));
const autoActive = (j) => j.mode === 'auto' && ['queued', 'running', 'waiting'].includes(j.status);
function autoScenes(list, n) {
  if (!Array.isArray(list) || list.length !== n) return { error: `раскадровка: нужно ровно ${n} сцен` };
  const scenes = list.map((s) => String(s ?? '').trim());
  if (scenes.some((s) => !s)) return { error: 'раскадровка: пустая сцена' };
  if (scenes.some((s) => s.length > AUTO_SCENE)) return { error: `раскадровка: сцена длиннее ${AUTO_SCENE} символов` };
  return { scenes };
}
// Подзадача шага (i2i/i2v) — обычная запись задачи, но не в jobs: её результат забираем в файлы заказа.
// Прогресс подзадачи раз в секунду переносится в заказ с подписью шага.
async function autoSub(job, sub, step, run) {
  const t = setInterval(() => { job.progress = { ...(sub.progress || { percent: null, poll: null, stage: 'generating' }), step }; }, 1000);
  job.progress = { percent: null, poll: null, stage: 'select', step };
  try { await run(); } finally { clearInterval(t); }
}
async function runAuto(job, outFile) {
  const a = job.auto, up = uploadsDir(job.who), out = outDir(job.who);
  const stop = async (msg) => {
    job.status = 'error'; job.error = String(msg).split('\n')[0].slice(0, 300); a.failed = a.stage;
    delete job.progress; job.finished_at = new Date().toISOString(); await save();
  };
  if (a.cancel) return stop('отменено');
  delete a.failed;
  await mkdir(up, { recursive: true });
  try {
    if (a.stage === 'story') {
      if (!a.scenes) { job.status = 'waiting'; delete job.progress; await save(); return; } // ждём раскадровку
      a.stage = 'start';
    }
    if (a.stage === 'start') {
      const has = await stat(MUSELAB_BIN).then((s) => s.isFile(), () => false);
      if (!has) return stop('кадр 1: muselab не установлен');
      const sub = { id: `${job.id}f01`, mode: 'i2i', prompt: a.scenes[0], image: job.image, who: job.who, lane: laneOf(job) };
      const tmp = path.join(out, `${sub.id}.jpg`);
      await autoSub(job, sub, `кадр 1/${a.n}`, () => runMuselab(sub, tmp));
      if (sub.status !== 'done' || sub.note) { // note = muselab не ответил и подставил исходник — не берём
        await unlink(tmp).catch(() => {});
        return stop('кадр 1 (muselab) не получен: ' + String(sub.error || sub.note || 'нет файла').replace(/ — в результате.*$/, ''));
      }
      const f = path.join(up, `${job.id}.f01.jpg`);
      await rename(tmp, f);
      a.starts = [f]; a.clips = []; a.k = 1; a.stage = 'clip';
    } else if (a.stage === 'clip') {
      const k = a.k;
      const sub = { id: `${job.id}k${pad2(k)}`, mode: 'i2v', prompt: a.scenes[k - 1], image: a.starts[k - 1], aspect: job.aspect, who: job.who, lane: laneOf(job) };
      await autoSub(job, sub, `сцена ${k}/${a.n}`, () => runJob(sub));
      if (sub.status !== 'done' || !sub.out) return stop(`сцена ${k}: ${sub.error || 'видео не получено'}`);
      const c = path.join(up, `${job.id}.k${pad2(k)}.mp4`);
      await rename(path.join(out, sub.out), c);
      a.clips[k - 1] = c;
      job.clips = a.clips.slice(); // промежуточные клипы видны в заказе (?c=k) и уходят «В редактор»
      if (k < a.n) {
        const f = path.join(up, `${job.id}.f${pad2(k + 1)}.jpg`);
        job.progress = { percent: null, poll: null, stage: 'finishing', step: `сцена ${k}/${a.n}` };
        await prelastFrame(c, f);
        a.starts[k] = f; a.k = k + 1;
      } else a.stage = 'final';
    } else if (a.stage === 'final') {
      const info = [];
      let rest = a.dur;
      for (const [k, c] of a.clips.entries()) {
        const i = k < a.clips.length - 1 ? await chainCut(c) : await probeVideo(c);
        if (!i) return stop(`сцена ${k + 1}: видео не читается`);
        const d = Math.round(Math.min(i.dur, rest) * 1000) / 1000;
        if (d < 0.3) break; // целевая длина уже набрана
        info.push({ ...i, dur: d, scene: k + 1 });
        rest -= d;
      }
      Object.assign(job, { clips: a.clips.slice(0, info.length), clipInfo: info, clipTotal: Math.round((a.dur - rest) * 10) / 10,
        trans: 0, ttype: 'none', vnat: job.audio ? 0 : 100 });
      await runEdit(job, outFile); // сам ставит done/error и сохраняет
      job.clips = a.clips.slice(); // в заказе — все клипы, как сняты
      if (job.status === 'error') a.failed = 'final'; else a.stage = 'done';
      await save();
      return;
    }
  } catch (e) {
    return stop(`${{ story: 'раскадровка', start: 'кадр 1', clip: `сцена ${a.k}`, final: 'склейка' }[a.stage] || a.stage}: ` + String(e?.message || e));
  }
  if (a.cancel) return stop('отменено');
  job.status = 'queued'; delete job.progress; // следующий шаг — в конец очереди своей полосы
  await save();
  qpush(job.id);
}
function validateAuto(body) {
  const prompt = String(body?.prompt || '').trim();
  if (!prompt) return { error: 'нужно описание ролика' };
  if (prompt.length > AUTO_DESC) return { error: `описание: не больше ${AUTO_DESC} символов` };
  const dur = Number(body?.dur ?? AUTO_MIN);
  if (!Number.isInteger(dur) || dur < AUTO_MIN || dur > AUTO_MAX) return { error: `длительность: целое число от ${AUTO_MIN} до ${AUTO_MAX} секунд` };
  const n = autoN(dur);
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/=]+)$/.exec(String(body?.image || ''));
  if (!m) return { error: 'нужно фото товара (jpeg/png/webp)' };
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_IMAGE) return { error: 'изображение пустое или больше 12 МБ' };
  const aspect = String(body?.aspect || '9:16');
  if (!AUTO_ASPECT.includes(aspect)) return { error: 'неверный формат' };
  let scenes = null;
  if (body?.scenes != null) { const s = autoScenes(body.scenes, n); if (s.error) return s; scenes = s.scenes; }
  let audio = null;
  if (body?.audio) {
    audio = String(body.audio);
    if (!UPLOAD_RE.test(audio) || IMG_EXTS.has(audio.split('.').pop())) return { error: 'музыка не загружена — добавьте заново' };
  }
  const vol = numIn(body?.vol, 70, 0, 100);
  if (vol == null) return { error: 'громкость музыки: от 0 до 100 %' };
  return { job: { mode: 'auto', prompt, imageBuf: buf, imageExt: IMAGE_EXT[m[1]], aspect, audioUpload: audio, vol: Math.round(vol), autoIn: { dur, n, scenes } } };
}
const autoNew = ({ dur, n, scenes }) => ({ dur, n, scenes, stage: scenes ? 'start' : 'story', k: 0, starts: [], clips: [] });

function validate(body) {
  const mode = String(body?.mode || '');
  if (!MODES.includes(mode)) return { error: 'неизвестный режим' };
  if (mode === 'auto') return validateAuto(body);
  const prompt = String(body?.prompt || '').trim().slice(0, 2000);
  if (mode === 'slides') return validateSlides(body, prompt);
  if (mode === 'edit') return validateEdit(body, prompt);
  if (!prompt) return { error: 'нужен промпт' };
  const out = { mode, prompt };
  // Выбор движка (владелец 14.12): только из списка режима, пусто = первый (текущее поведение).
  if (ENGINES[mode]) {
    const eng = String(body?.engine || '');
    if (eng && !ENGINES[mode].includes(eng)) return { error: 'неверный движок' };
    out.engine = eng || ENGINES[mode][0];
  }
  const needsImage = mode === 'i2i' || mode === 'i2v';
  if (needsImage) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/=]+)$/.exec(String(body?.image || ''));
    if (!m) return { error: 'нужно изображение (jpeg/png/webp)' };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > MAX_IMAGE) return { error: 'изображение пустое или больше 12 МБ' };
    out.imageBuf = buf; out.imageExt = IMAGE_EXT[m[1]];
  }
  // i2i muselab-1312: вторая фото (реф) — необязательная, тот же формат/лимит, что исходник.
  if (mode === 'i2i' && body?.image2) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/=]+)$/.exec(String(body.image2 || ''));
    if (!m) return { error: 'вторая фото (реф): нужен jpeg/png/webp' };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > MAX_IMAGE) return { error: 'вторая фото (реф): пустая или больше 12 МБ' };
    out.image2Buf = buf; out.image2Ext = IMAGE_EXT[m[1]];
  }
  if (mode === 't2i') {
    out.model = String(body?.model || '').trim().slice(0, 100) || null;
    const quality = String(body?.quality || '');
    if (quality && !QUALITY.includes(quality)) return { error: 'неверное качество' };
    out.quality = quality || null;
    out.negative = String(body?.negative || '').trim().slice(0, 500) || null;
    if (body?.seed != null && body.seed !== '') {
      const seed = Number(body.seed);
      if (!Number.isInteger(seed)) return { error: 'seed: целое число' };
      out.seed = seed;
    }
  }
  if (mode === 't2i' || mode === 't2v') {
    const aspect = String(body?.aspect || '');
    if (aspect && !ASPECT.includes(aspect)) return { error: 'неверные пропорции' };
    out.aspect = aspect || null;
  }
  if (mode === 'i2v') {
    const aspect = String(body?.aspect || '9:16');
    if (!I2V_ASPECT.includes(aspect)) return { error: 'неверные пропорции' };
    out.aspect = aspect;
    // muselab-1312 i2v: длительность 8–15 с (дефолт 10 — как в примерах инструкции).
    if (out.engine === 'muselab-1312') {
      const d = body?.duration == null || body.duration === '' ? 10 : Number(body.duration);
      if (!Number.isInteger(d) || d < 8 || d > 15) return { error: 'длительность: от 8 до 15 секунд' };
      out.duration = d;
    }
  }
  return { job: out };
}
// Слайд-шоу: метки загрузок по порядку, показ кадра 1–10 с, переход 0–2 с (не длиннее половины показа),
// формат из SLIDES_SIZE. Описание необязательно — без него подпись собирается из параметров.
const numIn = (v, def, lo, hi) => { const x = v == null || v === '' ? def : Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? Math.round(x * 10) / 10 : null; };
function validateSlides(body, prompt) {
  const list = Array.isArray(body?.slides) ? body.slides.map(String) : [];
  if (!list.length) return { error: 'добавьте хотя бы одну картинку' };
  if (list.length > SLIDES_MAX) return { error: `не больше ${SLIDES_MAX} картинок` };
  for (const u of list) if (!UPLOAD_RE.test(u) || !IMG_EXTS.has(u.split('.').pop())) return { error: 'картинка не загружена — добавьте заново' };
  if (new Set(list).size !== list.length) return { error: 'одна и та же загрузка дважды' };
  const dur = numIn(body?.dur, 3, 1, 10);
  if (dur == null) return { error: 'показ кадра: от 1 до 10 секунд' };
  const ttype = String(body?.ttype || 'fade');
  if (!SLIDES_TRANS.includes(ttype)) return { error: 'неизвестный переход' };
  // свои переходы на сменах: ttypes[k] — смена k→k+1, пусто/null = общий
  const raw = body?.ttypes == null ? [] : body.ttypes;
  if (!Array.isArray(raw) || raw.length > Math.max(0, list.length - 1)) return { error: 'переходы: по одному на смену кадров' };
  const own = raw.map((t) => (t == null || t === '' ? null : String(t)));
  if (own.some((t) => t && !SLIDES_TRANS.includes(t))) return { error: 'неизвестный переход' };
  const ttypes = own.some(Boolean) ? Array.from({ length: list.length - 1 }, (_, k) => own[k] || null) : null;
  const eff = ttypes ? ttypes.map((t) => t || ttype) : [ttype];
  let trans = eff.every((t) => t === 'none') ? 0 : numIn(body?.trans, 0.5, 0, 2);
  if (trans == null) return { error: 'переход: от 0 до 2 секунд' };
  trans = Math.min(trans, dur / 2);
  const aspect = String(body?.aspect || '9:16');
  if (!SLIDES_SIZE[aspect]) return { error: 'неверный формат' };
  // громкость музыки 0–100 % (владелец: ползунок, по умолчанию 70)
  const vol = numIn(body?.vol, 70, 0, 100);
  if (vol == null) return { error: 'громкость музыки: от 0 до 100 %' };
  let audio = null;
  if (body?.audio) {
    audio = String(body.audio);
    if (!UPLOAD_RE.test(audio) || IMG_EXTS.has(audio.split('.').pop())) return { error: 'музыка не загружена — добавьте заново' };
  }
  const tname = (t) => (t === 'kenburns' ? 'наезд и растворение' : t);
  const ttl = !trans ? 'без переходов' : ttypes ? `переходы: ${eff.map(tname).join(', ')}, ${trans} с` : `переход ${tname(ttype)} ${trans} с`;
  const title = prompt || `Слайд-шоу: ${list.length} кадр. × ${dur} с, ${ttl}${audio ? ', с музыкой' : ''}`;
  return { job: { mode: 'slides', prompt: title, uploads: list, audioUpload: audio, dur, trans, ttype, ttypes, aspect, vol: Math.round(vol) } };
}

// Видеоредактор: клипы по порядку — {job:id} (своё готовое видео из Истории) или {u:метка} (загрузка с устройства).
// Одно и то же видео из Истории можно поставить дважды; одну загрузку — нет (она переименовывается в файл задачи).
// Переход по умолчанию — встык. Громкость родного звука по умолчанию 20 % с музыкой и 100 % без неё.
function validateEdit(body, prompt) {
  const list = Array.isArray(body?.clips) ? body.clips : [];
  if (!list.length) return { error: 'добавьте хотя бы одно видео' };
  if (list.length > EDIT_MAX) return { error: `не больше ${EDIT_MAX} видео` };
  const clips = [];
  for (const c of list) {
    const job = String(c?.job || ''), u = String(c?.u || '');
    if (job && /^[a-z0-9]{1,24}$/.test(job)) clips.push({ job });
    else if (u && UPLOAD_RE.test(u) && VID_EXTS.has(u.split('.').pop())) clips.push({ u });
    else return { error: 'видео не загружено — добавьте заново' };
  }
  const ups = clips.filter((c) => c.u).map((c) => c.u);
  if (new Set(ups).size !== ups.length) return { error: 'одна и та же загрузка дважды' };
  const ttype = String(body?.ttype || 'none');
  if (!EDIT_TRANS.includes(ttype)) return { error: 'неизвестный переход' };
  const trans = ttype === 'none' ? 0 : numIn(body?.trans, 0.5, 0, 2);
  if (trans == null) return { error: 'переход: от 0 до 2 секунд' };
  const aspect = String(body?.aspect || 'auto');
  if (aspect !== 'auto' && !SLIDES_SIZE[aspect]) return { error: 'неверный формат' };
  let audio = null;
  if (body?.audio) {
    audio = String(body.audio);
    if (!UPLOAD_RE.test(audio) || IMG_EXTS.has(audio.split('.').pop())) return { error: 'музыка не загружена — добавьте заново' };
    if (ups.includes(audio)) return { error: 'одна и та же загрузка дважды' };
  }
  const vol = numIn(body?.vol, 70, 0, 100);
  if (vol == null) return { error: 'громкость музыки: от 0 до 100 %' };
  const vnat = numIn(body?.vnat, audio ? 20 : 100, 0, 100);
  if (vnat == null) return { error: 'громкость звука видео: от 0 до 100 %' };
  return { job: { mode: 'edit', prompt, clips, audioUpload: audio, ttype, trans, aspect, vol: Math.round(vol), vnat: Math.round(vnat) } };
}

// Для галереи студии: параметры задачи (кнопка «Повторить»), ссылка на исходник i2i/i2v и на результат.
function pub(j) {
  return {
    id: j.id, mode: j.mode, prompt: j.prompt, status: j.status, error: j.error, note: j.note || null,
    created_at: j.created_at, started_at: j.started_at || null, finished_at: j.finished_at || null,
    has_image: !!j.image, input: j.image ? `/api/ml/content/input/${j.id}` : null,
    ref: j.image2 ? `/api/ml/content/input/${j.id}?r=1` : null,
    result: j.status === 'done' ? `/api/ml/content/result/${j.id}` : null,
    params: { model: j.model ?? null, quality: j.quality ?? null, aspect: j.aspect ?? null, negative: j.negative ?? null, seed: j.seed ?? null, engine: j.engine ?? null, duration: j.duration ?? null, has_ref: !!j.image2,
      ...(j.mode === 'slides' ? { dur: j.dur, trans: j.trans, ttype: j.ttype, ttypes: j.ttypes || null, vol: j.vol ?? 70, count: (j.slides || []).length } : {}),
      ...(j.mode === 'edit' ? { trans: j.trans, ttype: j.ttype, vol: j.vol ?? 70, vnat: j.vnat ?? (j.audio ? 20 : 100), count: (j.clips || []).length,
        total: j.total ?? j.clipTotal ?? null, size: j.size || null } : {}) },
    // слайд-шоу: ссылки на все кадры и музыку — для «В форму» (кадры и порядок подставляются обратно)
    slides: j.slides ? j.slides.map((_, k) => `/api/ml/content/input/${j.id}?n=${k}`) : null,
    audio: j.audio ? `/api/ml/content/input/${j.id}?a=1` : null,
    // видеоредактор: клипы по порядку (ссылки + длительность/размер/звук) — для «В форму» в редактор
    clips: j.clips ? j.clips.map((_, k) => ({ url: `/api/ml/content/input/${j.id}?c=${k}`, ...(j.clipInfo?.[k] || {}) })) : null,
    repeat_of: j.repeat_of || null,
    splice: j.splice || null,
    // «Авто видео»: стадия, раскадровка, стартовые кадры (?f=k) — клипы сцен в clips (?c=k)
    auto: j.auto ? { dur: j.auto.dur, n: j.auto.n, stage: j.auto.stage, k: j.auto.k, failed: j.auto.failed || null, scenes: j.auto.scenes || null,
      starts: (j.auto.starts || []).map((_, k) => `/api/ml/content/input/${j.id}?f=${k}`), cancel: !!j.auto.cancel } : null,
    progress: j.status === 'running' ? (j.progress || null) : null,
  };
}
// «В форму» для видео (владелец через координатора, 10.12): старт-кадр = ПРЕДПОСЛЕДНИЙ кадр ролика в полном
// разрешении — последний часто со смазом/морфингом. Кадры считаем ffprobe -count_frames, берём n=N-2;
// в ролике из 1 кадра — он сам. Во временный файл в папке out, сразу удаляем после отдачи.
function countFrames(file) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file],
      { timeout: 60_000 }, (err, out) => {
        const n = parseInt(String(out || '').trim(), 10);
        if (err || !(n > 0)) reject(err || new Error('кадры не посчитаны')); else resolve(n);
      });
  });
}
async function prelastFrame(file, dst) {
  const n = await countFrames(file);
  const idx = n >= 2 ? n - 2 : 0;
  await new Promise((ok, fail) => execFile('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', `select=eq(n\\,${idx})`, '-vsync', '0', '-frames:v', '1', '-q:v', '2', dst],
    { timeout: 60_000 }, (err) => (err ? fail(err) : ok())));
  const st = await stat(dst);
  if (!st.size) throw new Error('кадр пустой');
  return { n, idx };
}
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac' };
// Файлы задачи в папке uploads: исходник, кадры слайд-шоу, музыка — только свои и только с префиксом id.
function jobUploads(job, up) {
  return [job.image, job.image2, ...(job.slides || []), ...(job.clips || []), job.audio, job.cont?.file, ...(job.auto?.starts || []), ...(job.auto?.clips || [])]
    .filter((f, i, a) => f && a.indexOf(f) === i && path.dirname(f) === up && path.basename(f).startsWith(job.id + '.'));
}
// Отдача потоком (видео до 100 МБ не читаем в память) и с одним диапазоном Range — <video> перематывает
// и для превью (preload=metadata) берёт только начало файла.
async function sendFile(res, file, name, download, req) {
  const st = await stat(file);
  if (!st.isFile()) throw new Error('не файл');
  const mime = MIME[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';
  const head = { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`, 'Accept-Ranges': 'bytes' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req?.headers?.range || '').trim());
  let start = 0, end = st.size - 1, status = 200;
  if (m && (m[1] || m[2]) && st.size > 0) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else start = Math.max(0, st.size - Number(m[2]));
    if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return; }
    status = 206; head['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  head['Content-Length'] = st.size ? end - start + 1 : 0;
  const rs = createReadStream(file, st.size ? { start, end } : {});
  await once(rs, 'open');
  res.writeHead(status, head);
  rs.on('error', () => res.destroy());
  res.on('close', () => rs.destroy());
  rs.pipe(res);
}
async function enqueue(job, email, opts) {
  jobs.push(job);
  await save();
  if (job.mode !== 'auto') { // «Авто видео» скрыто флагом — в запомненный режим формы не пишем
    settings[email] = { mode: job.mode, aspect: job.aspect, quality: job.quality, model: job.model };
    await saveSettings();
  }
  qpush(job.id);
  tick();
  await opts.log?.(opts.ctx, 'content', `генерация ${job.mode}${job.repeat_of ? ' (повтор #' + job.repeat_of + ')' : ''}`, { before: '—', after: job.prompt.slice(0, 200), result: 'поставлено в очередь #' + job.id });
}
// Брошенные загрузки (метки u…) старше суток — удаляются при следующей загрузке.
async function cleanUploads(up) {
  try {
    const now = Date.now();
    for (const f of await readdir(up)) {
      if (!UPLOAD_RE.test(f)) continue;
      const p = path.join(up, f);
      try { if (now - (await stat(p)).mtimeMs > UPLOAD_TTL) await unlink(p); } catch {}
    }
  } catch {}
}
async function linkOrCopy(src, dst) {
  try { await link(src, dst); } catch { await copyFile(src, dst); }
}
// Видео с устройства: поток на диск ≤100 МБ, сигнатура контейнера, ffprobe (должен быть видеопоток).
// Ответ — метка + длительность/размер/звук + постер data:-URL для формы.
async function uploadVideo(req, res, email, ext) {
  const up = uploadsDir(email);
  await mkdir(up, { recursive: true });
  await cleanUploads(up);
  const token = 'u' + crypto.randomBytes(6).toString('hex') + '.' + ext;
  const file = path.join(up, token);
  const drop = () => unlink(file).catch(() => {});
  let size;
  try { size = await readToFile(req, file, MAX_VIDEO); }
  catch (e) { await drop(); send(res, e?.message === 'too big' ? 413 : 400, { ok: false, error: e?.message === 'too big' ? 'видео больше 100 МБ' : 'загрузка прервалась' }); return; }
  if (!size) { await drop(); send(res, 400, { ok: false, error: 'пустой файл' }); return; }
  const sig = Buffer.alloc(12);
  try { const fh = await fsOpen(file, 'r'); try { await fh.read(sig, 0, 12, 0); } finally { await fh.close(); } } catch {}
  const box = sig.toString('latin1', 4, 8);
  const okSig = ext === 'webm' ? sig.readUInt32BE(0) === 0x1a45dfa3 : ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box);
  if (!okSig) { await drop(); send(res, 400, { ok: false, error: 'файл не похож на видео ' + ext }); return; }
  const info = await probeVideo(file);
  if (!info) { await drop(); send(res, 400, { ok: false, error: 'видео не читается (нужен mp4, mov или webm)' }); return; }
  const poster = await posterOf(file, info.dur);
  send(res, 200, { ok: true, id: token, kind: 'video', size, ...info, poster });
}
// Видеоредактор при постановке: все источники на месте и читаются как видео, суммарная длина в лимите;
// потом клипы из Истории — жёсткой ссылкой, загрузки — переименованием в <id>.cNN.<ext>.
async function prepEdit(v, id, email) {
  const up = uploadsDir(email), out = outDir(email);
  await mkdir(up, { recursive: true });
  const src = [];
  for (const [k, c] of v.clips.entries()) {
    if (c.job) {
      const j = jobs.find((x) => x.id === c.job && x.who === email);
      if (!j || j.status !== 'done' || !/\.mp4$/i.test(j.out || '')) return { error: `видео ${k + 1}: в Истории нет такого готового видео` };
      src.push({ file: path.join(out, j.out), ext: 'mp4', move: false, from: j.id });
    } else src.push({ file: path.join(up, c.u), ext: c.u.split('.').pop(), move: true });
  }
  const info = [];
  for (const [k, s] of src.entries()) {
    const i = await probeVideo(s.file);
    if (!i) return { error: `видео ${k + 1}: файл не найден или не читается — добавьте заново` };
    info.push({ ...i, ...(s.from ? { from: s.from } : {}) });
  }
  let audioSrc = null;
  if (v.audioUpload) {
    audioSrc = path.join(up, v.audioUpload);
    try { if (!(await stat(audioSrc)).isFile()) throw 0; } catch { return { error: 'музыка не найдена на сервере — добавьте заново' }; }
  }
  const sum = info.reduce((a, i) => a + i.dur, 0);
  const trans = v.ttype === 'none' || info.length < 2 ? 0 : Math.min(v.trans, Math.min(...info.map((i) => i.dur)) / 2);
  const total = sum - (info.length - 1) * trans;
  if (total > EDIT_MAX_TOTAL + 0.5) return { error: `итог ${fmtSec(total)} — не больше ${fmtSec(EDIT_MAX_TOTAL)}` };
  const clips = [], made = [];
  try {
    for (const [k, s] of src.entries()) {
      const dst = path.join(up, `${id}.c${String(k + 1).padStart(2, '0')}.${s.ext}`);
      if (s.move) await rename(s.file, dst); else await linkOrCopy(s.file, dst);
      made.push([s, dst]); clips.push(dst);
    }
  } catch {
    for (const [s, dst] of made) { if (s.move) await rename(dst, s.file).catch(() => {}); else await unlink(dst).catch(() => {}); }
    return { error: 'не удалось подготовить видео — попробуйте ещё раз' };
  }
  const audio = audioSrc ? path.join(up, `${id}.audio.${v.audioUpload.split('.').pop()}`) : null;
  if (audio) await rename(audioSrc, audio);
  const title = `Видеоредактор: ${clips.length} видео, ${fmtSec(total)}${trans ? `, переход ${v.ttype} ${Math.round(trans * 10) / 10} с` : ''}${audio ? ', с музыкой' : ''}`;
  return { title, extra: { clips, clipInfo: info, clipTotal: Math.round(total * 10) / 10, audio, trans: Math.round(trans * 100) / 100, ttype: v.ttype, vol: v.vol, vnat: v.vnat } };
}
const fmtSec = (t) => { const r = Math.round(t); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
const defaultSettings = () => ({ mode: 't2i', aspect: null, quality: null, model: null });
function settingsFor(email) { return { ...defaultSettings(), ...(settings[email] || {}) }; }

export async function handleMlContent(req, res, pathname, opts = {}) {
  if (!pathname.startsWith('/api/ml/content')) return false;
  const email = opts.ctx?.email || null;
  if (!email) { send(res, 401, { ok: false, error: 'нужен вход' }); return true; }
  await load();
  await loadSettings();
  // ?dl=1 — отдать файл как скачивание (кнопка «Скачать» в галерее)
  const dl = /[?&]dl=1(?:&|$)/.test(String(req.url || ''));

  if (req.method === 'GET' && pathname === '/api/ml/content/jobs') {
    const mine = jobs.filter((j) => j.who === email);
    send(res, 200, { ok: true, account: email, jobs: mine.slice(-100).reverse().map(pub) });
    return true;
  }
  // GIF-иконка перехода слайд-шоу (только имена из SLIDES_TRANS)
  const mTr = /^\/api\/ml\/content\/trans\/([a-z]{2,16})\.gif$/.exec(pathname);
  if (req.method === 'GET' && mTr) {
    if (!SLIDES_TRANS.includes(mTr[1])) { send(res, 404, { ok: false, error: 'нет такого перехода' }); return true; }
    try {
      const buf = await readFile(path.join(TRANS_DIR, `${mTr[1]}.gif`));
      res.writeHead(200, { 'Content-Type': 'image/gif', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400' });
      res.end(buf);
    } catch { send(res, 404, { ok: false, error: 'иконки нет' }); }
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/ml/content/settings') {
    send(res, 200, { ok: true, settings: settingsFor(email) });
    return true;
  }
  const mJob = /^\/api\/ml\/content\/jobs\/([a-z0-9]{1,24})$/.exec(pathname);
  if (req.method === 'GET' && mJob) {
    const job = jobs.find((j) => j.id === mJob[1] && j.who === email);
    if (!job) { send(res, 404, { ok: false, error: 'нет такой задачи' }); return true; }
    send(res, 200, { ok: true, job: pub(job) });
    return true;
  }
  const mResult = /^\/api\/ml\/content\/result\/([a-z0-9]{1,24})$/.exec(pathname);
  if (req.method === 'GET' && mResult) {
    const job = jobs.find((j) => j.id === mResult[1] && j.who === email);
    if (!job || job.status !== 'done' || !job.out) { send(res, 404, { ok: false, error: 'результата нет' }); return true; }
    try { await sendFile(res, path.join(outDir(email), job.out), job.out, dl, req); }
    catch { send(res, 404, { ok: false, error: 'файл не найден' }); }
    return true;
  }
  const mFrame = /^\/api\/ml\/content\/frame\/([a-z0-9]{1,24})$/.exec(pathname);
  if (req.method === 'GET' && mFrame) {
    const job = jobs.find((j) => j.id === mFrame[1] && j.who === email);
    if (!job || job.status !== 'done' || !job.out || !/\.mp4$/i.test(job.out)) { send(res, 404, { ok: false, error: 'видео-результата нет' }); return true; }
    const tmp = path.join(outDir(email), `.${job.id}-frame-${crypto.randomBytes(4).toString('hex')}.jpg`);
    try {
      const { n, idx } = await prelastFrame(path.join(outDir(email), job.out), tmp);
      const data = await readFile(tmp);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Frame-Index': `${idx}/${n}`, 'Content-Disposition': `inline; filename="${job.id}-frame${idx}.jpg"` });
      res.end(data);
    } catch { send(res, 500, { ok: false, error: 'кадр не извлечён' }); }
    finally { unlink(tmp).catch(() => {}); }
    return true;
  }
  const mInput = /^\/api\/ml\/content\/input\/([a-z0-9]{1,24})$/.exec(pathname);
  if (req.method === 'GET' && mInput) {
    const job = jobs.find((j) => j.id === mInput[1] && j.who === email);
    // путь берём только из своей задачи и только внутри своей папки uploads
    // ?n=k — k-й кадр слайд-шоу, ?c=k — k-й клип редактора, ?a=1 — музыка; без параметров — исходник (у слайд-шоу = 1-й кадр)
    const url = String(req.url || '');
    const q = /[?&]n=(\d{1,2})(?:&|$)/.exec(url), qc = /[?&]c=(\d{1,2})(?:&|$)/.exec(url), qa = /[?&]a=1(?:&|$)/.test(url), qr = /[?&]r=1(?:&|$)/.test(url);
    const qf = /[?&]f=(\d{1,2})(?:&|$)/.exec(url); // «Авто видео»: стартовый кадр сцены k
    const file = !job ? null : qa ? job.audio : qr ? job.image2 : qf ? (job.auto?.starts || [])[Number(qf[1])] : qc ? (job.clips || [])[Number(qc[1])] : q ? (job.slides || [])[Number(q[1])] : job.image;
    if (!file || path.dirname(file) !== uploadsDir(email)) { send(res, 404, { ok: false, error: 'исходника нет' }); return true; }
    const nm = qa ? 'audio' : qr ? 'ref' : qf ? 'start' + (Number(qf[1]) + 1) : qc ? 'clip' + (Number(qc[1]) + 1) : q ? 'slide' + (Number(q[1]) + 1) : 'input';
    try { await sendFile(res, file, `${job.id}-${nm}${path.extname(file)}`, dl, req); }
    catch { send(res, 404, { ok: false, error: 'файл не найден' }); }
    return true;
  }
  // «Повторить» в галерее: новая задача с теми же параметрами и тем же исходником (копия файла).
  if (req.method === 'POST' && pathname === '/api/ml/content/repeat') {
    if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
    let body;
    try { body = await readBody(req, 64 * 1024); } catch { send(res, 400, { ok: false, error: 'неверный запрос' }); return true; }
    const src = jobs.find((j) => j.id === String(body?.id || '') && j.who === email);
    if (!src) { send(res, 404, { ok: false, error: 'нет такой задачи' }); return true; }
    if (src.mode === 'auto') {
      if (!autoOn()) { send(res, 403, { ok: false, error: '«Авто видео» пока выключено' }); return true; }
      if (jobs.some((j) => j.who === email && autoActive(j))) { send(res, 409, { ok: false, error: 'уже идёт «Авто видео» — дождитесь его или отмените' }); return true; }
    }
    const id = crypto.randomBytes(5).toString('hex');
    let imagePath = null;
    const extra = {};
    if (src.mode === 'auto') {
      // заново с той же раскадровкой (если была): фото и музыка — копией под новый id
      const up = uploadsDir(email), made = [];
      try {
        const copy = async (f, name) => {
          if (!f || path.dirname(f) !== up) throw new Error('нет');
          const dst = path.join(up, name); await linkOrCopy(f, dst); made.push(dst); return dst;
        };
        imagePath = await copy(src.image, `${id}${path.extname(src.image || '')}`);
        extra.audio = src.audio ? await copy(src.audio, `${id}.audio${path.extname(src.audio)}`) : null;
      } catch {
        for (const f of made) await unlink(f).catch(() => {});
        send(res, 410, { ok: false, error: 'исходное фото больше недоступно — загрузите заново' }); return true;
      }
      const a = src.auto || {};
      extra.auto = autoNew({ dur: a.dur, n: a.n, scenes: Array.isArray(a.scenes) ? [...a.scenes] : null });
      extra.vol = src.vol ?? 70;
    } else if (src.mode === 'slides') {
      // все кадры и музыка копируются под новый id в том же порядке
      const up = uploadsDir(email), made = [];
      try {
        const copy = async (f, name) => {
          if (!f || path.dirname(f) !== up) throw new Error('нет');
          const dst = path.join(up, name); await writeFile(dst, await readFile(f), { mode: 0o600 }); made.push(dst); return dst;
        };
        extra.slides = [];
        for (const [k, f] of (src.slides || []).entries()) extra.slides.push(await copy(f, `${id}.s${String(k + 1).padStart(2, '0')}${path.extname(f)}`));
        if (!extra.slides.length) throw new Error('нет');
        extra.audio = src.audio ? await copy(src.audio, `${id}.audio${path.extname(src.audio)}`) : null;
      } catch {
        for (const f of made) await unlink(f).catch(() => {});
        send(res, 410, { ok: false, error: 'исходные картинки больше недоступны — загрузите заново' }); return true;
      }
      imagePath = extra.slides[0];
      Object.assign(extra, { dur: src.dur, trans: src.trans, ttype: src.ttype, ttypes: src.ttypes || null, vol: src.vol ?? 70 });
    } else if (src.mode === 'edit') {
      // клипы — жёсткими ссылками под новый id (место не тратится), не вышло — копией
      const up = uploadsDir(email), made = [];
      try {
        const copy = async (f, name) => {
          if (!f || path.dirname(f) !== up) throw new Error('нет');
          const dst = path.join(up, name); await linkOrCopy(f, dst); made.push(dst); return dst;
        };
        extra.clips = [];
        for (const [k, f] of (src.clips || []).entries()) extra.clips.push(await copy(f, `${id}.c${String(k + 1).padStart(2, '0')}${path.extname(f)}`));
        if (!extra.clips.length) throw new Error('нет');
        extra.audio = src.audio ? await copy(src.audio, `${id}.audio${path.extname(src.audio)}`) : null;
      } catch {
        for (const f of made) await unlink(f).catch(() => {});
        send(res, 410, { ok: false, error: 'исходные видео больше недоступны — добавьте заново' }); return true;
      }
      Object.assign(extra, { clipInfo: src.clipInfo || null, clipTotal: src.clipTotal ?? null, trans: src.trans, ttype: src.ttype, vol: src.vol ?? 70, vnat: src.vnat });
    } else if (src.image) {
      if (path.dirname(src.image) !== uploadsDir(email)) { send(res, 404, { ok: false, error: 'исходника нет' }); return true; }
      imagePath = path.join(uploadsDir(email), `${id}${path.extname(src.image)}`);
      try { await writeFile(imagePath, await readFile(src.image), { mode: 0o600 }); }
      catch { send(res, 410, { ok: false, error: 'исходное изображение больше недоступно — загрузите заново' }); return true; }
      if (src.image2 && path.dirname(src.image2) === uploadsDir(email)) {
        extra.image2 = path.join(uploadsDir(email), `${id}.ref${path.extname(src.image2)}`);
        try { await writeFile(extra.image2, await readFile(src.image2), { mode: 0o600 }); } catch { extra.image2 = null; }
      }
    }
    const job = {
      id, mode: src.mode, prompt: src.prompt, image: imagePath,
      model: src.model ?? null, quality: src.quality ?? null, aspect: src.aspect ?? null, engine: src.engine ?? null, duration: src.duration ?? null,
      negative: src.negative ?? null, seed: src.seed ?? null, ...extra,
      status: 'queued', out: null, error: null, repeat_of: src.id,
      created_at: new Date().toISOString(), who: email,
    };
    await enqueue(job, email, opts);
    send(res, 200, { ok: true, id });
    return true;
  }
  // «Авто видео»: { id } — отмена / «Повторить шаг»; { id, scenes } — раскадровка для заказа в стадии story.
  const mAuto = /^\/api\/ml\/content\/auto\/(cancel|retry|scenes)$/.exec(pathname);
  if (req.method === 'POST' && mAuto) {
    if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
    let body;
    try { body = await readBody(req, 64 * 1024); } catch { send(res, 400, { ok: false, error: 'неверный запрос' }); return true; }
    const job = jobs.find((j) => j.id === String(body?.id || '') && j.who === email && j.mode === 'auto' && j.auto);
    if (!job) { send(res, 404, { ok: false, error: 'нет такого заказа' }); return true; }
    const a = job.auto, act = mAuto[1];
    const requeue = () => { job.status = 'queued'; job.error = null; delete job.finished_at; qpush(job.id); };
    if (act === 'cancel') {
      if (!autoActive(job)) { send(res, 409, { ok: false, error: 'заказ уже не идёт' }); return true; }
      if (job.status === 'running') a.cancel = true; // идущий шаг доработает, следующий не ставим
      else {
        qremove(job.id);
        job.status = 'error'; job.error = 'отменено'; a.failed = a.stage; job.finished_at = new Date().toISOString();
      }
    } else if (act === 'retry') {
      if (job.status !== 'error' || !a.failed) { send(res, 409, { ok: false, error: 'повторять нечего' }); return true; }
      if (!autoOn()) { send(res, 403, { ok: false, error: '«Авто видео» пока выключено' }); return true; }
      if (jobs.some((j) => j !== job && j.who === email && autoActive(j))) { send(res, 409, { ok: false, error: 'уже идёт другое «Авто видео»' }); return true; }
      delete a.cancel; delete a.failed; requeue();
    } else {
      if (a.stage !== 'story' || !['waiting', 'queued'].includes(job.status)) { send(res, 409, { ok: false, error: 'раскадровка уже задана' }); return true; }
      const s = autoScenes(body?.scenes, a.n);
      if (s.error) { send(res, 400, { ok: false, error: s.error }); return true; }
      a.scenes = s.scenes; a.stage = 'start';
      if (job.status === 'waiting') requeue();
    }
    await save();
    tick();
    await opts.log?.(opts.ctx, 'content', `авто видео #${job.id}: ${act}`, { before: a.stage, after: job.status, result: 'ok' });
    send(res, 200, { ok: true, id: job.id, status: job.status, stage: a.stage });
    return true;
  }
  // «Удалить» в галерее: своя задача + её файлы. Идущую генерацию не трогаем (409): процесс
  // провайдера уже запущен и всё равно допишет файл — удалить можно, когда закончится.
  // Пакетно (История, 10.12): { ids: [...] } — до 100 своих задач одним запросом; чужие/идущие пропускаются с причиной.
  if (req.method === 'POST' && pathname === '/api/ml/content/delete') {
    if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
    let body;
    try { body = await readBody(req, 64 * 1024); } catch { send(res, 400, { ok: false, error: 'неверный запрос' }); return true; }
    const batch = Array.isArray(body?.ids);
    const ids = batch ? [...new Set(body.ids.map(String))] : [String(body?.id || '')];
    if (batch && (!ids.length || ids.length > 100)) { send(res, 400, { ok: false, error: 'выберите от 1 до 100 задач' }); return true; }
    const deleted = [], skipped = [];
    let removed = 0;
    for (const id of ids) {
      const idx = /^[a-z0-9]{1,24}$/.test(id) ? jobs.findIndex((j) => j.id === id && j.who === email) : -1;
      if (idx < 0) { skipped.push({ id, error: 'нет такой задачи', code: 404 }); continue; }
      const job = jobs[idx];
      if (job.status === 'running') { skipped.push({ id, error: 'задача ещё создаётся — удалить можно после завершения', code: 409 }); continue; }
      qremove(id);
      jobs.splice(idx, 1);
      deleted.push({ id, job });
    }
    if (deleted.length) await save();
    for (const { id, job } of deleted) {
      // имена файлов строим сами из id (а не из полей записи) и только в папках этого пользователя
      const out = outDir(email), up = uploadsDir(email);
      const files = ['jpg', 'mp4', 'fmt.mp4'].map((e) => path.join(out, `${id}.${e}`));
      files.push(path.join(up, `${id}.i2v.jpg`));
      // «Авто видео»: недоделанные подзадачи шагов (рестарт посреди шага) — в out и uploads по имени
      if (job.mode === 'auto') for (let k = 1; k <= (job.auto?.n || 0); k++) {
        files.push(path.join(out, `${id}f01.jpg`), path.join(out, `${id}k${pad2(k)}.mp4`), path.join(out, `${id}k${pad2(k)}.fmt.mp4`), path.join(up, `${id}k${pad2(k)}.i2v.jpg`));
      }
      files.push(...jobUploads(job, up));
      let n = 0;
      for (const f of files) { try { await unlink(f); n++; } catch {} }
      removed += n;
      await opts.log?.(opts.ctx, 'content', `удаление #${id}${batch ? ' (пакетно)' : ''}`, { before: (job.prompt || '').slice(0, 200), after: '—', result: `удалено, файлов: ${n}` });
    }
    if (!batch) {
      if (skipped.length) send(res, skipped[0].code, { ok: false, error: skipped[0].error });
      else send(res, 200, { ok: true, id: ids[0], removed });
      return true;
    }
    send(res, 200, { ok: true, deleted: deleted.map((d) => d.id), skipped: skipped.map(({ id, error }) => ({ id, error })), removed });
    return true;
  }
  // Слайд-шоу: загрузка одного файла (картинка ≤12 МБ или музыка ≤20 МБ) сырым телом, тип — Content-Type.
  // Ответ — метка u<hex>.<ext> для generate. Брошенные метки старше суток удаляются здесь же.
  if (req.method === 'POST' && pathname === '/api/ml/content/upload') {
    if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (VIDEO_EXT[type]) { await uploadVideo(req, res, email, VIDEO_EXT[type]); return true; }
    const ext = IMAGE_EXT[type] || AUDIO_EXT[type];
    if (!ext) { send(res, 415, { ok: false, error: 'нужна картинка (jpeg/png/webp) или музыка (mp3/m4a/wav/ogg)' }); return true; }
    const isImg = !!IMAGE_EXT[type];
    let buf;
    try { buf = await readRaw(req, isImg ? MAX_IMAGE : MAX_AUDIO); }
    catch { send(res, 413, { ok: false, error: isImg ? 'картинка больше 12 МБ' : 'музыка больше 20 МБ' }); return true; }
    if (!buf.length) { send(res, 400, { ok: false, error: 'пустой файл' }); return true; }
    if (isImg) {
      const sig = buf.subarray(0, 12);
      const okSig = ext === 'jpg' ? sig[0] === 0xff && sig[1] === 0xd8 : ext === 'png' ? sig.toString('latin1', 1, 4) === 'PNG' : sig.toString('latin1', 0, 4) === 'RIFF' && sig.toString('latin1', 8, 12) === 'WEBP';
      if (!okSig) { send(res, 400, { ok: false, error: 'файл не похож на картинку ' + ext }); return true; }
    }
    const up = uploadsDir(email);
    await mkdir(up, { recursive: true });
    await cleanUploads(up);
    const token = 'u' + crypto.randomBytes(6).toString('hex') + '.' + ext;
    await writeFile(path.join(up, token), buf, { mode: 0o600 });
    send(res, 200, { ok: true, id: token, kind: isImg ? 'image' : 'audio', size: buf.length });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/ml/content/generate') {
    if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'запрос не с этой страницы' }); return true; }
    let body;
    try { body = await readBody(req); } catch { send(res, 400, { ok: false, error: 'неверный запрос (возможно, файл слишком большой)' }); return true; }
    const v = validate(body);
    if (v.error) { send(res, 400, { ok: false, error: v.error }); return true; }
    if (v.job.mode === 'auto' && !autoOn()) { send(res, 403, { ok: false, error: '«Авто видео» пока выключено' }); return true; }
    if (v.job.mode === 'auto' && jobs.some((j) => j.who === email && autoActive(j))) { send(res, 409, { ok: false, error: 'уже идёт «Авто видео» — дождитесь его или отмените' }); return true; }
    const id = crypto.randomBytes(5).toString('hex');
    let imagePath = null;
    const extra = {};
    if (v.job.mode === 'auto') {
      extra.auto = autoNew(v.job.autoIn);
      extra.vol = v.job.vol;
      extra.audio = null;
      if (v.job.audioUpload) {
        const up = uploadsDir(email), src = path.join(up, v.job.audioUpload);
        try { if (!(await stat(src)).isFile()) throw 0; } catch { send(res, 400, { ok: false, error: 'музыка не найдена на сервере — добавьте заново' }); return true; }
        extra.audio = path.join(up, `${id}.audio.${v.job.audioUpload.split('.').pop()}`);
        await rename(src, extra.audio);
      }
    }
    if (v.job.imageBuf) {
      const up = uploadsDir(email);
      await mkdir(up, { recursive: true });
      imagePath = path.join(up, `${id}.${v.job.imageExt}`);
      await writeFile(imagePath, v.job.imageBuf, { mode: 0o600 });
    }
    if (v.job.image2Buf) {
      const up = uploadsDir(email);
      await mkdir(up, { recursive: true });
      extra.image2 = path.join(up, `${id}.ref.${v.job.image2Ext}`);
      await writeFile(extra.image2, v.job.image2Buf, { mode: 0o600 });
    }
    if (v.job.mode === 'slides') {
      // загрузки этого пользователя → файлы задачи: сначала проверяем, что есть все, потом переименовываем
      const up = uploadsDir(email);
      const src = [...v.job.uploads, ...(v.job.audioUpload ? [v.job.audioUpload] : [])].map((u) => path.join(up, u));
      for (const f of src) {
        try { if (!(await stat(f)).isFile()) throw 0; }
        catch { send(res, 400, { ok: false, error: 'файл не найден на сервере — добавьте картинки заново' }); return true; }
      }
      extra.slides = v.job.uploads.map((u, k) => path.join(up, `${id}.s${String(k + 1).padStart(2, '0')}.${u.split('.').pop()}`));
      extra.audio = v.job.audioUpload ? path.join(up, `${id}.audio.${v.job.audioUpload.split('.').pop()}`) : null;
      const dst = [...extra.slides, ...(extra.audio ? [extra.audio] : [])];
      for (let k = 0; k < src.length; k++) await rename(src[k], dst[k]);
      imagePath = extra.slides[0];
      Object.assign(extra, { dur: v.job.dur, trans: v.job.trans, ttype: v.job.ttype, ttypes: v.job.ttypes, vol: v.job.vol });
    }
    // скрытое поле «В форму» с видео: { job: A, n: кадр } — после готовности B авто-склейка (см. spliceCont).
    // Неверное/устаревшее поле молча пропускаем: генерация B важнее склейки.
    if (v.job.mode === 'i2v' && body?.cont && typeof body.cont === 'object') {
      const n = Number(body.cont.n), a = jobs.find((j) => j.id === String(body.cont.job || '') && j.who === email && j.status === 'done' && /\.mp4$/i.test(j.out || ''));
      if (a && Number.isInteger(n) && n >= 1 && n < 1e6) {
        const up = uploadsDir(email), dst = path.join(up, `${id}.cont.mp4`);
        try { await mkdir(up, { recursive: true }); await linkOrCopy(path.join(outDir(email), a.out), dst); extra.cont = { job: a.id, n, file: dst }; } catch {}
      }
    }
    if (v.job.mode === 'edit') {
      const r = await prepEdit(v.job, id, email);
      if (r.error) { send(res, 400, { ok: false, error: r.error }); return true; }
      Object.assign(extra, r.extra);
      if (!v.job.prompt) v.job.prompt = r.title;
    }
    const job = {
      id, mode: v.job.mode, prompt: v.job.prompt, image: imagePath,
      model: v.job.model ?? null, quality: v.job.quality ?? null, aspect: v.job.aspect ?? null,
      negative: v.job.negative ?? null, seed: v.job.seed ?? null, engine: v.job.engine ?? null, duration: v.job.duration ?? null, ...extra,
      status: 'queued', out: null, error: null,
      created_at: new Date().toISOString(), who: email,
    };
    await enqueue(job, email, opts);
    send(res, 200, { ok: true, id });
    return true;
  }
  return false;
}

// Агент-режиссёр «Авто видео» (решение владельца 10.12, вариант B): через /api/internal/claude-tools/module/ml-auto.
// Допуск — agentId в ML_CONTENT_DIR/auto-directors.json (массив id; правится без рестарта).
// { action: 'list' } — заказы, ждущие раскадровку; { action: 'scenes', id, scenes: [N строк] } — положить раскадровку.
export async function autoAgentApi({ agentId, input = {} }) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  let allow = [];
  try { allow = JSON.parse(await readFile(path.join(ML_CONTENT_DIR, 'auto-directors.json'), 'utf8')); } catch {}
  if (!Array.isArray(allow) || !allow.includes(agentId)) throw fail(403, 'нет допуска к раскадровке «Авто видео»');
  await load();
  const story = (j) => j.mode === 'auto' && j.auto?.stage === 'story' && ['waiting', 'queued'].includes(j.status);
  if (input.action === 'list') {
    return { ok: true, orders: jobs.filter(story).map((j) => ({
      id: j.id, description: j.prompt, dur: j.auto.dur, n: j.auto.n, sec_per_scene: AUTO_SEC, aspect: j.aspect,
      photo: j.image, created_at: j.created_at,
    })) };
  }
  if (input.action === 'scenes') {
    const job = jobs.find((j) => j.id === String(input.id || '') && j.mode === 'auto' && j.auto);
    if (!job) throw fail(404, 'нет такого заказа');
    if (!story(job)) throw fail(409, 'раскадровка уже задана или заказ не идёт');
    const s = autoScenes(input.scenes, job.auto.n);
    if (s.error) throw fail(422, s.error);
    job.auto.scenes = s.scenes; job.auto.stage = 'start'; job.auto.director = agentId;
    if (job.status === 'waiting') { job.status = 'queued'; job.error = null; qpush(job.id); }
    await save();
    tick();
    return { ok: true, id: job.id, status: job.status, stage: job.auto.stage };
  }
  throw fail(400, 'action: list | scenes');
}
