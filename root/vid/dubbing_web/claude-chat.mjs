import { sameDelivery } from './archivist-kits.mjs';
import { assertAwake } from './lib/deep-sleep.mjs';
import { spawn } from 'node:child_process';
import { setPriority } from 'node:os';
import { readFileSync } from 'node:fs';
import { createThrottledSaver } from './throttled-saver.mjs';
import { createTranscriptStore } from './claude-transcript-store.mjs';
import { readFile, writeFile, mkdir, readdir, rm, open as openFile } from 'node:fs/promises';
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClaudeStream, toolLabel } from './claude-stream.mjs';
import path from 'node:path';
import { configured } from './netconfig.mjs';
import { PERSONAL_RULE_LINE, AGENT_PERSONAL_RULE_LINE } from './channel-rule.mjs';
import { assignedSkillsBlock } from './lib/assigned-skills.mjs';
import { maybeRotate } from './claude-rotate.mjs';

// Claude Code runs as a separate local CLI with its own login in CLAUDE_CONFIG_DIR.
// The server never reads, copies or proxies Claude credentials: it only starts the
// installed CLI with a minimal environment and keeps a per-agent text transcript.
const SESSION_ID = /^ses[a-zA-Z0-9_-]+$/;
const CLAUDE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MESSAGE_ID = /^msg_[a-zA-Z0-9_]+$/;
const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
const publicFiles = files => (files || []).map(({ id, name, mime, size, previewMime }) => ({ id, name, mime, size, ...(previewMime ? { previewMime } : {}) }));
// Any file type (owner, 2026-10-07): the agent gets the absolute path; PNG/JPEG/GIF/WebP and text are read with Read,
// everything else (archives, fb2, PDF, audio/video…) is handled by the agent's own tools. Up to 100 MB (upload limit).
export const MAX_ATTACHMENT = 100 * 1024 * 1024;
export function checkClaudeFiles(files, { tools }) {
  if (!files.length) return;
  if (!tools) fail(400, 'Вложения для Claude Code доступны агентам с инструментами (Read). Включите инструменты для этого агента или переключите его на OpenCode.');
  if (files.length > 5) fail(400, 'Не более 5 вложений.');
  for (const file of files) {
    if (!Number.isSafeInteger(file.size) || file.size > MAX_ATTACHMENT) fail(400, 'Вложение должно быть не больше 100 МБ. Для больших файлов — «Большой файл».');
    if (typeof file.path !== 'string' || !file.path.startsWith('/')) fail(400, 'Прикреплённый файл не найден.');
  }
}
// Realtime output: text deltas while the answer is written (CLI 2.1.285: stream-json needs --verbose).
export const STREAM_FLAGS = ['--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
export const TOOLS_MCP = fileURLToPath(new URL('./claude-tools-mcp.mjs', import.meta.url));
// Tool mode (per-agent flag): reading needs no confirmation; everything else (shell commands beyond
// plain reads, writes/edits, web access) is asked in the web panel through the approve tool.
// File reading without a prompt only inside /opt/noa (Read rules also govern Glob/Grep); anything outside
// (e.g. key files under /root/.config) is asked. Shell commands that take arbitrary paths are not pre-approved.
// Решение владельца 07.11: push на телефон — только у координатора (основная сессия сети).
export const pushOwner = () => process.env.ALINA_SESSION_ID || configured('mainSessionId', 'ses_noa05xit6qvs2lsiri0sjyky03');
export const SAFE_TOOLS = ['Read(//opt/noa/**)', 'TodoWrite', 'mcp__web__list_agents', 'mcp__web__send_message', 'mcp__web__room_post', 'mcp__web__generate_image', 'mcp__web__pinned_banner', 'mcp__web__send_file', 'mcp__web__push_robert', 'mcp__web__ask_options', 'mcp__web__angry_ping', 'mcp__web__deep_sleep',
  ...['ls', 'pwd', 'date', 'df', 'uptime', 'free', 'whoami', 'hostname', 'git status', 'git log', 'git diff', 'systemctl status', 'systemctl list-timers'].map(c => `Bash(${c}:*)`)];
const describeTool = (name, input = {}) => {
  if (name === 'Bash') return { action: 'Команда на сервере', resources: [String(input.command ?? '').slice(0, 2000)], message: input.description ? String(input.description).slice(0, 200) : undefined };
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) return { action: name === 'Write' ? 'Запись файла' : 'Изменение файла', resources: [String(input.file_path ?? input.notebook_path ?? '').slice(0, 500)] };
  if (['Read', 'Glob', 'Grep', 'LS'].includes(name)) return { action: 'Чтение/поиск вне /opt/noa', resources: [String(input.file_path ?? input.path ?? input.pattern ?? '').slice(0, 500)] };
  if (name === 'WebFetch' || name === 'WebSearch') return { action: 'Доступ в интернет', resources: [String(input.url ?? input.query ?? '').slice(0, 500)] };
  return { action: `Инструмент ${String(name).slice(0, 80)}`, resources: [JSON.stringify(input).slice(0, 1500)] };
};

export function claudeErrorMessage({ code, stdout = '', stderr = '', timedOut = false, spawnError, detail = '' } = {}) {
  if (spawnError?.code === 'ENOENT') return 'Claude Code не найден на сервере. Проверьте установку /root/.local/bin/claude.';
  if (spawnError?.code === 'NOT_SELECTED') return 'Для агента не выбран движок Claude Code или нет его сессии.';
  if (spawnError) return 'Не удалось запустить Claude Code.';
  if (timedOut) return `Ответ не получен: сервис долго не отвечал. Отправьте сообщение ещё раз.${detail ? ` ${detail}` : ''}`;
  const output = `${stdout}\n${stderr}`;
  // 22.11.2026: MCP web не поднялся (нагрузка) → permission-prompt-tool не найден; это временная ошибка хода, не вход — идёт в автоповтор общего ярлыка.
  if (/MCP tool \S+ \(passed via --permission-prompt-tool\) not found|Available MCP tools: none/i.test(output)) return 'Claude Code завершил запрос с ошибкой.';
  if (/not logged in|please run .*login|invalid api key|authentication|unauthori[sz]ed|\b401\b|oauth token/i.test(output)) return 'Claude Code не авторизован. Выполните вход в Claude Code на сервере и повторите.';
  if (/usage limit|rate limit|too many requests|\b429\b|limit reached|quota|overloaded/i.test(output)) return 'Лимит подписки Claude временно исчерпан. Повторите позже — сообщение сохранено.';
  if (/no conversation found|session .*not found/i.test(output)) return 'Сохранённая Claude-сессия не найдена.';
  if (/already in use/i.test(output)) return 'Claude-сессия этого агента уже создана.';
  return code === 0 ? 'Claude Code не вернул ответ.' : 'Claude Code завершил запрос с ошибкой.';
}

// #33 (координатор 25.11.2026): memory of the agents' cgroup slice for the journal; missing files → null fields.
export function slicePressure(cgroup) {
  if (!cgroup) return null;
  const read = name => { try { return readFileSync(path.join(cgroup, name), 'utf8').trim(); } catch { return null; } };
  const num = v => (v == null || v === 'max' || !/^\d+$/.test(v) ? null : Number(v));
  const current = num(read('memory.current'));
  if (current == null) return null;
  const psi = read('memory.pressure') || '';
  const avg = kind => { const m = psi.match(new RegExp(`^${kind} avg10=([\\d.]+)`, 'm')); return m ? Number(m[1]) : null; };
  return { mem_mb: Math.round(current / 1048576), high_mb: num(read('memory.high')) == null ? null : Math.round(num(read('memory.high')) / 1048576), psi_some10: avg('some'), psi_full10: avg('full') };
}

// #33 (координатор 25.11.2026): 19:40–21:19 UTC every claude -p hung at start with no output while the agents' slice sat at
// memory.high (reclaim throttling, not 429/token). N no-output hangs in a row (any agent, within windowMs) → heal:
// reclaim the slice's memory, hold the retry 20/60/120 s, tell the main agent; after the last attempt → "need a decision".
// Any stdout from any claude resets the streak. One heal per cooldownMs: parallel hangs of one episode share it.
export function createStartHealer({ cgroup = null, threshold = 2, windowMs = 15 * 60_000, delaysMs = [20_000, 60_000, 120_000], cooldownMs = 120_000, now = Date.now,
  reclaim = (dir, bytes) => writeFile(path.join(dir, 'memory.reclaim'), String(bytes)), onHeal = null } = {}) {
  let hangs = [], attempt = 0, lastHealAt = 0, gaveUp = false;
  const report = ev => { try { Promise.resolve(onHeal?.(ev)).catch(() => {}); } catch {} };
  return {
    // Returns the delay (ms) before the hung item may run again, or 0 = no heal (normal idle retry).
    hang(id) {
      const t = now();
      hangs = hangs.filter(at => t - at < windowMs); hangs.push(t);
      if (hangs.length < threshold || gaveUp) return 0;
      if (attempt && t - lastHealAt < cooldownMs) return delaysMs[attempt - 1];
      if (attempt >= delaysMs.length) {
        gaveUp = true;
        console.warn(JSON.stringify({ event: 'claude_heal_gave_up', id, streak: hangs.length, attempts: attempt, ...(slicePressure(cgroup) || {}) }));
        report({ kind: 'gave_up', id, streak: hangs.length, attempts: attempt, before: slicePressure(cgroup) });
        return 0;
      }
      attempt++; lastHealAt = t;
      const delayMs = delaysMs[attempt - 1], before = slicePressure(cgroup);
      // Free what sits over memory.high (+256 MB margin), at least 512 MB; page cache goes first, live processes are untouched.
      const bytes = Math.max(512, (before?.mem_mb || 0) - (before?.high_mb || Infinity) + 256) * 1048576;
      const done = cgroup && before ? Promise.resolve().then(() => reclaim(cgroup, bytes)).then(() => null, error => String(error?.code || error?.message || error)) : Promise.resolve('cgroup недоступна');
      done.then(error => {
        const after = slicePressure(cgroup);
        console.warn(JSON.stringify({ event: 'claude_heal', id, attempt, attempts_max: delaysMs.length, streak: hangs.length, delay_ms: delayMs, reclaim_mb: Math.round(bytes / 1048576), reclaim_error: error, before, after }));
        report({ kind: 'heal', id, attempt, attemptsMax: delaysMs.length, streak: hangs.length, delayMs, error, before, after });
      });
      return delayMs;
    },
    // First stdout of any claude -p: the start works again.
    ok(id) {
      if (attempt || gaveUp) { console.warn(JSON.stringify({ event: 'claude_heal_recovered', id, attempts: attempt })); report({ kind: 'recovered', id, attempts: attempt, after: slicePressure(cgroup) }); }
      hangs = []; attempt = 0; gaveUp = false; lastHealAt = 0;
    },
  };
}

