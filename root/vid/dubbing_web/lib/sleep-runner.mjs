// T-SLEEP-1: контроллер сна. Снимок памяти → отдельная сессия Claude Code (новый session-id, рабочая сессия агента не трогается)
// → проверка правила нетто (−30% к MEMORY.md + индекс mem.py + карточка, карточка ≤ 2 КБ) → провал/прерывание = откат из снимка
// → пробуждение с «утренней сводкой». Трогает только память самого агента (пути из профиля), чужое — нет.
import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, rmSync, statSync, readdirSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { morningSummary } from './sleep.mjs';

export const SLEEP_AGENTS_FILE = process.env.SLEEP_AGENTS_FILE || '/root/.config/noa/sleep-agents.json';
// Бюджет сна — сумма input+output по ходам (без cache_read/cache_creation: там ~30K фиксированного промпта claude-cli каждый ход);
// на агента — token_limit в sleep-agents.json. Отдельно сторож окна контекста одного хода.
const TOKEN_LIMIT = 35_000;
const CONTEXT_LIMIT = 80_000;
const RUN_TIMEOUT_MS = 40 * 60_000;
const CARD_MAX = 2048;

const size = file => { try { return statSync(file).size; } catch { return 0; } };
const stamp = ms => new Date(ms).toISOString().replace(/[:.]/g, '-');
const projectDir = dir => '/root/.claude/projects/' + String(dir).replace(/[^a-zA-Z0-9]/g, '-');

// Paths of one agent's own memory. statusRoot/claudeRoot are parameters so tests run on copies (like MEM_ROOT in mem.py).
export function agentPaths({ id, mem, directory, claudeSessionId, statusRoot = '/opt/noa/status', memoryDir = null }) {
  const cards = (() => { try { return JSON.parse(readFileSync(path.join(statusRoot, 'context', 'INDEX.json'), 'utf8')); } catch { return {}; } })();
  const key = id.replace(/^ses_agent_/, '');
  const entry = cards[key] || Object.values(cards).find(card => card?.session && card.session === claudeSessionId);
  return {
    memDir: path.join(statusRoot, 'memory', mem),
    activeFile: path.join(statusRoot, 'active', `${mem}.json`),
    card: entry?.card ? path.join(statusRoot, 'context', entry.card) : null,
    memoryDir: memoryDir || path.join(projectDir(directory), 'memory'),
  };
}

// Bytes of the persistent base loaded on every start: MEMORY.md + mem.py index + card.
export function baseBytes(paths) {
  const memory = size(path.join(paths.memoryDir, 'MEMORY.md'));
  const index = size(path.join(paths.memDir, 'INDEX.md'));
  const card = paths.card ? size(paths.card) : 0;
  return { memory, index, card, total: memory + index + card };
}

export function snapshot(paths, dest) {
  mkdirSync(dest, { recursive: true });
  const items = [];
  for (const [name, src] of [['memDir', paths.memDir], ['memoryDir', paths.memoryDir], ['activeFile', paths.activeFile], ['card', paths.card]]) {
    if (!src || !existsSync(src)) { items.push({ name, src, absent: true }); continue; }
    cpSync(src, path.join(dest, name), { recursive: true, preserveTimestamps: true });
    items.push({ name, src });
  }
  writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({ at: new Date().toISOString(), items }, null, 1));
  return items;
}

