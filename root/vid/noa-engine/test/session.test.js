import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore, compact, estimateTokens, offloadBig, loadMemory, remember } from '../src/session.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'noa-'));
test('сессия: append/load/list/replace с бэкапом', () => {
  const s = new SessionStore(tmp()); const id = s.create();
  s.append(id, [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]);
  s.append(id, [{ role: 'user', content: 'c' }]);
  assert.equal(s.load(id).length, 3); assert.equal(s.last(), id);
  s.replace(id, [{ role: 'user', content: 'x' }]);
  assert.equal(s.load(id).length, 1);
  assert.ok(fs.readdirSync(s.dir).some(f => f.includes('.bak-')));
  assert.deepEqual(s.load('нет'), []);
});
test('компактизация: сводка, хвост цел, пары tool не рвутся', async () => {
  const big = 'x'.repeat(2000);
  const msgs = [];
  for (let i = 0; i < 10; i++) {
    msgs.push({ role: 'user', content: 'q' + i + big });
    msgs.push({ role: 'assistant', content: [{ type: 'tool_call', id: 't' + i, name: 'r', input: {} }] });
    msgs.push({ role: 'user', content: [{ type: 'tool_result', id: 't' + i, output: 'ok' }] });
  }
  const r = await compact(msgs, { summarize: async o => 'сводка ' + o.length, threshold: 1000, keep: 4 });
  assert.ok(r.compacted); assert.match(r.msgs[0].content, /сводка/);
  const first = r.msgs[1]; assert.equal(first.role, 'user'); assert.equal(typeof first.content, 'string');
  assert.ok(estimateTokens(r.msgs) < estimateTokens(msgs));
  assert.equal((await compact(msgs, { summarize: async () => '', threshold: 1e9 })).compacted, false);
});
test('большие результаты уходят в файл', () => {
  const d = tmp();
  const out = offloadBig([{ role: 'user', content: [{ type: 'tool_result', id: 'z1', output: 'y'.repeat(9000) }] }], d);
  assert.ok(out[0].content[0].output.length < 1500); assert.equal(fs.readFileSync(path.join(d, 'z1.txt'), 'utf8').length, 9000);
});
test('память: AGENTS.md вверх + memory.md', () => {
  const root = tmp(), sub = path.join(root, 'a', 'b'); fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'ПРАВИЛО1'); const home = tmp(); remember('факт', home);
  const m = loadMemory(sub, home); assert.match(m, /ПРАВИЛО1/); assert.match(m, /факт/);
});
