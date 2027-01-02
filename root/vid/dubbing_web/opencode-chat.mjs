import { spawn, execFile } from 'node:child_process';
import { open, readFile, rename, stat, unlink, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
let serviceConnection;
let serviceDiscovery;
let lastStatusSpawn = 0; // не чаще одного `opencode service status` в 30 с (поллинг грузил CPU)

let serviceRevalidation;
const basicAuth = password => ({ Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` });

async function discoverService() {
  if (serviceConnection?.until > Date.now()) return serviceConnection;
  // P0 12.12: a known address is answered at once and checked in the background (/global/health ≈1 s;
  // the CLI only if that fails). Every minute callers — activity polling — used to wait 7–54 s for
  // `opencode service status`. A forced rediscovery (until = 0 after a 401/network error) still waits.
  if (serviceConnection && serviceConnection.until !== 0) { revalidateService(); return serviceConnection; }
  if (serviceConnection && Date.now() - lastStatusSpawn < 30_000) return serviceConnection;
  return statusDiscovery();
}

function revalidateService() {
  if (serviceRevalidation || serviceDiscovery) return;
  const connection = serviceConnection;
  serviceRevalidation = fetch(new URL('/global/health', connection.url), { headers: basicAuth(connection.password), signal: AbortSignal.timeout(10_000) })
    .then(res => { res.body?.cancel().catch(() => {}); if (!res.ok) throw new Error(`OpenCode health ${res.status}`); if (serviceConnection === connection) connection.until = Date.now() + 60_000; })
    .catch(() => { if (Date.now() - lastStatusSpawn >= 30_000) return statusDiscovery(); })
    .catch(() => {})
    .finally(() => { serviceRevalidation = undefined; });
}

function statusDiscovery() {
  if (!serviceDiscovery) lastStatusSpawn = Date.now();
  if (!serviceDiscovery) serviceDiscovery = Promise.all([
    exec('opencode', ['service', 'status'], { timeout: 45_000, maxBuffer: 4096 }).catch(error => { if (serviceConnection) return { stdout: serviceConnection.url.href }; throw error; }),
    readFile('/root/.config/opencode/service.json', 'utf8'),
  ]).then(async ([status, file]) => {
    let url;
    try { url = new URL(status.stdout.trim()); }
    catch {
      // Под нагрузкой `service status` ложно отвечает «stopped» — берём адрес из state-файла и проверяем здоровье.
      try {
        const state = JSON.parse(await readFile('/root/.local/state/opencode/service.json', 'utf8'));
        const candidate = new URL(state.url);
        const password = JSON.parse(file).password;
        const res = await fetch(new URL('/global/health', candidate), { headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` }, signal: AbortSignal.timeout(5_000) });
        if (res.ok) url = candidate;
      } catch {}
    }
    if (!url) {
      if (serviceConnection) { serviceConnection.until = Date.now() + 15_000; return serviceConnection; }
      throw new Error('OpenCode service is not running');
    }
    const password = JSON.parse(file).password;
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || typeof password !== 'string' || !password) throw new Error('Invalid local OpenCode service');
    return serviceConnection = { url, password, until: Date.now() + 60_000 };
  }).finally(() => { serviceDiscovery = undefined; });
  return serviceDiscovery;
}

