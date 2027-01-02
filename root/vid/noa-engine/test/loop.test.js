import test from 'node:test';
import assert from 'node:assert/strict';
import { runTurn } from '../src/loop.js';
import { ToolRegistry } from '../src/tools.js';
import { makePermissions } from '../src/permissions.js';
import { Budget } from '../src/guards.js';
import { mockProvider } from '../src/providers/mock.js';

const collect = async g => { const a = []; for await (const e of g) a.push(e); return a; };
const reg = () => new ToolRegistry()
  .add({ name: 'echo', readOnly: true, run: i => 'echo:' + i.x })
  .add({ name: 'write', run: () => 'written' });
const base = (p, extra = {}) => ({ provider: p, tools: reg(), messages: [{ role: 'user', content: 'hi' }], permissions: makePermissions(), ...extra });

test('текст без инструментов → end_turn', async () => {
  const ev = await collect(runTurn(base(mockProvider([[{ type: 'text', text: 'ок' }, { type: 'stop', reason: 'end_turn' }]]))));
  assert.equal(ev.at(-1).reason, 'end_turn');
});

test('параллельные вызовы: порядок результатов = порядку вызовов, второй ход получает результаты', async () => {
  const p = mockProvider([
    [{ type: 'tool_call', id: 'a', name: 'echo', input: { x: 1 } }, { type: 'tool_call', id: 'b', name: 'echo', input: { x: 2 } }, { type: 'stop', reason: 'tool_use' }],
    [{ type: 'text', text: 'готово' }, { type: 'stop', reason: 'end_turn' }],
  ]);
  const ev = await collect(runTurn(base(p)));
  assert.deepEqual(ev.filter(e => e.type === 'tool_result').map(e => e.output), ['echo:1', 'echo:2']);
  assert.equal(p.calls[1], 3);
  assert.equal(ev.at(-1).reason, 'end_turn');
});

test('права: write без approver → отказ; с approver → выполнено', async () => {
  const mk = () => mockProvider([[{ type: 'tool_call', id: 'w', name: 'write', input: {} }, { type: 'stop', reason: 'tool_use' }], []]);
  let ev = await collect(runTurn(base(mk())));
  assert.equal(ev.find(e => e.type === 'tool_result').isError, true);
  ev = await collect(runTurn(base(mk(), { permissions: makePermissions({ ask: async () => true }) })));
  assert.equal(ev.find(e => e.type === 'tool_result').output, 'written');
});

test('plan-режим блокирует не-readOnly даже при allow-правиле', async () => {
  const p = mockProvider([[{ type: 'tool_call', id: 'w', name: 'write', input: {} }, { type: 'stop', reason: 'tool_use' }], []]);
  const ev = await collect(runTurn(base(p, { permissions: makePermissions({ mode: 'plan', rules: [{ tool: '*', action: 'allow' }] }) })));
  assert.match(ev.find(e => e.type === 'tool_result').output, /plan mode/);
});

test('детектор зацикливания останавливает цикл', async () => {
  const same = [{ type: 'tool_call', id: 'x', name: 'echo', input: { x: 1 } }, { type: 'stop', reason: 'tool_use' }];
  const ev = await collect(runTurn(base(mockProvider([same, same, same, same]))));
  assert.equal(ev.at(-1).reason, 'loop');
});

test('бюджет токенов останавливает цикл', async () => {
  const t = [{ type: 'usage', inputTokens: 900, outputTokens: 200 }, { type: 'tool_call', id: 'x', name: 'echo', input: { x: 1 } }, { type: 'stop', reason: 'tool_use' }];
  const ev = await collect(runTurn(base(mockProvider([t, t]), { budget: new Budget({ maxTokens: 1000 }) })));
  assert.equal(ev.at(-1).reason, 'budget');
});

test('отмена через AbortSignal', async () => {
  const ac = new AbortController(); ac.abort();
  const ev = await collect(runTurn(base(mockProvider([]), { signal: ac.signal })));
  assert.equal(ev.at(-1).reason, 'aborted');
});

test('maxSteps ограничивает ходы; неизвестный инструмент → ошибка результата', async () => {
  const mk = n => [{ type: 'tool_call', id: 'u' + n, name: 'nope', input: { n } }, { type: 'stop', reason: 'tool_use' }];
  const ev = await collect(runTurn(base(mockProvider([mk(1), mk(2), mk(3)]), { maxSteps: 2 })));
  assert.equal(ev.at(-1).reason, 'max_steps');
  assert.match(ev.find(e => e.type === 'tool_result').output, /unknown tool/);
});

test('external tool_call не исполняется циклом (только трасса)', async () => {
  const { runTurn } = await import('../src/loop.js');
  const { ToolRegistry } = await import('../src/tools.js');
  const provider = { name: 'ext', external: true, async *stream() {
    yield { type: 'tool_call', id: 'x', name: 'Bash', input: {}, external: true };
    yield { type: 'text', text: 'ok' }; yield { type: 'stop', reason: 'end_turn' }; } };
  const evs = []; for await (const e of runTurn({ provider, tools: new ToolRegistry(), messages: [{ role: 'user', content: 'q' }], permissions: async () => ({ allow: true }) })) evs.push(e.type);
  assert.deepEqual(evs, ['tool_call', 'text', 'done']);
});

test('инструмент падает подряд с разными входами → loop', async () => {
  const tools = new ToolRegistry().add({ name: 'bad', readOnly: true, run: () => { throw new Error('boom'); } });
  const turns = Array.from({ length: 8 }, (_, i) => [{ type: 'tool_call', id: 'b' + i, name: 'bad', input: { n: i } }, { type: 'stop', reason: 'tool_use' }]);
  const ev = await collect(runTurn({ provider: mockProvider(turns), tools, messages: [{ role: 'user', content: 'hi' }], permissions: makePermissions() }));
  assert.equal(ev.at(-1).reason, 'loop');
  assert.equal(ev.filter(e => e.type === 'tool_result').length, 5);
});
