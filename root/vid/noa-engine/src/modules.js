import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
// Платформа модулей `.age` (zip: module.json, icon.*, файлы, entry). Реестр: <home>/modules/<id>/ + <home>/modules.json.
// Наши модули без ограничений (решение владельца 20.10): права в манифесте — только информационные.
// Установку делает человек (UI/CLI); агентам инструмент установки не выдаётся.

// ---- минимальный zip (stored/deflate) ----
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export function zipPack(files) { // { 'a/b.txt': Buffer|string }
  const parts = [], central = []; let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const raw = Buffer.from(data), def = zlib.deflateRawSync(raw), useDef = def.length < raw.length, body = useDef ? def : raw;
    const nm = Buffer.from(name), crc = crc32(raw), method = useDef ? 8 : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nm, body); central.push(ch, nm); off += 30 + nm.length + body.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
export function zipUnpack(buf, { maxFiles = 2000, maxBytes = 200e6 } = {}) {
  let e = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('Это не zip-архив модуля');
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16), total = 0; const out = {};
  if (n > maxFiles) throw new Error('Слишком много файлов в модуле');
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Повреждён zip');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
    const ln = buf.readUInt16LE(lo + 26), lx = buf.readUInt16LE(lo + 28), start = lo + 30 + ln + lx, body = buf.subarray(start, start + csize);
    if (name.endsWith('/')) continue;
    if (name.includes('..') || name.startsWith('/') || name.includes('\\')) throw new Error('Недопустимый путь в модуле: ' + name);
    const data = method === 8 ? zlib.inflateRawSync(body) : body; total += data.length;
    if (total > maxBytes) throw new Error('Модуль слишком большой');
    out[name] = Buffer.from(data);
  }
  return out;
}

