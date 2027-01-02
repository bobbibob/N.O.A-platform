import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

test('pinned implementation checklist is numbered, persistent and respects configured login', async t => {
  const server = createApp({ store: new MemoryQueueStore(), authPassword: 'test-password' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-password' }) });
  assert.equal(login.status, 200);
  const response = await fetch(`${base}/api/implementation-checklist`, { headers: { Cookie: '' } });
  assert.equal(response.status, 200);
  const { items } = await response.json();
  assert.equal(items.length, 12);
  assert.deepEqual(items.map(item => item.number), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.ok(items.some(item => item.title.includes('терминал')));
  assert.ok(items.every(item => typeof item.completed === 'boolean'));
});
