import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { isDue, createCron } from '../src/plugins/cron.js';
test('every N', () => { assert.ok(isDue('every 30m', 31 * 60e3, 0)); assert.ok(!isDue('every 30m', 29 * 60e3, 0)); assert.ok(isDue('every 2h', 3 * 3600e3, 0)); });
test('5 полей', () => {
  const t = new Date(2026, 9, 19, 9, 30).getTime();
  assert.ok(isDue('30 9 * * *', t, 0)); assert.ok(isDue('*/15 9 * * *', t, 0)); assert.ok(isDue('0,30 * * * *', t, 0));
  assert.ok(!isDue('31 9 * * *', t, 0)); assert.ok(!isDue('30 9 * * *', t, t + 5000), 'не дважды за минуту');
  assert.throws(() => isDue('bad', t));
});
test('хранилище: add/due/remove', () => {
  const c = createCron(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-')), 'cron.json'));
  const j = c.add('every 1m', 'проверь почту'); assert.equal(c.due(Date.now() + 30e3).length, 0);
  assert.equal(c.due(Date.now() + 61e3)[0].prompt, 'проверь почту'); c.remove(j.id); assert.equal(c.list().length, 0);
});
