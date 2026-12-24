import test from 'node:test';
import assert from 'node:assert/strict';
import { routerProvider } from '../src/router.js';
import { mockProvider } from '../src/providers/mock.js';

const collect = async g => { const a = []; for await (const e of g) a.push(e); return a; };
const bad = mockProvider([[{ type: 'stop', reason: 'error' }]]);
const good = mockProvider([[{ type: 'text', text: 'ok' }, { type: 'usage', inputTokens: 1000000, outputTokens: 0 }, { type: 'stop', reason: 'end_turn' }]]);

test('падение первого → второй, с ценой и onSwitch', async () => {
  const sw = [];
  const ev = await collect(routerProvider([bad, { provider: good, price: { inPerM: 3, outPerM: 15 } }], { onSwitch: s => sw.push(s) }).stream({ messages: [] }));
  assert.equal(ev.find(e => e.type === 'text').text, 'ok');
  assert.equal(ev.find(e => e.type === 'usage').costUsd, 3);
  assert.equal(sw.length, 1);
});

test('исключение первого → второй', async () => {
  const boom = { name: 'boom', async *stream() { throw new Error('net'); } };
  const ev = await collect(routerProvider([boom, mockProvider([[{ type: 'text', text: 'b' }, { type: 'stop', reason: 'end_turn' }]])]).stream({ messages: [] }));
  assert.equal(ev[0].text, 'b');
});

test('все упали → stop error; после начала вывода не переключается', async () => {
  const ev = await collect(routerProvider([mockProvider([[{ type: 'stop', reason: 'error' }]]), mockProvider([[{ type: 'stop', reason: 'error' }]])]).stream({ messages: [] }));
  assert.equal(ev.at(-1).reason, 'error');
  const half = { name: 'half', async *stream() { yield { type: 'text', text: 'a' }; throw new Error('cut'); } };
  await assert.rejects(collect(routerProvider([half, good]).stream({ messages: [] })), /cut/);
});
