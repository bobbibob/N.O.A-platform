import http from 'node:http';
import { wrapStatic } from './lib/static-compress.mjs';

// Shared by createApp and the production room-delivery bootstrap; default off.
function roomsNativeFlag() { try { return JSON.parse(readFileSync(process.env.DUBBING_ROOMS_CORE_FILE || '/root/.config/noa/rooms-core.json', 'utf8'))?.native === true; } catch { return false; } }
import { createChatExport, handleChatExport } from './chat-export.mjs';
import { createUpdater } from './updates.mjs';
import { handleWhatsNew } from './whatsnew-http.mjs';
import { createReadStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { readFile, writeFile, appendFile, mkdir, rename, stat, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { randomUUID, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { createOpenCodeChat } from './opencode-chat.mjs';
import { createOpenCodeEvents } from './opencode-events.mjs';
import { createGroupRooms } from './group-rooms.mjs';
import { createGuestRooms } from './guest-room.mjs';
import { createRoomDelivery, createRoomReplyCollector } from './room-delivery.mjs';
import { createAlinaTerminal } from './alina-terminal.mjs';
import { createFcmSender } from './fcm-send.mjs';
import { createChatFiles } from './chat-files.mjs';
import { createChatSessions } from './chat-sessions.mjs';
import { setDeepSleep, deepSleepList } from './lib/deep-sleep.mjs';
import { createAgentForHead } from './lib/create-agent-gate.mjs';
import { killSliceChildren } from './lib/slice-children.mjs';
import { createUpdateUx } from './update-ux.mjs';
import { createUpdateInfo } from './lib/update-info.mjs';
import { createContextGuard } from './context-guard.mjs';
import { createAgentProcesses } from './agent-processes.mjs';
import { pushLink, linkFromText } from './push-link.mjs';
import { createLinksStore, LINK_GROUPS } from './links-store.mjs';
import { createCrashReports } from './crash-report.mjs';
const crashReports = createCrashReports({ dir: '/opt/noa/work/crash-reports' });
import { publicTask, renderPublicTask } from './public-task.mjs';
import {loadStatusBoard,renderStatusBoard} from './public-status-boards.mjs';
import { createLargeFiles } from './large-files.mjs';
import { createWebPush } from './webpush.mjs';
import { createInstanceSetup } from './instance-setup.mjs';
import { createAccess, deviceLabel } from './access.mjs';
import { createImageGenerator } from './cf-image.mjs';
import { createGeneration } from './generation.mjs';
import { createArchivistKits } from './archivist-kits.mjs';
import { createVpsMonitor } from './vps-monitor.mjs';
import { createAiLimits } from './ai-limits.mjs';
import { createHistorySync, fromAgentText, historyWindowParams, trimFromAgent, windowHistory } from './chat-history-sync.mjs';
import { createProviderConnections } from './provider-connect.mjs';
import { createClaudeSubscription } from './claude-subscription.mjs';
import { createChatOutbox } from './chat-outbox.mjs';
import { createPhoneBrowserBridge } from './phone-browser-bridge.mjs';
import { createBridge, loadExtFiles } from './browser-bridge.mjs';
import { createFcmTokensStore } from './fcm-tokens.mjs';
import { createPushThrottle } from './push-throttle.mjs';
import { createTaskStore } from '../task_board/tasks-store.mjs';
import { createLogoGuard, LOGO_FILES } from './logo-guard.mjs';
import { baseFromRequest as pcBase, installerCommand as pcInstaller, skillTarball as pcSkillTar, createStore as pcCreateStore, PLATFORMS as PC_PLATFORMS, handle as pcHandle } from './pc-access.mjs';
import { createAgentQuestions } from './agent-questions.mjs';
import { createAngryPing } from './angry-ping.mjs';
import { createPlatformAgents } from './lib/platform-agents.mjs';
import { createPlatformRooms } from './lib/platform-rooms.mjs';
import { createModulesWeb } from './lib/modules-web.mjs';
import { attachAudioLive } from './audio-live-hook.mjs';
import { withTheme } from './lib/modules-theme.mjs';
import { readMlPage, readMlProblems, runMlRefresh, readMlAudit, readMlAuditFile, ML_PAGE_FILE } from './lib/ml-page.mjs';
import { handleMlGiveaway } from './lib/ml-giveaway.mjs';
import { createMlAuth } from './lib/ml-auth.mjs';
import { handleMlAds } from './lib/ml-ads-actions.mjs';
import { handleMlCardFix } from './lib/ml-card-fix.mjs';
import { handleMlQuestions } from './lib/ml-questions.mjs';
import { handleMlClaims } from './lib/ml-claims.mjs';
import { handleMlContent, autoAgentApi } from './lib/ml-content.mjs';
import { handleTrellis3d, servePublicImage } from './lib/trellis-3d.mjs';
import { createMlPositionsAndroid } from './lib/ml-positions-android.mjs';
import { createCtxV1 } from './lib/ctx-v1.mjs';
import { createGeo, fromImageGenerator } from './lib/geo-web.mjs';
import { createOneShotTask } from './lib/one-shot-task.mjs';
import { startOpencodeSkillsSync } from './lib/opencode-skills-sync.mjs';
import { createCoreHooks } from './lib/core-hooks.mjs';
import { createChannelRule } from './channel-rule.mjs';
import { configured, hostsConfigured } from './netconfig.mjs';
import { firstRunPending, runFirstRun, bootstrapAfterStart } from './network-setup.mjs';
import { handleTts } from './lib/tts-fallback.mjs';
import { createVideoEditor } from './lib/video-editor.mjs';
import { ownerName } from './owner-name.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
// Видеоредактор #32: монтаж целиком в браузере; сервер только отдаёт страницу и файлы ready/ на чтение.
const videoEditor = createVideoEditor({ publicDir: path.join(root, 'public'), readyRoot: path.join(root, '..', 'dubbing_output') });
const mlAuth = createMlAuth();
// P2 (12.11): nginx отдаёт /api без буфера и без gzip, поэтому крупный JSON (chat/messages ~500 КБ) держит ответ,
// пока его не дочитает медленный клиент. JSON > 16 КБ сжимаем, если клиент прислал Accept-Encoding: gzip.
// zlib.gzip — в пуле потоков (event loop не блокируется); последний результат переиспользуется для одинакового тела (пачка опросов).
const JSON_GZIP_MIN = 16384, gzipAsync = promisify(gzip);
let lastJsonGzip = { body: '', gz: null };
// Статика с ?v= в адресе — на год (immutable): новая версия = новый ?v=. Без ?v= — как раньше, no-cache.
// Смоук static-version-smoke.mjs ловит правку файла без смены ?v=.
const staticCache = req => /[?&]v=[\w.-]+/.test(req.url) ? 'public, max-age=31536000, immutable' : 'no-cache';
function send(res, status, data) {
  const body = JSON.stringify(data) ?? '';
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (body.length <= JSON_GZIP_MIN || !/\bgzip\b/i.test(String(res.req?.headers?.['accept-encoding'] || ''))) {
    res.writeHead(status, headers);
    return res.end(body);
  }
  if (lastJsonGzip.body !== body) lastJsonGzip = { body, gz: gzipAsync(body, { level: 4 }) };
  lastJsonGzip.gz.then(gz => {
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': gz.length });
    res.end(gz);
  }, () => { if (!res.headersSent) { res.writeHead(status, headers); res.end(body); } });
}
const isModelLimit = error => /usage limit|rate limit|too many requests|429|quota|exceed/i.test(error?.message || '');
const limitReply = { error: 'Лимит модели исчерпан. Подождите и повторите — сообщение сохранено, ничего не потеряно.', limit: true };
const bridge = createBridge(path.join(root, 'browser-bridge'));
const pcStore = pcCreateStore(path.join(root, 'pc-access', 'state.json'));
let pcStatus = {};
setInterval(() => pcStore.get().then(v => { pcStatus = v; }).catch(() => {}), 5000).unref();
pcStore.get().then(v => { pcStatus = v; }).catch(() => {});
// Restart overlay (owner 18.10.2026): set just before `systemctl restart` by pause-restart-resume.sh so the
// frontend can show a full-screen blur+logo overlay instead of a dead connection. Resets to false on its own —
// a fresh process after the restart never had this set.
let restarting = false;
// Короткий кэш + single-flight для частых GET (sessions/activity): одновременные и повторные запросы
// в пределах TTL делят один расчёт, а не стоят в очереди event loop (П0 Романа 30.10.2026).
const shortCache = new Map();
function cachedFor(key, ttl, compute) {
  const hit = shortCache.get(key), now = Date.now();
  if (hit?.promise && (hit.pending || now - hit.at < ttl)) return hit.promise;
  const entry = { at: now, pending: true };
  entry.promise = Promise.resolve().then(compute).then(value => { entry.pending = false; entry.at = Date.now(); return value; },
    error => { shortCache.delete(key); throw error; });
  shortCache.set(key, entry);
  return entry.promise;
}
// ask_options (#54): question forms with options for any engine; answers return as a user message.
const agentQuestions = createAgentQuestions(path.join(process.env.DUBBING_STATUS_DIR || path.join(root, '..', 'status'), 'agent-questions.json'));
// Aggressive ping (engine-wide): one escalation tracker; delivery goes through the normal agent-message channel.
const angryPing = createAngryPing();
const mlPositionsAndroid = createMlPositionsAndroid();
async function body(req) {
  if (req.__body !== undefined) return req.__body;   // parsed once (ask_options peeks at forms/reply)
  const chunks = [];
  let size = 0;
  // установка модуля по коду (AGE2 может быть > 64 КБ): лимит 2 МБ только на этих двух маршрутах
  const limit = /^\/api\/modules\/install(\/inspect)?(\?|$)/.test(req.url || '') ? 2_097_152 : 65_536;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Слишком большой запрос.');
    chunks.push(chunk);
  }
  return (req.__body = JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

// send_file: only ready files from the work areas; never keys, configs or secrets.
async function sendFileSource(raw) {
  if (typeof raw !== 'string' || !path.isAbsolute(raw)) { const e = new Error('Нужен абсолютный путь к готовому файлу.'); e.status = 400; throw e; }
  let real; try { real = await realpath(raw); } catch { const e = new Error('Файл не найден.'); e.status = 404; throw e; }
  const allowed = ['/opt/noa/', '/tmp/', '/root/work/'].some(base => real.startsWith(base));
  if (!allowed || /(^|\/)(\.ssh|\.config|\.claude|\.gnupg|\.env[^/]*|[^/]*(secret|password|passwd|token|private|id_rsa|keys?)[^/]*)(\/|$)/i.test(real)) { const e = new Error('Этот путь отправлять нельзя (только готовые файлы из /opt/noa, /tmp, /root/work; не ключи и не конфиги).'); e.status = 403; throw e; }
  if (!(await stat(real)).isFile()) { const e = new Error('Это не файл.'); e.status = 400; throw e; }
  return real;
}
const defaultWebPush = createWebPush();

// #76/#62: исполнитель разовых задач — временный агент «Вжик». createAgent() всегда выдаёт новый id,
// поэтому id храним в closure и обновляем после resetExecutor(), а не хардкодим в dispatch(). Движок и
// модель, выбранные в форме, также храним в closure — reset() (без engine/model) пересобирает Вжика
// с ТЕМИ ЖЕ значениями, а не сбрасывает их на дефолт.
const ONE_SHOT_CLAUDE_MODELS = [
  { id: 'claude-opus-4-8', title: 'Opus 4.8' },
  { id: 'claude-opus-5-5', title: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', title: 'Sonnet 5.5' },
  { id: 'claude-haiku-4-5-20251001', title: 'Haiku 4.5' },
  { id: 'claude-fable-5-1', title: 'Fable 5.1' },
];
// #132: история разовых задач (клик → детали → «Уточнить»); TTL 14 дней, общий паттерн с entry.mjs модуля one-shot-task.
const ONE_SHOT_HISTORY_TTL_MS = 14 * 24 * 60 * 60 * 1000;
function createOneShotHistoryStore() {
  const historyFile = process.env.DUBBING_ONE_SHOT_HISTORY_FILE || '/root/.config/noa/one-shot-task-history.json';
  const loadHistory = () => { try { const list = JSON.parse(readFileSync(historyFile, 'utf8')); return Array.isArray(list) ? list : []; } catch { return []; } };
  // D-057: tmp + rename, как sessionFile — сбой посреди записи не оставит битый JSON.
  const writeHistory = list => { const temporary = historyFile + '.' + randomUUID() + '.tmp'; writeFileSync(temporary, JSON.stringify(list), { mode: 0o600 }); renameSync(temporary, historyFile); };
  const pruneHistory = (list = loadHistory()) => {
    const fresh = list.filter(h => Number.isFinite(h?.at) && Date.now() - (h.updatedAt || h.at) < ONE_SHOT_HISTORY_TTL_MS);
    if (fresh.length !== list.length) { try { writeHistory(fresh); } catch { /* не критично */ } }
    return fresh;
  };
  const briefOf = h => { const { rounds, task, ...rest } = h; return { ...rest, rounds: Array.isArray(rounds) ? rounds.length : 1, model: task?.model }; };
  pruneHistory();
  const timer = setInterval(() => pruneHistory(), 60 * 60 * 1000); timer.unref?.();
  return {
    get: id => pruneHistory().find(h => h.id === id) || null,
    save: rec => { const list = pruneHistory().filter(h => h.id !== rec.id); list.push(rec); writeHistory(list); },
    list: () => pruneHistory().sort((a, b) => b.at - a.at).map(briefOf),
  };
}
function createOneShotTaskForVzhik(chatSessions) {
  const oneShotHistory = createOneShotHistoryStore();
  let vzhikId = 'ses_agent_main_noa0f60046d61794cb4bb04b99fbab54';
  let currentEngine = 'opencode';
  let currentModel = '';
  // Составной id "providerID/id" — контракт one-shot-task.mjs сверяет модель как плоскую строку.
  // P2 Ревизора 12.11: список моделей у OpenCode отвечает ~5 с (под нагрузкой — десятки), а «Разовая задача» спрашивает его
  // на каждом /options — форма стояла пустой. Кэш на 10 мин: устаревший список отдаётся сразу и обновляется в фоне.
  const OC_MODELS_TTL_MS = 10 * 60 * 1000;
  let ocModels = null, ocModelsAt = 0, ocModelsLoading = null;
  const loadOpencodeModels = async () => {
    const { models } = await chatSessions.settings(chatSessions.mainId, { models: true }).then(value => value.opencode || {});
    return (models || []).map(item => ({ id: `${item.providerID}/${item.id}`, title: `${item.name} (${item.providerID})` }));
  };
  const opencodeModels = async () => {
    if (!chatSessions) return [];
    if (!ocModelsLoading && Date.now() - ocModelsAt > OC_MODELS_TTL_MS) {
      ocModelsLoading = loadOpencodeModels()
        .then(list => { if (list.length) { ocModels = list; ocModelsAt = Date.now(); } return list; })
        .catch(() => [])
        .finally(() => { ocModelsLoading = null; });
    }
    if (ocModels) return ocModels;
    return (await ocModelsLoading) || [];
  };
  const task = createOneShotTask({
    history: oneShotHistory,
    engines: () => [{ id: 'opencode', title: 'OpenCode' }, { id: 'claude', title: 'Claude Code' }],
    modelsByEngine: async () => ({ claude: ONE_SHOT_CLAUDE_MODELS, opencode: await opencodeModels() }),
    projects: () => [...new Set((chatSessions?.list() || []).flatMap(item => [item.project, ...(item.extra_projects || [])]).filter(Boolean))].map(id => ({ id, title: id })),
    agents: () => (chatSessions?.list() || []).filter(item => item.id !== chatSessions.mainId).map(item => ({ id: item.id, title: item.title })),
    dispatch: async ({ text }) => {
      if (!chatSessions) throw new Error('Чаты не подключены.');
      await chatSessions.sendAgentMessage({ from_id: chatSessions.mainId, to_id: vzhikId, request_id: randomUUID(), text });
    },
    resetExecutor: async (arg = {}) => {
      if (!chatSessions) throw new Error('Чаты не подключены.');
      // submit() передаёт {engine, model} — пересоздаём под выбор формы; reset() зовёт без них —
      // пересобираем с уже сохранёнными значениями, не теряя выбор движка/модели.
      const engine = arg.engine !== undefined ? arg.engine : currentEngine;
      const model = arg.engine !== undefined ? arg.model : currentModel;
      await chatSessions.remove(vzhikId);
      if (engine === 'claude') {
        const result = await chatSessions.createAgent({ title: 'Вжик', engine: 'claude', claude_model: model });
        vzhikId = result.session.id;
      } else {
        const result = await chatSessions.createAgent({ title: 'Вжик', engine: 'opencode' });
        vzhikId = result.session.id;
        const sep = model.indexOf('/');
        if (sep > 0) await chatSessions.updateSettings(vzhikId, { model: { providerID: model.slice(0, sep), id: model.slice(sep + 1) } });
      }
      currentEngine = engine;
      currentModel = model;
    },
  });
  return { ...task, history: oneShotHistory };
}

export function createApp({ hooks: coreHooks = createCoreHooks(), catalogProvider, store, modulesHome = process.env.NOA_MODULES_HOME || '/root/.noa', studioSessionId, withKit, access = createAccess({ initialOpen: true }), lock = createAccess({ initialOpen: true, resident: false }), sessionFile = process.env.DUBBING_WEB_SESSION_FILE || '/root/.config/noa/web-sessions.json', workerToken = process.env.DUBBING_WORKER_TOKEN, dispatcher, resultsProvider, chat = null, chatEvents = null, groupRooms = null, platformRooms = null, channelRule = createChannelRule({ file: '/root/.config/noa/channel-rule.json' }), terminal = null, chatFiles = createChatFiles(), chatSessions = null, channelQueue, vpsMonitor = createVpsMonitor(), providerConnections = createProviderConnections(), claudeSubscription = createClaudeSubscription(), chatOutbox = createChatOutbox(), quota, aiLimits = createAiLimits(), phoneBrowser = createPhoneBrowserBridge(), tasksStore = createTaskStore(), linksStore = createLinksStore(), largeFiles = createLargeFiles(), webPush = defaultWebPush, imageGenerator = createImageGenerator(), geo = createGeo({ generate: fromImageGenerator(imageGenerator) }), generation = createGeneration(), oneShotTask = createOneShotTaskForVzhik(chatSessions), fcmTokensStore = createFcmTokensStore(), fcmSender = createFcmSender(), playerProxy, instanceSetup = createInstanceSetup() } = {}) {
  // Баннеры — модуль «banners»: ядро лишь проксирует вызовы через coreHooks.banners; без модуля — мягкий отказ.
  const pinnedBanners = {
    get: (id, caller = id) => coreHooks.banners ? coreHooks.banners.get(id, caller) : Promise.resolve(null),
    all: caller => coreHooks.banners ? coreHooks.banners.get(null, caller) : Promise.resolve({}),
    set: (id, text, caller = id) => coreHooks.banners ? coreHooks.banners.set(id, text, caller) : Promise.reject(Object.assign(new Error('Модуль «Баннеры» выключен.'), { status: 503 })),
  };
  // Подпись «Главный: <имя>» под названием комнаты: имя из модуля «banners» (chiefOf); без модуля или без главного поля нет.
  const withChief = async room => { if (!room || typeof room !== 'object') return room; try { const c = await coreHooks.banners?.chiefOf?.(room.id); return c?.name ? { ...room, chief_name: c.name } : room; } catch { return room; } };
  const sessions = new Map();
  // Load before listening. Ignore expired or malformed entries, never trust arbitrary JSON keys.
  try {
    const saved = JSON.parse(readFileSync(sessionFile, 'utf8'));
    for (const [token, expires] of Object.entries(saved)) {
      if (/^[a-f0-9]{64}$/.test(token) && Number.isSafeInteger(expires) && expires > Date.now()) sessions.set(token, expires);
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let sessionWrite = Promise.resolve();
  function saveSessions() {
    const snapshot = Object.fromEntries(sessions);
    const next = sessionWrite.then(async () => {
    await mkdir(path.dirname(sessionFile), { recursive: true, mode: 0o700 });
    const temporary = sessionFile + '.' + randomUUID() + '.tmp';
    await writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600 });
    await rename(temporary, sessionFile);
    });
    sessionWrite = next.catch(() => {});
    return next;
  }
  const loginAttempts = new Map();
  const chatAttempts = new Map();
  const pushThrottle = createPushThrottle();
  // Аудит успешных push_robert (решение координатора 22.10): время/agent_id/urgent/текст — отдельно от console.error выше, не трогает саму отправку/лимиты.
  const pushAuditLog = process.env.NOA_PUSH_AUDIT_LOG || '/opt/noa/status/push-audit.log';
  const logPushAudit = (sessionId, urgent, text) => appendFile(pushAuditLog,
    JSON.stringify({ time: new Date().toISOString(), agent_id: sessionId, urgent, text: text.slice(0, 200) }) + '\n').catch(() => {});
  // Agent push to owner, shared by OpenCode (internal agent-tools route) and Claude Code (claude-tools route): -> { status, payload }.
  const deliverAgentPush = async (sessionId, input) => {
    const reply = (status, payload) => ({ status, payload });
    const sender = chatSessions?.list?.().find(item => item.id === sessionId);
    if (!sender) return reply(403, { error: 'Неизвестный агент.' });
    if (sessionId !== chatSessions.mainId && sender.push_access !== 'important') { logPushAudit(sessionId, input.urgent === true, `[BLOCKED] ${input.text || ''}`); return reply(403, { error: 'Push владельцу шлёт только координатор. Нужное владельцу — координатору через send_message.' }); }
    const urgent = input.urgent === true;
    const admitted = pushThrottle.admit(sessionId, input.text, urgent);
    if (!admitted.ok) return reply(429, { sent: false, ...admitted, error: admitted.reason === 'duplicate' ? 'Такой push уже отправлен недавно — повтор схлопнут.' : 'Лимит push исчерпан: отправляйте только важное.' });
    const title = (input.title?.trim() || sender.title || 'Агент').slice(0, 100);
    const data = { v: '1', kind: 'session', session_id: sessionId, ...(urgent ? { urgent: '1' } : {}) };
    const iconId = chatSessions?.iconOf?.(sessionId);
    if (iconId && /^[a-f0-9-]{36}$/.test(iconId)) data.icon_id = iconId;
    const token = await fcmTokensStore.target(chatSessions.mainId);
    let fcmOk = false;
    if (token) {
      try { fcmOk = !!(await fcmSender.send({ token, title, body: input.text.trim(), data }))?.name; }
      catch (error) {
        console.error('[fcm] push_robert send failed', error.status || 502, error.message);
        if (error.status === 404) await fcmTokensStore.clear(chatSessions.mainId).catch(() => {});
      }
    }
    const web = webPush ? await webPush.send(chatSessions.mainId, { title, body: input.text.trim(), data }, { all: true }).catch(() => ({ sent: 0 })) : { sent: 0 };
    if (!fcmOk && !web.sent) return reply(503, { sent: false, error: `Push не доставлен: у ${ownerName().genitive} нет зарегистрированного устройства.` });
    logPushAudit(sessionId, urgent, input.text.trim());
    return reply(200, { sent: true, urgent, fcm: fcmOk, web_push: web.sent });
  };
  let chatMutation = Promise.resolve();
  // Human chat sends are ordered per session, not behind the global chatMutation (agent messages, renames, switches of other sessions).
  const chatSendChains = new Map();
  const chatStreamSubscribers = new Set();
  const roomAttempts = new Map();
  async function deliverToChatFor(sessionId, made) {
    const tmp = path.join(tmpdir(), `alina-gen-${randomUUID()}.${made.ext}`);
    await writeFile(tmp, made.buffer, { mode: 0o600 });
    try {
      const label = { square: '1:1', landscape: '16:9', portrait: '9:16' }[made.format] || made.format;
      const file = await chatOutbox.publish(sessionId, tmp, { name: `generated-${Date.now()}.${made.ext}`, text: `🎨 ${made.prompt}\n${label}${made.width ? ` · ${made.width}×${made.height}` : ''} · ${String(made.model || made.provider).split('/').pop()}` });
      chatEvents?.publish?.(sessionId, 'refresh', {});
      return { ...file, outbox: true, url: `/api/chat/outbox/files/${file.id}` };
    } finally { await rm(tmp, { force: true }).catch(() => {}); }
  }
  function roomRate(key, id, limit, windowMs) {
    if (roomAttempts.size > 1000) for (const [name, value] of roomAttempts) if (value.until < Date.now()) roomAttempts.delete(name);
    let current = roomAttempts.get(key);
    if (!current || current.until < Date.now()) { current = { until: Date.now() + windowMs, ids: new Set() }; roomAttempts.set(key, current); }
    if (current.ids.has(id)) return true; // An identical delivery retry must remain possible.
    if (current.ids.size >= limit) return false;
    current.ids.add(id); return true;
  }
  // Rooms core: an agent posts into a room. `senderId` is server-owned (turn token / key+session), never model input.
  async function roomPostFrom(res, senderId, input) {
    if (!groupRooms) return send(res, 503, { error: 'Совместные комнаты недоступны.' });
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['session_id', 'room_id', 'text', 'to', 'request_id'].includes(key))
      || !/^room_[a-f0-9-]{36}$/.test(String(input.room_id || '')) || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 8000
      || (input.to !== undefined && typeof input.to !== 'string') || (input.request_id !== undefined && typeof input.request_id !== 'string')) return send(res, 400, { error: 'Укажите room_id, text (до 8000 символов) и, при необходимости, to (all | user | id агента).' });
    const requestId = input.request_id || randomUUID();
    if (!roomRate(`room-post:${senderId}`, requestId, 30, 60_000)) return send(res, 429, { error: 'Слишком много сообщений в комнату. Подождите.' });
    try { return send(res, 201, { message: await groupRooms.postAgent(input.room_id, { sender_id: senderId, text: input.text, to: input.to || 'all', request_id: requestId }) }); }
    catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось отправить в комнату.' }); }
  }
  // rooms.native (default false; only coordinator turns it on after acceptance): /root/.config/noa/rooms-core.json {"native":true}
  const guestRooms = createGuestRooms({ groupRooms, publicDir: path.join(root, 'public'), send, body, rate: roomRate });
  const secureEquals = (a, b) => { const left = Buffer.from(a || ''); const right = Buffer.from(b || ''); return left.length === right.length && timingSafeEqual(left, right); };
  const authorized = req => {
    if (access.isOpen()) return true;
    const token = /(?:^|;\s*)alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
    const expires = sessions.get(token);
    if (expires && expires > Date.now()) return true;
    if (token) sessions.delete(token);
    return false;
  };
  // WebAuthn origin: the page's own host (works behind the public proxy); rpId = its hostname.
  const originOf = req => {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (!/^[a-z0-9.\-]+(:\d+)?$/i.test(host)) return null;
    const proto = req.socket.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https' || process.env.DUBBING_PUBLIC_URL?.startsWith('https:') ? 'https' : 'http';
    return { origin: `${proto}://${host}`, rpId: host.replace(/:\d+$/, '') };
  };
  async function startSession(req, res) {
    const token = randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + 604_800_000);
    await saveSessions();
    const secure = req.socket.encrypted || process.env.DUBBING_PUBLIC_URL?.startsWith('https:') ? '; Secure' : '';
    res.setHeader('Set-Cookie', `alina_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}`);
  }
  function loginLimited(req) {
    const ip = req.socket.remoteAddress;
    const old = loginAttempts.get(ip);
    const attempts = old && old.until > Date.now() ? old : { count: 0, until: Date.now() + 900_000 };
    return { ip, attempts, blocked: attempts.count >= 10 };
  }
  const historySync = createHistorySync();
  const chatGetCache = new Map(), CHAT_GET_TTL = 2500;
  // Aggressive ping from an agent: composed text (level by repeats) goes through the ordinary agent-message channel.
  const ANGRY_PING_ALLOW = new Set((process.env.ANGRY_PING_ALLOW || configured('mainSessionId', 'ses_noa05xit6qvs2lsiri0sjyky03')).split(',').map(v => v.trim()).filter(Boolean));
  // T-DEEPSLEEP-1: deep sleep switch. Only the main agent (or a human via the web panel) may toggle it.
  function toggleDeepSleep(fromId, targetId, on) {
    if (fromId !== null && !ANGRY_PING_ALLOW.has(fromId) && fromId !== chatSessions.mainId) throw Object.assign(new Error('Глубокий сон включает только главный агент.'), { status: 403 });
    if (typeof targetId !== 'string' || typeof on !== 'boolean') throw Object.assign(new Error('Нужны agent_id и on (true/false).'), { status: 400 });
    const item = (chatSessions?.list() || []).find(entry => entry.id === targetId);
    if (!item) throw Object.assign(new Error('Агент не найден.'), { status: 404 });
    if (on && (targetId === chatSessions.mainId || ANGRY_PING_ALLOW.has(targetId))) throw Object.assign(new Error('Главного агента нельзя усыпить.'), { status: 400 });
    setDeepSleep(targetId, on, item.title || '');
    return { ok: true, agent_id: targetId, deep_sleep: on, sleeping: deepSleepList() };
  }
  // T-SLEEP-1: сон агента (отдельная сессия сжатия памяти). Укладывает и будит человек из панели или главный агент.
  async function sleepAction(fromId, input) {
    if (fromId !== null && !ANGRY_PING_ALLOW.has(fromId) && fromId !== chatSessions.mainId) throw Object.assign(new Error('Укладывает спать и будит только главный агент или человек.'), { status: 403 });
    const controller = chatSessions?.sleep;
    if (!controller) throw Object.assign(new Error('Режим сна недоступен.'), { status: 503 });
    const action = input?.action || 'status';
    if (action === 'status') return { ok: true, sleeping: controller.status() };
    if (typeof input?.agent_id !== 'string' || !(chatSessions.list() || []).some(item => item.id === input.agent_id)) throw Object.assign(new Error('Агент не найден.'), { status: 404 });
    if (action === 'start') { const st = await controller.start(input.agent_id, { wake_at: typeof input.wake_at === 'string' ? input.wake_at.slice(0, 40) : null }); return { ok: true, agent_id: input.agent_id, sleep: st }; }
    if (action === 'wake') { const done = await controller.wake(input.agent_id, fromId === null ? 'разбудил человек' : 'разбудил главный агент'); return { ok: true, agent_id: input.agent_id, woken: !!done }; }
    throw Object.assign(new Error('action: start | wake | status.'), { status: 400 });
  }
  const sleepError = (res, error) => send(res, [400, 403, 404, 409, 503].includes(error.status) ? error.status : 500, { error: error.status ? error.message : 'Не удалось выполнить команду сна.' });
  const sendAngryPing = async (fromId, toId, note) => {
    if (!ANGRY_PING_ALLOW.has(fromId)) throw Object.assign(new Error('Агрессивный пинг доступен только главному агенту.'), { status: 403 });
    const from = chatSessions?.list?.().find(item => item.id === fromId)?.title || fromId;
    const { text, level } = angryPing.compose({ target: toId, from, note });
    const message = await chatSessions.claudeTools.message(fromId, { to_id: toId, text, request_id: randomUUID() });
    return { level, message };
  };
  const logoGuard = createLogoGuard();
  const logoGuardTimer = logoGuard.start();
  const chatExport = createChatExport({ dir: '/root/.config/noa/chat-export', historyOf: async id => { const c = chatSessions?.resolve?.(id) || (id ? null : chat); return c ? { messages: (await c.history()).messages || [] } : null; } });
  const updater = createUpdater({ root: new URL('.', import.meta.url).pathname, stateDir: '/root/.config/noa/updates', network: process.env.NOA_NETWORK || '*' });
  // #80: алерт технику при сбое установки модуля — от имени главного агента сети (chatSessions.mainId),
  // как и остальные системные адресаты (fcm/webPush target выше); sendAgentMessage требует реального from_id.
  const notifyTech = async (toId, text) => { if (!toId || !chatSessions.mainId) return; await chatSessions.claudeTools.message(chatSessions.mainId, { to_id: toId, text, request_id: randomUUID() }); };
  // #68: автообновление платформы (Техник Ада). busy() синхронная — держим кэш активности агентов,
  // т.к. chatSessions.activity() асинхронный, а isIdle() в update-ux.mjs вызывает busy() напрямую.
  const ALINA_ID = process.env.ALINA_SESSION_ID || configured('mainSessionId', 'ses_noa05xit6qvs2lsiri0sjyky03');
  let updateUxBusyCache = false;
  setInterval(() => { chatSessions?.activity?.().then(({ activities }) => { updateUxBusyCache = Object.values(activities).some(Boolean); }).catch(() => {}); }, 3000).unref();
  const updateUx = createUpdateUx({ updater, stateDir: '/root/.config/noa/updates', busy: () => updateUxBusyCache, requestRestart: async i => notifyTech(ALINA_ID, `Обновление ${i.version} установлено, нужен рестарт веба (пауза + pause-restart-resume.sh)`) });
  setInterval(() => updateUx.tick().catch(() => {}), 5000).unref();
  const updateInfo = createUpdateInfo({ currentVersion: () => updater.version() });
  const modulesWeb = createModulesWeb({ home: modulesHome, notifyTech });
  coreHooks.onAgentAction?.(modulesWeb.actionBlocked); // #110: снятая галочка инструмента (action) реально запрещает действие
  coreHooks.toolBlocked = modulesWeb.actionBlocked; // #110-B: только галочка, без гейта доски (angry-ping, pinned-banner, board-say)
  // Агентский путь модулей: модуль регистрирует обработчик (ctx.agentApi.register), агенты вызывают его через MCP-инструмент → /api/internal/claude-tools/module/<id>.
  // Имя агента подставляет сервер из реестра; допуск решает сам модуль (ACL по agentId).
  const moduleAgentHandlers = new Map();
  const agentApi = { register(id, handler) { if (typeof id === 'string' && /^[a-z0-9-]{1,40}$/.test(id) && typeof handler === 'function') moduleAgentHandlers.set(id, handler); } };
  agentApi.register('ml-auto', autoAgentApi); // «Авто видео» /ml: раскадровка от агента-режиссёра (допуск — data/ml-content/auto-directors.json)
  const moduleCtx = { hooks: coreHooks, agentApi, get send() { return send; }, body, authorized: req => authorized(req), secureEquals, tasksStore, workerToken, studioSessionId, withKit, catalogProvider, store, dispatcher, resultsProvider, channelQueue, quota, playerProxy, generation, platform: { agents: createPlatformAgents({ chatSessions }), rooms: platformRooms?.api, roomsRead: platformRooms?.readApi } };
  // ctx v1 (SPEC work/ada/SPEC-module-ctx-F0.md): tools.register доступен модулям через ctx, ядро публикует их список в /api/agents/<id>/tools.
  const ctxV1 = createCtxV1();
  const ctx = ctxV1.buildCtx(moduleCtx, { enabledFor: modulesWeb.agentToolEnabled });
  modulesWeb.setCodeTools(ctx.tools.list, () => chatSessions.mainId);
  const coreHandle = async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // frame-ancestors 'self' (не 'none'): модули открываются в iframe-оверлее (module-window.js) на том же origin —
    // 'none' блокировал встраивание даже со своего сайта. 'self' сохраняет защиту от clickjacking с чужих origin.
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self'; frame-src 'self' https://drive.google.com; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
    try {
      // «//…» URL парсит как адрес хоста: «//» падал в 500, «//ml» открывал главную (Ревизор P3, 12.11.2026).
      if (String(req.url).startsWith('//')) return send(res, 404, { error: 'Не найдено.' });
      const pathname = new URL(req.url, 'http://localhost').pathname;
      const crossSite = req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}` && req.headers.origin !== `https://${req.headers.host}`);
      const extensionOrigin = /^chrome-extension:\/\/[a-z]{32}$/.test(req.headers.origin || '');
      if ((pathname.startsWith('/api/phone-browser/') || pathname.startsWith('/api/browser-bridge/')) && extensionOrigin) {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, ngrok-skip-browser-warning, x-bridge-key, x-bridge-upload-version');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
        res.setHeader('Vary', 'Origin');
        if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      }
      if (['POST', 'PATCH'].includes(req.method) && crossSite && !(extensionOrigin && (pathname.startsWith('/api/phone-browser/') || pathname.startsWith('/api/browser-bridge/')))) return send(res, 403, { error: 'Запрос с другого сайта запрещён.' });
      if (pathname.startsWith('/api/phone-browser/')) { await phoneBrowser.handle(req, res, pathname); return; }
      // Позиции ML с телефона (APK, ключ устройства; вне входа Google /api/ml/*) — владелец 16.11.2026.
      if (pathname.startsWith('/api/ml-positions/') && await mlPositionsAndroid(req, res, pathname, { send, body })) return;
      if ((pathname.startsWith('/g/') || pathname.startsWith('/api/guest/')) && await guestRooms.handle(req, res, pathname)) return;
      if ((pathname === '/join' || pathname === '/join.js' || pathname.startsWith('/api/chat-export')) && await handleChatExport(chatExport, { req, res, pathname, send, body, authorized, baseUrl: r => process.env.DUBBING_PUBLIC_URL || `${r.socket.encrypted ? 'https' : 'http'}://${r.headers.host}` })) return;
      if ((pathname === '/whatsnew.js' || pathname.startsWith('/api/whats-new')) && await handleWhatsNew(updater, { req, res, pathname, url: new URL(req.url, 'http://localhost'), body: () => body(req) })) return;
      if (pathname.startsWith('/api/updates/') && await updateInfo.handle({ req, res, pathname })) return;
      if (pathname.startsWith('/api/updates/') && await updateUx.handle({ req, res, pathname, body: () => body(req) })) return;
      if (modulesWeb.gate(req, res, pathname, { send })) return;
      if ((pathname.startsWith('/api/modules') || pathname.startsWith('/api/agents/')) && await modulesWeb(req, res, pathname, { send, body })) return;
      // Internal: the MCP server of a running Claude Code turn (tool mode). Direct loopback only (no proxy
      // headers, no browser origin) and the turn's own random token; nothing here is reachable otherwise.
      if (pathname.startsWith('/api/internal/claude-tools/')) {
        const tools = chatSessions?.claudeTools;
        const agentId = String(req.headers['x-claude-tools-agent'] || '');
        const direct = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['x-real-ip'] && !req.headers.forwarded && !req.headers.origin;
        if (!tools || !direct || !tools.tokenValid(agentId, String(req.headers['x-claude-tools-token'] || ''))) return send(res, 403, { error: 'Нет доступа.' });
        if (req.method === 'GET' && pathname === '/api/internal/claude-tools/agents') return send(res, 200, { agents: tools.agents() });
        if (req.method === 'GET' && pathname === '/api/internal/claude-tools/permission') {
          const id = new URL(req.url, 'http://localhost').searchParams.get('id') || '';
          if (!/^per_claude_[a-f0-9]{32}$/.test(id)) return send(res, 400, { error: 'Некорректный запрос.' });
          return send(res, 200, await tools.permissionResult(agentId, id));
        }
        if (req.method === 'GET' && pathname === '/api/internal/claude-tools/pinned-banner') {
          const id = new URL(req.url, 'http://localhost').searchParams.get('session_id');
          try { return send(res, 200, { pinned: id ? await pinnedBanners.get(id, agentId) : await pinnedBanners.all(agentId) }); }
          catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось загрузить баннер.' }); }
        }
        if (req.method === 'POST') {
          let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
          { const act = pathname.slice('/api/internal/claude-tools/'.length); if (['message', 'push', 'send-file', 'generate-image', 'ask', 'room-post'].includes(act)) { const why = await coreHooks.checkAgentAction?.(agentId, act); if (why) return send(res, 409, { error: why }); } if (['angry-ping', 'pinned-banner'].includes(act)) { const why = modulesWeb.actionBlocked(agentId, act); if (why) return send(res, 409, { error: why }); } }
          // Rooms core: the sender is the turn's own agent (token-bound), never a model argument.
          if (pathname === '/api/internal/claude-tools/room-post') return roomPostFrom(res, agentId, input);
          // Voice mode (audio-mode module): sender = token-bound agent; participant rights are checked by the module.
          if (pathname === '/api/internal/claude-tools/voice-invite' || pathname === '/api/internal/claude-tools/voice-speak') {
            const voice = globalThis.__noaAudioMode, invite = pathname.endsWith('/voice-invite');
            if (typeof (invite ? voice?.invite : voice?.speak) !== 'function') return send(res, 503, { error: 'voice_unavailable' });
            if (invite ? (typeof input?.agent !== 'string' || !input.agent || input.agent.length > 200) : (typeof input?.text !== 'string' || !input.text.trim())) return send(res, 400, { error: 'Некорректный запрос.' });
            try {
              const r = invite ? await voice.invite({ fromSes: agentId, agent: input.agent }) : await voice.speak({ fromSes: agentId, text: input.text });
              return send(res, Number.isInteger(r?.status) ? r.status : 200, r?.payload ?? {});
            } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'voice_unavailable' }); }
          }
          if (pathname === '/api/internal/claude-tools/permission') {
            if (typeof input?.tool_name !== 'string' || !input.tool_name || input.tool_name.length > 200 || (input.input !== undefined && (typeof input.input !== 'object' || Array.isArray(input.input)))) return send(res, 400, { error: 'Некорректный запрос.' });
            return send(res, 200, tools.requestPermission(agentId, { tool_name: input.tool_name, input: input.input || {} }));
          }
          // Agents generate pictures ONLY for the human (owner): in a turn started by his chat message — never for
          // agent↔agent messages, rooms, own checks or background work. The picture goes into this agent's chat.
          if (pathname === '/api/internal/claude-tools/generate-image') {
            if (!tools.userTurn?.(agentId)) return send(res, 403, { error: 'Картинки генерируются только для человека — в ответ на его сообщение в чате (не для сообщений агентов, комнат и фоновой работы).' });
            if (typeof input?.prompt !== 'string' || (input.format !== undefined && typeof input.format !== 'string')) return send(res, 400, { error: 'Укажите prompt и format (square | landscape | portrait).' });
            try { const made = await generation.generate({ kind: 'image', prompt: input.prompt, format: input.format || 'square', session: agentId, bucket: 'chats' }); const delivered = await deliverToChatFor(agentId, made); return send(res, 201, { file: delivered, quota: made.quota, note: 'Картинка уже показана пользователю в этом чате.' }); }
            catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Генерация недоступна.' }); }
          }
          if (pathname === '/api/internal/claude-tools/send-file') {
            if (!tools.userTurn?.(agentId)) return send(res, 403, { error: 'Файлы агенты отправляют только в ответ человеку — в ответ на его сообщение в чате.' });
            try {
              const file = await chatOutbox.publish(agentId, await sendFileSource(input?.path), { name: input?.name, text: typeof input?.text === 'string' ? input.text : '' });
              chatEvents?.publish?.(agentId, 'refresh', {});
              return send(res, 201, { file: { ...file, outbox: true, url: `/api/chat/outbox/files/${file.id}` } });
            } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось отправить файл.' }); }
          }
          // Push to owner from a Claude Code agent (same rules and throttle as web_agents.push_robert): only important/urgent.
          if (pathname === '/api/internal/claude-tools/push') {
            if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['title', 'text', 'urgent'].includes(key)) || (input.urgent !== undefined && typeof input.urgent !== 'boolean')
              || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500 || (input.title !== undefined && (typeof input.title !== 'string' || input.title.length > 100))) return send(res, 400, { error: 'Нужны text (до 500 символов), необязательные title (до 100) и urgent (boolean).' });
            const done = await deliverAgentPush(agentId, input);
            return send(res, done.status, done.payload);
          }
          if (pathname === '/api/internal/claude-tools/deep-sleep') {
            try { return send(res, 200, toggleDeepSleep(agentId, input?.agent_id, input?.on)); }
            catch (error) { return send(res, [400, 403, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 403, 404, 409].includes(error.status) ? error.message : 'Не удалось переключить сон.' }); }
          }
          if (pathname === '/api/internal/claude-tools/angry-ping') {
            if (typeof input?.to_id !== 'string' || Object.keys(input).some(key => !['to_id', 'note'].includes(key)) || (input.note !== undefined && typeof input.note !== 'string')) return send(res, 400, { error: 'Укажите агента (to_id) и, по желанию, note.' });
            try { const done = await sendAngryPing(agentId, input.to_id, input.note); return send(res, 202, { ok: true, level: done.level, message: done.message }); }
            catch (error) { return send(res, [400, 403, 404, 409, 429].includes(error.status) ? error.status : 503, { error: [400, 403, 404, 409, 429].includes(error.status) ? error.message : 'Доставка не подтверждена.' }); }
          }
          if (pathname === '/api/internal/claude-tools/ask') {
            if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['question', 'options', 'multiple', 'allow_custom', 'title'].includes(key))) return send(res, 400, { error: 'Нужны question и options.' });
            try { const form = await agentQuestions.create(agentId, input); chatEvents?.publish?.(agentId, 'refresh', {}); return send(res, 201, { ok: true, form_id: form.id, note: 'Вопрос показан. Завершите ответ — выбор придёт следующим сообщением.' }); }
            catch (error) { return send(res, [400, 409].includes(error.status) ? error.status : 503, { error: [400, 409].includes(error.status) ? error.message : 'Не удалось создать вопрос.' }); }
          }
          if (pathname === '/api/internal/claude-tools/message') {
            if (typeof input?.to_id !== 'string' || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 8000 || typeof input.request_id !== 'string') return send(res, 400, { error: 'Укажите агента и текст до 8000 символов.' });
            try { return send(res, 202, { message: await tools.message(agentId, { to_id: input.to_id, text: input.text.trim(), request_id: input.request_id }) }); }
            catch (error) { return send(res, [400, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 404, 409].includes(error.status) ? error.message : 'Доставка не подтверждена.' }); }
          }
          if (pathname.startsWith('/api/internal/claude-tools/module/')) {
            const handler = moduleAgentHandlers.get(pathname.slice('/api/internal/claude-tools/module/'.length));
            if (!handler) return send(res, 404, { error: 'Модуль не принимает вызовы агентов.' });
            const agentName = String((chatSessions.list() || []).find(item => item.id === agentId)?.title || '');
            try { return send(res, 200, await handler({ agentId, agentName, input: input && typeof input === 'object' && !Array.isArray(input) ? input : {} })); }
            catch (error) { const code = [400, 403, 404, 409, 422].includes(error.code) ? error.code : 503; return send(res, code, { error: code === 503 ? 'Не удалось выполнить действие модуля.' : String(error.message || '').slice(0, 300) }); }
          }
          if (pathname === '/api/internal/claude-tools/create-agent') {
            // Только глава отдела, только в своём отделе (project подставляет сервер); проверки — lib/create-agent-gate.mjs.
            try {
              const readJson = async (file, fallback) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; } };
              const created = await createAgentForHead({
                callerId: agentId, input,
                departments: async () => { const data = await readJson('/root/.noa/module-data/departments/departments.json', {}); return Array.isArray(data) ? data : (data.departments || []); },
                technicalIds: async () => (await readJson('/root/.config/noa/technical-agents.json', {})).ids || [],
                listAgents: async () => chatSessions.list(),
                createAgent: opts => chatSessions.createAgent(opts),
                updateSettings: (id, settings) => chatSessions.updateSettings(id, settings),
              });
              return send(res, 201, { ok: true, agent: created });
            } catch (error) { if (![400, 403, 409].includes(error.status)) console.error('[create-agent] 503:', String(error?.stack || error).slice(0, 500)); return send(res, [400, 403, 409].includes(error.status) ? error.status : 503, { error: [400, 403, 409].includes(error.status) ? error.message : 'Не удалось создать агента.' }); }
          }
          if (pathname === '/api/internal/claude-tools/pinned-banner') {
            if (typeof input?.session_id !== 'string' || Object.keys(input).some(key => !['session_id', 'text'].includes(key))) return send(res, 400, { error: 'Укажите session_id и text баннера (или null/отсутствует — снять).' });
            try { return send(res, 200, { pinned: await pinnedBanners.set(input.session_id, input.text ?? null, agentId) }); }
            catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить баннер.' }); }
          }
        }
        return send(res, 404, { error: 'Не найдено.' });
      }
      // Restart overlay signal. GET is public (no secret, every tab polls it); POST (set restarting=true) is
      // loopback-only — only pause-restart-resume.sh calls it, right before `systemctl restart`.
      if (pathname === '/api/internal/restart-signal') {
        if (req.method === 'GET') return send(res, 200, { restarting });
        if (req.method === 'POST') {
          const direct = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['x-real-ip'] && !req.headers.forwarded && !req.headers.origin;
          if (!direct) return send(res, 403, { error: 'Нет доступа.' });
          restarting = true;
          return send(res, 200, { restarting });
        }
        return send(res, 405, { error: 'Метод не поддерживается.' });
      }
      if (req.method === 'GET' && pathname === '/api/setup/status') { return send(res, 200, await instanceSetup.status()); }
      if (req.method === 'GET' && pathname === '/api/opencode-dead-models') {
        try {
          const raw = await readFile(path.join(process.env.DUBBING_STATUS_DIR || path.join(root, '..', 'status'), 'opencode-dead-models.json'), 'utf8');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(raw);
        } catch {
          return send(res, 503, { checked: null, available: [], dead: [] });
        }
      }
      if (req.method === 'GET' && pathname === '/api/session') { const info = access.info(); return send(res, 200, { authenticated: authorized(req), login_required: !info.open, access_open: info.open, passkeys: info.passkeys, pin: info.pin }); }
      if (req.method === 'DELETE' && pathname === '/api/session') {
        const token = /(?:^|;\s*)alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
        if (token) { sessions.delete(token); saveSessions(); }
        res.setHeader('Set-Cookie', 'alina_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && pathname === '/api/login') {
        // Password sign-in removed (owner, 15.10.2026): open access needs no sign-in; closed access = fingerprint only.
        if (!access.isOpen()) return send(res, 401, { error: 'Доступ закрыт: вход по отпечатку или ПИН.' });
        await startSession(req, res);
        return send(res, 200, { authenticated: true });
      }
      if (pathname === '/api/pin/login' && req.method === 'POST') {
        // owner 09.11: 4-digit PIN for devices without a fingerprint (5 wrong tries -> 1 min pause inside access.checkPin).
        if (!access.hasPin()) return send(res, 404, { error: 'ПИН не задан.' });
        let input;
        try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        try { access.checkPin(input?.pin); }
        catch (error) { return send(res, error.status === 429 ? 429 : 401, { error: error.message || 'Неверный ПИН.' }); }
        await startSession(req, res);
        return send(res, 200, { authenticated: true });
      }
      if (pathname === '/api/passkey/login/options' && req.method === 'POST') {
        const origin = originOf(req);
        if (!origin || !access.info().passkeys) return send(res, 404, { error: 'Вход по отпечатку не настроен.' });
        return send(res, 200, access.loginOptions(origin));
      }
      if (pathname === '/api/passkey/login' && req.method === 'POST') {
        const { ip, attempts, blocked } = loginLimited(req);
        if (blocked) return send(res, 429, { error: 'Слишком много попыток входа. Попробуйте через 15 минут.' });
        let input;
        try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        const origin = originOf(req);
        try {
          if (!origin) throw new Error('Неверный адрес сайта.');
          await access.loginFinish(input, origin);
        } catch (error) { attempts.count++; loginAttempts.set(ip, attempts); return send(res, 401, { error: error.message || 'Вход не выполнен.' }); }
        loginAttempts.delete(ip);
        await startSession(req, res);
        return send(res, 200, { authenticated: true });
      }
      // App lock (#26): fingerprint/Face ID unlock of the app on a trusted device. Not a login: only public keys are stored.
      if (pathname === '/api/lock' || pathname.startsWith('/api/lock/')) {
        if (!authorized(req)) return send(res, 401, { error: 'Нужен вход.' });
        const origin = originOf(req); if (!origin) return send(res, 400, { error: 'Неверный адрес сайта.' });
        const readLock = async () => { try { return await body(req); } catch { return null; } };
        if (req.method === 'GET' && pathname === '/api/lock') return send(res, 200, { keys: lock.list().map(({ id, name, created }) => ({ id, name, created })) });
        if (req.method === 'POST' && pathname === '/api/lock/register/options') return send(res, 200, lock.registerOptions(origin, deviceLabel(req.headers['user-agent'])));
        if (req.method === 'POST' && pathname === '/api/lock/register') {
          const input = await readLock(); if (!input) return send(res, 400, { error: 'Некорректный запрос.' });
          try { return send(res, 200, await lock.registerFinish(input.register || input, origin, input.name)); }
          catch (error) { return send(res, 400, { error: error.message || 'Не удалось добавить ключ.' }); }
        }
        if (req.method === 'POST' && pathname === '/api/lock/unlock/options') {
          if (!lock.info().passkeys) return send(res, 404, { error: 'Замок не настроен.' });
          return send(res, 200, lock.loginOptions(origin));
        }
        if (req.method === 'POST' && pathname === '/api/lock/unlock') {
          const { ip, attempts, blocked } = loginLimited(req);
          if (blocked) return send(res, 429, { error: 'Слишком много попыток. Попробуйте через 15 минут.' });
          const input = await readLock(); if (!input) return send(res, 400, { error: 'Некорректный запрос.' });
          try { await lock.loginFinish(input, origin); } catch (error) { attempts.count++; loginAttempts.set(ip, attempts); return send(res, 401, { error: error.message || 'Не подтверждено.' }); }
          loginAttempts.delete(ip); return send(res, 200, { ok: true });
        }
        const lockDel = /^\/api\/lock\/([A-Za-z0-9_-]{1,512})$/.exec(pathname);
        if (req.method === 'DELETE' && lockDel) return (await lock.remove(lockDel[1])) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Ключ не найден.' });
        return send(res, 404, { error: 'Не найдено.' });
      }
      if (pathname === '/api/access' || pathname.startsWith('/api/access/') || pathname.startsWith('/api/passkey')) {
        if (!authorized(req)) return send(res, 401, { error: 'Нужен вход.' });
        // Owner confirmation for sensitive changes: fingerprint (WebAuthn, UV required) or the 4-digit PIN.
        const confirmOwner = async input => {
          const origin = originOf(req);
          const { ip, attempts, blocked } = loginLimited(req);
          if (blocked) return { code: 429, error: 'Слишком много попыток. Попробуйте через 15 минут.' };
          try {
            if (input.assertion) { if (!origin) throw new Error('Неверный адрес сайта.'); await access.loginFinish(input.assertion, origin); }
            else if (input.pin !== undefined && access.hasPin()) access.checkPin(input.pin);
            else throw new Error(access.hasPin() ? 'Нужно подтверждение отпечатком или ПИН.' : 'Нужно подтверждение отпечатком.');
          } catch (error) { if (error.status === 429) return { code: 429, error: error.message }; attempts.count++; loginAttempts.set(ip, attempts); return { code: 403, error: error.message || 'Подтверждение не прошло.' }; }
          loginAttempts.delete(ip);
          return null;
        };
        const readInput = async () => { try { return await body(req); } catch { return null; } };
        if (req.method === 'GET' && pathname === '/api/access') return send(res, 200, { ...access.info(), credentials: access.list(), public_url: process.env.DUBBING_PUBLIC_URL || '' });
        if (req.method === 'POST' && pathname === '/api/access/confirm/options') {
          const origin = originOf(req);
          if (!origin || !access.info().passkeys) return send(res, 404, { error: 'Отпечаток не настроен.' });
          return send(res, 200, access.loginOptions(origin));
        }
        if (req.method === 'POST' && pathname === '/api/access/close') {
          const input = await readInput(); if (!input) return send(res, 400, { error: 'Некорректный запрос.' });
          if (input.confirm !== true) return send(res, 400, { error: 'Нужно подтверждение.' });
          if (!access.info().passkeys && input.register) {
            // Bootstrap: the first close enrolls this device's fingerprint as the owner identity.
            const origin = originOf(req);
            try { if (!origin) throw new Error('Неверный адрес сайта.'); await access.registerFinish(input.register, origin, input.name); }
            catch (error) { return send(res, 400, { error: error.message || 'Не удалось настроить отпечаток.' }); }
          } else if (!access.info().passkeys && !access.hasPin()) {
            return send(res, 409, { error: 'Сначала задайте ПИН или добавьте отпечаток этого устройства.' });
          } else {
            const failure = await confirmOwner(input); if (failure) return send(res, failure.code, { error: failure.error });
          }
          await access.setOpen(false);
          sessions.clear();
          await startSession(req, res); // the owner who closed it stays signed in
          return send(res, 200, access.info());
        }
        if (req.method === 'POST' && pathname === '/api/access/pin') {
          // Set/change the PIN. Changing needs the current PIN or a fingerprint; the first PIN is free only while access is open and no fingerprint is enrolled.
          const input = await readInput(); if (!input) return send(res, 400, { error: 'Некорректный запрос.' });
          if (!/^\d{4}$/.test(String(input.pin ?? ''))) return send(res, 400, { error: 'ПИН — ровно 4 цифры.' });
          if (access.hasPin() || !access.isOpen() || access.info().passkeys) {
            const failure = await confirmOwner({ assertion: input.assertion, pin: input.current_pin });
            if (failure) return send(res, failure.code, { error: failure.error });
          }
          await access.setPin(input.pin);
          return send(res, 200, access.info());
        }
        if (req.method === 'POST' && pathname === '/api/access/open') {
          const input = await readInput(); if (!input) return send(res, 400, { error: 'Некорректный запрос.' });
          const failure = await confirmOwner(input); if (failure) return send(res, failure.code, { error: failure.error });
          await access.setOpen(true); return send(res, 200, access.info());
        }
        if (req.method === 'POST' && pathname === '/api/passkey/register/options') {
          const origin = originOf(req); if (!origin) return send(res, 400, { error: 'Неверный адрес сайта.' });
          return send(res, 200, access.registerOptions(origin, deviceLabel(req.headers['user-agent'])));
        }
        if (req.method === 'POST' && pathname === '/api/passkey/register') {
          // Adding a device is an owner action too (otherwise anyone could enroll while access is open).
          const input = await readInput(); if (!input) return send(res, 400, { error: 'Некорректный запрос.' });
          if (access.info().passkeys) { const failure = await confirmOwner(input); if (failure) return send(res, failure.code, { error: failure.error }); }
          const origin = originOf(req);
          try { if (!origin) throw new Error('Неверный адрес сайта.'); return send(res, 200, await access.registerFinish(input.register || input, origin, input.name)); }
          catch (error) { return send(res, 400, { error: error.message || 'Не удалось добавить ключ.' }); }
        }
        const removal = /^\/api\/passkey\/([A-Za-z0-9_-]{1,512})$/.exec(pathname);
        if (req.method === 'DELETE' && removal) {
          const input = await readInput(); if (!input) return send(res, 400, { error: 'Некорректный запрос.' });
          const failure = await confirmOwner(input); if (failure) return send(res, failure.code, { error: failure.error });
          return (await access.remove(removal[1])) ? send(res, 200, access.info()) : send(res, 404, { error: 'Ключ не найден.' });
        }
        return send(res, 404, { error: 'Не найдено.' });
      }
      // Модули (студия и др.): маршруты до общей авторизации (воркер по токену, /videos) и статика web.static.
      if (modulesWeb.serveStatic(req, res, pathname)) return;
      if (await modulesWeb.route(req, res, pathname, 'pre')) return;
      // Ада/Роман 13.11 (rollq №1995): отчёты о вылетах виджета — до авторизации, лимиты и маскирование внутри crash-report.mjs
      if (pathname === '/api/crash-report') return crashReports.handle(req, res, send);
      // «Фото → 3D»: публичная раздача картинки Trellis по одноразовому токену (TTL 30 мин), не /api/* — до общей авторизации.
      if (pathname.startsWith('/p3d/') && await servePublicImage(req, res, pathname)) return;
      const mediaFileExempt = ['GET', 'HEAD'].includes(req.method) && /^\/api\/chat\/(?:outbox\/)?files\/[a-f0-9-]{36}$/.test(pathname);
      // #84: кросс-нодовый приём агента по коду (AGT1) сам защищён токеном+PIN+сжиганием после неудач — пускаем мимо общего логина.
      const agentTransferPullExempt = ['GET', 'HEAD'].includes(req.method) && /^\/api\/agent-transfer\/pull\//.test(pathname);
      if (pathname.startsWith('/api/') && !mediaFileExempt && !agentTransferPullExempt && !authorized(req)) return send(res, 401, { error: 'Войдите, чтобы видеть общую очередь.' });
      if ((pathname === '/editor' || pathname.startsWith('/editor/') || pathname.startsWith('/api/editor/')) && await videoEditor.handle(req, res, pathname, new URL(req.url, 'http://localhost'))) return;
      if (pathname === '/api/tts' && await handleTts({ req, res, pathname, send, body })) return;
      if (pathname.startsWith('/api/') && await modulesWeb.route(req, res, pathname, 'post')) return;
      if (pathname.startsWith('/api/terminal/')) {
        if (!terminal?.enabled) return send(res, 503, { error: 'Отдельный терминал не настроен.' });
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        // A separate bearer, never a cookie or URL parameter. Reject absent Origin too.
        if (!req.headers.origin || crossSite || req.headers.origin !== `${req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`) return send(res, 403, { error: 'Терминал доступен только с этого сайта.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input !== 'object' || Array.isArray(input)) return send(res, 400, { error: 'Некорректный запрос.' });
        if (pathname === '/api/terminal/unlock') {
          if (Object.keys(input).length !== 0) return send(res, 400, { error: 'Лишние поля.' });
          const result = terminal.unlock();
          return send(res, result.status, result);
        }
        const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
        if (!terminal.allowed(token)) return send(res, 403, { error: 'Откройте отдельный доступ к терминалу.' });
        if (pathname === '/api/terminal/lock' && Object.keys(input).length === 0) { terminal.lock(token); return send(res, 200, { locked: true }); }
        if (pathname === '/api/terminal/tabs' && Object.keys(input).length === 0) { const result = await terminal.list(token); return send(res, result.status, result); }
        if (pathname === '/api/terminal/create' && Object.keys(input).length === 0) { const result = await terminal.create(token); return send(res, result.status, result); }
        if (pathname === '/api/terminal/close' && Object.keys(input).length === 1 && typeof input.terminal_id === 'string') { const result = await terminal.close(token, input.terminal_id); return send(res, result.status, result); }
        // Legacy Android clients omit terminal_id; that form addresses only the fixed main OpenCode tab.
        if (pathname === '/api/terminal/screen' && Object.keys(input).length === 0) { const result = await terminal.screen(token, 'opencode'); return send(res, result.status, result); }
        if (pathname === '/api/terminal/screen' && Object.keys(input).length === 1 && typeof input.terminal_id === 'string') { const result = await terminal.screen(token, input.terminal_id); return send(res, result.status, result); }
        if (pathname === '/api/terminal/input') {
          const keys = Object.keys(input).sort().join(',');
          const legacy = keys === 'text' && typeof input.text === 'string';
          if (!legacy && (keys !== 'terminal_id,text' || typeof input.terminal_id !== 'string' || typeof input.text !== 'string')) return send(res, 400, { error: 'Укажите вкладку и ввод.' });
          const result = await terminal.input(token, legacy ? 'opencode' : input.terminal_id, input.text);
          return send(res, result.status, result);
        }
        return send(res, 400, { error: 'Некорректное действие с терминалом.' });
      }
      if (pathname === '/api/providers' && req.method === 'GET') {
        try { return send(res, 200, await providerConnections.list()); } catch { return send(res, 503, { error: 'Не удалось загрузить провайдеров OpenCode.' }); }
      }
      if (pathname === '/api/providers/connect' || pathname === '/api/providers/complete') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input !== 'object') return send(res, 400, { error: 'Некорректный запрос.' });
        try { return send(res, 200, pathname.endsWith('/complete') ? await providerConnections.complete(input.attempt_id, input.code) : await providerConnections.connect(input)); }
        catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'OpenCode не подтвердил подключение. Проверьте выбранный способ входа.' }); }
      }
      if (pathname === '/api/providers/status' && req.method === 'GET') {
        try { return send(res, 200, await providerConnections.status(new URL(req.url, 'http://localhost').searchParams.get('attempt_id'))); }
        catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Статус подключения недоступен.' }); }
      }
      if (pathname === '/api/providers/accounts') {
        if (req.method !== 'GET') return send(res, 405, { error: 'Метод не поддерживается.' });
        const providerId = new URL(req.url, 'http://localhost').searchParams.get('provider_id');
        if (!providerId) return send(res, 400, { error: 'Укажите provider_id.' });
        try { return send(res, 200, await providerConnections.accounts(providerId)); }
        catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Не удалось загрузить аккаунты.' }); }
      }
      if (pathname === '/api/providers/accounts' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input !== 'object' || typeof input.provider_id !== 'string' || typeof input.label !== 'string' || !input.label.trim() || input.label.length > 100 || !input.value || typeof input.value !== 'object') return send(res, 400, { error: 'Укажите provider_id, label и value.' });
        const activate = input.activate !== false;
        try { return send(res, 200, await providerConnections.addAccount(input.provider_id, input.label.trim(), input.value, activate)); }
        catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Не удалось добавить аккаунт.' }); }
      }
      if (pathname === '/api/providers/accounts/switch' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input.credential_id !== 'string') return send(res, 400, { error: 'Укажите credential_id.' });
        try { return send(res, 200, await providerConnections.switchAccount(input.credential_id)); }
        catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Не удалось переключить аккаунт.' }); }
      }
      if (pathname === '/api/providers/accounts/rename' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input.credential_id !== 'string' || typeof input.label !== 'string' || !input.label.trim() || input.label.length > 100) return send(res, 400, { error: 'Укажите credential_id и label.' });
        try { return send(res, 200, await providerConnections.renameAccount(input.credential_id, input.label.trim())); }
        catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Не удалось переименовать аккаунт.' }); }
      }
      if (pathname === '/api/providers/accounts/remove' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input.credential_id !== 'string') return send(res, 400, { error: 'Укажите credential_id.' });
        try { return send(res, 200, await providerConnections.removeAccount(input.credential_id)); }
        catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Не удалось удалить аккаунт.' }); }
      }
      if (pathname === '/api/claude-subscription/status' && req.method === 'GET') {
        try { return send(res, 200, await claudeSubscription.status()); }
        catch { return send(res, 503, { error: 'Не удалось проверить подписку Claude Code.' }); }
      }
      if (['/api/claude-subscription/connect', '/api/claude-subscription/complete', '/api/claude-subscription/cancel'].includes(pathname)) {
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input !== 'object' || Array.isArray(input)) return send(res, 400, { error: 'Некорректный запрос.' });
        try {
          if (pathname.endsWith('/connect')) { if (Object.keys(input).length) return send(res, 400, { error: 'Лишние поля.' }); return send(res, 200, await claudeSubscription.begin()); }
          if (pathname.endsWith('/cancel')) { if (Object.keys(input).length) return send(res, 400, { error: 'Лишние поля.' }); return send(res, 200, await claudeSubscription.cancel()); }
          if (Object.keys(input).length !== 1 || typeof input.code !== 'string') return send(res, 400, { error: 'Введите код авторизации.' });
          return send(res, 200, await claudeSubscription.complete(input.code));
        } catch (error) { return send(res, [400, 409, 502, 503].includes(error.status) ? error.status : 503, { error: error.message || 'Не удалось подключить Claude Code.' }); }
      }
      if (pathname === '/api/vps' && req.method === 'GET') {
        try { return send(res, 200, await vpsMonitor()); }
        catch { return send(res, 503, { error: 'Не удалось получить показатели VPS.' }); }
      }
      // Онбординг-тур: отметка «показан» одна на сеть (инстанс), не на браузер/устройство.
      if (pathname === '/api/onboarding/status' || pathname === '/api/onboarding/seen') {
        const onbFile = process.env.DUBBING_ONBOARDING_FILE || '/root/.config/noa/onboarding-tour.json';
        if (pathname === '/api/onboarding/status' && req.method === 'GET') {
          try { const d = JSON.parse(await readFile(onbFile, 'utf8')); return send(res, 200, { seen: d.seen === true }); }
          catch (error) { if (error.code === 'ENOENT') return send(res, 200, { seen: false }); return send(res, 503, { error: 'Не удалось прочитать отметку тура.' }); }
        }
        if (pathname === '/api/onboarding/seen' && req.method === 'POST') {
          try {
            await mkdir(path.dirname(onbFile), { recursive: true, mode: 0o700 });
            const tmp = `${onbFile}.${process.pid}.tmp`;
            await writeFile(tmp, JSON.stringify({ seen: true, at: new Date().toISOString() }), { mode: 0o600 });
            await rename(tmp, onbFile);
            return send(res, 200, { seen: true });
          } catch { return send(res, 503, { error: 'Не удалось сохранить отметку тура.' }); }
        }
        return send(res, 405, { error: 'Метод не поддерживается.' });
      }
      // Useful links (🔗 Ссылки): everyone reads; agents add/change/remove only by a direct local request
      // (127.0.0.1:3000 without proxy/tunnel headers), never through nginx or a tunnel.
      if (pathname === '/api/links' || /^\/api\/links\/[a-z0-9-]{1,64}$/.test(pathname)) {
        if (pathname === '/api/links' && req.method === 'GET') {
          try { return send(res, 200, { links: await linksStore.list(), groups: LINK_GROUPS }); }
          catch { return send(res, 503, { error: 'Не удалось загрузить ссылки.' }); }
        }
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['x-real-ip'] && !req.headers.forwarded
          && !req.headers['cf-connecting-ip'] && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
        if (!local) return send(res, 403, { error: 'Изменять ссылки могут только агенты на сервере (локальный API).' });
        if (pathname === '/api/links' && req.method === 'POST') {
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
          try { return send(res, 200, { link: await linksStore.upsert(input) }); }
          catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить ссылку.' }); }
        }
        if (pathname !== '/api/links' && req.method === 'DELETE') {
          try { return send(res, 200, { removed: await linksStore.remove(pathname.slice('/api/links/'.length)) }); }
          catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось удалить ссылку.' }); }
        }
        return send(res, 405, { error: 'Метод не поддерживается.' });
      }
      // Fixed public read-only views: no arbitrary IDs and no other board/chat data.
      const shareMatch = /^\/share\/(youtube|instagram)$/.exec(pathname);
      const statusBoardMatch=/^\/(youtube-language-status|instagram-publication-status)(?:\/(status\.json)?)?$/.exec(pathname);
      if(statusBoardMatch){
        if(!['GET','HEAD'].includes(req.method))return send(res,405,{error:'Только просмотр.'});
        const kind=statusBoardMatch[1]==='youtube-language-status'?'youtube':'instagram';
        const data=await loadStatusBoard(kind);
        res.setHeader('Cache-Control','no-store');
        if(req.method==='HEAD'){res.writeHead(200);return res.end();}
        if(statusBoardMatch[2])return send(res,200,data);
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(renderStatusBoard(kind,data));
      }
      const publicTaskMatch = /^\/api\/public-tasks\/(youtube|instagram)$/.exec(pathname);
      if (shareMatch || publicTaskMatch) {
        if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, { error: 'Только просмотр.' });
        if (publicTaskMatch) {
          const task = publicTask(await tasksStore.list(), publicTaskMatch[1]);
          if (!task) return send(res, 404, { error: 'Задача недоступна.' });
          res.setHeader('Cache-Control', 'no-store');
          if (req.method === 'HEAD') { res.writeHead(200); return res.end(); }
          return send(res, 200, { task, server_time: new Date().toISOString() });
        }
        const html = renderPublicTask(shareMatch[1]);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return req.method === 'HEAD' ? res.end() : res.end(html);
      }
      // Task board: read-only. Writing is local-only via task_board/tasks-cli.mjs.
      if (pathname === '/api/tasks' && req.method === 'GET') {
        try {
          const now = Date.now();
          // Завершённая карточка видна во вкладке «Задачи» не дольше 24ч — сам стор хранит её дальше
          // (для tasks-cli/аудита), фильтр только на выдаче для веб-вкладки (владелец, #45, 17 окт 2026).
          const TASK_VISIBLE_AFTER_DONE_MS = 24 * 60 * 60 * 1000;
          const reqParams = new URL(req.url, 'http://x').searchParams;
          const wantProject = reqParams.get('project');
          const wantAll = reqParams.get('all') === '1'; // ?all=1 — вместе с завершёнными старше 24 ч (кнопка «Показать архив»)
          // chat_id: server-side exact match only (#45 v2, Техник). null on 0 or 2+ matches — the UI
          // must never guess; replaces the old client-side fuzzy executor match in tasks.js.
          // Background refresh, like /api/chat/sessions: a cold `opencode api get` (up to 30s after a
          // restart) used to turn the whole board into 503 (P2, 12.11.2026); chat_id uses the saved list.
          if (chatSessions) Promise.resolve(chatSessions.refresh?.()).catch(error => console.error('[tasks] sessions refresh failed:', error?.message || error));
          const chatList = chatSessions ? chatSessions.list() : [];
          const resolveChatId = executor => {
            if (typeof executor !== 'string' || !executor.trim()) return null;
            const needle = executor.trim().toLowerCase();
            const matches = chatList.filter(item => typeof item.title === 'string' && item.title.trim().toLowerCase() === needle);
            return matches.length === 1 ? matches[0].id : null;
          };
          const tasks = (await tasksStore.list()).filter(task => {
            if (wantProject && task.project !== wantProject) return false;
            if (wantAll || task.status !== 'completed') return true;
            const updatedAt = task.updated_at ? new Date(task.updated_at).getTime() : NaN;
            return !Number.isFinite(updatedAt) || now - updatedAt <= TASK_VISIBLE_AFTER_DONE_MS;
          }).map(task => ({ ...task, chat_id: resolveChatId(task.executor) }));
          return send(res, 200, { tasks, server_time: new Date().toISOString() });
        }
        catch (error) { console.error('[tasks] list failed:', error?.message || error); return send(res, 503, { error: 'Не удалось загрузить задачи.' }); }
      }
      // Video covers for the task board «🖼» (owner, 7 Oct 2026): status/covers/<id>/<main|lang>.jpg, then the language
      // covers of Grisha's audit status/yt-audit/<id>/<lang>.jpg. Fixed pattern only — no other paths are reachable.
      const coverMatch = /^\/api\/covers\/([A-Za-z0-9_-]{11})\/(main|[a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\.jpg$/.exec(pathname);
      if (coverMatch && req.method === 'GET') {
        const statusDir = process.env.DUBBING_STATUS_DIR || path.join(root, '..', 'status');
        for (const dir of ['covers', 'yt-audit']) {
          const file = path.join(statusDir, dir, coverMatch[1], `${coverMatch[2]}.jpg`);
          const info = await stat(file).catch(() => null);
          if (!info?.isFile() || info.size > 10 * 1024 * 1024) continue;
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': info.size, 'Cache-Control': 'private, max-age=300' });
          await pipeline(createReadStream(file), res); return;
        }
        return send(res, 404, { error: 'Обложки нет.' });
      }
      if (pathname === '/api/implementation-checklist' && req.method === 'GET') {
        try {
          const checklist = await readFile(path.join(root, '..', 'IMPLEMENTATION-CHECKLIST.md'), 'utf8');
          const items = [...checklist.matchAll(/^(\d+)\. \[([ x])\] \*\*(.+?)\*\*(.*)$/gm)].map(([, number, mark, title, detail]) => ({ number: Number(number), completed: mark === 'x', title, detail: detail.trim() }));
          return send(res, 200, { items });
        } catch { return send(res, 503, { error: 'План работ временно недоступен.' }); }
      }
      if (pathname === '/api/rooms') {
        if (!groupRooms) return send(res, 503, { error: 'Совместные комнаты недоступны.' });
        if (req.method === 'GET') { try { { const rooms = await groupRooms.list(); return send(res, 200, { rooms: Array.isArray(rooms) ? await Promise.all(rooms.map(withChief)) : rooms }); } } catch { return send(res, 503, { error: 'Не удалось загрузить комнаты.' }); } }
        if (req.method === 'POST') {
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
          if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['source_id', 'participant_ids', 'title', 'context', 'request_id'].includes(key))) return send(res, 400, { error: 'Некорректная комната.' });
          const sender = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || req.socket.remoteAddress;
          if (!roomRate(`room-create:${sender}`, input.request_id || randomUUID(), 5, 3_600_000)) return send(res, 429, { error: 'Слишком много новых комнат. Подождите.' });
          try { return send(res, 201, { room: await groupRooms.create(input) }); }
          catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось создать комнату.' }); }
        }
        return send(res, 405, { error: 'Метод не поддерживается.' });
      }
      const roomMatch = /^\/api\/rooms\/(room_[a-f0-9-]{36})(?:\/(participants|remove-participant|messages|delete|rename|pin|avatar))?$/.exec(pathname);
      if (roomMatch) {
        if (!groupRooms) return send(res, 503, { error: 'Совместные комнаты недоступны.' });
        const [, id, action] = roomMatch;
        if (req.method === 'GET' && action === 'messages') {
          const q = new URL(req.url, 'http://localhost').searchParams;
          try { return send(res, 200, await groupRooms.delta(id, { after_seq: q.get('after_seq'), before_seq: q.get('before_seq'), limit: q.get('limit') })); }
          catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось загрузить сообщения.' }); }
        }
        if (req.method === 'GET' && !action) {
          try { return send(res, 200, { room: await withChief(await groupRooms.get(id)) }); }
          catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось загрузить комнату.' }); }
        }
        if (req.method !== 'POST' && !(req.method === 'PATCH' && action === 'avatar')) return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input !== 'object' || Array.isArray(input)) return send(res, 400, { error: 'Некорректный запрос.' });
        try {
          if (action === 'avatar' && req.method === 'PATCH' && Object.keys(input).length === 1 && Object.hasOwn(input, 'avatar')) return send(res, 200, { room: await groupRooms.setAvatar(id, input.avatar) });
          if (action === 'rename' && Object.keys(input).length === 1 && Object.hasOwn(input, 'title')) return send(res, 200, { room: await groupRooms.rename(id, input.title) });
          if (action === 'pin' && Object.keys(input).length === 1 && Object.hasOwn(input, 'pinned')) return send(res, 200, { room: await groupRooms.pin(id, input.pinned) });
          if (action === 'participants' && Object.keys(input).every(key => key === 'agent_id')) return send(res, 200, { room: await groupRooms.add(id, input.agent_id) });
          if (action === 'remove-participant' && Object.keys(input).every(key => key === 'agent_id')) return send(res, 200, { room: await groupRooms.removeParticipant(id, input.agent_id) });
          if (action === 'messages' && Object.keys(input).every(key => ['request_id', 'text', 'to', 'reply_to', 'quote', 'files'].includes(key))) {
            // Attachments reuse the personal-chat store: ids come from POST /api/chat/files; the server resolves them (never trusts client paths).
            if (input.files !== undefined) {
              if (!Array.isArray(input.files) || input.files.length > 5 || new Set(input.files).size !== input.files.length || input.files.some(item => typeof item !== 'string')) return send(res, 400, { error: 'Можно прикрепить до 5 разных файлов.' });
              try { input.files = (await Promise.all(input.files.map(fileId => chatFiles.get(fileId)))).map(({ id: fileId, name, mime, previewMime, size, path: filePath }) => ({ id: fileId, name, mime, previewMime, size, path: filePath })); }
              catch (error) { return send(res, error.status === 404 || error.status === 409 || error.status === 400 ? error.status : 503, { error: 'Прикреплённый файл не найден или повреждён.' }); }
            }
            const sender = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || req.socket.remoteAddress;
            if (!roomRate(`room-send:${sender}:${id}`, input.request_id, 10, 60_000)) return send(res, 429, { error: 'Слишком много сообщений в комнате. Подождите.' });
            return send(res, 202, { message: await groupRooms.send(id, input) });
          }
          if (action === 'delete' && Object.keys(input).every(key => key === 'confirm')) {
            const room = await groupRooms.get(id);
            if (input.confirm !== room.title) return send(res, 400, { error: 'Подтвердите название комнаты перед удалением.' });
            return send(res, 200, await groupRooms.remove(id));
          }
          return send(res, 400, { error: 'Некорректное действие с комнатой.' });
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить комнату.' }); }
      }
      const taskMatch = /^\/api\/tasks\/(tsk_[a-f0-9-]{36})$/.exec(pathname);
      if (taskMatch && req.method === 'GET') {
        try {
          const task = await tasksStore.get(taskMatch[1]);
          return task ? send(res, 200, task) : send(res, 404, { error: 'Задача не найдена.' });
        } catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Не удалось загрузить задачу.' }); }
      }
      // FCM token registration for push notifications
      if (pathname === '/api/fcm/register' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input.token !== 'string' || !input.token.trim() || typeof input.session_id !== 'string' || !fcmTokensStore.validateSession(input.session_id)) return send(res, 400, { error: 'Укажите корректные session_id и FCM token.' });
        try {
          const result = await fcmTokensStore.upsert(input.session_id, input.token);
          return send(res, 200, result);
        } catch { return send(res, 503, { error: 'Не удалось сохранить токен.' }); }
      }
      // Web Push for the installed site (PWA): public VAPID key, subscribe/unsubscribe (subscriptions are push-service URLs only).
      if (pathname === '/api/webpush/key' && req.method === 'GET') {
        try { return send(res, 200, { publicKey: await webPush.publicKey() }); } catch { return send(res, 503, { error: 'Web Push недоступен.' }); }
      }
      if (pathname === '/api/webpush/watch' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        try { return send(res, 200, await webPush.watch(typeof input?.endpoint === 'string' ? input.endpoint : '', input?.session_id ?? null)); }
        catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить.' }); }
      }
      if ((pathname === '/api/webpush/subscribe' || pathname === '/api/webpush/unsubscribe') && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        try {
          if (pathname.endsWith('/unsubscribe')) return send(res, 200, await webPush.unsubscribe(typeof input?.endpoint === 'string' ? input.endpoint : ''));
          return send(res, 200, await webPush.subscribe({ ...(input || {}), ua: req.headers['user-agent'] }));
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить подписку.' }); }
      }
      if (pathname === '/api/fcm/send' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['session_id', 'title', 'body', 'request_id', 'confirm', 'room_id', 'url', 'urgent'].includes(key)) || (input.urgent !== undefined && typeof input.urgent !== 'boolean') || (input.url !== undefined && !pushLink(input.url)) || (input.room_id !== undefined && (typeof input.room_id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.room_id))) || !fcmTokensStore.validateSession(input.session_id) || !fcmTokensStore.validateRequest(input.request_id) || input.confirm !== true || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200 || typeof input.body !== 'string' || !input.body.trim() || input.body.length > 1000) return send(res, 400, { error: 'Укажите session_id, title/body, UUID request_id и confirm=true.' });
        // Решение владельца 07.11: push на телефон — только от координатора (основная сессия); остальным агентам 403, каждый вызов в журнал.
        logPushAudit(input.session_id, input.urgent === true, `[fcm/send${input.session_id === chatSessions?.mainId ? '' : ' BLOCKED'}] ${input.title}: ${input.body}`);
        if (input.session_id !== chatSessions?.mainId) return send(res, 403, { error: 'Push владельцу шлёт только координатор. Нужное владельцу — координатору через send_message.' });
        try {
          const previous = await fcmTokensStore.sent(input.request_id);
          if (previous) {
            if (previous.session_id !== input.session_id) return send(res, 409, { error: 'Этот request_id уже использован для другого адресата.' });
            return send(res, 200, { sent: true, duplicate: true, session_id: input.session_id, name: previous.name });
          }
          const token = await fcmTokensStore.target(input.session_id);
          // The same push also goes to the installed site (PWA, Web Push) subscribed for this session.
          const webTargets = webPush ? await webPush.count(input.session_id).catch(() => 0) : 0;
          if (!token && !webTargets) return send(res, 404, { error: 'Устройство для этой сессии ещё не зарегистрировано. Откройте APK или установленный сайт и включите уведомления.' });
          // Tap target for the app: a link (explicit `url`, else the first allowed https link in the text) or the addressed
          // chat (+ room when given). Policy (confirm, request_id, allowed hosts) unchanged otherwise.
          const link = input.url !== undefined ? pushLink(input.url) : linkFromText(input.body);
          const data = link ? { v: '1', kind: 'link', url: link, session_id: input.session_id, ...(input.room_id ? { room_id: input.room_id } : {}) }
            : input.room_id ? { v: '1', kind: 'room', room_id: input.room_id, session_id: input.session_id } : { v: '1', kind: 'session', session_id: input.session_id };
          // Sender's avatar (its stored chat-file UUID) so the app shows the right round icon on the push; omitted when none set.
          const iconId = chatSessions?.iconOf?.(input.session_id);
          if (iconId && /^[a-f0-9-]{36}$/.test(iconId)) data.icon_id = iconId;
          // Urgent (heads-up banner + sound) only when explicitly asked; default is a quiet tray notification.
          if (input.urgent === true) data.urgent = '1';
          let result = { name: '' }, fcmError = null;
          if (token) {
            try { result = await fcmSender.send({ token, title: input.title, body: input.body, data }); }
            catch (error) {
              fcmError = error;
              console.error('[fcm] send failed', input.session_id, error.status || 502, error.message);
              if (error.status === 404) await fcmTokensStore.clear(input.session_id).catch(() => {});
            }
          }
          const web = webTargets ? await webPush.send(input.session_id, { title: input.title, body: input.body, data }).catch(() => ({ sent: 0 })) : { sent: 0 };
          if (!result?.name && !web.sent) throw fcmError || Object.assign(new Error('Push не доставлен ни в приложение, ни в установленный сайт.'), { status: 503 });
          const recorded = await fcmTokensStore.record(input.request_id, input.session_id, result?.name ? result : { name: `webpush:${web.sent}` });
          return send(res, 200, { sent: true, duplicate: false, session_id: input.session_id, name: recorded.name, web_push: web.sent });
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось отправить push.' }); }
      }
      if (pathname === '/api/agent-questions/pending' && req.method === 'GET') {
        return send(res, 200, await cachedFor('askq-pending', 1000, () => agentQuestions.summary()).catch(() => ({ total: 0, sessions: {} })));
      }
      if (pathname === '/api/chat/sessions') {
        if (!chatSessions) return send(res, 503, { error: 'Управление чатами не подключено.' });
        if (req.method === 'GET') {
          // refresh() calls out to the opencode CLI (and, per new session, a child process to classify
          // it) and already throttles itself to once per 10s internally (chat-sessions.mjs refreshedAt).
          // Under CPU overload a full refresh can take minutes; blocking the response on it would make
          // this route just as slow. list()/activity()/mainTitle() below read already-in-memory state
          // (own mutations like create/remove apply to it directly), so run refresh() in the background
          // and answer immediately — it only needs to catch up sessions created outside this API.
          const projectKey = new URL(req.url, 'http://x').searchParams.get('project') || '';
          const payload = await cachedFor('sessions:' + projectKey, 2500, async () => {
          Promise.resolve(chatSessions.refresh?.()).catch(error => console.error('[chat/sessions] refresh failed:', error?.message || error));
          // Agent status for Android parity with VPS2; never blocks the list if the status source fails.
          const statuses = await Promise.resolve(chatSessions.agentStatuses?.()).catch(() => null) || {};
          const wantProject = new URL(req.url, 'http://x').searchParams.get('project');
          // #133: в общем виде (без project или project=default) главные агенты (isAgentMain) всегда видны —
          // это постоянный состав студии, не проектная задача. При явном выборе конкретного отдела
          // фильтр остаётся строгим: главные агенты других отделов не должны туда попадать.
          // Исключение — chatSessions.mainId (собственная сессия, "домашняя" вкладка): клиент (chat.js)
          // всегда держит её в открытых вкладках и не умеет восстановить доступ, если она пропадает
          // из списка, поэтому её фильтр по project не должен скрывать (регрессия: пропадала вкладка
          // при застрявшем localStorage.selectedProject у клиента на отделе).
          const isDefaultView = !wantProject || wantProject === 'default';
          // Решение владельца 29.10.2026: список шторки должен показывать ВСЕХ агентов, сгруппированных
          // по отделам на клиенте, без скрытия по выбранному проекту — иначе агенты "пропадают" из шторки
          // при переключении отдела. project=all снимает фильтр полностью; карта сети (agents.js) этот
          // режим не использует и продолжает запрашивать конкретный project/default как раньше.
          // владелец 23.12: агенты архивного отдела (departments.json archived:true) скрыты с панели во всех видах, кроме mainId; сессии не трогаем.
          let archivedDepts = new Set(); try { const d = JSON.parse(readFileSync('/root/.noa/module-data/departments/departments.json', 'utf8')); archivedDepts = new Set((Array.isArray(d) ? d : d.departments || []).filter(x => x?.archived === true).map(x => x.id)); } catch {}
          const sessions = (wantProject === 'all' ? chatSessions.list() : chatSessions.list().filter(item => (item.id === chatSessions.mainId || (isDefaultView ? (item.isAgentMain || !item.project || item.project === 'default') : (item.project === wantProject || item.all_projects === true || (Array.isArray(item.extra_projects) && item.extra_projects.includes(wantProject)) || item.zone === 'Кризис менеджер'))))).filter(item => item.id === chatSessions.mainId || !archivedDepts.has(item.project)).map(item => (statuses[item.id] ? { ...item, status: statuses[item.id] } : item));
          const mainTitle = await Promise.resolve(chatSessions.mainTitle?.()).catch(() => null) ?? 'координатор';
          return { sessions, main_id: chatSessions.mainId, main_title: mainTitle };
          });
          return send(res, 200, payload); }
        if (req.method === 'POST') {
          shortCache.clear();
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
          if ((input?.kind !== 'agent' || input.title !== undefined) && (typeof input?.title !== 'string' || !input.title.trim() || input.title.length > 100)) return send(res, 400, { error: 'Название: от 1 до 100 символов.' });
          if (input.kind !== undefined && !['chat', 'agent'].includes(input.kind)) return send(res, 400, { error: 'Некорректный тип: chat или agent.' });
          const next = chatMutation.then(() => (input.kind === 'agent' && chatSessions.createAgent
            ? chatSessions.createAgent({
                title: input.title?.trim(), zone: input.zone, engine: input.engine, project: input.project, server: input.server,
                kit: input.kit, forbidden: input.forbidden, reports_to: input.reports_to, push_access: input.push_access,
                push_extra: input.push_extra, status: input.status,
              })
            : chatSessions.create(input.title.trim()))); chatMutation = next.catch(() => {});
          try { return send(res, 201, await next); }
          catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось подтвердить создание. Проверьте список перед повтором.' }); }
        }
        if (req.method === 'DELETE') {
          shortCache.clear();
          if (!chatSessions.remove) return send(res, 503, { error: 'Удаление недоступно.' });
          const id = new URL(req.url, 'http://localhost').searchParams.get('session_id');
          const next = chatMutation.then(() => chatSessions.remove(id)); chatMutation = next.catch(() => {});
          try {
            const result = await next;
            for (const removedId of result.removed ?? []) { try { await chatOutbox.clearSession?.(removedId); } catch {} }
            return send(res, 200, { ...result, main_id: chatSessions.mainId, main_title: await chatSessions.mainTitle?.() ?? 'координатор' });
          } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось удалить. OpenCode не подтвердил удаление.' }); }
        }
        return send(res, 405, { error: 'Метод не поддерживается.' });
      }
      if (pathname === '/api/chat/agents/deep-sleep' && req.method === 'POST') {
        try { const input = await body(req); const done = toggleDeepSleep(null, input?.agent_id, input?.on); shortCache.delete('activity'); return send(res, 200, done); }
        catch (error) { return send(res, [400, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 404, 409].includes(error.status) ? error.message : 'Не удалось переключить сон.' }); }
      }
      if (pathname === '/api/chat/agents/sleep' && req.method === 'POST') {
        try { const done = await sleepAction(null, await body(req)); shortCache.delete('activity'); return send(res, 200, done); }
        catch (error) { console.warn(JSON.stringify({ event: 'sleep_action_error', error: error.message })); return sleepError(res, error); }
      }
      if (pathname === '/api/chat/agents/activity' && req.method === 'GET') {
        if (!chatSessions?.activity) return send(res, 503, { error: 'Статусы агентов недоступны.' });
        try { return send(res, 200, await cachedFor('activity', 2500, () => chatSessions.activity())); }
        catch { return send(res, 503, { error: 'Не удалось получить статусы агентов.' }); }
      }
      if (pathname === '/api/chat/agents/subagents' || pathname === '/api/chat/agents/message') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (pathname.endsWith('/subagents')) {
          if (!chatSessions?.createSubagent) return send(res, 503, { error: 'Создание подагентов недоступно.' });
          if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['parent_id', 'title'].includes(key)) || typeof input.parent_id !== 'string' || typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 100) return send(res, 400, { error: 'Укажите родительского агента и название до 100 символов.' });
          const next = chatMutation.then(() => chatSessions.createSubagent(input.parent_id, input.title)); chatMutation = next.catch(() => {});
          try { return send(res, 201, await next); }
          catch (error) { return send(res, [400, 404].includes(error.status) ? error.status : 503, { error: [400, 404].includes(error.status) ? error.message : 'Не удалось подтвердить создание подагента.' }); }
        }
        if (!chatSessions?.sendAgentMessage) return send(res, 503, { error: 'Связь агентов недоступна.' });
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['from_id', 'to_id', 'request_id', 'text'].includes(key)) || typeof input.from_id !== 'string' || typeof input.to_id !== 'string' || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 8000 || typeof input.request_id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.request_id)) return send(res, 400, { error: 'Укажите двух агентов, текст до 8000 символов и UUID отправки.' });
        { const why = await coreHooks.checkAgentAction?.(input.from_id, 'message'); if (why) return send(res, 409, { error: why }); }
        const key = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || req.socket.remoteAddress;
        const old = chatAttempts.get(key);
        const attempts = old?.until > Date.now() ? old : { count: 0, until: Date.now() + 60_000 };
        if (attempts.count >= 10) return send(res, 429, { error: 'Слишком много сообщений. Подождите минуту.' });
        attempts.count++; chatAttempts.set(key, attempts);
        const next = chatMutation.then(() => chatSessions.sendAgentMessage({ ...input, text: input.text.trim() })); chatMutation = next.catch(() => {});
        try { return send(res, 202, { message: await next }); }
        catch (error) { return send(res, [400, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 404, 409].includes(error.status) ? error.message : 'Не удалось подтвердить доставку. Повторите отправку с тем же UUID.' }); }
      }
      if (pathname === '/api/chat/agent/name-suggest' && req.method === 'GET') {
        if (!chatSessions?.suggestAgentName) return send(res, 503, { error: 'Подсказка имени недоступна.' });
        const zone = new URL(req.url, 'http://localhost').searchParams.get('zone') || '';
        return send(res, 200, { ...chatSessions.suggestAgentName(zone), zones: chatSessions.knownZones ? chatSessions.knownZones() : [] });
      }
      if (pathname === '/api/chat/agent/name' && req.method === 'POST') {
        if (!chatSessions?.renameMain) return send(res, 503, { error: 'Переименование недоступно.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        try { return send(res, 200, { main_title: await chatSessions.renameMain(input?.title) }); }
        catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить имя.' }); }
      }
      if (pathname === '/api/chat/agents/name' && req.method === 'POST') {
        if (!chatSessions?.renameAgent) return send(res, 503, { error: 'Переименование агентов недоступно.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (typeof input?.session_id !== 'string' || typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 100) return send(res, 400, { error: 'Укажите агента и имя до 100 символов.' });
        const next = chatMutation.then(() => chatSessions.renameAgent(input.session_id, input.title)); chatMutation = next.catch(() => {});
        try { return send(res, 200, await next); }
        catch (error) { return send(res, [400, 404].includes(error.status) ? error.status : 503, { error: [400, 404].includes(error.status) ? error.message : 'Не удалось подтвердить новое имя агента.' }); }
      }
      if (pathname === '/api/chat/agents/icon' && req.method === 'POST') {
        if (!chatSessions?.setIcon) return send(res, 503, { error: 'Иконки агентов недоступны.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (typeof input?.session_id !== 'string' || typeof input.file_id !== 'string') return send(res, 400, { error: 'Укажите агента и иконку.' });
        try {
          const icon = await chatFiles.get(input.file_id);
          if (icon.size > 1024 * 1024 || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(icon.previewMime)) return send(res, 400, { error: 'Иконка: PNG, JPEG, GIF или WebP, не больше 1 МБ.' });
          const next = chatMutation.then(() => chatSessions.setIcon(input.session_id, input.file_id)); chatMutation = next.catch(() => {});
          return send(res, 200, await next);
        } catch (error) { return send(res, [400, 404].includes(error.status) ? error.status : 503, { error: [400, 404].includes(error.status) ? error.message : 'Не удалось сохранить иконку.' }); }
      }
      if (pathname === '/api/chat/agents/settings') {
        if (!chatSessions?.settings || !chatSessions.updateSettings) return send(res, 503, { error: 'Настройки агентов недоступны.' });
        if (req.method === 'GET') {
          const id = new URL(req.url, 'http://localhost').searchParams.get('session_id') || chatSessions.mainId;
          try { return send(res, 200, { settings: await chatSessions.settings(id) }); }
          catch (error) { return send(res, [400, 404].includes(error.status) ? error.status : 503, { error: [400, 404].includes(error.status) ? error.message : 'Не удалось загрузить настройки агента.' }); }
        }
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.session_id !== 'string' || Object.keys(input).some(key => !['session_id', 'title', 'instructions', 'engine', 'model', 'claude_model', 'project', 'project_main', 'extra_projects'].includes(key))) return send(res, 400, { error: 'Укажите агента и изменяемые настройки.' });
        const key = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || req.socket.remoteAddress;
        const old = chatAttempts.get(key);
        const attempts = old?.until > Date.now() ? old : { count: 0, until: Date.now() + 60_000 };
        if (attempts.count >= 10) return send(res, 429, { error: 'Слишком много изменений. Подождите минуту.' });
        attempts.count++; chatAttempts.set(key, attempts);
        const { session_id: id, ...changes } = input;
        const next = chatMutation.then(() => chatSessions.updateSettings(id, changes)); chatMutation = next.catch(() => {});
        try { return send(res, 200, { ...(await next), main_id: chatSessions.mainId, main_title: await chatSessions.mainTitle?.() ?? 'координатор' }); }
        catch (error) { return send(res, [400, 404, 409, 503].includes(error.status) ? error.status : 503, { error: [400, 404, 409, 503].includes(error.status) ? error.message : 'Не удалось подтвердить настройки агента. Проверьте их перед повтором.' }); }
      }
      if (pathname === '/api/chat/agents/stop' && req.method === 'POST') {
        if (!chatSessions?.stop) return send(res, 503, { error: 'Остановка недоступна.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input.session_id !== 'string' || Object.keys(input).length !== 1) return send(res, 400, { error: 'Укажите агента.' });
        try { return send(res, 200, await chatSessions.stop(input.session_id)); }
        catch (error) { return send(res, [400, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 404, 409].includes(error.status) ? error.message : 'Не удалось остановить ответ.' }); }
      }
      if (pathname === '/api/chat/claude/status' && req.method === 'GET') {
        if (!chatSessions?.claudeStatus) return send(res, 503, { error: 'Claude Code не подключён к сайту.' });
        try { return send(res, 200, await chatSessions.claudeStatus()); }
        catch { return send(res, 503, { error: 'Не удалось проверить Claude Code.' }); }
      }
      if (pathname === '/api/ai-limits' && req.method === 'GET') {
        try { return send(res, 200, await aiLimits()); }
        catch { return send(res, 503, { error: 'Не удалось проверить лимиты ИИ.' }); }
      }
      if (pathname === '/api/ai-limits/refresh' && req.method === 'POST') {
        try { return send(res, 200, await aiLimits({ force: true })); }
        catch { return send(res, 503, { error: 'Не удалось проверить лимиты ИИ.' }); }
      }
      let activeChat = chat;
      // P1 13.11: for non-/api/chat paths activeChat is the legacy OpenCode chat; the bridge panel must talk to the real main agent (its own engine, Claude).
      const mainChatOf = () => (chatSessions?.mainId && chatSessions.resolve ? chatSessions.resolve(chatSessions.mainId) : null) || activeChat;
      if (pathname.startsWith('/api/chat/')) {
        // A misspelt session parameter must not fall back to the main agent's chat.
        const params = new URL(req.url, 'http://localhost').searchParams;
        if (params.get('session_id') === '' || (!params.has('session_id') && ['session', 'sessionId', 'sid', 'session-id', 'sessionid'].some(name => params.has(name))))
          return send(res, 400, { error: 'Укажите чат параметром session_id.' });
      }
      if (pathname.startsWith('/api/chat/') && chatSessions) {
        try { activeChat = chatSessions.resolve(new URL(req.url, 'http://localhost').searchParams.get('session_id') || undefined); }
        catch { return send(res, 404, { error: 'Чат не найден.' }); }
      }
      const fileMatch = /^\/api\/chat\/files\/([a-f0-9-]{36})$/.exec(pathname);
      const outboxMatch = /^\/api\/chat\/outbox\/files\/([a-f0-9-]{36})$/.exec(pathname);
      if (outboxMatch && ['GET', 'HEAD'].includes(req.method)) {
        const requested = new URL(req.url, 'http://localhost').searchParams.get('session_id') || undefined;
        try { chatSessions?.resolve(requested); } catch { return send(res, 404, { error: 'Чат не найден.' }); }
        const sessionId = requested || chatSessions?.mainId;
        let file;
        try { file = await chatOutbox.get(sessionId, outboxMatch[1]); }
        catch (error) { return send(res, error.status || 404, { error: 'Файл не найден.' }); }
        const download = new URL(req.url, 'http://localhost').searchParams.get('download') === '1';
        const inline = !download && file.mime !== 'application/vnd.android.package-archive' && (file.mime.startsWith('image/') || file.mime.startsWith('audio/') || file.mime.startsWith('video/'));
        res.setHeader('Content-Type', inline ? file.mime : (download && file.mime !== 'application/octet-stream' ? file.mime : 'application/octet-stream'));
        res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="attachment"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16))}`);
        res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Accept-Ranges', 'bytes');
        let start = 0, end = file.size - 1;
        if (req.headers.range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
          if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); return res.end(); }
          if (!match[1]) start = Math.max(0, file.size - Number(match[2]));
          else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= file.size) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); return res.end(); }
          res.statusCode = 206; res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
        }
        res.setHeader('Content-Length', end - start + 1);
        if (req.method === 'HEAD') return res.end();
        await pipeline(createReadStream(file.path, { start, end }), res); return;
      }
      if (pathname === '/api/chat/outbox' && req.method === 'GET') {
        const requested = new URL(req.url, 'http://localhost').searchParams.get('session_id') || undefined;
        try { chatSessions?.resolve(requested); } catch { return send(res, 404, { error: 'Чат не найден.' }); }
        const sessionId = requested || chatSessions?.mainId;
        try { return send(res, 200, { files: await chatOutbox.list(sessionId) }); }
        catch { return send(res, 503, { error: 'Не удалось загрузить файлы от координатора.' }); }
      }
      if (pathname === '/api/chat/permissions/reply') {
        if (!activeChat?.replyPermission) return send(res, 503, { error: 'Разрешения чата не подключены.' });
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || typeof input.id !== 'string' || !/^per[a-zA-Z0-9_-]{1,200}$/.test(input.id) || !['once', 'reject'].includes(input.decision) || Object.keys(input).some(key => !['id', 'decision'].includes(key))) return send(res, 400, { error: 'Некорректный ответ на разрешение.' });
        try { return send(res, 200, await activeChat.replyPermission(input)); }
        catch (error) { return send(res, [400, 404].includes(error.status) ? error.status : 503, { error: [400, 404].includes(error.status) ? error.message : 'Ответ не подтверждён. Обновите запросы перед повтором.' }); }
      }
      if (pathname === '/api/chat/forms/reply') {
        if (req.method === 'POST' && activeChat && req.headers['content-type']?.startsWith('application/json')) {
          const peek = await body(req).catch(() => null);
          if (peek && agentQuestions.owns(peek.id)) {
            if (!peek.answer || typeof peek.answer !== 'object' || Array.isArray(peek.answer) || Object.keys(peek).some(key => !['id', 'answer'].includes(key)) || JSON.stringify(peek).length > 4000) return send(res, 400, { error: 'Некорректный ответ.' });
            const sessionId = new URL(req.url, 'http://localhost').searchParams.get('session_id') || chatSessions?.mainId || '';
            try {
              const done = await agentQuestions.reply(sessionId, peek.id, peek.answer);
              chatEvents?.publish?.(sessionId, 'refresh', {});
              await activeChat.send({ request_id: 'ask-' + peek.id, text: done.text, files: [] });
              return send(res, 200, { ok: true });
            } catch (error) { return send(res, [400, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 404, 409].includes(error.status) ? error.message : 'Ответ не доставлен. Попробуйте снова.' }); }
          }
        }
        if (!activeChat?.replyForm) return send(res, 503, { error: 'Ответы на вопросы не подключены.' });
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
        let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
        if (!input || !/^frm_[a-zA-Z0-9_-]+$/.test(input.id || '') || !input.answer || typeof input.answer !== 'object' || Array.isArray(input.answer) || Object.keys(input).some(key => !['id', 'answer'].includes(key)) || JSON.stringify(input).length > 12_500) return send(res, 400, { error: 'Некорректный ответ на вопрос.' });
        try { return send(res, 200, await activeChat.replyForm(input)); }
        catch (error) { return send(res, [400, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 404, 409].includes(error.status) ? error.message : 'Ответ не подтверждён. Попробуйте снова.' }); }
      }
      if (fileMatch && ['GET', 'HEAD'].includes(req.method)) {
        let file;
        try { file = await chatFiles.get(fileMatch[1]); }
        catch (error) { return send(res, error.status || 404, { error: 'Файл не найден.' }); }
        const download = new URL(req.url, 'http://localhost').searchParams.get('download') === '1';
        const inline = !download && Boolean(file.previewMime);
        res.setHeader('Content-Type', inline ? file.previewMime : 'application/octet-stream');
        res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="attachment"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16))}`);
        res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Accept-Ranges', 'bytes');
        let start = 0, end = file.size - 1;
        if (req.headers.range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
          if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); return res.end(); }
          if (!match[1]) start = Math.max(0, file.size - Number(match[2]));
          else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= file.size) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); return res.end(); }
          res.statusCode = 206; res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
        }
        res.setHeader('Content-Length', end - start + 1);
        if (req.method === 'HEAD') return res.end();
        await pipeline(createReadStream(file.path, { start, end }), res); return;
      }
      // ✨ Generation (pictures now, video when the technician enables a service): server-side registry of providers
      // (generation.mjs), quotas by caller, background jobs; the result goes into the chat as an attachment (outbox).
      const genLocal = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['x-real-ip'] && !req.headers.forwarded && !req.headers['cf-connecting-ip'] && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
      const deliverToChat = sessionId => async made => {
        const tmp = path.join(tmpdir(), `alina-gen-${randomUUID()}.${made.ext}`);
        await writeFile(tmp, made.buffer, { mode: 0o600 });
        try {
          const label = made.kind === 'video' ? `видео${made.duration ? ` ${made.duration} с` : ''}` : ({ square: '1:1', landscape: '16:9', portrait: '9:16' }[made.format] || made.format);
          const file = await chatOutbox.publish(sessionId, tmp, { name: `generated-${Date.now()}.${made.ext}`, text: `${made.kind === 'video' ? '🎬' : '🎨'} ${made.prompt}\n${label}${made.width ? ` · ${made.width}×${made.height}` : ''} · ${String(made.model || made.provider).split('/').pop()}` });
          chatEvents?.publish?.(sessionId, 'refresh', {});
          return { ...file, outbox: true, url: `/api/chat/outbox/files/${file.id}` };
        } finally { await rm(tmp, { force: true }).catch(() => {}); }
      };
      const genSession = () => {
        const requested = new URL(req.url, 'http://localhost').searchParams.get('session_id') || undefined;
        try { chatSessions?.resolve(requested); } catch { throw Object.assign(new Error('Чат не найден.'), { status: 404 }); }
        const id = requested || chatSessions?.mainId; if (!id) throw Object.assign(new Error('Чат не подключён.'), { status: 503 }); return id;
      };
      const genRate = () => { const sender = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || req.headers['x-forwarded-for'] || req.socket.remoteAddress; return roomRate(`gen:${sender}`, randomUUID(), 30, 3_600_000); };
      if (pathname.startsWith('/api/chat/generate') || pathname === '/api/generate/cover') {
        try {
          if (pathname === '/api/chat/generate/capabilities' && req.method === 'GET') return send(res, 200, await generation.capabilities(genSession()));
          if (pathname === '/api/chat/generate/usage' && req.method === 'GET') {
            const q = await generation.quota(); return send(res, 200, { usage: { day: q.day, images: q.buckets.chats?.used ?? q.used, limit: q.buckets.chats?.limit ?? q.limit, remaining: q.buckets.chats?.remaining ?? q.remaining, resets: q.resets, total: { used: q.used, limit: q.limit } }, quota: q });
          }
          const jobMatch = /^\/api\/chat\/generate\/jobs\/(gen_[a-f0-9]{32})$/.exec(pathname);
          if (jobMatch && req.method === 'GET') { const job = generation.job(jobMatch[1]); return job ? send(res, 200, { job }) : send(res, 404, { error: 'Задача не найдена.' }); }
          if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
          if (!input || typeof input !== 'object' || Array.isArray(input)) return send(res, 400, { error: 'Некорректный запрос.' });
          if (pathname === '/api/chat/generate/preferences') {
            if (Object.keys(input).some(k => !['kind', 'provider', 'model'].includes(k))) return send(res, 400, { error: 'Поля: kind, provider, model.' });
            return send(res, 200, { preference: await generation.setPreference(genSession(), input.kind, input.provider, input.model) });
          }
          // the media agent's cover pipeline (bucket «covers»): local request + his key; the picture comes back as base64 (not into a chat).
          if (pathname === '/api/generate/cover') {
            if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
            const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
            if (bucket !== 'covers') return send(res, 403, { error: 'Нужен ключ вызова конвейера обложек.' });
            if (Object.keys(input).some(k => !['prompt', 'format'].includes(k))) return send(res, 400, { error: 'Поля: prompt, format (square | landscape | portrait).' });
            const made = await generation.generate({ kind: 'image', prompt: input.prompt, format: input.format || 'landscape', bucket: 'covers', session: 'covers' });
            return send(res, 200, { image_base64: made.buffer.toString('base64'), mime: made.mime, model: made.model, width: made.width, height: made.height, prompt_en: made.prompt_en, quota: made.quota });
          }
          const session = genSession();
          if (pathname === '/api/chat/generate' || pathname === '/api/chat/generate/image') {
            const legacy = pathname.endsWith('/image');
            const allowed = legacy ? ['prompt', 'size'] : ['kind', 'prompt', 'format', 'duration', 'provider', 'model'];
            if (Object.keys(input).some(k => !allowed.includes(k))) return send(res, 400, { error: `Поля: ${allowed.join(', ')}.` });
            // People come through the site/app (proxy or tunnel); a direct local call is an agent or a script — agents may
            // generate only with the tool in a turn started by the person (generate_image), never on their own.
            if (genLocal) return send(res, 403, { error: 'Агенты генерируют картинки только инструментом generate_image — в ответ человеку в его чате (не скриптом, не для переписки агентов и не в фоне).' });
            if (!genRate()) return send(res, 429, { error: 'Слишком часто: не больше 30 генераций в час с одного устройства.' });
            const options = { kind: legacy ? 'image' : input.kind || 'image', prompt: input.prompt, format: (legacy ? input.size : input.format) || 'square', duration: input.duration, provider: input.provider, model: input.model, session, bucket: 'chats' };
            if (legacy) {   // the 0.8.1 app and the deployed web panel: synchronous answer
              const made = await generation.generate(options); const file = await deliverToChat(session)(made);
              const q = made.quota; return send(res, 201, { file, prompt_en: made.prompt_en, model: made.model, usage: { day: q.day, images: q.buckets.chats.used, limit: q.buckets.chats.limit, remaining: q.buckets.chats.remaining, resets: q.resets } });
            }
            return send(res, 202, { job: generation.startJob(options, deliverToChat(session)) });
          }
          return send(res, 404, { error: 'Не найдено.' });
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Генерация недоступна.' }); }
      }
      // OpenCode agents (plugin web_agents.generate_image): a local call with the plugin key; the plugin has already checked
      // that the turn was started by the user's message.
      if (pathname === '/api/internal/agent-tools/generate-image' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          const input = await body(req);
          { const why = await coreHooks.checkAgentAction?.(input?.session_id, 'generate-image'); if (why) return send(res, 409, { error: why }); }
          if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(input?.session_id || '') || input.user_turn !== true) return send(res, 403, { error: 'Картинки агенты генерируют только в ответ человеку — в ходе, начатом его сообщением.' });
          const made = await generation.generate({ kind: 'image', prompt: input.prompt, format: input.format || 'square', session: input.session_id, bucket: 'chats' });
          return send(res, 201, { file: await deliverToChat(input.session_id)(made), quota: made.quota });
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Генерация недоступна.' }); }
      }
      // Agent push to owner (tool web_agents.push_robert; decision 15.10.2026): only important/urgent, throttled; tap opens the sender's chat.
      // Rooms core: OpenCode agent posts into a room it participates in (sender = invocation session, key-checked).
      if (pathname === '/api/internal/agent-tools/room-post' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const input = await body(req);
          const why = await coreHooks.checkAgentAction?.(input?.session_id, 'room-post'); if (why) return send(res, 409, { error: why });
          return roomPostFrom(res, String(input?.session_id || ''), input);
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось отправить в комнату.' }); }
      }
      if (pathname === '/api/internal/agent-tools/push' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const input = await body(req);
          { const why = await coreHooks.checkAgentAction?.(input?.session_id, 'push'); if (why) return send(res, 409, { error: why }); }
          if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['session_id', 'title', 'text', 'urgent'].includes(key)) || (input.urgent !== undefined && typeof input.urgent !== 'boolean')
            || !fcmTokensStore.validateSession(input.session_id) || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500 || (input.title !== undefined && (typeof input.title !== 'string' || input.title.length > 100))) return send(res, 400, { error: 'Нужны session_id, text (до 500 символов), необязательные title (до 100) и urgent (boolean).' });
          const done = await deliverAgentPush(input.session_id, input);
          return send(res, done.status, done.payload);
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось отправить push.' }); }
      }
      // Send a ready file from disk into the user's chat (agent tool send_file).
      if (pathname === '/api/internal/agent-tools/send-file' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const input = await body(req);
          { const why = await coreHooks.checkAgentAction?.(input?.session_id, 'send-file'); if (why) return send(res, 409, { error: why }); }
          if (!input || typeof input !== 'object' || Array.isArray(input)) return send(res, 400, { error: 'Некорректный запрос.' });
          if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(input?.session_id || '') || input.user_turn !== true) return send(res, 403, { error: 'Файлы агенты отправляют только в ответ человеку — в ходе, начатом его сообщением.' });
          const file = await chatOutbox.publish(input.session_id, await sendFileSource(input.path), { name: input.name, text: input.text || '' });
          chatEvents?.publish?.(input.session_id, 'refresh', {});
          return send(res, 201, { file: { ...file, outbox: true, url: `/api/chat/outbox/files/${file.id}` } });
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось отправить файл.' }); }
      }
      // Pinned status banner for an agent's OWN chat session (tool web_agents.pinned_banner). Engine-independent:
      // this agent-tools endpoint backs the OpenCode plugin; the Claude side has its own /claude-tools mirror.
      if (pathname === '/api/internal/agent-tools/sleep' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          const input = await body(req);
          if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(input?.session_id || '')) return send(res, 400, { error: 'Нужен session_id.' });
          const done = await sleepAction(input.session_id, input); shortCache.delete('activity'); return send(res, 200, done);
        } catch (error) { return sleepError(res, error); }
      }
      if (pathname === '/api/internal/agent-tools/deep-sleep' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          const input = await body(req);
          if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(input?.session_id || '')) return send(res, 400, { error: 'Нужен session_id.' });
          return send(res, 200, toggleDeepSleep(input.session_id, input.agent_id, input.on));
        } catch (error) { return send(res, [400, 403, 404, 409].includes(error.status) ? error.status : 503, { error: [400, 403, 404, 409].includes(error.status) ? error.message : 'Не удалось переключить сон.' }); }
      }
      if (pathname === '/api/internal/agent-tools/angry-ping' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const input = await body(req);
          if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(input?.session_id || '') || typeof input.to_id !== 'string' || Object.keys(input).some(key => !['session_id', 'to_id', 'note'].includes(key)) || (input.note !== undefined && typeof input.note !== 'string')) return send(res, 400, { error: 'Некорректный запрос.' });
          { const why = modulesWeb.actionBlocked(input.session_id, 'angry-ping'); if (why) return send(res, 409, { error: why }); }
          const done = await sendAngryPing(input.session_id, input.to_id, input.note);
          return send(res, 202, { ok: true, level: done.level, message: done.message });
        } catch (error) { return send(res, [400, 403, 404, 409, 429].includes(error.status) ? error.status : 503, { error: [400, 403, 404, 409, 429].includes(error.status) ? error.message : 'Доставка не подтверждена.' }); }
      }
      // P1 (Ада, 13.12): OpenCode-плагин шлёт сюда сообщения Claude-получателям вместо прямого синтетика
      // в OpenCode-сессию; доставка — claudeTools.message → deliverAgentMessage (ветка по движку получателя).
      if (pathname === '/api/internal/agent-tools/message' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const input = await body(req);
          if (!input || typeof input !== 'object' || Array.isArray(input)) return send(res, 400, { error: 'Некорректный запрос.' });
          if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(input.session_id || '') || typeof input.to_id !== 'string' || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 8000 || Object.keys(input).some(key => !['session_id', 'to_id', 'text', 'request_id'].includes(key))) return send(res, 400, { error: 'Некорректный запрос.' });
          { const why = await coreHooks.checkAgentAction?.(input.session_id, 'message'); if (why) return send(res, 409, { error: why }); }
          const done = await chatSessions.claudeTools.message(input.session_id, { to_id: input.to_id, text: input.text.trim(), request_id: input.request_id || randomUUID() });
          return send(res, 202, { message: done });
        } catch (error) { return send(res, [400, 403, 404, 409].includes(error.status) ? error.status : 503, { error: error.status ? error.message : 'Доставка не подтверждена.' }); }
      }
      if (pathname === '/api/internal/agent-tools/ask' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const { session_id: session, ...input } = await body(req);
          if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(session || '') || Object.keys(input).some(key => !['question', 'options', 'multiple', 'allow_custom', 'title'].includes(key))) return send(res, 400, { error: 'Некорректный запрос.' });
          { const why = await coreHooks.checkAgentAction?.(session, 'ask'); if (why) return send(res, 409, { error: why }); }
          const form = await agentQuestions.create(session, input); chatEvents?.publish?.(session, 'refresh', {});
          return send(res, 201, { ok: true, form_id: form.id });
        } catch (error) { return send(res, [400, 409].includes(error.status) ? error.status : 503, { error: [400, 409].includes(error.status) ? error.message : 'Не удалось создать вопрос.' }); }
      }
      // Pinned status banner (below)
      if (pathname === '/api/internal/agent-tools/pinned-banner' && (req.method === 'POST' || req.method === 'GET')) {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          const bucket = await generation.callerBucket(String(req.headers['x-generation-key'] || ''));
          if (bucket !== 'chats' || !req.headers['x-generation-key']) return send(res, 403, { error: 'Нужен ключ инструмента агентов.' });
          if (req.method === 'GET') {
            const id = new URL(req.url, 'http://localhost').searchParams.get('session_id') || '';
            if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(id)) return send(res, 400, { error: 'Укажите session_id своей сессии.' });
            return send(res, 200, { pinned: await pinnedBanners.get(id, id) });
          }
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const input = await body(req);
          if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['session_id', 'text'].includes(key)) || !/^ses[a-zA-Z0-9_-]{1,120}$/.test(input?.session_id || '')) return send(res, 400, { error: 'Нужны session_id своей сессии и text баннера (или null — снять).' });
          { const why = modulesWeb.actionBlocked(input.session_id, 'pinned-banner'); if (why) return send(res, 409, { error: why }); }
          return send(res, 200, { pinned: await pinnedBanners.set(input.session_id, input.text ?? null, input.session_id) });
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить баннер.' }); }
      }
      // Будильник для «спящих» агентов (напр. wa-service.mjs → Юлия при новом сообщении в WhatsApp-группе): только loopback,
      // без X-Generation-Key — вызывается серверными скриптами, а не агентами во время хода. Использует sendSystemMessage
      // (тот же путь доставки, что sendAgentMessage, только отправитель — системный, из SYSTEM_SENDERS).
      if (pathname === '/api/internal/agent-tools/wake' && req.method === 'POST') {
        if (!genLocal) return send(res, 403, { error: 'Только с сервера.' });
        try {
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          const input = await body(req);
          if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['to_id', 'text'].includes(key)) || typeof input.to_id !== 'string' || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 8000) return send(res, 400, { error: 'Нужны to_id агента и text (до 8000 символов).' });
          const result = await chatSessions.sendSystemMessage({ sys_id: 'sys_wa_wake', to_id: input.to_id, request_id: randomUUID(), text: input.text.trim() });
          return send(res, 200, result);
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось разбудить агента.' }); }
      }
      // «Большой файл» (≤ 2 GB): chunked upload with resume; the agent gets the absolute path, never the content.
      const largeMatch = /^\/api\/chat\/large(?:\/([0-9a-f-]{36})(?:\/(complete|keep))?)?$/.exec(pathname);
      if (largeMatch) {
        const [, largeId, largeAction] = largeMatch;
        try {
          if (!largeId && req.method === 'POST') {
            if (!activeChat) return send(res, 503, { error: 'координатор не подключена.' });
            if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
            const input = await body(req);
            if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['name', 'size', 'mime', 'session_id'].includes(key))) return send(res, 400, { error: 'Поля: name, size, mime, session_id.' });
            return send(res, 201, { upload: await largeFiles.start(input) });
          }
          if (largeId && !largeAction && req.method === 'GET') return send(res, 200, { upload: await largeFiles.status(largeId) });
          if (largeId && !largeAction && req.method === 'PUT') {
            if (!req.headers['content-type']?.startsWith('application/octet-stream')) return send(res, 415, { error: 'Ожидается часть файла.' });
            const offset = Number(new URL(req.url, 'http://localhost').searchParams.get('offset'));
            return send(res, 200, { upload: await largeFiles.put(largeId, offset, req) });
          }
          if (largeId && largeAction === 'complete' && req.method === 'POST') {
            const input = req.headers['content-type']?.startsWith('application/json') ? await body(req) : {};
            const sha = typeof input?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(input.sha256) ? input.sha256 : undefined;
            return send(res, 200, { upload: await largeFiles.complete(largeId, sha) });
          }
          if (largeId && !largeAction && req.method === 'DELETE') return send(res, 200, await largeFiles.cancel(largeId));
          if (largeId && largeAction === 'keep' && req.method === 'POST') {
            // Only agents on the server (direct local request) mark a file as needed.
            const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers.forwarded && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
            if (!local) return send(res, 403, { error: 'Отмечать файлы могут только агенты на сервере.' });
            return send(res, 200, { upload: await largeFiles.keep(largeId, true) });
          }
          return send(res, 405, { error: 'Метод не поддерживается.' });
        } catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Ошибка загрузки большого файла.' }); }
      }
      if (pathname === '/api/chat/files') {
        if (!activeChat) return send(res, 503, { error: 'координатор не подключена.' });
        if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });
        if (!req.headers['content-type']?.startsWith('application/octet-stream')) return send(res, 415, { error: 'Ожидается файл.' });
        try { return send(res, 201, { file: await chatFiles.upload(req) }); }
        catch (error) { return send(res, error.status || 503, { error: error.status ? error.message : 'Не удалось сохранить файл.' }); }
      }
      if (pathname === '/api/chat/capabilities' && req.method === 'GET') {
        if (!activeChat?.capabilities) return send(res, 503, { error: 'Проверка возможностей недоступна.' });
        let base;
        try { base = await activeChat.capabilities(); }
        catch { return send(res, 503, { error: 'Не удалось проверить возможности генерации.' }); }
        // Generation of pictures/video is ours (the server registry), not the chat model's: the same for Claude and OpenCode.
        try {
          const sessionId = new URL(req.url, 'http://localhost').searchParams.get('session_id') || chatSessions?.mainId || '';
          const gen = await generation.capabilities(sessionId);
          const outputs = new Set(base.output_modalities || ['text']);
          for (const kind of ['image', 'video']) if (gen.kinds[kind]?.available) outputs.add(kind);
          return send(res, 200, { ...base, image_output: Boolean(gen.kinds.image?.available), video_output: Boolean(gen.kinds.video?.available), output_modalities: [...outputs], generation: gen });
        } catch { return send(res, 200, base); }
      }
      if (pathname === '/api/chat/models') {
        if (!activeChat) return send(res, 503, { error: 'координатор не подключена.' });
        if (req.method === 'GET') {
          try { return send(res, 200, await activeChat.models()); }
          catch { return send(res, 503, { error: 'Не удалось загрузить модели.' }); }
        }
        if (req.method === 'POST') {
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          let input;
          try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
          const model = input?.model;
          if (!model || typeof model.id !== 'string' || typeof model.providerID !== 'string' || !model.id || !model.providerID || model.id.length > 200 || model.providerID.length > 200 || (model.variant !== undefined && (typeof model.variant !== 'string' || model.variant.length > 200)) || Object.keys(model).some(key => !['id', 'providerID', 'variant'].includes(key))) return send(res, 400, { error: 'Некорректная модель.' });
          const key = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || req.socket.remoteAddress;
          const old = chatAttempts.get(key);
          const attempts = old?.until > Date.now() ? old : { count: 0, until: Date.now() + 60_000 };
          if (attempts.count >= 10) return send(res, 429, { error: 'Слишком много изменений. Подождите минуту.' });
          attempts.count++; chatAttempts.set(key, attempts);
          const next = chatMutation.then(() => activeChat.switchModel(model));
          chatMutation = next.catch(() => {});
          try { return send(res, 200, await next); }
          catch (error) { return send(res, [400, 409].includes(error.status) ? error.status : 503, { error: [400, 409].includes(error.status) ? error.message : 'Не удалось подтвердить переключение. Обновите список моделей перед повтором.' }); }
        }
        return send(res, 405, { error: 'Метод не поддерживается.' });
      }
      // Full text of a fromAgent prompt cut in the live window (opened fold «от агента X»).
      if (pathname === '/api/chat/from-agent' && req.method === 'GET') {
        if (!activeChat) return send(res, 503, { error: 'координатор не подключена.' });
        const q = new URL(req.url, 'http://localhost').searchParams, index = Number(q.get('i'));
        if (!q.get('id') || !Number.isInteger(index) || index < 0 || index > 50) return send(res, 400, { error: 'Нужны id и i.' });
        try {
          const text = fromAgentText(coreHooks.filterTranscript(await activeChat.history(), { sessionId: q.get('session_id') || chatSessions?.mainId || '' }), q.get('id'), index);
          return text == null ? send(res, 404, { error: 'Сообщение не найдено.' }) : send(res, 200, { text });
        } catch { return send(res, 503, { error: 'Нет связи с координатором. Попробуйте ещё раз.' }); }
      }
      if (pathname === '/api/chat/messages') {
        if (!activeChat) return send(res, 503, { error: 'координатор не подключена.' });
        if (req.method === 'GET') {
          try {
            const windowParams = historyWindowParams(new URL(req.url, 'http://localhost').searchParams);
            if (windowParams.error) return send(res, 400, { error: windowParams.error });
            // Same query within CHAT_GET_TTL ms (a burst of parallel polls/prefetch) is built once and shared.
            const cached = chatGetCache.get(req.url);
            if (cached && cached.chat === activeChat && Date.now() - cached.at < CHAT_GET_TTL) { const [code, payload] = await cached.reply; return send(res, code, payload); }
            const reply = (async () => {
            // Stage timings + event-loop utilisation: a slow build is either our own work or a stall by someone else.
            const marks = [], elu0 = performance.eventLoopUtilization(); let last = performance.now();
            const mark = name => { const now = performance.now(); marks.push(`${name}=${Math.round(now - last)}`); last = now; };
            const started = last;
            const sidQ = new URL(req.url, 'http://localhost').searchParams.get('session_id') || chatSessions?.mainId || '';
            try {
            // Live window: only the newest part of a long history is assembled; older pages (before=) and limit=all read it all.
            // 12.12 (Ада, P0): сборку истории (oc + unified) делим 1,5 с между опросами одной сессии с разными revision/вкладками
            // (кеш выше — по полному URL); копия верхнего уровня, т.к. ниже history.forms дописывается.
            // 13.12 (Ада, координатор Б): живое окно собирается по запрошенному limit (не меньше 300), а не по 1500 — ключ кеша тоже окно.
            const tailQ = windowParams.before == null && windowParams.limit !== Infinity ? Math.max(300, windowParams.limit) : 0, hsMap = (globalThis.__chatHistShared ||= new WeakMap());
            let hs = hsMap.get(activeChat); if (!hs) hsMap.set(activeChat, hs = new Map());
            let hsE = hs.get(tailQ); if (!hsE || Date.now() - hsE.at >= 1500) { const p = activeChat.history({ fast: true, tail: tailQ }); hs.set(tailQ, hsE = { at: Date.now(), p }); p.catch(() => { if (hs.get(tailQ) === hsE) hs.delete(tailQ); }); }
            const hRaw = await hsE.p, history = hRaw && typeof hRaw === 'object' ? { ...hRaw, messages: Array.isArray(hRaw.messages) ? [...hRaw.messages] : hRaw.messages } : hRaw; mark('history');
            if (hRaw?.timing) marks.push(`(${hRaw.timing})`);
            const askForms = await agentQuestions.pending(sidQ).catch(() => []); mark('ask');
            if (askForms.length) history.forms = [...(history.forms || []), ...askForms];
            const filtered = coreHooks.filterTranscript(history, { sessionId: sidQ }); mark('filter');
            const windowed = windowHistory(filtered, windowParams); mark('window');
            if (!windowed) return [404, { error: 'Сообщение не найдено.' }];
            const shown = trimFromAgent(windowed); mark('trim');
            // An older page (before=) is a plain slice, outside the revision sync of the live window.
            if (windowParams.before != null) return [200, { messages: shown.messages, has_more: shown.has_more, total: shown.total }];
            const synced = historySync(activeChat, shown, new URL(req.url, 'http://localhost').searchParams.get('revision')); mark('sync');
            return [200, synced];
            } finally {
              const total = performance.now() - started;
              // 13.12 (Ада, Б): полный sid — у агентских чатов 12 символов («ses_agent_ma») не различали агентов.
              if (total >= 500) console.log(`[slow-msg] ${sidQ} ${Math.round(total)}ms ${marks.join(' ')} elu=${Math.round(performance.eventLoopUtilization(elu0).utilization * 100)}%`);
            }
            })();
            const entry = { chat: activeChat, at: Date.now(), reply }; chatGetCache.set(req.url, entry);
            reply.catch(() => { if (chatGetCache.get(req.url) === entry) chatGetCache.delete(req.url); });
            for (const [key, item] of chatGetCache) if (Date.now() - item.at >= CHAT_GET_TTL) chatGetCache.delete(key);
            const [code, payload] = await reply; return send(res, code, payload);
          }
          catch (error) { if (isModelLimit(error)) return send(res, 429, limitReply); return send(res, 503, { error: 'Нет связи с координатором. Попробуйте ещё раз.' }); }
        }
        if (req.method === 'POST') {
          chatGetCache.clear(); globalThis.__chatHistShared = new WeakMap();
          const t0 = performance.now(), mark = {};
          if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' });
          let input;
          try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный или слишком большой запрос.' }); }
          mark.body = performance.now() - t0;
          if (typeof input?.text !== 'string' || (!input.text.trim() && !input.files?.length) || input.text.length > 8000 || typeof input.request_id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.request_id) || (input.files !== undefined && (!Array.isArray(input.files) || input.files.length > 5 || input.files.some(id => typeof id !== 'string')))) return send(res, 400, { error: 'Нужны текст до 8000 символов или до 5 файлов и корректный идентификатор отправки.' });
          let files;
          try { files = await Promise.all((input.files ?? []).map(id => chatFiles.get(id))); }
          catch (error) { return send(res, error.status || 400, { error: 'Прикреплённый файл не найден или повреждён.' }); }
          mark.files = performance.now() - t0;
          try { if (files.length) await activeChat.validateFiles?.(files); }
          catch (error) { return send(res, error.status === 400 ? 400 : 503, { error: error.status === 400 ? error.message : 'Не удалось проверить возможности выбранной модели.' }); }
          mark.validate = performance.now() - t0;
          // Shared per-login rate limit also works behind a reverse proxy.
          const key = /alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || req.socket.remoteAddress;
          const old = chatAttempts.get(key);
          const attempts = old?.until > Date.now() ? old : { count: 0, until: Date.now() + 60_000 };
          if (attempts.count >= 10) return send(res, 429, { error: 'Слишком много сообщений. Подождите минуту.' });
          if (chatAttempts.size > 1000) for (const [id, value] of chatAttempts) if (value.until < Date.now()) chatAttempts.delete(id);
          attempts.count++; chatAttempts.set(key, attempts);
          const requestedSession = new URL(req.url, 'http://localhost').searchParams.get('session_id') || chatSessions?.mainId;
          const chainKey = requestedSession || '';
          const next = (chatSendChains.get(chainKey) || Promise.resolve()).then(async () => {
            mark.queue = performance.now() - t0;
            if (requestedSession) await chatSessions?.assignName?.(requestedSession, input.text.trim());
            if (requestedSession) { try { channelRule?.noteHuman(requestedSession, 'personal'); } catch {} }
            mark.name = performance.now() - t0;
            return activeChat.send({ request_id: input.request_id, text: input.text.trim(), files });
          });
          const tail = next.catch(() => {});
          chatSendChains.set(chainKey, tail);
          tail.then(() => { if (chatSendChains.get(chainKey) === tail) chatSendChains.delete(chainKey); });
          const logTiming = status => { mark.send = performance.now() - t0; console.log(JSON.stringify({ event: 'chat_post_timing', session: requestedSession || null, status, ...Object.fromEntries(Object.entries(mark).map(([k, v]) => [k, Math.round(v)])), at: new Date().toISOString() })); };
          try { const message = await next; logTiming(202); return send(res, 202, { message }); }
          catch (error) {
            logTiming(error.status || 503);
            if ([400, 409, 429].includes(error.status)) return send(res, error.status, { error: error.message });
            if (isModelLimit(error)) return send(res, 429, limitReply);
            return send(res, 503, { error: 'Не удалось подтвердить доставку. Повторите отправку: одинаковое сообщение не будет продублировано.' });
          }
        }
        return send(res, 405, { error: 'Метод не поддерживается.' });
      }
      if (pathname === '/api/chat/stream' && req.method === 'GET') {
        if (!chatEvents) return send(res, 503, { error: 'Поток OpenCode недоступен.' });
        if (chatStreamSubscribers.size >= 20) return send(res, 429, { error: 'Слишком много подключений к чату.' });
        const session = new URL(req.url, 'http://localhost').searchParams.get('session_id') || chatSessions?.mainId;
        if (!session || !/^ses[a-zA-Z0-9_-]+$/.test(session) || !activeChat) return send(res, 404, { error: 'Чат не найден.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write('retry: 5000\n\n');
        chatStreamSubscribers.add(res);
        const unsubscribe = chatEvents.subscribe(session, (event, data) => {
          if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        });
        const heartbeat = setInterval(() => { if (!authorized(req)) res.end(); else res.write(': heartbeat\n\n'); }, 25000);
        res.on('close', () => { clearInterval(heartbeat); unsubscribe(); chatStreamSubscribers.delete(res); });
        return;
      }
      if (pathname.startsWith('/api/browser-bridge/')) {
        // 12.12 (Ада, P0): боковая панель владельца опрашивает status/panel/history каждые 2,5 с — после рестарта это держало event loop (history 7–10 с).
        // Файлы расширения читаем раз в 10 с; history и список agents — 8 с, оба с общим промисом на параллельные опросы.
        // 18.12 (Роман, P0 evloop): GET status/panel теперь кешируется 3,5 с (ВЫШЕ интервала опроса 2,5 с — иначе каждый опрос промахивался мимо 2-секундного кеша и пересобирал всё заново)
        //   и через общий промис: параллельные опросы ждут ОДНУ идущую сборку, а не запускают каждый свой ffmpeg-веер иконок (до 57 спавнов) — это душило loop и давало скачок после рестарта.
        const bc = (globalThis.__bridgeCache ||= { ext: null, extAt: 0, resp: new Map(), hist: new Map(), agents: null });
        if (!bc.ext || Date.now() - bc.extAt > 10000) { bc.ext = await loadExtFiles(path.join(root, 'browser-bridge-ext')); bc.extAt = Date.now(); }
        let bridgeSend = send, respEntry = null, respCk = '';
        if (req.method === 'GET' && (pathname === '/api/browser-bridge/status' || pathname === '/api/browser-bridge/panel')) {
          const ck = pathname + '|' + String(req.headers['x-bridge-key'] || ''), hit = bc.resp.get(ck);
          // свежий ответ (<3,5 с) ИЛИ уже идущая сборка (pending) — переиспользуем один промис, без параллельных пересборок
          if (hit && (hit.pending || Date.now() - hit.at < 3500)) { try { return send(res, 200, await hit.p); } catch { /* сборка упала — соберём заново ниже */ } }
          let done, fail; const entry = { at: Date.now(), pending: true, p: new Promise((rs, rj) => { done = rs; fail = rj; }) };
          entry.p.catch(() => {}); entry.settleFail = fail; respEntry = entry; respCk = ck;
          if (bc.resp.size > 50) bc.resp.clear(); bc.resp.set(ck, entry);
          bridgeSend = (r, code, body, ...rest) => {
            if (code === 200) { entry.at = Date.now(); entry.pending = false; done(body); }
            else { entry.pending = false; if (bc.resp.get(ck) === entry) bc.resp.delete(ck); fail(Object.assign(new Error('bridge non-200'), { code })); }
            return send(r, code, body, ...rest);
          };
        }
        const cachedHistory = build => name => {
          const hk = String(name).toLowerCase(), hh = bc.hist.get(hk);
          if (hh && Date.now() - hh.at < 8000) return hh.p;
          if (bc.hist.size > 50) bc.hist.clear();
          const p = build(name); bc.hist.set(hk, { at: Date.now(), p }); p.catch(() => bc.hist.delete(hk));
          return p;
        };
        // 18.12 (Роман, P0 evloop шаг 2): список agents (ffmpeg-веер иконок) меняется редко — кешируем результат 8 с общим промисом, как history; раньше /panel/agents пересобирался на каждый опрос 2,5 с и дёргал loop.
        const cachedAgents = build => async () => {
          const ae = bc.agents;
          if (ae && Date.now() - ae.at < 8000) return ae.p;
          const p = build(); bc.agents = { at: Date.now(), p }; p.catch(() => { if (bc.agents?.p === p) bc.agents = null; });
          return p;
        };
        const bridgeResult = bridge.handle(req, res, pathname, bridgeSend, bc.ext, pcBase(req), {
          // боковая панель моста: сообщение владельца агенту по имени гранта (от имени главного агента)
          // боковая панель: агент → запись реестра. Ключ «main» (и «координатор») = главный агент.
          history: cachedHistory(async name => {
            const mainKey = /^(main|алина)$/i.test(name) || name === chatSessions?.mainId;
            const a = mainKey ? null : chatSessions?.list?.().filter(x => x.kind === 'agent').find(x => x.id === name || String(x.title || "").toLowerCase() === name.toLowerCase());
            if (!mainKey && !a) throw Object.assign(new Error('Агент с таким именем не найден.'), { status: 404 });
            const h = mainKey ? await mainChatOf()?.history?.().catch(() => null) : await chatSessions.resolve(a.id)?.history?.().catch(() => null);
            const PFX = '[Сообщение владельца из панели браузерного моста]\n';
            const all = ((h && h.messages) || []).filter(x => typeof x.text === 'string' && x.text.trim()), mine = new Set(); const out = [];
            for (const x of all) { // только диалог панели: сообщения владельца из панели и ответы на них
              if (x.role === 'user' && x.text.includes(PFX)) { mine.add(x.id); out.push({ role: 'user', text: x.text.slice(x.text.indexOf(PFX) + PFX.length).trim(), at: x.created || null }); }
              else if (x.role === 'assistant' && x.reply_to && mine.has(x.reply_to)) out.push({ role: 'assistant', text: x.text, at: x.created || null });
            }
            return out.slice(-30).map(x => ({ ...x, text: x.text.slice(0, 1500) }));
          }),
          // имена и аватарки агентов из реестра веба (как в чатах): иконка уменьшается ffmpeg до 96 px JPEG и кешируется по icon_id
          agents: cachedAgents(async () => {
            const cache = (globalThis.__bridgeIconCache ||= new Map());
            const icon = async id => {
              try {
                if (!id) return null; if (cache.has(id)) return cache.get(id);
                const f = await chatFiles.get(id); if (!f || !/^image\//.test(f.previewMime || f.mime || '')) return null;
                const out = await new Promise(resolve => execFile('ffmpeg', ['-v', 'error', '-i', f.path, '-vf', 'scale=96:96:force_original_aspect_ratio=increase,crop=96:96', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'], { encoding: 'buffer', maxBuffer: 2e6, timeout: 15000 }, (e, o) => resolve(e ? null : o)));
                const url = out?.length ? `data:image/jpeg;base64,${out.toString('base64')}` : (f.size <= 150000 ? `data:${f.previewMime || f.mime};base64,${readFileSync(f.path).toString('base64')}` : null);
                if (url) cache.set(id, url); return url;
              } catch { return null; }
            };
            const mainId = chatSessions?.mainId, list = [{ key: 'main', name: 'координатор', icon: await icon(chatSessions?.iconOf?.(mainId)) }];
            for (const x of chatSessions?.list?.().filter(x => x.kind === 'agent' && x.id !== mainId) || []) list.push({ key: x.title || x.id, id: x.id, name: x.title || x.id, icon: await icon(chatSessions.iconOf?.(x.id)) });
            return list;
          }),
          deliver: async (name, text) => {
            const mainKey = /^(main|алина)$/i.test(name) || name === chatSessions?.mainId;
            const PFX = '[Сообщение владельца из панели браузерного моста]\n';
            if (mainKey) { const mc = mainChatOf(); if (!mc?.send) throw Object.assign(new Error('координатор не подключена.'), { status: 503 }); await mc.send({ request_id: randomUUID(), text: PFX + text, files: [] }); return; }
            if (!chatSessions?.sendAgentMessage) throw Object.assign(new Error('Связь агентов недоступна.'), { status: 503 });
            const a = chatSessions.list().filter(x => x.kind === 'agent').find(x => x.id === name || String(x.title || "").toLowerCase() === name.toLowerCase());
            if (!a) throw Object.assign(new Error('Агент с таким именем не найден.'), { status: 404 });
            await chatSessions.sendAgentMessage({ from_id: chatSessions.mainId, to_id: a.id, request_id: randomUUID(), text: PFX + text });
          } });
        // подстраховка: если сборка завершилась, не отдав ответ (исключение/не-200) — снять pending-запись и разблокировать ожидающие опросы
        if (respEntry) Promise.resolve(bridgeResult).catch(() => {}).finally(() => { if (respEntry.pending) { respEntry.pending = false; if (bc.resp.get(respCk) === respEntry) bc.resp.delete(respCk); respEntry.settleFail(new Error('bridge: нет ответа')); } });
        return bridgeResult;
      }
      // Доступ агентов к ПК: активация в Настройках, установщик отдаётся с панели (секретов нет).
      if (pathname.startsWith('/api/pc-access/')) {
        const q = new URL(req.url, 'http://localhost').searchParams;
        if (req.method === 'GET' && pathname === '/api/pc-access/status') {
          return send(res, 200, { platforms: Object.fromEntries(Object.entries(PC_PLATFORMS).map(([k, v]) => [k, { ...v, ...(pcStatus[k] ? { connected: pcStatus[k] } : {}) }])) });
        }
        if (req.method === 'POST' && pathname === '/api/pc-access/ping') {
          const saved = await pcStore.ping(await body(req).catch(() => null));
          return saved ? send(res, 200, { ok: true }) : send(res, 400, { error: 'Некорректный статус.' });
        }
        if (req.method === 'GET' && pathname === '/api/pc-access/mac/installer.command') {
          const base = pcBase(req);
          if (!base) return send(res, 400, { error: 'Не удалось определить адрес панели.' });
          res.writeHead(200, { 'Content-Type': 'application/x-sh; charset=utf-8', 'Content-Disposition': 'attachment; filename="NovusOrdoAgentum-Mac.command"', 'Cache-Control': 'no-store' });
          return res.end(pcInstaller(base));
        }
        if (req.method === 'GET' && pathname === '/api/pc-access/mac-install.sh') {
          res.writeHead(200, { 'Content-Type': 'text/x-shellscript; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(await readFile(path.join(root, 'pc-access', 'mac-install.sh'), 'utf8'));
        }
        const sk = req.method === 'GET' && pathname.match(/^\/api\/pc-access\/skills\/(watch|learn)\.tgz$/);
        if (sk) {
          const proc = pcSkillTar(sk[1]);
          res.writeHead(200, { 'Content-Type': 'application/gzip', 'Cache-Control': 'no-cache' });
          proc.stdout.pipe(res); res.on('close', () => proc.kill());
          return;
        }
        if (await pcHandle(req, res, pathname, { dir: path.join(root, 'pc-access'), send, readBody: body, store: pcStore, base: pcBase(req) })) return;
        return send(res, 404, { error: 'Не найдено.' });
      }
      if (pathname.startsWith('/api/geo/') && await geo.handle(req, res, new URL(req.url, 'http://localhost'))) return;
      if (pathname === '/api/one-shot-task/history' && req.method === 'GET') { send(res, 200, { history: oneShotTask.history.list(), ttl_days: 14 }); return; }
      if (req.method === 'GET' && pathname.startsWith('/api/one-shot-task/history/')) {
        const rec = oneShotTask.history.get(decodeURIComponent(pathname.slice('/api/one-shot-task/history/'.length)));
        send(res, rec ? 200 : 404, rec ? { record: rec } : { error: 'Запись истории не найдена.' });
        return;
      }
      if (pathname.startsWith('/api/one-shot-task') && await oneShotTask.handle(req, res, pathname, { send, readJson: body })) return;
      const assets = { '/': ['index.html', 'text/html'], '/chat.js': ['chat.js', 'text/javascript'], '/terminal.js': ['terminal.js', 'text/javascript'], '/chat.css': ['chat.css', 'text/css'], '/chat-controls.css': ['chat-controls.css', 'text/css'], '/chat-media.css': ['chat-media.css', 'text/css'], '/style.css': ['style.css', 'text/css'], '/mobile.css': ['mobile.css', 'text/css'], '/network-logo.jpg': ['network-logo.jpg', 'image/jpeg'], '/agent-eye.webp': ['agent-eye.webp', 'image/webp'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/sw.js': ['sw.js', 'text/javascript'], '/offline.html': ['offline.html', 'text/html'], '/offline.css': ['offline.css', 'text/css'], '/offline.js': ['offline.js', 'text/javascript'], '/logo3d.html': ['logo3d.html', 'text/html'], '/emoji-data.json': ['emoji-data.json', 'application/json'], '/emoji-data.LICENSE.txt': ['emoji-data.LICENSE.txt', 'text/plain'], '/icon-180.png': ['icon-180.png', 'image/png'], '/icon-192.png': ['icon-192.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'], '/icon-maskable-512.png': ['icon-maskable-512.png', 'image/png'], '/logo-seal.svg': ['logo-seal.svg', 'image/svg+xml'], '/matrix-page.js': ['matrix-page.js', 'text/javascript'], '/matrix-page.css': ['matrix-page.css', 'text/css'], '/early-theme.js': ['early-theme.js', 'text/javascript'], '/chat-bg.css': ['chat-bg.css', 'text/css'], '/chat-window.css': ['chat-window.css', 'text/css'], '/chat-window.js': ['chat-window.js', 'text/javascript'], '/chat-watermark.webp': ['chat-watermark.webp', 'image/webp'], '/logo-seal-small.svg': ['logo-seal-small.svg', 'image/svg+xml'], '/modules.css': ['modules/modules.css', 'text/css'], '/modules.js': ['modules/modules.js', 'text/javascript'], '/modules-open.js': ['modules/modules-open.js', 'text/javascript'], '/view.css': ['modules/view.css', 'text/css'], '/view.js': ['modules/view.js', 'text/javascript'], '/modules/module-window.js': ['modules/module-window.js', 'text/javascript'], '/modules/md.js': ['modules/md.js', 'text/javascript'], '/update-prompt.js': ['update-prompt.js', 'text/javascript'], '/update-prompt.css': ['update-prompt.css', 'text/css'], '/alina-latest.apk': ['alina-latest.apk', 'application/vnd.android.package-archive'], '/artur-latest.apk': ['artur-latest.apk', 'application/vnd.android.package-archive'], '/noa-voice-widget-0.2.5.apk': ['noa-voice-widget-0.2.5.apk', 'application/vnd.android.package-archive'], '/opencode-dead-models-modal.css': ['opencode-dead-models-modal.css', 'text/css'], '/opencode-dead-models-modal.js': ['opencode-dead-models-modal.js', 'text/javascript'] };
      // Адреса своих серверов для sw.js/access.js (из hosts.json; без секретов). Пустой ответ = клиент остаётся на текущем домене.
      if (req.method === 'GET' && pathname === '/api/hosts') return send(res, 200, { allowedHosts: hostsConfigured('allowedHosts', []), canonicalOrigin: hostsConfigured('canonicalOrigin', '') });
      if (req.method === 'GET' && pathname === '/api/logo-guard') {
        const st = await logoGuard.check();
        return send(res, 200, { files: st.files, restored: st.restored });
      }
      // Витрина каталога модулей (/presentation/catalog.html) берёт список отсюда вживую,
      // а не из вшитого в HTML снимка — иначе новые модули Макса не появляются без пересборки страницы.
      if (req.method === 'GET' && pathname === '/api/catalog') {
        try {
          const raw = await readFile('/srv/noa-catalog/catalog.json', 'utf8');
          const data = JSON.parse(raw);
          return send(res, 200, { modules: Array.isArray(data.modules) ? data.modules : [] });
        } catch { return send(res, 200, { modules: [] }); }
      }
      if (req.method === 'GET' && /^\/brand-rooms\/[a-z0-9-]+\.(svg|png|webp)$/.test(pathname)) {
        const ext = pathname.split('.').pop();
        try { const data = await readFile(path.join(process.env.BRAND_ROOMS_DIR || '/opt/noa/brand-rooms', path.basename(pathname))); res.writeHead(200, { 'Content-Type': ext === 'svg' ? 'image/svg+xml' : `image/${ext}`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); return res.end(data); }
        catch { return send(res, 404, { error: 'Аватар не найден.' }); }
      }
      // Окно модуля (module-window.js → /?noa-open=<id>&embed=1): лёгкая страница без главной (чат, карта, шторка) — быстрый старт под нагрузкой.
      if (req.method === 'GET' && pathname === '/') {
        const eq = new URL(req.url, 'http://localhost').searchParams, eid = eq.get('noa-open');
        if (eq.get('embed') === '1' && eid && /^[a-z0-9-]{1,60}$/.test(eid) && eid !== 'studio' && !eid.startsWith('__')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(await readFile(path.join(root, 'public', 'embed.html')));
        }
      }
      if (req.method === 'GET' && assets[pathname]) {
        const [name, mime] = assets[pathname];
        if (LOGO_FILES.includes(name)) await logoGuard.check().catch(() => {});
        res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': mime === 'text/html' || name.endsWith('.apk') ? 'no-cache' : staticCache(req) });
        return res.end(await readFile(path.join(root, 'public', name)));
      }
      // Screens of the update presentation: /presentation/<file> -> public/presentation/<file> (png/webp/jpg/html).
      if (req.method === 'GET' && pathname.startsWith('/presentation/')) {
        const name = pathname.slice('/presentation/'.length);
        if (!/^[a-zA-Z0-9._-]{1,80}$/.test(name) || name.includes('..')) return send(res, 404, { error: 'Не найдено.' });
        const ext = name.split('.').pop().toLowerCase();
        const mime = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', html: 'text/html; charset=utf-8' }[ext];
        if (!mime) return send(res, 404, { error: 'Не найдено.' });
        try {
          const file = await readFile(path.join(root, 'public', 'presentation', name));
          // Презентация (#59) показывается в iframe на этом же origin: глобальный CSP запрещает
          // встраивание (frame-ancestors 'none'), поэтому для html-презентации разрешаем только свой origin.
          const csp = ext === 'html'
            ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"
            : null;
          res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache', ...(csp ? { 'Content-Security-Policy': csp } : {}) });
          return res.end(file);
        } catch { return send(res, 404, { error: 'Не найдено.' }); }
      }
      if (req.method === 'GET' && (pathname === '/modules' || pathname === '/modules/')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(root, 'public', 'modules', 'index.html')));
      }
      if (req.method === 'GET' && pathname === '/modules/view.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        const html = (await readFile(path.join(root, 'public', 'modules', 'view.html'))).toString('utf8');
        return res.end(withTheme(html));
      }
      // Вход через Google только для /ml и /api/ml/* (T-ML-GOOGLE-LOGIN, владелец 11.11.2026); остальной сайт без входа.
      let mlCtx = null;
      if (pathname === '/ml' || pathname === '/ml.html' || pathname.startsWith('/ml/auth/') || pathname.startsWith('/api/ml/')) {
        const g = await mlAuth.gate(req, res, pathname);
        if (g.done) return;
        mlCtx = g.ctx;
      }
      // /ml page (owner 08.11.2026): read-only ML report, sanitized (no tokens, no raw file).
      if (req.method === 'GET' && (pathname === '/ml' || pathname === '/ml.html')) {
        // Фото товаров в ленте заказов — только с CDN Mercado Livre и только на этой странице.
        // model-viewer (локальный бандл /vendor, без CDN): wasm-компиляция draco/ktx2 и blob-воркеры/изображения — только на этом документе.
        res.setHeader('Content-Security-Policy', res.getHeader('Content-Security-Policy')
          .replace("script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';")
          .replace("img-src 'self' data:;", "img-src 'self' data: blob: https://http2.mlstatic.com;")
          .replace("media-src 'self';", "media-src 'self' blob:; worker-src 'self' blob:;"));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(root, 'public', 'ml.html')));
      }
      if (req.method === 'GET' && pathname === '/api/ml/page') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(mlAuth.filterPage(await readMlPage(), mlCtx)));
      }
      if (req.method === 'POST' && pathname === '/api/ml/refresh') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        const r = await runMlRefresh();
        await mlAuth.log(mlCtx, 'summary', 'обновить данные', { result: r?.ok === false ? 'ошибка' : 'ок' });
        return res.end(JSON.stringify(r));
      }
      // Аудит карточек (T-ML-AUDIT-PAGE): список и файлы отчётов ml/audit, только чтение.
      if (req.method === 'GET' && pathname === '/api/ml/audit') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(await readMlAudit()));
      }
      if (req.method === 'GET' && pathname.startsWith('/api/ml/audit/file/')) {
        const f = await readMlAuditFile(decodeURIComponent(pathname.slice('/api/ml/audit/file/'.length)));
        if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
        // HTML отчёта показывается в sandbox-iframe: без скриптов и внешних запросов.
        const h = { 'Content-Type': f.mime, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
        if (f.ext === 'html') h['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src data: https://http2.mlstatic.com; frame-ancestors 'self'; sandbox";
        res.writeHead(200, h);
        return res.end(f.body);
      }
      if (req.method === 'GET' && pathname === '/api/ml/problem-items') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(await readMlProblems()));
      }
      // Раздачи (T-ML-GIVEAWAY): наружу только маски; форма «Добавить раздачу» и «Оплатил» — только владелец (владелец 26.11).
      if ((pathname === '/api/ml/giveaway' || pathname.startsWith('/api/ml/giveaway/')) && await handleMlGiveaway(req, res, pathname, { ctx: mlCtx, log: mlAuth.log, catalog: async () => (await readMlPage()).data?.sku, catalogFile: ML_PAGE_FILE })) return;
      // Реклама → «Применить» (T-ML-ADS-ACTIONS): обёртка над ads_write.py Лукаса.
      if (pathname.startsWith('/api/ml/ads/') && await handleMlAds(req, res, pathname, mlAuth.adsOpts(mlCtx))) return;
      if ((pathname === '/api/ml/card-fix' || pathname.startsWith('/api/ml/card-fix/')) && await handleMlCardFix(req, res, pathname, mlAuth.cardFixOpts(mlCtx))) return;
      // Вопросы без ответа и сторож (T-ML-QUESTIONS): ответ в ML только по нажатию владельца.
      if ((pathname === '/api/ml/watch' || pathname.startsWith('/api/ml/questions')) && await handleMlQuestions(req, res, pathname, { ctx: mlCtx, log: mlAuth.log })) return;
      // Жалобы (T-ML-CLAIMS-TAB): выбор варианта только владельцем, в ML ничего не исполняется.
      if ((pathname === '/api/ml/claims' || pathname.startsWith('/api/ml/claims/')) && await handleMlClaims(req, res, pathname, { ctx: mlCtx, log: mlAuth.log })) return;
      if (pathname.startsWith('/api/ml/content') && await handleMlContent(req, res, pathname, { ctx: mlCtx, log: mlAuth.log })) return;
      // «Фото → 3D» (Trellis 2) — ТОЛЬКО владелец (routeTab→'owner' уже отдал 403 остальным в gate()).
      if (pathname.startsWith('/api/ml/photo3d') && await handleTrellis3d(req, res, pathname, { ctx: mlCtx, log: mlAuth.log })) return;
      if (req.method === 'GET' && (pathname === '/agents-map3d' || pathname === '/agents-map3d.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(root, 'public', 'agents-map3d.html')));
      }
      if (req.method === 'GET' && (pathname === '/logo3d-proto' || pathname === '/logo3d-proto.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(root, 'public', 'logo3d-proto.html')));
      }
      if (req.method === 'GET' && (pathname === '/one-shot-task' || pathname === '/one-shot-task.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(root, 'public', 'one-shot-task.html')));
      }
      if (req.method === 'GET' && pathname === '/theme-mockup-preview.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(root, 'public', 'theme-mockup-preview.html')));
      }
      if (req.method === 'GET' && ['/theme-mockup-frag-geo-light.html', '/theme-mockup-frag-geo-dark.html', '/theme-mockup-frag-brazil-light.html', '/theme-mockup-frag-brazil-dark.html'].includes(pathname)) {
        // глобальный frame-ancestors 'none' (строка выше) блокирует этот фрагмент внутри своего же iframe на /theme-mockup-preview.html — разрешаем только свой origin
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'" });
        return res.end(await readFile(path.join(root, 'public', pathname.slice(1))));
      }
      if (req.method === 'GET' && ['/chat-sessions.css', '/send-mode.css', '/chat-providers.css', '/chat-layout.css', '/vps.css', '/tasks.css', '/task-banner.css', '/agents.css', '/links.css', '/logo3d.css', '/bio-lock.css', '/access.css', '/logo3d-demo.css', '/logo3d-proto.css', '/agents-map3d.css', '/restart-overlay.css', '/onboarding-tour.css', '/geo-weather.css', '/brazilpasport-theme.css', '/geo-theme.css', '/eye-theme.css', '/theme-mockup-preview.css', '/theme-mockup-frag.css', '/dept-map.css', '/one-shot-task.css', '/ml.css'].includes(pathname)) {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': staticCache(req) });
        return res.end(await readFile(path.join(root, 'public', pathname.slice(1))));
      }
      if (req.method === 'GET' && ['/public-task.js', '/net-resilience.js', '/vps.js', '/bridge-status.js', '/chat-cache.js', '/provider-connect.js', '/drawers.js', '/task-banner.js', '/tasks.js', '/agents.js', '/links.js', '/large-upload.js', '/pwa.js', '/emoji.js', '/gen-image.js', '/logo3d.js', '/logo3d-demo.js', '/logo-guard.js', '/access.js', '/bio-lock.js', '/logo3d-proto.js', '/agents-map3d.js', '/agents-map3d-pre.js', '/eye-pre.js', '/restart-overlay.js', '/onboarding-tour.js', '/project-turn.js', '/geo-weather.js', '/brazilpasport-theme.js', '/theme-select.js', '/dept-map.js', '/updates-panel.js', '/model-picker.js', '/send-mode.js', '/one-shot-task.js', '/ml.js', '/topbar-more.js', '/vendor/model-viewer-4.4.0.min.js'].includes(pathname)) {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': staticCache(req) });
        return res.end(await readFile(path.join(root, 'public', pathname.slice(1))));
      }
      if (['GET', 'HEAD'].includes(req.method) && pathname === '/agent-debug.apk') {
        const data = await readFile(path.join(root, 'public/agent-debug.apk'));
        res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="agent-debug.apk"', 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
        return req.method === 'HEAD' ? res.end() : res.end(data);
      }
      return send(res, 404, { error: 'Не найдено.' });
    } catch (error) {
      // D-058: клиент оборвал соединение (pipeline в res) — не 500, одна строка без стека.
      if (['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'EPIPE'].includes(error?.code)) {
        console.warn(`[server] client aborted ${req.method} ${req.url}: ${error.code}`);
        if (!res.writableEnded) res.destroy();
        return;
      }
      console.error(`[server] 500 on ${req.method} ${req.url}:`, error?.stack || error);
      if (!res.headersSent) send(res, 500, { error: 'Ошибка сервера. Попробуйте ещё раз.' });
      else res.end();
    }
  };
  // Диагностика (rollq): медленные запросы >500 мс и задержка event loop; поведение не меняет.
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();
  const loopTimer = setInterval(() => {
    const p99 = loopDelay.percentile(99) / 1e6, max = loopDelay.max / 1e6;
    if (p99 > 200) console.warn(`[evloop] p99=${p99.toFixed(0)}ms max=${max.toFixed(0)}ms за 60 с`);
    loopDelay.reset();
  }, 60000);
  loopTimer.unref();
  const server = http.createServer((req, res) => {
    const t0 = process.hrtime.bigint();
    // Момент заголовков делит [slow] на сборку ответа и передачу клиенту (медленная сеть видна как большая передача).
    let tHead = null; const writeHead = res.writeHead;
    res.writeHead = function (...args) { tHead ??= process.hrtime.bigint(); return writeHead.apply(this, args); };
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const split = tHead == null ? '' : ` (сборка ${(Number(tHead - t0) / 1e6).toFixed(0)}ms, передача ${(ms - Number(tHead - t0) / 1e6).toFixed(0)}ms)`;
      if (ms > 500) console.warn(`[slow] ${req.method} ${String(req.url).split('?')[0]} ${res.statusCode} ${ms.toFixed(0)}ms${split}`);
    });
    try { wrapStatic(req, res, String(req.url).split('?')[0]); } catch {}
    return coreHandle(req, res);
  });
  attachAudioLive(server, { authorized, home: modulesHome }); // WS /api/audio-live (модуль audio-mode)
  // Серверные части установленных модулей (в т.ч. «Студия дубляжа» — studio.age) стартуют вместе с сервером.
  server.on('listening', () => { modulesWeb.start(ctx).catch(e => console.error('modules start', e.message)); });
  server.on('close', () => { modulesWeb.stop().catch(() => {}); });
  return server;
}

const isMainModule = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const firstRun = isMainModule && await firstRunPending();
if (firstRun) await runFirstRun({ port: Number(process.env.PORT || 3000), host: process.env.HOST || '127.0.0.1' });
if (isMainModule && !firstRun) {
  // D-015: a stray rejection in a route/background job must not drop every SSE stream; log it and keep serving.
  // An uncaught exception leaves state unknown — log and exit so systemd (Restart=always) starts a clean process.
  process.on('unhandledRejection', reason => console.error('[unhandledRejection]', reason?.stack || reason));
  process.on('uncaughtException', error => { console.error('[uncaughtException]', error?.stack || error); process.exit(1); });
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  const coreHooks = createCoreHooks();
  let workerToken = process.env.DUBBING_WORKER_TOKEN;
  const workerTokenFile = '/root/.config/noa/web-worker-token';
  if (!workerToken) {
    try { workerToken = (await readFile(workerTokenFile, 'utf8')).trim(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; workerToken = randomBytes(32).toString('hex'); await mkdir(path.dirname(workerTokenFile), { recursive: true, mode: 0o700 }); await writeFile(workerTokenFile, workerToken, { mode: 0o600, flag: 'wx' }); }
  }
  const sessionFile = '/root/.config/noa/web-session-id';
  let sessionId = process.env.DUBBING_OPENCODE_SESSION_ID || process.env.OPENCODE_SESSION_ID;
  if (!sessionId) { try { sessionId = (await readFile(sessionFile, 'utf8')).trim(); } catch {} }
  if (sessionId) {
    try { await writeFile(sessionFile, sessionId, { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  if (!process.env.DUBBING_PUBLIC_URL) {
    try { process.env.DUBBING_PUBLIC_URL = (await readFile('/root/.config/noa/ngrok-domain', 'utf8')).trim(); } catch {}
  }
  let studioSessionId;
  try { studioSessionId = (await readFile('/root/.config/noa/studio-session-id', 'utf8')).trim(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // Archivist kits at every task-delivery point (fail-open; ARCHIVIST_KITS=off disables).
  // Temporary OpenCode subagents are not in the Archivist registry: their real parent_id
  // from the session registry lets them inherit the parent's kit instead of a minimal one.
  let chatSessions = null;
  const withKit = createArchivistKits({ node: 'vps1', parentOf: id => chatSessions?.list().find(item => item.id === id)?.parent_id });
  const chat = createOpenCodeChat({ sessionId });
  // Context guard (Техник, 17.10.2026): observe-only, scoped to Техник's own session only; off for everyone else.
  chatSessions = await createChatSessions({ sessionId, withKit, hooks: coreHooks, processes: createAgentProcesses(), opencodeChat: chat, sleep: { recover: true }, claude: {
    contextGuard: createContextGuard(),
    guardAgents: new Set(['ses_agent_main_noa03ef966cc531d97482f0b7d96d44c']),
    onGuard: (e) => console.warn(`[context-guard] agent=${e.id} action=${e.action}`),
  }, onReply: async () => {
    // Решение владельца 07.11.2026: push только через push_robert (координатор) и только когда нужен сам владелец.
    // Ответы агентов больше НЕ шлются push'ем (раньше — webpush на каждый ответ, спам «Око сети»).
  } });
  await bootstrapAfterStart({ chatSessions }).catch(e => console.error('network bootstrap failed:', e.message));
  // T-MCP-403: claude turns live outside this cgroup (claude-slice) — end them on stop, or they outlive the restart with dead MCP tokens.
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return; stopping = true;
    // T-MCP-403b: same for module children moved into the slice (photo-studio python via ps-python-slice).
    Promise.all([chatSessions?.shutdown?.(5000), killSliceChildren({ graceMs: 5000 })]).catch(error => console.error('[shutdown]', error?.message || error)).finally(() => process.exit(0));
  });
  const chatEvents = createOpenCodeEvents();
  chatSessions?.attachEvents?.(chatEvents);
  const channelRule = createChannelRule({ file: '/root/.config/noa/channel-rule.json' });
  let platformRooms = null; // P-DEPROOM v2: защита комнат отделов подключается модулем «Отделы»; без модуля комнаты удаляются как раньше
  const groupRooms = createGroupRooms({ agents: () => chatSessions.list(), deliver: createRoomDelivery({ claude: chatSessions?.roomClaude, withKit, native: roomsNativeFlag }), channelRule, departmentActive: id => platformRooms?.departmentActive(id) ?? false });
  platformRooms = createPlatformRooms({ groupRooms });
  const collectReply = createRoomReplyCollector({ claude: chatSessions?.roomClaude });
  // Claude turns interrupted by a restart are reported; queued ones continue.
  await chatSessions?.resumeClaude?.().catch(error => console.error('Claude Code queue resume failed:', error.message));
  const nextRoomCheck = new Map();
  let roomCheckInFlight;
  const checkRoomReplies = () => {
    if (roomCheckInFlight) return roomCheckInFlight;
    roomCheckInFlight = (async () => {
      try {
        const pending = await groupRooms.pendingReplies();
        for (const item of pending.filter(item => (nextRoomCheck.get(`${item.roomId}:${item.messageId}:${item.recipientId}`) || 0) < Date.now()).slice(0, 8)) {
          const key = `${item.roomId}:${item.messageId}:${item.recipientId}`;
          nextRoomCheck.set(key, Date.now() + 15_000);
          try {
            const text = await collectReply(item);
            if (text) { await groupRooms.recordReply(item.roomId, item.messageId, item.recipientId, text); nextRoomCheck.delete(key); }
            else nextRoomCheck.set(key, Date.now() + 45_000);
          } catch { nextRoomCheck.set(key, Date.now() + 45_000); }
        }
      } catch { /* Keep durable receipts for the next check. */ }
    })().finally(() => { roomCheckInFlight = undefined; });
    return roomCheckInFlight;
  };
  await groupRooms.resume();
  void checkRoomReplies();
  const roomTimer = setInterval(checkRoomReplies, 15_000);
  roomTimer.unref();
  // #16: access is open by default (state file); the old web-auth-disabled flag only seeds the first start.
  const access = createAccess({ file: process.env.DUBBING_WEB_ACCESS_FILE || '/root/.config/noa/web-access.json', initialOpen: true });
  await access.load();
  const lock = createAccess({ file: process.env.DUBBING_WEB_LOCK_FILE || '/root/.config/noa/app-lock.json', initialOpen: true, resident: false });
  await lock.load();
  const server = createApp({ hooks: coreHooks, access, lock, workerToken, studioSessionId, withKit, chat, chatSessions, chatEvents, groupRooms, platformRooms, channelRule, terminal: createAlinaTerminal({ sessionId }) });
  // D-016: explicit Node HTTP timeouts (same as Node 18 defaults, now deliberate). requestTimeout covers only receiving
  // the request (headers+body), so long SSE responses are unaffected; 5 min keeps large uploads over slow mobile links.
  server.headersTimeout = 60_000;
  server.requestTimeout = 300_000;
  server.keepAliveTimeout = 5_000;
  server.listen(port, host, () => console.log(`coordinator Dubbing listening on ${host}:${port}. Shared queue: Google Drive. Agent bridge: ${studioSessionId || sessionId ? 'configured' : 'not configured'}. Web login: ${access.isOpen() ? 'open — вход не требуется' : 'enabled'}.`));
  // Навыки из «Обучения» → <папка агента>/.opencode/skills (OpenCode-агенты). При старте и при каждом изменении назначений.
  startOpencodeSkillsSync();
}
