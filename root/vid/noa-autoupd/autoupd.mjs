#!/usr/bin/env node
// T-AUTOUPD-1 E1 (техник, 24.10.2026): конвейер сборки/применения подписанных пакетов поверх updates.mjs (не меняя его).
// build  --files a,b --title T --changed C --howto H --demo D [--version x.y.z] [--root R] [--out DIR]
// apply  <pkgDir>   (смоук ВКЛЮЧЁН: node --check для .mjs + NOA_HEALTH url, если задан) | rollback | status | check <pkgDir>
// ENV: NOA_ROOT (деф. /opt/noa/dubbing_web), NOA_STATE, NOA_TRUST (деф. /root/.noa-keys/trusted.pub), NOA_KEY (деф. /root/.noa-keys/signing.json), NOA_OUT (деф. /srv/noa-updates), NOA_HEALTH
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createHash } from 'node:crypto';
import { buildPackage, createUpdater, newSigningKey } from '/opt/noa/dubbing_web/updates.mjs';

const ROOT = process.env.NOA_ROOT || '/opt/noa/dubbing_web';
const STATE = process.env.NOA_STATE || '/opt/noa/noa-autoupd/state-vps1';
const TRUST = process.env.NOA_TRUST || '/root/.noa-keys/trusted.pub';
const KEY = process.env.NOA_KEY || '/root/.noa-keys/signing.json';
const OUT = process.env.NOA_OUT || '/srv/noa-updates';

// Исключения X (не едут) — решение ведущего/владельца; логотип и секреты — никогда.
const X = [/^server\.mjs$/, /^public\/(index\.html|app\.js)$/, /^attach\.mjs$/, /^vps2-agents\.mjs$/, /(^|\/)(net2|net1)-/, /(^|\/)provider-conn/, /logo-seal\.svg$/i, /(^|\/)\.env/, /\.(pem|key|p12|pfx)$/i, /(^|\/)(keys?|secrets?)(\/|\.|$)/i, /\.bak/];
const SECRET = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bghp_[A-Za-z0-9]{30,}/, /\bxox[bap]-[A-Za-z0-9-]{20,}/, /(api[_-]?key|secret|token|password)["']?\s*[:=]\s*["'][A-Za-z0-9_\-\/+=]{24,}["']/i];
const MODS = process.env.NOA_MODULES || '/root/.noa/modules';
const absOf = rel => rel.startsWith('@modules/') ? path.join(MODS, rel.slice(9)) : path.join(ROOT, rel); // 0.0.9
const isCold = rel => /\.mjs$/.test(rel) && !rel.startsWith('public/') && !/^@modules\/[^/]+\/public\//.test(rel);
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const require_chmod = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { fs.chmodSync(p, 0o755); require_chmod(p); } else fs.chmodSync(p, 0o644); } fs.chmodSync(d, 0o755); };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f); fs.chmodSync(f, 0o644); };
// platform (minPlatform, схема аналитика): из подписанного manifest релиза → installed.json.platform
const setPlatform = pkg => { try { const pl = readJson(path.join(pkg, 'manifest.json'), {}).platform; if (/^\d+\.\d+\.\d+$/.test(String(pl ?? ''))) { const f = path.join(STATE, 'installed.json'); const i = readJson(f, null); if (i) writeJson(f, { ...i, platform: pl }); } } catch (e) { console.error('platform не записан: ' + e.message); } };
const bump = v => { const [a, b, c] = v.split('.').map(Number); return `${a}.${b}.${c + 1}`; };
const cmpVer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
// 0.0.8 (приказ владельца 26.10): после КАЖДОЙ успешной установки (hot и cold) — заявка на рестарт. Сам не рестартует: окно запускает главный агент сети (tools/restart/pause-restart-resume.sh).
const requestRestart = (version, kind) => { try { const f = process.env.NOA_REQ || '/root/.noa/restart-requests.jsonl'; fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, JSON.stringify({ id: Math.random().toString(16).slice(2, 14), at: new Date().toISOString(), agent: 'autoupd', reason: 'установлено обновление ' + version + ' (' + kind + ')', status: 'pending' }) + '\n'); } catch (e) { console.error('заявка на рестарт не записана: ' + e.message); } };
const updater = () => createUpdater({ root: ROOT, stateDir: STATE, trustedKeys: fs.readFileSync(TRUST, 'utf8').split('\n').map(s => s.trim()).filter(Boolean), network: process.env.NOA_NETWORK || 'vps1' });

