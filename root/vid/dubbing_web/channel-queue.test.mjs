import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createChannelQueue } from './channel-queue.mjs';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

test('channel queue reads Drive, caches concurrent requests and exposes only display fields', async () => {
  let calls = 0;
  const load = createChannelQueue({ run: async (exe, args) => {
    calls++; assert.equal(exe, 'rclone'); assert.ok(args.includes('--drive-root-folder-id'));
    return { stdout: JSON.stringify({ videos: [{ id: 'v', title: 'Видео', progress: 94, status: 'running', private_path: '/secret', variants: [{ language: 'en', status: 'completed', result_file_id: 'file', secret: 'hidden' }] }] }) };
  } });
  const [a, b] = await Promise.all([load(), load()]); assert.deepEqual(a, b); assert.equal(calls, 1);
  assert.equal(a.videos[0].progress, 94); assert.equal(a.videos[0].variants[0].result_file_id, 'file');
  assert.equal(a.videos[0].private_path, undefined); assert.equal(a.videos[0].variants[0].secret, undefined);
  await load(); assert.equal(calls, 1);
});

test('channel queue normalizes reason from message when blocker is empty', async () => {
  let calls = 0;
  const load = createChannelQueue({ run: async (exe, args) => {
    calls++; assert.equal(exe, 'rclone'); assert.ok(args.includes('--drive-root-folder-id'));
    return { stdout: JSON.stringify({ videos: [{
      id: 'v', title: 'Test Video', progress: 100, status: 'blocked',
      variants: [
        { language: 'en', status: 'blocked', blocker: null, message: '2026-10-07 медиа-агент: перевод готов; ошибка найден' },
        { language: 'fr', status: 'completed', blocker: null, message: null },
        { language: 'de', status: 'blocked', blocker: null, message: 'another reason' }
      ]
    }] }) };
  } });
  const [result] = await Promise.all([load()]);
  const video = result.videos[0];
  // blocker should be normalized from message when empty
  assert.equal(video.status, 'blocked');
  assert.equal(video.variants[0].blocker, '2026-10-07 медиа-агент: перевод готов; ошибка найден', 'blocker should be filled from message when original blocker is null');
  assert.equal(video.variants[1].blocker, null, 'completed variant should keep null blocker');
  assert.equal(video.variants[2].blocker, 'another reason', 'second blocked variant should normalize from message');
});

test('channel API serves queue and redacts Drive failures', async t => {
  let fail = false;
  const server = createApp({ store: new MemoryQueueStore(), channelQueue: async () => { if (fail) throw new Error('/secret'); return { videos: [] }; } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/channel`;
  assert.deepEqual(await (await fetch(url)).json(), { videos: [] });
  fail = true; const response = await fetch(url); assert.equal(response.status, 503); assert.ok(!(await response.text()).includes('/secret'));
});

test('channel queue serves stale cache while revalidating and limits rclone', async () => {
  const { createChannelQueue } = await import('./channel-queue.mjs');
  let t = 0, calls = 0, active = 0, maxActive = 0, fail = false;
  const run = async () => { calls++; active++; maxActive = Math.max(maxActive, active); await new Promise(r => setTimeout(r, 20)); active--; if (fail) throw new Error('x'); return { stdout: JSON.stringify({ updated_at: 'v' + calls, videos: [] }) }; };
  const q = createChannelQueue({ run, now: () => t });
  assert.equal((await q()).updated_at, 'v1');
  t = 20_000; const t0 = Date.now(); assert.equal((await q()).updated_at, 'v1'); assert.ok(Date.now() - t0 < 15, 'stale returned immediately');
  await new Promise(r => setTimeout(r, 60)); assert.equal((await q()).updated_at, 'v2');
  t = 40_000; fail = true; assert.equal((await q()).updated_at, 'v2'); await new Promise(r => setTimeout(r, 60));
  t = 40_000 + 11 * 60_000; await assert.rejects(q());
  assert.equal(maxActive, 1);
});
