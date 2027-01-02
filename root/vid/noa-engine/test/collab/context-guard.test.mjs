import test from 'node:test';
import assert from 'node:assert/strict';
import { createContextGuard } from '../../src/collab/context-guard.mjs';

const u = (n) => ({ cache_read_input_tokens: n });

test('ниже мягкого порога — ok и без записи в журнал', () => {
  const g = createContextGuard();
  assert.equal(g.decide('a', u(50_000)).action, 'ok');
  assert.equal(g.log().length, 0);
});

test('мягкий и жёсткий пороги', () => {
  const g = createContextGuard();
  assert.equal(g.decide('a', u(100_000)).action, 'compact');
  assert.equal(g.decide('a', u(250_000)).action, 'compact-required');
});

test('размер = input + cache_read + cache_creation', () => {
  const g = createContextGuard();
  assert.equal(g.size({ input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 }), 6);
});

test('две неудачные компактизации подряд останавливают агента, удачная сбрасывает счётчик', () => {
  const g = createContextGuard({ maxCompactFails: 2 });
  g.decide('a', u(120_000));
  assert.equal(g.compacted('a', u(120_000)).ok, false);
  assert.equal(g.decide('a', u(120_000)).action, 'compact');
  assert.equal(g.compacted('a', u(130_000)).fails, 2);
  assert.equal(g.decide('a', u(130_000)).action, 'halt');
  assert.equal(g.compacted('a', u(40_000)).ok, true);
  assert.equal(g.decide('a', u(40_000)).action, 'ok');
});

test('агенты независимы', () => {
  const g = createContextGuard({ maxCompactFails: 1 });
  g.compacted('a', u(150_000));
  assert.equal(g.decide('a', u(150_000)).action, 'halt');
  assert.equal(g.decide('b', u(150_000)).action, 'compact');
});

test('некорректные пороги отвергаются', () => {
  assert.throws(() => createContextGuard({ softLimit: 200, hardLimit: 100 }));
});
