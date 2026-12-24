import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const noa = new URL('../../bin/noa.js', import.meta.url).pathname;
const run = (...a) => spawnSync(process.execPath, [noa, ...a], { encoding: 'utf8', env: { ...process.env, NOA_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'noa-cli-')) } });
test('noa update status работает без файла доверенных ключей', () => { const r = run('update', 'status'); assert.equal(r.status, 0, r.stderr); });
test('noa age / theme показывают справку (код 2 допустим) и логотип', () => {
  for (const c of ['age', 'theme']) { const r = run(c); assert.match(r.stdout + r.stderr, /Команды:/); assert.match(r.stdout + r.stderr, /NOVUS/); }
});
test('noa export/import: код переносит навыки между домами', async () => {
  const { spawnSync } = await import('node:child_process'); const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'ea-')), b = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-'));
  fs.mkdirSync(path.join(a, 'skills'), { recursive: true }); fs.writeFileSync(path.join(a, 'skills/s.md'), 'x');
  const bin = new URL('../../bin/noa.js', import.meta.url).pathname;
  const ex = spawnSync(process.execPath, [bin, 'export'], { env: { ...process.env, NOA_HOME: a }, encoding: 'utf8' });
  assert.equal(ex.status, 0); const code = ex.stdout.trim().split('\n').pop();
  const im = spawnSync(process.execPath, [bin, 'import', code], { env: { ...process.env, NOA_HOME: b }, encoding: 'utf8' });
  assert.equal(im.status, 0); assert.equal(fs.readFileSync(path.join(b, 'skills/s.md'), 'utf8'), 'x');
});