// Сброс «ждёт рестарта»: если сервис стартовал ПОЗЖЕ метки установки — рестарт уже был, метку удаляем.
const pendingNow = () => { const pf = path.join(STATE, 'pending-restart.json'), p = readJson(pf, null); if (!p) return null;
  try { const svc = process.env.NOA_SERVICE || 'alina-dubbing-web';
    const t = execFileSync('systemctl', ['show', svc, '-p', 'ActiveEnterTimestamp', '--value'], { encoding: 'utf8' }).trim(); const started = t ? Date.parse(t.replace(/^\w+ /, '')) : NaN;
    if (started && Date.parse(p.at) < started) { fs.rmSync(pf, { force: true }); return null; } } catch {}
  return p; };
function guard(rel, abs) {
  if (rel.includes('..') || path.isAbsolute(rel)) throw new Error('небезопасный путь: ' + rel);
  // решение владельца 26.10.2026: модули только через каталог, канал их не раздаёт (apply старых версий не затронут)
  if (rel.startsWith('@modules/')) throw new Error('модули раздаются только через каталог (@modules/ не в канал): ' + rel);
  if (X.some(re => re.test(rel)) && !String(process.env.NOA_ALLOW_X || '').split(',').includes(rel)) throw new Error('исключение X, не переносится: ' + rel);
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error('не файл: ' + rel);
  if (st.size > 5 * 1024 * 1024) throw new Error('файл >5 МБ: ' + rel);
  const text = fs.readFileSync(abs, 'latin1');
  for (const re of SECRET) if (re.test(text)) throw new Error('похоже на секрет в ' + rel + ' (' + re + ')');
}

async function smoke(m) {
  for (const f of m.files) {
    if (!/\.mjs$/.test(f.path)) continue;
    try { execFileSync(process.execPath, ['--check', absOf(f.path)], { stdio: 'pipe' }); }
    catch (e) { console.error('смоук: синтаксис', f.path, String(e.stderr || e).slice(0, 300)); return false; }
  }
  if (process.env.NOA_HEALTH) {
    try { const r = await fetch(process.env.NOA_HEALTH, { signal: AbortSignal.timeout(10000) }); if (r.status !== 200) { console.error('смоук: health', r.status); return false; } }
    catch (e) { console.error('смоук: health', e.message); return false; }
  }
  // смоук версий статики (разработчик, rollq 1869/1870): immutable ?v= — правка без смены ?v= до браузеров не доедет; FAIL → откат и HOLD
  const ssm = absOf('static-version-smoke.mjs');
  if (fs.existsSync(ssm) && process.env.NOA_STATIC_SMOKE !== '0') {
    const base = process.env.NOA_STATIC_BASE || (process.env.NOA_HEALTH ? new URL(process.env.NOA_HEALTH).origin : '');
    try { execFileSync(process.execPath, [ssm, ...(base ? ['--base', base] : [])], { stdio: 'pipe', timeout: 60000 }); }
    catch (e) { console.error('смоук: static-version', String(e.stdout || '').split('\n').filter(l => /FAIL|WARN/.test(l)).slice(0, 8).join(' | ') || String(e.stderr || e).slice(0, 300)); return false; }
  }
  // обязательные модули (NOA_REQUIRE_MODULES=audio-mode,...): каталог в /root/.noa/modules/<id>/module.json должен существовать
  const modRoot = process.env.NOA_MODULES_DIR || '/root/.noa/modules';
  for (const id of String(process.env.NOA_REQUIRE_MODULES || '').split(',').map(s => s.trim()).filter(Boolean)) {
    if (!fs.existsSync(path.join(modRoot, id, 'module.json'))) { console.error('смоук: модуль не установлен:', id); return false; }
  }
  return true;
}

