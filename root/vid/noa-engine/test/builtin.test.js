import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTurn } from '../src/loop.js';
import { ToolRegistry } from '../src/tools.js';
import { makePermissions, withJournal } from '../src/permissions.js';
import { builtinTools } from '../src/builtin/index.js';
import { mockProvider } from '../src/providers/mock.js';

const collect = async g => { const a = []; for await (const e of g) a.push(e); return a; };
const mk = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'noa-'));
  const reg = new ToolRegistry(); builtinTools().forEach(t => reg.add(t));
  return { root, reg, tool: n => reg.get(n) };
};

test('write → read → edit → grep → glob', async () => {
  const { root, tool } = await mk(); const ctx = { root };
  await tool('write').run({ path: 'a/x.txt', content: 'one\ntwo\nthree' }, ctx);
  assert.match(await tool('read').run({ path: 'a/x.txt', offset: 1, limit: 1 }, ctx), /2\ttwo/);
  await tool('edit').run({ path: 'a/x.txt', old: 'two', new: '2' }, ctx);
  assert.match(await tool('grep').run({ pattern: '^2$' }, ctx), /a\/x\.txt:2:2/);
  assert.equal(await tool('glob').run({ pattern: '**/*.txt' }, ctx), 'a/x.txt');
});

test('edit: не найдено и неуникально — ошибка', async () => {
  const { root, tool } = await mk(); const ctx = { root };
  await tool('write').run({ path: 'f', content: 'aa' }, ctx);
  await assert.rejects(tool('edit').run({ path: 'f', old: 'zz', new: 'y' }, ctx), /not found/);
  await assert.rejects(tool('edit').run({ path: 'f', old: 'a', new: 'b' }, ctx), /not unique/);
});

test('песочница: выход за root запрещён', async () => {
  const { root, tool } = await mk();
  await assert.rejects(tool('read').run({ path: '../etc/passwd' }, { root }), /outside sandbox/);
  await assert.rejects(tool('write').run({ path: '/etc/x', content: '' }, { root }), /outside sandbox/);
});

test('bash: вывод и код выхода, таймаут', async () => {
  const { root, tool } = await mk();
  assert.match(await tool('bash').run({ command: 'echo hi; exit 3' }, { root }), /hi[\s\S]*\[exit 3\]/);
  assert.match(await tool('bash').run({ command: 'sleep 5', timeout: 100 }, { root }), /exit SIGKILL/);
});

test('цикл + права + журнал: write требует ask, read — нет', async () => {
  const { root, reg } = await mk();
  const journal = [];
  const p = mockProvider([
    [{ type: 'tool_call', id: '1', name: 'write', input: { path: 'n.txt', content: 'q' } }, { type: 'tool_call', id: '2', name: 'read', input: { path: 'n.txt' } }, { type: 'stop', reason: 'tool_use' }],
    [{ type: 'text', text: 'ok' }, { type: 'stop', reason: 'end_turn' }],
  ]);
  const ev = await collect(runTurn({ provider: p, tools: reg, messages: [{ role: 'user', content: 'x' }],
    permissions: withJournal(makePermissions({ ask: async () => false }), e => journal.push(e)), ctx: { root } }));
  const res = ev.filter(e => e.type === 'tool_result');
  assert.equal(res[0].denied, true);
  assert.equal(journal.length, 2);
  assert.deepEqual(Object.fromEntries(journal.map(j => [j.tool, j.allow])), { write: false, read: true });
  await assert.rejects(fs.access(path.join(root, 'n.txt')));
});

test('setMode(auto) снимает вопросы на лету', async () => {
  const { makePermissions } = await import('../src/permissions.js');
  const check = makePermissions({ mode: 'default', ask: async () => false });
  const w = { name: 'write' };
  assert.equal((await check(w, {})).allow, false);
  check.setMode('auto');
  assert.equal((await check(w, {})).allow, true);
});

test('unrestricted снимает песочницу путей', async () => {
  const { resolveIn } = await import('../src/builtin/index.js');
  assert.equal(resolveIn('/tmp/x', '/etc/hostname', true), '/etc/hostname');
  assert.throws(() => resolveIn('/tmp/x', '/etc/hostname'), /outside sandbox/);
});
