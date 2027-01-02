import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { exportHome, importHome } from '../src/transfer.js';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tr-'));
test('экспорт/импорт: файлы переезжают, секреты нет, бэкап создаётся', () => {
  const a = tmp(), b = tmp();
  fs.mkdirSync(path.join(a, 'skills/x'), { recursive: true }); fs.writeFileSync(path.join(a, 'skills/x/SKILL.md'), 'навык'); fs.writeFileSync(path.join(a, 'skills/x/api-token.txt'), 'секрет'); fs.writeFileSync(path.join(a, 'cron.json'), '[]');
  fs.writeFileSync(path.join(b, 'cron.json'), '[1]');
  const code = exportHome(a); assert.ok(code.startsWith('NOA1.'));
  const r = importHome(b, code, { now: () => 7 });
  assert.equal(fs.readFileSync(path.join(b, 'skills/x/SKILL.md'), 'utf8'), 'навык'); assert.ok(!fs.existsSync(path.join(b, 'skills/x/api-token.txt')));
  assert.equal(fs.readFileSync(path.join(b, 'cron.json'), 'utf8'), '[]'); assert.ok(fs.existsSync(path.join(r.backup, 'before.json')));
  assert.throws(() => importHome(b, 'мусор'));
});
