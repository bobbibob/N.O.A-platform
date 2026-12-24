// Установка модуля .age из любого источника с прогрессом (Техник, #85).
// Источники: файл чанками, ссылка http(s), код AGE1.…  Подпись/хеши/манифест проверяет mods.install —
// по происхождению не блокируем, блокируем только невалидный архив.
// Маршруты (под общим гейтом /api/):
//   POST /api/modules/install/upload/start {size,name?}            -> {id,chunk}
//   POST /api/modules/install/upload/<id>/chunk?offset=N  (octet)  -> {received}
//   POST /api/modules/install/upload/<id>/finish                   -> {job}
//   POST /api/modules/install/url {url}                            -> {job}
//   POST /api/modules/install/code {code}                          -> {job}
//   GET  /api/modules/install/jobs/<job>                           -> {state,stage,progress,error,result}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { pack } from './module-packer.mjs';
import { inspectAge, createPending } from './module-inspect.mjs';
import { confirmInstall, npmInstall } from './module-confirm.mjs';
import { fetchLinked, CODE_PREFIX } from './module-export-codes.mjs';

const CHUNK = 8 * 1024 * 1024, MAX = 100e6, TTL = 3600e3;
const privIp = ip => net.isIP(ip) === 4
  ? /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip)
  : /^(::1$|::$|f[cd]|fe[89ab])/i.test(ip) || /^::ffff:/i.test(ip);

