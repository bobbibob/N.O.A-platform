import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCpu, parseMemory, parseProcess, createVpsMonitor } from './vps-monitor.mjs';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

test('CPU totals exclude guest duplication, memory uses bytes, process names cannot expose args', () => {
  assert.deepEqual(parseCpu('cpu 1 2 3 4 5 6 7 8 100 200\ncpu0 1 2 3 4 5 6 7 8\n')[0], { id: 'cpu', total: 36, idle: 9 });
  assert.equal(parseMemory('MemTotal: 200 kB\nMemAvailable: 50 kB\n').MemTotal, 204800);
  const fields = Array(22).fill('0'); fields[0] = 'S'; fields[11] = '10'; fields[12] = '20'; fields[19] = '99';
  const task = parseProcess('42', '42 (worker (test)) ' + fields.join(' '), 'VmRSS: 100 kB\n');
  assert.equal(task.name, 'worker (test)'); assert.equal(task.ticks, 30); assert.equal(task.memory_bytes, 102400);
});

test('live metrics are bounded and cached and do not include command lines', async () => {
  const monitor = createVpsMonitor(); const [a, b] = await Promise.all([monitor(), monitor()]);
  assert.deepEqual(a, b); assert.ok(a.memory.total_bytes > 0); assert.ok(a.disk.total_bytes > 0);
  assert.equal(a.cpu.percent, null); assert.ok(a.processes.length <= 40);
  for (const task of a.processes) assert.deepEqual(Object.keys(task).sort(), ['cpu_percent', 'memory_bytes', 'name', 'pid', 'state']);
});

test('stale snapshot is returned at once while a fresh one is sampled in background', async t => {
  const monitor = createVpsMonitor(); const first = await monitor();
  let now = Date.now() + 5000; t.mock.method(Date, 'now', () => now);
  assert.equal(await monitor(), first);
  let fresh = first;
  for (let i = 0; i < 200 && fresh === first; i++) { await new Promise(resolve => setTimeout(resolve, 25)); fresh = await monitor(); }
  assert.notEqual(fresh, first); assert.equal(fresh.sampling, false);
});

test('VPS metrics respect configured login and redact monitor errors', async t => {
  const protectedServer = createApp({ store: new MemoryQueueStore(), authPassword: 'test', vpsMonitor: async () => ({}) });
  const server = createApp({ store: new MemoryQueueStore(), vpsMonitor: async () => { throw new Error('/secret'); } });
  for (const s of [protectedServer, server]) { await new Promise(resolve => s.listen(0, '127.0.0.1', resolve)); t.after(() => { s.closeAllConnections(); s.close(); }); }
  assert.equal((await fetch(`http://127.0.0.1:${protectedServer.address().port}/api/vps`)).status, 200);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/vps`); assert.equal(response.status, 503); assert.ok(!(await response.text()).includes('/secret'));
});
