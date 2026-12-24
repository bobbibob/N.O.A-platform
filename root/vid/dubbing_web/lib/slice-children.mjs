// T-MCP-403b (11.11.2026): children started through claude-slice / ps-python-slice move themselves into
// alina-agents.slice, so systemd's control-group kill on web restart misses them. On shutdown end the web's own
// direct children that sit in that slice (SIGTERM, SIGKILL after graceMs). Other processes in the slice are not ours.
import { readdirSync, readFileSync } from 'node:fs';

export function sliceChildren({ pid = process.pid, slice = 'alina-agents.slice', procDir = '/proc' } = {}) {
  const found = [];
  for (const name of readdirSync(procDir)) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`${procDir}/${name}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (ppid !== pid) continue;
      if (readFileSync(`${procDir}/${name}/cgroup`, 'utf8').includes(`/${slice}/`)) found.push(Number(name));
    } catch {}
  }
  return found;
}

export async function killSliceChildren({ graceMs = 5000, kill = process.kill.bind(process), ...options } = {}) {
  const pids = sliceChildren(options);
  for (const child of pids) { try { kill(child, 'SIGTERM'); } catch {} }
  if (!pids.length) return pids;
  const alive = child => { try { kill(child, 0); return true; } catch { return false; } };
  const deadline = Date.now() + graceMs;
  while (pids.some(alive) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  for (const child of pids.filter(alive)) { try { kill(child, 'SIGKILL'); } catch {} }
  return pids;
}
