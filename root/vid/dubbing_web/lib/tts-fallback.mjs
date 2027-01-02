// Серверный запасной TTS (#153): POST /api/tts {"text"} -> audio/wav через espeak-ng. Только для авторизованных (шлюз /api/ в server.mjs выше).
import { spawn } from 'node:child_process';

const MAX_CHARS = 500;
const TIMEOUT_MS = 15_000;
const MAX_PARALLEL = 16; // ожидающие запросы; к Microsoft воркер пускает по 3
const EDGE_BIN = process.env.NOA_EDGE_TTS || '/root/.config/noa/edge-venv/bin/edge-tts';
const EDGE_VOICE = process.env.NOA_EDGE_VOICE || 'ru-RU-SvetlanaNeural';
const EDGE_TIMEOUT_MS = 45_000; // с очередью воркера (3 параллельно) и бэкоффом
const EDGE_PY = (process.env.NOA_EDGE_TTS || '/root/.config/noa/edge-venv/bin/edge-tts').replace(/edge-tts$/, 'python');
let running = 0;

export function synthesize(text, { bin = '/usr/bin/espeak-ng', voice = 'ru' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-v', voice, '--stdout', '--', text], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.stdout.on('data', c => chunks.push(c));
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`espeak-ng ${code}`)); });
  });
}

// Нейроголос Edge (бесплатный, edge-tts в venv): долгоживущий воркер (import edge_tts ~10 с делается один раз). Любая ошибка — выше откат на espeak-ng.
const WORKER = new URL('./edge-worker.py', import.meta.url).pathname;
let worker = null, workerReady = false, buf = '', seq = 0;
const pending = new Map();
function startWorker() {
  const child = spawn(EDGE_PY, [WORKER], { stdio: ['pipe', 'pipe', 'ignore'] });
  worker = child; workerReady = false; buf = '';
  child.unref(); child.stdin.unref?.(); child.stdout.unref?.(); // воркер не держит процесс: тесты, импортирующие server.mjs, иначе не завершаются (D-001)
  child.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try { const m = JSON.parse(line); if (m.ready) { workerReady = true; continue; } const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.b64 ? p.resolve(Buffer.from(m.b64, 'base64')) : p.reject(new Error(m.err || 'edge')); } } catch {}
    }
  });
  const dead = () => { if (worker === child) worker = null; for (const [id, p] of pending) { pending.delete(id); clearTimeout(p.timer); p.reject(new Error('edge worker exit')); } };
  child.on('error', dead); child.on('close', dead); child.stdin.on('error', () => {});
}
startWorker();
// Кэш готовых фраз (LRU 200 шт / ~20 МБ) + склейка одинаковых запросов в полёте: повторные реплики отдаются мгновенно
const cache = new Map(); let cacheBytes = 0; const inflight = new Map();
// 12.11 P0 (координатор, п.3): заготовки тем же Edge-голосом — клиент играет одну, если первого куска ответа нет через 600 мс
export const FILLERS = ['Так.', 'Смотри.', 'Секунду.', 'Сейчас.', 'Ага.', 'Значит так.'];
const FILLER_SET = new Set(FILLERS), pinned = new Map();
// Мультиголос (05.11, поручение владельца): who → голос Edge. У Edge один женский ru-голос, поэтому техника отличаем скоростью и высотой.
const WHO = { alina: { voice: EDGE_VOICE }, ada: { voice: 'ru-RU-SvetlanaNeural', rate: '+12%', pitch: '+14Hz' }, roman: { voice: 'ru-RU-SvetlanaNeural', rate: '-5%', pitch: '-25Hz' }, sergey: { voice: 'ru-RU-DmitryNeural', race: [[0, { voice: 'ru-RU-DmitryNeural' }], [0, { voice: 'en-US-BrianMultilingualNeural' }]], last: { voice: 'ru-RU-SvetlanaNeural', rate: '-8%', pitch: '-34Hz' } }, lukas: { voice: 'ru-RU-SvetlanaNeural', rate: '+3%', pitch: '-12Hz' } }; // разработчик — пониженная Svetlana. ведущий (12.11, владелец: «настоящий мужской»): Dmitry отвечает нестабильно (12.11: 2 из 6, 3 из 3, 2–11 с), поэтому гонка — Dmitry ×2 и Brian Multilingual параллельно сразу, без повторов в воркере (12.11, P0 задержка 9–16 с), кто первый; если все отказали — пониженная Svetlana
// Тайский (06.11, поручение владельца): если в тексте ≥30% букв тайские — голос th-TH; русский путь не затрагивается
const THAI_VOICE = process.env.NOA_EDGE_VOICE_TH || 'th-TH-PremwadeeNeural';
export const isThai = text => { const t = String(text || ''); const th = (t.match(/[\u0E00-\u0E7F]/g) || []).length; if (!th) return false; const all = (t.match(/[\p{L}]/gu) || []).length; return th / Math.max(all, 1) >= 0.3; };
// who вида 'm:N' / 'f:N' / 'n:N' (пол агента + N=хеш id): тот же Edge-голос, сдвиг высоты/скорости по полу и стабильный по id (12.11, владелец: «как вас определять»)
const GBASE = { m: -22, f: 4, n: -8 };
export const whoVoice = who => { const k = String(who || '').toLowerCase(), g = /^([mfn]):(\d+)$/.exec(k);
  if (g) { const h = +g[2], p = GBASE[g[1]] + (h % 7 - 3) * 4, r = (g[1] === 'm' ? -4 : 0) + ((h >> 3) % 5 - 2) * 2; return { voice: 'ru-RU-SvetlanaNeural', rate: (r >= 0 ? '+' : '') + r + '%', pitch: (p >= 0 ? '+' : '') + p + 'Hz' }; }
  return WHO[k] || WHO.alina; };
