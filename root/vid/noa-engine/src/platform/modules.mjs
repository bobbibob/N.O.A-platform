// Загрузчик модулей платформы. Скелет не знает о конкретных модулях: он ставит .age, монтирует их маршруты
// /api/modules/<id>/* и статику /modules/<id>/*, отдаёт список вкладок для UI. Модуль = подписанный .age (kind=module).
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectAge } from './age.mjs';

export const CORE_API = 2;
const RESERVED_PREFIX = ['/api/', '/modules/', '/attachments/', '/files/'];
const DENY_UNDER_MOUNT = ['/api', '/attachments', '/files', '/modules'];
const isDenied = (p, list) => list.some(d => p === d || p.startsWith(d + '/'));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const vcmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const err = (status, message) => Object.assign(new Error(message), { status });
const PROTECTED = new Set(['list', 'install']);

// platform — узкий фасад ядра для модулей (агенты, пути, журнал); модуль не получает req/res сервера и реестр напрямую.
export function createModules({ dataDir, trusted = () => new Set(), platform = {}, log = () => {}, allowUnsignedUi = false }) {
  const root = path.join(dataDir, 'modules'), stateFile = path.join(root, 'state.json');
  let state = {}; let keyCache = new Set(); const trustedNow = () => new Set([...trusted(), ...keyCache]); const live = new Map(); // id -> { manifest, dir, routes: [{method, re, keys, handler}] }
  const save = async () => { await fs.mkdir(root, { recursive: true, mode: 0o700 }); const t = stateFile + '.tmp'; await fs.writeFile(t, JSON.stringify(state, null, 2), { mode: 0o600 }); await fs.rename(t, stateFile); };

  const SECRET = '********';
  const schemaOf = manifest => Array.isArray(manifest?.settings) ? manifest.settings.filter(f => f && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(f.key)) : [];
  const effectiveSettings = (id, manifest) => { const out = {}; for (const f of schemaOf(manifest)) out[f.key] = state[id]?.settings?.[f.key] ?? f.default ?? (f.type === 'bool' ? false : ''); return out; };
  const manifestOf = async id => live.get(id)?.manifest || JSON.parse(await fs.readFile(path.join(root, id, state[id].version, 'module.json'), 'utf8'));
  function coerce(f, v) {
    if (f.type === 'bool') return v === true || v === 'true';
    if (f.type === 'number') { const n = Number(v); if (!Number.isFinite(n) || (f.min != null && n < f.min) || (f.max != null && n > f.max)) throw err(400, `Поле «${f.label || f.key}»: неверное число.`); return n; }
    if (f.type === 'select') { if (!(f.options || []).some(o => String(o.value ?? o) === String(v))) throw err(400, `Поле «${f.label || f.key}»: недопустимое значение.`); return String(v); }
    const t = String(v ?? ''); if (t.length > 2000) throw err(400, `Поле «${f.label || f.key}» слишком длинное.`); return t;
  }
  async function activate(id) {
    const st = state[id]; if (!st?.enabled) return;
    const dir = path.join(root, id, st.version); const manifest = JSON.parse(await fs.readFile(path.join(dir, 'module.json'), 'utf8'));
    const mod = { manifest, dir, routes: [], mw: [], mounts: [], overrides: new Map() }; const need2 = what => { if (!(manifest.requires?.core >= 2)) throw new Error(`${what} требует requires.core: 2 в module.json`); };
    if (manifest.server) {
      const api = { id, version: manifest.version, dataDir: path.join(root, id, 'data'), platform, log: (...a) => log(`[module ${id}]`, ...a),
        settings: () => effectiveSettings(id, manifest), onSettings(cb) { mod.onSettings = cb; },
        route(method, pattern, handler) { const keys = []; const re = new RegExp('^' + pattern.replace(/\/:([A-Za-z]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '$'); mod.routes.push({ method: method.toUpperCase(), re, keys, handler }); } };
      Object.assign(api, {
        secretsDir: path.join(root, id, 'data', 'secrets'),
        // Middleware до роутинга ядра: fn(req,res) -> true, если запрос обработан. По умолчанию fail-closed: ошибка = 500, запрос не уходит дальше.
        use(fn, o = {}) { need2('api.use'); if (typeof fn !== 'function') throw new Error('use: нужна функция'); mod.mw.push({ fn, paths: o.paths || null, failOpen: o.failOpen === true }); },
        // Корневой префикс /name/: статика из каталога модуля (staticDir), свой handler, иначе проброс в ядро со срезанным префиксом.
        mount(prefix, o = {}) {
          need2('api.mount'); if (!/^\/[a-z0-9][a-z0-9-]*\/$/.test(prefix) || RESERVED_PREFIX.includes(prefix)) throw new Error(`mount: недопустимый префикс ${prefix}`);
          for (const [oid, om] of live) for (const x of om.mounts) if (x.prefix === prefix && oid !== id) throw new Error(`mount: префикс ${prefix} занят модулем ${oid}`);
          const staticDir = o.staticDir ? path.resolve(dir, o.staticDir) : null; if (staticDir && !staticDir.startsWith(dir + path.sep)) throw new Error('mount: staticDir вне модуля');
          mod.mounts.push({ prefix, staticDir, handler: o.handler || null, proxy: o.proxy !== false, headers: o.headers || {}, deny: [...DENY_UNDER_MOUNT, ...(o.deny || [])], index: o.index || 'index.html' });
        },
        // Подмена отдельных файлов статики ядра файлами модуля: { '/app.js': 'ui/app.js' }. /api, /attachments, /files подменять нельзя.
        override(map) { need2('api.override'); for (const [url, rel] of Object.entries(map)) { if (!url.startsWith('/') || isDenied(url, DENY_UNDER_MOUNT)) throw new Error(`override: недопустимый путь ${url}`); const f = path.resolve(dir, rel); if (!f.startsWith(dir + path.sep)) throw new Error('override: файл вне модуля'); mod.overrides.set(url, f); } },
      });
      await fs.mkdir(api.dataDir, { recursive: true, mode: 0o700 }); await fs.mkdir(api.secretsDir, { recursive: true, mode: 0o700 }); await fs.chmod(api.secretsDir, 0o700).catch(() => {});
      const imported = await import(pathToFileURL(path.join(dir, manifest.server)).href + '?v=' + Date.now());
      if (typeof imported.default !== 'function') throw new Error('server должен экспортировать default function register(api)');
      await imported.default(api);
    }
    live.set(id, mod);
  }

  const fixCookie = (c, prefix) => String(c).replace(/;\s*Path=([^;]*)/i, (_, v) => `; Path=${v.startsWith('/') && !v.startsWith(prefix) ? prefix.slice(0, -1) + v : v}`);
  async function runMount(mt, mod, req, res, url, coreHandle) {
    for (const [k, v] of Object.entries(mt.headers)) res.setHeader(k, v);
    const rel = decodeURIComponent(url.pathname.slice(mt.prefix.length - 1)); // начинается с '/'
    if (rel.split('/').includes('..') || rel.includes('\0')) { res.writeHead(400).end(); return; }
    if (isDenied(rel, mt.deny)) { res.writeHead(404).end(); return; }
    if (mt.handler && await mt.handler(req, res, { rel, url }) === true) return;
    if (mt.staticDir && (req.method === 'GET' || req.method === 'HEAD')) {
      let file = path.join(mt.staticDir, rel.endsWith('/') ? rel + mt.index : rel);
      if (file.startsWith(mt.staticDir + path.sep)) { try { const data = await fs.readFile(file); res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); res.end(req.method === 'HEAD' ? undefined : data); return; } catch { /* дальше в ядро */ } }
    }
    if (!mt.proxy) { res.writeHead(404).end(); return; }
    const pfx = mt.prefix, wh = res.writeHead.bind(res);
    const fix = () => { const loc = res.getHeader('location'); if (typeof loc === 'string' && loc.startsWith('/') && !loc.startsWith('//') && !loc.startsWith(pfx)) res.setHeader('location', pfx.slice(0, -1) + loc); const sc = res.getHeader('set-cookie'); if (sc) res.setHeader('set-cookie', [].concat(sc).map(c => fixCookie(c, pfx))); };
    res.writeHead = (code, ...a) => { const h = a.find(x => x && typeof x === 'object' && !Array.isArray(x)); if (h) for (const k of Object.keys(h)) { if (/^location$/i.test(k)) { res.setHeader('location', h[k]); delete h[k]; } else if (/^set-cookie$/i.test(k)) { res.setHeader('set-cookie', h[k]); delete h[k]; } } fix(); return wh(code, ...a); };
    req.url = rel + url.search;
    await coreHandle(req, res);
  }

  return {
    async init() {
      keyCache = new Set((await this.trustedKeys()).map(k => k.signer));
      try { state = JSON.parse(await fs.readFile(stateFile, 'utf8')); } catch { state = {}; }
      for (const id of Object.keys(state)) { try { await activate(id); } catch (e) { log(`[module ${id}] не запущен: ${e.message}`); state[id].error = e.message; } }
    },
    // Доверенные ключи: файл trusted-keys.json в dataDir/modules; добавляет админ явно (отпечаток показывается в предпросмотре).
    async trustedKeys() { try { return JSON.parse(await fs.readFile(path.join(root, 'trusted-keys.json'), 'utf8')); } catch { return []; } },
    async trust(signer, label = '') { if (!/^[0-9a-f]{16}$/.test(signer)) throw err(400, 'Некорректный отпечаток ключа.'); const k = (await this.trustedKeys()).filter(x => x.signer !== signer); k.push({ signer, label, added: new Date().toISOString() }); keyCache = new Set(k.map(x => x.signer)); await fs.mkdir(root, { recursive: true, mode: 0o700 }); await fs.writeFile(path.join(root, 'trusted-keys.json'), JSON.stringify(k, null, 2), { mode: 0o600 }); return k; },
    async untrust(signer) { const k = (await this.trustedKeys()).filter(x => x.signer !== signer); keyCache = new Set(k.map(x => x.signer)); await fs.writeFile(path.join(root, 'trusted-keys.json'), JSON.stringify(k, null, 2), { mode: 0o600 }); return k; },
    list() {
      return Object.entries(state).map(([id, s]) => { const m = live.get(id)?.manifest; return { id, version: s.version, enabled: !!s.enabled, running: live.has(id), title: m?.title || s.title || id, description: m?.description || s.description || '', icon: m?.icon || s.icon || '🧩', signer: s.signer, trusted: s.trusted, hasServer: !!(m?.server ?? s.hasServer), error: s.error, previous: s.previous || null, settingsSchema: schemaOf(m).map(f => ({ ...f, default: f.type === 'secret' ? undefined : f.default })), settings: Object.fromEntries(Object.entries(effectiveSettings(id, m)).map(([k, v]) => [k, schemaOf(m).find(f => f.key === k)?.type === 'secret' && v ? SECRET : v])) }; });
    },
    // Вкладки для UI: фронтенд подгружает ui.script и вставляет панель в раздел.
    ui() {
      return [...live.values()].filter(m => m.manifest.ui).map(m => { const u = m.manifest.ui, base = `/modules/${m.manifest.id}/`; return { id: m.manifest.id, title: m.manifest.title, icon: m.manifest.icon || '🧩', tab: u.tab || null, script: u.script ? base + u.script : null, css: u.css ? base + u.css : null, html: u.html ? base + u.html : null, version: m.manifest.version }; });
    },
    preview(buf) {
      const r = inspectAge(buf, { trusted: trustedNow() }); if (r.manifest.kind !== 'module') throw err(400, 'Это не модуль (kind=module).');
      const cur = state[r.manifest.id];
      return { manifest: r.manifest, signature: r.signature, installed: cur?.version || null, files: Object.keys(r.manifest.files).length, needsTrust: !!r.manifest.server && !r.signature.trusted };
    },
    async install(buf, { confirmUntrusted = false } = {}) {
      const r = inspectAge(buf, { trusted: trustedNow() }); const m = r.manifest;
      if (m.kind !== 'module') throw err(400, 'Это не модуль (kind=module).');
      if (m.requires?.core && m.requires.core > CORE_API) throw err(409, `Модулю нужна версия ядра ${m.requires.core}, у вас ${CORE_API}. Обновите платформу.`);
      if (PROTECTED.has(m.id)) throw err(400, 'Зарезервированный id.');
      if (m.server && !r.signature.trusted) throw err(403, 'Модуль с серверным кодом должен быть подписан доверенным ключом.');
      if (!m.server && !r.signature.trusted && !(allowUnsignedUi || confirmUntrusted)) throw err(403, 'Модуль не подписан доверенным ключом; подтвердите установку явно.');
      for (const f of [m.server, m.ui?.script, m.ui?.css, m.ui?.html].filter(Boolean)) if (!r.entries.has(f)) throw err(400, `В архиве нет ${f}`);
      const cur = state[m.id]; if (cur && vcmp(m.version, cur.version) <= 0 && cur.version === m.version) throw err(409, 'Эта версия уже установлена.');
      const dir = path.join(root, m.id, m.version); await fs.rm(dir, { recursive: true, force: true });
      for (const [name, data] of r.entries) { const dest = path.join(dir, name); if (!dest.startsWith(dir + path.sep)) throw err(400, 'Недопустимый путь.'); await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 }); await fs.writeFile(dest, data, { mode: 0o600 }); }
      const prev = cur ? { version: cur.version, enabled: cur.enabled } : null;
      live.delete(m.id);
      state[m.id] = { version: m.version, enabled: true, installedAt: new Date().toISOString(), signer: r.signature.signer, trusted: r.signature.trusted, title: m.title, description: m.description, icon: m.icon, hasServer: !!m.server, previous: prev && prev.version };
      try { await activate(m.id); } catch (e) {
        if (prev) { state[m.id] = { ...cur }; await activate(m.id).catch(() => {}); } else delete state[m.id];
        await fs.rm(dir, { recursive: true, force: true }); await save(); throw err(500, `Модуль не запустился, установка отменена: ${e.message}`);
      }
      await save(); return this.list().find(x => x.id === m.id);
    },
    async setEnabled(id, enabled) { if (!state[id]) throw err(404, 'Модуль не найден.'); state[id].enabled = !!enabled; delete state[id].error; live.delete(id); if (enabled) await activate(id); await save(); return this.list().find(x => x.id === id); },
    async getSettings(id) { if (!state[id]) throw err(404, 'Модуль не найден.'); const m = await manifestOf(id); return { schema: schemaOf(m), values: this.list().find(x => x.id === id).settings }; },
    async setSettings(id, values = {}) {
      if (!state[id]) throw err(404, 'Модуль не найден.'); const m = await manifestOf(id); const next = { ...(state[id].settings || {}) };
      for (const f of schemaOf(m)) { if (!(f.key in values)) continue; if (f.type === 'secret' && values[f.key] === SECRET) continue; next[f.key] = coerce(f, values[f.key]); }
      state[id].settings = next; await save();
      try { await live.get(id)?.onSettings?.(effectiveSettings(id, m)); } catch (e) { log(`[module ${id}] onSettings: ${e.message}`); }
      return this.list().find(x => x.id === id);
    },
    async rollback(id) { const s = state[id]; if (!s?.previous) throw err(409, 'Нет предыдущей версии.'); try { await fs.access(path.join(root, id, s.previous)); } catch { throw err(409, 'Файлы предыдущей версии удалены.'); } live.delete(id); state[id] = { ...s, version: s.previous, previous: null }; await activate(id); await save(); return this.list().find(x => x.id === id); },
    // Удаление не стирает data/ модуля (его данные), если не попросили purge.
    async remove(id, { purge = false } = {}) { if (!state[id]) throw err(404, 'Модуль не найден.'); live.delete(id); delete state[id]; for (const e of await fs.readdir(path.join(root, id)).catch(() => [])) if (e !== 'data' || purge) await fs.rm(path.join(root, id, e), { recursive: true, force: true }); await save(); },
    // Точка входа до роутинга ядра (server.mjs): true = запрос обработан модулем. coreHandle(req,res) — исходный обработчик ядра.
    async intercept(req, res, coreHandle) {
      if (!live.size) return false;
      let url; try { url = new URL(req.url, 'http://x'); } catch { return false; }
      const p = url.pathname;
      for (const [mid, mod] of live) for (const w of mod.mw) {
        if (w.paths && !w.paths.some(x => p === x || p.startsWith(x))) continue;
        try { if (await w.fn(req, res) === true) return true; } catch (e) {
          log(`[module ${mid}] middleware: ${e.stack || e}`);
          if (!w.failOpen) { if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'Ошибка модуля (запрос отклонён).' })); return true; }
        }
      }
      if (req.method === 'GET' || req.method === 'HEAD') for (const mod of live.values()) { const f = mod.overrides.get(p); if (f) { try { const data = await fs.readFile(f); res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); res.end(req.method === 'HEAD' ? undefined : data); return true; } catch { return false; } } }
      for (const [mid, mod] of live) for (const mt of mod.mounts) {
        if (p !== mt.prefix.slice(0, -1) && !p.startsWith(mt.prefix)) continue;
        if (p === mt.prefix.slice(0, -1)) { res.writeHead(308, { location: mt.prefix + url.search }); res.end(); return true; }
        try { await runMount(mt, mod, req, res, url, coreHandle); } catch (e) { log(`[module ${mid}] mount: ${e.stack || e}`); if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'Ошибка модуля.' })); }
        return true;
      }
      return false;
    },
    // HTTP: возвращает true, если запрос обработан. Ошибки модуля изолируются (500), ядро не падает.
    async handle(req, res, url, helpers = {}) {
      const p = url.pathname; let m;
      if ((m = /^\/modules\/([a-z][a-z0-9-]*)\/(.+)$/.exec(p)) && req.method === 'GET') {
        const mod = live.get(m[1]); if (!mod) return false;
        const rel = decodeURIComponent(m[2]); if (rel.startsWith('server/') || rel === 'module.json' || rel === 'module.sig') { res.writeHead(404).end(); return true; }
        const file = path.join(mod.dir, rel); if (!file.startsWith(mod.dir + path.sep)) { res.writeHead(400).end(); return true; }
        try { const data = await fs.readFile(file); res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }).end(data); } catch { res.writeHead(404).end(); }
        return true;
      }
      if (!(m = /^\/api\/modules\/([a-z][a-z0-9-]*)(\/.*)?$/.exec(p))) return false;
      const mod = live.get(m[1]); if (!mod) return false;
      const sub = m[2] || '/';
      for (const r of mod.routes) {
        if (r.method !== req.method) continue; const mm = r.re.exec(sub); if (!mm) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(mm[i + 1])]));
        try { await r.handler({ req, res, url, params, ...helpers }); } catch (e) { log(`[module ${mod.manifest.id}] ${e.stack || e}`); if (!res.headersSent) res.writeHead(e.status || 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e.status ? e.message : 'Ошибка модуля.' })); }
        return true;
      }
      return false;
    },
  };
}
