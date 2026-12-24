import test from 'node:test';
import assert from 'node:assert/strict';
import { resilient } from '../src/resilient.js';
const collect = async it => { const o = []; for await (const e of it) o.push(e); return o; };
const hang = signal => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted'))));

test('зависание → повтор → успех', async () => {
  let n = 0;
  const p = { name: 'x', async *stream({ signal }) { if (n++ === 0) await hang(signal); yield { type: 'text', text: 'ok' }; yield { type: 'stop', reason: 'end_turn' }; } };
  const r = resilient(p, { firstEventMs: 30, retries: 2, backoffMs: 1 });
  const ev = await collect(r.stream({}));
  assert.equal(n, 2); assert.equal(ev[0].text, 'ok');
});
test('все попытки зависли → stop:error (для router)', async () => {
  const p = { name: 'x', async *stream({ signal }) { await hang(signal); } };
  const ev = await collect(resilient(p, { firstEventMs: 20, retries: 1, backoffMs: 1 }).stream({}));
  assert.equal(ev.at(-1).reason, 'error'); assert.match(ev.at(-1).error, /нет ответа/);
});
test('ошибка до вывода повторяется, после вывода — нет', async () => {
  let n = 0;
  const p = { name: 'x', async *stream() { n++; yield { type: 'stop', reason: 'error', error: 'boom' }; } };
  const ev = await collect(resilient(p, { retries: 2, backoffMs: 1 }).stream({}));
  assert.equal(n, 3); assert.equal(ev.at(-1).error, 'boom');
});