process.on("uncaughtException", e => { console.error("ОШИБКА: " + e.message); process.exit(2); });
const [cmd, p1] = process.argv.slice(2);
if (cmd === 'keygen') {
  if (fs.existsSync(KEY)) { console.error('ключ уже есть, не перетираю: ' + KEY); process.exit(1); }
  const k = newSigningKey(); fs.mkdirSync(path.dirname(KEY), { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEY, JSON.stringify({ publicKey: k.publicKey, privateKey: k.privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
  fs.writeFileSync(TRUST, k.publicKey + '\n', { mode: 0o644 }); console.log('ключ создан; публичная часть в ' + TRUST);
} else if (cmd === 'guard') {
  // предпроверка файлов (X, секреты, размер) без сборки: guard --files a,b → {ok:[],bad:[[rel,причина]]}
  const ok = [], bad = [];
  for (const rel of String(arg('files', '')).split(',').filter(Boolean)) { try { guard(rel, absOf(rel)); ok.push(rel); } catch (e) { bad.push([rel, e.message]); } }
  console.log(JSON.stringify({ ok, bad }));
} else if (cmd === 'build') {
  const files = String(arg('files', '')).split(',').map(s => s.trim()).filter(Boolean);
  const [title, changed, howto, demo] = ['title', 'changed', 'howto', 'demo'].map(n => arg(n, ''));
  if (!files.length || !title || !changed || !howto || !demo) { console.error('нужны --files --title --changed --howto --demo'); process.exit(2); }
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'noa-stage-'));
  for (const rel of files) { const abs = absOf(rel); guard(rel, abs); fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true }); fs.copyFileSync(abs, path.join(stage, rel)); }
  const channel = readJson(path.join(OUT, 'channel.json'), { latest: '0.0.0', versions: [], hold: false, autoshow: false });
  const inst = readJson(path.join(STATE, 'installed.json'), { version: '0.0.0' }).version;
  const version = arg('version') || bump(cmpVer(channel.latest, inst) >= 0 ? channel.latest : inst);
  if (cmpVer(version, channel.latest) <= 0) { console.error(`версия ${version} не новее ${channel.latest}`); process.exit(2); }
  const k = JSON.parse(fs.readFileSync(KEY, 'utf8')); const key = { publicKey: k.publicKey, privateKey: createPrivateKey(k.privateKey) };
  const out = path.join(OUT, version);
  if (fs.existsSync(out)) { console.error('уже существует ' + out); process.exit(2); }
  const text = `Что изменилось: ${changed}\nКак проверить: ${howto}\n${demo}`;
  const man = buildPackage({ srcDir: stage, outDir: out, version, title, whatsNew: { title, text, ...(arg('wn-json') ? JSON.parse(fs.readFileSync(arg('wn-json'), 'utf8')) : {}) }, key, platform: arg('platform') });
  fs.rmSync(stage, { recursive: true, force: true });
  const mh = createHash('sha256').update(fs.readFileSync(path.join(out, 'manifest.json'))).digest('hex');
  channel.versions.push({ version, restart: files.some(isCold) ? 'cold' : 'hot', manifestSha256: mh, createdAt: man.createdAt, files: man.files.length });
  channel.latest = version; writeJson(path.join(OUT, 'channel.json'), channel); try { require_chmod(path.join(OUT, version)); } catch {}
  console.log(JSON.stringify({ built: version, restart: files.some(isCold) ? 'cold' : 'hot', dir: out }));
} else if (cmd === 'check') console.log(JSON.stringify(updater().check(p1)));
else if (cmd === 'apply') {
  const r = await updater().apply(p1, { smoke });
  if (r.ok) setPlatform(p1);
  if (r.ok) { const c = updater().check; const m = readJson(path.join(p1, 'manifest.json'), { files: [] });
    if (m.files.some(f => isCold(f.path))) writeJson(path.join(STATE, 'pending-restart.json'), { version: m.version, at: new Date().toISOString() });
    requestRestart(m.version, m.files.some(f => isCold(f.path)) ? 'cold' : 'hot'); }
  if (!r.ok && /смоук/.test(JSON.stringify(r))) { // откат уже сделан updater'ом; стопорим цепочку (HOLD канала), если канал на этом хосте
    const cf = path.join(OUT, 'channel.json'), ch = readJson(cf, null); if (ch) { ch.hold = true; writeJson(cf, ch); r.hold = true; } }
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'pull') {
  // NOA_URL=https://host/noa-updates ; NOA_MODE=check|apply (деф. check). Окно рестарта для cold — решает вызывающий (NOA_ALLOW_COLD=1).
  pendingNow(); const base = (process.env.NOA_URL || '').replace(/\/$/, ''); if (!base) throw new Error('нужен NOA_URL');
  const mode = process.env.NOA_MODE || 'check';
  const SEEN = process.env.NOA_SEEN || '/srv/noa-updates/seen.jsonl';
  const log = o => { const rec = { at: new Date().toISOString(), mode, ...o }; console.log(JSON.stringify(rec));
    if (/^(установлено|ошибка|отказ проверки|cold|hold|подготовлено)/.test(String(o.result))) { // журнал «кто что поставил» — сеть пишет сама
      const row = JSON.stringify({ network: process.env.NOA_NETWORK || 'vps1', version: o.version, at: rec.at, result: o.result, ok: o.result === 'установлено', error: /^(ошибка|отказ)/.test(o.result) ? (o.reason || o.error || o.result) : undefined }) + '\n';
      try { fs.appendFileSync(SEEN, row); } catch {}
      if (process.env.NOA_SEEN_URL) fetch(process.env.NOA_SEEN_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: row, signal: AbortSignal.timeout(8000) }).catch(() => {}); } };
  const get = async (u, bin) => { const r = await fetch(u, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(u + ' → ' + r.status); return Buffer.from(await r.arrayBuffer()); };
  // рассылки «что нового» (#129): отдельный ключ и доверие; идут и при hold канала; ошибка не мешает обновлениям
  try { const { pullAnnounce } = await import('/opt/noa/noa-autoupd/announce/announce.mjs');
    const r = await pullAnnounce({ base, network: process.env.NOA_NETWORK || 'vps1', trustedFile: process.env.NOA_TRUST_ANNOUNCE || '/root/.noa-keys/trusted-announce.pub', stateDir: STATE, get });
    if (r.applied?.length || r.skipped?.length) console.log(JSON.stringify({ announce: { applied: r.applied.map(x => x.id || x), skipped: r.skipped } })); } catch (e) { if (!/404/.test(e.message)) console.log(JSON.stringify({ announce: 'ошибка: ' + e.message })); }
  const ch = JSON.parse((await get(base + '/channel.json')).toString());
  const cur = updater().version();
  if (ch.hold) { log({ result: 'hold', latest: ch.latest }); process.exit(0); }
  const skipF = path.join(STATE, 'skipped-newer.json'), skipped = readJson(skipF, []); // версии, отклонённые как «локально новее», при наличии более новой в канале
  const next = ch.versions.filter(v => cmpVer(v.version, cur) > 0 && !skipped.includes(v.version)).sort((a, b) => cmpVer(a.version, b.version))[0];
  if (!next) { log({ result: 'актуально', installed: cur }); process.exit(0); }
  for (const n of fs.readdirSync(os.tmpdir())) if (n.startsWith('noa-pull-')) { try { const p = path.join(os.tmpdir(), n); if (Date.now() - fs.statSync(p).mtimeMs > 3600e3) fs.rmSync(p, { recursive: true, force: true }); } catch {} }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noa-pull-'));
  const done = c => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(c); }; // process.exit обходит finally — раньше папки noa-pull-* копились в /tmp
  try {
    const mb = await get(`${base}/${next.version}/manifest.json`);
    if (createHash('sha256').update(mb).digest('hex') !== next.manifestSha256) throw new Error('manifest.json не совпал с channel.json');
    fs.writeFileSync(path.join(dir, 'manifest.json'), mb);
    for (const n of ['manifest.sig', 'signer.pub']) fs.writeFileSync(path.join(dir, n), await get(`${base}/${next.version}/${n}`));
    const man = JSON.parse(mb.toString());
    for (const f of man.files) { if (f.path.includes('..') || path.isAbsolute(f.path)) throw new Error('путь ' + f.path); if (f.path.startsWith('@modules/')) throw new Error('модули не приходят из канала (только через каталог): ' + f.path); const d = path.join(dir, 'files', f.path); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.writeFileSync(d, await get(`${base}/${next.version}/files/${f.path}`)); }
    const c = updater().check(dir);
    if (!c.ok) { log({ result: 'отказ проверки', version: next.version, reason: c.reason }); done(1); }
    // защита «локально новее» (инцидент 0.0.17, 04.11.2026): пакет не затирает файл, изменённый после сборки пакета и отличающийся от него. VPS1 — по умолчанию; сети — NOA_PROTECT_NEWER=1.
    if (process.env.NOA_PROTECT_NEWER === '1' || (process.env.NOA_PROTECT_NEWER !== '0' && (process.env.NOA_NETWORK || 'vps1') === 'vps1')) {
      const built = Date.parse(man.createdAt) || 0, newer = [];
      for (const f of man.files) { const t = absOf(f.path); if (!fs.existsSync(t)) continue;
        const sha = b => createHash('sha256').update(b).digest('hex');
        if (fs.statSync(t).mtimeMs > built && sha(fs.readFileSync(t)) !== sha(fs.readFileSync(path.join(dir, 'files', f.path)))) newer.push(f.path); }
      if (newer.length && ch.versions.some(v => cmpVer(v.version, next.version) > 0)) { writeJson(skipF, [...skipped, next.version]); log({ result: 'отказ проверки', version: next.version, reason: 'пропущена: локальные файлы новее (' + newer.join(', ') + '); берём более новую версию канала' }); done(0); }
      if (newer.length) { log({ result: 'отказ проверки', version: next.version, reason: 'локальные файлы новее пакета (пересоберите пакет из живого дерева): ' + newer.join(', ') }); done(1); }
    }
    if (mode === 'stage') { // пакет проверен и ждёт решения пользователя/простоя (update-ux.mjs)
      const sd = path.join(STATE, 'staged', next.version); fs.rmSync(sd, { recursive: true, force: true }); fs.mkdirSync(path.dirname(sd), { recursive: true }); fs.cpSync(dir, sd, { recursive: true });
      writeJson(path.join(STATE, 'update-ready.json'), { pkgDir: sd, version: next.version, restart: next.restart, at: new Date().toISOString() });
      log({ result: 'подготовлено (stage)', version: next.version, restart: next.restart }); done(0); }
    if (mode !== 'apply') { log({ result: 'готово к установке (check-only)', version: next.version, restart: next.restart, installed: cur }); done(0); }
    if (next.restart === 'cold' && process.env.NOA_ALLOW_COLD !== '1') { log({ result: 'cold: ждёт окна рестарта', version: next.version }); done(0); }
    const r = await updater().apply(dir, { smoke });
    if (r.ok && next.restart === 'cold') writeJson(path.join(STATE, 'pending-restart.json'), { version: next.version, at: new Date().toISOString() });
    if (r.ok) setPlatform(dir);
    if (r.ok) requestRestart(next.version, next.restart);
    log({ result: r.ok ? 'установлено' : 'ошибка', version: next.version, ...r }); done(r.ok ? 0 : 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
else if (cmd === 'hold') { // hold on|off — один общий флаг канала
  const f = path.join(OUT, 'channel.json'), ch = readJson(f, null); if (!ch || !['on', 'off'].includes(p1)) { console.error('usage: hold on|off'); process.exit(2); }
  ch.hold = p1 === 'on'; writeJson(f, ch); console.log(JSON.stringify({ hold: ch.hold })); }
else if (cmd === 'rollback') console.log(JSON.stringify(updater().rollback()));
else if (cmd === 'status') console.log(JSON.stringify({ installed: updater().version(), pendingRestart: pendingNow(), channel: readJson(path.join(OUT, 'channel.json'), null)?.latest }));
else { console.log('команды: keygen build check apply rollback status'); process.exit(2); }
