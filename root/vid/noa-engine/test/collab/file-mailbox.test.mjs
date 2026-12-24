import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createFileMailbox } from '../../src/collab/file-mailbox.mjs';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fmb-'));
test('письмо переживает «перезапуск» (новый экземпляр) и забирается один раз', async () => {
  const dir = tmp(); await createFileMailbox({ dir }).send({ id: 'a1', from: 'x', to: 'y', type: 'task', text: 'привет' });
  const b = createFileMailbox({ dir }); assert.equal(b.pendingFor('y'), 1);
  assert.match(b.drain('y'), /task от x\] привет/); assert.equal(b.drain('y'), '');
});
test('дубликат, пустое, самому себе, переполнение', async () => {
  const b = createFileMailbox({ dir: tmp(), maxPending: 1 });
  assert.equal((await b.send({ id: '1', from: 'a', to: 'b', text: 't' })).status, 'queued');
  assert.equal((await b.send({ id: '1', from: 'a', to: 'b', text: 't' })).status, 'duplicate');
  assert.equal((await b.send({ id: '2', from: 'a', to: 'b', text: 't' })).status, 'mailbox_full');
  await assert.rejects(b.send({ id: '3', from: 'a', to: 'a', text: 't' })); await assert.rejects(b.send({ id: '4', from: 'a', to: 'b', text: ' ' }));
});
test('peek не потребляет; since фильтрует; длинный текст — в файл', async () => {
  const dir = tmp(), b = createFileMailbox({ dir, inlineLimit: 10 });
  await b.send({ id: 'r', from: 'bob', to: 'me', type: 'reply', text: 'x'.repeat(50) });
  assert.equal(b.peek('me', 'bob').length, 1); assert.equal(b.peek('me', 'bob', Date.now() + 1e6).length, 0); assert.equal(b.pendingFor('me'), 1);
  assert.match(b.drain('me'), /полный текст/);
});
