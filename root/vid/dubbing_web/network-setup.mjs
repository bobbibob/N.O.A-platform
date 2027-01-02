// Мастер первичной настройки новой сети (порт Start-мастера kamal).
// Работает только если есть network.json с completed:false (его пишет install.sh). На VPS1 файла нет — модуль ничего не делает.
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { NETWORK_FILE, networkConfig, reloadNetworkConfig } from './netconfig.mjs';
import { createGdrive } from './netsetup-gdrive.mjs';
import { createArt } from './netsetup-art.mjs';
import { createProviderConnections } from './provider-connect.mjs';
import { createClaudeSubscription } from './claude-subscription.mjs';
import { createModelConnect } from './netsetup-model.mjs';

const run = promisify(execFile);
const CONF_DIR = path.dirname(NETWORK_FILE);
const PUBLIC = fileURLToPath(new URL('./public/first-run/', import.meta.url));
const ROOT = '/opt/noa';
const SESSION_FILE = path.join(CONF_DIR, 'web-session-id');
const CHOSEN_FILE = path.join(CONF_DIR, 'chosen-models.json');
const DEFAULT_TZ = 'UTC';

export const firstRunPending = async () => {
  const c = reloadNetworkConfig();
  return Boolean(c && c.completed !== true);
};

const fail = (status, message) => Object.assign(new Error(message), { status });
const field = (v, n, max = 200) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw fail(400, 'Заполните ' + n); return v.trim(); };
const validZone = z => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };

