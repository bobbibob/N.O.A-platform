import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../../src/collab/core.mjs';

const fake = (usageSeq = []) => { const calls = []; return { calls, run: async o => { calls.push(o); return { text: 'ok' + calls.length, usage: usageSeq.shift() || { input_tokens: 10 }, sessionId: o.sessionId }; } }; };
const mk = (b) => createEngine({ dir: mkdtempSync(join(tmpdir(), 'eng-')), backends: { fake: b } });

test('ход: резюмирование сессии и ответ', async () => {
  const b = fake(), e = mk(b); e.addAgent({ id: 'a', backend: 'fake' });
  assert.equal((await e.turn('a', 'привет')).text, 'ok1');
  await e.turn('a', 'ещё');
  assert.equal(b.calls[0].resume, false); assert.equal(b.calls[1].resume, true);
});
test('предохранитель: 120K → компактизация, новая сессия со сводкой и дословным поручением', async () => {
  const b = fake([{ input_tokens: 120_000 }]), e = mk(b); e.addAgent({ id: 'a', backend: 'fake', goal: 'цель' });
  await e.turn('a', 'ПОРУЧЕНИЕ-ДОСЛОВНО'); const s1 = e.agent('a').sessionId;
  await e.turn('a', 'дальше');
  assert.equal(b.calls[1].resume, false);
  assert.match(b.calls[1].text, /ПОРУЧЕНИЕ-ДОСЛОВНО/);
  assert.ok(e.events().some(x => x.type === 'compacted'));
});
test('почтовый ящик: будит свободного агента, у занятого копит и отдаёт в начале хода', async () => {
  const b = fake(), e = mk(b); e.addAgent({ id: 'a', backend: 'fake' }); e.addAgent({ id: 'b', backend: 'fake' });
  const r = await e.mailbox.send({ id: 'm1', from: 'a', to: 'b', type: 'task', text: 'сделай' });
  assert.equal(r.status, 'delivered'); assert.match(b.calls[0].text, /сделай/);
  await e.mailbox.send({ id: 'm2', from: 'a', to: 'b', type: 'notice', text: 'справка' });
  await e.turn('b', 'вопрос'); assert.match(b.calls[1].text, /справка/);
});
test('halt после двух неудачных компактизаций блокирует агента', async () => {
  const b = fake([{ input_tokens: 150_000 }]), e = mk(b); e.addAgent({ id: 'a', backend: 'fake' });
  e.guard.compacted('a', { input_tokens: 150_000 }); e.guard.compacted('a', { input_tokens: 150_000 });
  await e.turn('a', 'x'); assert.equal((await e.turn('a', 'y')).error, 'halted');
});
