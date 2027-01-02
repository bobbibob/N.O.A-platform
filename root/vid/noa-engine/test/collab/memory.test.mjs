import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMemory, buildSummary, assembleContext } from '../../src/collab/memory.mjs';

const mk = async () => createMemory({ dir: await mkdtemp(path.join(tmpdir(), 'mem-')) });

test('заметка пишется файлом и попадает в индекс', async () => {
  const m = await mk();
  const f = await m.save({ type: 'fact', title: 'Порт веба', body: 'dubbing_web слушает 3000' });
  assert.match(f, /^fact-/);
  assert.match(await readFile(m.indexFile, 'utf8'), /Порт веба/);
});

test('решение не перезаписывается: старая версия остаётся', async () => {
  const m = await mk();
  await m.save({ type: 'decision', title: 'Лимиты на гостя', body: 'нужны' });
  const f2 = await m.save({ type: 'decision', title: 'Лимиты на гостя', body: 'не нужны' });
  assert.match(f2, /-v2\.md$/);
  const all = await m.byType('decision');
  assert.equal(all.length, 2);
  assert.ok(all.some((n) => n.body === 'нужны') && all.some((n) => n.body === 'не нужны'));
});

test('параллельные записи не теряются и индекс цел', async () => {
  const m = await mk();
  await Promise.all(Array.from({ length: 20 }, (_, i) => m.save({ type: 'fact', title: 'f' + i, body: 'b' + i })));
  const idx = (await readFile(m.indexFile, 'utf8')).trim().split('\n');
  assert.equal(idx.length, 20);
  assert.equal((await readFile(m.journal, 'utf8')).trim().split('\n').length, 20);
});

test('поиск возвращает нужное, а не всё', async () => {
  const m = await mk();
  await m.save({ type: 'fact', title: 'Диск', body: 'занято 92%' });
  await m.save({ type: 'fact', title: 'Порт', body: '3000' });
  const r = await m.search('92%');
  assert.equal(r.length, 1);
  assert.equal(r[0].title, 'Диск');
  assert.deepEqual(await m.search('нет такого'), []);
});

test('неверный тип и пустые поля отвергаются', async () => {
  const m = await mk();
  await assert.rejects(m.save({ type: 'x', title: 't', body: 'b' }));
  await assert.rejects(m.save({ type: 'fact', title: '', body: 'b' }));
});

test('сводка требует дословного поручения и содержит решения', () => {
  assert.throws(() => buildSummary({ goal: 'g' }));
  const s = buildSummary({ goal: 'аудит', lastOrder: 'Делай', decisions: ['лимиты не нужны'], todo: ['тесты'] });
  assert.match(s, /Делай/);
  assert.match(s, /лимиты не нужны/);
  assert.doesNotMatch(s, /## Сделано/);
});

test('сброс без потери решений: после сборки контекста решения находятся в памяти и в сводке', async () => {
  const m = await mk();
  await m.save({ type: 'decision', title: 'Подписка для чужих платформ', body: 'допустима' });
  const decisions = (await m.byType('decision')).map((n) => `${n.title}: ${n.body}`);
  const ctx = assembleContext({
    prefix: 'RULES', summary: buildSummary({ lastOrder: 'Делай', decisions }),
    tail: Array.from({ length: 10 }, (_, i) => 'm' + i),
  });
  assert.equal(ctx.tail.length, 6);
  assert.equal(ctx.tail.at(-1), 'm9');
  assert.match(ctx.summary, /Подписка для чужих платформ: допустима/);
  assert.equal((await readdir(path.dirname(m.indexFile))).includes('notes'), true);
});
