import { sameDelivery } from './archivist-kits.mjs';
import { createSharedSessions, ocKey, contextMessageId, listPrint } from './logical/shared-session.mjs';
import { onShutdown } from './throttled-saver.mjs';
import { createMigrationRegistry } from './logical/migration.mjs';
import { createToolsFlag, folderRules } from './claude-tools.mjs';
import { readFile, writeFile, rename, mkdir, stat, lstat, rm } from 'node:fs/promises';import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createOpenCodeChat, runOpenCode } from './opencode-chat.mjs';
import { createClaudeRunner, createClaudeChat } from './claude-chat.mjs';
import { AGENT_PERSONAL_RULE_LINE } from './channel-rule.mjs';
// Белый список системных отправителей (решение владельца/координатора 07.11.2026): id → имя в шапке. Принимаются только через sendSystemMessage (серверный вызов модуля).
const SYSTEM_SENDERS = Object.freeze({ sys_podzatylnik: 'Подзатыльник (от владельца)', sys_pogladit: 'Похвала (от владельца)', sys_wa_wake: 'Будильник WhatsApp (wa-service)', sys_turn_guard: 'Защита хода (сервер)', sys_delivery: 'Доставка (сервер)', sys_background: 'Фон (сервер)' });
const SEND_DEDUP_MS = 30 * 60_000;
// №2584 (координатор 25.12): priority inside the Claude limit — a P0/P1 label only at the very start of the sender's own text.
export const PRIO_LABEL = /^\s*(?:\[P[01]\]|P[01](?=[\s.:,—–-]|$))/;
import { assertAwake, deepSleepList } from './lib/deep-sleep.mjs';
import { createSleepState, HELD_REASON } from './lib/sleep.mjs';
import { createSleepController } from './lib/sleep-runner.mjs';

const WEB_AGENT_DIR = 'web-agents';
const MAX_ROOT_SESSIONS = 80;
// Модель для новых чатов/агентов. По решению владельца (П6, 19.10) дефолт — ТО ЖЕ, что у главного агента:
// тот же движок и та же модель. Раньше стоял хардкод openai/gpt-5.6-sol, из-за чего новые агенты уходили
// не туда, куда работает главный. Наследование от основной сессии (step-5-preview-free) даёт provider.no-route:
// агент создавался, но не отвечает. Значение env NEW_AGENT_MODEL="провайдер/модель" переопределяет дефолт;
// 'inherit' — старое поведение (взять модель родителя как есть).
export function newSessionModel(parent, env = process.env) {
  const raw = (env.NEW_AGENT_MODEL ?? '').trim();
  if (raw === 'inherit') return parent?.model;
  if (raw) {
    const cut = raw.indexOf('/');
    if (cut > 0 && cut < raw.length - 1) return { providerID: raw.slice(0, cut), id: raw.slice(cut + 1), variant: 'default' };
    return parent?.model;
  }
  // Default: the main agent's own model, so a new agent starts where the main one works.
  const inherited = parent?.model;
  if (inherited && typeof inherited === 'object' && typeof inherited.id === 'string' && typeof inherited.providerID === 'string') {
    return { providerID: inherited.providerID, id: inherited.id, ...(inherited.variant ? { variant: inherited.variant } : { variant: 'default' }) };
  }
  return { providerID: 'openai', id: 'gpt-5.6-sol', variant: 'default' };
}
const IDENTITY_MARKER = '<!-- alina-web-agent-identity:v1 -->';
const assignedName = text => {
  if (typeof text !== 'string') return null;
  const match = /(?:^|[.!?]\s+)(?:тво[её] имя|тебя зовут)\s+([^.!?\n]{1,100})(?=[.!?]|$)/iu.exec(text.trim());
  const name = match?.[1]?.trim();
  return name && name.length <= 100 ? name : null;
};

