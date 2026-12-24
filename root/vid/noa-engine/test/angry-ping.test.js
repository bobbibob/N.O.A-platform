import test from 'node:test';
import assert from 'node:assert/strict';
import { angryPing } from '../src/plugins/angry-ping.js';
test('пинг нарастает и останавливается при ответе', async () => {
  const sent = []; let n = 0;
  const ping = angryPing({ send: async (_, t) => sent.push(t), isAnswered: async () => ++n >= 3, sleep: async () => {} });
  const r = await ping('a', 'дело');
  assert.deepEqual(r, { answered: true, pings: 3 }); assert.match(sent[2], /ОТВЕТЬ СЕЙЧАС/);
});
test('без ответа — max попыток', async () => {
  const r = await angryPing({ send: async () => {}, isAnswered: async () => false, sleep: async () => {}, max: 2 })('a', 'x');
  assert.deepEqual(r, { answered: false, pings: 2 });
});
