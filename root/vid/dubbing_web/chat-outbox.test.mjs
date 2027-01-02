import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createChatOutbox } from './chat-outbox.mjs';
import { createChatSessions } from './chat-sessions.mjs';
import { createApp } from './server.mjs';
import { createAccess } from './access.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

test('outbox publishes per session and never leaks paths or foreign sessions', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-outbox-test-');
  const src = directory + '/app.apk'; await writeFile(src, 'apk-bytes');
  const outbox = createChatOutbox({ directory: directory + '/outbox' });
  assert.deepEqual(await outbox.list('ses_main'), []);
  const file = await outbox.publish('ses_main', src, { text: 'Приложение agent', name: 'agent-debug.apk' });
  assert.equal(file.name, 'agent-debug.apk'); assert.equal(file.text, 'Приложение agent');
  assert.ok(!JSON.stringify(file).includes('content') && !JSON.stringify(file).includes(directory));
  assert.deepEqual(await outbox.list('ses_other'), []);
  const listed = await outbox.list('ses_main');
  assert.equal(listed.length, 1); assert.equal(listed[0].url, `/api/chat/outbox/files/${file.id}`);
  const stored = await outbox.get('ses_main', file.id);
  assert.equal(stored.size, 9);
  await assert.rejects(outbox.get('ses_other', file.id), error => error.status === 404);
  await assert.rejects(outbox.publish('ses_bad/id', src), error => error.status === 404);
});

test('outbox list caches metadata, sees new files and forgets cleared sessions', async () => {
  const directory = await mkdtemp('/tmp/opencode/chat-outbox-test-');
  const src = directory + '/a.txt'; await writeFile(src, 'aaa');
  const outbox = createChatOutbox({ directory: directory + '/outbox' });
  const first = await outbox.publish('ses_main', src, { name: 'a.txt' });
  const one = await outbox.list('ses_main');
  one[0].name = 'mutated';
  const second = await outbox.publish('ses_main', src, { name: 'b.txt' });
  const two = await outbox.list('ses_main');
  assert.deepEqual(two.map(f => f.id).sort(), [first.id, second.id].sort());
  assert.equal(two.find(f => f.id === first.id).name, 'a.txt');
  await outbox.clearSession('ses_main');
  assert.deepEqual(await outbox.list('ses_main'), []);
});

test('outbox API serves only registered sessions with range and download', async t => {
  const directory = await mkdtemp('/tmp/opencode/chat-outbox-api-');
  const src = directory + '/a.bin'; await writeFile(src, '0123456789');
  const outbox = createChatOutbox({ directory: directory + '/outbox' });
  const published = await outbox.publish('ses_main', src, { text: 'Тест', name: 'a.bin' });
  const sessions = await createChatSessions({ sessionId: 'ses_main', file: directory + '/sessions.json', run: async () => ({ stdout: JSON.stringify({ data: {} }) }) });
  const server = createApp({ store: new MemoryQueueStore(), chatSessions: sessions, chatOutbox: outbox });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base + '/api/chat/outbox?session_id=ses_unknown')).status, 404);
  const list = await (await fetch(base + '/api/chat/outbox')).json();
  assert.equal(list.files.length, 1); assert.ok(!JSON.stringify(list).includes(directory));
  const url = base + `/api/chat/outbox/files/${published.id}`;
  const range = await fetch(url, { headers: { Range: 'bytes=2-5' } });
  assert.equal(range.status, 206); assert.equal(await range.text(), '2345');
  const download = await fetch(url + '?download=1');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.equal((await fetch(base + `/api/chat/outbox/files/${published.id}?session_id=ses_unknown`)).status, 404);
});

test('closed access with no session cookie still serves an outbox image (not the 401 login gate)', async t => {
  const directory = await mkdtemp('/tmp/opencode/chat-outbox-closed-');
  const src = directory + '/pic.png'; await writeFile(src, 'png-bytes');
  const outbox = createChatOutbox({ directory: directory + '/outbox' });
  const published = await outbox.publish('ses_main', src, { text: 'Картинка', name: 'pic.png' });
  const sessions = await createChatSessions({ sessionId: 'ses_main', file: directory + '/sessions.json', run: async () => ({ stdout: JSON.stringify({ data: {} }) }) });
  const access = createAccess({ file: directory + '/web-access.json', initialOpen: false });
  const server = createApp({ store: new MemoryQueueStore(), chatSessions: sessions, chatOutbox: outbox, access });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(base + `/api/chat/outbox/files/${published.id}`); // no cookie, access closed
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'png-bytes');
  // other /api/ routes stay gated while access is closed and there is no cookie
  assert.equal((await fetch(base + '/api/chat/outbox')).status, 401);
});