async function directApi(args, { timeout, maxBuffer }) {
  if (args.length < 3 || args[0] !== 'api' || !['get', 'post', 'patch', 'delete'].includes(args[1]) || typeof args[2] !== 'string' || !args[2].startsWith('/')) throw new Error('Unsupported OpenCode API command');
  const connection = await discoverService();
  const url = new URL(args[2], connection.url);
  const dataIndex = args.indexOf('--data');
  const body = dataIndex === -1 ? undefined : args[dataIndex + 1];
  const response = await fetch(url, {
    method: args[1].toUpperCase(),
    headers: { Authorization: `Basic ${Buffer.from(`opencode:${connection.password}`).toString('base64')}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body,
    signal: AbortSignal.timeout(timeout),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBuffer) throw new Error('OpenCode API response too large');
  const stdout = buffer.toString('utf8');
  if (!response.ok) throw Object.assign(new Error(`OpenCode API failed (${response.status}): ${stdout.slice(0, 4096)}`), { status: response.status });
  return { stdout };
}

// Large CLI JSON was truncated on process exit when stdout was a pipe. A real
// private file descriptor makes the CLI's output writes complete synchronously.
export async function runOpenCode(executable, args, { timeout = 30_000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  // The CLI starts a process for every request. Browser polling and room
  // collection could therefore create dozens of overlapping processes and
  // starve chat history. Use the authenticated loopback service directly;
  // rediscover it once if the service was restarted.
  if (executable === 'opencode' && args[0] === 'api') {
    try { return await directApi(args, { timeout, maxBuffer }); }
    catch (first) {
      // T-CPU-1111: an HTTP error (404 etc.) means the service is alive; dropping the
      // cached URL here spawned `opencode service status` several times per 15 s.
      if (first.status && first.status !== 401) throw first;
      if (serviceConnection) serviceConnection.until = 0; // адрес не теряем: новый запуск CLI — не чаще раза в 30 с
      try { return await directApi(args, { timeout, maxBuffer }); }
      catch { throw first; }
    }
  }
  const filename = `/tmp/opencode/chat-api-${randomUUID()}.json`;
  const file = await open(filename, 'wx', 0o600);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(executable, args, { stdio: ['ignore', file.fd, 'pipe'] });
      let stderr = '';
      child.stderr.on('data', data => { if (stderr.length < 4096) stderr += data.toString(); });
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('OpenCode API timeout')); }, timeout);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`OpenCode API failed (${code}): ${stderr}`)); });
    });
    if ((await stat(filename)).size > maxBuffer) throw new Error('OpenCode API response too large');
    return { stdout: await readFile(filename, 'utf8') };
  } finally { await file.close(); await unlink(filename).catch(() => {}); }
}
const source = 'alina-dubbing-chat';
const isChat = item => item?.id?.startsWith('msg_chat_') && item?.metadata?.source === source;
const unwrap = value => value.data ?? value;
const STALE_HISTORY_MS = 10 * 60_000;
// Under CPU starvation every `opencode api` spawn takes seconds: a chat poll never waits longer than this
// for a fresh transcript while an older good copy exists (the fetch keeps going in the background).
const HISTORY_WAIT_MS = 1500; // fast-опрос с копией моложе STALE_HISTORY_MS не ждёт вовсе (12.12 техник, «да» координатора)
// /api/session/active is the same for every session: one spawn per 3 s for the whole process, not per chat.
const ACTIVE_TTL_MS = 3000;
const activeShared = new Map();
// The last good transcript survives a web restart on disk, so the first poll after a restart never waits for a cold,
// CPU-starved OpenCode service (it is served stale while the fresh copy loads in the background).
const historyCacheDir = () => path.join(path.dirname(process.env.DUBBING_WEB_SESSION_FILE || '/root/.config/noa/web-sessions.json'), 'oc-history-cache');
const HISTORY_SAVE_MS = 30_000;
function loadHistoryCopy(sessionId) {
  // generation — счётчик invalidate() прошлого процесса; в новом он с нуля, так что копия с диска = generation 0 (12.12 техник, «да» координатора)
  try { const copy = JSON.parse(readFileSync(path.join(historyCacheDir(), `${sessionId}.json`), 'utf8')); return copy?.value?.messages ? { ...copy, generation: 0 } : undefined; }
  catch { return undefined; }
}
async function saveHistoryCopy(sessionId, copy) {
  const dir = historyCacheDir(), file = path.join(dir, `${sessionId}.json`), tmp = `${file}.${process.pid}.tmp`;
  await mkdir(dir, { recursive: true });
  await writeFile(tmp, JSON.stringify(copy), { mode: 0o600 });
  await rename(tmp, file);
}
function sharedActive(key, fetch) {
  const hit = activeShared.get(key);
  if (hit && (hit.inflight || hit.until > Date.now())) return hit.inflight ?? hit.value;
  const entry = { inflight: fetch().then(value => { entry.value = Promise.resolve(value); entry.until = Date.now() + ACTIVE_TTL_MS; return value; })
    .catch(error => { activeShared.delete(key); throw error; }).finally(() => { entry.inflight = undefined; }) };
  activeShared.set(key, entry);
  return entry.inflight;
}
let modelCatalogVersion = 0;
export function invalidateModelCatalog() { modelCatalogVersion++; }

// P0 28.12.2026 (техник, «да» координатора): ход OpenCode без вывода дольше idleMs снимается interrupt-ом — как у Claude-раннера.
// «Вывод» — любое изменение последнего сообщения сессии (новое сообщение, текст, шаг инструмента, завершение).
// Один запрос /active на всех за проход, последнее сообщение — только у идущих. env OPENCODE_IDLE_TIMEOUT_MS, 0 — выкл.
export function startOpenCodeIdleWatch({ run = runOpenCode, executable = 'opencode', idleMs = Number(process.env.OPENCODE_IDLE_TIMEOUT_MS ?? 30 * 60_000), intervalMs = 5 * 60_000, log = event => console.log(JSON.stringify(event)) } = {}) {
  if (!(idleMs > 0)) return null;
  const seen = new Map();
  const call = async (method, path) => { const { stdout } = await run(executable, ['api', method, path], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }); return stdout.trim() ? unwrap(JSON.parse(stdout)) : null; };
  let busy = false;
  async function tick(now = Date.now()) {
    if (busy) return; busy = true;
    try {
      const active = (await call('get', '/api/session/active')) ?? {};
      const running = Object.keys(active).filter(id => active[id]?.type === 'running' && /^ses[a-zA-Z0-9_-]+$/.test(id));
      for (const id of [...seen.keys()]) if (!running.includes(id)) seen.delete(id);
      for (const id of running) {
        const last = (await call('get', `/api/session/${id}/message?limit=1&order=desc`))?.[0];
        const mark = createHash('sha1').update(JSON.stringify([last?.id, last?.time, last?.content ?? null])).digest('hex');
        const prev = seen.get(id);
        if (!prev || prev.mark !== mark) { seen.set(id, { mark, since: now }); continue; }
        if (now - prev.since < idleMs) continue;
        seen.delete(id);
        const result = await call('post', `/api/session/${id}/interrupt`).catch(error => ({ error: String(error.message).slice(0, 200) }));
        log({ event: 'oc_idle_interrupt', session: id, idle_s: Math.round((now - prev.since) / 1000), interrupted: Boolean(result?.interrupted), ...(result?.error ? { error: result.error } : {}) });
      }
    } catch (error) { log({ event: 'oc_idle_watch_error', message: String(error.message).slice(0, 200) }); }
    finally { busy = false; }
  }
  const timer = setInterval(() => tick(), intervalMs); timer.unref?.();
  return { tick, stop: () => clearInterval(timer) };
}

// Only the configured session is accessible; never forward arbitrary API paths,
// tool results, reasoning, credentials or environment to the browser.
export function createOpenCodeChat({ sessionId, executable = 'opencode', run = runOpenCode } = {}) {
  if (!sessionId || !/^ses[a-zA-Z0-9_-]+$/.test(sessionId)) return null;
  async function call(method, path, payload) {
    const args = ['api', method, path];
    if (payload) args.push('--data', JSON.stringify(payload));
    const { stdout } = await run(executable, args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    return stdout.trim() ? JSON.parse(stdout) : null;
  }
  const api = (method, suffix, payload) => call(method, `/api/session/${sessionId}${suffix}`, payload);
  let modelCache;
  async function availableModels() {
    if (modelCache?.until > Date.now() && modelCache.version === modelCatalogVersion) return modelCache.value;
    let data;
    try { data = unwrap(await call('get', '/api/model')); }
    catch (error) { if (modelCache?.value?.length) return modelCache.value; throw error; }
    const value = data.filter(item => item.enabled && item.status !== 'deprecated').map(item => ({
      id: item.id, providerID: item.providerID, name: item.name,
      input: (item.capabilities?.input ?? []).filter(value => ['text', 'image', 'pdf', 'audio', 'video'].includes(value)),
      output: (item.capabilities?.output ?? []).filter(value => ['text', 'image', 'audio', 'video'].includes(value)),
      variants: (item.variants ?? []).map(variant => ({ id: variant.id, name: variant.name ?? variant.id })),
    }));
    modelCache = { until: Date.now() + 30_000, value, version: modelCatalogVersion };
    return value;
  }
  let cached;
  let lastGood = loadHistoryCopy(sessionId);
  let savedAt = 0;
  let inflight;
  let lists;
  let listsInflight;
  let generation = 0;
  function invalidate() { cached = undefined; generation++; }
  function refreshLists(state) {
    const started = generation;
    listsInflight ??= Promise.all([
      api('get', '/message?limit=60&order=desc&type=user'),
      api('get', '/message?limit=60&order=desc&type=assistant'),
    ]).then(([users, assistants]) => {
      lists = { users, assistants, state, generation: started };
      cached = undefined;
    }).finally(() => { listsInflight = undefined; });
    return listsInflight;
  }
  async function permissionRequests() {
    const requests = unwrap(await api('get', '/permission'));
    if (!Array.isArray(requests)) throw new Error('Invalid permission response');
    return requests.filter(item => item.sessionID === sessionId).map(item => ({ id: item.id, action: item.action, resources: item.resources, ...(typeof item.message === 'string' ? { message: item.message } : {}) }));
  }
  async function pendingForms() {
    const forms = unwrap(await api('get', '/form'));
    if (!Array.isArray(forms)) throw new Error('Invalid form response');
    return forms.filter(item => item.sessionID === sessionId && /^frm_[a-zA-Z0-9_-]+$/.test(item.id)).map(item => ({
      id: item.id, title: item.title,
      fields: (item.fields || []).filter(field => !field.hidden && ['string', 'multiselect', 'boolean', 'number', 'integer'].includes(field.type)).map(field => ({
        key: field.key, type: field.type, title: field.title, description: field.description,
        required: Boolean(field.required), ...(Array.isArray(field.options) ? { options: field.options.map(option => ({ value: option.value, label: option.label, description: option.description })) } : {}),
        ...(field.custom ? { custom: true } : {}), ...(field.placeholder ? { placeholder: field.placeholder } : {}),
      })),
    }));
  }
  // P0 28.12.2026 (техник, «да» координатора): штатный interrupt OpenCode 2.x снимает активный ход этой сессии в общем serve
  // (раньше stop() только сбрасывал своё состояние, и ход OpenCode-агента остановить было нечем).
  async function stop() {
    const result = unwrap((await api('post', '/interrupt')) ?? {});
    invalidate();
    if (!result?.interrupted) { const error = new Error('Сейчас у этого агента нет активного запроса.'); error.status = 409; throw error; }
    return { stopped: true };
  }

  return {
    stop,
    async replyForm({ id, answer }) {
      if (typeof id !== 'string' || !/^frm_[a-zA-Z0-9_-]+$/.test(id) || !answer || typeof answer !== 'object' || Array.isArray(answer)) { const error = new Error('Некорректный ответ на вопрос.'); error.status = 400; throw error; }
      const form = (await pendingForms()).find(item => item.id === id);
      if (!form) { const error = new Error('Вопрос уже закрыт или не принадлежит этой сессии.'); error.status = 404; throw error; }
      const keys = new Set(form.fields.map(field => field.key));
      if (Object.keys(answer).some(key => !keys.has(key)) || JSON.stringify(answer).length > 12_000) { const error = new Error('Некорректные поля ответа.'); error.status = 400; throw error; }
      await api('post', `/form/${id}/reply`, { answer }); invalidate();
      return { replied: true };
    },
    async replyPermission({ id, decision }) {
      if (!/^per[a-zA-Z0-9_-]+$/.test(id) || !['once', 'reject'].includes(decision)) { const error = new Error('Некорректный ответ на разрешение.'); error.status = 400; throw error; }
      if (!(await permissionRequests()).some(item => item.id === id)) { const error = new Error('Запрос уже закрыт или не принадлежит этой сессии.'); error.status = 404; throw error; }
      await api('post', `/permission/${id}/reply`, { decision }); invalidate();
      return { replied: true };
    },
    async models() {
      const [models, session] = await Promise.all([availableModels(), api('get', '')]);
      const raw = unwrap(session).model;
      const current = raw ? { id: raw.id, providerID: raw.providerID, ...(raw.variant && raw.variant !== 'default' ? { variant: raw.variant } : {}) } : null;
      return { models, current };
    },
    async validateFiles(files) {
      // Any file type (owner, 2026-10-07): what the model cannot take as an attachment goes to it as a server path.
      for (const file of files) {
        if (!Number.isSafeInteger(file.size) || file.size > 100 * 1024 * 1024) {
          const error = new Error('Вложение должно быть не больше 100 МБ. Для больших файлов — «Большой файл».'); error.status = 400; throw error;
        }
      }
    },
    async capabilities() {
      // Honest media flags from the live model catalog: no success stubs.
      const data = unwrap(await call('get', '/api/model'));
      const outputs = new Set(), inputs = new Set();
      for (const item of data) {
        if (!item.enabled || item.status === 'deprecated') continue;
        for (const modality of item.capabilities?.output ?? []) outputs.add(modality);
        for (const modality of item.capabilities?.input ?? []) inputs.add(modality);
      }
      const models = data.filter(item => item.enabled && item.status !== 'deprecated').length;
      return {
        text: outputs.has('text'),
        image_input: inputs.has('image'),
        image_output: outputs.has('image'),
        video_output: outputs.has('video'),
        audio_output: outputs.has('audio'),
        models_checked: models,
        output_modalities: [...outputs].sort(),
        note: outputs.has('image') || outputs.has('video')
          ? 'Подключение сообщает о генерации изображений/видео: проверьте доступность модели перед использованием.'
          : 'Доступные модели возвращают текст. OpenAI image_generation — отдельный инструмент Responses API с отдельной оплатой и подключением; видео через это подключение не подтверждено.',
      };
    },
    async switchModel(model) {
      const available = await availableModels();
      const selected = available.find(item => item.id === model.id && item.providerID === model.providerID);
      if (!selected || (model.variant !== undefined && !selected.variants.some(item => item.id === model.variant))) {
        const error = new Error('Эта модель или вариант недоступны.'); error.status = 400; throw error;
      }
      await api('post', '/model', { model });
      return this.models();
    },
    async history({ fast = false } = {}) {
      if (cached?.until > Date.now()) return cached.value;
      if (!inflight) inflight = (async () => {
        const startedGeneration = generation;
        // Statuses (inbox, activity, permissions, forms) are cheap and always fresh. The two message lists are
        // the heavy part (~0.6 s, hundreds of KB): stale-while-revalidate, refetched in the background, but
        // awaited when the activity or the inbox changed, or after send/reply (invalidate), so nothing lags.
        const [inbox, activity, permissions, forms] = await Promise.all([
          api('get', '/inbox'),
          sharedActive(run, () => call('get', '/api/session/active')).then(result => ({ known: true, running: unwrap(result)?.[sessionId]?.type === 'running' })).catch(() => ({ known: false, running: false })),
          permissionRequests().catch(() => null),
          pendingForms().catch(() => null),
        ]);
        const state = `${activity.known}:${activity.running}:${unwrap(inbox).map(item => item.id).join(',')}`;
        if (lists && lists.generation === generation && lists.state === state) refreshLists(state).catch(() => {});
        else {
          // A background fetch may predate the change: let it finish, then fetch once more.
          await listsInflight?.catch(() => {});
          await refreshLists(state);
        }
        const { users, assistants } = lists;
        const messages = [];
        for (const item of users.data ?? []) {
          if (isChat(item)) messages.push({ id: item.id, role: 'user', text: item.metadata?.user_text ?? item.text, files: item.metadata?.files ?? [], created: item.time.created, status: 'delivered' });
        }
        // Rooms core: an assistant turn that answers a room prompt belongs to the room, not to this personal chat
        // (heuristic: the nearest earlier user prompt is msg_room_*; exact attribution comes with the per-prompt link).
        const roomPrompts = (users.data ?? []).filter(item => typeof item.id === 'string' && item.id.startsWith('msg_room_')).map(item => item.time?.created ?? 0);
        const nearestUser = at => (users.data ?? []).reduce((best, item) => (item.time?.created ?? 0) <= at && (!best || item.time.created > best.time.created) ? item : best, null);
        const inRoomTurn = item => roomPrompts.length > 0 && String(nearestUser(item.time?.created ?? 0)?.id || '').startsWith('msg_room_');
        for (const item of assistants.data ?? []) {
          if (inRoomTurn(item)) continue;
          const text = (item.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n\n');
          const failed = !text.trim() && item.finish === 'error' && item.error?.message;
          if (text.trim() || failed) messages.push({ id: item.id, role: 'assistant', text: failed ? `⚠ Модель не ответила: ${item.error.message}` : text, created: item.time.created, status: item.time.completed ? 'completed' : 'streaming' });
        }
        // Messages waiting in the inbox are ONE accumulating batch, not separate queue items:
        // the user sees a single growing entry instead of several bubbles hanging one by one.
        const waiting = [];
        for (const item of unwrap(inbox)) {
          if (item.type === 'user' && isChat({ id: item.id, metadata: item.payload?.metadata })) {
            if (!messages.some(message => message.id === item.id)) waiting.push({ id: item.id, text: item.payload.metadata?.user_text ?? item.payload.text, files: item.payload.metadata?.files ?? [], created: item.time.created });
          }
        }
        if (waiting.length) {
          waiting.sort((a, b) => a.created - b.created);
          messages.push({
            id: waiting[0].id, role: 'user', text: waiting.map(item => item.text).join('\n\n'),
            files: waiting.flatMap(item => item.files || []), created: waiting[0].created, status: 'queued',
            parts: waiting, batch: waiting.length,
          });
        }
        messages.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
        const pending = messages.filter(item => item.status === 'queued').length;
        const value = { connected: true, messages, pending, permissions, forms, activity: activity.known ? (activity.running ? 'running' : pending ? 'queued' : 'idle') : 'unknown', history_limited: Boolean(users.cursor?.next || assistants.cursor?.next) };
        cached = { until: Date.now() + 2500, value };
        lastGood = { at: Date.now(), value, generation: startedGeneration };
        if (Date.now() - savedAt >= HISTORY_SAVE_MS) { savedAt = Date.now(); saveHistoryCopy(sessionId, lastGood).catch(() => {}); }
        return value;
      })().catch(error => {
        // The shared OpenCode service stalls or restarts at times ("fetch failed"): keep showing the last
        // good transcript, marked stale, instead of a 503 that blanks the chat. Too old a copy still fails.
        if (lastGood && Date.now() - lastGood.at < STALE_HISTORY_MS) return { ...lastGood.value, stale: true };
        throw error;
      }).finally(() => { inflight = undefined; });
      const fresh = inflight;
      if (!fast) return fresh;
      // 12.12 (техник, P0): под steal свежая сборка идёт >1,5 с и каждый опрос ждал полный HISTORY_WAIT_MS ради той же копии.
      // Копия моложе STALE_HISTORY_MS и без invalidate (send/reply) с тех пор — сразу; свежая дособирается в фоне для следующего опроса.
      // 12.12 техник («да» координатора): порог 60 с → 10 мин — браузер обходит агентские чаты раз в ~3 мин, копия до опроса не доживала.
      if (lastGood?.generation === generation && Date.now() - lastGood.at < STALE_HISTORY_MS) { fresh.catch(() => {}); return { ...lastGood.value, stale: true }; }
      // 13.12 (техник, Б, «да» координатора): только лог — почему fast-опрос ждёт (нет копии / invalidate / копия старше 10 мин)
      // и чем кончилось свежее чтение (ok/fail, мс; ms ≥ HISTORY_WAIT_MS — опрос ушёл со старой копией).
      const waitAt = Date.now(), why = !lastGood ? 'no_copy' : lastGood.generation !== generation ? 'invalidated' : 'stale';
      const ageS = lastGood ? Math.round((waitAt - lastGood.at) / 1000) : null;
      fresh.then(value => value?.stale ? 'fail' : 'ok', () => 'fail').then(outcome => console.log(JSON.stringify({ event: 'oc_history_wait', session: sessionId, why, age_s: ageS, outcome, ms: Date.now() - waitAt })));
      // Any older copy (even from before a restart) beats a 30 s wait; with none, an empty "loading" answer
      // keeps the chat responsive and the next poll picks up the fresh transcript.
      let timer;
      const slow = new Promise(resolve => { timer = setTimeout(() => resolve(lastGood ? { ...lastGood.value, stale: true }
        : { connected: true, messages: [], pending: 0, permissions: null, forms: null, activity: 'unknown', history_limited: false, stale: true, loading: true }), HISTORY_WAIT_MS); timer.unref?.(); });
      return Promise.race([fresh, slow]).finally(() => clearTimeout(timer));
    },
    async send({ request_id, text, files = [] }) {
      const id = `msg_chat_${request_id.replaceAll('-', '')}`;
      const publicFiles = files.map(({ id, name, mime, size, previewMime }) => ({ id, name, mime, size, previewMime }));
      // V2 prompt attachments are model-visible only for UTF-8 text and PNG/JPEG/GIF/WebP images the model accepts (≤20 MB);
      // other files are listed by absolute path so the agent opens them with its tools.
      let inputs = [];
      if (files.length) {
        try {
          const [models, session] = await Promise.all([availableModels(), api('get', '')]);
          const raw = unwrap(session).model;
          inputs = models.find(item => item.id === raw?.id && item.providerID === raw?.providerID)?.input || [];
        } catch {}
      }
      const visible = file => file.size <= 20 * 1024 * 1024 && ((file.mime || '').startsWith('image/') && file.mime !== 'image/svg+xml'
        ? inputs.includes('image') && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.previewMime)
        : inputs.includes('text') && ((file.mime || '').startsWith('text/') || ['application/json', 'application/xml', 'application/javascript'].includes(file.mime) || /\.(txt|md|json|csv|xml|js|ts|py|html|css|svg|log|yaml|yml)$/i.test(file.name || '')));
      const parts = files.filter(visible), byPath = files.filter(file => !visible(file));
      const deliveredText = byPath.length ? `${text || '(без текста)'}\n\nВложения пользователя по абсолютному пути (архивы, книги, PDF, медиа и др.) — открой их своими инструментами, не изменяя оригинал:\n${byPath.map(f => `- ${f.name} (${f.mime || 'application/octet-stream'}, ${f.size} байт): ${f.path}`).join('\n')}` : text;
      const payload = { id, text: deliveredText, ...(parts.length ? { files: parts.map(file => ({ uri: pathToFileURL(file.path).href, name: file.name })) } : {}), metadata: { source, ...(files.length ? { user_text: text, files: publicFiles } : {}) }, delivery: 'steer', resume: true };
      let admission;
      try {
        admission = unwrap(await api('post', '/prompt', payload));
        if (admission.id !== id || admission.payload?.text !== deliveredText) throw new Error('Admission not confirmed');
      } catch (original) {
        // A timeout can happen after durable admission. Recover the same ID,
        // including already delivered messages, without sending a duplicate.
        const inbox = unwrap(await api('get', '/inbox'));
        admission = inbox.find(item => item.id === id);
        if (!admission) {
          try { admission = unwrap(await api('get', `/message/${id}`)); } catch { throw original; }
        }
        if ((admission.payload?.text ?? admission.text) !== deliveredText || !isChat({ id: admission.id, metadata: admission.payload?.metadata ?? admission.metadata })) {
          const error = new Error('Этот идентификатор уже использован для другого сообщения.'); error.status = 409; throw error;
        }
      }
      invalidate();
      return { id, role: 'user', text, files: publicFiles, created: admission.time.created, status: admission.payload ? 'queued' : 'delivered' };
    },
  };
}
