// "Works now" beyond chat turns: agents' own executors on this server.
// Sources (one /proc pass, cached ≥ 5 s, only ids and booleans leave this module):
//  1) Claude Code executors `claude -p --resume|--session-id <sid>`; sid → agent via the agent's
//     claude_session_id or the session-id files listed in agent-process-map.json;
//  2) scripts/pipelines started from an agent's folder (cmdline mentions it) or running in a folder
//     the map assigns to the agent (e.g. the media agent's dubbing pipeline in /tmp/daniil-work).
import { readFile, readdir, readlink } from 'node:fs/promises';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const SID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHELLS = new Set(['bash', '-bash', 'sh', '-sh', 'zsh', '-zsh', 'login']);
const base = path => String(path || '').split('/').pop();
const inside = (path, dir) => Boolean(path && dir) && (path === dir || path.startsWith(dir.endsWith('/') ? dir : dir + '/'));

// Not work (координатор 13.12): a process whose environment has NOA_IDLE_JOB=1 (a scheduled job sleeping until its time) or whose
// cmdline contains a substring from the map's "ignore" list (round-the-clock services living in an agent folder), and all
// their descendants (e.g. `sleep` inside such a loop). Ancestors are walked by ppid, at most 64 levels.
// 13.12 (техник): also the web's own persistent `claude -p --input-format stream-json` (ppid = host) with its MCP child and tools —
// it lives on between turns, and whether a turn runs is known exactly by the runner (runningIds); here it only gave false busy (Яна 07:54Z).
const isClaude = args => base(args[0]) === 'claude' || /\/claude$/.test(args[0]) || args.some(arg => /\/claude(\.js)?$|claude-code\/cli\.m?js$/.test(arg));
const webRunner = (item, host) => Boolean(host) && item.ppid === host && isClaude(item.args || []) && (item.args || []).some((arg, at, args) => arg === '--input-format' && args[at + 1] === 'stream-json');
function quietSet(processes, ignore, host) {
  const byPid = new Map(processes.filter(item => item.pid).map(item => [item.pid, item]));
  const own = item => Boolean(item.idle) || webRunner(item, host) || (ignore.length > 0 && ignore.some(part => (item.args || []).join(' ').includes(part)));
  const quiet = new Set();
  for (const item of processes) {
    for (let at = item, depth = 0; at && depth < 64; at = byPid.get(at.ppid), depth++) if (own(at)) { quiet.add(item); break; }
  }
  return quiet;
}

