import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, writeFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPlayerProxy } from './player-proxy.mjs';

const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
async function setup(limitBytes) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pp-'));
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'rclone' && args[0] === 'lsf') return 'Английский/ready/Английский.mp3\nЯпонский (ja)/ready/a.mp3\nЯпонский (ja)/ready/b.mp3\nreports/ready/x.mp3\n';
    if (cmd === 'rclone' && args[0] === 'copyto') { await writeFile(args[2], Buffer.from('0123456789')); return ''; }
    if (cmd === 'yt-dlp') { await writeFile(args[args.indexOf('-o') + 1], Buffer.alloc(100, 7)); return ''; }
    throw new Error('x');
  };
  const proxy = createPlayerProxy({ cacheDir: dir, exec, limitBytes: limitBytes || 1e9 });
  const server = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); proxy.handle(req, res, u.pathname, send).then(h => { if (!h) send(res, 404, {}); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, server, calls, dir, proxy };
}

test('info lists only dubbing folders with a single ready mp3 and starts the video', async () => {
  const { base, server, calls } = await setup();
  const info = await (await fetch(`${base}/api/player/GTgWNOKG7-A/info`)).json();
  assert.deepEqual(info.tracks.map(t => t.id), ['Английский']);
  assert.match(info.tracks[0].url, /^\/api\/player\/GTgWNOKG7-A\/audio\//);
  assert.ok(['preparing', 'ready'].includes(info.video_state));
  await new Promise(r => setTimeout(r, 50));
  assert.ok(calls.some(c => c[0] === 'yt-dlp'));
  let again;
  for (let i = 0; i < 40; i++) {   // yt-dlp заглушка пишет файл асинхронно: ждём ready, а не фиксированные 50 мс
    again = await (await fetch(`${base}/api/player/GTgWNOKG7-A/info`)).json();
    if (again.video_state === 'ready') break;
    await new Promise(r => setTimeout(r, 50));
  }
  server.closeAllConnections(); server.close();
  assert.equal(again.video_state, 'ready');
  server.closeAllConnections(); server.close();   // D-001: keep-alive sockets of fetch kept the run open
});
test('audio is cached once and served with Range (206/416)', async () => {
  const { base, server, calls } = await setup();
  await fetch(`${base}/api/player/GTgWNOKG7-A/info`);
  const url = `${base}/api/player/GTgWNOKG7-A/audio/${encodeURIComponent('Английский')}`;
  const r = await fetch(url, { headers: { Range: 'bytes=2-5' } });
  assert.equal(r.status, 206); assert.equal(await r.text(), '2345'); assert.equal(r.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal((await fetch(url, { headers: { Range: 'bytes=-3' } })).status, 206);
  assert.equal((await fetch(url, { headers: { Range: 'bytes=50-' } })).status, 416);
  assert.equal(calls.filter(c => c[1] === 'copyto').length, 1);
  server.closeAllConnections(); server.close();   // D-001: keep-alive sockets of fetch kept the run open
});
test('rejects bad code, unknown track and path tricks', async () => {
  const { base, server } = await setup();
  assert.equal((await fetch(`${base}/api/player/short/info`)).status, 404);
  assert.equal((await fetch(`${base}/api/player/GTgWNOKG7-A/audio/${encodeURIComponent('../../etc')}`)).status, 404);
  assert.equal((await fetch(`${base}/api/player/GTgWNOKG7-A/audio/${encodeURIComponent('Французский')}`)).status, 404);
  assert.equal((await fetch(`${base}/api/player/GTgWNOKG7-A/info`, { method: 'POST' })).status, 405);
  server.closeAllConnections(); server.close();   // D-001: keep-alive sockets of fetch kept the run open
});
test('LRU eviction keeps the cache under the limit', async () => {
  const { server, dir, proxy } = await setup(150);
  await writeFile(path.join(dir, 'a-old.mp3'), Buffer.alloc(100));
  await new Promise(r => setTimeout(r, 20));
  await writeFile(path.join(dir, 'a-new.mp3'), Buffer.alloc(100));
  await proxy.evict();
  assert.equal(await stat(path.join(dir, 'a-old.mp3')).catch(() => null), null);
  assert.ok(await stat(path.join(dir, 'a-new.mp3')));
  server.closeAllConnections(); server.close();   // D-001: keep-alive sockets of fetch kept the run open
});
