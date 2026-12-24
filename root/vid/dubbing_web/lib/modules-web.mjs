// API страницы «Модули»: /api/modules*. Движок — /opt/noa/noa-engine/src/modules.js.
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { preflightModule } from './module-preflight.mjs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { THEME_CSS, THEME_JS, withTheme } from './modules-theme.mjs';
import { createPlatformVersion } from './platform-version.mjs';
import { createInstallJobs } from './module-install-jobs.mjs';
import { loadKeyring, secureModulesAdapter } from './secure-modules-adapter.mjs';
import { createExportIssuer } from './module-export-registry.mjs';
import { resolveTechAgent } from './module-confirm.mjs';
const auditReq = new AsyncLocalStorage();
function auditModule(action, id, extra = {}) {
  try {
    const req = auditReq.getStore() || {};
    const h = req.headers || {};
    const rec = { t: new Date().toISOString(), action, id: id || null, ip: req.socket?.remoteAddress || null, xff: h['x-forwarded-for'] || null, ua: String(h['user-agent'] || '').slice(0, 120), client: h['x-client'] || null, referer: String(h.referer || '').slice(0, 120), ...extra };
    console.log('[modules-audit] ' + JSON.stringify(rec));
    fs.appendFileSync('/root/.noa/modules-audit.jsonl', JSON.stringify(rec) + '\n');
  } catch {}
}
import { createModules, zipPack } from '/opt/noa/noa-engine/src/modules.js';
import { ownerName } from '../owner-name.mjs';

const RESTART_REQUESTS_FILE = '/root/.noa/restart-requests.jsonl';
const trimStr = (v, max = 200) => { if (v == null) return ''; const s = String(v); if (s.length > max) throw new Error(`Поле длиннее ${max} символов.`); return s; };

const svg = (bg, glyph) => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${bg}"/><text x="32" y="43" font-size="32" text-anchor="middle">${glyph}</text></svg>`).toString('base64');
// Встроенные модули ядра: отключаются, не удаляются и не экспортируются.
export const BUILTINS = [
  { id: 'links', name: 'Ссылки', version: '1.0.0', description: 'Короткие ссылки и публикация файлов.', permissions: ['network'], icon: svg('#2c6045', '🔗'), ui: { button: { id: 'links-open', label: '🔗 Ссылки' } }, routes: ['/api/links'], assets: ['/links.js', '/links.css'] },
  { id: 'cpu', name: 'CPU', version: '1.0.0', description: 'Мониторинг нагрузки процессора и памяти.', permissions: ['system'], icon: svg('#3b4a6b', '🖥'), ui: { button: { id: 'vps-open', label: '🖥 CPU' } }, routes: ['/api/vps'], assets: ['/vps.js'] },
  { id: 'task-board', name: 'Задачи', version: '1.0.0', description: 'Доска задач агентов.', permissions: ['agents'], icon: svg('#7a5a1e', '📋'), ui: { button: { id: 'tasks-open', label: '🗂 Задачи' } }, routes: ['/api/tasks'], assets: ['/tasks.js', '/tasks.css'] },
  { id: 'notifications', name: 'Уведомления', version: '1.0.0', description: `Push ${ownerName().dative} и веб-уведомления.`, permissions: ['network'], icon: svg('#6b3b5a', '🔔'), ui: { button: { id: 'push-enable', label: '🔔 Уведомления' } }, routes: ['/api/fcm'], assets: [] },
  { id: 'updates', name: 'Обновление', version: '1.0.0', description: 'Версия сети, статус канала обновлений, проверка и что нового.', permissions: [], icon: svg('#2c4a6b', '🔄'), routes: ['/api/updates'], assets: ['/updates-panel.js'] },
];

