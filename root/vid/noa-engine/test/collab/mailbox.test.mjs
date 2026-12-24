import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createMailbox } from '../../src/collab/mailbox.mjs';
const mk = (o = {}) => { const woke = []; const mb = createMailbox({ dir: mkdtempSync(join(tmpdir(), 'mb-')), wake: async (to, p) => woke.push([to, p]), ...o }); return { mb, woke }; };

test('task будит сразу, notice копится', async () => {
  const { mb, woke } = mk();
  assert.equal((await mb.send({ id: 'a', from: 'A', to: 'B', type: 'notice', text: 'fyi' })).status, 'queued');
  assert.equal(woke.length, 0);
  assert.equal((await mb.send({ id: 'b', from: 'A', to: 'B', type: 'task', text: 'сделай' })).status, 'delivered');
  assert.equal(woke.length, 1); assert.match(woke[0][1].text, /Сообщения от агентов \(2\)/);   // notice уехал вместе с task
});
test('занятому получателю не будим, drain отдаёт пачкой без пробуждения', async () => {
  const { mb, woke } = mk({ isBusy: () => true });
  await mb.send({ id: '1', from: 'A', to: 'B', type: 'task', text: 'x' });
  await mb.send({ id: '2', from: 'C', to: 'B', type: 'question', text: 'y' });
  assert.equal(woke.length, 0);
  assert.equal(mb.drain('B').split('\n').length, 2); assert.equal(mb.pendingFor('B'), 0);
});
test('идемпотентность и защита от пинг-понга', async () => {
  const { mb } = mk({ pairLimit: 2 });
  await mb.send({ id: '1', from: 'A', to: 'B', type: 'notice', text: 'a' });
  assert.equal((await mb.send({ id: '1', from: 'A', to: 'B', type: 'notice', text: 'a' })).status, 'duplicate');
  await mb.send({ id: '2', from: 'A', to: 'B', type: 'notice', text: 'b' });
  assert.equal((await mb.send({ id: '3', from: 'A', to: 'B', type: 'notice', text: 'c' })).status, 'rate_limited');
});
test('длинный текст — по ссылке на файл', async () => {
  const { mb, woke } = mk(); const big = 'z'.repeat(5000);
  await mb.send({ id: 'big', from: 'A', to: 'B', type: 'task', text: big });
  const t = woke[0][1].text; assert.ok(t.length < 700); const file = t.match(/: (\S+\.md)\]/)[1];
  assert.equal(readFileSync(file, 'utf8'), big); assert.equal(mb.stats.byRef, 1);
});
test('валидация', async () => {
  const { mb } = mk();
  await assert.rejects(mb.send({ id: 'x', from: 'A', to: 'A', text: 't' })); await assert.rejects(mb.send({ id: 'x', from: 'A', to: 'B', type: 'zzz', text: 't' }));
});