export function edgeSynthesize(text, who, opt = {}) {
  const th = isThai(text), v = th ? { voice: THAI_VOICE } : whoVoice(who);
  const key = v.voice + '|' + (v.rate || '') + '|' + (v.pitch || '') + '|' + text;
  const pin = pinned.get(key); if (pin) return Promise.resolve(pin);
  const hit = cache.get(key); if (hit) { cache.delete(key); cache.set(key, hit); return Promise.resolve(hit); }
  const bg = !!opt.bg, cur = inflight.get(key);
  // 12.11 P0 (владелец «очень долго»): боевой запрос не ждёт фоновый прогрев того же куска (клиент шлёт /api/audio-warm раньше /api/tts — первый кусок ждал очередь bg 2,9–3,7 с): идёт свой, берём первый успешный
  if (cur && (bg || !cur.bg)) return cur;
  if (cur) return Promise.any([cur, edgeRun(key, text, v, th, false)]).catch(e => Promise.reject(e.errors?.[1] || e));
  return edgeRun(key, text, v, th, bg);
}
function edgeRun(key, text, v, th, bg) {
  const pr = (v.race ? edgeRace(text, v, bg) : edgeRaw(text, v, bg)).catch(e => v.rate || v.pitch ? edgeRaw(text, { voice: v.voice }, bg) : Promise.reject(e)).catch(e => !th && v.voice !== EDGE_VOICE ? edgeRaw(text, { voice: EDGE_VOICE }, bg) : Promise.reject(e)).then(b => { // prosody (техник) Edge отвергает чаще обычного голоса: при отказе повтор без неё
    if (FILLER_SET.has(text)) { pinned.set(key, b); return b; } // заготовки — в закреплённом кэше, LRU их не вытесняет
    if (!cache.has(key)) { cache.set(key, b); cacheBytes += b.length; } // при гонке fg/bg кусок кладётся один раз
    while (cache.size > 200 || cacheBytes > 20e6) { const k = cache.keys().next().value; cacheBytes -= cache.get(k).length; cache.delete(k); }
    return b;
  }).finally(() => { if (inflight.get(key) === pr) inflight.delete(key); });
  pr.bg = bg; inflight.set(key, pr); return pr;
}
// Гонка голосов: первый запрос сразу, запасные — по своей задержке, только если ответа ещё нет; все отказали — v.last
function edgeRace(text, v, bg) {
  return new Promise((resolve, reject) => {
    const tries = [[0, { voice: v.voice }], ...v.race]; let left = tries.length, done = false; const timers = [], t0 = Date.now();
    const log = w => console.log(`tts-race win=${w} ms=${Date.now() - t0} len=${String(text).length}`); // факт для отчёта: какой голос реально прозвучал
    const fail = () => { if (--left || done) return; done = true; timers.forEach(clearTimeout); v.last ? edgeRaw(text, v.last, bg).then(b => { log(v.last.voice + '(last)'); resolve(b); }, reject) : reject(new Error('edge race')); };
    const go = vv => { if (!done) edgeRaw(text, vv, bg, true).then(b => { if (!done) { done = true; timers.forEach(clearTimeout); log(vv.voice); resolve(b); } }, fail); };
    for (const [ms, vv] of tries) if (ms) timers.push(setTimeout(() => go(vv), ms)); else go(vv);
  });
}
function edgeRaw(text, v = whoVoice(), bg = false, fast = false) { // fast — гонка: воркер не повторяет, отказ (NoAudioReceived) сразу // bg — прогрев: в воркере отдельный семафор, боевые запросы не ждут его
  return new Promise((resolve, reject) => {
    if (!worker) startWorker();
    if (!workerReady) return reject(new Error('edge worker starting'));
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('edge timeout')); }, EDGE_TIMEOUT_MS);
    pending.set(id, { resolve: b => b.length > 500 ? resolve(b) : reject(new Error('edge empty')), reject, timer });
    worker.stdin.write(JSON.stringify({ id, voice: v.voice, rate: v.rate, pitch: v.pitch, text, bg, fast }) + '\n');
  });
}

