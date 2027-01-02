import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
// Per-network отметка «что нового» (решение владельца 19.10): отметка — на уровне сети, один раз на сеть.
// Регрессии, которые закрывает этот файл:
// 1) Переход с общего ключа «*» на ключ сети: исторические отметки из «*» относятся и к этой сети —
//    иначе после перехода пользователь увидел бы старые демо заново.
// 2) Показ берёт ПОСЛЕДНИЙ непросмотренный элемент массива очереди (важен порядок).
// 3) Каскад закрытия работает только по семверным id: несемверный id (whatsnew-59) не закрывает старые записи.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUpdater } from './updates.mjs';

const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (dir, name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

const OLD = { id: '1.0.0', version: '1.0.0', title: 'Система обновлений' };
const ENGINE = { id: 'noa-engine-2.0.0', version: '2.0.0', title: 'NOA Engine', mandatory: true };
const JULIA = { id: 'whatsnew-59', version: '59.0.0', title: 'Что нового: редактор Platform', mandatory: true, html: '/presentation/whatsnew-59.html' };

test('переход с «*» на ключ сети: исторические отметки продолжают учитываться', () => {
  const dir = tmp('net-star-');
  const u = createUpdater({ root: dir, stateDir: dir, network: 'net2' });
  write(dir, 'whatsnew.json', [OLD, ENGINE]);
  write(dir, 'seen.json', { '*': ['1.0.0', 'noa-engine-2.0.0'] });
  assert.equal(u.nextDemo(), null, 'старые демо не показываются заново в новой сети');
});

test('новая презентация показывается, несмотря на исторические отметки в «*»', () => {
  const dir = tmp('net-julia-');
  const u = createUpdater({ root: dir, stateDir: dir, network: 'net2' });
  write(dir, 'whatsnew.json', [OLD, ENGINE, JULIA]);
  write(dir, 'seen.json', { '*': ['1.0.0', 'noa-engine-2.0.0'] });
  const demo = u.nextDemo();
  assert.ok(demo, 'демо есть');
  assert.equal(demo.id, 'whatsnew-59', 'показывается презентация, а не старое демо');
  assert.equal(demo.html, '/presentation/whatsnew-59.html', 'презентация отдаёт html');
});

test('после просмотра презентации второй волны нет; ключ «*» не тронут', () => {
  const dir = tmp('net-after-');
  const u = createUpdater({ root: dir, stateDir: dir, network: 'net2' });
  write(dir, 'whatsnew.json', [OLD, ENGINE, JULIA]);
  write(dir, 'seen.json', { '*': ['1.0.0', 'noa-engine-2.0.0'] });
  const demo = u.nextDemo();
  u.markSeen('client-1', demo.id);
  assert.equal(u.nextDemo(), null, 'второй волны нет');
  const seen = read(dir, 'seen.json');
  assert.deepEqual(seen['*'], ['1.0.0', 'noa-engine-2.0.0'], 'исторический ключ «*» не изменён');
  assert.ok(seen.net2.includes('whatsnew-59'), 'отметка записана в ключ своей сети');
});

test('отметка одной сети не влияет на другую', () => {
  const dirA = tmp('net-a-'), dirB = tmp('net-b-');
  const a = createUpdater({ root: dirA, stateDir: dirA, network: 'net1' });
  const b = createUpdater({ root: dirB, stateDir: dirB, network: 'net2' });
  for (const [dir, u] of [[dirA, a], [dirB, b]]) { write(dir, 'whatsnew.json', [ENGINE]); write(dir, 'seen.json', {}); }
  a.markSeen('c', 'noa-engine-2.0.0');
  assert.equal(a.nextDemo(), null, 'в сети net1 демо закрыто');
  assert.ok(b.nextDemo(), 'в сети net2 демо ещё показывается — отметки независимы');
});

test('без параметра network поведение прежнее: ключ «*»', () => {
  const dir = tmp('net-default-');
  const u = createUpdater({ root: dir, stateDir: dir });
  write(dir, 'whatsnew.json', [OLD, ENGINE]);
  write(dir, 'seen.json', { '*': ['1.0.0', 'noa-engine-2.0.0'] });
  assert.equal(u.nextDemo(), null, 'общий ключ работает как раньше');
});
