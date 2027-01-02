// Мост «агент → реальный Chrome пользователя»: расширение опрашивает панель (long-poll), ревизор шлёт команды.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, mkdir, chmod, readdir, appendFile } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';
import { createInstagramUploads, uploadCommand } from './instagram-upload.mjs';
import { filesCommand, createBridgeFiles } from './browser-bridge-files.mjs';

const ACTIONS = new Set(['tabs', 'open', 'navigate', 'click', 'type', 'key', 'read', 'screenshot', 'eval', 'wait', 'close']);
// The extension polls every ~25 s (POLL_MS). A laptop sleep or a short network break on the user's side
// must not make the panel flicker between connected/disconnected: the alive window is deliberately
// wider than the poll cycle, so a missed cycle keeps the bridge online for the next commands.
const OPEN_GAP_MS = 30000; // техник 12.11 (P0 окна): не больше одного open за 30 с на агента
const POLL_MS = 25000, ALIVE_MS = 90000, MAX_BODY = 25 * 1024 * 1024;
const sha = s => createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

let crcTable;
function crc32(buf) {
  if (!crcTable) crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0;
}
export function makeZip(files) { // files: [{name, data:Buffer}]
  const parts = [], central = []; let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), raw = f.data, def = deflateRawSync(raw), crc = crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(0x58210000, 10); h.writeUInt32LE(crc, 14); h.writeUInt32LE(def.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(name.length, 26);
    parts.push(h, name, def);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(0x58210000, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(def.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, name); off += 30 + name.length + def.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

export function cleanCommand(b) {
  if (b?.action === 'uploadInstagramQcMp4') return uploadCommand(b);
  if (b?.action === 'uploadFile' || b?.action === 'downloadFile') return filesCommand(b);
  if (!b || typeof b !== 'object' || !ACTIONS.has(b.action)) return null;
  const c = { action: b.action };
  const str = (k, n) => { if (b[k] !== undefined) { if (typeof b[k] !== 'string' || b[k].length > n) throw new Error(k); c[k] = b[k]; } };
  const num = (k, lo, hi) => { if (b[k] !== undefined) { if (!Number.isFinite(b[k]) || b[k] < lo || b[k] > hi) throw new Error(k); c[k] = b[k]; } };
  try {
    num('tabId', 0, 2 ** 31); str('url', 4096); str('selector', 2000); str('text', 20000); str('key', 40); str('expression', 20000);
    num('x', 0, 20000); num('y', 0, 20000); num('ms', 0, 30000); num('timeout', 1000, 60000);
    if (b.mode !== undefined) { if (!['text', 'html', 'value'].includes(b.mode)) throw new Error('mode'); c.mode = b.mode; }
    if (b.fullPage !== undefined) c.fullPage = !!b.fullPage;
    if (b.submit !== undefined) c.submit = !!b.submit;
    if (['navigate', 'open'].includes(c.action) && c.url !== undefined && !/^https?:\/\//i.test(c.url)) throw new Error('url');
    if (c.action === 'navigate' && !c.url) throw new Error('url');
    if (c.action === 'click' && !c.selector && c.x === undefined) throw new Error('selector');
    if (c.action === 'type' && (c.text === undefined)) throw new Error('text');
    if (c.action === 'key' && !c.key) throw new Error('key');
    if (c.action === 'eval' && !c.expression) throw new Error('expression');
  } catch { return null; }
  return c;
}

export function createBridge(dir, { uploads = createInstagramUploads(), pollMs = POLL_MS, aliveMs = ALIVE_MS, allowLegacy = false, openGapMs = OPEN_GAP_MS } = {}) {
  const keyFile = process.env.BROWSER_BRIDGE_KEY_FILE || '/root/.config/noa/browser-bridge-key', shotDir = path.join(dir, 'shots');
  let lastSeen = 0; // последний опрос расширения
  // техник 12.11: «был на связи» переживает рестарт веба (только для status/paired; alive() и 503 по-прежнему от живого lastSeen)
  const seenFile = path.join(dir, 'last-seen.json'); let prevSeen = 0, seenSaved = 0;
  const saveSeen = () => { if (Date.now() - seenSaved < 30000) return; seenSaved = Date.now(); writeFile(seenFile, JSON.stringify({ lastSeen }), { mode: 0o600 }).catch(() => {}); };
  let uploadVersion = null; const files = createBridgeFiles();
  let queue = []; const waiters = new Map(), pending = new Map(); let seq = 0; // queue: {inst, cmd}; waiters: instanceId -> ожидающий poll
  // техник 12.11 (P0 окна): расширение стоит в нескольких профилях Chrome. Каждый экземпляр шлёт X-Bridge-Instance;
  // команды получает только выбранный (instance.json), остальные опрашивают вхолостую. Старое расширение без id = 'legacy'.
  // техник 13.11: боковая панель — кто пользуется мостом сейчас и его последняя команда (в памяти; живёт PANEL_ACTIVE_MS)
  const activity = new Map(); // имя агента -> { agent, action, at, id }
  const PANEL_ACTIVE_MS = 10 * 60 * 1000;
  const instFile = path.join(dir, 'instance.json'), instances = new Map(), lastOpen = new Map();
  const instOf = req => { const v = String(req.headers['x-bridge-instance'] || ''); return /^[\w-]{8,64}$/.test(v) ? v : 'legacy'; };
  const touch = req => { const id = instOf(req); const o = instances.get(id) || {}; instances.set(id, { ...o, seen: Date.now(), up: req.headers['x-bridge-upload-version'] === '1' || (o.up && req.method === 'POST'), ver: String(req.headers['x-bridge-ext-version'] || o.ver || '').slice(0, 20) }); return id; };
  const selectedId = async () => String((await readJson(instFile, {})).selected || '');
  // -> { id } | { error }: куда слать команду
  async function resolveTarget() {
    let sel = await selectedId();
    // 13.11: a selected instance that is not alive (reinstall gives a new id) must not swallow commands until timeout: fall back to the live ones.
    if (sel && sel !== 'legacy' && !(instances.get(sel) && Date.now() - instances.get(sel).seen < aliveMs) && [...instances].some(([k, v]) => k !== sel && Date.now() - v.seen < aliveMs)) sel = '';
    if (sel) return sel === 'legacy' && !allowLegacy ? { error: 'Выбран экземпляр без id (старое расширение): обновите расширение.' } : { id: sel };
    const live = [...instances].filter(([, v]) => Date.now() - v.seen < aliveMs).map(([k]) => k);
    const ids = live.filter(k => k !== 'legacy');
    if (ids.length === 1) return { id: ids[0] };
    if (ids.length > 1) return { error: 'Несколько экземпляров расширения (' + ids.length + '): выберите один через /api/browser-bridge/instances (select).' };
    if (live.includes('legacy')) return allowLegacy ? { id: 'legacy' } : { error: 'Подключено только старое расширение без id: обновите расширение и Reload; команды старому не отправляются.' };
    return { error: 'Расширение не на связи.' };
  }
  // техник 17.12 (задача владельца): команды видят вкладки всех живых экземпляров. Вкладка -> экземпляр: список из panel/assign (1.5.0+)
  // и вкладки из ответов (bound, tabs). tabId/закрепление агента -> тот экземпляр, где вкладка; tabs без tabId -> во все живые
  // с объединением; прочее без вкладки -> resolveTarget() как раньше (selected).
  const isLive = id => { const v = instances.get(id); return !!v && Date.now() - v.seen < aliveMs; };
  const liveTargets = () => [...instances.keys()].filter(k => isLive(k) && (k !== 'legacy' || allowLegacy));
  const hasTab = (id, tabId) => { const v = instances.get(id) || {}; return (v.tabs || []).some(t => t.tabId === tabId) || !!v.seenTabs?.includes(tabId); };
  const hasAgent = (id, agent) => (instances.get(id)?.tabs || []).some(t => t.agent === agent);
  async function routeTarget(cmd, agent) { // -> { id } | { fan: [id] } | { error }
    const live = liveTargets(), sel = await selectedId();
    if (cmd.tabId != null) {
      const hits = live.filter(id => hasTab(id, cmd.tabId));
      if (hits.length === 1) return { id: hits[0] };
      if (hits.includes(sel)) return { id: sel };
      if (hits.length > 1) return { error: 'Вкладка ' + cmd.tabId + ' есть в нескольких экземплярах (' + hits.length + '): выберите один через /api/browser-bridge/instances (select).' };
    } else if (cmd.action === 'tabs' && live.length > 1) return { fan: live };
    else {
      const hits = live.filter(id => hasAgent(id, agent));
      if (hits.includes(sel)) return { id: sel };
      if (hits.length === 1) return { id: hits[0] };
    }
    return resolveTarget();
  }
  const ready = (async () => {
    await mkdir(shotDir, { recursive: true, mode: 0o700 }); await chmod(dir, 0o700).catch(() => {});
    try { prevSeen = Number(JSON.parse(await readFile(seenFile, 'utf8')).lastSeen) || 0; } catch {}
    try { await readFile(keyFile, 'utf8'); } catch { await mkdir(path.dirname(keyFile), { recursive: true }); await writeFile(keyFile, randomBytes(24).toString('hex') + '\n', { mode: 0o600 }); }
  })();
  const apiKey = async () => (await readFile(keyFile, 'utf8')).trim();
  const keyOk = async req => { const k = String(req.headers['x-bridge-key'] || ''); return !!k && eq(sha(k), sha(await apiKey())); };
  // Права на команды (acl.json: {"mode":"off|grants"}; по умолчанию off = как раньше). В grants общий ключ = главный агент;
  // остальные ходят по личному токену (X-Bridge-Agent-Token), выданному главным; в файле хранится только sha токена.
  const aclFile = path.join(dir, 'acl.json'), grantsFile = path.join(dir, 'grants.json'), logFile = path.join(dir, 'grants.log');
  const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };
  const aclMode = async () => ((await readJson(aclFile, {})).mode === 'grants' ? 'grants' : 'off');
  const audit = (o) => appendFile(logFile, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n', { mode: 0o600 }).catch(() => {});
  async function who(req) { // -> { role:'owner'|'agent', name } | null
    if (await keyOk(req)) return { role: 'owner', name: 'main' };
    const t = String(req.headers['x-bridge-agent-token'] || ''); if (!t) return null;
    const g = (await readJson(grantsFile, { agents: {} })).agents || {};
    for (const [name, v] of Object.entries(g)) if (v.sha && eq(sha(t), v.sha)) return { role: 'agent', name };
    return null;
  }
  const alive = () => Date.now() - lastSeen < aliveMs;
  const seenAt = () => lastSeen || prevSeen;
  const readBody = (req, max = MAX_BODY) => new Promise((ok, no) => { let n = 0; const ch = []; req.on('data', d => { n += d.length; if (n > max) { no(new Error('big')); req.destroy(); } else ch.push(d); }); req.on('end', () => { try { ok(JSON.parse(Buffer.concat(ch).toString() || '{}')); } catch (e) { no(e); } }); req.on('error', no); });
  const takeFor = inst => { const i = queue.findIndex(e => e.inst === inst); return i < 0 ? null : queue.splice(i, 1)[0].cmd; };
  const flush = () => { for (const [inst, w] of waiters) { const cmd = takeFor(inst); if (cmd) { waiters.delete(inst); clearTimeout(w.t); w.res({ cmd }); } } };

  async function handle(req, res, pathname, send, extFiles, base, ctx = {}) {
    await ready;
    const m = req.method;
    // 1.5.1: файл с сервера -> расширение (file-chunk, бинарно) и скачанный файл -> сервер (download-chunk, base64); общий ключ + id команды + ref
    if (m === 'POST' && (pathname === '/api/browser-bridge/file-chunk' || pathname === '/api/browser-bridge/download-chunk')) {
      if (!await keyOk(req)) return send(res, 401, { error: 'Нет доступа.' });
      const b = await readBody(req, 2 * 1024 * 1024).catch(() => null);
      const p = b && pending.get(b.id);
      if (!p || !p.frefs?.has(b.ref)) return send(res, 404, { error: 'Transfer unavailable.' });
      try {
        if (pathname.endsWith('file-chunk')) { const bytes = await files.readChunk(b.ref, b.id, b.offset); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' }); return res.end(bytes); }
        return send(res, 200, await files.writeChunk(b.ref, b.id, b.offset, b.data, !!b.last));
      } catch (e) { return send(res, 409, { error: 'Transfer refused: ' + String(e.message || e).slice(0, 80) }); }
    }
    if (m === 'POST' && pathname === '/api/browser-bridge/upload-chunk') {
      if (!await keyOk(req)) return send(res,401,{error:'Нет доступа.'});
      const b=await readBody(req,8192).catch(()=>null);
      const p=b && pending.get(b.id);
      if (!p || p.ref !== b.ref) return send(res,404,{error:'Upload unavailable.'});
      try {
        const bytes=await uploads.chunk(b.ref,b,b.offset);
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'});
        return res.end(bytes);
      } catch { return send(res,409,{error:'Upload expired, changed or invalid range/binding.'}); }
    }
    if (m === 'GET' && pathname === '/api/browser-bridge/status') return send(res, 200, { connected: alive(), paired: seenAt() > 0, lastSeen: seenAt() ? new Date(seenAt()).toISOString() : null, pending: pending.size, uploadVersion });
    // Lightweight heartbeat: the extension pings between long polls so a single missed cycle
    // (sleep of the laptop, a network blip) never looks like a lost connection.
    if (m === 'GET' && pathname === '/api/browser-bridge/ping') {
      if (!await keyOk(req)) return send(res, 401, { error: 'Нет доступа.' });
      lastSeen = Date.now(); saveSeen(); touch(req);
      uploadVersion = req.headers['x-bridge-upload-version'] === '1' ? 1 : uploadVersion;
      return send(res, 200, { ok: true, connected: alive(), uploadVersion });
    }
    if (m === 'GET' && pathname === '/api/browser-bridge/extension.zip') {
      if (!base) return send(res, 400, { error: 'Некорректный адрес.' });
      // Решение владельца 03.11: ключ моста зашит в zip (репозиторий приватный); подставляется из серверного ключа.
      const zkey = String(await apiKey()).replace(/[^\w.-]/g, '');
      const strip = f => f.name === 'background.js' ? { ...f, data: Buffer.from(String(f.data).replace(/(const DEFAULT_KEY = )'[^']*'/, `$1'${zkey}'`)) } : f;
      const files = extFiles.filter(f => f.name !== 'config.json').map(f => ({ ...strip(f), name: 'noa-browser-bridge/' + f.name }));
      const zip = makeZip(files);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="noa-browser-bridge.zip"', 'Cache-Control': 'no-store', 'Content-Length': zip.length });
      return res.end(zip);
    }
    if (m === 'GET' && pathname === '/api/browser-bridge/poll') {
      if (!await keyOk(req)) return send(res, 401, { error: 'Нет доступа.' });
      uploadVersion = req.headers['x-bridge-upload-version'] === '1' ? 1 : null;
      lastSeen = Date.now(); saveSeen(); const inst = touch(req);
      const old = waiters.get(inst); if (old) { clearTimeout(old.t); waiters.delete(inst); old.res({ cmd: null }); }
      { const c = takeFor(inst); if (c) return send(res, 200, { cmd: c }); }
      return new Promise(done => {
        const w = { res: async v => {
          // A key may be revoked while an authenticated long-poll is waiting.
          // Never hand a subsequent command to a waiter using the old key.
          if (!await keyOk(req).catch(()=>false)) {
            if(v.cmd && pending.has(v.cmd.id))queue.unshift({ inst, cmd: v.cmd });
            send(res,401,{error:'Ключ отозван.'});done();return;
          }
          lastSeen = Date.now(); saveSeen(); send(res, 200, v); done();
        }, t: null };
        w.t = setTimeout(() => { if (waiters.get(inst) === w) waiters.delete(inst); w.res({ cmd: null }); }, pollMs); waiters.set(inst, w);
        req.on('close', () => { if (waiters.get(inst) === w) { clearTimeout(w.t); waiters.delete(inst); } done(); });
      });
    }
    if (m === 'POST' && pathname === '/api/browser-bridge/result') {
      if (!await keyOk(req)) return send(res, 401, { error: 'Нет доступа.' });
      lastSeen = Date.now(); saveSeen(); touch(req);
      const b = await readBody(req).catch(() => null); const p = b && pending.get(b.id);
      if (!p) return send(res, 404, { error: 'Команда не найдена.' });
      pending.delete(b.id);
      if (p.ref) await uploads.revoke(p.ref);
      if (b.ok && typeof b.data?.png === 'string') { const f = path.join(shotDir, `shot-${Date.now()}-${b.id}.png`); await writeFile(f, Buffer.from(b.data.png, 'base64'), { mode: 0o600 }); delete b.data.png; b.data.file = f; }
      const bd = b.bound && Number.isFinite(b.bound.tabId) ? { tabId: b.bound.tabId, host: String(b.bound.host || '').slice(0, 100) } : null, bsig = bd ? bd.tabId + '@' + bd.host : '-', iid = instOf(req), io = instances.get(iid) || {};
      const ag = p.agent || 'main', bs = { ...(io.bsigs || {}) }; // последняя использованная вкладка — по агенту: у каждого агента свои вкладки
      if (bd && bs[ag] !== undefined && bs[ag] !== bsig) await audit({ ev: 'rebind', instance: iid, ver: io.ver || null, from: bs[ag], to: bsig, agent: ag, tabId: bd.tabId });
      if (bd) bs[ag] = bsig;
      const seen = [...(bd ? [bd.tabId] : []), ...(b.ok && Array.isArray(b.data?.tabs) ? b.data.tabs.map(t => t?.tabId).filter(Number.isFinite) : [])], cur = instances.get(iid) || {}; // 17.12: какие вкладки есть в экземпляре (маршрут по tabId)
      instances.set(iid, { ...cur, bsigs: bs, ...(seen.length ? { seenTabs: [...new Set([...(cur.seenTabs || []), ...seen])].slice(-100) } : {}) });
      p.ok(b.ok ? { ok: true, data: b.data ?? null, bound: bd, ...(b.panel && typeof b.panel === 'object' ? { panel: b.panel } : {}) } : { ok: false, error: String(b.error || 'Ошибка').slice(0, 2000), bound: bd });
      return send(res, 200, { ok: true });
    }
    if (pathname === '/api/browser-bridge/instances') { // только главный (общий ключ): список экземпляров расширения и выбор активного
      if (!await keyOk(req)) return send(res, 403, { error: 'Только главный агент.' });
      if (m === 'POST') {
        const b = await readBody(req, 1024).catch(() => null) || {};
        if (b.action === 'clear') { await writeFile(instFile, '{}', { mode: 0o600 }); await audit({ ev: 'instance-clear' }); }
        else if (b.action === 'select' && /^[\w-]{4,64}$/.test(String(b.id || ''))) {
          const full = [...instances.keys()].filter(k => k === b.id || k.startsWith(b.id));
          if (full.length !== 1) return send(res, 404, { error: 'Экземпляр не найден или id неоднозначен.' });
          await writeFile(instFile, JSON.stringify({ selected: full[0], at: new Date().toISOString() }), { mode: 0o600 }); await audit({ ev: 'instance-select', id: full[0] });
        } else return send(res, 400, { error: 'action: select(id) | clear.' });
      } else if (m !== 'GET') return send(res, 405, { error: 'GET/POST.' });
      const sel = await selectedId();
      const list = [...instances].map(([id, v]) => ({ id, ver: v.ver || null, secondsAgo: Math.round((Date.now() - v.seen) / 1000), selected: id === sel, alive: isLive(id), tabs: v.tabs || [] }));
      return send(res, 200, { selected: sel || null, instances: list, tabs: list.filter(x => x.alive).flatMap(x => x.tabs.map(t => ({ ...t, instance: x.id }))) }); // 17.12: закрепления всех живых экземпляров
    }
    if (pathname === '/api/browser-bridge/panel' || pathname === '/api/browser-bridge/panel/stop' || pathname === '/api/browser-bridge/panel/message' || pathname === '/api/browser-bridge/panel/history' || pathname === '/api/browser-bridge/panel/agents' || pathname === '/api/browser-bridge/panel/assign') { // боковая панель расширения: ключ главного
      if (!await keyOk(req)) return send(res, 401, { error: 'Нужен X-Bridge-Key.' });
      const g = (await readJson(grantsFile, { agents: {} })).agents || {}, mode = await aclMode();
      if (m === 'GET' && pathname.endsWith('/panel')) {
        const now = Date.now(), recent = [...activity.values()].filter(a => now - a.at < PANEL_ACTIVE_MS && (a.agent === 'main' || g[a.agent])).sort((a, b) => b.at - a.at)[0] || null;
        const granted = Object.keys(g), name = recent?.agent || (granted.length === 1 ? granted[0] : null);
        return send(res, 200, { mode, agent: name, display: name === 'main' ? 'координатор' : name, last: recent ? { action: recent.action, at: new Date(recent.at).toISOString() } : null, granted, since: name && g[name]?.since || null });
      }
      if (m === 'GET' && pathname.endsWith('/agents')) { // имена и аватарки агентов из реестра веба
        if (typeof ctx.agents !== 'function') return send(res, 200, { agents: [] });
        try { return send(res, 200, { agents: await ctx.agents() }); } catch { return send(res, 200, { agents: [] }); }
      }
      if (m === 'GET' && pathname.endsWith('/history')) { // лента диалога: последние сообщения чата агента
        const name = String(new URL(req.url, 'http://x').searchParams.get('agent') || '').trim().slice(0, 80);
        if (!/^[\p{L}\p{N}_ .@-]{1,80}$/u.test(name)) return send(res, 400, { error: 'Нужно имя агента.' });
        if (typeof ctx.history !== 'function') return send(res, 503, { error: 'История недоступна.' });
        try { return send(res, 200, { messages: await ctx.history(name) }); }
        catch (e) { return send(res, e.status || 503, { error: e.message || 'История недоступна.' }); }
      }
      if (m === 'POST' && pathname.endsWith('/assign')) { // расширение сообщает о привязке вкладок: bind | assign | unbind (id вкладки, хост без query)
        const b = await readBody(req, 16384).catch(() => null) || {}, iid = instOf(req);
        const tabs = (Array.isArray(b.tabs) ? b.tabs : []).slice(0, 50).filter(t => Number.isFinite(t?.tabId)).map(t => ({ tabId: t.tabId, agent: String(t.agent || 'main').slice(0, 80), host: String(t.host || '').slice(0, 100) }));
        instances.set(iid, { ...(instances.get(iid) || {}), tabs });
        const ev = ['bind', 'assign', 'unbind'].includes(b.ev) ? b.ev : 'assign';
        await audit({ ev, instance: iid, tabId: Number.isFinite(b.tabId) ? b.tabId : null, agent: b.agent ? String(b.agent).slice(0, 80) : null, tabs: tabs.length });
        return send(res, 200, { ok: true });
      }
      if (m !== 'POST') return send(res, 405, { error: 'POST.' });
      const b = await readBody(req, 16384).catch(() => null) || {}; const name = String(b.agent || '').trim().slice(0, 80);
      if (!/^[\p{L}\p{N}_ .@-]{1,80}$/u.test(name)) return send(res, 400, { error: 'Нужно имя агента.' });
      if (pathname.endsWith('/stop')) { // «Стоп»: отозвать грант и снять ожидающие команды агента
        const had = !!g[name]; if (had) { const all = await readJson(grantsFile, { agents: {} }); delete all.agents[name]; await writeFile(grantsFile, JSON.stringify(all, null, 1), { mode: 0o600 }); }
        activity.delete(name); queue = queue.filter(e => e.cmd.agent !== name);
        await audit({ ev: 'revoke', agent: name, had, via: 'panel' }); return send(res, 200, { ok: true, revoked: had });
      }
      const text = String(b.text || '').trim(); if (!text || text.length > 4000) return send(res, 400, { error: 'Текст до 4000 символов.' });
      if (typeof ctx.deliver !== 'function') return send(res, 503, { error: 'Отправка сообщений недоступна.' });
      try { await ctx.deliver(name, text); await audit({ ev: 'panel-message', agent: name }); return send(res, 202, { ok: true }); }
      catch (e) { return send(res, e.status || 503, { error: e.message || 'Не доставлено.' }); }
    }
    if (pathname === '/api/browser-bridge/grants') { // только главный (общий ключ)
      if (!await keyOk(req)) { await audit({ ev: 'grants-denied', method: m }); return send(res, 403, { error: 'Выдавать и отзывать доступ может только главный агент.' }); }
      const g = await readJson(grantsFile, { agents: {} }); g.agents ||= {};
      if (m === 'GET') return send(res, 200, { mode: await aclMode(), agents: Object.fromEntries(Object.entries(g.agents).map(([k, v]) => [k, { since: v.since, by: v.by }])) });
      if (m === 'POST') {
        const b = await readBody(req, 4096).catch(() => null) || {}; const name = String(b.agent || '').trim().slice(0, 80);
        if (!/^[\p{L}\p{N}_ .@-]{1,80}$/u.test(name)) return send(res, 400, { error: 'Нужно имя агента.' });
        if (b.action === 'revoke') { const had = !!g.agents[name]; delete g.agents[name]; await writeFile(grantsFile, JSON.stringify(g, null, 1), { mode: 0o600 }); await audit({ ev: 'revoke', agent: name, had }); return send(res, 200, { ok: true, revoked: had }); }
        if (b.action === 'grant') { const token = randomBytes(24).toString('hex'); g.agents[name] = { sha: sha(token), since: new Date().toISOString(), by: 'main' }; await writeFile(grantsFile, JSON.stringify(g, null, 1), { mode: 0o600 }); await audit({ ev: 'grant', agent: name }); return send(res, 200, { ok: true, agent: name, token, note: 'Токен показывается один раз; агент шлёт его в X-Bridge-Agent-Token.' }); }
        return send(res, 400, { error: 'action: grant | revoke.' });
      }
      return send(res, 405, { error: 'GET/POST.' });
    }
    if (m === 'POST' && pathname === '/api/browser-bridge/command') {
      const mode = await aclMode();
      if (mode === 'off') { if (!await keyOk(req)) return send(res, 401, { error: 'Нужен X-Bridge-Key.' }); }
      else { const w = await who(req); if (!w) { await audit({ ev: 'command-denied', ip: req.socket?.remoteAddress }); return send(res, 403, { error: 'Доступ к браузерному мосту не выдан главным агентом.' }); } req.bridgeWho = w; }
      const b = await readBody(req, 65536).catch(() => null); const cmd = cleanCommand(b);
      if (!cmd) return send(res, 400, { error: 'Некорректная команда.' });
      // The extension may be briefly offline (laptop sleep, network blip). A command that was already
      // accepted waits for it to come back instead of failing the whole upload cycle.
      const tgt = await routeTarget(cmd, req.bridgeWho?.name || 'main');
      if (tgt.error) return send(res, tgt.error === 'Расширение не на связи.' ? 503 : 409, { error: tgt.error });
      if (cmd.action === 'open') { // не больше одного open за 30 с на агента
        const who2 = req.bridgeWho?.name || 'main', last = lastOpen.get(who2) || 0;
        if (Date.now() - last < openGapMs) { await audit({ ev: 'open-limited', agent: who2 }); return send(res, 429, { error: 'open не чаще одного раза в 30 с.', retryAfterMs: openGapMs - (Date.now() - last) }); }
        lastOpen.set(who2, Date.now());
      }
      if(cmd.action === 'uploadInstagramQcMp4' && !instances.get(tgt.id)?.up) return send(res,409,{error:'Установленное расширение необходимо обновить и Reload; upload capability отсутствует.'});
      const isFile = cmd.action === 'uploadFile' || cmd.action === 'downloadFile';
      if (isFile && !/^1\.(5\.[1-9]|[6-9]|\d\d)|^[2-9]\./.test(instances.get(tgt.id)?.ver || '')) return send(res, 409, { error: 'Нужно расширение 1.5.1+ (Reload у владельца): uploadFile/downloadFile недоступны.' });
      cmd.id = `c${Date.now().toString(36)}${++seq}`;
      if (req.bridgeWho) await audit({ ev: 'command', agent: req.bridgeWho.name, action: cmd.action, id: cmd.id, tabId: cmd.tabId ?? null });
      { const a = req.bridgeWho?.name || 'main'; activity.set(a, { agent: a, action: cmd.action, at: Date.now(), id: cmd.id }); cmd.agent = a; }
      if (cmd.action === 'uploadInstagramQcMp4') {
        try { cmd.upload = await uploads.prepare(cmd); }
        catch { return send(res,409,{error:'Upload blocked: authoritative QC-PASS/hash/bytes, path or file validation failed, or another upload active.'}); }
      }
      let frefs; if (isFile) { try { await files.prepare(cmd); } catch (e) { return send(res, 409, { error: 'Файл отклонён: ' + String(e.message || e).slice(0, 80) }); } frefs = new Set(cmd.files ? cmd.files.map(f => f.ref) : [cmd.dl.ref]); }
      const timeout = cmd.action === 'uploadInstagramQcMp4' ? 180000 : cmd.action === 'downloadFile' ? cmd.waitMs + 90000 : cmd.action === 'uploadFile' ? 120000 : cmd.timeout ?? 30000; delete cmd.timeout;
      const run = (inst, cmd) => new Promise(ok => {
        const t = setTimeout(() => { pending.delete(cmd.id); queue=queue.filter(e=>e.cmd.id!==cmd.id); if(cmd.upload) uploads.revoke(cmd.upload.ref); if (isFile) files.revoke(cmd.id); ok({ ok: false, error: 'Таймаут ответа расширения.' }); }, timeout);
        pending.set(cmd.id, { agent: req.bridgeWho?.name, ref:cmd.upload?.ref, frefs, ok: v => { clearTimeout(t); if (isFile) files.revoke(cmd.id); ok(v); }, rej: e => { clearTimeout(t); if (isFile) files.revoke(cmd.id); ok({ ok: false, error: e }); } });
        queue.push({ inst, cmd }); flush();
      });
      if (tgt.fan) { // 17.12: tabs во все живые экземпляры, вкладки с пометкой instance; NOT_BOUND одного экземпляра не мешает остальным
        const parts = await Promise.all(tgt.fan.map((inst, i) => run(inst, { ...cmd, id: cmd.id + '-' + i })));
        const tabs = [], per = tgt.fan.map((inst, i) => { const r = parts[i]; if (r.ok && Array.isArray(r.data?.tabs)) for (const x of r.data.tabs) tabs.push({ ...x, instance: inst }); return r.ok ? { id: inst, ok: true, tabs: r.data?.tabs?.length || 0 } : { id: inst, ok: false, error: r.error }; });
        const okAny = parts.some(r => r.ok);
        return send(res, okAny ? 200 : 502, { id: cmd.id, ...(okAny ? { ok: true, data: { tabs, instances: per }, bound: null } : { ok: false, error: parts[0].error, instances: per }) });
      }
      const result = await run(tgt.id, cmd);
      return send(res, result.ok ? 200 : 502, { id: cmd.id, ...result });
    }
    return send(res, 404, { error: 'Не найдено.' });
  }
  return { handle, apiKeyFile: keyFile, ready };
}
export async function loadExtFiles(dir) {
  const out = []; for (const n of await readdir(dir)) if (/^[\w.-]+$/.test(n) && !/\.bak/.test(n)) out.push({ name: n, data: await readFile(path.join(dir, n)) }); return out;
}
