#!/usr/bin/env node
// Смоук версий статики: файлы с ?v= отдаются immutable на год (server.mjs, staticCache),
// поэтому правка файла без смены ?v= до пользователей не доедет. Смоук это ловит.
//   node static-version-smoke.mjs                 — сверка с реестром data/static-versions.json
//   node static-version-smoke.mjs --base http://127.0.0.1:3000 — плюс живой GET (200 + immutable)
// Реестр: ключ «/путь?v=N» → sha256 файла. Новые ключи дописываются; тот же ключ с другим sha256 — FAIL.
// Код выхода 1 при любом FAIL.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');
const REG = process.env.STATIC_VERSIONS_FILE || path.join(ROOT, 'data', 'static-versions.json');
const baseArg = process.argv.indexOf('--base');
const BASE = baseArg > 0 ? process.argv[baseArg + 1] : '';
const RX = /["'(]\/([\w./-]+\.(?:js|css|svg|png|webp|jpg|webmanifest))\?v=([\w.-]+)["')]/g;

// Пути, которые раздаёт не public/, а модуль (~/.noa/modules/<id>, web.static — перекрывает public/) или код
// (whatsnew-http.mjs, guest-room.mjs). Их содержимое меняется без смены ?v= (обновление модуля), поэтому
// no-cache у них намеренный, а хеш public-копии не показателен — только INFO, без реестра.
const NOA_MODULES = process.env.NOA_MODULES_DIR || path.join(process.env.HOME || '/root', '.noa', 'modules');
const byCode = new Set(['whatsnew.js', 'g/guest.js', 'g/guest.css']);
const byModule = new Map();
for (const id of fs.existsSync(NOA_MODULES) ? fs.readdirSync(NOA_MODULES) : []) {
  try { for (const k of Object.keys(JSON.parse(fs.readFileSync(path.join(NOA_MODULES, id, 'module.json'), 'utf8')).web?.static || {})) byModule.set(k.replace(/^\//, ''), id); } catch { /* не модуль */ }
}
const notPublic = p => byModule.has(p) ? `модуль ${byModule.get(p)}` : byCode.has(p) ? 'код сервера' : '';

const sources = [];
for (const dir of [PUB, path.join(PUB, 'modules')]) {
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (/\.(html|js)$/.test(f)) sources.push(path.join(dir, f));
}

// Ссылка → файл: сначала public/<путь>, потом public/modules/<путь> (так раздаёт server.mjs).
const resolve = p => [path.join(PUB, p), path.join(PUB, 'modules', p)].find(f => f.startsWith(PUB) && fs.existsSync(f) && fs.statSync(f).isFile());
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

const refs = new Map(); // ключ → { p, v, from:Set }
for (const src of sources) {
  const text = fs.readFileSync(src, 'utf8');
  for (const m of text.matchAll(RX)) {
    const key = `/${m[1]}?v=${m[2]}`;
    if (!refs.has(key)) refs.set(key, { p: m[1], v: m[2], from: new Set() });
    refs.get(key).from.add(path.relative(PUB, src));
  }
}

let reg = {};
try { reg = JSON.parse(fs.readFileSync(REG, 'utf8')); } catch { /* первый прогон */ }
const fails = [], warns = [], infos = [];
let added = 0;
const byPath = new Map();
for (const [key, r] of refs) {
  byPath.set(r.p, [...(byPath.get(r.p) || []), r.v]);
  if (notPublic(r.p)) { infos.push(`${key}: раздаёт ${notPublic(r.p)}, no-cache намеренно — ?v= не версионирует содержимое`); continue; }
  const file = resolve(r.p);
  if (!file) { warns.push(`${key}: нет файла в public/ (раздаётся модулем?) — ссылки из ${[...r.from].join(', ')}`); continue; }
  const h = sha(file);
  if (!reg[key]) { reg[key] = h; added++; }
  else if (reg[key] !== h) fails.push(`${key}: файл изменён без смены ?v= (ссылки из ${[...r.from].join(', ')}) — подними ?v=`);
}
for (const [p, vs] of byPath) if (vs.length > 1) warns.push(`/${p}: разные ?v= (${vs.join(', ')}) — часть страниц получит старую версию`);

if (BASE) {
  for (const [key] of refs) {
    try {
      const res = await fetch(BASE + key, { signal: AbortSignal.timeout(15000) });
      await res.arrayBuffer();
      const cc = res.headers.get('cache-control') || '';
      if (res.status !== 200) fails.push(`${key}: живой GET → ${res.status}`);
      else if (!cc.includes('immutable') && !notPublic(refs.get(key).p)) warns.push(`${key}: живой Cache-Control «${cc}», не immutable`);
    } catch (e) { fails.push(`${key}: живой GET — ${e.message}`); }
  }
}

if (added) { fs.mkdirSync(path.dirname(REG), { recursive: true }); fs.writeFileSync(REG, JSON.stringify(reg, null, 1) + '\n'); }
for (const i of infos) console.log('INFO', i);
for (const w of warns) console.log('WARN', w);
for (const f of fails) console.log('FAIL', f);
console.log(`${fails.length ? 'FAIL' : 'OK'}: ссылок ${refs.size}, INFO ${infos.length}, новых в реестре ${added}, WARN ${warns.length}, FAIL ${fails.length}${BASE ? `, живой ${BASE}` : ''}`);
process.exit(fails.length ? 1 : 0);