// ---- манифест ----
const safeFile = f => typeof f === 'string' && f && !f.includes('..') && !path.isAbsolute(f);
const POSITIONS = ['beforeend', 'afterbegin', 'beforebegin', 'afterend'];
// web: { static: {"/url": "файл"}, styles: ["/url"], scripts: ["/url"], fragments: [{mount: "css-селектор", position, file}] } — веб-часть модуля.
export function validateWeb(w) {
  if (w == null) return null;
  if (typeof w !== 'object') throw new Error('module.json: web — объект');
  const urlOk = u => typeof u === 'string' && /^\/(?!\/)[^\s?#]*$/.test(u) && !u.startsWith('/api/') && !u.includes('..');
  const out = { static: {}, styles: [], scripts: [], fragments: [] };
  for (const [u, f] of Object.entries(w.static ?? {})) { if (!urlOk(u) || !safeFile(f)) throw new Error('module.json: web.static ' + u); out.static[u] = f; }
  for (const k of ['styles', 'scripts']) for (const u of w[k] ?? []) { if (!urlOk(u) || !(u in out.static)) throw new Error(`module.json: web.${k}: ${u} нет в web.static`); out[k].push(u); }
  for (const fr of w.fragments ?? []) {
    if (!fr || typeof fr.mount !== 'string' || fr.mount.length > 200 || !safeFile(fr.file) || !POSITIONS.includes(fr.position ?? 'beforeend')) throw new Error('module.json: web.fragments');
    out.fragments.push({ mount: fr.mount, position: fr.position ?? 'beforeend', file: fr.file });
  }
  return out;
}
const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
// minPlatform: семвер платформы (поле `platform` в installed.json/manifest релиза). Сети по именам не различаются.
const SEMVER = /^\d+\.\d+\.\d+$/;
const semParts = v => String(v).split('.').map(Number);
export const semCmp = (a, b) => { const x = semParts(a), y = semParts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; };
// -> null если можно ставить, иначе текст отказа. platform: версия платформы или null/'' если не подтверждена.
export function platformProblem(m, platform) {
  const need = m?.minPlatform; if (!need) return null;
  if (!platform || !SEMVER.test(String(platform))) return `Платформа не подтверждена, обновите её (модулю ${m.name ?? m.id} нужна платформа не ниже ${need}).`;
  return semCmp(platform, need) < 0 ? `Нужно обновить платформу до ${need} (сейчас ${platform}), затем установите «${m.name ?? m.id}».` : null;
}
export function validateManifest(m) {
  if (!m || typeof m !== 'object') throw new Error('module.json: нет объекта');
  if (!ID.test(m.id ?? '')) throw new Error('module.json: id — a-z, 0-9, дефис');
  if (!m.name || typeof m.name !== 'string') throw new Error('module.json: нет name');
  if (!/^\d+\.\d+\.\d+/.test(m.version ?? '')) throw new Error('module.json: version вида 1.0.0');
  for (const k of ['icon', 'entry']) if (m[k] && (m[k].includes('..') || path.isAbsolute(m[k]))) throw new Error(`module.json: недопустимый ${k}`);
  const bt = m.ui?.button; // кнопка в шапке: { label, href } — href только локальный путь
  if (bt && (typeof bt.label !== 'string' || bt.label.length > 30 || typeof bt.href !== 'string' || !/^\/(?!\/)/.test(bt.href))) throw new Error('module.json: ui.button — label ≤30 и href вида /путь');
  const web = validateWeb(m.web);
  if (m.minPlatform != null && !SEMVER.test(String(m.minPlatform))) throw new Error('module.json: minPlatform вида 1.2.3');
  return { id: m.id, ...(m.minPlatform ? { minPlatform: String(m.minPlatform) } : {}), name: m.name, web, ui: bt ? { button: { label: bt.label, href: bt.href } } : {}, version: m.version, description: m.description ?? '', author: m.author ?? '', icon: m.icon ?? null, entry: m.entry ?? null,
    permissions: Array.isArray(m.permissions) ? m.permissions.map(String) : [], settings: m.settings ?? {}, kind: m.kind ?? 'module', builtin: false };
}

// ---- реестр ----
export function createModules(home, { builtins = [], now = Date.now, platformVersion = null } = {}) { // platformVersion: () => 'x.y.z'|null
  const dir = path.join(home, 'modules'), file = path.join(home, 'modules.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const save = s => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(file, JSON.stringify(s, null, 1)); };
  const iconOf = (m, id) => { if (!m.icon) return null; try { const b = fs.readFileSync(path.join(dir, id, m.icon)); return `data:${/\.svg$/i.test(m.icon) ? 'image/svg+xml' : 'image/png'};base64,${b.toString('base64')}`; } catch { return null; } };
  const readManifest = id => JSON.parse(fs.readFileSync(path.join(dir, id, 'module.json'), 'utf8'));
  // list() синхронно читает и валидирует все module.json и кодирует иконки в base64 — под нагрузкой это ~28% CPU веба
  // (gate → refresh на каждом запросе). Кеш по сигнатуре mtime/size реестра и манифестов + полный пересчёт раз в 30 с.
  let cache = null, cacheSig = '', cacheAt = 0;
  const sigOf = () => { const s = f => { try { const x = fs.statSync(f); return x.mtimeMs + ':' + x.size; } catch { return '-'; } };
    const st = load(); return s(file) + '|' + Object.keys(st).map(id => id + '=' + s(path.join(dir, id, 'module.json'))).join(','); };
  const drop = () => { cache = null; };
  function list() {
    const sig = sigOf();
    if (!cache || sig !== cacheSig || now() - cacheAt > 30000) { cache = listRaw(); cacheSig = sig; cacheAt = now(); }
    return cache.map(m => ({ ...m }));
  }
  function listRaw() {
    const st = load(), out = builtins.map(b => ({ ...b, builtin: true, enabled: st[b.id]?.enabled ?? true, settings: st[b.id]?.values ?? {}, icon: b.icon ?? null }));
    for (const id of Object.keys(st)) { if (builtins.some(b => b.id === id)) continue;
      try {
        const m = validateManifest(readManifest(id)); if (!m.ui.button) m.ui = { button: { label: m.name.slice(0, 30), href: `/modules/view.html?id=${encodeURIComponent(m.id)}`, auto: true } };
        const has = f => fs.existsSync(path.join(dir, id, f));
        const missing = [...(m.entry && !has(m.entry) ? [m.entry] : []), ...(m.icon && !has(m.icon) ? [m.icon] : []), ...[...Object.values(m.web?.static ?? {}), ...(m.web?.fragments ?? []).map(x => x.file)].filter(f => !has(f))];
        out.push({ ...m, enabled: st[id].enabled, values: st[id].values ?? {}, icon: iconOf(m, id), installedAt: st[id].at, ...(missing.length ? { broken: true, problem: `не хватает файлов: ${missing.join(', ')}` } : {}) });
      } catch (e) { console.error(`modules: битый module.json у ${id}: ${e.message}`); } }
    return out;
  }
  function install(archive, { enable = true } = {}) { // Buffer .age | base64url-код AGE1.
    const buf = Buffer.isBuffer(archive) ? archive : Buffer.from(String(archive).replace(/^AGE1\./, ''), 'base64url');
    const files = zipUnpack(buf); if (!files['module.json']) throw new Error('В модуле нет module.json');
    const m = validateManifest(JSON.parse(files['module.json'].toString()));
    const pp = platformProblem(m, typeof platformVersion === 'function' ? platformVersion() : null); if (pp) throw new Error(pp);
    if (builtins.some(b => b.id === m.id)) throw new Error('id занят встроенным модулем: ' + m.id);
    if (m.entry && !files[m.entry]) throw new Error('Нет файла entry: ' + m.entry);
    if (m.icon && !files[m.icon]) throw new Error('Нет файла иконки: ' + m.icon);
    for (const f of [...Object.values(m.web?.static ?? {}), ...(m.web?.fragments ?? []).map(x => x.file)]) if (!files[f]) throw new Error('Нет файла веб-части: ' + f);
    const st = load(), target = path.join(dir, m.id); let backup = null;
    if (fs.existsSync(target)) { backup = path.join(home, 'backups', `module-${m.id}-${now()}`); fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.cpSync(target, backup, { recursive: true }); fs.rmSync(target, { recursive: true }); }
    for (const [n, d] of Object.entries(files)) { const dst = path.join(target, n); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, d); }
    st[m.id] = { enabled: enable, values: st[m.id]?.values ?? {}, at: now() }; save(st); drop();
    return { id: m.id, version: m.version, permissions: m.permissions, backup };
  }
  function uninstall(id) {
    if (builtins.some(b => b.id === id)) throw new Error('Встроенный модуль нельзя удалить, только отключить');
    const st = load(); if (!st[id]) throw new Error('Модуль не найден: ' + id);
    const backup = path.join(home, 'backups', `module-${id}-${now()}`); fs.mkdirSync(path.dirname(backup), { recursive: true });
    if (fs.existsSync(path.join(dir, id))) { fs.cpSync(path.join(dir, id), backup, { recursive: true }); fs.rmSync(path.join(dir, id), { recursive: true }); }
    delete st[id]; save(st); drop(); return { id, backup };
  }
  function setEnabled(id, on) {
    if (id === 'updates' && !on) throw new Error('Модуль «Обновление» нельзя отключить');
    const st = load(); if (!st[id] && !builtins.some(b => b.id === id)) throw new Error('Модуль не найден: ' + id);
    st[id] = { ...(st[id] ?? { values: {} }), enabled: !!on }; save(st); drop(); return { id, enabled: !!on };
  }
  function setSettings(id, values) {
    const st = load(); if (!st[id] && !builtins.some(b => b.id === id)) throw new Error('Модуль не найден: ' + id);
    st[id] = { enabled: true, ...(st[id] ?? {}), values: { ...(st[id]?.values ?? {}), ...values } }; save(st); drop(); return st[id].values;
  }
  function readme(id) { // README.md модуля/пакета (≤200 КБ) или null
    if (!/^[\w.-]+$/.test(id)) return null;
    for (const f of ['README.md', 'package/README.md', 'readme.md', 'package/readme.md']) { try { const b = fs.readFileSync(path.join(dir, id, f)); return b.subarray(0, 200 * 1024).toString('utf8'); } catch { /* next */ } }
    return null;
  }
  function exportModule(id) { // → Buffer .age
    if (builtins.some(b => b.id === id)) throw new Error('Экспорт встроенного модуля: используйте исходники ядра');
    const root = path.join(dir, id); if (!fs.existsSync(root)) throw new Error('Модуль не найден: ' + id);
    const files = {}; const walk = rel => { for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(r); else if (e.isFile() && !/\.(bak|before)(-|\.|$)/.test(e.name)) files[r] = fs.readFileSync(path.join(root, r)); } }; // D-018: резервные копии не входят в пакет
    walk(''); return zipPack(files);
  }
  async function applyAll(ctx) { // подключить включённые модули с entry: export default/apply(ctx)
    const done = [];
    for (const m of list()) { if (!m.enabled || m.builtin || !m.entry) continue;
      const mod = await import(pathToFileURL(path.join(dir, m.id, m.entry)).href + `?v=${m.version}`);
      await (mod.apply ?? mod.default)?.({ ...ctx, module: m, settings: m.values ?? {} }); done.push(m.id); }
    return done;
  }
  return { list, install, uninstall, setEnabled, setSettings, readme, exportModule, applyAll };
}
