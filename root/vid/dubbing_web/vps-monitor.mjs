import os from 'node:os';
import { readFile, readdir, statfs } from 'node:fs/promises';

export function parseCpu(text) {
  return text.split('\n').filter(line => /^cpu(?:\d+)? /.test(line)).map(line => {
    const [id, ...values] = line.trim().split(/\s+/); const n = values.map(Number);
    // guest times are already included in user/nice.
    return { id, total: n.slice(0, 8).reduce((a, b) => a + b, 0), idle: n[3] + (n[4] || 0) };
  });
}
export function parseMemory(text) {
  return Object.fromEntries([...text.matchAll(/^(\w+):\s+(\d+) kB/gm)].map(match => [match[1], Number(match[2]) * 1024]));
}
// RSS comes from field 24 of /proc/<pid>/stat (pages): one file per process instead of stat+status
// (the CPU profile showed /api/vps reading ~540 files every poll). `status` is kept for old callers.
const PAGE = 4096;
export function parseProcess(pid, text, status) {
  const end = text.lastIndexOf(')'); const start = text.indexOf('('); const fields = text.slice(end + 2).split(/\s+/);
  if (end < start || fields.length < 22) return null;
  return { pid: Number(pid), name: text.slice(start + 1, end), state: fields[0], ticks: Number(fields[11]) + Number(fields[12]), started: fields[19], memory_bytes: status === undefined ? Number(fields[21]) * PAGE : Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] || 0) * 1024 };
}
const percent = value => Math.max(0, Math.min(100, value));
export function createVpsMonitor({ proc = '/proc', disk = '/opt/noa' } = {}) {
  let previous, cached, inflight;
  return async () => {
    if (cached && Date.now() - cached.at < 4000) return cached.value;
    // Stale-while-revalidate: обход /proc под нагрузкой занимает секунды — прошлый снимок отдаём сразу, новый считаем в фоне.
    if (!inflight) inflight = (async () => {
      const [cpuText, memText, entries, fs] = await Promise.all([readFile(proc + '/stat', 'utf8'), readFile(proc + '/meminfo', 'utf8'), readdir(proc), statfs(disk)]);
      const cpu = parseCpu(cpuText), memory = parseMemory(memText);
      const tasks = []; const pids = entries.filter(name => /^\d+$/.test(name));
      // Bounded concurrency; never read command lines, environment or user files.
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(8, pids.length) }, async () => {
        while (next < pids.length) {
          const pid = pids[next++];
          try { const task = parseProcess(pid, await readFile(`${proc}/${pid}/stat`, 'utf8')); if (task) tasks.push(task); } catch { /* Process exited during sample. */ }
        }
      }));
      const totals = cpu[0], oldTotals = previous?.cpu[0]; const delta = oldTotals ? totals.total - oldTotals.total : 0;
      const cores = cpu.slice(1).map(core => { const old = previous?.cpu.find(item => item.id === core.id); const dt = old ? core.total - old.total : 0; return { id: core.id, percent: dt > 0 ? percent(100 * (1 - (core.idle - old.idle) / dt)) : null }; });
      const oldTasks = previous?.tasks || new Map();
      const processes = tasks.map(task => {
        const old = oldTasks.get(task.pid); const ticks = old?.started === task.started ? Math.max(0, task.ticks - old.ticks) : 0;
        return { pid: task.pid, name: task.name, state: task.state, memory_bytes: task.memory_bytes, cpu_percent: delta > 0 ? percent(100 * ticks / delta) : null };
      }).sort((a, b) => (b.cpu_percent || 0) - (a.cpu_percent || 0) || b.memory_bytes - a.memory_bytes).slice(0, 40);
      const totalBytes = Number(fs.blocks) * Number(fs.bsize), availableBytes = Number(fs.bavail) * Number(fs.bsize);
      const value = {
        sampled_at: new Date().toISOString(), sampling: !previous,
        system: { hostname: os.hostname(), platform: os.platform(), kernel: os.release(), uptime_seconds: os.uptime(), cpu_model: os.cpus()[0]?.model || 'CPU', logical_cores: cores.length },
        cpu: { percent: delta > 0 ? percent(100 * (1 - (totals.idle - oldTotals.idle) / delta)) : null, cores, load_average: os.loadavg() },
        memory: { total_bytes: memory.MemTotal, used_bytes: Math.max(0, memory.MemTotal - memory.MemAvailable), available_bytes: memory.MemAvailable, swap_total_bytes: memory.SwapTotal, swap_used_bytes: memory.SwapTotal - memory.SwapFree },
        disk: { total_bytes: totalBytes, available_bytes: availableBytes, used_bytes: (Number(fs.blocks) - Number(fs.bfree)) * Number(fs.bsize) },
        processes, process_count: tasks.length, cpu_process_scale: 'percent_of_entire_vps',
      };
      previous = { cpu, tasks: new Map(tasks.map(task => [task.pid, task])) }; cached = { at: Date.now(), value }; return value;
    })().finally(() => { inflight = undefined; });
    if (cached) { inflight.catch(() => {}); return cached.value; }
    return inflight;
  };
}
