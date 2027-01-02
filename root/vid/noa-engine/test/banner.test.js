import test from 'node:test';
import assert from 'node:assert/strict';
import { collect, render, createBannerPlugin, httpPublisher } from '../src/plugins/status-banner.js';

const fakeTests = () => ({ pass: 7, fail: 1, ok: false });
const now = () => new Date('2026-10-19T12:00:00Z');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const ms = task => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bn-')), 'm.json'); fs.writeFileSync(f, JSON.stringify({ task })); return f; };
const T = { name: 'LiveAct тест', resource: 'RTX 6000 Ada, $0.74/ч', current: 16, total: 29, unit: 'блоков', job: [1, 2], speed: '9 с на блок' };
test('render: формат эталона — одна короткая строка', () => {
  const t = render(collect({ cwd: '.', milestonesFile: ms(T), tests: () => ({ pass: 7, fail: 0, ok: true }), now }));
  assert.equal(t, 'LiveAct тест (RTX 6000 Ada, $0.74/ч): [▓▓▓▓▓▓░░░░] ~16/29 блоков (~55%), задание 1 из 2, ~9 с на блок');
  assert.ok(!t.includes('\n'));
});
test('нет активной задачи — баннера нет (render=null)', () => {
  assert.equal(render(collect({ cwd: '.', milestonesFile: '/nonexistent', tests: fakeTests, now })), null);
});
test('падающие тесты и блокер выводятся в той же строке', () => {
  const t = render(collect({ cwd: '.', milestonesFile: ms({ ...T, blocker: 'OAuth' }), tests: fakeTests, now }));
  assert.match(t, /тесты падают: 1; блокер: OAuth$/);
});
test('публикует только при изменении; без задачи снимает баннер один раз', async () => {
  const sent = []; let cleared = 0; const f = ms(T); let cur = 16;
  const p = createBannerPlugin({ cwd: '.', milestonesFile: f, publish: async t => sent.push(t), clear: async () => cleared++, tests: () => ({ pass: 5, fail: 0, ok: true }), now });
  assert.equal(await p.tick(), true); assert.equal(await p.tick(), false);
  fs.writeFileSync(f, JSON.stringify({ task: { ...T, current: 17 } })); assert.equal(await p.tick(), true);
  fs.writeFileSync(f, '{}'); assert.equal(await p.tick(), true); assert.equal(await p.tick(), false);
  assert.equal(sent.length, 2); assert.equal(cleared, 1);
});
test('httpPublisher шлёт ключ и session_id, ошибка HTTP -> throw', async () => {
  let req; const ok = httpPublisher({ url: 'u', key: 'k', sessionId: 'sesX', fetchImpl: async (u, o) => (req = { u, o }, { ok: true }) });
  await ok('hi'); assert.equal(req.o.headers['x-generation-key'], 'k'); assert.equal(JSON.parse(req.o.body).session_id, 'sesX');
  const bad = httpPublisher({ url: 'u', key: 'k', sessionId: 's', fetchImpl: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(bad('x'), /403/);
});
