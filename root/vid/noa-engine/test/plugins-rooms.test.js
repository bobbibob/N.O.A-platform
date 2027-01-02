import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileRooms, roomTools } from '../src/plugins/rooms.js';
test('комнаты: post/read между экземплярами, since, защита имени', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-')); let t = 1;
  const a = fileRooms(d, () => t++), b = fileRooms(d);
  a.post('team', 'A', 'привет'); a.post('team', 'A', 'второе');
  assert.equal(b.read('team').length, 2); assert.equal(b.read('team', { since: 1 }).length, 1);
  assert.deepEqual(b.list(), ['team']); assert.throws(() => a.post('../x', 'A', 'y'));
  const tool = roomTools(b, 'B').find(x => x.name === 'room_post'); await tool.run({ room: 'team', text: 'ok' });
  assert.equal(a.read('team').at(-1).from, 'B');
});
