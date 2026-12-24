import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { ToolRegistry } from '../src/tools.js';
import { builtinTools } from '../src/builtin/index.js';
import { createCheckpoints } from '../src/plugins/checkpoint.js';
import { createTrace, readTrace, replayProvider } from '../src/plugins/trace.js';
import { buildProvider } from '../src/config.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'noa-'));
test('контрольные точки: write/edit откатываются', async () => {
  const d = tmp(), f = path.join(d, 'a.txt'); fs.writeFileSync(f, 'one');
  const tools = new ToolRegistry(); builtinTools().forEach(t => tools.add(t));
  const cp = createCheckpoints({ dir: path.join(d, 'cp') }); cp.wrap(tools);
  await tools.get('write').run({ path: f, content: 'two' }, { root: d, unrestricted: true });
  await tools.get('write').run({ path: path.join(d, 'b.txt'), content: 'new' }, { root: d, unrestricted: true });
  assert.equal(fs.readFileSync(f, 'utf8'), 'two');
  assert.equal(cp.rollbackTo(1), 2);
  assert.equal(fs.readFileSync(f, 'utf8'), 'one'); assert.equal(fs.existsSync(path.join(d, 'b.txt')), false);
});
test('трасса: запись и воспроизведение', async () => {
  const d = tmp(), t = createTrace(path.join(d, 't.jsonl'));
  [{ type: 'text', text: 'hi' }, { type: 'tool_call', id: '1', name: 'read', input: {} }, { type: 'tool_result', id: '1', output: 'x' }, { type: 'text', text: 'ok' }, { type: 'done', reason: 'end_turn' }].forEach(e => t.record(e));
  const p = replayProvider(readTrace(t.file)); const out = [];
  for await (const e of p.stream()) out.push(e.type); for await (const e of p.stream()) out.push(e.type);
  assert.deepEqual(out, ['text', 'tool_call', 'stop', 'text', 'stop']);
});
test('цепочка: opencode-free → router с нулевой ценой', () => {
  const p = buildProvider([{ type: 'claude' }, { type: 'opencode-free', model: 'x' }], { cwd: '.' });
  assert.match(p.name, /^router\(/);
});
