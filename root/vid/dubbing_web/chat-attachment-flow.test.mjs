import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createChatFiles } from './chat-files.mjs';
import { createOpenCodeChat } from './opencode-chat.mjs';

test('uploaded image and text reach the selected OpenCode prompt as real files; PDF goes to the agent by path', async t => {
  const directory = await mkdtemp('/tmp/opencode/chat-attachment-flow-');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sent = [];
  const run = async (_, args) => {
    if (args[2] === '/api/model') return { stdout: JSON.stringify({ data: [{ id: 'vision', providerID: 'test', name: 'Vision', enabled: true, capabilities: { input: ['text', 'image'], output: ['text'] } }] }) };
    if (args[1] === 'post' && args[2].endsWith('/prompt')) {
      const payload = JSON.parse(args[4]); sent.push(payload);
      return { stdout: JSON.stringify({ data: { id: payload.id, payload, time: { created: Date.now() } } }) };
    }
    return { stdout: JSON.stringify({ data: { id: 'ses_main', model: { id: 'vision', providerID: 'test' } } }) };
  };
  const server = createApp({ store: new MemoryQueueStore(), chatFiles: createChatFiles({ directory }), chat: createOpenCodeChat({ sessionId: 'ses_main', run }), authPassword: 'test-flow-password' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-flow-password' }) });
  assert.equal(login.status, 200);
  const cookie = '';
  async function upload(name, type, bytes) {
    const response = await fetch(base + '/api/chat/files', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name), 'X-File-Type': type }, body: bytes });
    assert.equal(response.status, 201);
    return (await response.json()).file;
  }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/G1sAAAAASUVORK5CYII=', 'base64');
  const image = await upload('image.png', 'image/png', png);
  const text = await upload('notes.txt', 'text/plain', Buffer.from('Test document', 'utf8'));
  const message = await fetch(base + '/api/chat/messages', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: '11111111-1111-4111-8111-111111111111', text: 'Проверь вложения', files: [image.id, text.id] }) });
  assert.equal(message.status, 202);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].files.map(file => file.name), ['image.png', 'notes.txt']);
  for (const file of sent[0].files) {
    assert.match(file.uri, /^file:\/\/\//);
    assert.ok((await readFile(new URL(file.uri))).length > 0);
  }
  const pdf = await upload('manual.pdf', 'application/pdf', Buffer.from('%PDF-1.7\n', 'utf8'));
  const byPath = await fetch(base + '/api/chat/messages', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: '22222222-2222-4222-8222-222222222222', text: 'PDF', files: [pdf.id] }) });
  assert.equal(byPath.status, 202); assert.equal(sent.length, 2);
  assert.equal(sent[1].files, undefined); assert.match(sent[1].text, /manual\.pdf \(application\/pdf, \d+ байт\): \/.+/);
});
