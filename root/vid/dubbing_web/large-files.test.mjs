import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, stat, mkdir, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createLargeFiles, CHUNK, safeName } from './large-files.mjs';

const MB = 1024 * 1024;
test('large files keep flag survives a concurrent chunk upload', async () => {
  const store = createLargeFiles({ root: join(TEST_ROOT, 'keep-upload-race'), autoCleanup: false });
  const item = await store.start({ name: 'keep.txt', size: 1 });
  let entered, release;
  const ready = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const upload = store.put(item.id, 0, (async function* () {
    entered(); await gate; yield Buffer.from('x');
  })());
  await ready;
  const keeping = store.keep(item.id, true);
  release();
  await Promise.all([upload, keeping]);
  const saved = await store.status(item.id);
  assert.equal(saved.keep, true);
  assert.equal(saved.received, 1);
  const done = await store.complete(item.id);
  assert.equal(done.keep, true);
  assert.equal(await readFile(done.path, 'utf8'), 'x');
});
test('large files reserve shared budget atomically across concurrent starts', async () => {
  const store = createLargeFiles({ root: join(TEST_ROOT, 'parallel-large-budget'), budget: 10, autoCleanup: false });
  const results = await Promise.allSettled([
    store.start({ name: 'a.bin', size: 8 }), store.start({ name: 'b.bin', size: 8 }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 507);
  assert.equal((await store.start({ name: 'c.bin', size: 2 })).size, 2);
  await assert.rejects(store.start({ name: 'd.bin', size: 1 }), error => error.status === 507);
});
test('large files preserve payloads named like internal metadata', async () => {
  const store = createLargeFiles({ root: join(TEST_ROOT, 'reserved-large-names'), autoCleanup: false });
  for (const name of ['meta.json', 'meta.json.tmp', 'data.part']) {
    const item = await store.start({ name, size: 5 });
    await store.put(item.id, 0, Readable.from([Buffer.from('hello')]));
    const done = await store.complete(item.id);
    assert.equal(done.name, name);
    assert.equal(await readFile(done.path, 'utf8'), 'hello');
    assert.equal((await store.status(item.id)).complete, true);
    await store.keep(item.id);
    assert.equal(await readFile(done.path, 'utf8'), 'hello');
    assert.equal((await store.complete(item.id)).path, done.path);
  }
});
// 300 MB from a repeating 1 MB random block (deterministic, cheap to produce); sha256 computed on the fly.
const block = randomBytes(MB);
const chunkOf = (offset, length) => { const out = Buffer.allocUnsafe(length); for (let i = 0; i < length; i++) out[i] = block[(offset + i) % MB]; return out; };

test('large upload over HTTP: 300 MB in 8 MB chunks, the connection breaks mid-chunk, resume from the server offset, sha256 matches; >2 GB refused', { timeout: 300_000 }, async t => {
  const root = join(TEST_ROOT, 'large'); await mkdir(root, { recursive: true }); t.after(() => rm(root, { recursive: true, force: true }));   // 300 MB data.part не ждёт выхода процесса
  const largeFiles = createLargeFiles({ root });
  const chat = { replyPermission: null };
  const server = createApp({ store: new MemoryQueueStore(), chat, largeFiles });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const call = (method, path, { json, data, headers = {}, breakAfter } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { origin: `http://127.0.0.1:${port}`, ...(json ? { 'content-type': 'application/json' } : {}), ...(data ? { 'content-type': 'application/octet-stream', 'content-length': data.length } : {}), ...headers } }, res => {
      let text = ''; res.on('data', d => { text += d; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(text || '{}') }));
    });
    req.on('error', reject);
    if (json) req.end(JSON.stringify(json));
    else if (data && breakAfter) { req.write(data.subarray(0, breakAfter)); setTimeout(() => { req.destroy(new Error('network break')); }, 200); }
    else req.end(data);
  });
  const size = 300 * MB, hash = createHash('sha256');
  for (let o = 0; o < size; o += MB) hash.update(chunkOf(o, MB));
  const sha = hash.digest('hex');
  assert.equal((await call('POST', '/api/chat/large', { json: { name: 'big.bin', size: 2 * 1024 * MB + 1 } })).status, 413, '>2 GB refused');
  const started = await call('POST', '/api/chat/large', { json: { name: '../../etc/видео.mp4', size, mime: 'video/mp4' } });
  assert.equal(started.status, 201); const { id, chunk_size } = started.data.upload; assert.equal(chunk_size, CHUNK);
  let offset = 0, broke = false;
  while (offset < size) {
    const length = Math.min(chunk_size, size - offset);
    if (!broke && offset >= size / 2) {
      broke = true;   // a network break in the middle of a chunk: the client asks the server where to continue
      await call('PUT', `/api/chat/large/${id}?offset=${offset}`, { data: chunkOf(offset, length), breakAfter: 3 * MB }).catch(() => {});
      await new Promise(r => setTimeout(r, 300));
      const st = await call('GET', `/api/chat/large/${id}`);
      assert.ok(st.data.upload.received >= offset && st.data.upload.received < offset + length, 'partial chunk kept up to the break');
      offset = st.data.upload.received; continue;
    }
    const res = await call('PUT', `/api/chat/large/${id}?offset=${offset}`, { data: chunkOf(offset, length) });
    assert.equal(res.status, 200, JSON.stringify(res.data)); offset = res.data.upload.received;
  }
  assert.ok(broke);
  assert.equal((await call('PUT', `/api/chat/large/${id}?offset=0`, { data: chunkOf(0, 10) })).status, 200, 'an old chunk is ignored');
  assert.equal((await call('POST', `/api/chat/large/${id}/complete`, { json: { sha256: '0'.repeat(64) } })).status, 422, 'wrong checksum refused');
  const done = await call('POST', `/api/chat/large/${id}/complete`, { json: { sha256: sha } });
  assert.equal(done.status, 200); assert.equal(done.data.upload.sha256, sha); assert.equal(done.data.upload.name, 'видео.mp4');
  assert.ok(done.data.upload.path.startsWith(root + '/' + id + '/'), 'absolute path inside the large folder');
  assert.equal((await stat(done.data.upload.path)).size, size);
  assert.equal((await call('POST', `/api/chat/large/${id}/keep`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 403, 'keep only from agents on the server');
  assert.equal((await call('POST', `/api/chat/large/${id}/keep`)).status, 200);
});