export function createInstallJobs({ mods, platformVersion = null, reconcile, send, body, dir = path.join(os.tmpdir(), 'noa-install-up'), fetchImpl = fetch, allowPrivate = false, exportOrigin, modulesDir = path.join(process.env.NOA_HOME || path.join(os.homedir(), '.noa'), 'modules'), notifyTech = null, installPackages = npmInstall }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const uploads = new Map(), jobs = new Map();
  const gc = () => { const t = Date.now(); for (const [k, u] of uploads) if (t - u.at > TTL) { fs.rmSync(u.file, { force: true }); uploads.delete(k); } for (const [k, j] of jobs) if (t - j.at > TTL) jobs.delete(k); };
  const newJob = () => { gc(); const j = { id: randomBytes(8).toString('hex'), state: 'running', stage: 'start', progress: 0, error: null, result: null, at: Date.now() }; jobs.set(j.id, j); return j; };
  const pub = j => ({ id: j.id, state: j.state, stage: j.stage, progress: j.progress, error: j.error, result: j.result });
  const set = (j, stage, progress) => { j.stage = stage; j.progress = progress; };

  async function finishInstall(j, buf) {
    set(j, 'verify', 80);
    if (!buf?.length) throw new Error('Пустой архив.');
    set(j, 'install', 90);
    const r = await mods.install(buf);     // AGE2: подпись+расшифрование; AGE1: legacy import
    await reconcile();
    setOrigin(r.id, null);                 // свой файл/код: снимаем метку каталога
    set(j, 'done', 100); j.result = r; j.state = 'done';
  }
  const pending = createPending();
  const origins = new Map();   // token -> 'catalog' (инспекция по url = установка из каталога; экспорт таких запрещён)
  const setOrigin = (id, o) => { try { exportOrigin?.(id, o); } catch {} };
  // #80: разбор без установки; результат job = {token, expiresAt, manifest}
  const acks = new Map();   // token -> ack() для AGE1L (once сгорает после успешной установки)
  async function inspectBuf(j, buf, ack) {
    set(j, 'inspect', 85);
    if (!buf?.length) throw new Error('Пустой архив.');
    const manifest = await inspectAge(buf, { mods, platformVersion });
    const { token, expiresAt } = pending.put(buf, manifest);
    if (ack) { acks.set(token, ack); setTimeout(() => acks.delete(token), 31 * 60e3).unref?.(); }
    set(j, 'done', 100); j.result = { token, expiresAt, manifest }; j.state = 'done';
  }
  const run = (j, fn) => { fn().catch(e => { j.state = 'error'; j.error = String(e.message || e); }); return j; };

  async function safeUrl(u) {
    const url = new URL(u);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Только http(s)-ссылки.');
    if (!allowPrivate) {
      const ips = net.isIP(url.hostname) ? [url.hostname] : (await dns.lookup(url.hostname, { all: true })).map(a => a.address);
      if (!ips.length || ips.some(privIp)) throw new Error('Адрес внутренней сети не разрешён.');
    }
    return url;
  }
  async function download(j, u, { max = MAX, stage = [0, 75], label = 'download' } = {}) {
    let url = await safeUrl(u);
    let res;
    for (let hop = 0; ; hop++) {
      res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(120e3) });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { if (hop >= 4) throw new Error('Слишком много перенаправлений.'); url = await safeUrl(new URL(res.headers.get('location'), url).href); continue; }
      break;
    }
    if (!res.ok) throw new Error('Источник ответил ' + res.status);
    const total = Number(res.headers.get('content-length')) || 0;
    if (total > max) throw new Error('Файл больше ' + Math.round(max / 1e6) + ' МБ.');
    const parts = []; let n = 0;
    for await (const c of res.body) { n += c.length; if (n > max) throw new Error('Файл больше ' + Math.round(max / 1e6) + ' МБ.'); parts.push(c); set(j, label, total ? Math.min(stage[1], stage[0] + Math.round(n / total * (stage[1] - stage[0]))) : Math.round((stage[0] + stage[1]) / 2)); }
    return Buffer.concat(parts);
  }

  async function handle(req, res, pathname, url) {
    const P = '/api/modules/install/';
    if (!pathname.startsWith(P)) return false;
    const rest = pathname.slice(P.length), m = req.method;
    try {
      if (m === 'POST' && rest === 'upload/start') {
        const i = await body(req); const size = Number(i?.size);
        if (!Number.isFinite(size) || size <= 0 || size > MAX) return send(res, 400, { error: 'Размер от 1 байта до 100 МБ.' }), true;
        gc(); const id = randomBytes(8).toString('hex');
        uploads.set(id, { file: path.join(dir, id + '.age'), size, received: 0, at: Date.now() });
        return send(res, 200, { id, chunk: CHUNK }), true;
      }
      let g = /^upload\/([0-9a-f]{16})\/(chunk|finish)$/.exec(rest);
      if (m === 'POST' && g) {
        const u = uploads.get(g[1]); if (!u) return send(res, 404, { error: 'Загрузка не найдена.' }), true;
        u.at = Date.now();
        if (g[2] === 'chunk') {
          const off = Number(url.searchParams.get('offset'));
          if (off !== u.received) return send(res, 409, { error: 'Смещение не совпадает.', received: u.received }), true;
          const c = []; let n = 0;
          for await (const x of req) { n += x.length; if (n > CHUNK) return send(res, 413, { error: 'Чанк больше 8 МБ.' }), true; c.push(x); }
          if (u.received + n > u.size) return send(res, 400, { error: 'Больше заявленного размера.' }), true;
          fs.appendFileSync(u.file, Buffer.concat(c)); u.received += n;
          return send(res, 200, { received: u.received, progress: Math.round(u.received / u.size * 100) }), true;
        }
        if (u.received !== u.size) return send(res, 409, { error: 'Файл загружен не полностью.', received: u.received }), true;
        uploads.delete(g[1]);
        const j = newJob(); set(j, 'read', 70);
        run(j, async () => { try { await finishInstall(j, fs.readFileSync(u.file)); } finally { fs.rmSync(u.file, { force: true }); } });
        return send(res, 200, { job: j.id }), true;
      }
      if (m === 'POST' && rest === 'inspect') {            // #80: ничего не ставит
        const i = await body(req) || {};
        if (typeof i.upload === 'string') {
          const u = uploads.get(i.upload); if (!u) return send(res, 404, { error: 'Загрузка не найдена.' }), true;
          if (u.received !== u.size) return send(res, 409, { error: 'Файл загружен не полностью.', received: u.received }), true;
          uploads.delete(i.upload);
          const j = newJob(); set(j, 'read', 70);
          run(j, async () => { try { await inspectBuf(j, fs.readFileSync(u.file)); } finally { fs.rmSync(u.file, { force: true }); } });
          return send(res, 200, { job: j.id }), true;
        }
        if (typeof i.url === 'string') { await safeUrl(i.url); const j = newJob(); run(j, async () => { await inspectBuf(j, await download(j, i.url)); if (j.result?.token) origins.set(j.result.token, 'catalog'); }); return send(res, 200, { job: j.id }), true; }
        const code = String(i.code ?? '').trim();
        if (code.startsWith('AGE1.') || code.startsWith('AGE2.')) { const j = newJob(); run(j, async () => inspectBuf(j, code.startsWith('AGE2.') ? code : Buffer.from(code.slice(5), 'base64url'))); return send(res, 200, { job: j.id }), true; }
        if (code.startsWith(CODE_PREFIX)) { const j = newJob(); run(j, async () => { set(j, 'download', 20); const r = await fetchLinked(code); await inspectBuf(j, r.buf, r.ack); }); return send(res, 200, { job: j.id }), true; }
        return send(res, 400, { error: 'Нужен upload, url или code (AGE1.… / AGE1L.… / AGE2.…).' }), true;
      }
      if (m === 'POST' && rest === 'confirm') {            // #80: установка только после «Принять»
        const i = await body(req) || {}; if (typeof i.token !== 'string') return send(res, 400, { error: 'Нужен token.' }), true;
        const j = newJob(); set(j, 'install', 90);
        run(j, async () => {
          const r = await confirmInstall(i.token, { publisherConfirmed: i.publisherConfirmed === true, pending, mods, reconcile, modulesDir, install: installPackages, notifyTech });
          if (!r.ok) { j.state = 'error'; j.error = r.error; j.result = { alerted: !!r.alerted, code: r.code ?? null, status: r.status }; return; }
          setOrigin(r.id, origins.get(i.token) || null); origins.delete(i.token);
          const ack = acks.get(i.token); acks.delete(i.token); if (ack) await ack();
          set(j, 'done', 100); j.result = r; j.state = 'done';
        });
        return send(res, 200, { job: j.id }), true;
      }
      if (m === 'POST' && rest === 'url') {
        const i = await body(req); if (typeof i?.url !== 'string') return send(res, 400, { error: 'Нужен url.' }), true;
        await safeUrl(i.url).catch(e => { throw e; });
        const j = newJob(); run(j, async () => { const r = await finishInstall(j, await download(j, i.url)); setOrigin(j.result?.id, 'catalog'); return r; });
        return send(res, 200, { job: j.id }), true;
      }
      if (m === 'POST' && rest === 'code') {
        const i = await body(req); const code = String(i?.code ?? '').trim();
        if (!/^(AGE1|AGE2)\./.test(code)) return send(res, 400, { error: 'Код должен начинаться с AGE1. или AGE2.' }), true;
        const j = newJob(); run(j, async () => finishInstall(j, code.startsWith('AGE2.') ? code : Buffer.from(code.slice(5), 'base64url')));
        return send(res, 200, { job: j.id }), true;
      }
      if (m === 'POST' && rest === 'catalog') {
        const i = await body(req); const src = String(i?.source ?? '').trim();
        if (!src) return send(res, 400, { error: 'Нужен source (npm:имя, github:владелец/репо или ссылка).' }), true;
        const j = newJob(); run(j, async () => {
          const r = await pack(src, { fetchBuf: (u, o) => download(j, u, o), setStage: (st, p) => set(j, st, p) });
          await finishInstall(j, r.age);
          j.result = { ...j.result, packed: { files: r.files, size: r.age.length, source: r.manifest.source, notes: r.manifest.notes } };
        });
        return send(res, 200, { job: j.id }), true;
      }
      g = /^jobs\/([0-9a-f]{16})$/.exec(rest);
      if (m === 'GET' && g) { const j = jobs.get(g[1]); return j ? send(res, 200, pub(j)) : send(res, 404, { error: 'Задача не найдена.' }), true; }
    } catch (e) { return send(res, 400, { error: String(e.message || e) }), true; }
    return false;
  }
  return { handle };
}