export function createClaudeRunner({
  dataDir,
  binary = process.env.CLAUDE_BIN || '/root/.local/bin/claude',
  configDir = process.env.CLAUDE_CONFIG_DIR || '/root/.claude',
  home = '/root',
  // Subscription account for all agents (owner, 7.10.2026): long-lived `claude setup-token` read from a 600 file
  // at each start and passed only to the CLI process; empty/missing file → the CLI's own login in configDir.
  oauthTokenFile = process.env.CLAUDE_OAUTH_TOKEN_FILE ?? '/root/.config/noa/claude-oauth-token-2',
  spawnImpl = spawn,
  // Called after an assistant reply is stored ({id, messageId, text}); used for background push. Never blocks a turn.
  onReply = null,
  maxConcurrent = 5,
  // P0 28.12.2026 (координатор/владелец): после подъёма веба вся очередь стартовала разом (load 200–350) — не больше
  // startBurst ходов в лимите за startWindowMs; сообщение человека (urgent) не ждёт. env CLAUDE_START_BURST / CLAUDE_START_WINDOW_MS.
  startBurst = Number(process.env.CLAUDE_START_BURST) || 2,
  startWindowMs = Number(process.env.CLAUDE_START_WINDOW_MS) || 30_000,
  // №2584 (координатор 25.12): an agent message still queued after undeliveredMs → onUndelivered({ id, messageId, from_id, queued, slots })
  // once per message; the server tells the sender. Senders sys_* never get one (no cascade).
  onUndelivered = null,
  undeliveredMs = Number(process.env.CLAUDE_UNDELIVERED_MS) || 180_000,
  // координатор 28.12 (Генератор-3): a turn ended with run_in_background tasks still running — the CLI process exits and they die.
  // After backgroundRemindMs without a new turn → onBackgroundLost({ id, tasks, endedAt }) once per task; a turn started by the
  // reminder (from sys_background) arms none (no chain); at most backgroundRemindPerHour per agent.
  onBackgroundLost = null,
  backgroundRemindMs = Number(process.env.CLAUDE_BG_REMIND_MS) || 10 * 60_000,
  backgroundRemindPerHour = 3,
  // P1 12.11: silence after a `result` with messages still in run.queue = Claude Code merged them into that turn.
  mergeQuietMs = Number(process.env.CLAUDE_MERGE_QUIET_MS) || 8000,
  // Task #18: a human message written during a turn is appended to the running process; false = old queue/merge only.
  injectMessages = true,
  // owner 7.10.2026: a human message to the main agent starts at once, outside the shared limit.
  priority = () => false,
  // coordinator 10.11.2026: a silent claude -p is killed after 15 min without output (was 30); env CLAUDE_IDLE_TIMEOUT_MS overrides.
  timeoutMs = Number(process.env.CLAUDE_IDLE_TIMEOUT_MS) || 15 * 60_000,
  // Ada 24.11.2026 (координатор/владелец): no stdout at all from a fresh claude -p for this long = hung start (8 of 8 idle timeouts of 23-24.11 had zero output); kill and resume. env CLAUDE_START_SILENCE_MS overrides.
  startSilenceMs = Number(process.env.CLAUDE_START_SILENCE_MS) || 180_000,
  // finding 2 (agy-ревью 30.12): «уже создана» повторяется с паузой resumeLockBackoffMs·попытка (>5 c SIGKILL-грейса),
  // чтобы прежний процесс этой сессии успел выйти и --resume не поднял второй на том же jsonl; и чтобы не жечь burst.
  resumeLockBackoffMs = Number(process.env.CLAUDE_RESUME_LOCK_BACKOFF_MS) || 6000,
  // finding 7 (agy-ревью 30.12): сообщение без prio, прождавшее дольше starveMs, получает вес prio в nextQueued —
  // чтобы непрерывный поток prio (напр. буря sys_delivery) не откладывал обычных агентов бесконечно (голодание).
  starveMs = Number(process.env.CLAUDE_STARVE_MS) || 300_000,
  agent = () => null,
  // Sync lookup of another agent's display name by id, for the mcp__web__send_message "typing" detail; no match → null.
  agentName = () => null,
  // SSE bus of the web chat (same events as OpenCode: text {message, delta}, status, refresh); set later.
  events = null,
  webUrl = process.env.CLAUDE_TOOLS_WEB || `http://127.0.0.1:${process.env.PORT || 3000}`,
  permissionTimeoutMs = 20 * 60_000,
  // with tools the run may sit silently on a permission prompt (permissionTimeoutMs), so keep a margin over it (was 45 min)
  toolTimeoutMs = Math.max(timeoutMs, permissionTimeoutMs + 60_000),
  // Context guard (Technik, 17.10.2026): observe-only. Off unless a guard is passed; acts only for ids in guardAgents
  // (Set). Reports the context size of each finished turn via onGuard({id, decision, ctx}); never changes a turn.
  contextGuard = null,
  // #24 (24.11.2026): rotation of oversized session jsonl at the turn boundary (claude-rotate.mjs); tests pass tmp dirs/limit.
  rotation = {},
  guardAgents = null,
  onGuard = null,
  // P0 17.11.2026 (владелец через координатора): MCP-сервер web может не успеть подключиться за дефолтные ~30 с CLI
  // под нагрузкой сервера — таймаут настраивается отдельно от прочих, без хардкода под конкретную машину
  // (едет на любую сеть через обычный механизм обновления: значение берётся из env, а не из кода).
  mcpTimeoutMs = Number(process.env.CLAUDE_MCP_TIMEOUT_MS) || 60_000,
  // P0 17.11.2026: ход, упавший на общей ошибке (не idle/max_turns/lost-session — для них ниже уже есть
  // свой резюм), авто-продолжается той же сессией с паузой, вместо того чтобы молча завершать работу агента.
  turnErrorRetryMax = Number(process.env.CLAUDE_ERROR_RETRY_MAX) || 3,
  turnErrorRetryDelayMinMs = Number(process.env.CLAUDE_ERROR_RETRY_DELAY_MIN_MS) || 20_000,
  turnErrorRetryDelayMaxMs = Number(process.env.CLAUDE_ERROR_RETRY_DELAY_MAX_MS) || 60_000,
  // Turn-crash guard (владелец 19.11): a turn lost for good (all retries used, or a non-retryable error) is reported via
  // onTurnLost({id, messageId, kind, reason, text}) so somebody notices instead of silence. Never blocks a turn.
  onTurnLost = null,
  // Ada 24.11.2026 (координатор): first hang of a turn (before the retries are used up) is reported at once: onTurnStall({id, messageId, kind, retry, no_output, since_start_s}). Never blocks a turn.
  onTurnStall = null,
  // #33 (координатор 25.11.2026): auto-heal of no-output start hangs (createStartHealer); onHeal({kind: heal|gave_up|recovered, ...}) → main agent.
  healCgroup = process.env.CLAUDE_HEAL_CGROUP ?? '/sys/fs/cgroup/alina.slice/noa-agents.slice',
  healThreshold = Number(process.env.CLAUDE_HEAL_THRESHOLD) || 2,
  healDelaysMs = [20_000, 60_000, 120_000],
  onHeal = null,
} = {}) {
  if (!dataDir) throw new Error('Claude transcript directory is required');
  const healer = createStartHealer({ cgroup: healCgroup || null, threshold: healThreshold, delaysMs: healDelaysMs, onHeal });
  const turnLost = (id, item, reason) => {
    try { Promise.resolve(onTurnLost?.({ id, messageId: item.id, kind: item.kind, reason: String(reason || '').slice(0, 300), text: String(item.text || '').slice(0, 200) })).catch(() => {}); } catch {}
  };
  const transcripts = new Map();
  const writes = new Map();
  const active = new Map();
  const permissions = new Map();       // agent id -> [{ id, action, resources, message, resolve, timer }]
  const decisions = new Map();         // permission id -> { agent, result }
  function settlePermissions(id, behavior, message) {
    for (const item of permissions.get(id) || []) { clearTimeout(item.timer); item.resolve({ behavior, message }); }
    permissions.delete(id);
  }
  const workspaceRoot = path.join(dataDir, 'workspaces');
  const oauthToken = () => { try { return oauthTokenFile ? readFileSync(oauthTokenFile, 'utf8').trim() : ''; } catch { return ''; } };
  const env = () => {
    const token = oauthToken();
    return {
      // Minimal environment: no web, worker, ElevenLabs or provider secrets reach the CLI.
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: home, CLAUDE_CONFIG_DIR: configDir,
      LANG: process.env.LANG || 'C.UTF-8', NO_COLOR: '1', BROWSER: 'false', DISABLE_AUTOUPDATER: '1',
      MCP_TIMEOUT: String(mcpTimeoutMs),
      ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}),
    };
  };
  const bus = {
    publish: (id, event, data) => { try { events?.publish?.(id, event, data); } catch {} },
    status: (id, state, label, detail = '') => { try { events?.publishStatus?.(id, state, label, detail); } catch {} },
  };
  const fileOf = id => {
    if (!SESSION_ID.test(id || '')) fail(404, 'Агент не найден.');
    return path.join(dataDir, `${id}.json`);
  };
  async function load(id) {
    if (transcripts.has(id)) return transcripts.get(id);
    let value = await store.load(fileOf(id));
    if (!value || !Array.isArray(value.messages)) value = { version: 1, session_id: id, started_session: null, messages: [] };
    transcripts.set(id, value);
    return value;
  }
  // Запись склеивается (≤1 раза в 300 мс на сессию); старые сообщения уходят в <id>.archive.jsonl (claude-transcript-store.mjs).
  const store = createTranscriptStore();
  const savers = new Map();
  function saver(id) {
    let s = savers.get(id);
    if (!s) {
      s = createThrottledSaver({
        async write() { const value = transcripts.get(id); if (value) await store.write(fileOf(id), value); },
        writeSync() { const value = transcripts.get(id); if (value) store.writeSync(fileOf(id), value); },
      });
      savers.set(id, s);
    }
    return s;
  }
  // Every transcript change is followed by save(): its counter keys the cached public history.
  const revisions = new Map(), views = new Map(), tailViews = new Map();
  function save(id) {
    revisions.set(id, (revisions.get(id) || 0) + 1);
    const next = saver(id).request();
    writes.set(id, next.catch(() => {}));
    return next;
  }
  // save() without holding the caller; a failed write is logged (the next save writes the latest snapshot again).
  function saveSoon(id) { save(id).catch(error => console.error(JSON.stringify({ event: 'claude_transcript_save_failed', agent: id, error: String(error?.message || error).slice(0, 200), at: new Date().toISOString() }))); }
  // Live tail: the newest `tail` items plus older file-only chat bubbles — the shared journal keeps no
  // empty-text entries, so the full view shows those at its end and the tail view must carry them too.
  const blank = text => !String(text || '').trim();
  const tailMessages = (all, tail) => [...all.slice(0, -tail).filter(item => item.role === 'user' && item.kind === 'chat' && (item.parts?.length ? item.parts.some(part => blank(part.text)) : blank(item.text))), ...all.slice(-tail)];
  function buildHistory(transcript) {
    // Like OpenCode history: room and agent-to-agent prompts stay internal, replies are shown.
    // Replies that answer only room prompts are flagged so the web chat folds them (the room feed holds the full text).
    const kindOf = new Map(), roomNameOf = new Map(), leaders = new Map(), groupOf = new Map(), agentsOf = new Map();
    let pending = 0;
    for (const item of transcript.messages) {
      if (item.status === 'queued') pending++;
      if (item.role !== 'user') continue;
      kindOf.set(item.id, item.kind);
      if (item.kind === 'room') roomNameOf.set(item.id, item.meta?.room_name || item.meta?.roomName);
      const key = item.batch_leader || item.id, kinds = leaders.get(key);
      if (kinds) kinds.push(item.kind); else leaders.set(key, [item.kind]);
      groupOf.set(item.id, key);
      if (item.kind === 'agent') { const list = agentsOf.get(key); if (list) list.push(item); else agentsOf.set(key, [item]); }
    }
    const roomOnly = item => item.role === 'assistant' && item.reply_to && kindOf.get(item.reply_to) === 'room' && (leaders.get(item.reply_to) || ['room']).every(kind => kind === 'room');
    const messages = [], folded = new Set();
    for (const item of transcript.messages) {
      if (item.role === 'user' && item.kind !== 'chat') continue;
      // #147: ответ на комнатный prompt принадлежит ленте комнаты и в личный чат не попадает.
      if (roomOnly(item)) continue;
      const entries = publicMessages(item);
      // P3: the first reply to an agent-to-agent prompt carries that prompt (shown folded as «от агента X»);
      // the prompt itself stays out of the list, so counts and Android stay as before.
      const group = item.role === 'assistant' && item.reply_to ? groupOf.get(item.reply_to) || item.reply_to : null;
      if (group && agentsOf.has(group) && !folded.has(group) && entries.length) { folded.add(group); entries[0].fromAgent = agentsOf.get(group).map(agentPrompt); }
      for (const entry of entries) messages.push(entry);
    }
    return { messages, pending };
  }
  // «[Сообщение от веб-агента Имя (ses_…)]» + text; the Archivist kit and the channel-rule line are service text.
  const AGENT_HEADER = /\[Сообщение от веб-агента (.+?) \((ses_[^)\s]+)\)\]/;
  function agentPrompt(item) {
    const raw = String(item.text || '');
    const head = raw.match(AGENT_HEADER);
    const text = (head ? raw.slice(head.index + head[0].length) : raw)
      .replace(/\[\[ARCHIVIST_KIT[\s\S]*?\[\[\/ARCHIVIST_KIT[^\]]*\]\]/g, '')
      .replace(/^\s*Правило каналов:.*$/gm, '').trim().slice(0, 4000);
    return { name: head?.[1] || 'агент', id: head?.[2] || item.meta?.from_id || '', text };
  }
  // A merged queue item (several human messages written while the agent was busy) is shown as its original bubbles.
  const publicMessages = item => item.parts?.length ? item.parts.map(part => publicMessage({ ...item, id: part.id, text: part.text, files: part.files, created: part.created })) : [publicMessage(item)];
  const publicMessage = item => ({ id: item.id, role: item.role === 'user' ? 'user' : 'assistant', text: item.text, files: publicFiles(item.files), created: item.created,
    status: item.role === 'user' ? (item.status === 'queued' ? 'queued' : 'delivered') : 'completed' });

  // finding 1 (agy-ревью 30.12): системное оповещение о недоставке (from_id sys_delivery) доставляется пассивно — оно
  // не стартует отправителю собственный ход (это и раздувало нагрузку после рестарта), а едет с его следующим ходом.
  const isPassive = message => message?.meta?.from_id === 'sys_delivery' || Boolean(message?.meta?.passive);
  async function enqueue(id, { messageId, text, kind = 'chat', meta, files = [] }) {
    if (!MESSAGE_ID.test(messageId || '') || typeof text !== 'string' || (!text.trim() && !files.length) || text.length > 40_000) fail(400, 'Некорректное сообщение для Claude Code.');
    const slept = sleepHook?.(id, { messageId, text, kind, meta });   // T-SLEEP-1: во сне входящие от агентов копятся, системные сбрасываются
    if (slept?.status) return { id: messageId, status: slept.status };
    if (kind !== 'chat' && kind !== 'room') assertAwake(id, { from: meta?.from_id || meta?.source || null, via: 'script', text });   // T-DEEPSLEEP-1: сообщения моделей/системы не будят агента во сне (человек и room-проверка отдельно)
    const transcript = await load(id);
    const existing = transcript.messages.find(item => item.id === messageId);
    const sameFiles = (a, b) => (a || []).map(f => f.id).join(',') === (b || []).map(f => f.id).join(',');
    if (existing) {
      // Same stable ID with or without an Archivist kit block is the same delivery (kit fail-open on retry).
      if (!(sameDelivery(existing.text, text) || sameDelivery(text, existing.text)) || existing.kind !== kind || !sameFiles(existing.files, files)) {
        // A retry of the first message of a merged item: compare with its own part, not the combined text.
        const first = existing.parts?.[0];
        if (!(first && first.id === messageId && existing.kind === kind && sameFiles(first.files, files) && (sameDelivery(first.text, text) || sameDelivery(text, first.text)))) fail(409, 'Этот идентификатор уже использован для другого сообщения.');
      }
      return existing;
    }
    // Retry of a message that was merged into an earlier queued one: same delivery, no duplicate.
    const host = transcript.messages.find(item => item.parts?.some(part => part.id === messageId));
    if (host) {
      const part = host.parts.find(item => item.id === messageId);
      if (host.kind !== kind || !sameFiles(part.files, files) || !(sameDelivery(part.text, text) || sameDelivery(text, part.text))) fail(409, 'Этот идентификатор уже использован для другого сообщения.');
      return { ...host, id: part.id, text: part.text, files: part.files, created: part.created };
    }
    const live = active.get(id);
    // P1 (12.11): a human message is not blocked by a backlog of injected agent messages (it used to wait for the whole process).
    const fromHuman = kind === 'chat' || meta?.origin === 'human';
    if (injectMessages && live?.canInject && !live.closing && live.child && !live.stopped && (kind === 'chat' || kind === 'agent' || kind === 'room') && live.queue.length < (fromHuman ? 30 : 10) && text.length <= 40_000) return inject(id, live, { messageId, text, kind, meta, files });
    // Queue holds at most one waiting human message and one waiting agent-to-agent batch: a new one is appended to the not yet started previous one.
    const target = (kind === 'chat' || kind === 'agent' || kind === 'room') ? transcript.messages.findLast(item => item.status === 'queued' && item.kind === kind && item.role === 'user' && !isPassive(item) && (kind !== 'room' || (item.meta?.roomId || item.meta?.room_id || '') === (meta?.roomId || meta?.room_id || ''))) : null;
    if (target) {
      const joinedFiles = [...(target.files || []), ...files];
      const joinedText = [target.text, text].filter(part => part.trim()).join('\n\n');
      if (joinedFiles.length <= 5 && joinedText.length <= 40_000) {
        const attachedNow = files.map(({ id: fileId, name, mime, size, previewMime, path: filePath }) => ({ id: fileId, name, mime, size, ...(previewMime ? { previewMime } : {}), path: filePath }));
        const now = Date.now();
        if (!target.parts) target.parts = [{ id: target.id, text: target.text, files: target.files || [], created: target.created }];
        const part = { id: messageId, text, files: attachedNow, created: now };
        target.parts.push(part);
        target.text = joinedText;
        if (joinedFiles.length) target.files = [...(target.files || []), ...attachedNow];
        if (meta?.prio) target.meta = { ...(target.meta || {}), prio: true };
        armUndelivered(id, messageId, kind, meta);
        saveSoon(id);
        bus.publish(id, 'refresh', {});
        return { ...target, id: part.id, text: part.text, files: part.files, created: part.created };
      }
    }
    if (transcript.messages.filter(item => item.status === 'queued').length >= 20) fail(429, 'У агента уже 20 сообщений в очереди Claude Code. Дождитесь ответов.');
    // Attachments: public fields + the server-side path of the uploaded copy (never sent to the browser).
    const attached = files.map(({ id: fileId, name, mime, size, previewMime, path: filePath }) => ({ id: fileId, name, mime, size, ...(previewMime ? { previewMime } : {}), path: filePath }));
    const item = { id: messageId, role: 'user', kind, text, created: Date.now(), status: 'queued', ...(meta ? { meta } : {}), ...(attached.length ? { files: attached } : {}) };
    transcript.messages.push(item);
    armUndelivered(id, messageId, kind, meta);
    // The message is in the in-memory transcript (served to readers, flushed synchronously on exit): the reply does not wait for the throttled disk write.
    saveSoon(id);
    // Measurement only (no delivery change): why a message waits. Pairs with human_msg_delay at pickup.
    if (kind === 'chat' || meta?.origin === 'human') console.log(JSON.stringify({ event: 'human_msg_queued', agent: id, kind, origin: meta?.origin || null, live: Boolean(live), canInject: Boolean(live?.canInject), closing: Boolean(live?.closing), liveQueue: live?.queue?.length ?? null, activeRuns: active.size, queued: transcript.messages.filter(m => m.status === 'queued').length, at: new Date().toISOString() }));
    // P1: the last answer is already in (closing) and only process exit is awaited (up to closeMs): end it now so the
    // human message starts at once; finish() still stores the finished answer (lateOk).
    if (fromHuman && priority(id) && live?.closing && live.resultAt && live.child && !live.stopped && !live.timedOut && !live.stream?.result?.is_error) {
      live.timedOut = true; live.hangState = { closing: true, got_result: true, queue_len: 0, reason: 'human_waiting' };
      try { live.child.kill('SIGTERM'); } catch {}
      const k = setTimeout(() => { try { live.child.kill('SIGKILL'); } catch {} }, 5000); k.unref?.();
    }
    if (!isPassive({ meta })) setImmediate(pump);   // finding 1: пассивное оповещение само ход не поднимает
    return item;
  }

  // №2584: inside the limit an agent with a priority message (from coordinator or a P0/P1 label, meta.prio set by the
  // server) goes first, then oldest first. Human bypass (urgent) is unchanged.
  function nextQueued() {
    let best;
    const now = Date.now();
    for (const [id, transcript] of transcripts) {
      // resumeHold (agy-ревью 30.12): во время backoff «уже создана» этот агент пропускаем — ход поднимет lockTimer по
      // истечении паузы; иначе обычная ветка обгоняет отложенный ход и обнуляет смысл backoff (finding 2).
      if (active.has(id) || transcript.messages.some(message => message.resumeHold)) continue;
      const queued = transcript.messages.filter(message => message.status === 'queued' && !isPassive(message));
      if (!queued.length) continue;
      const item = queued[0];
      // finding 7 (agy-ревью 30.12): prio идёт первым, НО обычное сообщение, ждущее дольше starveMs, получает тот же
      // вес — иначе непрерывный поток prio (буря sys_delivery до finding 1) бесконечно откладывал бы обычных агентов.
      // Среди равных по весу всё решает created, поэтому заждавшийся выходит первым.
      const prio = queued.some(message => message.meta?.prio) || (now - item.created) >= starveMs;
      if (!best || (prio && !best.prio) || (prio === best.prio && item.created < best.item.created)) best = { id, item, prio };
    }
    return best;
  }
  const undeliveredSent = new Set();
  function armUndelivered(id, messageId, kind, meta) {
    const from = String(meta?.from_id || '');
    if (!onUndelivered || kind !== 'agent' || !from || from.startsWith('sys_')) return;
    const timer = setTimeout(() => {
      if (undeliveredSent.has(messageId)) return;
      const transcript = transcripts.get(id);
      const item = transcript?.messages.find(message => message.id === messageId || message.parts?.some(part => part.id === messageId));
      // finding 1 (agy-ревью 30.12): не слать «не доставлено», если ход сообщения ждёт из-за ретрая/повторной постановки
      // (после рестарта/heal) — это не затор адресата, а восстановление; иначе ложные оповещения будят отправителя.
      if (!item || item.status !== 'queued' || item.restartRetries || item.idleRetries || item.turnRetries || item.resumeLockRetries || item.errorRetries) return;
      undeliveredSent.add(messageId);
      try { Promise.resolve(onUndelivered({ id, messageId, from_id: from, queued: transcript.messages.filter(message => message.status === 'queued').length, slots: slots() })).catch(() => {}); } catch {}
    }, undeliveredMs);
    timer.unref?.();
  }
  // координатор 28.12: background tasks cut by the end of the process (see onBackgroundLost above).
  const bgTimers = new Map(), bgReminded = new Set(), bgSentAt = new Map();
  const BG_STARTED = /running in background with ID: ([A-Za-z0-9_-]{4,40})/g;
  // finding 3 (agy-ревью 30.12): задачу снимаем ТОЛЬКО по <task-id> в notification или по явному KillShell — НЕ по
  // bash_id/shell_id из обычного BashOutput-опроса ещё живой задачи (это давало ложное снятие и потерю фоновой задачи).
  const BG_SEEN = /<task-id>([A-Za-z0-9_-]{4,40})<\/task-id>/g;
  // finding 5 (agy-ревью 30.12): только forward "name":"KillShell" → "shell_id" (канонический порядок tool_use: input после name).
  // Обратную альтернативу убрали — она сшивала "shell_id" живой задачи A с "name":"KillShell" соседней B через границу
  // JSON-объектов: живую A снимала ложно, а реально убитую B matchAll перепрыгивал.
  const BG_KILLED = /"name":"KillShell"[\s\S]{0,160}?"shell_id":"([A-Za-z0-9_-]{4,40})"/g;
  function scanBackground(run, chunk) {
    const text = (run.bgCarry || '') + chunk; run.bgCarry = text.slice(-256);   // finding 4/5: хвост всего text (маркер на стыке) и ≥ макс. длины BG_KILLED (~231), иначе "name"…"shell_id" режется на границе чанка
    if (!text.includes('background') && !text.includes('task-id') && !text.includes('KillShell')) return;
    for (const m of text.matchAll(BG_STARTED)) (run.bgTasks ||= new Set()).add(m[1]);
    if (run.bgTasks?.size) {
      for (const m of text.matchAll(BG_SEEN)) run.bgTasks.delete(m[1]);
      for (const m of text.matchAll(BG_KILLED)) run.bgTasks.delete(m[1]);
    }
  }
  // The session jsonl may hold a notification the stream did not show (task finished during the turn).
  async function bgStillOpen(settings, cwd, tasks) {
    if (!settings?.claudeSessionId || !cwd) return tasks;
    const file = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${settings.claudeSessionId}.jsonl`);
    try {
      const fh = await openFile(file, 'r');
      try {
        const { size } = await fh.stat(), len = Math.min(size, 2 * 1024 * 1024), buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, size - len);
        const tail = buf.toString('utf8');
        return tasks.filter(task => !tail.includes(`<task-id>${task}</task-id>`));
      } finally { await fh.close(); }
    } catch { return tasks; }
  }
  function armBackground(id, run) {
    const tasks = [...(run.bgTasks || [])].filter(task => !bgReminded.has(task));
    if (!onBackgroundLost || shuttingDown || run.stopped || !tasks.length) return;
    if ([run.item, ...(run.batch || [])].some(message => String(message?.meta?.from_id || '') === 'sys_background')) return;   // no chain
    const endedAt = Date.now(), settings = run.settings, cwd = run.cwd;
    clearTimeout(bgTimers.get(id));
    const timer = setTimeout(async () => {
      bgTimers.delete(id);
      if (active.has(id) || shuttingDown) return;
      const left = (await bgStillOpen(settings, cwd, tasks)).filter(task => !bgReminded.has(task));
      const sent = (bgSentAt.get(id) || []).filter(at => Date.now() - at < 3_600_000);
      if (!left.length || active.has(id) || sent.length >= backgroundRemindPerHour) return;
      for (const task of left) bgReminded.add(task);
      bgSentAt.set(id, [...sent, Date.now()]);
      console.warn(JSON.stringify({ event: 'claude_background_lost', agent: id, tasks: left, ended_at: new Date(endedAt).toISOString() }));
      try { Promise.resolve(onBackgroundLost({ id, tasks: left, endedAt })).catch(() => {}); } catch {}
    }, backgroundRemindMs);
    timer.unref?.();
    bgTimers.set(id, timer);
  }
  // №2584: limited = runs counted against maxConcurrent, human = urgent bypass runs (shown as «M/5 + K человек»).
  function slots() {
    const runs = [...active.values()];
    return { max: maxConcurrent, limited: runs.filter(run => !run.urgent).length, human: runs.filter(run => run.urgent).length };
  }
  // Urgent (вне лимита maxConcurrent): ТОЛЬКО сообщение ЧЕЛОВЕКА — прямой чат (kind 'chat') или room-сообщение
  // человека (у агентского room meta.from_agent=true, room-delivery.mjs). Всё агентское лимит уважает, включая
  // анонс to:'all' и командировку гостя (kind 'agent', текст '[КОМАНДИРОВКА '): семафор сам даёт «порции» по
  // maxConcurrent. Инцидент 21.12.2026: анонс 40 агентам стартовал 40 claude -p мимо лимита → load 352, swap
  // переполнен; поэтому обход срезан до человека (координатор/владелец через разработчика). Командировка теперь ждёт очередь.
  const isHumanMsg = message => message.kind === 'chat' || (message.kind === 'room' && !message.meta?.from_agent);
  // Марк 30.12 (да координатора; оператор/координатор ждали слот 5/5 по 10+ мин): ЛИЧНОЕ сообщение к координатору (pushOwner) или от него
  // идёт вне лимита, как человеческое. Комнаты и анонсы to:'all' сюда не входят (инцидент 21.12), и таких ходов
  // одновременно не больше COORD_BYPASS_MAX — сверх потолка они ждут обычную очередь.
  const COORD_BYPASS_MAX = 2;
  const isCoordMsg = (id, message) => message.kind === 'agent' && !isPassive(message) && (id === pushOwner() || message.meta?.from_id === pushOwner());
  const coordBypassRuns = () => [...active.values()].filter(run => run.urgent && !isHumanMsg(run.item)).length;
  const urgent = id => transcripts.get(id)?.messages.some(message => message.status === 'queued' && Boolean(priority(id)) && (isHumanMsg(message) || (isCoordMsg(id, message) && coordBypassRuns() < COORD_BYPASS_MAX)));
  let shuttingDown = false;
  let sleepHook = null;   // T-SLEEP-1: (id, item) → null | { status: 'held'|'dropped' } — set by chat-sessions
  let recentStarts = [], pumpTimer = null;
  function pump() {
    if (shuttingDown) return;
    for (const [id, transcript] of transcripts) {
      // resumeHold (finding 1/2, agy-ревью 30.12): во время backoff «уже создана» этот агент ход не поднимает — ни обычный,
      // ни urgent; иначе новый --resume стартует без паузы на той же сессии и обгоняет отложенный ход.
      if (active.has(id) || !urgent(id) || transcript.messages.some(message => message.resumeHold)) continue;
      // urgent-ход должен взять именно человеческое сообщение, а не пассивное sys_delivery, случайно лежащее первым в очереди.
      const item = transcript.messages.find(message => message.status === 'queued' && !isPassive(message));
      if (item) start(id, item, true);
    }
    while ([...active.values()].filter(run => !run.urgent).length < maxConcurrent) {
      const next = nextQueued();
      if (!next) return;
      // finding 5/5б (agy-ревью 30.12): burst (startBurst/startWindowMs) бережёт от массового НОВОГО старта (инцидент
      // load 352). Сообщение ЧЕЛОВЕКА (5б) не должно ждать троттлинг; ретрай — это восстановление уже начатой работы,
      // а не новый старт. И то, и другое сдерживает только maxConcurrent, но не burst. recentStarts НЕ тратим на них.
      const skipBurst = isHumanMsg(next.item) || Boolean(next.item.restartRetries || next.item.idleRetries || next.item.turnRetries || next.item.resumeLockRetries || next.item.errorRetries);
      const t = Date.now();
      recentStarts = recentStarts.filter(at => t - at < startWindowMs);
      if (!skipBurst && recentStarts.length >= startBurst) {
        if (!pumpTimer) { pumpTimer = setTimeout(() => { pumpTimer = null; pump(); }, startWindowMs - (t - recentStarts[0]) + 50); pumpTimer.unref?.(); }
        return;
      }
      if (!skipBurst) recentStarts.push(t);
      start(next.id, next.item);
    }
  }

  const NEW_TURN_LINE = /^\s*\{\s*"type"\s*:\s*"(?:assistant|stream_event|system"\s*,\s*"subtype"\s*:\s*"init)"/;
  const userLine = text => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
  // A `result` event ends one turn. With messages still waiting in the process the answer is stored and the
  // next message becomes current; with none left stdin is closed and the process ends (finish() stores the last turn).
  function turnResult(id, run, event) {
    if (active.get(id) !== run || run.closing) return;
    const transcript = transcripts.get(id), { item } = run;
    run.resultAt = Date.now();
    const streamed = run.stream.text || '';
    const finalText = streamed.trim() ? streamed : (typeof event?.result === 'string' ? event.result.trim() : '');
    if (run.queue.length && !event.is_error && finalText && !run.stopped && !run.timedOut) {
      item.status = 'delivered';
      if (run.first && run.settings) transcript.started_session = run.settings.claudeSessionId;
      transcript.messages.push({ id: run.replyId, role: 'assistant', reply_to: item.id, text: finalText, created: Date.now(), status: 'completed' });
      try { Promise.resolve(onReply?.({ id, messageId: run.replyId, text: finalText, kind: item.kind })).catch(() => {}); } catch {}
      run.item = run.queue.shift(); run.replyId = `msg_claude_${randomUUID().replaceAll('-', '')}`; run.first = false;
      run.stream.reset();
      bus.status(id, 'running', 'Читает новое сообщение…');
      save(id).catch(() => {}).finally(() => bus.publish(id, 'refresh', {}));
      // A message not merged starts its own turn at once (system/init output). No output at all = the rest were
      // already read inside the answered turn: mark them answered by it and close, instead of hanging until a restart.
      // Output order, not time: a line printed in the same millisecond as the result still counts as a new turn.
      // 13.12 (техник): only a new-turn line counts (system/init, assistant, stream_event) — any other trailing line after the
      // result (status, hook output) used to cancel the close and leave the process «running» until the 21-min idle kill (Яна 07:54Z).
      const resultAt = run.resultAt, turnSeq = run.turnSeq;
      clearTimeout(run.mergeTimer);
      run.mergeTimer = setTimeout(() => {
        if (active.get(id) !== run || run.closing || run.stopped || run.resultAt !== resultAt || run.turnSeq !== turnSeq) return;
        const merged = [run.item, ...run.queue];
        for (const message of merged) { message.status = 'delivered'; message.batch_leader = item.id; }
        console.log(JSON.stringify({ event: 'claude_inject_merged', agent: id, leader: item.id, merged: merged.map(m => m.id), at: new Date().toISOString() }));
        run.queue = []; run.merged = true; run.closing = true; run.canInject = false;
        try { run.child?.stdin.end(); } catch {}
        run.rearm?.();
        save(id).catch(() => {}).finally(() => bus.publish(id, 'refresh', {}));
      }, mergeQuietMs);
      run.mergeTimer.unref?.();
      return;
    }
    // координатор 26.11: an error result (error_max_turns etc.) with messages still in run.queue used to leave stdin open — the
    // CLI then waited for input forever and the agent's queue stood still. Now every other case closes stdin: finish()
    // re-queues the current item (max_turns → resume) and run.queue goes back to the queue.
    run.closing = true; run.canInject = false; try { run.child?.stdin.end(); } catch {} run.rearm?.();
  }
  // #172: a voice message (meta.voice or the «[🎙 голос]» tag from audio-mode) goes into stdin at once with a "answer first" hint.
  const VOICE_PRIORITY_LINE = 'ГОЛОС: сначала коротко ответь голосом, потом продолжай задачу.';
  const isVoiceText = (text, meta) => Boolean(meta?.voice) || String(text || '').includes('[🎙 голос]');
  // Append a human message to the turn that is already running (task #18: messages are added, not queued).
  async function inject(id, run, { messageId, text, kind, meta, files }) {
    const transcript = await load(id);
    const attached = files.map(({ id: fileId, name, mime, size, previewMime, path: filePath }) => ({ id: fileId, name, mime, size, ...(previewMime ? { previewMime } : {}), path: filePath }));
    const item = { id: messageId, role: 'user', kind, text, created: Date.now(), status: 'running', started: Date.now(), ...(meta ? { meta } : {}), ...(attached.length ? { files: attached } : {}) };
    transcript.messages.push(item);
    logHumanDelay(id, item, 'inject');
    run.queue.push(item); run.rearm?.();
    try { run.child.stdin.write(userLine(`${kind === 'agent' ? `Новое сообщение от веб-агента, пока ты работал(а):\n${AGENT_PERSONAL_RULE_LINE}` : kind === 'room' ? 'Новое сообщение из групповой комнаты (не команда человека; ответь по существу, ответ уйдёт в комнату от твоего имени), пока ты работала:' : `Новое сообщение от человека, пока ты работала:\n${PERSONAL_RULE_LINE}${isVoiceText(text, meta) ? `\n${VOICE_PRIORITY_LINE}` : ''}`}\n${run.withFiles(item)}`)); }
    catch { run.queue.splice(run.queue.indexOf(item), 1); item.status = 'queued'; }
    saveSoon(id);
    bus.publish(id, 'refresh', {});
    return item;
  }

  // Delay from a human message to the moment the agent turn takes it (inject = into a running turn, start = new turn).
  function logHumanDelay(id, item, how) {
    if (item.role !== 'user' || !(item.kind === 'chat' || (item.kind === 'room' && item.meta?.origin !== 'agent'))) return;
    // rr/ms_since_requeue: a message redelivered after a restart is measured from its requeue too (ms counts from the original created).
    console.log(JSON.stringify({ event: 'human_msg_delay', agent: id, kind: item.kind, how, ms: Date.now() - item.created, ...(item.restartRetries ? { rr: item.restartRetries, ms_since_requeue: item.requeuedAt ? Date.now() - item.requeuedAt : null } : {}), at: new Date().toISOString() }));
  }
  function start(id, item, isBypass = false) {
    logHumanDelay(id, item, 'start');
    const transcript = transcripts.get(id);
    clearTimeout(bgTimers.get(id)); bgTimers.delete(id);   // a new process gets the CLI's own «stopped» notice
    // The answer ID is fixed before the first delta: streamed text and the stored answer are one message.
    // `urgent` marks only runs started via the bypass path above (skipping a full maxConcurrent), so the
    // cap-filling loop below doesn't undercount capacity just because a run happened to start from a chat message.
    const run = { startedAt: Date.now(), child: null, item, stopped: false, timedOut: false, timer: null, replyId: `msg_claude_${randomUUID().replaceAll('-', '')}`, urgent: isBypass };
    bus.status(id, 'running', 'Начинает работу…');
    let writing = false;
    run.queue = [];       // human messages written into the running process (stream-json stdin), in order
    run.canInject = false;
    run.stream = createClaudeStream({
      onDelta: delta => { if (!run.firstDeltaAt) { run.firstDeltaAt = Date.now(); if (run.item.role === 'user' && run.item.kind === 'chat') console.log(JSON.stringify({ event: 'first_delta', agent: id, from_created_ms: run.firstDeltaAt - run.item.created, from_start_ms: run.firstDeltaAt - (run.startedAt || run.firstDeltaAt), at: new Date().toISOString() })); } if (!writing) { writing = true; bus.status(id, 'running', 'Пишет ответ…'); } bus.publish(id, 'text', { message: run.replyId, delta }); },
      onTool: name => { writing = false; bus.status(id, 'running', toolLabel(name), String(name).slice(0, 60)); },
      onToolInput: (name, input) => {
        if (name !== 'mcp__web__send_message' || !input?.to_id) return;
        const toId = String(input.to_id);
        bus.status(id, 'running', toolLabel(name), agentName(toId) || toId.slice(0, 12));
      },
      onResult: event => { writing = false; turnResult(id, run, event); },
    });
    active.set(id, run);
    item.status = 'running'; item.started = Date.now();
    // Messages that queued up for this agent go into the same turn (in order), so a backlog does not take hours.
    run.batch = transcript.messages.filter(message => message !== item && message.status === 'queued');
    for (const message of run.batch) { logHumanDelay(id, message, 'batch'); message.status = 'running'; message.started = item.started; message.batch_leader = item.id; }
    save(id).catch(() => {});
    (async () => {
      const settings = await agent(id);
      if (!settings || !CLAUDE_UUID.test(settings.claudeSessionId || '')) return finish(id, run, { spawnError: Object.assign(new Error('not selected'), { code: 'NOT_SELECTED' }) });
      // #24: turn boundary — no claude -p of this agent runs now, so an oversized session can be swapped for a new one.
      const rotated = typeof settings.rotate === 'function' ? await maybeRotate({ id, directory: settings.tools?.directory || path.join(workspaceRoot, id), sessionId: settings.claudeSessionId, projectsRoot: path.join(configDir, 'projects'), ...rotation,
        persist: async newId => { await settings.rotate(newId); settings.claudeSessionId = newId; } }).catch(error => { console.warn(JSON.stringify({ event: 'claude_session_rotate_failed', agent: id, error: String(error?.message || error).slice(0, 160) })); return null; }) : null;
      const first = transcript.started_session !== settings.claudeSessionId;
      const tools = settings.tools?.directory ? settings.tools : null;
      const system = [settings.instructions?.trim(), `Твоё имя: ${JSON.stringify(settings.title || 'Агент')}. Ты ${settings.isMain ? 'главный агент' : 'отдельный агент'} веб-панели студии. Общайся на русском.`,
        tools ? `У тебя есть инструменты Claude Code в рабочей папке ${tools.directory}: чтение файлов и поиск — без подтверждения; команды shell (кроме простых чтений), запись и изменение файлов, доступ в интернет — только после разрешения пользователя в веб-панели (если отказано — не обходи, сообщи). Доступ к VPS2 — как у OpenCode-агентов, через ssh из shell, с подтверждением. Задачи другим агентам: mcp__web__list_agents и mcp__web__send_message. Картинка для пользователя, когда так нагляднее: mcp__web__generate_image(prompt, format) — она сразу появится в этом чате; только в ответ на сообщение человека (не для переписки агентов, своих проверок и фоновых задач). Сообщай только о реально выполненных действиях.${tools.rules ? '\n\nОбязательные правила рабочей папки — ' + (tools.rules.match(/^### (.+)$/gm) || []).map(h => h.slice(4)).join(', ') + '. Claude Code загружает их сам; если их нет в контексте — прочитай эти файлы до начала работы.' : ''}`
          : 'В этой конфигурации у тебя нет инструментов: не утверждай, что выполнил действие на сервере, в файлах или во внешних сервисах. Если нужны действия, честно скажи об этом и предложи переключить агента на OpenCode.',
        // Навыки, выданные через «Обучение» (POST /api/teach/assign) — тела на каждом ходе.
        await assignedSkillsBlock(id)].filter(Boolean).join('\n\n');
      // Attachments are read by Claude itself with the Read tool (images are shown to the model; text as text).
      const withFiles = message => message.files?.length ? `${message.text || '(без текста)'}\n\nВложения пользователя (абсолютные пути): картинки и текст читай инструментом Read; архивы, книги, PDF, аудио/видео и другие файлы — подходящими командами (распаковать, конвертировать), не изменяя оригинал:\n${message.files.map(f => `- ${f.name} (${f.mime || 'application/octet-stream'}, ${f.size} байт): ${f.path}`).join('\n')}` : message.text;
      let input = withFiles(item);
      // Turn-crash guard (владелец 19.11): a message re-run after a server restart, a hang or --max-turns is NOT new.
      // The resumed session already holds the partial work, so the agent is told to continue, not to start over and
      // send its room_post / send_message replies a second time.
      const cut = [item, ...run.batch].find(m => m.restartRetries || m.idleRetries || m.turnRetries);
      const unsent = cut && [item, ...run.batch].find(m => m.unconfirmedSend);
      const resumeNote = cut ? `[АВТО] Ход по этому сообщению был прерван (${cut.restartRetries ? 'перезапуск сервера' : cut.idleRetries ? 'зависание без ответа' : 'лимит шагов'}). Это не новое сообщение: проверь по истории сессии, что уже сделано, НЕ отправляй повторно уже отправленные ответы (send_message, room_post) и продолжай с места остановки (шаг в status/active.py show, если список заведён).${unsent ? `\nПоследний вызов ${unsent.unconfirmedSend} прерван до ответа — отправка не подтверждена: проверь, дошло ли, и только если нет — отправь заново.` : ''}\n\n` : '';
      if (unsent) delete unsent.unconfirmedSend;
      if (run.batch.length) {
        // Human (chat) messages go first and are marked: they outrank agent messages queued earlier.
        const all = [item, ...run.batch], human = all.filter(m => m.kind === 'chat'), rest = all.filter(m => m.kind !== 'chat');
        const label = m => m.kind === 'chat' ? ` — ОТ ЧЕЛОВЕКА, ПРИОРИТЕТ: ответь на него первым. ${PERSONAL_RULE_LINE}` : '';
        input = `Пока ты работала, накопилось ${all.length} сообщений${human.length ? `, из них ${human.length} от человека (они первыми)` : ''}. Прочитай все (более поздние могут отменять или уточнять ранние; срочные — в первую очередь) и ответь одним ходом.\n\n${[...human, ...rest].map((message, index) => `--- Сообщение ${index + 1} из ${all.length}${label(message)} ---\n${withFiles(message)}`).join('\n\n')}`;
      }
      input = resumeNote + input;
      // Shared logical session: every turn gets exactly the messages this Claude session has not seen
      // (<shared-history>); legacy fallback: earlier OpenCode history once, on the first turn only.
      const context = settings.context ? String(await settings.context({ first }).catch(() => '') || '') : '';
      if (context.startsWith('<shared-history')) input = `${context}\n\nНовое сообщение:\n${input}`;
      else if (context.trim()) input = `Ниже сохранённая история этого агента до переключения на Claude Code. Учитывай её как контекст, не повторяй целиком.\n\n${context.slice(-30_000)}\n\nНовое сообщение:\n${input}`;
      if (rotated) input = `${rotated.note}\n\n${input}`;
      let args, cwd, extraEnv = {};
      if (tools) {
        run.token = randomBytes(24).toString('hex');
        run.autoApprove = typeof tools.autoApprove === 'function' ? tools.autoApprove : null;
        const mcp = { mcpServers: { web: { type: 'stdio', command: process.execPath, args: [TOOLS_MCP], env: { CLAUDE_TOOLS_WEB: webUrl, CLAUDE_TOOLS_AGENT: id, CLAUDE_TOOLS_TOKEN: run.token, CLAUDE_TOOLS_PUSH_OWNER: pushOwner() } } } };
        // --strict-mcp-config ignores the agent's own .mcp.json, so its MCP servers (e.g. REA)
        // would stay invisible. Merge them in; the reserved "web" server is never overridden.
        const own = await readFile(path.join(tools.directory, '.mcp.json'), 'utf8').then(raw => JSON.parse(raw)).catch(() => null);
        if (own && typeof own === 'object' && own.mcpServers && typeof own.mcpServers === 'object') {
          for (const [server, config] of Object.entries(own.mcpServers)) {
            if (server === 'web' || !config || typeof config !== 'object') continue;
            mcp.mcpServers[server] = config;
          }
        }
        args = ['-p', '--input-format', 'stream-json', ...STREAM_FLAGS, '--max-turns', '60', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--permission-prompt-tool', 'mcp__web__approve', '--allowedTools', SAFE_TOOLS.filter(tool => tool !== 'mcp__web__push_robert' || id === pushOwner()).join(','), '--append-system-prompt', system, ...(settings.model ? ['--model', settings.model] : []), first ? '--session-id' : '--resume', settings.claudeSessionId];
        cwd = tools.directory;
        extraEnv = { MCP_TOOL_TIMEOUT: String(permissionTimeoutMs + 60_000) };
        // Larger auto-compact window only for agents listed in CLAUDE_COMPACT_WIDE_IDS (comma-separated ids); default stays from settings.json.
        if (String(process.env.CLAUDE_COMPACT_WIDE_IDS ?? configured('compactWideIds', ['ses_noa048s4ir80q6fwo6xwyh2mv9', 'ses_agent_main_noa092531b835104b58593cdf9ad2f21']).join(',')).split(',').map(v => v.trim()).includes(id)) extraEnv.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(process.env.CLAUDE_COMPACT_WIDE_WINDOW || 150000);
      } else {
        args = ['-p', '--input-format', 'stream-json', ...STREAM_FLAGS, '--max-turns', '1', '--tools', '', '--strict-mcp-config', '--append-system-prompt', system, ...(settings.model ? ['--model', settings.model] : []), first ? '--session-id' : '--resume', settings.claudeSessionId];
        cwd = path.join(workspaceRoot, id);
        await mkdir(cwd, { recursive: true, mode: 0o700 });
      }
      if (run.stopped) return finish(id, run, { stopped: true });
      let child;
      // #34 Б: NOA_AGENT_ID → claude-slice кладёт ход в свой scope агента (noa-<id>-<pid>.scope, Bash — в tools 2G).
      try { child = spawnImpl(binary, args, { cwd, env: { ...env(), ...extraEnv, NOA_AGENT_ID: id }, stdio: ['pipe', 'pipe', 'pipe'] }); }
      catch (error) { return finish(id, run, { spawnError: error }); }
      // nice 10: claude делит CPUQuota cgroup с node — без этого цикл событий веба стоит 300–700 мс
      try { if (child.pid) setPriority(child.pid, 10); } catch {}
      run.child = child;
      let stdout = '', stderr = '';
      child.stdout.setEncoding?.('utf8');
      child.stdout.on('data', chunk => { if (!run.lastOut) healer.ok(id); run.lastOut = Date.now(); run.rearm?.(); const text = chunk.toString('utf8'); let useAt = -1; for (const m of text.matchAll(/"type":"tool_use"[^{}]*?"name":"([^"]{1,80})"/g)) { run.lastTool = m[1]; run.lastToolAt = Date.now(); useAt = m.index; } if (useAt >= 0) run.toolOpen = run.lastTool; if (text.lastIndexOf('"type":"tool_result"') > useAt) run.toolOpen = null; scanBackground(run, text); for (const part of text.split(/(?<=\n)/)) { if (!part) continue; run.outSeq = (run.outSeq || 0) + 1; if (NEW_TURN_LINE.test(part)) run.turnSeq = (run.turnSeq || 0) + 1; run.stream.push(part); } stdout = (stdout + text).slice(-262_144); });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-16_384); });
      child.on('error', error => finish(id, run, { spawnError: error }));
      child.on('close', code => finish(id, run, { code, stdout, stderr, first, settings }));
      // Idle timeout (Technik, 17.10.2026): the limit counts silence, not total process life. Any stdout and any injected
      // message restarts it; a hard cap of 6 h still ends a runaway process.
      const closeMs = Math.max(1000, Number(process.env.CLAUDE_CLOSE_TIMEOUT_MS) || 90_000), idleMs = tools ? toolTimeoutMs : timeoutMs, hardAt = Date.now() + 6 * 3_600_000;
      // T-IDLE-45: after the last `result` stdin is closed and the process must exit on its own; if it hangs, a short timer
      // (default 90 s) ends it instead of 45 min of silence, and the finished answer is still delivered (see finish()).
      const arm = () => { clearTimeout(run.timer); const wait = run.closing ? Math.min(idleMs, closeMs) : (run.lastOut ? idleMs : Math.min(idleMs, startSilenceMs)); run.timer = setTimeout(() => { run.timedOut = true; run.hangState = { closing: Boolean(run.closing), got_result: Boolean(run.resultAt), queue_len: run.queue?.length || 0, ...(run.lastOut ? {} : { no_output: true }) }; child.kill('SIGTERM'); const k = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000); k.unref?.(); }, Math.max(1, Math.min(wait, hardAt - Date.now()))); run.timer.unref?.(); };
      run.rearm = arm; arm();
      child.stdin.on('error', () => {});
      run.withFiles = withFiles; run.first = first; run.settings = settings; run.cwd = cwd; run.canInject = true;
      child.stdin.write(userLine(input));   // stdin stays open: new human messages are appended to this process; closed after the last result
    })().catch(error => finish(id, run, { spawnError: error }));
  }

  function finish(id, run, { code, stdout = '', stderr = '', spawnError, stopped, first, settings } = {}) {
    if (active.get(id) !== run) return;
    active.delete(id); clearTimeout(run.timer);
    settlePermissions(id, 'deny', 'Ход Claude Code завершён.');
    const transcript = transcripts.get(id);
    const { item } = run;
    armBackground(id, run);
    // координатор 28.12 (s42): the turn was cut inside send_message/room_post — the resumed turn is told the send is unconfirmed.
    if (/^mcp__web__(send_message|room_post)$/.test(run.toolOpen || '')) item.unconfirmedSend = run.toolOpen.slice('mcp__web__'.length);
    run.stream?.end();
    const parsed = run.stream?.result || null;
    if (contextGuard && guardAgents?.has(id) && parsed?.usage) {
      try { const d = contextGuard.decide(id, parsed.usage); if (d.action !== 'ok') onGuard?.({ id, ...d }); } catch {}
    }
    // Stored answer = exactly the streamed text (all text blocks); the final `result` only if nothing streamed.
    const streamed = run.stream?.text || '';
    const finalText = streamed.trim() ? streamed : (typeof parsed?.result === 'string' ? parsed.result.trim() : '');
    // A hang AFTER the final result (process did not exit) must not throw the finished answer away.
    const lateOk = run.timedOut && run.closing && Boolean(run.resultAt) && parsed && !parsed.is_error && finalText;
    const answer = !spawnError && !run.stopped && (!run.timedOut || lateOk) && (code === 0 || lateOk) && parsed && !parsed.is_error && finalText ? finalText : null;
    // A turn that ends without an answer keeps what the user already saw, marked as interrupted.
    const keepPartial = (note) => { if (streamed.trim()) transcript.messages.push({ id: run.replyId, role: 'assistant', reply_to: item.id, text: note ? `${streamed}\n\n⏹ ${note}` : streamed, created: Date.now(), status: 'interrupted' }); return Boolean(streamed.trim()); };
    clearTimeout(run.mergeTimer);
    if (run.merged && !streamed.trim()) {
      // P1 12.11: the remaining messages were answered inside the previous turn (turnResult); nothing to store or redeliver.
    } else if (shuttingDown && run.stopped && !stopped && (item.restartRetries || 0) < 2) {
      // №16: a web restart ended this turn (not the user): the same message goes back to the queue and the agent resumes after startup.
      item.restartRetries = (item.restartRetries || 0) + 1; item.status = 'queued'; item.requeuedAt = Date.now();
      keepPartial(null);
    } else if (run.stopped || stopped) {
      // A stop by the user is silent (owner 05.11): keep only the text already shown, no service note.
      item.status = 'interrupted';
      keepPartial(null);
    } else if (answer) {
      item.status = 'delivered';
      // P0 17.11.2026 (координатор): a successful turn clears the error-retry count so a later failure on this same
      // item (e.g. merged queue continuation) starts its own fresh turnErrorRetryMax window, not a stale one.
      if (item.errorRetries) item.errorRetries = 0;
      if (first && settings) transcript.started_session = settings.claudeSessionId;
      Promise.resolve(settings?.delivered?.()).catch(() => {});
      transcript.messages.push({ id: run.replyId, role: 'assistant', reply_to: item.id, text: answer, created: Date.now(), status: 'completed' });
      try { Promise.resolve(onReply?.({ id, messageId: run.replyId, text: answer, kind: item.kind })).catch(() => {}); } catch {}
    } else {
      let detail = '', healMs = 0;
      if (run.timedOut) {   // why it hung: last tool call and stderr tail go to the journal, a short reason into the message
        const idleS = Math.round((Date.now() - (run.lastOut || Date.now())) / 1000);
        detail = '';   // technical details (last tool, silence) stay in the journal only
        console.warn(JSON.stringify({ event: 'claude_idle_timeout', id, last_tool: run.lastTool || null, last_tool_age_s: run.lastToolAt ? Math.round((Date.now() - run.lastToolAt) / 1000) : null, ...(run.hangState || {}), answer_delivered: Boolean(lateOk), silent_s: run.lastOut ? Math.round((Date.now() - run.lastOut) / 1000) : null, since_start_s: Math.round((Date.now() - run.startedAt) / 1000), ...(slicePressure(healCgroup) || {}), stderr_tail: String(stderr).slice(-400) }));
        if (!run.stopped && !run.lastOut) healMs = healer.hang(id);
      }
      const message = claudeErrorMessage({ code, stdout: parsed?.result ?? stdout, stderr, timedOut: run.timedOut, spawnError, detail });
      if (!run.timedOut) {   // root cause of «не авторизован» etc.: masked stdout/stderr tails go to the journal only
        const mask = v => String(v ?? '').replace(/sk-ant-[A-Za-z0-9_\-]+/g, 'sk-ant-***').replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer ***').slice(-1000);
        console.warn(JSON.stringify({ event: 'claude_turn_error', id, code, message, stdout_tail: mask(parsed?.result ?? stdout), stderr_tail: mask(stderr) }));
      }
      // A resumable session that disappeared is recreated with the same ID once.
      if (!first && /не найдена/.test(message) && !item.recreated) {
        Promise.resolve(settings?.lost?.()).catch(() => {});
        transcript.started_session = null; item.status = 'queued'; item.recreated = true;
      } else if (parsed?.subtype === 'error_max_turns' && !run.stopped && (item.turnRetries || 0) < 3) {
        // Hit --max-turns: the session is saved, so the same message is re-queued and the agent resumes instead of going silent.
        // P2 24.12.2026 (координатор): a first turn that hits max_turns still CREATED the session but never set started_session
        // (that only happens on success, line ~609), so the re-queue relaunched with --session-id into an id that now
        // exists → «already in use» → turnLost. Pin it here so the continuation resumes, exactly like a successful turn.
        if (first && settings) transcript.started_session = settings.claudeSessionId;
        item.turnRetries = (item.turnRetries || 0) + 1; item.status = 'queued';
        console.warn(JSON.stringify({ event: 'claude_max_turns_resume', id, retry: item.turnRetries }));
        keepPartial(null);
      } else if (run.timedOut && !run.stopped && healMs && (item.healRetries || 0) < healDelaysMs.length) {
        // #33: start hangs in a row (slice under memory pressure) → the healer reclaimed memory; the same message waits
        // healMs and runs again. These retries do not use up idleRetries; the main agent is told by onHeal, not onTurnStall.
        item.healRetries = (item.healRetries || 0) + 1; item.status = 'interrupted'; item.healHold = true;
        console.warn(JSON.stringify({ event: 'claude_heal_resume', id, retry: item.healRetries, delay_ms: healMs }));
        keepPartial(null);
        const holdTimer = setTimeout(() => {
          if (!item.healHold || item.status !== 'interrupted') return;
          delete item.healHold; item.status = 'queued'; item.requeuedAt = Date.now();
          save(id).catch(() => {}).finally(() => { bus.publish(id, 'refresh', {}); setImmediate(pump); });
        }, healMs);
        holdTimer.unref?.();
      } else if (run.timedOut && !run.stopped && (item.idleRetries || 0) < 2) {
        // Hang without an answer: the session is saved, so the same message is re-queued and the agent continues instead of being dropped.
        item.idleRetries = (item.idleRetries || 0) + 1; item.status = 'queued';
        console.warn(JSON.stringify({ event: 'claude_idle_resume', id, retry: item.idleRetries }));
        try { Promise.resolve(onTurnStall?.({ id, messageId: item.id, kind: item.kind, retry: item.idleRetries, no_output: !run.lastOut, since_start_s: Math.round((Date.now() - run.startedAt) / 1000) })).catch(() => {}); } catch {}
        keepPartial(null);
      } else if (settings && /уже создана/.test(message) && (item.resumeLockRetries || 0) < 3) {
        // «already in use»: a conversation with this session id already exists (an earlier first turn created it — e.g.
        // one interrupted, or one that hit max_turns and so never set started_session on success), so a relaunch still
        // passing --session-id into an existing id loops this error. Pin started_session → the relaunch resumes it, and
        // re-queue. P2 24.12.2026 (координатор): dropped the old `first`/`!item.recreated` gates — item.recreated belongs to
        // the «не найдена» recreate path (627) and, once spent there, used to leave this turn with no recovery → turnLost
        // (observed: ses c2413eef, session b63911fb). Bounded by its own counter so a genuinely held session fails cleanly.
        item.resumeLockRetries = (item.resumeLockRetries || 0) + 1;
        transcript.started_session = settings.claudeSessionId;
        // finding 4/6 (agy-ревью 30.12): помечаем и batch/queue-соседей — ниже (843) им выставят 'interrupted'. resumeHold
        // даёт их восстановление при рестарте (1000) наравне с ходом, resumeLockRetries гасит ложное «не доставлено» (417).
        for (const m of [...(run.batch || []), ...(run.queue || [])]) { m.resumeHold = true; m.resumeLockRetries = (m.resumeLockRetries || 0) + 1; }
        // finding 2 (agy-ревью 30.12): раньше повтор ставился мгновенно (status='queued') — прежний процесс этой сессии
        // мог ещё не выйти, и --resume поднимал ВТОРОЙ на том же jsonl (дубли/порча истории), плюс жёг burst впустую.
        // Теперь пауза resumeLockBackoffMs·попытка (>5 c SIGKILL-грейса): держим ход 'interrupted', затем возвращаем
        // в очередь и сам ход, и его batch/queue-соседей (их статус к этому моменту тоже стал 'interrupted' ниже).
        const lockDelayMs = resumeLockBackoffMs * item.resumeLockRetries;
        item.status = 'interrupted'; item.resumeHold = true;
        console.warn(JSON.stringify({ event: 'claude_resume_existing', id, retry: item.resumeLockRetries, delay_ms: lockDelayMs }));
        keepPartial(null);
        const lockTimer = setTimeout(() => {
          if (!item.resumeHold || item.status !== 'interrupted') return;
          for (const m of [item, ...(run.batch || []), ...(run.queue || [])]) { if (m.status === 'interrupted') m.status = 'queued'; delete m.resumeHold; }
          item.requeuedAt = Date.now();
          save(id).catch(() => {}).finally(() => { bus.publish(id, 'refresh', {}); setImmediate(pump); });
        }, lockDelayMs);
        lockTimer.unref?.();
      } else if (!spawnError && !run.stopped && (message === 'Claude Code завершил запрос с ошибкой.' || message === 'Claude Code не вернул ответ.') && (item.errorRetries || 0) < turnErrorRetryMax) {
        // Only the generic fallback (no specific cause recognised — auth/rate-limit/session-lost/max-turns all
        // have their own branches above and must fail or resume on their own terms, not loop here) is retried.
        // P0 17.11.2026 (владелец через координатора): любая другая ошибка хода (например, MCP web не успел подключиться
        // за MCP_TIMEOUT, из-за чего пропал permission-prompt-tool mcp__web__approve) раньше тихо завершала
        // агента — теперь ход продолжается той же сессией (--resume) после паузы, вместо отказа человеку.
        const retry = (item.errorRetries || 0) + 1;
        const span = Math.max(1, turnErrorRetryDelayMaxMs - turnErrorRetryDelayMinMs);
        const delayMs = turnErrorRetryDelayMinMs + Math.floor(Math.random() * span);
        console.warn(JSON.stringify({ event: 'claude_error_resume', id, retry, retry_max: turnErrorRetryMax, delay_ms: delayMs, message }));
        item.status = 'interrupted';
        keepPartial(`Повтор через ${Math.round(delayMs / 1000)} с (попытка ${retry}/${turnErrorRetryMax}): ${message}`);
        const retryTimer = setTimeout(() => {
          const liveTranscript = transcripts.get(id);
          if (!liveTranscript) return;
          liveTranscript.messages.push({ id: `msg_claude_${randomUUID().replaceAll('-', '')}`, role: 'user', kind: item.kind, text: '[АВТО] предыдущий ход упал с ошибкой, продолжай с места остановки.', created: Date.now(), status: 'queued', errorRetries: retry });
          save(id).catch(() => {}).finally(() => { bus.publish(id, 'refresh', {}); setImmediate(pump); });
        }, delayMs);
        retryTimer.unref?.();
      } else {
        item.status = 'failed';
        if (!run.stopped) turnLost(id, item, message);
        keepPartial('Ответ прерван: ' + message);
        transcript.messages.push({ id: `msg_claude_${randomUUID().replaceAll('-', '')}`, role: 'system', reply_to: item.id, text: `⚠ ${message}`, created: Date.now(), status: 'failed' });
      }
    }
    // A failed write must not crash the server with an unhandled rejection. Clients reload the history
    // after the save (refresh), so the streamed message is replaced by the stored one with the same ID.
    for (const message of run.batch || []) message.status = item.status === 'delivered' ? 'delivered' : item.status === 'failed' ? 'failed' : item.status === 'interrupted' ? 'interrupted' : 'queued';
    for (const message of run.queue || []) message.status = item.status === 'interrupted' ? 'interrupted' : item.status === 'failed' ? 'failed' : 'queued';
    const ok = item.status === 'delivered';
    save(id).catch(() => {}).finally(() => {
      bus.status(id, ok || item.status === 'queued' ? (item.status === 'queued' ? 'queued' : 'idle') : item.status === 'interrupted' ? 'idle' : 'error', ok ? 'Готово' : item.status === 'interrupted' ? 'Остановлено' : item.status === 'queued' ? 'Сообщение в очереди' : 'Ошибка выполнения');
      bus.publish(id, 'refresh', {});
      setImmediate(pump);
    });
  }

  let account;
  return {
    // T-MCP-403 (11.11.2026): claude runs in noa-agents.slice (claude-slice), so a web restart no longer kills it;
    // an orphaned turn then gets 403 on every MCP call (its token lived in the old process). On SIGTERM end the turns
    // ourselves: SIGTERM, SIGKILL after graceMs; no new turn starts after this.
    shutdown(graceMs = 5000) {
      shuttingDown = true;
      const children = [...active.values()].map(run => { run.stopped = true; return run.child; }).filter(child => child && child.exitCode == null && child.signalCode == null);
      for (const child of children) { try { child.kill('SIGTERM'); } catch {} }
      return Promise.all(children.map(child => new Promise(resolve => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, graceMs);
        child.once('close', () => { clearTimeout(timer); resolve(); });
      })));
    },
    // Connect the chat SSE bus (created after the chat sessions in server.mjs).
    setEvents(value) { events = value; },
    setSleepHook(fn) { sleepHook = typeof fn === 'function' ? fn : null; },
    // T-SLEEP-1: a separate one-shot Claude process (sleep session) with the same auth/config as agent turns.
    spawnCli(args, { cwd, env: extraEnv = {} } = {}) { return spawnImpl(binary, args, { cwd, env: { ...env(), ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] }); },
    binary, configDir,
    enqueue,
    isRunning: id => active.has(id),
    maxConcurrent,
    slots,
    // True when this agent ever had a Claude turn; used to keep it visible after switching back.
    async known(id) { return (await load(id)).messages.length > 0; },
    async busy(id) { return active.has(id) || (await load(id)).messages.some(item => item.status === 'queued'); },
    // Only loggedIn/authMethod are parsed from the CLI; credentials are never read here.
    // `claude auth status` starts the whole CLI: under CPU starvation it hit the 10 s timeout on every cache miss, so
    // /api/chat/models took 9.9 s and showed Claude as unavailable (30.12). Now: a known answer is returned at once and
    // refreshed in the background; «logged in» is kept 5 min, «not logged in»/unknown 15 s; a timeout never replaces it.
    account() {
      const now = Date.now();
      if (account?.until > now || account?.refreshing) return account.value;
      const known = account?.known;
      const check = () => new Promise(resolve => {
        let child, output = '';
        const done = result => { clearTimeout(timer); resolve(result); };
        const timer = setTimeout(() => { child?.kill('SIGTERM'); done({ installed: true, connected: null }); }, 10_000);
        try { child = spawnImpl(binary, ['auth', 'status'], { cwd: home, env: env(), stdio: ['ignore', 'pipe', 'pipe'] }); }
        catch (error) { return done({ installed: error.code !== 'ENOENT', connected: null }); }
        child.stdout.on('data', chunk => { output = (output + chunk.toString('utf8')).slice(-65_536); });
        child.stderr.on('data', () => {});
        child.on('error', error => done({ installed: error.code !== 'ENOENT', connected: null }));
        child.on('close', () => {
          const start = output.lastIndexOf('\n{');
          let data = null;
          try { data = JSON.parse(output.slice(start < 0 ? output.indexOf('{') : start + 1)); } catch {}
          done({ installed: true, connected: typeof data?.loggedIn === 'boolean' ? data.loggedIn : null, ...(data?.loggedIn && typeof data.authMethod === 'string' ? { auth_method: data.authMethod.slice(0, 40) } : {}) });
        });
      });
      const fresh = check().then(result => {
        const keep = result.connected === null && known ? known : result;
        account = { until: Date.now() + (keep.connected === true ? 300_000 : 15_000), value: Promise.resolve(keep), known: keep.connected === null ? known : keep };
        return keep;
      });
      account = { until: 0, value: known ? Promise.resolve(known) : fresh, known, refreshing: true };
      return account.value;
    },
    runningIds: () => [...active.keys()],
    // Outcome of the agent's latest Claude turn for status badges: failed -> error, interrupted.
    async lastOutcome(id) {
      if (!(await this.known(id).catch(() => false))) return null;
      const last = (await load(id)).messages.findLast(item => item.role === 'user');
      return last ? last.status : null;
    },
    async stop(id) {
      const run = active.get(id);
      // #33: a stop during the heal pause cancels the pending retry.
      const held = (transcripts.get(id)?.messages || []).filter(message => message.healHold);
      if (!run && held.length) { for (const message of held) delete message.healHold; await save(id).catch(() => {}); return { stopped: true }; }
      if (!run) fail(409, 'Сейчас у этого агента нет активного запроса Claude Code.');
      run.stopped = true;
      settlePermissions(id, 'deny', 'Пользователь остановил ход.');
      run.child?.kill('SIGTERM');
      if (!run.child) finish(id, run, { stopped: true });
      return { stopped: true };
    },
    // `tail`: the live chat window needs only the newest messages; a long transcript (tens of thousands) is not
    // rebuilt in full on every save (P0 10.12: event loop at 100 %). The view of the last `tail` messages is
    // flagged `partial`; older pages and other readers keep the full view.
    async history(id, { tail = 0 } = {}) {
      const transcript = await load(id);
      const revision = revisions.get(id) || 0, count = transcript.messages.length;
      const partial = tail > 0 && count > tail, cache = partial ? tailViews : views;
      let view = cache.get(id);
      if (view?.transcript !== transcript || view.revision !== revision || view.count !== count || (partial && view.tail !== tail)) { view = { transcript, revision, count, tail, ...buildHistory(partial ? { messages: tailMessages(transcript.messages, tail) } : transcript) }; cache.set(id, view); }
      return { messages: view.messages, pending: view.pending, activity: active.has(id) ? 'running' : view.pending ? 'queued' : 'idle', permissions: this.permissions(id), revision: `${revision}:${count}`, ...(partial ? { partial: true } : {}) };
    },
    // ---- tool mode: permission prompts answered in the web panel ----
    // Only the running turn's own MCP server holds its token; the comparison is constant-time.
    /** The running turn was started by the user's own chat message (not an agent message, a room or background work). */
    userTurn(id) { const run = active.get(id); return Boolean(run) && [run.item, ...(run.batch || []), ...(run.queue || [])].some(m => m?.kind === 'chat'); },
    tokenValid(id, token) {
      const run = active.get(id);
      if (!run?.token || typeof token !== 'string' || token.length !== run.token.length) return false;
      return timingSafeEqual(Buffer.from(token), Buffer.from(run.token));
    },
    permissions(id) { return (permissions.get(id) || []).map(({ id: pid, action, resources, message }) => ({ id: pid, action, resources, ...(message ? { message } : {}) })); },
    // Creates a prompt for the running turn and returns its ID at once; the MCP server then polls
    // permissionResult() with short waits (HTTP requests stay short; the decision is kept until read).
    requestPermission(id, { tool_name, input }) {
      if (!active.has(id)) return { id: null, decision: { behavior: 'deny', message: 'Нет активного хода.' } };
      // Allow-all mode: approved without the panel button; audit line without command text (may hold secrets).
      if (active.get(id).autoApprove?.()) {
        console.log(JSON.stringify({ event: 'claude_permission', agent: id, tool: String(tool_name).slice(0, 80), decision: 'auto_allow', at: new Date().toISOString() }));
        return { id: null, decision: { behavior: 'allow' } };
      }
      const list = permissions.get(id) || [];
      if (list.length >= 5) return { id: null, decision: { behavior: 'deny', message: 'Слишком много ожидающих разрешений.' } };
      let resolve; const result = new Promise(r => { resolve = r; });
      const item = { id: 'per_claude_' + randomUUID().replaceAll('-', ''), ...describeTool(tool_name, input), resolve, result };
      item.timer = setTimeout(() => { permissions.set(id, (permissions.get(id) || []).filter(x => x !== item)); resolve({ behavior: 'deny', message: 'Нет ответа пользователя: действие не выполнено.' }); }, permissionTimeoutMs);
      item.timer.unref?.();
      decisions.set(item.id, { agent: id, result });
      result.then(() => setTimeout(() => decisions.delete(item.id), 5 * 60_000).unref?.());
      permissions.set(id, [...list, item]);
      return { id: item.id };
    },
    async permissionResult(id, permissionId, waitMs = 50_000) {
      const entry = decisions.get(permissionId);
      if (!entry || entry.agent !== id) return { behavior: 'deny', message: 'Запрос разрешения не найден.' };
      let timer;
      const value = await Promise.race([entry.result, new Promise(r => { timer = setTimeout(() => r(null), waitMs); })]);
      clearTimeout(timer);
      return value ?? { pending: true };
    },
    replyPermission(id, { id: permissionId, decision }) {
      const list = permissions.get(id) || [];
      const item = list.find(x => x.id === permissionId);
      if (!item) fail(404, 'Запрос уже закрыт или не принадлежит этой сессии.');
      clearTimeout(item.timer);
      permissions.set(id, list.filter(x => x !== item));
      item.resolve(decision === 'once' ? { behavior: 'allow' } : { behavior: 'deny', message: 'Пользователь отклонил действие.' });
      return { replied: true };
    },
    async reply(id, promptId) {
      const transcript = await load(id);
      const prompt = transcript.messages.find(item => item.id === promptId && item.role === 'user');
      if (!prompt || !['delivered', 'failed', 'interrupted'].includes(prompt.status)) return null;
      // A failed or stopped turn is reported honestly instead of leaving the room waiting forever.
      // A silent stop has no system note: the room gets the text already shown, if any.
      const roles = prompt.status === 'delivered' ? ['assistant'] : prompt.status === 'interrupted' ? ['system', 'assistant'] : ['system'];
      return transcript.messages.findLast(item => item.reply_to === (prompt.batch_leader || promptId) && roles.includes(item.role))?.text ?? null;
    },
    async prompt(id, promptId) {
      return (await load(id)).messages.find(item => item.id === promptId && item.role === 'user') || null;
    },
    async resume() {
      // A restart interrupts a running CLI; queued messages continue in order.
      let names = [];
      try { names = await readdir(dataDir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (const name of names) {
        const id = name.endsWith('.json') ? name.slice(0, -5) : '';
        if (!SESSION_ID.test(id)) continue;
        const transcript = await load(id);
        let changed = false;
        for (const item of transcript.messages.filter(message => message.status === 'running' || (message.status === 'interrupted' && (message.healHold || message.resumeHold)))) {
          // №16: a turn cut by the restart goes back to the queue (twice at most) instead of being dropped silently.
          // finding 4 (agy-ревью 30.12): resumeHold входит сюда наравне с healHold — иначе ход, пойманный рестартом в
          // окне backoff «уже создана» (6–18 c), навсегда застревал бы 'interrupted' (lockTimer при рестарте теряется).
          if ((item.restartRetries || 0) < 2) { item.restartRetries = (item.restartRetries || 0) + 1; item.status = 'queued'; item.requeuedAt = Date.now(); delete item.batch_leader; delete item.healHold; delete item.resumeHold; } else { item.status = 'interrupted'; delete item.resumeHold; turnLost(id, item, 'ход прерван перезапусками сервера 3 раза подряд'); }
          changed = true;
          // Silent (owner 05.11): the restart notice goes to service broadcasts, not into the chat feed.
        }
        if (changed) await save(id);
      }
      pump();
    },
    async forget(id) {
      const run = active.get(id);
      if (run) { run.stopped = true; run.child?.kill('SIGTERM'); active.delete(id); clearTimeout(run.timer); }
      transcripts.delete(id);
      await (writes.get(id) || Promise.resolve());
      savers.get(id)?.dispose(); savers.delete(id); writes.delete(id);
      await store.remove(fileOf(id));
      await rm(path.join(workspaceRoot, id), { recursive: true, force: true });
    },
  };
}

// Same chat surface as createOpenCodeChat, so existing routes keep exact addressing.
export function createClaudeChat({ sessionId, runner, openCode, tools = () => false }) {
  // Earlier OpenCode history stays visible; it changes rarely while Claude is selected.
  // Stale-while-revalidate: after the first load an expired copy is returned at once and refreshed in the background.
  let before, refreshing, merged;
  function previous() {
    if (before?.until > Date.now()) return before.value;
    refreshing ||= (async () => {
      let value = null;
      try { value = await openCode?.history(); } catch {}
      before = { until: Date.now() + 30_000, value };
      refreshing = null;
      return value;
    })();
    return before ? before.value : refreshing;
  }
  return {
    engine: 'claude',
    async history() {
      const [own, before] = await Promise.all([runner.history(sessionId), previous()]);
      if (merged?.own !== own.messages || merged.before !== before) merged = { own: own.messages, before, messages: [...(before?.messages ?? []), ...own.messages].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id)) };
      const { messages } = merged;
      return { connected: true, engine: 'claude', messages, pending: own.pending, permissions: own.permissions || [], forms: [], activity: own.activity, history_limited: Boolean(before?.history_limited || !before) };
    },
    async replyPermission(input) {
      if (typeof runner.replyPermission !== 'function') fail(404, 'Запрос уже закрыт или не принадлежит этой сессии.');
      return runner.replyPermission(sessionId, input);
    },
    async send({ request_id, text, files = [] }) {
      if (files.length) checkClaudeFiles(files, { tools: Boolean(await tools()) });
      const item = await runner.enqueue(sessionId, { messageId: `msg_chat_${request_id.replaceAll('-', '')}`, text, files });
      return { id: item.id, role: 'user', text: item.text, files: publicFiles(item.files), created: item.created, status: item.status === 'queued' ? 'queued' : 'delivered' };
    },
    async validateFiles(files) { checkClaudeFiles(files, { tools: Boolean(await tools()) }); },
    async models() { return { engine: 'claude', models: [], current: null }; },
    async switchModel() { fail(400, 'Для Claude Code модель управляется подпиской Anthropic. Переключите агента на OpenCode, чтобы выбрать модель.'); },
    async capabilities() {
      const withTools = Boolean(await tools());
      return { text: true, image_input: withTools, image_output: false, video_output: false, audio_output: false, models_checked: 0, output_modalities: ['text'], note: withTools ? 'Claude Code с инструментами: вложения (изображения и текстовые файлы) читает сам через Read.' : 'Claude Code в этой панели работает в текстовом режиме без инструментов.' };
    },
    async replyForm() { fail(404, 'У Claude Code нет открытых вопросов.'); },
    stop: () => runner.stop(sessionId),
  };
}
