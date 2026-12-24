import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { roomCli } from '../src/collab/room-cli.mjs';

test('room CLI: состояние переживает вызовы, курсор чтения, права', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'noa-room-')), lines = [], out = l => lines.push(l);
  await roomCli(['create', 'r1'], { home, who: 'bob', out });
  await roomCli(['join', 'r1', 'ann'], { home, who: 'bob', out });
  await roomCli(['join', 'r1', 'eve', 'observer'], { home, who: 'bob', out });
  await roomCli(['post', 'r1', 'привет'], { home, who: 'bob', out });
  await roomCli(['post', 'r1', 'ответ'], { home, who: 'ann', out });
  await roomCli(['post', 'r1', 'шум'], { home, who: 'eve', out });
  assert.ok(lines.includes('read_only'));
  lines.length = 0;
  await roomCli(['read', 'r1'], { home, who: 'ann', out });
  assert.equal(lines.length, 2);
  lines.length = 0;
  await roomCli(['read', 'r1'], { home, who: 'ann', out });
  assert.equal(lines.length, 0);
  await assert.rejects(roomCli(['create', 'r1'], { home, who: 'bob', out }));
});