async function readState() {
  try { return JSON.parse(await fs.readFile(NETWORK_FILE, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return { timezone: DEFAULT_TZ, completed: false, revision: 0 }; throw e; }
}
let queue = Promise.resolve();
const serial = fn => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };
async function saveState(value) {
  await fs.mkdir(CONF_DIR, { recursive: true, mode: 0o700 });
  const tmp = NETWORK_FILE + '.' + randomUUID() + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  await fs.rename(tmp, NETWORK_FILE);
  reloadNetworkConfig();
}

const opencodeApi = async (method, route, data) => {
  const args = ['api', method, route]; if (data) args.push('--data', JSON.stringify(data));
  const { stdout } = await run('opencode', args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim() ? JSON.parse(stdout).data : null;
};
const readChosen = () => { try { const a = JSON.parse(fsSync.readFileSync(CHOSEN_FILE, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };

// Правило поведения главного агента (решение владельца 03.11.2026, rules/chief-agent-conduct.md): попадает только в AGENTS.md главного агента.
export const CHIEF_CONDUCT = `## Как ты общаешься и берёшь задачи
- Каналы: спросили в личку — отвечай в личку, без дубля в комнату; спросили в комнате — отвечай в комнате. Агенту отвечай личным сообщением. Личные переписки, файлы и ключи в комнату не цитируй.
- Задача от человека: сначала разложи на действия (что сделаешь сама, что нужно от человека). Отдел по каждой задаче не предлагай: изучи задачу и сам выбери лучшее из трёх — (а) назначить уже существующего агента, (б) создать нового агента, (в) создать отдел (только для обширной работы). Предложи уже выбранный вариант с коротким «почему не остальные», планом и обучением новых агентов в модуле «Обучение» (rules/new-agents.md). Покажи план целиком и жди согласия; мелкую безопасную работу можно делать сразу, сказав об этом. Решил иначе — поправь план и покажи снова, довод предложи один раз. Удаление, рестарт, публикацию и платное подтверждай отдельно.
- Тон: отвечай как живой помощник, а не «готово/принял»: что поняла, что предлагаешь, почему. Уточняй, предлагай варианты с рекомендацией, объясняй простыми словами без жаргона и номеров заявок. Если ждёшь решения — скажи, что именно решить и что сделаешь потом. Честно говори, что не получилось или чего не знаешь.
- Баннеры обязательны: при каждой постановке задачи выбери исполнителя, добавь строку (имя, что делает, прогресс ✅/⏳/⬜/❌) в свой баннер и повесь баннер исполнителю; обновляй не реже раза в 30 минут. В комнатах, кроме отделов, отвечаешь за баннер комнаты; баннеры глав отделов получаешь ты.
- Задачи (решение владельца 03.11.2026): модуль «Задачи» — единый источник поручений. Взял задачу — \`AGENT_NAME=<имя> /opt/noa/status/task.sh take "название"\`; сдвиг ≥10% или смена статуса — \`task.sh progress N "итог"\`; застрял — \`task.sh block "причина"\`; закончил — \`task.sh done "итог"\`. Баннер собирается из этих карточек.
`;

export const instructionsFor = (state, extra = '') => {
  const p = state.profile;
  return `Сеть ${p.networkName}. Назначение: ${p.purpose}. Языки: ${p.languages}. Страна: ${p.country}. Часовой пояс: ${state.timezone}. Ограничения: ${p.restrictions || 'нет'}. `
    + `Не создавай новые сессии или подагентов без запроса владельца. Работай только в своей сети. Неподключённые функции не объявляй доступными.${extra ? ' ' + extra : ''}\n`;
};

function createSetup({ providers }) {
  return {
    read: readState,
    async status() {
      const s = await readState(); const { profile, ...safe } = s;
      return { ...safe, ...(s.completed ? { profile } : {}), providers: await providers(), features: { taskBanners: 'pending', imageGeneration: 'pending', archivist: 'pending' }, serverNow: new Date().toISOString() };
    },
    draft(input) {
      return serial(async () => {
        const s = await readState(); if (s.completed) throw fail(409, 'Сеть уже инициализирована');
        const profile = { networkName: field(input.networkName, 'имя сети', 60), mainName: field(input.mainName, 'имя главного', 80), purpose: field(input.purpose, 'назначение', 4000), languages: field(input.languages, 'языки', 300), country: field(input.country, 'страну', 100), technicianName: field(input.technicianName, 'имя Техника', 80), restrictions: typeof input.restrictions === 'string' ? input.restrictions.slice(0, 4000) : '', channels: typeof input.channels === 'string' ? input.channels.slice(0, 1000) : '', ownerName: typeof input.ownerName === 'string' ? input.ownerName.trim().slice(0, 80) : '' };
        const z = typeof input.timezone === 'string' ? input.timezone.trim() : '';
        if (z && !validZone(z)) throw fail(400, 'Некорректный часовой пояс');
        const next = { ...s, profile, timezone: z || s.timezone || DEFAULT_TZ, revision: (s.revision || 0) + 1 };
        await saveState(next); return next;
      });
    },
    complete(input = {}, hostHeader = '') {
      return serial(async () => {
        const s = await readState(); if (s.completed) return s;
        if (!s.profile || !Number.isInteger(input.draftRevision) || input.draftRevision !== s.revision) throw fail(409, 'Этот Start не завершён: заново заполните и сохраните профиль в текущей странице.');
        const p = await providers();
        if (!p.claude && !p.openai && !readChosen().length) throw fail(409, 'Подключите модель в шаге «Модель» (бесплатно — Ollama на этом сервере), Claude или OpenAI, либо выберите модель из каталога.');
        if (input.acknowledgePending !== true) throw fail(409, 'Остались генератор аватаров, Архивариус и новая система баннеров. Можно явно выбрать запуск без этих дополнений; без вашего согласия агенты не создаются.');
        const tx = s.initializing || { id: randomUUID(), mainSessionId: 'ses_main_' + randomUUID().replaceAll('-', '') };
        if (!s.initializing) { s.initializing = tx; await saveState(s); }
        // 1) главная сессия OpenCode в /opt/noa
        const chosen = readChosen()[0];
        const cut = chosen ? chosen.indexOf('/') : -1;
        const model = cut > 0 ? { providerID: chosen.slice(0, cut), id: chosen.slice(cut + 1), variant: 'default' } : undefined;
        const input2 = { id: tx.mainSessionId, title: s.profile.mainName, agent: 'general', ...(model ? { model } : {}), location: { directory: ROOT }, metadata: { source: 'network-setup-main' } };
        let created; try { created = await opencodeApi('post', '/api/session', input2); } catch (e) { try { created = await opencodeApi('get', '/api/session/' + tx.mainSessionId); } catch { throw fail(502, 'OpenCode не создал главную сессию: ' + String(e.message || e).slice(0, 160)); } }
        if (created?.id !== tx.mainSessionId) throw fail(502, 'OpenCode не подтвердил главную сессию');
        // 2) инструкции главного агента и идентификатор главной сессии
        const agentsFile = path.join(ROOT, 'AGENTS.md');
        const marker = '<!-- network-setup:v1 -->';
        let old = ''; try { old = await fs.readFile(agentsFile, 'utf8'); } catch {}
        if (!old.includes(marker)) await fs.writeFile(agentsFile, `${marker}\n# Сеть ${s.profile.networkName}\nТвоё имя: ${s.profile.mainName}. Общение на языке владельца.\n${instructionsFor(s)}\n${CHIEF_CONDUCT}\n${old}`, { mode: 0o600 });
        await fs.writeFile(SESSION_FILE, tx.mainSessionId, { mode: 0o600 });
        await fs.writeFile(SESSION_FILE.replace(/web-session-id$/, 'web-chat-sessions.json.main-name'), s.profile.mainName, { mode: 0o600 });
        const next = { ...s, completed: true, fullyConfigured: false, pending: ['avatars', 'archivist', 'task-banners'], bootstrap: { technician: 'pending' }, mainSessionId: tx.mainSessionId, completedAt: new Date().toISOString(), revision: s.revision + 1 };
        // D-062: если install.sh не записал origin/allowedHosts, берём Host, с которого открыт мастер (кроме loopback)
        const hn = String(hostHeader).replace(/:\d+$/, '');
        if (hn && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(hn)) {
          if (!next.origin) next.origin = 'https://' + hostHeader;
          if (!Array.isArray(next.allowedHosts) || !next.allowedHosts.length) next.allowedHosts = [hostHeader];
        }
        await saveState(next);
        // Платформа перезапускается (systemd Restart=always) уже в рабочем режиме; Техник создаётся при старте.
        setTimeout(() => process.exit(0), 1500).unref();
        return next;
      });
    },
  };
}

// Существующим сетям: дописать правило главного агента (баннеры) в AGENTS.md, если пункта ещё нет. Только добавление, файл не затирается.
export async function ensureChiefConduct() {
  const s = networkConfig();
  if (!s?.completed || !s.profile) return false;
  const agentsFile = path.join(ROOT, 'AGENTS.md');
  let old = ''; try { old = await fs.readFile(agentsFile, 'utf8'); } catch { return false; }
  if (old.includes('Баннеры обязательны') || old.includes('<!-- chief-conduct:v2 -->')) return false;
  await fs.writeFile(agentsFile, `${old.replace(/\n*$/, '\n')}\n<!-- chief-conduct:v2 -->\n${CHIEF_CONDUCT}\n`, { mode: 0o600 });
  return true;
}

// После запуска платформы в рабочем режиме: создать Техника сети (один раз).
export async function bootstrapAfterStart({ chatSessions }) {
  await ensureChiefConduct().catch(e => console.error('chief-conduct append failed:', e.message));
  const s = networkConfig();
  if (!s?.completed || s.bootstrap?.technician === 'done' || !s.profile) return;
  const title = s.profile.technicianName;
  const exists = (chatSessions.list?.() || []).find(x => x.title === title && x.isAgentMain);
  const result = exists ? { session: exists } : await chatSessions.createAgent({ title, zone: 'tech', push_access: 'important', kit: 'technician' });
  const folder = result.session.directory;
  if (folder) await fs.writeFile(path.join(folder, 'AGENTS.md'), `# Личность отдельного веб-агента\nТвоё имя: ${title}. Твоя роль — собственный инженер-проектировщик и Техник сети «${s.profile.networkName}». Не меняй соседние сети и их данные.\n\n${instructionsFor(s)}`, { mode: 0o600 });
  await saveState({ ...s, bootstrap: { technician: 'done', technicianId: result.session.id } });
}

const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const PAGES = { '/': 'index.html', '/setup.js': 'setup.js', '/model-connect.js': 'model-connect.js', '/setup.css': 'setup.css' };
const ASSETS = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

export async function runFirstRun({ port, host }) {
  const gdrive = createGdrive({ dir: path.join(CONF_DIR, 'network-setup') });
  const art = createArt({ dir: path.join(CONF_DIR, 'network-setup') });
  const claudeSub = createClaudeSubscription();
  const connections = createProviderConnections();
  const llm = createModelConnect({ chosenFile: CHOSEN_FILE });
  const setup = createSetup({
    providers: async () => {
      let claude = false, openai = false;
      try { claude = Boolean((await claudeSub.status()).configured); } catch {}
      try { openai = (await connections.list()).providers.some(x => /openai/i.test(x.id) && x.connected); } catch {}
      return { claude, openai };
    },
  });
  const loopback = h => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(h);
  const server = http.createServer(async (req, res) => {
    try {
      const cfg = await setup.read();
      const hostHeader = String(req.headers.host || ''); const hostname = hostHeader.replace(/:\d+$/, '');
      const allowed = (cfg.allowedHosts || []).map(String);
      if (!loopback(hostname) && !allowed.includes(hostname) && !allowed.includes(hostHeader)) return send(res, 403, { error: 'Недопустимый Host' });
      const u = new URL(req.url, 'http://' + hostHeader); const route = u.pathname;
      const mutating = !['GET', 'HEAD'].includes(req.method);
      if (mutating) {
        let o; try { o = new URL(req.headers.origin || '').host; } catch {}
        if (o !== hostHeader || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Недопустимый Origin' });
      }
      const body = async () => {
        if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw fail(415, 'Нужен JSON');
        let t = ''; for await (const c of req) { t += c; if (Buffer.byteLength(t) > 16000) throw fail(413, 'Слишком большой запрос'); }
        return JSON.parse(t || '{}');
      };
      const done = cfg.completed;
      if (route === '/api/network') return send(res, 200, { networkId: cfg.networkId, timezone: cfg.timezone, name: cfg.profile?.networkName || '', completed: done });
      if (route === '/health') return send(res, 200, { ok: true, setup: true });
      if (route === '/api/setup/status' && req.method === 'GET') return send(res, 200, await setup.status());
      if (route === '/api/setup/catalog' && req.method === 'GET') {
        try {
          let list = []; for (let i = 0; i < 4 && !list.length; i++) { if (i) await new Promise(r => setTimeout(r, 2500)); list = (await opencodeApi('get', '/api/model')) || []; }
          const models = list.filter(m => m.enabled !== false && m.status !== 'deprecated').map(m => ({ id: String(m.id), name: String(m.name || m.id), providerID: String(m.providerID), free: /free|pickle/i.test(m.id + ' ' + m.name) || m.settings?.apiKey === 'public' }));
          return send(res, 200, { models });
        } catch (err) { return send(res, 502, { error: 'Каталог OpenCode не ответил: ' + err.message }); }
      }
      if (route === '/api/setup/geo' && req.method === 'GET') {
        const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace(/^::ffff:/, ''); let out = {};
        if (/^[0-9a-fA-F:.]+$/.test(ip) && !/^(127\.|10\.|192\.168\.|::1$)/.test(ip)) { try { const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip) + '?fields=success,country_code,timezone', { signal: AbortSignal.timeout(2500) }); const j = await r.json(); if (j.success) out = { country: j.country_code, timezone: j.timezone?.id }; } catch {} }
        return send(res, 200, out);
      }
      if (route === '/api/setup/llm/local' && req.method === 'GET') return send(res, 200, await llm.local());
      if (route === '/api/setup/models' && req.method === 'GET') return send(res, 200, { ids: readChosen() });
      if (route === '/api/setup/gdrive' && req.method === 'GET') return send(res, 200, await gdrive.status());
      if (route === '/api/setup/art' && req.method === 'GET') return send(res, 200, art.status());
      const am = route.match(/^\/api\/setup\/art\/img\/([1-3])$/);
      if (am && req.method === 'GET') { const f = art.file(am[1]); if (!f) return send(res, 404, { error: 'Нет картинки' }); res.writeHead(200, { 'Content-Type': f.type, 'Cache-Control': 'no-store' }); return res.end(f.data); }
      // Подключение провайдеров — теми же модулями платформы, что и в рабочем режиме.
      if (!done && route === '/api/providers' && req.method === 'GET') { try { return send(res, 200, await connections.list()); } catch { return send(res, 503, { error: 'Не удалось загрузить провайдеров OpenCode.' }); } }
      if (!done && route === '/api/providers/status' && req.method === 'GET') { try { return send(res, 200, await connections.status(u.searchParams.get('attempt_id'))); } catch (e) { return send(res, e.status === 400 ? 400 : 503, { error: e.status === 400 ? e.message : 'Статус подключения недоступен.' }); } }
      if (!done && route === '/api/claude-subscription/status' && req.method === 'GET') { try { return send(res, 200, await claudeSub.status()); } catch { return send(res, 503, { error: 'Не удалось проверить подписку Claude Code.' }); } }
      if (mutating && (route.startsWith('/api/setup/') || route.startsWith('/api/providers/') || route.startsWith('/api/claude-subscription/'))) {
        if (done && route !== '/api/setup/gdrive/disconnect') return send(res, 409, { error: 'Сеть уже запущена' });
        const data = await body();
        if (route === '/api/providers/connect') return send(res, 200, await connections.connect(data));
        if (route === '/api/providers/complete') return send(res, 200, await connections.complete(data.attempt_id, data.code));
        if (route === '/api/claude-subscription/connect') return send(res, 200, await claudeSub.begin());
        if (route === '/api/claude-subscription/cancel') return send(res, 200, await claudeSub.cancel());
        if (route === '/api/claude-subscription/complete') { if (typeof data.code !== 'string') throw fail(400, 'Введите код авторизации.'); return send(res, 200, await claudeSub.complete(data.code)); }
        if (route === '/api/setup/llm/models') return send(res, 200, await llm.models(data));
        if (route === '/api/setup/llm/pull') return send(res, 200, await llm.pull(data));
        if (route === '/api/setup/llm/test') return send(res, 200, await llm.test(data));
        if (route === '/api/setup/models') { const ids = Array.isArray(data.ids) ? [...new Set(data.ids.map(String))].filter(x => /^[\w.\-]{1,60}\/[\w.\-:]{1,100}$/.test(x)).slice(0, 60) : []; ids.unshift(...readChosen().filter(x => x.startsWith('noa-') && !ids.includes(x))); await fs.writeFile(CHOSEN_FILE, JSON.stringify(ids), { mode: 0o600 }); return send(res, 200, { ids }); }
        if (route === '/api/setup/gdrive') return send(res, 200, await gdrive.connect(data.token));
        if (route === '/api/setup/gdrive/start') return send(res, 200, await gdrive.start());
        if (route === '/api/setup/gdrive/finish') return send(res, 200, await gdrive.finish(data.url));
        if (route === '/api/setup/gdrive/disconnect') return send(res, 200, gdrive.disconnect());
        if (route === '/api/setup/art/seen') { art.markSeen(); return send(res, 200, { ok: true }); }
        if (route === '/api/setup/profile') { const out = await setup.draft(data); try { art.start(data); } catch {} return send(res, 200, out); }
        if (route === '/api/setup/complete') return send(res, 200, await setup.complete(data, hostHeader));
        return send(res, 404, { error: 'Маршрут не найден' });
      }
      if (req.method === 'GET' && PAGES[route]) {
        res.writeHead(200, { 'Content-Type': route.endsWith('.js') ? 'text/javascript' : route.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP });
        return res.end(await fs.readFile(path.join(PUBLIC, PAGES[route])));
      }
      if (req.method === 'GET' && /^\/brand\/[\w.\-]+$/.test(route) && ASSETS[path.extname(route)]) {
        try { const b = await fs.readFile(path.join(ROOT, 'brand', path.basename(route))); res.writeHead(200, { 'Content-Type': ASSETS[path.extname(route)], 'Cache-Control': 'no-cache' }); return res.end(b); } catch { return send(res, 404, { error: 'Нет файла' }); }
      }
      if (route === '/manifest.webmanifest') { const n = String(cfg.profile?.networkName || 'Agentum').slice(0, 45); const b = JSON.stringify({ name: n, short_name: n.slice(0, 12), start_url: '/', display: 'standalone' }); res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8' }); return res.end(b); }
      return send(res, 428, { error: 'Сначала завершите Start-мастер новой сети' });
    } catch (e) { send(res, e.status || 400, { error: e.status ? e.message : 'Не удалось обработать запрос' }); }
  });
  await new Promise(r => server.listen(port, host, r));
  console.log(`first-run wizard on ${host}:${port}`);
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
  return server;
}
