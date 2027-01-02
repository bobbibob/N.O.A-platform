import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createChatFiles } from './chat-files.mjs';
test('uploads are private, preserve bytes, never use supplied paths and enforce limits', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-files-test-');
  const store = createChatFiles({ directory, maxBytes: 8, quotaBytes: 10 });
  const req = text => { const r = Readable.from([Buffer.from(text)]); r.headers = { 'x-file-name': encodeURIComponent('../../test.txt') }; return r; };
  const record = await store.upload(req('hello'));
  assert.equal(record.name, 'test.txt'); assert.equal(record.size, 5);
  const saved = await store.get(record.id);
  assert.equal((await readFile(saved.path)).toString(), 'hello');
  assert.equal((await stat(saved.path)).mode & 0o777, 0o600);
  await assert.rejects(store.upload(req('123456789')), error => error.status === 413);
  await assert.rejects(store.upload(req('123456')), error => error.status === 507);
  await assert.rejects(store.get('../secrets'), error => error.status === 400);
});
test('concurrent uploads share quota and retain committed byte accounting', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-files-quota-');
  const store = createChatFiles({ directory, maxBytes: 20, quotaBytes: 10 });
  const req = size => {
    const r = Readable.from([Buffer.alloc(size)]);
    r.headers = { 'x-file-name': 'quota.bin' };
    return r;
  };
  const results = await Promise.allSettled([store.upload(req(8)), store.upload(req(8))]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 507);
  await assert.rejects(store.upload(req(3)), error => error.status === 507);
  assert.equal((await store.upload(req(2))).size, 2);
});
test('failed partial uploads release their reserved quota', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-files-abort-');
  const store = createChatFiles({ directory, maxBytes: 20, quotaBytes: 10 });
  const broken = Readable.from((async function* () {
    yield Buffer.alloc(8);
    throw new Error('simulated disconnect');
  })());
  broken.headers = { 'x-file-name': 'broken.bin' };
  await assert.rejects(store.upload(broken), /simulated disconnect/);
  const retry = Readable.from([Buffer.alloc(10)]);
  retry.headers = { 'x-file-name': 'retry.bin' };
  assert.equal((await store.upload(retry)).size, 10);
});