test('large files store: chunk limit, offsets, budget, cleanup keeps marked files, safe names', async () => {
  let clock = 1_000_000_000;
  const root = join(TEST_ROOT, 'large-store');
  const store = createLargeFiles({ root, chunk: 4, maxFile: 20, budget: 30, now: () => clock });
  const a = await store.start({ name: 'a.txt', size: 8 });
  await assert.rejects(store.put(a.id, 0, Readable.from([Buffer.from('12345')])), /больше/);
  await store.put(a.id, 0, Readable.from([Buffer.from('1234')]));
  await assert.rejects(store.put(a.id, 6, Readable.from([Buffer.from('78')])), /позиции 4/);
  await store.put(a.id, 4, Readable.from([Buffer.from('5678')]));
  await assert.rejects(store.start({ name: 'b', size: 21 }), /2 ГБ/);
  await store.start({ name: 'c', size: 20 });
  await assert.rejects(store.start({ name: 'd', size: 5 }), /заполнена/);
  const done = await store.complete(a.id);
  assert.equal(done.sha256, createHash('sha256').update('12345678').digest('hex'));
  assert.equal(await readFile(done.path, 'utf8'), '12345678');
  const kept = await store.start({ name: 'k', size: 1 }); await store.put(kept.id, 0, Readable.from([Buffer.from('x')])); await store.complete(kept.id); await store.keep(kept.id);
  clock += 15 * 86_400_000;
  const removed = await store.cleanup();
  assert.ok(removed.includes(a.id) && !removed.includes(kept.id), 'old file removed, marked one kept');
  assert.equal(safeName('../../x/../секрет.txt'), 'секрет.txt'); assert.equal(safeName('..'), 'file'); assert.equal(safeName('a<b>:c?.mp4'), 'a_b__c_.mp4');
});