// Pure: processes [{ args: [...], cwd, pid, ppid, idle }] + agents [{ id, directory, claude_session_id, engine }] + map → Set of running agent ids.
export function runningAgents({ processes = [], agents = [], sessionIds = {}, paths = {}, ignore = [], host = 0 } = {}) {
  const bySid = new Map(Object.entries(sessionIds).filter(([sid]) => SID.test(sid)));
  for (const agent of agents) if (SID.test(agent.claude_session_id || '')) bySid.set(agent.claude_session_id, agent.id);
  const known = new Set(agents.map(agent => agent.id));
  // Two ways a folder means "this agent is working":
  //  • cwdDirs — a real process merely running in the folder (by cwd) counts. True for an opencode agent (its
  //    `opencode serve` tool shells run in its folder) and for folders the map assigns to an agent (the media agent's /tmp/daniil-work).
  //  • cmdDirs — only an explicit command that names a file in the folder counts; passive cwd does NOT. This is a
  //    claude-engine agent's own folder: its chat turn is the runner-tracked `claude -p` (reported separately), while the
  //    folder always holds long-lived helpers it keeps open between turns — a headless CDP browser whose ppid got
  //    reparented to systemd, an MCP server, their `cat` pipes — and those must not read as busy (#34 техник 14.12: an
  //    orphaned headless chrome, cwd in her folder, kept activity busy=True → liveness "ход занят 375 мин").
  // engine is absent in older callers/tests → treated as the historic cwd-counts behaviour.
  const cwdDirs = [], cmdDirs = [];
  for (const agent of agents) if (agent.directory?.startsWith('/') && agent.directory.length > 1) (agent.engine === 'claude' ? cmdDirs : cwdDirs).push([agent.directory, agent.id]);
  for (const [id, list] of Object.entries(paths)) for (const dir of list || []) if (typeof dir === 'string' && dir.startsWith('/') && dir.length > 1) cwdDirs.push([dir, id]);
  const allDirs = [...cmdDirs, ...cwdDirs]; // every known agent folder — whose process this is, by cwd (class 3 below)
  const service = ({ args = [] }) => /^opencode/.test(base(args[0])) || args.includes('serve');
  const services = new Set(processes.filter(item => item.pid && service(item)).map(item => item.pid));
  const quiet = quietSet(processes, ignore.filter(part => typeof part === 'string' && part.length >= 8), host);
  const running = new Set();
  for (const item of processes) {
    const { args = [], cwd = '', ppid } = item;
    if (!args.length || quiet.has(item)) continue;
    const exe = base(args[0]);
    // A long-lived service is not "work" of an agent.
    if (service({ args })) continue;
    // Nor are its helpers: `opencode serve` keeps MCP/LSP servers (gui_mcp.py, …) alive in every agent folder it
    // opened, so they marked agents busy forever. Its shells (`bash -c …` = a tool call) still count.
    if (ppid && services.has(ppid) && !SHELLS.has(exe)) continue;
    if (isClaude(args)) {
      for (const flag of ['--resume', '--session-id']) {
        const at = args.indexOf(flag);
        if (at >= 0 && bySid.has(args[at + 1])) running.add(bySid.get(args[at + 1]));
      }
      continue;
    }
    // Whose process is this? If its cwd sits in some agent's folder, it is that agent's work. A cmdline mention of a
    // DIFFERENT agent's folder must then not flag that other agent (class 3, 14.12 Фото-художник: Генератор-1's
    // muselab i2v, cwd in его папке, passed Фото-художника's source image as an arg → inside(arg,dir) wrongly flagged
    // Фото busy while opencode serve had 0 active sessions; the flag only cleared when Генератор-1's run finished).
    // cwd here only decides OWNERSHIP (regardless of engine); whether the owner itself reads busy by that cwd is still
    // the #34 rule below. A process with no owning folder (cwd neutral) keeps the historic cmdline-mention behaviour.
    const owners = new Set();
    for (const [dir, id] of allDirs) if (inside(cwd, dir)) owners.add(id);
    const ownedElsewhere = id => owners.size > 0 && !owners.has(id);
    // claude-engine own folder: only an explicit command naming a file in it (not a helper that merely sits there by cwd).
    for (const [dir, id] of cmdDirs) if (!ownedElsewhere(id) && args.some(arg => inside(arg, dir))) running.add(id);
    // cwd folders (opencode own folder, mapped pipeline dirs): cmdline names a file in it, or a real command (not an idle shell) runs inside it.
    for (const [dir, id] of cwdDirs) {
      const byCwd = !(SHELLS.has(exe) && args.length === 1) && inside(cwd, dir);
      if (byCwd || (!ownedElsewhere(id) && args.some(arg => inside(arg, dir)))) running.add(id);
    }
  }
  return new Set([...running].filter(id => known.has(id)));
}

// P0 12.12: under CPU steal the async scan below took 12–44 s (≈1300 libuv-pool round trips, each
// queued behind the web's own fs work) and froze the web 00:42–00:44Z. The same pass with sync
// syscalls takes ~2 s; it runs in a worker thread, so neither the event loop nor the libuv pool waits.
const idleEnv = environ => ('\0' + environ).includes('\0NOA_IDLE_JOB=1\0');

function scanProcSync(self) {
  const processes = [];
  let names = [];
  try { names = readdirSync('/proc'); } catch {}
  for (const name of names) {
    if (!/^\d+$/.test(name) || Number(name) === self) continue;
    try {
      const args = readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').filter(Boolean);
      if (!args.length) continue;
      let stat = '', cwd = '';
      try { stat = readFileSync(`/proc/${name}/stat`, 'utf8'); } catch {}
      try { cwd = readlinkSync(`/proc/${name}/cwd`); } catch {}
      // stat: "pid (comm) state ppid …"; comm may contain spaces/parens, so parse after the last ')'.
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || 0;
      let idle = false;
      try { idle = idleEnv(readFileSync(`/proc/${name}/environ`, 'latin1')); } catch {}
      processes.push({ args, cwd, pid: Number(name), ppid, idle });
    } catch {}
  }
  return { processes, pids: names.length };
}

if (!isMainThread && workerData?.agentProcessesScan) {
  parentPort.on('message', () => {
    const t0 = Date.now();
    parentPort.postMessage({ ...scanProcSync(workerData.pid), ms: Date.now() - t0 });
  });
}