// ctx.platform.agents: по SPEC модулям доступны только list/activity/send/mainId/main.
// remove/createAgent/updateSettings/getEntry/signing/trusted/ensureKey/paths/network — только модулям
// из allowlist, которые реально на них построены (аудит work/zv-1/PLATFORM-AGENTS-USAGE.md, 28.10.2026).
export const AGENTS_FULL_ACCESS = new Set(['one-shot-task', 'agent-transfer']);
export const restrictAgents = agents => !agents ? agents : {
  list: (...a) => agents.list?.(...a),
  activity: agents.activity ? (...a) => agents.activity(...a) : undefined,
  send: (...a) => agents.send?.(...a),
  get mainId() { return agents.mainId; },
  get main() { return agents.main; },
};
// P-DEPROOM v2: ctx.platform.rooms получает только модуль «Отделы».
export const ROOMS_ACCESS = new Set(['departments']);
export const roomsForModule = (ctx, id) => ROOMS_ACCESS.has(id) ? ctx.platform?.rooms : undefined;
// Остальным — только чтение отдела комнаты (departmentOf(room_id) → id отдела или null).
export const ROOMS_READ_ACCESS = new Set(['banners']);
export const roomsReadForModule = (ctx, id) => ROOMS_READ_ACCESS.has(id) ? ctx.platform?.roomsRead : undefined;
// Только чтение записи агента (id, title, directory) — для файлового менеджера «Подзатыльника»; remove/create/update недоступны.
export const AGENTS_ENTRY_READ = new Set(['podzatylnik']);
// Системный отправитель: только «Подзатыльник» и только как sys_podzatylnik или sys_pogladit (других id модуль выбрать не может).
const systemSendOnly = agents => agents?.sendSystem ? { sendSystem: (sysId, toId, text) => agents.sendSystem(sysId === 'sys_pogladit' ? 'sys_pogladit' : 'sys_podzatylnik', toId, text) } : {};
const entryReadOnly = agents => agents?.getEntry ? { getEntry: id => { const e = agents.getEntry(id); return e ? { id: e.id, title: e.title, directory: e.directory } : e; } } : {};
const withoutSystemSend = agents => agents ? Object.create(agents, { sendSystem: { value: undefined, enumerable: false } }) : agents;
export const agentsForModule = (ctx, id) => AGENTS_FULL_ACCESS.has(id) ? withoutSystemSend(ctx.platform?.agents) : AGENTS_ENTRY_READ.has(id) ? Object.defineProperties(restrictAgents(ctx.platform?.agents), Object.getOwnPropertyDescriptors({ ...entryReadOnly(ctx.platform?.agents), ...systemSendOnly(ctx.platform?.agents) })) : restrictAgents(ctx.platform?.agents);

// Поля ctx, нужные только модулю studio (очередь студии, токен обработчика, диспетчер). Остальным не выдаются.
export const STUDIO_ONLY_CTX = ['tasksStore', 'workerToken', 'studioSessionId', 'withKit', 'catalogProvider', 'store', 'dispatcher', 'resultsProvider', 'channelQueue', 'quota', 'playerProxy'];
export const CTX_FULL_ACCESS = new Set(['studio']);
export const ctxForModule = (ctx, id) => {
  const out = { ...ctx };
  if (!CTX_FULL_ACCESS.has(id)) for (const k of STUDIO_ONLY_CTX) delete out[k];
  return out;
};

const MAX_UPLOAD = 20e6;
const readRaw = async req => { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > MAX_UPLOAD) throw new Error('Файл больше 20 МБ.'); c.push(x); } return Buffer.concat(c); };

const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8' };