// Exact restore of the snapshot: directories are replaced as a whole (files created during sleep go away).
export function undo(dest) {
  const { items } = JSON.parse(readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
  for (const item of items) {
    if (!item.src) continue;
    rmSync(item.src, { recursive: true, force: true });
    if (!item.absent) cpSync(path.join(dest, item.name), item.src, { recursive: true, preserveTimestamps: true });
  }
  return items.length;
}

// Files the sleep asked to remove: only inside the agent's own memory dirs, after realpath (no ../, no symlink escape).
export function safeRemove(paths, list = []) {
  const roots = [paths.memDir, paths.memoryDir].filter(Boolean).map(root => { try { return realpathSync(root); } catch { return null; } }).filter(Boolean);
  const removed = [];
  for (const file of list.slice(0, 200)) {
    let real; try { real = realpathSync(String(file)); } catch { continue; }
    if (!roots.some(root => real.startsWith(root + path.sep)) || /(^|\/)(INDEX|MEMORY)\.md$/.test(real) || statSync(real).isDirectory()) continue;
    rmSync(real, { force: true }); removed.push(real);
  }
  return removed;
}

export function sleepPrompt({ title, mem, paths, reportFile, planFile, before, minCut, template }) {
  const vars = { TITLE: title, MEM: mem, MEM_DIR: paths.memDir, MEMORY_DIR: paths.memoryDir, CARD: paths.card || '(нет карточки)',
    ACTIVE: paths.activeFile, REPORT: reportFile, PLAN: planFile, BEFORE: String(before.total), TARGET: String(Math.floor(before.total * (1 - minCut))), CARD_MAX: String(CARD_MAX) };
  return template.replace(/\{\{(\w+)\}\}/g, (all, key) => vars[key] ?? all);
}

export function createSleepController({
  state, spawnCli, deliver, profile,
  statusRoot = '/opt/noa/status', agentsFile = SLEEP_AGENTS_FILE,
  promptFile = path.join(statusRoot, 'sleep', 'prompt.md'),
  now = () => Date.now(), log = (...args) => console.warn(...args), timeoutMs = RUN_TIMEOUT_MS, tokenLimit = TOKEN_LIMIT, contextLimit = CONTEXT_LIMIT,
} = {}) {
  const runs = new Map();   // id → { child, timer, maxContext, spent, killedFor }
  const agents = () => { try { return JSON.parse(readFileSync(agentsFile, 'utf8')); } catch { return {}; } };

  async function resolve(id) {
    const conf = agents()[id];
    if (!conf?.mem || !/^[a-z0-9_-]{1,40}$/.test(conf.mem)) throw Object.assign(new Error('Агент не подключён ко сну (нет записи в sleep-agents.json).'), { status: 400 });
    const info = await profile(id);
    if (!info) throw Object.assign(new Error('Неизвестный агент.'), { status: 404 });
    if (info.isMain) throw Object.assign(new Error('Сон главного агента — второй этап (замещение Замом), пока не включён.'), { status: 400 });
    if (info.engine !== 'claude') throw Object.assign(new Error('Пилот сна — только для агентов на Claude Code.'), { status: 400 });
    const paths = agentPaths({ id, mem: conf.mem, directory: info.directory, claudeSessionId: info.claudeSessionId, statusRoot, memoryDir: conf.memory_dir || null });
    const limit = Number.isInteger(conf.token_limit) && conf.token_limit >= 10_000 && conf.token_limit <= 500_000 ? conf.token_limit : tokenLimit;
    return { conf, info, paths, minCut: Number.isFinite(conf.min_cut) ? conf.min_cut : 0.3, limit };
  }

  async function start(id, { wake_at = null } = {}) {
    const { conf, info, paths, minCut, limit } = await resolve(id);
    if (runs.has(id) || state.isAsleep(id)) throw Object.assign(new Error('Агент уже спит.'), { status: 409 });
    const ts = stamp(now());
    const backup = path.join(statusRoot, 'sleep-backup', conf.mem, ts);
    const reportFile = path.join(statusRoot, 'sleep-reports', `${conf.mem}-${ts}.md`);
    const planFile = path.join(statusRoot, 'sleep-reports', `${conf.mem}-${ts}.json`);
    mkdirSync(path.dirname(reportFile), { recursive: true });
    state.start(id, { name: info.title, wake_at });
    try {
      const before = baseBytes(paths);
      snapshot(paths, backup);
      const sessionId = randomUUID();
      state.patch(id, { phase: 'сжатие', backup, report: reportFile, plan: planFile, before, session_id: sessionId });
      const prompt = sleepPrompt({ title: info.title, mem: conf.mem, paths, reportFile, planFile, before, minCut, template: readFileSync(promptFile, 'utf8') });
      const own = [paths.memDir, paths.memoryDir].map(dir => `//${dir.replace(/^\//, '')}/**`);
      const files = [paths.card, reportFile, planFile, paths.activeFile].filter(Boolean).map(file => `//${file.replace(/^\//, '')}`);
      const tools = ['Read', 'Glob', 'Grep', ...own.flatMap(p => [`Write(${p})`, `Edit(${p})`]), ...files.flatMap(p => [`Write(${p})`, `Edit(${p})`]),
        'Bash(python3 /opt/noa/status/mem.py:*)', 'Bash(python3 /opt/noa/status/active.py:*)', 'Bash(tail:*)', 'Bash(wc:*)'];
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--session-id', sessionId, '--max-turns', '40',
        '--strict-mcp-config', '--allowedTools', tools.join(','),
        '--append-system-prompt', 'Ты в режиме сна: никаких сообщений другим агентам, никаких правок вне своей памяти. Работай только по инструкции сна.'];
      const child = spawnCli(args, { cwd: info.directory, env: { AGENT_NAME: conf.mem } });
      const run = { child, maxContext: 0, spent: 0, turns: new Map(), killedFor: null, buffer: '' };
      runs.set(id, run);
      state.patch(id, { run_pid: child.pid || null });
      child.stdout?.on('data', chunk => {
        run.buffer += chunk;
        let nl;
        while ((nl = run.buffer.indexOf('\n')) >= 0) {
          const line = run.buffer.slice(0, nl); run.buffer = run.buffer.slice(nl + 1);
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          const u = ev?.type === 'assistant' ? ev.message?.usage : null;
          if (u) {
            const context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
            run.maxContext = Math.max(run.maxContext, context);
            // Одно сообщение приходит несколькими событиями с той же usage — считаем по message.id один раз.
            const key = ev.message.id || `#${run.turns.size}`;
            run.spent += Math.max(0, (u.input_tokens || 0) + (u.output_tokens || 0) - (run.turns.get(key) || 0));
            run.turns.set(key, Math.max(run.turns.get(key) || 0, (u.input_tokens || 0) + (u.output_tokens || 0)));
            const over = run.spent > limit ? `лимит токенов ${limit}` : context > contextLimit ? `лимит окна контекста ${contextLimit}` : null;
            if (over && !run.killedFor) { run.killedFor = over; try { child.kill('SIGTERM'); } catch {} }
          }
          if (ev?.type === 'result') run.result = ev;
        }
      });
      child.stderr?.on('data', () => {});
      run.timer = setTimeout(() => { if (!run.killedFor) { run.killedFor = 'таймаут сна'; try { child.kill('SIGTERM'); } catch {} } }, timeoutMs);
      run.timer.unref?.();
      child.on('exit', code => { clearTimeout(run.timer); finishRun(id, code).catch(error => log(JSON.stringify({ event: 'sleep_finish_error', id, error: String(error?.message || error) }))); });
      child.on('error', error => { run.killedFor = run.killedFor || `запуск: ${error.message}`; });
      log(JSON.stringify({ event: 'sleep_start', id, mem: conf.mem, pid: child.pid, before: before.total }));
      return state.get(id);
    } catch (error) {
      runs.delete(id);
      if (existsSync(path.join(backup, 'manifest.json'))) { try { undo(backup); } catch {} }
      state.finish(id);
      throw error;
    }
  }

  // The sleep process ended: check the net rule, apply removals or roll back, then wake.
  async function finishRun(id, code) {
    const run = runs.get(id); runs.delete(id);
    const st = state.get(id);
    if (!st || run?.interrupted) return;   // already woken (human) — wake() did the rollback
    const { paths, minCut } = await resolve(id);
    let verdict = 'ok';
    let removed = [];
    if (run?.killedFor) verdict = run.killedFor;
    else if (code !== 0 || run?.result?.is_error) verdict = `сессия сна завершилась с ошибкой (код ${code})`;
    else {
      try { removed = safeRemove(paths, JSON.parse(readFileSync(st.plan, 'utf8')).remove || []); } catch {}
      const after = baseBytes(paths);
      const cut = st.before.total ? 1 - after.total / st.before.total : 0;
      state.patch(id, { after, cut: Math.round(cut * 1000) / 10 });
      if (cut < minCut) verdict = `сокращение ${Math.round(cut * 100)}% меньше порога ${Math.round(minCut * 100)}%`;
      else if (after.card > CARD_MAX) verdict = `карточка ${after.card} Б больше ${CARD_MAX}`;
    }
    if (verdict !== 'ok') { undo(st.backup); removed = []; }
    const report = (() => { try { return readFileSync(st.report, 'utf8'); } catch { return ''; } })();
    const result = { verdict, removed: removed.length, max_context: run?.maxContext || 0, spent: run?.spent || 0, rolled_back: verdict !== 'ok' };
    log(JSON.stringify({ event: 'sleep_done', id, ...result, before: st.before?.total, after: state.get(id)?.after?.total }));
    const line = verdict === 'ok' ? `сон удался: −${state.get(id)?.cut}% (${st.before.total} → ${state.get(id)?.after?.total} Б), удалено файлов ${removed.length}`
      : `сон откатан из снимка: ${verdict}`;
    await wakeUp(id, 'сон завершён', `${line}.\n${report}`);
    return result;
  }

  async function wakeUp(id, reason, report) {
    const done = state.finish(id);
    if (!done) return null;
    const text = morningSummary({ state: done.state, items: done.items, report, reason, archivePath: done.archived });
    await deliver(id, text);
    return done;
  }

  // Early wake (human, urgent, button): stop the sleep process, restore the snapshot (an unfinished sleep must not leave half-written memory).
  async function wake(id, reason = 'кнопка «Разбудить»') {
    const st = state.get(id);
    if (!st) return null;
    const run = runs.get(id);
    if (run) { run.interrupted = true; runs.delete(id); clearTimeout(run.timer); try { run.child.kill('SIGTERM'); } catch {} }
    if (st.backup && existsSync(path.join(st.backup, 'manifest.json'))) { try { undo(st.backup); } catch (error) { log(JSON.stringify({ event: 'sleep_undo_error', id, error: error.message })); } }
    log(JSON.stringify({ event: 'sleep_wake', id, reason }));
    return wakeUp(id, reason, 'сон прерван, память возвращена из снимка');
  }

  // After a web restart: a sleep whose process is gone is rolled back and the agent is woken.
  async function recover() {
    for (const [id, st] of Object.entries(state.list())) {
      if (runs.has(id)) continue;
      let alive = false;
      if (st.run_pid) { try { process.kill(st.run_pid, 0); alive = true; } catch {} }
      if (alive) { try { process.kill(st.run_pid, 'SIGTERM'); } catch {} }
      await wake(id, 'рестарт веба во время сна').catch(error => log(JSON.stringify({ event: 'sleep_recover_error', id, error: error.message })));
    }
  }

  const status = () => Object.fromEntries(Object.entries(state.list()).map(([id, st]) => [id, { phase: st.phase, since: st.since, wake_at: st.wake_at, held: st.held || 0, dropped: st.dropped || 0 }]));

  return { start, wake, recover, status, finishRun, running: id => runs.has(id) };
}

// CLI для человека: node lib/sleep-runner.mjs undo <каталог снимка>
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}` && process.argv[2] === 'undo') {
  const dest = process.argv[3];
  if (!dest || !existsSync(path.join(dest, 'manifest.json'))) { console.error('нет manifest.json в', dest); process.exit(1); }
  console.log('восстановлено элементов:', undo(dest), readdirSync(dest).join(' '));
}