// One long-lived worker; a scan stuck in the kernel (a D-state process) is abandoned after `timeout`
// and the next scan gets a fresh worker. The caller keeps its last cached value meanwhile.
let scanWorker, scanPending;
function dropWorker(worker, error) {
  if (scanWorker !== worker) return;
  scanWorker = undefined;
  worker.terminate().catch(() => {});
  scanPending?.reject(error);
}
function readProcessesInWorker({ timeout = 60_000 } = {}) {
  if (scanPending) return scanPending.promise;
  if (!scanWorker) {
    let worker;
    try { worker = new Worker(new URL(import.meta.url), { workerData: { agentProcessesScan: true, pid: process.pid } }); } catch (error) { return Promise.reject(Object.assign(error, { spawnFailed: true })); }
    worker.unref();
    worker.on('message', ({ processes, pids, ms }) => {
      if (scanWorker !== worker || !scanPending) return;
      console.warn(JSON.stringify({ event: 'agent_processes_timing', fn: 'readProcesses', worker: true, ms, pids, matched: processes.length }));
      scanPending.resolve(processes);
    });
    worker.on('error', error => dropWorker(worker, error));
    worker.on('exit', code => dropWorker(worker, new Error(`agent_processes worker exit ${code}`)));
    scanWorker = worker;
  }
  const worker = scanWorker;
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  const timer = setTimeout(() => dropWorker(worker, new Error('agent_processes scan timeout')), timeout);
  timer.unref();
  scanPending = { promise, resolve: settle.resolve, reject: settle.reject };
  promise.catch(() => {}).finally(() => { clearTimeout(timer); scanPending = undefined; });
  worker.postMessage('scan');
  return promise;
}

// Worker unavailable (spawn failed) → the old in-loop async scan.
async function readProcesses() {
  try { return await readProcessesInWorker(); } catch (error) {
    if (!error?.spawnFailed) throw error;
    return readProcessesAsync();
  }
}

async function readProcessesAsync() {
  const t0 = Date.now();
  const names = await readdir('/proc').catch(() => []);
  // One pass per pid, all in flight at once: hundreds of sequential syscall round trips (the
  // previous for-of + await) is what made this scan slow under load, not blocking of the event loop.
  // Не более 24 pid одновременно: 600+ параллельных readFile/readlink забивали пул libuv (4 потока),
  // из-за чего статика и /api/chat/messages ждали по секундам.
  const scanOne = async name => {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) return null;
    try {
      const args = (await readFile(`/proc/${name}/cmdline`, 'utf8')).split('\0').filter(Boolean);
      if (!args.length) return null;
      // stat: "pid (comm) state ppid …"; comm may contain spaces/parens, so parse after the last ')'.
      const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => '');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || 0;
      const idle = idleEnv(await readFile(`/proc/${name}/environ`, 'latin1').catch(() => ''));
      return { args, cwd: await readlink(`/proc/${name}/cwd`).catch(() => ''), pid: Number(name), ppid, idle };
    } catch { return null; }
  };
  const results = [];
  for (let i = 0; i < names.length; i += 24) results.push(...await Promise.all(names.slice(i, i + 24).map(scanOne)));
  const processes = results.filter(Boolean);
  console.warn(JSON.stringify({ event: 'agent_processes_timing', fn: 'readProcesses', ms: Date.now() - t0, pids: names.length, matched: processes.length }));
  return processes;
}

// Map file: { "sessionIdFiles": { "<path to file with a sid>": "<agent id>" }, "paths": { "<agent id>": ["/dir"] },
//   "ignore": ["<cmdline substring, ≥ 8 chars>", …] } — re-read on every refresh, so the list changes without a restart.
async function readMap(file) {
  try {
    const map = JSON.parse(await readFile(file, 'utf8'));
    const sessionIds = {};
    for (const [path, id] of Object.entries(map.sessionIdFiles || {})) {
      const sid = (await readFile(path, 'utf8').catch(() => '')).trim();
      if (SID.test(sid) && typeof id === 'string') sessionIds[sid] = id;
    }
    return { sessionIds, paths: map.paths && typeof map.paths === 'object' ? map.paths : {}, ignore: Array.isArray(map.ignore) ? map.ignore : [] };
  } catch { return { sessionIds: {}, paths: {}, ignore: [] }; }
}

// Stale-while-revalidate: once warm, a request never waits on a fresh /proc scan — it gets the
// last known value instantly and a background refresh starts (without blocking the caller). Only
// the very first call after startup pays for a cold scan.
export function createAgentProcesses({ file = new URL('./agent-process-map.json', import.meta.url), ttl = 10_000, scan = readProcesses, now = Date.now, host = process.pid } = {}) {
  let cache, inflight;
  function refresh() {
    if (!inflight) inflight = (async () => {
      const [processes, map] = await Promise.all([scan(), readMap(file)]);
      const value = { processes, ...map };
      cache = { until: now() + ttl, value };
      return value;
    })().finally(() => { inflight = undefined; });
    return inflight;
  }
  return async function running(agents) {
    if (cache) {
      if (cache.until <= now() && !inflight) refresh().catch(() => {});
      return runningAgents({ ...cache.value, agents, host });
    }
    return runningAgents({ ...(await refresh()), agents, host });
  };
}