export async function handleTts({ req, res, pathname, send, body }) {
  if (pathname !== '/api/tts') return false;
  if (req.method !== 'POST') { send(res, 405, { error: 'Нужен POST.' }); return true; }
  let payload;
  try { payload = await body(req); } catch { send(res, 400, { error: 'Некорректный JSON.' }); return true; }
  const text = typeof payload?.text === 'string' ? payload.text.replace(/\s+/g, ' ').trim() : '';
  if (!text) { send(res, 400, { error: 'Пустой текст.' }); return true; }
  if (text.length > MAX_CHARS) { send(res, 413, { error: `Не больше ${MAX_CHARS} символов.` }); return true; }
  if (running >= MAX_PARALLEL) { send(res, 429, { error: 'Озвучка занята, повторите.' }); return true; }
  running += 1;
  try {
    let audio, type = 'audio/mpeg';
    try { if (payload.engine === 'espeak') throw 0; audio = await edgeSynthesize(text, payload.who); } catch (e) { if (payload.engine === 'edge') throw e; /* голосовой режим: только Edge, без робот-голоса */ audio = await synthesize(text, isThai(text) ? { voice: 'th' } : undefined); type = 'audio/wav'; }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': audio.length, 'Cache-Control': 'no-store' });
    res.end(audio);
  } catch (e) {
    console.log(`tts-503 engine=${payload.engine || '-'} who=${String(payload.who || '-').slice(0, 12)} len=${text.length} worker=${worker ? (workerReady ? 'ready' : 'starting') : 'none'} pending=${pending.size} running=${running} err=${String(e?.message || e).slice(0, 80)}`);
    send(res, 503, { error: 'Озвучка недоступна.' });
  } finally { running -= 1; }
  return true;
}

// 12.11 (техник, #172): прогрев кэша короткими стандартными репликами голосом координатора — первая реплика без ожидания Edge (1,3–2,8 с)
const PREWARM = ['Понял.', 'Секунду.', 'Понял, смотрю.', 'Сейчас проверю.', 'Хорошо, делаю.', 'Да, слышу.', 'Минуту, посмотрю.', 'Готово.'];
if (process.env.NOA_TTS_PREWARM !== '0') setTimeout(async () => { for (const t of [...FILLERS, ...PREWARM]) { try { await edgeSynthesize(t, 'alina', { bg: true }); } catch {} } }, 30000).unref?.();