export function createModulesWeb({ home, builtins = BUILTINS, now, age2KeyDir = '/root/.config/noa/age2', instanceId = process.env.NOA_INSTANCE_ID || os.hostname().toLowerCase().replace(/[^a-z0-9._-]/g, '-'), notifyTech = null } = {}) {
  const exportIssuer = createExportIssuer({ registryFile: path.join(home, 'module-exports.json'), sourceInstanceId: instanceId, ...(now ? { now } : {}) });
  // Ключрума может отсутствовать (сеть без AGE2, например VPS2 до выката ключей). Тогда экспорт
  // модуля недоступен, но сам веб и страница «Модули» должны работать — не роняем старт.
  let keyring = null;
  try { keyring = loadKeyring(age2KeyDir); }
  catch (e) { console.warn('AGE2: ключрума недоступна, экспорт модуля выключен:', e.message); }
  const platformVersion = createPlatformVersion();
  const base = createModules(home, { builtins, platformVersion, ...(now ? { now } : {}) });
  const mods0 = keyring ? secureModulesAdapter(base, { home, zipPack, exportIssuer, keyring }) : base;
  const mods = Object.create(mods0);
  mods.install = async (...a) => { const r = await mods0.install(...a); auditModule('install', r?.id || r?.module?.id, { version: r?.version || r?.module?.version }); return r; };
  mods.uninstall = (id, ...a) => { const r = mods0.uninstall(id, ...a); auditModule('uninstall', id); return r; };
  const listPublic = () => mods.list().map(m => m.builtin ? { ...m, canExport: false } : { ...m, ...(keyring ? exportIssuer.projection(m.id) : { canExport: false, export: { status: 'available', policy: 'reusable', exportedAt: null } }) });
  let ij = null; // ленивая инициация: send/body приходят только с первым вызовом handle()
  const ID = /^\/api\/modules\/([a-z0-9][a-z0-9-]{1,40})\/(enable|disable|settings|export|readme)$/;
  const fail = (send, res, e, code = 400) => (send(res, code, { error: String(e.message || e) }), true);
  // Шлюз: отключённый модуль закрыт целиком — его API, страницы и скрипты. Состояние кэшируется на 1 с.
  let snap = 0, off = [];
  const staticOf = m => Object.keys(m.web?.static ?? {});
  const refresh = () => { if (Date.now() - snap > 1000) { snap = Date.now(); off = mods.list().filter(m => !m.enabled).map(m => m.builtin ? m : { ...m, assets: staticOf(m), routes: m.entry ? [`/api/${m.id}`] : [] }); } return off; };
  // ---- рантайм установленных модулей: старт/стоп серверной части (entry.start(ctx) → {pre, post, stop}) ----
  // health: id → { state: 'loading'|'ready'|'error', ms, error } — для runtime в /api/modules
  let ctx = null; const running = new Map(); const health = new Map(); let chain = Promise.resolve();
  const modRoot = id => path.join(home, 'modules', id);
  // ---- Инструменты агентов: реестр tool-манифестов модулей + переключатели вкл/выкл по агенту ----
  const AGENT_TOOLS_RE = /^\/api\/agents\/([^/]+)\/tools$/;
  const AGENT_TOOLS_FILE = path.join(home, 'module-data', 'agent-tools.json');
  const readAgentTools = () => { try { const j = JSON.parse(fs.readFileSync(AGENT_TOOLS_FILE, 'utf8')); return j && typeof j.tools === 'object' ? j.tools : {}; } catch { return {}; } };
  const writeAgentTools = tools => { fs.mkdirSync(path.dirname(AGENT_TOOLS_FILE), { recursive: true }); const tmp = AGENT_TOOLS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ tools })); fs.renameSync(tmp, AGENT_TOOLS_FILE); };
  // module.json читаем сырым (не через mods.list()/validateManifest — поля "tool"/"tools" не входят в белый список движка).
  // "tool" — один инструмент (обратная совместимость), "tools" — массив, когда модуль/builtin отдаёт сразу несколько.
  const collectTools = (raw, out) => {
    if (!raw) return;
    if (raw.tool && typeof raw.tool === 'object' && raw.tool.id) out.push(raw.tool);
    if (Array.isArray(raw.tools)) for (const t of raw.tools) if (t && typeof t === 'object' && t.id) out.push(t);
  };
  // defaultAgents можно переопределять вне пакета: <home>/module-data/<модуль>/default-agents.json = {"<tool-id>": ["ses_…"]}.
  // Ключ в файле бьёт tool.defaultAgents из module.json; нет файла/ключа — берём из module.json.
  const readDefaultAgents = modId => { try { const j = JSON.parse(fs.readFileSync(path.join(home, 'module-data', modId, 'default-agents.json'), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
  // Инструменты, зарегистрированные кодом модулей через ctx.tools.register (ctx v1): ядро подключает источник через setCodeTools.
  let codeTools = () => []; let mainIdOf = () => null;
  const toolManifests = () => {
    const out = [];
    for (const b of builtins) collectTools(b, out);
    for (const mm of mods.list()) {
      if (mm.builtin) continue;
      const start = out.length;
      try { collectTools(JSON.parse(fs.readFileSync(path.join(modRoot(mm.id), 'module.json'), 'utf8')), out); } catch {}
      if (out.length > start) {
        const over = readDefaultAgents(mm.id);
        for (let i = start; i < out.length; i++) if (Array.isArray(over[out[i].id])) out[i] = { ...out[i], defaultAgents: over[out[i].id] };
      }
    }
    try { for (const t of codeTools()) if (t && t.id && !out.some(o => o.id === t.id)) out.push(t); } catch {}
    return out;
  };
  // '*' — всем агентам. enforced:false — платформа выдаёт инструмент сама, флаг не применяется: галочка = фактическая выдача.
  const defaultOn = (t, agentId) => Boolean(t.defaultAgents?.includes('*') || t.defaultAgents?.includes(agentId) || (t.defaultAgents?.includes('main') && agentId === mainIdOf()));
  async function handleAgentTools(req, res, rawAgentId, { send, body }) {
    const agentId = decodeURIComponent(rawAgentId);
    if (req.method === 'GET') {
      const state = readAgentTools();
      const tools = toolManifests().map(t => {
        const explicit = state[t.id]?.agents?.[agentId];
        const enforced = t.enforced !== false;
        const enabled = enforced && typeof explicit === 'boolean' ? explicit : defaultOn(t, agentId);
        return { id: t.id, title: t.title ?? t.id, description: t.description ?? '', api: t.api ?? null, enabled, enforced };
      });
      return send(res, 200, { tools }), true;
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      const i = await body(req);
      const toolId = String(i?.tool ?? '');
      if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(toolId)) return send(res, 400, { error: 'Нужно поле tool.' }), true;
      if (typeof i?.enabled !== 'boolean') return send(res, 400, { error: 'Нужно поле enabled (boolean).' }), true;
      const manifest = toolManifests().find(t => t.id === toolId);
      if (!manifest) return send(res, 404, { error: `Инструмент «${toolId}» не найден.` }), true;
      if (manifest.enforced === false) return send(res, 409, { error: `Инструмент «${toolId}» выдаёт платформа; отключение пока не применяется.` }), true;
      const state = readAgentTools();
      state[toolId] = state[toolId] || { agents: {} };
      state[toolId].agents[agentId] = i.enabled;
      writeAgentTools(state);
      return send(res, 200, { ok: true, tool: toolId, agent: agentId, enabled: i.enabled }), true;
    }
    return false;
  }
  const reconcile = () => (activeSnap = null, chain = chain.then(async () => {
    if (!ctx) return;
    const want = new Map(mods.list().filter(m => !m.builtin && m.enabled && m.entry).map(m => [m.id, m]));
    for (const [id, r] of [...running]) if (!want.has(id) || want.get(id).version !== r.version) { running.delete(id); try { await r.api?.stop?.(); } catch (e) { console.error('module stop', id, e.message); } }
    for (const id of [...health.keys()]) if (!want.has(id)) health.delete(id);
    for (const [id, m] of want) if (!running.has(id)) {
      const t0 = Date.now(); let preflight; try { preflight = preflightModule(modRoot(id), m); } catch (e) { preflight = { ok: false, issues: [{ kind: 'preflight_error', file: '.', detail: String(e.message).slice(0, 120) }] }; } health.set(id, { state: 'loading', preflight });
      try {
        const mod = await import(pathToFileURL(path.join(modRoot(id), m.entry)).href + `?v=${m.version}.${Date.now()}`);
        const api = await mod.start?.({ ...ctxForModule(ctx, id), module: m, settings: m.values ?? {}, dir: modRoot(id), platform: { ...ctx.platform, agents: agentsForModule(ctx, id), rooms: roomsForModule(ctx, id), roomsRead: roomsReadForModule(ctx, id) } });
        running.set(id, { version: m.version, api: api ?? {} }); health.set(id, { state: 'ready', ms: Date.now() - t0, preflight });
      } catch (e) { console.error('module start', id, e.stack || e.message); health.set(id, { state: 'error', ms: Date.now() - t0, preflight, error: String(e.message || e).split('\n')[0].slice(0, 160) }); }
    }
  }).catch(e => console.error('module reconcile', e.message)));
  const route = async (req, res, pathname, phase) => { await chain; for (const { api } of running.values()) { const h = api[phase]; if (h && await h(req, res, pathname) !== false) return true; } return false; };
  // Веб-часть включённых модулей: файлы web.static и сводка фрагментов/стилей/скриптов.
  // mods.list() синхронно читает все module.json и иконки (≈35 мс на 24 модуля) — на каждый статический запрос это блокировало loop.
  // Кэш 5 с; сбрасывается в reconcile() (установка/удаление/включение).
  let activeSnap = null, activeAt = 0;
  const active = () => { if (!activeSnap || Date.now() - activeAt > 5000) { activeSnap = mods.list().filter(m => !m.builtin && m.enabled && m.web); activeAt = Date.now(); } return activeSnap; };
  const serveStatic = (req, res, pathname) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    if (pathname === '/modules-theme.css' || pathname === '/modules-theme.js') { const css = pathname.endsWith('.css'), b = Buffer.from(css ? THEME_CSS : THEME_JS);
      res.writeHead(200, { 'content-type': css ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', 'content-length': b.length, 'cache-control': 'no-cache' }); res.end(req.method === 'HEAD' ? undefined : b); return true; }
    for (const m of active()) { const f = m.web.static?.[pathname]; if (!f) continue;
      let b; try { b = fs.readFileSync(path.join(modRoot(m.id), f)); } catch { return false; }
      if (path.extname(f).toLowerCase() === '.html') b = Buffer.from(withTheme(b.toString('utf8')));
      res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'content-length': b.length, 'cache-control': 'no-cache' }); res.end(req.method === 'HEAD' ? undefined : b); return true; }
    return false;
  };
  const webSummary = () => active().map(m => ({ id: m.id, styles: m.web.styles ?? [], scripts: m.web.scripts ?? [],
    fragments: (m.web.fragments ?? []).map(f => { let html = ''; try { html = fs.readFileSync(path.join(modRoot(m.id), f.file), 'utf8'); } catch {} return { mount: f.mount, position: f.position ?? 'beforeend', html }; }) }));
  const hit = (pathname, r) => pathname === r || pathname.startsWith(r.endsWith('/') ? r : r + '/');
  const gate = (req, res, pathname, { send }) => {
    const m = refresh().find(x => [...(x.routes ?? []), ...(x.assets ?? [])].some(r => hit(pathname, r)));
    if (!m) return false;
    if (req.method === 'GET' && (req.headers.accept || '').includes('text/html')) { res.writeHead(302, { location: '/modules/' }); res.end(); return true; }
    send(res, 403, { error: `Модуль «${m.name}» отключён. Включить: «Модули».` }); return true;
  };
  function handle(req, res, pathname, o) { return auditReq.run(req, () => handle0(req, res, pathname, o)); }
  async function handle0(req, res, pathname, { send, body }) {
    if (!pathname.startsWith('/api/modules')) {
      const am = AGENT_TOOLS_RE.exec(pathname);
      if (!am) return false;
      try { return await handleAgentTools(req, res, am[1], { send, body }); } catch (e) { return fail(send, res, e); }
    }
    try {
      if (!ij) ij = createInstallJobs({ mods, platformVersion, reconcile, send, body, modulesDir: path.join(home, 'modules'), notifyTech, exportOrigin: keyring ? (id, o) => exportIssuer.markOrigin(id, o) : null });
      if (pathname.startsWith('/api/modules/install/') && await ij.handle(req, res, pathname, new URL(req.url, 'http://x'))) return true;
      if (pathname === '/api/modules' && req.method === 'GET') return send(res, 200, { modules: listPublic().map(m => ({ ...m, runtime: m.entry && m.enabled ? (health.get(m.id) ?? { state: 'loading' }) : undefined })) }), true;
      if (pathname === '/api/modules/web' && req.method === 'GET') return send(res, 200, { modules: webSummary() }), true;
      // Состав верхней панели: pins = id закреплённых наверх модулей; null — выбора ещё не было (показаны все).
      if (pathname === '/api/modules/pins') {
        const pf = path.join(home, 'modules-pins.json');
        if (req.method === 'GET') { let pins = null; try { const j = JSON.parse(fs.readFileSync(pf, 'utf8')); if (Array.isArray(j.pins)) pins = j.pins; } catch {} return send(res, 200, { pins }), true; }
        if (req.method === 'PUT' || req.method === 'POST') {
          const i = await body(req); if (!i || !Array.isArray(i.pins) || i.pins.length > 100 || i.pins.some(x => typeof x !== 'string' || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(x))) return fail(send, res, new Error('Ожидается {pins: [id, …]}.'));
          fs.mkdirSync(home, { recursive: true }); const tmp = pf + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ pins: [...new Set(i.pins)] })); fs.renameSync(tmp, pf);
          return send(res, 200, { ok: true, pins: [...new Set(i.pins)] }), true;
        }
        return false;
      }
      // Запрос на перезагрузку платформы модулем после установки (решение владельца): модуль просит, рестарт выполняет только координатор.
      if (pathname === '/api/modules/restart-request' && req.method === 'POST') {
        const i = await body(req);
        const moduleId = String(i?.module ?? '');
        if (!moduleId) return fail(send, res, new Error('Нужно поле module.'));
        if (!mods.list().some(x => x.id === moduleId)) return fail(send, res, new Error(`Модуль «${moduleId}» не найден.`));
        let version, reason;
        try { version = trimStr(i?.version); reason = trimStr(i?.reason); } catch (e) { return fail(send, res, e); }
        const agentTag = `module:${moduleId}`;
        fs.mkdirSync(path.dirname(RESTART_REQUESTS_FILE), { recursive: true });
        let lines = [];
        try { lines = fs.readFileSync(RESTART_REQUESTS_FILE, 'utf8').split('\n').filter(Boolean); } catch {}
        const pending = lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).find(r => r && r.agent === agentTag && r.status === 'pending');
        if (pending) return send(res, 200, { ok: true, id: pending.id }), true;
        const id = Math.random().toString(16).slice(2, 14);
        const entry = { id, at: new Date().toISOString(), agent: agentTag, reason: reason || `Модуль «${moduleId}»${version ? ' v' + version : ''} запросил перезагрузку платформы.`, status: 'pending' };
        fs.appendFileSync(RESTART_REQUESTS_FILE, JSON.stringify(entry) + '\n');
        const to = resolveTechAgent();
        if (to && notifyTech) { try { await notifyTech(to, `Модуль «${moduleId}» запросил перезагрузку платформы. Причина: ${entry.reason}`); } catch {} }
        return send(res, 200, { ok: true, id }), true;
      }
      if (pathname === '/api/modules/install' && req.method === 'POST') {
        const ct = req.headers['content-type'] || '';
        let arch;
        if (ct.startsWith('application/octet-stream')) arch = await readRaw(req);
        else if (ct.startsWith('application/json')) { const i = await body(req); const code = String(i?.code ?? '').trim(); if (!/^(AGE1|AGE2)\./.test(code)) return fail(send, res, new Error('Код должен начинаться с AGE1. или AGE2.')); arch = code; }
        else return send(res, 415, { error: 'Нужен файл .age или JSON с кодом.' }), true;
        { const r = await mods.install(arch); snap = 0; await reconcile(); return send(res, 200, { ok: true, ...r }), true; }
      }
      const m = ID.exec(pathname);
      if (!m) {
        const d = /^\/api\/modules\/([a-z0-9][a-z0-9-]{1,40})$/.exec(pathname);
        if (d && req.method === 'DELETE') { const r = mods.uninstall(d[1]); try { exportIssuer.markOrigin(d[1], null); } catch {} snap = 0; await reconcile(); return send(res, 200, { ok: true, ...r }), true; }
        return false;
      }
      const [, id, act] = m;
      if (act === 'readme' && req.method === 'GET') { const t = mods.readme(id); if (t == null) return send(res, 404, { error: 'README нет' }), true; res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' }); return res.end(t), true; }
      if (act === 'export' && req.method === 'GET') {
        const policy = new URL(req.url, 'http://x').searchParams.get('policy') || 'reusable';
        if (!['one-time', 'reusable'].includes(policy)) return send(res, 400, { error: 'policy должен быть one-time или reusable' }), true;
        // Без ключрумы AGE2 экспорта нет — честно 503, а не ошибка и не пустой файл.
        if (!keyring) return send(res, 503, { error: 'Экспорт модуля на этой сети недоступен: не настроено подписание AGE2.' }), true;
        try { const b = await mods.exportModule(id, { policy }); res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${id}.age"`, 'content-length': b.length }); return res.end(b), true; }
        catch (e) { if (e.code === 'AGE2_EXPORT_FORBIDDEN') return send(res, 403, { error: e.message, ...e.projection }), true; if (e.code === 'AGE2_EXPORT_LOCKED') return send(res, 409, { error: e.message, ...e.projection }), true; throw e; }
      }
      if (req.method !== 'POST' && req.method !== 'PUT') return false;
      if (act === 'enable' || act === 'disable') { const r = mods.setEnabled(id, act === 'enable'); snap = 0; await reconcile(); return send(res, 200, { ok: true, ...r }), true; }
      if (act === 'settings') { if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' }), true; const i = await body(req); if (!i || typeof i.values !== 'object' || Array.isArray(i.values)) return fail(send, res, new Error('Нужен объект values.')); return send(res, 200, { ok: true, values: mods.setSettings(id, i.values) }), true; }
    } catch (e) { return fail(send, res, e); }
    return false;
  }
  handle.gate = gate;
  handle.route = route;            // route(req,res,pathname,'pre'|'post') → true, если маршрут обработал модуль
  handle.serveStatic = serveStatic; // GET файлов web.static включённых модулей
  handle.start = async c => { ctx = c; await reconcile(); }; // ядро передаёт контекст (send, body, authorized, ...)
  handle.stop = async () => { const all = [...running.values()]; running.clear(); for (const r of all) await r.api?.stop?.(); };
  handle.running = () => [...running.keys()];
  handle.setCodeTools = (list, mainId) => { codeTools = typeof list === 'function' ? list : () => []; if (typeof mainId === 'function') mainIdOf = mainId; };
  handle.agentToolEnabled = (agentId, toolId) => { const v = readAgentTools()[toolId]?.agents?.[agentId]; return typeof v === 'boolean' ? v : undefined; };
  // Гейт ядра (coreHooks.onAgentAction): инструмент с полем action и enforced!==false, снятый галочкой у агента, — отказ (409) на сервере.
  handle.actionBlocked = (agentId, action) => {
    if (!agentId || !action) return null;
    const state = readAgentTools();
    for (const t of toolManifests()) {
      if (t.action !== action || t.enforced === false) continue;
      const explicit = state[t.id]?.agents?.[agentId];
      if (!(typeof explicit === 'boolean' ? explicit : defaultOn(t, agentId))) return `Инструмент «${t.title ?? t.id}» отключён владельцем в настройках агента.`;
    }
    return null;
  };
  return handle;
}