export async function createChatSessions({ sessionId, file = '/root/.config/noa/web-chat-sessions.json', run = runOpenCode, since, nameFile, claude = {}, opencodeChat = null, withKit = async ({ text }) => ({ text, status: 'disabled' }), shared: sharedImpl, unified: unifiedImpl, registry: registryImpl, toolsFlag: toolsFlagImpl, processes, onReply, hooks, sleep: sleepOptions = {} } = {}) {
  const main = createOpenCodeChat({ sessionId, run });
  if (!main) return null;
  let sessions = [];
  try { sessions = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const sinceFile = file + '.since';
  if (since === undefined) {
    try { since = Number(await readFile(sinceFile, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // The persisted binding records the first deployment, not each restart.
      since = file === '/root/.config/noa/web-chat-sessions.json'
        ? (await stat('/root/.config/noa/web-session-id')).mtimeMs : Date.now();
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(sinceFile, String(since), { mode: 0o600, flag: 'wx' });
    }
  }
  if (!Number.isFinite(since) || since <= 0) throw new Error('Invalid web session start time');
  nameFile ??= file + '.main-name';
  let mainName = 'координатор';
  const mainIconFile = file + '.main-icon';
  let mainIconId;
  try { const saved = (await readFile(mainIconFile, 'utf8')).trim(); if (/^[a-f0-9-]{36}$/.test(saved)) mainIconId = saved; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  async function mainTitle() {
    try { const title = (await readFile(nameFile, 'utf8')).trim(); if (title) mainName = title.slice(0, 50); } catch {}
    return mainName;
  }
  async function renameMain(title) {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 50) { const error = new Error('Имя агента: от 1 до 50 символов.'); error.status = 400; throw error; }
    await mkdir(path.dirname(nameFile), { recursive: true, mode: 0o700 });
    const temporary = nameFile + '.' + randomUUID() + '.tmp'; await writeFile(temporary, title.trim(), { mode: 0o600 }); await rename(temporary, nameFile);
    mainName = title.trim();
    return mainName;
  }
  // Main agent settings live next to its name/icon files; other agents keep them
  // in their entry of the same persistent registry.
  const mainSettingsFile = file + '.main-settings';
  let mainSettings = {};
  try { const saved = JSON.parse(await readFile(mainSettingsFile, 'utf8')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) mainSettings = saved; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const kindOf = item => item.kind || (item.parent_id ? 'subagent' : 'agent');
  const bridges = new Map([[sessionId, main]]);
  const claudeBridges = new Map();
  const mergedBridges = new Map();
  const settingsOf = id => id === sessionId ? mainSettings : sessions.find(item => item.id === id && ['agent', 'subagent'].includes(kindOf(item)));
  const DEFAULT_PROJECT = 'default';
  const projectOf = id => { const value = (id === sessionId ? mainSettings : sessions.find(item => item.id === id))?.project; return typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value) ? value : DEFAULT_PROJECT; };
  const engineOf = id => settingsOf(id)?.engine === 'claude' ? 'claude' : 'opencode';
  // Решение владельца 08.11.2026: агент может состоять сразу в нескольких отделах. project — основной
  // отдел, extra_projects — дополнительные (агент виден в шторке и в комнатах этих отделов тоже).
  const extraProjectsOf = id => { const own = projectOf(id); const value = (id === sessionId ? mainSettings : sessions.find(item => item.id === id))?.extra_projects; return Array.isArray(value) ? [...new Set(value.filter(p => typeof p === 'string' && /^[a-z0-9-]{1,40}$/.test(p) && p !== own && p !== DEFAULT_PROJECT))].slice(0, 20) : []; };
  const extraField = id => { const extra = extraProjectsOf(id); return extra.length ? { extra_projects: extra } : {}; };
  const list = () => [{ id: sessionId, title: mainName, main: true, kind: 'agent', isAgentMain: true, engine: engineOf(sessionId), project: projectOf(sessionId), ...extraField(sessionId), ...(mainSettings.project_main ? { project_main: true } : {}), ...(mainIconId ? { icon_id: mainIconId } : {}) }, ...sessions.map(item => ({ id: item.id, title: item.title, main: false, kind: item.kind || kindOf(item),
    ...(['agent', 'subagent'].includes(kindOf(item)) ? { engine: engineOf(item.id) } : {}),
    project: projectOf(item.id), ...extraField(item.id), ...(item.project_main ? { project_main: true } : {}),
    ...(item.isAgentMain ? { isAgentMain: true } : {}),
    ...(item.icon_id ? { icon_id: item.icon_id } : {}),
    ...(item.parent_id ? { parent_id: item.parent_id, parent_title: item.parent_id === sessionId ? mainName : sessions.find(s => s.id === item.parent_id)?.title || item.parent_id } : {}),
    ...(item.directory ? { directory: item.directory } : {}), ...(item.app_managed ? { app_managed: true } : {}),
    ...(item.zone ? { zone: item.zone } : {}), ...(item.server ? { server: item.server } : {}), ...(item.kit ? { kit: item.kit } : {}),
    ...(item.forbidden ? { forbidden: item.forbidden } : {}), ...(item.reports_to ? { reports_to: item.reports_to } : {}),
    ...(item.push_access ? { push_access: item.push_access } : {}), ...(item.push_extra ? { push_extra: item.push_extra } : {}),
    ...(item.status ? { status: item.status } : {}), ...(item.created_at ? { created_at: item.created_at } : {}) }))];
  async function api(method, route, data) {
    const args = ['api', method, route]; if (data) args.push('--data', JSON.stringify(data));
    const { stdout } = await run('opencode', args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    return stdout.trim() ? JSON.parse(stdout).data : null;
  }
  async function save() {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID() + '.tmp'; await writeFile(temporary, JSON.stringify(sessions), { mode: 0o600 }); await rename(temporary, file);
  }
  function checkTitle(title) {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 100) { const error = new Error('Название: от 1 до 100 символов.'); error.status = 400; throw error; }
    return title.trim();
  }
  function checkLimit() {
    if (sessions.filter(item => !item.parent_id && item.status !== 'paused').length >= MAX_ROOT_SESSIONS) { const error = new Error('Достигнут лимит: не более 80 чатов и агентов. Удалите ненужные перед созданием новых.'); error.status = 400; throw error; }
  }
  function agentFolderName() {
    return `agent-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  }
  // Naming convention (the owner's decision): masculine Latin letter-pair + sequential number, per zone.
  // Same zone reuses its pair with the next number; a new/unknown zone gets a fresh pair never used by any zone.
  const PAIR_RE = /^([A-Z]{2})-(\d+)$/;
  function usedPairs() {
    const pairs = new Set();
    for (const item of sessions) { if (!item.isAgentMain) continue; const match = PAIR_RE.exec(item.title || ''); if (match) pairs.add(match[1]); }
    return pairs;
  }
  function pairForZone(zone) {
    for (const item of sessions) {
      if (!item.isAgentMain || item.zone !== zone) continue;
      const match = PAIR_RE.exec(item.title || '');
      if (match) return match[1];
    }
    return null;
  }
  function maxNumberForPair(pair) {
    let max = 0;
    for (const item of sessions) { if (!item.isAgentMain) continue; const match = PAIR_RE.exec(item.title || ''); if (match && match[1] === pair) max = Math.max(max, Number(match[2])); }
    return max;
  }
  function randomUnusedPair(used) {
    for (let attempt = 0; attempt < 500; attempt++) {
      const pair = String.fromCharCode(65 + Math.floor(Math.random() * 26)) + String.fromCharCode(65 + Math.floor(Math.random() * 26));
      if (!used.has(pair)) return pair;
    }
    const error = new Error('Не удалось подобрать свободную буквенную пару. Повторите.'); error.status = 503; throw error;
  }
  function knownZones() {
    const zones = new Set();
    for (const item of sessions) if (item.isAgentMain && item.zone) zones.add(item.zone);
    return [...zones].sort();
  }
  function suggestAgentName(zone) {
    const clean = typeof zone === 'string' ? zone.trim().slice(0, 60) : '';
    const existingPair = clean ? pairForZone(clean) : null;
    if (existingPair) { const number = maxNumberForPair(existingPair) + 1; return { pair: existingPair, number, name: `${existingPair}-${number}`, zone: clean }; }
    const pair = randomUnusedPair(usedPairs());
    return { pair, number: 1, name: `${pair}-1`, zone: clean || null };
  }
  const sentRecently = new Map();   // claudeTools.message dedup: from\nto\ntext → { at, result }, oldest first
  async function deliverAgentMessage({ from_id, to_id, request_id, text }, systemTitle) {
    const sender = systemTitle ? { title: systemTitle } : webAgent(from_id);
    webAgent(to_id);
    frozenCheck(to_id);
    assertAwake(to_id, { from: from_id, text });   // T-DEEPSLEEP-1: во сне сообщение от модели не доставляется и не копится
    if (from_id === to_id) { const error = new Error('Выберите другого агента.'); error.status = 400; throw error; }
    if (typeof request_id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(request_id) || typeof text !== 'string' || !text.trim() || text.length > 8000) { const error = new Error('Некорректное сообщение.'); error.status = 400; throw error; }
    const id = `msg_web_agent_${request_id.replaceAll('-', '')}`;
    const message = `[Сообщение от веб-агента ${sender.title} (${from_id})]\n${AGENT_PERSONAL_RULE_LINE}\n${text}`;
    // Kit after validation: the 8000-character limit applies to the sender's own text only.
    const delivered = (await withKit({ sessionId: to_id, text: message, source: `agent-message:${from_id}`, deliveryId: id })).text;
    const matches = item => item?.id === id && (!item.sessionID || item.sessionID === to_id) && item?.type === 'synthetic' && sameDelivery(item.payload?.text ?? item.text, message) && (item.payload?.metadata ?? item.metadata)?.source === 'alina-dubbing-web-agent' && (item.payload?.metadata ?? item.metadata)?.from_id === from_id;
    if (engineOf(to_id) === 'claude') {
      // Exact addressing: the recipient's own Claude session gets the same stable ID.
      const prio = from_id === sessionId || from_id === 'sys_delivery' || PRIO_LABEL.test(text);
      const queued = await runner.enqueue(to_id, { messageId: id, text: delivered, kind: 'agent', meta: { source: 'alina-dubbing-web-agent', from_id, ...(prio ? { prio: true } : {}) } });
      hooks?.emitAgentMessage?.({ id, from_id, to_id, text, at: Date.now() });
      // T-SLEEP-1: the recipient sleeps — the message is kept and handed over at wake-up.
      if (queued?.status === 'held' || queued?.status === 'dropped') return { id, from_id, to_id, status: queued.status, note: HELD_REASON };
      return { id, from_id, to_id, status: 'accepted' };
    }
    // A stable message ID makes retries safe even if OpenCode accepted the input before a timeout.
    let admitted;
    try {
      admitted = await api('post', `/api/session/${to_id}/synthetic`, { id, text: delivered, description: 'Сообщение от веб-агента', metadata: { source: 'alina-dubbing-web-agent', from_id }, delivery: 'steer', resume: true });
    } catch (error) {
      try {
        const inbox = await api('get', `/api/session/${to_id}/inbox`);
        admitted = inbox.find(item => item.id === id);
      } catch { /* The item may already have moved from inbox to history. */ }
      if (!admitted) {
        try { admitted = await api('get', `/api/session/${to_id}/message/${id}`); } catch { throw error; }
      }
    }
    if (!matches(admitted)) { const error = new Error('Идентификатор отправки уже занят другим сообщением.'); error.status = 409; throw error; }
    hooks?.emitAgentMessage?.({ id, from_id, to_id, text, at: Date.now() });
    return { id, from_id, to_id, status: 'accepted' };
  }

  function webAgent(id) {
    if (typeof id !== 'string' || !/^ses[a-zA-Z0-9_-]+$/.test(id)) { const error = new Error('Веб-агент не найден.'); error.status = 404; throw error; }
    if (id === sessionId) return { id: sessionId, title: mainName };
    // Addressing for agent messages (send_message and list_agents use this one rule): the main agent, agents
    // created by the panel (app_managed) and registered agents explicitly marked `addressable: true` in the
    // registry. Discovered sessions stay unreachable. Folder operations check isAppManagedDir separately.
    const entry = sessions.find(item => item.id === id && (item.app_managed === true || item.addressable === true) && ['agent', 'subagent'].includes(kindOf(item)));
    if (entry) return entry;
    const error = new Error('Веб-агент не найден.'); error.status = 404; throw error;
  }
  async function isAppManagedDir(entry) {
    try {
      const dir = entry?.directory;
      if (!entry?.app_managed || typeof dir !== 'string' || !path.isAbsolute(dir) || path.normalize(dir) !== dir) return false;
      const root = entry.root;
      if (typeof root !== 'string' || !path.isAbsolute(root) || path.normalize(root) !== root) return false;
      if (root !== '/opt/noa' && !root.startsWith('/opt/noa/')) return false;
      const base = path.join(root, WEB_AGENT_DIR) + path.sep;
      if (!dir.startsWith(base)) return false;
      if (!/^agent-[a-z0-9-]+$/.test(path.basename(dir))) return false;
      if (dir === root || dir === path.join(root, WEB_AGENT_DIR)) return false;
      if ((await lstat(dir)).isSymbolicLink()) return false;
      const marker = JSON.parse(await readFile(path.join(dir, '.alina-web-agent.json'), 'utf8'));
      return marker?.id === entry.id;
    } catch { return false; }
  }
  async function updateAgentIdentity(entry, title) {
    if (!(await isAppManagedDir(entry))) return;
    const file = path.join(entry.directory, 'AGENTS.md');
    let previous;
    try { previous = await readFile(file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    // Preserve any instructions written by the user in this agent's folder.
    if (previous !== undefined && !previous.startsWith(IDENTITY_MARKER)) return false;
    const instructions = typeof entry.instructions === 'string' && entry.instructions.trim() ? `\n## Инструкции пользователя для этого агента\n\n${entry.instructions.trim()}\n` : '';
    const content = `${IDENTITY_MARKER}\n# Личность отдельного веб-агента\n\nТвоё имя: ${JSON.stringify(title)}. Представляйся этим именем. Имя «координатор» в инструкциях родительской папки относится только к главному агенту; остальные правила родительской папки продолжают действовать.\n${instructions}`;
    if (previous === undefined) { await writeFile(file, content, { mode: 0o600, flag: 'wx' }); return true; }
    const temporary = file + '.' + randomUUID() + '.tmp';
    await writeFile(temporary, content, { mode: 0o600 }); await rename(temporary, file);
    return true;
  }
  async function identityManaged(entry) {
    if (!(await isAppManagedDir(entry))) return false;
    try { return (await readFile(path.join(entry.directory, 'AGENTS.md'), 'utf8')).startsWith(IDENTITY_MARKER); }
    catch (error) { return error.code === 'ENOENT'; }
  }
  function openCodeBridge(id) {
    if (!bridges.has(id)) bridges.set(id, createOpenCodeChat({ sessionId: id, run }));
    return bridges.get(id);
  }
  const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
  // Claude Code tools per agent (flag file next to the registry). The working folder is the agent's own
  // OpenCode folder (inside /opt/noa), so both engines work on the same files; otherwise no tools.
  const toolsFlag = toolsFlagImpl ?? createToolsFlag({ file: file + '.claude-tools.json' });
  const folders = new Map();
  async function agentFolder(id) {
    if (folders.has(id)) return folders.get(id);
    let dir = null;
    try {
      const entry = id === sessionId ? null : sessions.find(item => item.id === id);
      if (entry?.app_managed && await isAppManagedDir(entry)) dir = entry.directory;
      else dir = (await api('get', `/api/session/${id}`))?.location?.directory ?? null;
    } catch { dir = null; }
    const valid = d => typeof d === 'string' && path.isAbsolute(d) && path.normalize(d) === d && (d === '/opt/noa' || d.startsWith('/opt/noa/'));
    if (!valid(dir)) dir = null;
    const cacheFile = file + '.folders.json';
    if (dir) {
      folders.set(id, dir);
      // Remember the last known folder on disk: when the OpenCode API is down (serve stopped) the agent must not lose its tools.
      try { const c = JSON.parse(await readFile(cacheFile, 'utf8').catch(() => '{}')); if (c[id] !== dir) { c[id] = dir; await writeFile(cacheFile + '.tmp', JSON.stringify(c)); await rename(cacheFile + '.tmp', cacheFile); } } catch {}
      return dir;
    }
    // API unavailable: last known folder from the disk cache; the main agent falls back to /opt/noa. Not memoized, so the real folder returns with the API.
    try { const c = JSON.parse(await readFile(cacheFile, 'utf8')); if (valid(c[id])) return c[id]; } catch {}
    return id === sessionId ? '/opt/noa' : null;
  }
  async function toolsFor(id) {
    if (!toolsFlag.enabled(id)) return null;
    const directory = await agentFolder(id);
    if (!directory) return null;
    return { directory, rules: await folderRules(directory).catch(() => ''), autoApprove: () => toolsFlag.autoApprove() };
  }
  // Create runners for both engines
  const turnLostAt = new Map();
  // Turn-crash guard (владелец 19.11): a turn lost for good (Claude or OpenCode) is reported to the main agent (coordinator) once per agent per 30 min.
  const reportLost = ev => {
    if (!ev?.id || ev.id === sessionId || Date.now() - (turnLostAt.get(ev.id) || 0) < 30 * 60_000) return;
    turnLostAt.set(ev.id, Date.now());
    const title = settingsOf(ev.id)?.title || ev.id;
    return deliverAgentMessage({ from_id: 'sys_turn_guard', to_id: sessionId, request_id: randomUUID(), text: `Ход агента «${title}» (${ev.id}) потерян: ${ev.reason}. ${ev.text ? `Сообщение (${ev.kind === 'chat' ? 'от человека' : 'от агента'}): «${ev.text}». ` : ''}Автоповторы исчерпаны — разбуди агента или передай владельцу, если нужен он.` }, SYSTEM_SENDERS.sys_turn_guard).catch(() => {});
  };
  // Ada 24.11.2026 (координатор): a hung turn that is being retried is reported to the main agent at once (once per agent per 10 min); the main agent's own hang stays in the journal only.
  const turnStallAt = new Map();
  const reportStall = ev => {
    if (!ev?.id || ev.id === sessionId || Date.now() - (turnStallAt.get(ev.id) || 0) < 10 * 60_000) return;
    turnStallAt.set(ev.id, Date.now());
    const title = settingsOf(ev.id)?.title || ev.id;
    return deliverAgentMessage({ from_id: 'sys_turn_guard', to_id: sessionId, request_id: randomUUID(), text: `Ход агента «${title}» (${ev.id}) завис ${ev.no_output ? 'на старте (нет вывода)' : 'без вывода'}, ${Math.round(ev.since_start_s / 60)} мин с запуска; повтор ${ev.retry}/2 запущен автоматически. Ответа не требуется.` }, SYSTEM_SENDERS.sys_turn_guard).catch(() => {});
  };
  // #33 (координатор 25.11.2026): auto-heal of start hangs (all agents, the main one included) is reported to the main agent at each step.
  const mem = s => s ? `${(s.mem_mb / 1024).toFixed(2)} ГБ (high ${s.high_mb == null ? '—' : (s.high_mb / 1024).toFixed(1) + ' ГБ'}, PSI full ${s.psi_full10 ?? '—'})` : 'нет данных';
  const reportHeal = ev => {
    const title = ev?.id === sessionId ? mainName : settingsOf(ev?.id)?.title || ev?.id;
    const text = ev?.kind === 'heal'
      ? `Автолечение Claude: ${ev.streak} подряд зависаний на старте без вывода (последнее — «${title}»). Попытка ${ev.attempt}/${ev.attemptsMax}: память слайса агентов до ${mem(ev.before)}, после reclaim ${mem(ev.after)}${ev.error ? ` (reclaim: ${ev.error})` : ''}; ход повторится через ${Math.round(ev.delayMs / 1000)} с. Ответа не требуется.`
      : ev?.kind === 'gave_up'
        ? `Автолечение Claude не помогло: ${ev.attempts} попытки, зависания на старте продолжаются (${ev.streak} подряд, последнее — «${title}»), память слайса ${mem(ev.before)}. Нужно твоё решение: поднять MemoryHigh слайса noa-agents или рестарт.`
        : ev?.kind === 'recovered' ? `Автолечение Claude: старт снова работает («${title}» дал вывод) после ${ev.attempts} попыток; память слайса ${mem(ev.after)}. Ответа не требуется.` : '';
    if (!text) return;
    return deliverAgentMessage({ from_id: 'sys_turn_guard', to_id: sessionId, request_id: randomUUID(), text }, SYSTEM_SENDERS.sys_turn_guard).catch(() => {});
  };
  const claudeRunner = typeof claude.enqueue === 'function' ? claude : createClaudeRunner({
    dataDir: file + '.claude',
    // owner 20.10.2026: human priority is absolute — any session with a queued human message
    // bypasses the shared limit, not just the main agent.
    priority: () => true,
    onReply: ev => onReply?.({ ...ev, title: ev.id === sessionId ? mainName : settingsOf(ev.id)?.title || '' }),
    agentName: toId => list().find(item => item.id === toId)?.title || null,
    onTurnLost: reportLost,
    onTurnStall: reportStall,
    onHeal: reportHeal,
    // №2584: one notice per message to the sender (from sys_delivery, so it never triggers another notice).
    onUndelivered: ev => deliverAgentMessage({ from_id: 'sys_delivery', to_id: ev.from_id, request_id: randomUUID(),
      text: `Сообщение ${ev.messageId} для «${settingsOf(ev.id)?.title || ev.id}» (${ev.id}) не доставлено за 3 мин: у адресата в очереди ${ev.queued}, в ходе ${ev.slots.limited}/${ev.slots.max}${ev.slots.human ? ` + ${ev.slots.human} человек` : ''}. Оно доставится само; повторно не отправляй.` }, SYSTEM_SENDERS.sys_delivery).catch(() => {}),
    // координатор 28.12 (Генератор-3): background tasks died with the process; one reminder per task, its own turn arms none.
    onBackgroundLost: ev => deliverAgentMessage({ from_id: 'sys_background', to_id: ev.id, request_id: randomUUID(),
      text: `[ФОН] Ход закрыт в ${new Date(ev.endedAt).toISOString().slice(11, 16)}Z, фоновая задача ${ev.tasks.join(', ')} оборвана вместе с процессом (run_in_background живёт только до конца хода). Проверь результат сама (файл, лог, процесс) и доведи задачу; отложенное — через systemd-run.` }, SYSTEM_SENDERS.sys_background).catch(() => {}),
    ...claude,
    async agent(id) {
      const entry = settingsOf(id);
      if (entry?.engine !== 'claude') return null;
      const isMain = id === sessionId;
      return {
        title: isMain ? mainName : entry.title, isMain, instructions: entry.instructions || '', claudeSessionId: entry.claude_session_id,
        model: entry.claude_model,
        tools: await toolsFor(id),
        // Shared logical session: what this Claude session has not seen yet (both engines' messages),
        // acknowledged only after a successful turn. Legacy fallback (flag off or any error): the
        // earlier OpenCode history once, on the first turn, as before.
        async context({ first } = {}) {
          try {
            const journal = storeFor(id);
            if (journal.enabled && await syncShared(id)) {
              const delta = await journal.deltaFor(id, await journal.claudeKey(id, entry.claude_session_id));
              pendingClaudeAck.set(id, delta.ack);
              return delta.text;
            }
          } catch (error) { console.warn(JSON.stringify({ event: 'logical_session', engine: 'claude', status: 'fallback', error: String(error?.message || error).slice(0, 120) })); }
          if (!first) return '';
          const history = await openCodeBridge(id).history();
          return (history.messages || []).slice(-40).map(item => `${item.role === 'user' ? 'Пользователь' : 'Агент'}: ${item.text}`).join('\n');
        },
        async delivered() { const ack = pendingClaudeAck.get(id); pendingClaudeAck.delete(id); if (ack) await ack(); },
        // #24: oversized session rotated at a turn boundary — the new UUID becomes the agent's Claude session
        // (main agent: .main-settings, others: the sessions file); the new session gets the shared-history tail.
        async rotate(newId) {
          entry.claude_session_id = newId; pendingClaudeAck.delete(id); lastSynced.delete(id);
          if (!isMain) return save();
          await mkdir(path.dirname(mainSettingsFile), { recursive: true, mode: 0o700 });
          const temporary = mainSettingsFile + '.' + randomUUID() + '.tmp';
          await writeFile(temporary, JSON.stringify(mainSettings), { mode: 0o600 }); await rename(temporary, mainSettingsFile);
        },
        async lost() { pendingClaudeAck.delete(id); lastSynced.delete(id); const journal = storeFor(id); if (journal.enabled) await journal.claudeLost(id); },
      };
    },
  });

  const opencodeRunner = opencodeChat || null;

  // Unified runner interface that delegates to the appropriate engine-specific runner
  const runner = {
    isRunning: (id) => {
      const engine = engineOf(id);
      if (engine === 'claude') return claudeRunner.isRunning(id);
      if (engine === 'opencode') return opencodeRunner?.isRunning?.() ?? false;
      return false;
    },
    runningIds: () => {
      const claudeIds = claudeRunner.runningIds?.() ?? [];
      const opencodeIds = opencodeRunner?.runningIds?.() ?? [];
      return [...claudeIds, ...opencodeIds];
    },
    stop: async (id) => {
      const engine = engineOf(id);
      if (engine === 'claude') return claudeRunner.stop(id);
      // P0 28.12 (техник, «да» координатора): у каждой OpenCode-сессии свой мост; stop — штатный interrupt (409, если хода нет)
      if (engine === 'opencode') return (id === sessionId ? main : openCodeBridge(id)).stop();
      throw new Error('Unknown engine');
    },
    lastOutcome: async (id) => {
      const engine = engineOf(id);
      if (engine === 'claude') return claudeRunner.lastOutcome?.(id) ?? null;
      return null;
    },
    // Delegate Claude-specific methods while keeping the engine-aware methods above.
    history: claudeRunner.history,
    userTurn: claudeRunner.userTurn,
    tokenValid: claudeRunner.tokenValid,
    shutdown: (graceMs) => claudeRunner.shutdown?.(graceMs),
    permissions: claudeRunner.permissions,
    setEvents: claudeRunner.setEvents,
    binary: claudeRunner.binary,
    configDir: claudeRunner.configDir,
    enqueue: claudeRunner.enqueue,
    known: claudeRunner.known,
    busy: claudeRunner.busy,
    account: claudeRunner.account,
    resume: claudeRunner.resume,
    forget: claudeRunner.forget,
    prompt: claudeRunner.prompt,
    reply: claudeRunner.reply,
    requestPermission: claudeRunner.requestPermission,
    permissionResult: claudeRunner.permissionResult,
    replyPermission: claudeRunner.replyPermission,
    maxConcurrent: claudeRunner.maxConcurrent,
  };
  // ---- shared logical session (OpenCode ses… + Claude UUID stay; one journal per agent) ----
  const shared = sharedImpl ?? createSharedSessions({ root: path.join(path.dirname(file), 'logical-sessions') });
  const pendingClaudeAck = new Map();
  // Phase 2: agents migrated one by one (registry flag) read and write their unified journal, which
  // holds their whole imported history; every other agent keeps the previous behaviour exactly.
  const registry = registryImpl ?? createMigrationRegistry({ root: path.join(path.dirname(file), 'logical-unified') });
  const unifiedShared = unifiedImpl ?? createSharedSessions({ root: registry.root });
  const UNIFIED_VIEW_LIMIT = 400;
  // Live chat window (P0 10.12): newest Claude messages read and journal entries shown; older pages use the full path.
  const LIVE_TAIL = 3000, LIVE_VIEW_LIMIT = 1500;
  // 13.12 (техник, координатор Б/В): `tail: N` — окно клиента (server.mjs: не меньше 300) вместо 1500; нативные списки режутся
  // до хвоста LIVE_NATIVE×N. Срез держится, пока исходный массив тот же, — отпечаток listPrint берётся из кеша.
  const LIVE_NATIVE = 2, LIVE_SPARE = 20, LIVE_TAIL_MAX = 48000;
  const tails = new WeakMap(), clTails = new Map();
  const tailOf = (list, n) => {
    if (!Array.isArray(list) || list.length <= n) return list;
    const hit = tails.get(list);
    if (hit?.n === n && hit.length === list.length) return hit.slice;
    const slice = list.slice(-n); tails.set(list, { n, length: list.length, slice });
    return slice;
  };
  const journalMode = new Map();
  const isUnified = id => { try { return registry.unified(id); } catch { return false; } };
  const isFrozen = id => { try { return registry.frozen(id); } catch { return false; } };
  function storeFor(id) {
    const mode = isUnified(id) ? 'unified' : 'legacy';
    // The importer (another process) writes the unified journal only while the agent is not "enabled":
    // on every switch drop cached state, so this process re-reads the files.
    if (journalMode.has(id) && journalMode.get(id) !== mode) { unifiedShared.store.invalidate(id); shared.store?.invalidate?.(id); }
    journalMode.set(id, mode);
    return mode === 'unified' ? unifiedShared : shared;
  }
  const twoSided = id => isUnified(id) || Boolean(settingsOf(id)?.claude_session_id);
  // Write freeze while the importer copies this agent's history (fail-closed check after the copy).
  const frozenCheck = id => { if (isFrozen(id)) fail(409, 'Идёт перенос истории этого агента в единую сессию. Повторите через минуту — сообщение с тем же идентификатором не продублируется.'); };
  // Only agents that have a Claude session (or a unified journal) keep two engines in step.
  const sharedEligible = id => Boolean(settingsOf(id)?.claude_session_id) || isUnified(id);
  // A: what the last successful sync saw per agent; the same native lists -> nothing new to import.
  const lastSynced = new Map();
  async function syncShared(id, preloaded = null) {
    const entry = settingsOf(id);
    if (!entry?.claude_session_id && !isUnified(id)) return false;
    const journal = storeFor(id);
    const [ocHistory, clHistory] = preloaded ? [preloaded.opencode, preloaded.claude || { messages: [] }] : await Promise.all([
      openCodeBridge(id).history().catch(() => ({ messages: [] })),
      Promise.resolve(runner.known?.(id)).then(known => (known ? runner.history(id) : { messages: [] })).catch(() => ({ messages: [] })),
    ]);
    const claudeMessages = entry?.claude_session_id ? clHistory.messages || [] : [];
    const seen = { oc: listPrint(ocHistory.messages || []), cl: listPrint(claudeMessages), claude: entry?.claude_session_id || null, mode: journalMode.get(id) };
    const last = lastSynced.get(id);
    if (last && last.oc === seen.oc && last.cl === seen.cl && last.claude === seen.claude && last.mode === seen.mode) return true;
    // The Claude session "started" (and got the old first-turn context) only once it has answered:
    // the start is the user message before its first reply. A queued/running first message is not.
    const firstReply = claudeMessages.findIndex(m => m.role === 'assistant');
    const startedAt = firstReply < 0 ? null : Number((claudeMessages[firstReply - 1] || claudeMessages[firstReply]).created);
    await journal.sync(id, { opencode: ocHistory.messages || [], claude: claudeMessages, claudeSessionId: entry?.claude_session_id || null, claudeStartedAt: Number.isFinite(startedAt) ? startedAt : null });
    lastSynced.set(id, seen);
    return true;
  }
  // B: the history view does not wait for the journal write. One background sync per agent at a time,
  // with the newest lists; until it lands, not-yet-journaled messages are shown from the native lists
  // (journal.history `rest`, time order). A sync lost to a kill is redone from the native histories
  // (idempotent by event_id); a normal stop waits for it (onShutdown).
  const SYNC_DEBOUNCE_MS = 100;
  const backgroundSync = new Map();
  function syncLater(id, preloaded) {
    let slot = backgroundSync.get(id);
    if (!slot) backgroundSync.set(id, slot = { next: null, running: null });
    slot.next = preloaded;
    slot.running ||= (async () => {
      await new Promise(resolve => setTimeout(resolve, SYNC_DEBOUNCE_MS));
      while (slot.next) {
        const lists = slot.next; slot.next = null;
        try { await syncShared(id, lists); } catch (error) { console.warn(JSON.stringify({ event: 'logical_history', status: 'sync_failed', error: String(error?.message || error).slice(0, 120) })); }
      }
      // No await between the empty check and the reset: a newer request either was drained or starts a new slot.
      slot.running = null;
      if (backgroundSync.get(id) === slot) backgroundSync.delete(id);
    })();
    return slot.running;
  }
  const flushShared = async (id = null) => {
    while (true) {
      const pending = (id ? [backgroundSync.get(id)] : [...backgroundSync.values()]).map(slot => slot?.running).filter(Boolean);
      if (!pending.length) return;
      await Promise.all(pending);
    }
  };
  onShutdown(() => flushShared());
  // G3: the visible history of a two-engine agent comes from its journal (LOGICAL_HISTORY=off or any
  // error -> the previous merge by `created`).
  const logicalHistory = process.env.LOGICAL_HISTORY !== 'off';
  async function unifiedMessages(id, opencode, claude, { limit = Infinity, natives = 0 } = {}) {
    const journal = storeFor(id);
    if (!logicalHistory || !journal.enabled) return null;
    try {
      let oc = opencode || { messages: [] }, cl = claude || { messages: [] };
      if (!sharedEligible(id)) return null;
      // Live window: view and background sync see only the native tails (already journaled older messages are rendered from the journal).
      const ocCut = natives > 0 && (oc.messages || []).length > natives;
      if (ocCut) oc = { ...oc, messages: tailOf(oc.messages, natives) };
      // A cold "loading" answer (OpenCode not read yet) is no evidence for the journal: view only.
      // A partial Claude list (live tail) or a cut OpenCode list is no first import: an empty journal waits for a full read.
      if (!oc.loading && !((cl.partial || ocCut) && !(await journal.store.load(id)).events.length)) syncLater(id, { opencode: oc, claude: cl });
      // Cap the rendered view at UNIFIED_VIEW_LIMIT for every two-engine agent, not only migrated (unified) ones:
      // a legacy agent (claude engine + opencode binding, not yet in the unified registry) otherwise merges its
      // ENTIRE journal (~1500 opencode msgs) on every poll. The journal on disk stays whole; older messages are
      // still delivered to the engine as <shared-history> via deltaFor — only the UI/merge window is windowed.
      const viewLimit = Math.min(limit, UNIFIED_VIEW_LIMIT);
      return await journal.history(id, { opencode: oc.messages || [], claude: cl.messages || [], ...(viewLimit < Infinity ? { limit: viewLimit } : {}) });
    } catch (error) {
      console.warn(JSON.stringify({ event: 'logical_history', status: 'fallback', error: String(error?.message || error).slice(0, 120) }));
      return null;
    }
  }
  // Cold start: a big journal (tens of MB) takes seconds to parse, so read them in the background,
  // main chat first; the first history request then hits the store cache.
  if (logicalHistory && process.env.LOGICAL_PREWARM !== 'off') setTimeout(async () => {
    for (const id of new Set([sessionId, ...sessions.map(item => item.id)])) {
      try { if (twoSided(id) && storeFor(id).enabled) await storeFor(id).store.load(id); } catch {}
      // Main chat: also its OpenCode message lists, so the first request serves them from the cache.
      if (id === sessionId) await openCodeBridge(id).history().catch(() => {});
      await new Promise(resolve => setImmediate(resolve));
    }
  }, 1500).unref?.();
  // Before an OpenCode turn: Claude-era messages it has not seen, as one durable synthetic input that
  // does not start a turn (resume:false). Same seqs+text -> same ID, so a retry is not duplicated.
  async function deliverSharedToOpenCode(id) {
    const journal = storeFor(id);
    if (!journal.enabled) return;
    try {
      if (!await syncShared(id)) return;
      const delta = await journal.deltaFor(id, ocKey(id));
      if (!delta.text) return;
      await api('post', `/api/session/${id}/synthetic`, { id: contextMessageId(id, delta.seqs, delta.text), text: delta.text, description: 'Общая история агента', metadata: { source: 'logical-session' }, resume: false });
      await delta.ack();
    } catch (error) { console.warn(JSON.stringify({ event: 'logical_session', engine: 'opencode', status: 'fallback', error: String(error?.message || error).slice(0, 120) })); }
  }
  async function hasTasks(id) {
    // A session counts as an agent when it ran tools/shell/skills or synthetic input.
    try {
      const { stdout } = await run('opencode', ['api', 'get', `/api/session/${id}/message?limit=10&order=desc`], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
      const items = JSON.parse(stdout).data ?? [];
      return items.some(item => ['synthetic', 'shell', 'skill'].includes(item.type) ||
        (item.type === 'assistant' && (item.content ?? []).some(part => part.type !== 'text')));
    } catch { return false; }
  }
  let refreshing, refreshedAt = 0;
  let activityCache, activityInflight;
  let statusesCache, statusesInflight;
  // Stale-while-revalidate TTL for agentStatuses()/activity(): long enough that a request landing
  // after any realistic pause still gets served from cache instantly, while a background refresh
  // keeps the next read close to current (dефект #97 — 1000ms TTL recomputed on every gap > 1s).
  const ACTIVITY_TTL_MS = 12_000;
  // SWR for activity(): once warm, a request gets the last known value instantly and a background
  // refresh starts without blocking it (дефект #97 — the old 1000ms TTL recomputed on every gap > 1s,
  // and each recompute paid for /api/session/active + a /proc scan via agent-processes.mjs).
  // Model health for the status dot (ok | busy | degraded | down), derived from the agent's recent OpenCode
  // assistant messages (finish:'error', e.g. provider.quota / 429). Cached per agent, refreshed in the
  // background so activity() never waits on it; unknown (no entry) means "no data", the client then shows the old dot.
  const HEALTH_TTL_MS = 60_000, HEALTH_WINDOW_MS = 6 * 3600_000;
  const healthCache = new Map();
  let healthInflight;
  function modelHealth(messages, now = Date.now()) {
    const assistants = (Array.isArray(messages) ? messages : []).filter(item => item?.type === 'assistant' && item.time?.completed)
      .sort((x, y) => (y.time.created || 0) - (x.time.created || 0)).slice(0, 3)
      .filter(item => now - (item.time.completed || 0) <= HEALTH_WINDOW_MS);
    if (!assistants.length) return 'ok';
    const failed = assistants.map(item => item.finish === 'error' || Boolean(item.error));
    if (failed[0]) return 'down';
    return failed.some(Boolean) ? 'degraded' : 'ok';
  }
  // Load limits: only running OpenCode agents are polled, at most once per HEALTH_TTL_MS per agent,
  // at most HEALTH_CONCURRENCY requests at a time, one pass at a time. An API error = "no data" (old dot), never red.
  const HEALTH_CONCURRENCY = 2;
  async function healthRefresh(ids) {
    if (healthInflight) return healthInflight;
    healthInflight = (async () => {
      const queue = ids.filter(id => engineOf(id) !== 'claude' && !((healthCache.get(id)?.until || 0) > Date.now()));
      const worker = async () => {
        while (queue.length) {
          const id = queue.shift();
          try {
            const messages = await api('get', `/api/session/${encodeURIComponent(id)}/message?limit=8`);
            healthCache.set(id, { until: Date.now() + HEALTH_TTL_MS, at: Date.now(), value: modelHealth(messages) });
          } catch { healthCache.set(id, { until: Date.now() + HEALTH_TTL_MS, at: Date.now(), value: undefined }); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(HEALTH_CONCURRENCY, queue.length) }, worker));
    })().finally(() => { healthInflight = undefined; });
    return healthInflight;
  }
  function healthOf(id, running) {
    const entry = healthCache.get(id);
    // Idle agents keep their last measured value for up to HEALTH_WINDOW_MS (it is refreshed whenever they run).
    const base = entry && Date.now() - entry.at <= HEALTH_WINDOW_MS ? entry.value : undefined;
    if (!base) return undefined;
    if (running) return base === 'ok' ? 'busy' : 'degraded';
    return base;
  }
  async function activityRefresh() {
    if (!activityInflight) activityInflight = (async () => {
      const t0 = Date.now();
      const active = await api('get', '/api/session/active');
      const tApi = Date.now();
      const running = new Set([...Object.entries(active || {}).filter(([, value]) => value?.type === 'running').map(([id]) => id), ...runner.runningIds()]);
      const turns = new Set(running);   // техник 30.12 (Б5): ходы веба — всё, что добавят processes сверх них, помечается «фон»
      // Agents' own executors (Claude Code `claude -p --resume`, pipelines from the agent's folder): see agent-processes.mjs.
      if (processes) for (const id of await Promise.resolve(processes(sessions.map(item => ({ id: item.id, directory: item.directory, claude_session_id: item.claude_session_id, engine: engineOf(item.id) })).concat([{ id: sessionId, engine: engineOf(sessionId) }]))).catch(() => [])) running.add(id);
      const tProcesses = Date.now();
      const value = { activities: Object.fromEntries(list().filter(item => item.kind === 'agent' || item.kind === 'subagent').map(item => [item.id, running.has(item.id)])) };
      // №2584: Claude limit as the runner counts it ({max, limited, human}); activities also hold OpenCode/process runs.
      if (typeof claudeRunner.slots === 'function') value.slots = claudeRunner.slots();
      // Additive field: ids without data are omitted; old clients ignore it.
      value.deep_sleep = deepSleepList().filter(id => id in value.activities);
      value.background = [...running].filter(id => !turns.has(id) && id in value.activities);   // Б5: «в ходе» только фоновыми скриптами агента, слот claude не занят
      if (sleepController) value.sleep = Object.fromEntries(Object.entries(sleepController.status()).filter(([id]) => id in value.activities));   // T-SLEEP-1: значок 🌙   // T-DEEPSLEEP-1: значок «глубокий сон» на карте и в шторке
      value.health = Object.fromEntries(Object.keys(value.activities).map(id => [id, healthOf(id, value.activities[id])]).filter(([, state]) => state));
      healthRefresh(Object.keys(value.activities).filter(id => value.activities[id])).catch(() => {});
      console.warn(JSON.stringify({ event: 'chat_sessions_timing', fn: 'activity', ms_api: tApi - t0, ms_processes: tProcesses - tApi, ms_total: Date.now() - t0 }));
      activityCache = { until: Date.now() + ACTIVITY_TTL_MS, value };
      return value;
    })().finally(() => { activityInflight = undefined; });
    return activityInflight;
  }
  async function activityGet() {
    // One call for all agents; never expose raw OpenCode data to the browser.
    if (activityCache) {
      if (activityCache.until <= Date.now() && !activityInflight) activityRefresh().catch(() => {});
      return activityCache.value;
    }
    return activityRefresh();
  }
  async function statusesRefresh() {
    if (!statusesInflight) statusesInflight = (async () => {
      const t0 = Date.now();
      const { activities } = await activityGet();
      // Pooled, not fully parallel and not sequential: a cold Claude agent with a large unread
      // transcript shouldn't stall every other agent's status behind it (slow FAB/roster open
      // right after a restart), but an unbounded Promise.all over every agent at once spikes
      // CPU/memory under load (concurrent JSON.parse of many multi-MB transcripts).
      const pending = Object.entries(activities);
      const entries = new Array(pending.length);
      let cursor = 0;
      const worker = async () => {
        while (cursor < pending.length) {
          const index = cursor++;
          const [id, running] = pending[index];
          let status = running ? 'running' : 'idle';
          if (!running && engineOf(id) === 'claude') {
            const outcome = await Promise.resolve(runner.lastOutcome?.(id)).catch(() => null);
            if (outcome === 'failed') status = 'error'; else if (outcome === 'interrupted') status = 'interrupted';
          }
          entries[index] = [id, status];
        }
      };
      await Promise.all(Array.from({ length: Math.min(5, pending.length) }, worker));
      const value = Object.fromEntries(entries);
      console.warn(JSON.stringify({ event: 'chat_sessions_timing', fn: 'agentStatuses', ms_total: Date.now() - t0, agents: pending.length }));
      statusesCache = { until: Date.now() + ACTIVITY_TTL_MS, value };
      return value;
    })().finally(() => { statusesInflight = undefined; });
    return statusesInflight;
  }
  async function statusesGet() {
    if (statusesCache) {
      if (statusesCache.until <= Date.now() && !statusesInflight) statusesRefresh().catch(() => {});
      return statusesCache.value;
    }
    return statusesRefresh();
  }
  async function refresh() {
    if (refreshing) return refreshing;
    if (Date.now() - refreshedAt < 10_000) return;
    refreshing = (async () => {
      const found = []; let cursor; const cursors = new Set();
      do {
        const route = '/api/session?limit=100&order=desc' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
        const { stdout } = await run('opencode', ['api', 'get', route], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
        const page = JSON.parse(stdout);
        if (!Array.isArray(page.data)) throw new Error('Invalid sessions response');
        for (const item of page.data) {
          if (item.id !== sessionId && /^ses/.test(item.id) && item.time?.created >= since) {
            found.push({ id: item.id, title: item.title || 'Новый чат', ...(item.parentID ? { parent_id: item.parentID } : {}) });
          }
        }
        cursor = page.cursor?.next;
        if (cursor && cursors.has(cursor)) throw new Error('Repeated sessions cursor');
        if (cursor) cursors.add(cursor);
      } while (cursor);
      let changed = false;
      for (const item of found) {
        const existing = sessions.find(session => session.id === item.id);
        if (!existing) { sessions.push(item); changed = true; }
        else if (existing.title !== item.title || existing.parent_id !== item.parent_id) { Object.assign(existing, { title: item.title, parent_id: item.parent_id }); changed = true; }
      }
      // Chats are every session without tasks; structural agents first, then message history once.
      // Agents without parent_id are main agents (isAgentMain), with parent_id are subagents.
      for (const item of sessions) {
        if (item.kind) continue;
        if (item.parent_id) { item.kind = 'subagent'; changed = true; continue; }
        if (sessions.some(other => other.parent_id === item.id)) { item.kind = 'agent'; item.isAgentMain = true; changed = true; continue; }
        item.kind = (await hasTasks(item.id)) ? 'agent' : 'chat'; changed = true;
      }
      // Propagate isAgentMain to existing agents without parent_id
      for (const item of sessions) {
        if (item.kind === 'agent' && !item.parent_id && !item.isAgentMain) { item.isAgentMain = true; changed = true; }
        if (item.kind === 'agent' && item.parent_id) { item.kind = 'subagent'; changed = true; }
      }
      if (changed) await save();
      refreshedAt = Date.now();
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }
  // Our authorized Anthropic subscription (Claude Code CLI, claude.ai login on this server) as an entry
  // of the chat model list: choosing it switches the agent's engine to Claude Code, choosing any
  // OpenCode/OpenAI model switches back with that model. Same agent, same IDs, same history paths.
  // Listed only while `claude auth status` reports a login (fail-closed); never for plain chats.
  const ANTHROPIC = { id: 'claude-code', providerID: 'anthropic' };
  const isAnthropic = model => model?.providerID === ANTHROPIC.providerID;
  const anthropicReady = async () => { try { const account = await runner.account(); return account.installed !== false && account.connected === true; } catch { return false; } };
  const withModels = new WeakMap();
  function modelSwitching(id, bridge) {
    if (!settingsOf(id)) return bridge;
    if (!withModels.has(bridge)) withModels.set(bridge, { ...bridge,
      async models() {
        const claude = engineOf(id) === 'claude';
        const [own, ready] = await Promise.all([openCodeBridge(id).models().catch(error => (claude ? { models: [], current: null } : Promise.reject(error))), anthropicReady()]);
        // With tools (Read) Claude reads attached images and text files; without tools — text only.
        const input = (await toolsFor(id).catch(() => null)) ? ['text', 'image'] : ['text'];
        const models = [...(own.models || []), ...(ready || claude ? [{ ...ANTHROPIC, name: 'Claude Code · подписка Anthropic (вход claude.ai на сервере)', input, output: ['text'], variants: [], ...(ready ? {} : { unavailable: true }) }] : [])];
        return { models, current: claude ? { ...ANTHROPIC } : own.current, ...(claude ? { engine: 'claude', opencode_current: own.current } : {}) };
      },
      async switchModel(model) {
        if (isAnthropic(model)) {
          if (model.id !== ANTHROPIC.id || model.variant !== undefined) fail(400, 'Эта модель или вариант недоступны.');
          if (engineOf(id) !== 'claude') await chats.updateSettings(id, { engine: 'claude' });
        } else if (engineOf(id) === 'claude') {
          // Validate the OpenCode model first; the engine switch happens only with a valid model.
          await chats.updateSettings(id, { engine: 'opencode', model });
        } else return bridge.switchModel(model).then(() => this.models());
        return this.models();
      },
    });
    return withModels.get(bridge);
  }
  // T-SLEEP-1 (владелец 20.11): сон агента — отдельная сессия Claude сжимает память; входящие во сне копятся (lib/sleep.mjs).
  const sleepState = sleepOptions === false ? null : createSleepState({ dir: sleepOptions.dir, mainId: sessionId });
  const sleepController = sleepState && createSleepController({
    state: sleepState,
    spawnCli: (args, options) => { if (!claudeRunner.spawnCli) throw Object.assign(new Error('Claude Code недоступен.'), { status: 503 }); return claudeRunner.spawnCli(args, options); },
    deliver: (id, text) => runner.enqueue(id, { messageId: `msg_sleep_${randomUUID().replaceAll('-', '')}`, text, kind: 'agent', meta: { source: 'sleep', from_id: 'sys_sleep', sleep_bypass: true } }),
    profile: async id => {
      const entry = settingsOf(id);
      if (!entry) return null;
      if (runner.isRunning(id)) throw Object.assign(new Error('Агент сейчас выполняет ход — уложить можно после его окончания.'), { status: 409 });
      return { title: list().find(item => item.id === id)?.title || id, engine: engineOf(id), directory: entry.directory, claudeSessionId: entry.claude_session_id, isMain: id === sessionId };
    },
    ...(sleepOptions.agentsFile ? { agentsFile: sleepOptions.agentsFile } : {}),
    ...(sleepOptions.statusRoot ? { statusRoot: sleepOptions.statusRoot } : {}),
  });
  claudeRunner.setSleepHook?.(sleepState && ((id, item) => {
    const decision = sleepState.gate(id, item);
    if (!decision?.wake) return decision;
    sleepController.wake(id, decision.wake === 'human' ? 'написал человек' : 'срочное от главного агента').catch(error => console.warn(JSON.stringify({ event: 'sleep_wake_error', id, error: error.message })));
    return null;
  }));
  // A sleep cut short by a web restart is rolled back (server.mjs passes sleep.recover; tests never do).
  if (sleepController && sleepOptions.recover) setTimeout(() => sleepController.recover().catch(() => {}), 5000).unref?.();
  const chats = {
    mainId: sessionId,
    sleep: sleepController,
    flushShared,
    list,
    refresh,
    mainTitle,
    renameMain,
    suggestAgentName,
    knownZones,
    async renameAgent(id, title) {
      const clean = checkTitle(title);
      const entry = sessions.find(item => item.id === id && ['agent', 'subagent'].includes(kindOf(item)));
      if (!entry) { const error = new Error('Агент не найден.'); error.status = 404; throw error; }
      await updateAgentIdentity(entry, clean);
      await api('patch', `/api/session/${id}`, { title: clean });
      const result = await api('get', `/api/session/${id}`);
      if (result?.id !== id || result.title !== clean) throw new Error('OpenCode не подтвердил новое имя агента.');
      entry.title = clean;
      await save();
      refreshedAt = 0;
      return { sessions: list(), session: list().find(item => item.id === id) };
    },
    async assignName(id, message) {
      const name = assignedName(message);
      if (!name || id === sessionId) return null;
      const entry = sessions.find(item => item.id === id && ['agent', 'subagent'].includes(kindOf(item)));
      if (!entry || entry.title === name) return null;
      return this.renameAgent(id, name);
    },
    async setIcon(id, iconId) {
      if (!/^[a-f0-9-]{36}$/.test(iconId)) { const error = new Error('Некорректная иконка.'); error.status = 400; throw error; }
      if (id === sessionId) {
        await mkdir(path.dirname(mainIconFile), { recursive: true, mode: 0o700 });
        const temporary = mainIconFile + '.' + randomUUID() + '.tmp';
        await writeFile(temporary, iconId, { mode: 0o600 }); await rename(temporary, mainIconFile);
        mainIconId = iconId;
      } else {
        const agent = sessions.find(item => item.id === id && ['agent', 'subagent'].includes(kindOf(item)));
        if (!agent) { const error = new Error('Агент не найден.'); error.status = 404; throw error; }
        agent.icon_id = iconId; await save();
      }
      return { sessions: list(), icon_id: iconId };
    },
    // Stored avatar (chat-file UUID) of a session, so a push can carry the sender's icon. null when none.
    iconOf(id = sessionId) {
      if (id === sessionId) return mainIconId || null;
      const agent = sessions.find(item => item.id === id && ['agent', 'subagent'].includes(kindOf(item)));
      return agent?.icon_id || null;
    },
    resolve(id = sessionId) {
      // Only registered web chats or sessions discovered after web deployment.
      if (id !== sessionId && !sessions.some(item => item.id === id)) { const error = new Error('Чат не найден.'); error.status = 404; throw error; }
      if (engineOf(id) === 'claude') {
        if (!claudeBridges.has(id)) {
          const bridge = createClaudeChat({ sessionId: id, runner, openCode: openCodeBridge(id), tools: async () => Boolean(await toolsFor(id)) });
          claudeBridges.set(id, { ...bridge, async send(input) { frozenCheck(id); return bridge.send(input); }, async history(opts = {}) {
            // Per-source timings ride along as a non-enumerable field for the [slow-msg] log line.
            const started = Date.now(), took = {};
            const timed = (name, promise) => promise.finally(() => { took[name] = Date.now() - started; });
            const stamp = result => Object.defineProperty(result, 'timing', { value: Object.entries(took).map(([k, v]) => `${k}=${v}`).join(' '), enumerable: false, configurable: true, writable: true });
            // Without a logical journal the bridge view is the answer: skip the extra OpenCode/Claude reads.
            let journalOn = false;
            try { journalOn = Boolean(logicalHistory && storeFor(id).enabled && sharedEligible(id)); } catch {}
            if (!journalOn) return stamp(await timed('view', bridge.history()));
            // tail: true — прежнее окно 1500; tail: N — окно N, нативные хвосты LIVE_NATIVE×N.
            const view = !opts.tail ? 0 : typeof opts.tail === 'number' ? opts.tail : LIVE_VIEW_LIMIT, native = view === LIVE_VIEW_LIMIT ? LIVE_TAIL : view * LIVE_NATIVE;
            // Хвост Claude меряется записями транскрипта, а не сообщениями (у агента с инструментами их бывает >2 на
            // сообщение): если сообщений в хвосте не хватает на окно, хвост этой сессии удваивается и запоминается.
            const claudeTail = async () => {
              if (!view || view === LIVE_VIEW_LIMIT) return runner.history(id, view ? { tail: native } : {});
              let n = Math.max(native, clTails.get(id) || 0), cl = await runner.history(id, { tail: n });
              while (cl?.partial && cl.messages.length <= view + LIVE_SPARE && n < LIVE_TAIL_MAX) { n *= 2; cl = await runner.history(id, { tail: n }); }
              if (n > native) clTails.set(id, n);
              return cl;
            };
            const [oc, cl] = await Promise.all([timed('oc', openCodeBridge(id).history({ fast: opts.fast }).catch(() => null)), timed('cl', claudeTail().catch(() => null))]);
            const unifiedAt = Date.now();
            const unified = oc && cl ? await unifiedMessages(id, oc, cl, view ? { limit: view, ...(typeof opts.tail === 'number' ? { natives: native } : {}) } : {}) : null;
            took.unified = Date.now() - unifiedAt;
            // Unified journal replaces the merged+sorted bridge view, so it is built only as a fallback.
            if (unified) return stamp({ connected: true, engine: 'claude', messages: unified, pending: cl.pending, permissions: cl.permissions || [], forms: [], activity: cl.activity, history_limited: Boolean(oc.history_limited) });
            return stamp(await timed('view', bridge.history()));
          } });
        }
        return modelSwitching(id, claudeBridges.get(id));
      }
      // Agents switched back from Claude keep showing their Claude transcript next to OpenCode.
      if (!twoSided(id) && !isFrozen(id)) return modelSwitching(id, openCodeBridge(id));
      if (!mergedBridges.has(id)) {
        const bridge = openCodeBridge(id);
        mergedBridges.set(id, { ...bridge, async send(input) { frozenCheck(id); await deliverSharedToOpenCode(id); return bridge.send(input); }, async history(opts = {}) {
          const [own, claudeHistory] = await Promise.all([bridge.history(opts), Promise.resolve(runner.known?.(id)).then(known => known ? runner.history(id) : null).catch(() => null)]);
          const unified = await unifiedMessages(id, own, claudeHistory);
          if (unified) return { ...own, messages: unified };
          if (!claudeHistory?.messages.length) return own;
          return { ...own, messages: [...own.messages, ...claudeHistory.messages].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id)) };
        } });
      }
      return modelSwitching(id, mergedBridges.get(id));
    },
    engineOf,
    claude: runner,
    // Room delivery/collection for recipients whose engine is Claude Code.
    roomClaude: { owns: id => engineOf(id) === 'claude', enqueue: (...args) => runner.enqueue(...args), prompt: (...args) => runner.prompt(...args), reply: (...args) => runner.reply(...args) },
    resumeClaude: () => runner.resume(),
    // The chat SSE bus: Claude turns stream into it like OpenCode does.
    attachEvents: bus => {
      runner.setEvents?.(bus);
      // OpenCode: the server keeps its own event subscription, so a provider failure is retried and reported even with no browser watching.
      bus?.setGaveUp?.((id, info) => { if (list().some(item => item.id === id)) return reportLost({ id, reason: `OpenCode: ${info?.reason || 'ошибка выполнения'}` }); });
      bus?.guard?.();
    },
    // Internal endpoints for the running turn's MCP server (token-checked by the server route).
    claudeTools: {
      tokenValid: (id, token) => Boolean(runner.tokenValid?.(id, token)),
      userTurn: id => Boolean(runner.userTurn?.(id)),
      requestPermission: (id, input) => runner.requestPermission(id, input),
      permissionResult: (id, permissionId) => runner.permissionResult(id, permissionId),
      // Only agents send_message can reach (main + registered managed agents, as the OpenCode plugin).
      agents: () => list().filter(item => (() => { try { webAgent(item.id); return true; } catch { return false; } })()).map(item => ({ id: item.id, name: item.title, kind: item.kind, engine: item.engine || 'opencode', ...(item.parent_id ? { parent_id: item.parent_id } : {}) })),
      // координатор 28.12 (s42): every MCP call has a fresh request_id, so a resend after a cut turn was a second message. The same
      // text (≥ 40 chars) from the same agent to the same agent within 30 min returns the first delivery instead.
      async message(from_id, { to_id, text, request_id }) {
        const key = `${from_id}\n${to_id}\n${text}`, now = Date.now();
        for (const [k, v] of sentRecently) if (now - v.at > SEND_DEDUP_MS || sentRecently.size > 500) sentRecently.delete(k); else break;
        const prev = text.length >= 40 ? sentRecently.get(key) : null;
        if (prev && now - prev.at <= SEND_DEDUP_MS) return { ...prev.result, duplicate: true, note: 'Такое же сообщение уже доставлено этому агенту — повтор не отправлен.' };
        const result = await chats.sendAgentMessage({ from_id, to_id, request_id, text });
        if (text.length >= 40 && result?.status === 'accepted') { sentRecently.delete(key); sentRecently.set(key, { at: now, result }); }
        return result;
      },
      enabled: id => toolsFlag.enabled(id),
    },
    async claudeStatus() {
      // Login state only (from `claude auth status`); no token or account secret is returned.
      const account = await runner.account();
      return { installed: account.installed !== false, connected: account.connected, ...(account.auth_method ? { auth_method: account.auth_method } : {}), running: runner.runningIds().length, max_concurrent: runner.maxConcurrent ?? 2 };
    },
    async stop(id) {
      if (id !== sessionId && !sessions.some(item => item.id === id)) fail(404, 'Чат не найден.');
      if (engineOf(id) !== 'opencode' && !runner.isRunning(id)) fail(409, 'Сейчас у этого агента нет активного запроса.');
      return runner.stop(id);
    },
    async settings(id, { models = true } = {}) {
      const entry = settingsOf(id);
      if (!entry) fail(404, 'Агент не найден.');
      const engine = engineOf(id);
      const isMain = id === sessionId;
      const instructions = typeof entry.instructions === 'string' ? entry.instructions : '';
      // Claude receives instructions directly; OpenCode only via this agent's marker-managed AGENTS.md.
      const opencodeInstructions = isMain ? 'main' : !(await isAppManagedDir(entry)) ? 'no_folder' : await identityManaged(entry) ? 'applied' : 'user_agents_md';
      const value = {
        session_id: id, title: isMain ? await mainTitle() : entry.title, main: isMain, engine, project: projectOf(id), instructions,
        ...(engine === 'claude' ? { claude_model: entry.claude_model || '' } : {}),
        instructions_applied: engine === 'claude' || opencodeInstructions === 'applied',
        opencode_instructions: opencodeInstructions,
        // Only readiness flags: the Claude session UUID and credentials never reach the browser.
        claude: { session_ready: Boolean(entry.claude_session_id), running: runner.isRunning(id), busy: Boolean(await Promise.resolve(runner.busy?.(id)).catch(() => false)), max_concurrent: runner.maxConcurrent ?? 2 },
      };
      if (models) {
        try { value.opencode = await openCodeBridge(id).models(); }
        catch { value.opencode_error = 'Не удалось загрузить модели OpenCode.'; }
      }
      return value;
    },
    async updateSettings(id, input) {
      const entry = settingsOf(id);
      if (!entry) fail(404, 'Агент не найден.');
      const isMain = id === sessionId;
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['title', 'instructions', 'engine', 'model', 'claude_model', 'project', 'project_main', 'extra_projects'].includes(key))) fail(400, 'Некорректные настройки агента.');
      if (input.project !== undefined && (typeof input.project !== 'string' || !/^[a-z0-9-]{1,40}$/.test(input.project))) fail(400, 'Проект: латиница, цифры, дефис, до 40 символов.');
      if (input.extra_projects !== undefined && (!Array.isArray(input.extra_projects) || input.extra_projects.length > 20 || input.extra_projects.some(p => typeof p !== 'string' || !/^[a-z0-9-]{1,40}$/.test(p)))) fail(400, 'Доп. отделы: массив до 20 идентификаторов (латиница, цифры, дефис).');
      const maxTitle = isMain ? 50 : 100;
      if (input.title !== undefined && (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > maxTitle)) fail(400, `Имя агента: от 1 до ${maxTitle} символов.`);
      if (input.instructions !== undefined && (typeof input.instructions !== 'string' || input.instructions.length > 8000)) fail(400, 'Инструкции: до 8000 символов.');
      if (input.engine !== undefined && !['opencode', 'claude'].includes(input.engine)) fail(400, 'Движок: Claude Code или OpenCode.');
      const model = input.model;
      if (model !== undefined && (!model || typeof model !== 'object' || Array.isArray(model) || typeof model.id !== 'string' || typeof model.providerID !== 'string' || !model.id || !model.providerID || model.id.length > 200 || model.providerID.length > 200 || (model.variant !== undefined && (typeof model.variant !== 'string' || model.variant.length > 200)) || Object.keys(model).some(key => !['id', 'providerID', 'variant'].includes(key)))) fail(400, 'Некорректная модель.');
      const current = engineOf(id);
      const engine = input.engine ?? current;
      if (input.claude_model !== undefined && (typeof input.claude_model !== 'string' || input.claude_model.length > 100 || !/^[A-Za-z0-9._:\/-]*$/.test(input.claude_model))) fail(400, 'Модель Claude: идентификатор до 100 символов (пустая строка — модель подписки по умолчанию).');
      if (input.claude_model && engine !== 'claude') fail(400, 'Модель Claude задаётся только при движке Claude Code.');
      if (model !== undefined && engine === 'claude') fail(400, 'Для Claude Code модель управляется подпиской Anthropic. Модель и вариант выбираются только для OpenCode.');
      if (engine !== current && await runner.busy(id)) fail(409, 'Сначала остановите или дождитесь ответа Claude Code этого агента.');
      if (engine === 'claude' && current !== 'claude') {
        const account = await runner.account();
        if (account.installed === false) fail(503, 'Claude Code не установлен на сервере.');
        if (account.connected === false) fail(409, 'Claude Code на сервере не авторизован. Выполните вход и повторите.');
      }
      // OpenCode keeps the model in this agent's own session; nothing global changes.
      if (model !== undefined) await openCodeBridge(id).switchModel(model);
      if (input.title !== undefined && input.title.trim() !== (isMain ? mainName : entry.title)) {
        if (isMain) await renameMain(input.title); else await this.renameAgent(id, input.title);
      }
      const target = settingsOf(id);
      if (input.project_main !== undefined && typeof input.project_main !== 'boolean') fail(400, 'project_main: true или false.');
      if (input.project_main !== undefined) { if (input.project_main) target.project_main = true; else delete target.project_main; }
      if (input.project !== undefined) { if (input.project === DEFAULT_PROJECT) delete target.project; else target.project = input.project; }
      if (input.extra_projects !== undefined) { const extra = [...new Set(input.extra_projects)].filter(p => p !== DEFAULT_PROJECT && p !== (target.project || DEFAULT_PROJECT)); if (extra.length) target.extra_projects = extra; else delete target.extra_projects; }
      const instructionsChanged = input.instructions !== undefined && input.instructions !== (target.instructions || '');
      if (instructionsChanged) target.instructions = input.instructions;
      if (input.claude_model !== undefined) { if (input.claude_model.trim()) target.claude_model = input.claude_model.trim(); else delete target.claude_model; }
      if (input.engine !== undefined) {
        if (engine === 'claude') target.engine = 'claude'; else delete target.engine;
        // One persistent Claude session per agent; switching back and forth keeps it.
        if (engine === 'claude' && !target.claude_session_id) target.claude_session_id = randomUUID();
        // Parity (#53): a switch to Claude must not lose tools. Make sure the agent has a tools-gate entry;
        // an existing entry (even an explicit "disabled" set by an operator) is never overridden. Switching
        // back to OpenCode leaves the gate untouched, so the next switch to Claude finds the same state.
        if (engine === 'claude' && current !== 'claude' && typeof toolsFlag.update === 'function' && !toolsFlag.read?.().agents?.[id]) {
          await toolsFlag.update(flag => { flag.version ??= 1; flag.enabled = true; flag.agents ??= {}; flag.agents[id] = { state: 'enabled', since: new Date().toISOString(), note: 'auto on engine switch to claude (#53)' }; return flag; });
        }
      }
      if (isMain) {
        await mkdir(path.dirname(mainSettingsFile), { recursive: true, mode: 0o700 });
        const temporary = mainSettingsFile + '.' + randomUUID() + '.tmp';
        await writeFile(temporary, JSON.stringify(mainSettings), { mode: 0o600 }); await rename(temporary, mainSettingsFile);
      } else {
        await save();
        if (instructionsChanged) await updateAgentIdentity(target, target.title);
      }
      return { sessions: list(), session: list().find(item => item.id === id), settings: await this.settings(id, { models: false }) };
    },
    async create(title) {
      const clean = checkTitle(title);
      checkLimit();
      const parent = await api('get', `/api/session/${sessionId}`);
      const id = 'ses_chat_' + randomUUID().replaceAll('-', '');
      const input = { id, title: clean, location: parent.location, model: newSessionModel(parent), metadata: { source: 'alina-dubbing-web-chat' } };
      let result;
      try { result = await api('post', '/api/session', input); }
      catch (error) { try { result = await api('get', `/api/session/${id}`); } catch { throw error; } }
      if (result?.id !== id) throw new Error('Session creation not confirmed');
      sessions.push({ id, title: clean, kind: 'chat' }); await save();
      refreshedAt = 0;
      return { session: { id, title: clean, main: false, kind: 'chat' }, sessions: list() };
    },
    async createAgent(arg) {
      // Legacy callers pass a bare title string (or nothing); the creation wizard passes a full options object.
      const opts = (arg && typeof arg === 'object' && !Array.isArray(arg)) ? arg : { title: arg };
      const agents = sessions.filter(item => !item.parent_id && kindOf(item) === 'agent');
      const next = Math.max(agents.length, ...agents.map(item => Number(/^Агент (\d+)$/.exec(item.title)?.[1] || 0))) + 1;
      const clean = checkTitle(opts.title ?? `Агент ${next}`);
      checkLimit();
      const zone = typeof opts.zone === 'string' && opts.zone.trim() ? opts.zone.trim().slice(0, 60) : undefined;
      if (opts.engine !== undefined && !['opencode', 'claude'].includes(opts.engine)) { const error = new Error('Движок: Claude Code или OpenCode.'); error.status = 400; throw error; }
      const engine = opts.engine === 'claude' || (opts.engine === undefined && engineOf(sessionId) === 'claude') ? 'claude' : undefined; // по умолчанию — движок главного агента (владелец, П6, 19.10)
      if (opts.claude_model !== undefined && (typeof opts.claude_model !== 'string' || !opts.claude_model.trim())) { const error = new Error('Модель Claude: строка-идентификатор модели.'); error.status = 400; throw error; }
      const claudeModel = typeof opts.claude_model === 'string' && opts.claude_model.trim() ? opts.claude_model.trim().slice(0, 100) : undefined;
      if (opts.project !== undefined && (typeof opts.project !== 'string' || !/^[a-z0-9-]{1,40}$/.test(opts.project))) { const error = new Error('Проект: латиница, цифры, дефис, до 40 символов.'); error.status = 400; throw error; }
      const project = opts.project !== undefined && opts.project !== DEFAULT_PROJECT ? opts.project : undefined;
      if (false) { const error = new Error('Сервер: VPS1 или VPS2.'); error.status = 400; throw error; }
      const server = opts.server;
      const kit = typeof opts.kit === 'string' && opts.kit.trim() ? opts.kit.trim().slice(0, 60) : undefined;
      const forbidden = typeof opts.forbidden === 'string' && opts.forbidden.trim() ? opts.forbidden.trim().slice(0, 300) : undefined;
      let reportsTo = [];
      if (opts.reports_to !== undefined) {
        if (!Array.isArray(opts.reports_to)) { const error = new Error('Подчинение: список id кураторов.'); error.status = 400; throw error; }
        // Empty selection is allowed: an independent agent answering only to owner.
        reportsTo = [...new Set(opts.reports_to)].slice(0, 10).map(id => { try { return webAgent(id).id; } catch { return null; } }).filter(Boolean); // недоступных кураторов пропускаем, не роняя создание
      }
      if (opts.push_access !== undefined && !['none', 'important'].includes(opts.push_access)) { const error = new Error('Push-доступ: none или important.'); error.status = 400; throw error; }
      const pushAccess = opts.push_access === 'important' ? 'important' : 'none';
      const pushExtra = typeof opts.push_extra === 'string' && opts.push_extra.trim() ? opts.push_extra.trim().slice(0, 200) : undefined;
      if (opts.status !== undefined && !['active', 'paused'].includes(opts.status)) { const error = new Error('Статус: active или paused.'); error.status = 400; throw error; }
      const status = opts.status === 'paused' ? 'paused' : 'active';
      if (engine === 'claude') {
        const account = await runner.account();
        if (account.installed === false) { const error = new Error('Claude Code не установлен на сервере.'); error.status = 503; throw error; }
        if (account.connected === false) { const error = new Error('Claude Code на сервере не авторизован. Выполните вход и повторите.'); error.status = 409; throw error; }
      }
      const parent = await api('get', `/api/session/${sessionId}`);
      const root = parent?.location?.directory;
      if (typeof root !== 'string' || !path.isAbsolute(root) || path.normalize(root) !== root || (root !== '/opt/noa' && !root.startsWith('/opt/noa/'))) {
        const error = new Error('Рабочая папка основного агента вне разрешённого каталога; нового агента создать нельзя.'); error.status = 400; throw error;
      }
      const folder = path.join(root, WEB_AGENT_DIR, agentFolderName());
      await mkdir(folder, { recursive: true, mode: 0o700 });
      // 1) Create the agent's main working session (the agent itself)
      const agentMainId = 'ses_agent_main_' + randomUUID().replaceAll('-', '');
      await writeFile(path.join(folder, '.alina-web-agent.json'), JSON.stringify({ id: agentMainId, title: clean, created_at: new Date().toISOString() }), { mode: 0o600, flag: 'wx' });
      await updateAgentIdentity({ id: agentMainId, directory: folder, root, app_managed: true }, clean);
      const mainInput = { id: agentMainId, title: clean, agent: 'general', model: newSessionModel(parent), location: { directory: folder }, metadata: { source: 'alina-dubbing-web-agent-main' } };
      let mainResult;
      try {
        try { mainResult = await api('post', '/api/session', mainInput); }
        catch (error) { try { mainResult = await api('get', `/api/session/${agentMainId}`); } catch { throw error; } }
        if (mainResult?.id !== agentMainId) throw new Error('Agent main session creation not confirmed');
      } catch (error) {
        await rm(folder, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      if (mainResult?.location?.directory && path.normalize(mainResult.location.directory) !== folder) {
        await rm(folder, { recursive: true, force: true }).catch(() => {});
        try { await api('delete', `/api/session/${agentMainId}`); } catch {}
        throw new Error('OpenCode не подтвердил папку основной сессии агента.');
      }
      // Register agent main session
      sessions.push({
        id: agentMainId, title: clean, kind: 'agent', directory: folder, root, app_managed: true, isAgentMain: true,
        ...(zone ? { zone } : {}),
        ...(engine === 'claude' ? { engine: 'claude', claude_session_id: randomUUID(), ...(claudeModel ? { claude_model: claudeModel } : {}) } : {}),
        ...(project ? { project } : {}),
        ...(server ? { server } : {}),
        ...(kit ? { kit } : {}),
        ...(forbidden ? { forbidden } : {}),
        ...(reportsTo.length ? { reports_to: reportsTo } : {}),
        push_access: pushAccess,
        ...(pushExtra ? { push_extra: pushExtra } : {}),
        status, created_at: new Date().toISOString(),
      });
      // Parity (#toolsFlag): a brand-new Claude agent must get tools immediately, same as the
      // engine-switch path above (#53) — otherwise every freshly created agent starts tool-less.
      if (engine === 'claude' && typeof toolsFlag.update === 'function' && !toolsFlag.read?.().agents?.[agentMainId]) {
        await toolsFlag.update(flag => { flag.version ??= 1; flag.enabled = true; flag.agents ??= {}; flag.agents[agentMainId] = { state: 'enabled', since: new Date().toISOString(), note: 'auto on create (#toolsFlag)' }; return flag; });
      }
      await save();
      refreshedAt = 0;
      return {
        session: {
          id: agentMainId, title: clean, main: false, kind: 'agent', directory: folder, app_managed: true, isAgentMain: true,
          ...(zone ? { zone } : {}), ...(engine === 'claude' ? { engine: 'claude', ...(claudeModel ? { claude_model: claudeModel } : {}) } : {}), ...(project ? { project } : {}), ...(server ? { server } : {}),
          ...(kit ? { kit } : {}), ...(reportsTo.length ? { reports_to: reportsTo } : {}), push_access: pushAccess, status,
        },
        sessions: list(),
      };
    },
    async createSubagent(agentMainId, title) {
      const clean = checkTitle(title);
      checkLimit();
      const agentEntry = sessions.find(s => s.id === agentMainId && s.isAgentMain && s.kind === 'agent' && s.app_managed === true);
      if (!agentEntry || !(await isAppManagedDir(agentEntry))) { const error = new Error('Управляемый веб-агент не найден.'); error.status = 404; throw error; }
      const folder = path.join(agentEntry.root, WEB_AGENT_DIR, agentFolderName());
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const id = 'ses_subagent_' + randomUUID().replaceAll('-', '');
      await writeFile(path.join(folder, '.alina-web-agent.json'), JSON.stringify({ id, title: clean, parent_agent: agentMainId, created_at: new Date().toISOString() }), { mode: 0o600, flag: 'wx' });
      await updateAgentIdentity({ id, directory: folder, root: agentEntry.root, app_managed: true }, clean);
      const parent = await api('get', `/api/session/${sessionId}`);
      const input = { id, title: clean, agent: 'general', model: newSessionModel(parent), location: { directory: folder }, metadata: { source: 'alina-dubbing-web-subagent', parent_agent: agentMainId } };
      let result;
      try {
        try { result = await api('post', '/api/session', input); }
        catch (error) { try { result = await api('get', `/api/session/${id}`); } catch { throw error; } }
        if (result?.id !== id) throw new Error('Subagent session creation not confirmed');
      } catch (error) {
        await rm(folder, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      if (result?.location?.directory && path.normalize(result.location.directory) !== folder) {
        await rm(folder, { recursive: true, force: true }).catch(() => {});
        try { await api('delete', `/api/session/${id}`); } catch {}
        throw new Error('OpenCode не подтвердил папку подагента.');
      }
      sessions.push({ id, title: clean, kind: 'subagent', directory: folder, root: agentEntry.root, app_managed: true, parent_id: agentMainId });
      await save();
      refreshedAt = 0;
      return { session: { id, title: clean, main: false, kind: 'subagent', directory: folder, app_managed: true, parent_id: agentMainId }, sessions: list() };
    },
    // Публичный путь (HTTP/MCP): системных отправителей sys_* не принимает.
    async sendAgentMessage({ from_id, to_id, request_id, text }) {
      if (typeof from_id === 'string' && from_id.startsWith('sys_')) { const error = new Error('Системный отправитель недоступен агентам.'); error.status = 403; throw error; }
      return deliverAgentMessage({ from_id, to_id, request_id, text });
    },
    // Серверный путь модулей (не подключён ни к HTTP, ни к MCP): только отправители из SYSTEM_SENDERS.
    async sendSystemMessage({ sys_id, to_id, request_id, text }) {
      const title = SYSTEM_SENDERS[sys_id];
      if (!Object.hasOwn(SYSTEM_SENDERS, sys_id)) { const error = new Error('Неизвестный системный отправитель.'); error.status = 403; throw error; }
      return deliverAgentMessage({ from_id: sys_id, to_id, request_id, text }, title);
    },
    // status per agent for clients (VPS2 parity): running | idle | error | interrupted.
    // error/interrupted come from the real last Claude turn; OpenCode agents report running/idle.
    async agentStatuses() { return statusesGet(); },
    async activity() { return activityGet(); },
    async remove(id) {
      if (id === sessionId) { const error = new Error('Главного агента удалить нельзя.'); error.status = 400; throw error; }
      if (!sessions.some(item => item.id === id)) { const error = new Error('Чат не найден.'); error.status = 404; throw error; }
      // A failed background refresh must not block an explicit delete.
      if (refreshing) await refreshing.catch(() => {});
      try {
        await api('delete', `/api/session/${id}`);
      } catch (error) {
        // Idempotent delete: OpenCode already removed the session.
        if (!/404|SessionNotFound|not found/i.test(String(error?.message))) throw error;
        try { await api('get', `/api/session/${id}`); throw error; }
        catch (probe) { if (!/404|SessionNotFound|not found/i.test(String(probe?.message)) && probe !== error) throw error; }
      }
      const removed = new Set([id]);
      let count;
      do {
        count = removed.size;
        for (const item of sessions) if (removed.has(item.parent_id)) removed.add(item.id);
      } while (removed.size !== count);
      const removedEntries = sessions.filter(item => removed.has(item.id));
      for (const removedId of removed) { bridges.delete(removedId); claudeBridges.delete(removedId); mergedBridges.delete(removedId); await runner.forget(removedId).catch(() => {}); }
      sessions = sessions.filter(item => !removed.has(item.id)); await save();
      refreshedAt = 0;
      const removed_directories = [], directory_errors = [];
      for (const entry of removedEntries) {
        if (!entry.directory) continue;
        if (await isAppManagedDir(entry)) {
          try { await rm(entry.directory, { recursive: true, force: true }); removed_directories.push(entry.directory); }
          catch (error) { directory_errors.push({ directory: entry.directory, message: 'Не удалось удалить папку агента.' }); }
        }
      }
      return { sessions: list(), removed: [...removed], removed_directories, directory_errors };
    },
  };
  return chats;
}
