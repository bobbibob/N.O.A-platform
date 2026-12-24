import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
import test from 'node:test'; import assert from 'node:assert/strict';
import { createPushThrottle, LIMITS } from './push-throttle.mjs';
test('dedupe, per-agent and global limits, window expiry', () => {
  let t = 0; const th = createPushThrottle({ now: () => t });
  assert.equal(th.admit('a', 'Привет', true).ok, true);
  assert.equal(th.admit('a', ' привет ', true).reason, 'duplicate');
  assert.equal(th.admit('a', 'x2', true).ok, true); assert.equal(th.admit('a', 'x3', true).ok, true);
  assert.equal(th.admit('a', 'x4', true).reason, 'agent-limit');
  assert.equal(th.admit('a', 'quiet1', false).ok, true);
  for (let i = 0; i < 6; i++) th.admit('b' + i, 'm' + i, false);
  for (let i = 0; i < 12; i++) th.admit('c' + i, 'n' + i, false);
  assert.equal(th.admit('z', 'late', false).reason, 'global-limit');
  t = LIMITS.windowMs + 1; assert.equal(th.admit('a', 'x4', true).ok, true);
});
