import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
// Регрессия стыков AGE2 с веткой #80/#81 Техника (inspect → confirm):
// 1) module-inspect: AGE2-артефакт разбирается read-only (mods.inspectArtifact), а не zipUnpack;
// 2) module-confirm: mods.install асинхронен (адаптер secureModulesAdapter) — нужен await,
//    иначе теряются id/version и установка отклоняется;
// 3) module-install-jobs: AGE2-код в inspect-ветке идёт в адаптер как есть (строка 'AGE2.…'
//    или декодированный буфер), а не как обрезанный base64 AGE1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const inspect = await readFile(new URL('./lib/module-inspect.mjs', import.meta.url), 'utf8');
const confirm = await readFile(new URL('./lib/module-confirm.mjs', import.meta.url), 'utf8');
const jobs = await readFile(new URL('./lib/module-install-jobs.mjs', import.meta.url), 'utf8');
const adapter = await readFile(new URL('./lib/secure-modules-adapter.mjs', import.meta.url), 'utf8');

test('адаптер даёт read-only inspectArtifact: проверка подписи и расшифровка без установки', () => {
  assert.match(adapter, /inspectArtifact\(input\)/, 'адаптер отдаёт inspectArtifact');
  assert.match(adapter, /unpack\(source, \{ recipientPrivateKey: keyring\.recipientPrivateKey, trustedSigners: keyring\.trustedSigners \}\)/,
    'расшифровка идёт ключом платформы с проверкой доверенных подписантов');
  assert.match(adapter, /if \(!opened\.exportMetadata\) throw new Error\('AGE2: контейнер не содержит export metadata'\)/,
    'контейнер без export metadata отвергается');
});

test('inspect: AGE2 разбирается через mods.inspectArtifact, AGE1 остаётся на zipUnpack', () => {
  assert.match(inspect, /await mods\.inspectArtifact\?\.\(buf\)/, 'AGE2-артефакт идёт в адаптер (read-only)');
  assert.match(inspect, /zipUnpack\(buf\)/, 'AGE1 остаётся на ZIP-ветке');
  assert.ok(!inspect.includes('const files = zipUnpack(buf);'),
    'файлы берутся из разобранного контейнера, а не напрямую из zip');
});

test('confirm: mods.install вызывается с await — иначе теряются id/version', () => {
  assert.match(confirm, /await mods\.install\(buf\)/, 'установка в confirm асинхронная и ожидается');
  assert.ok(!/\br = mods\.install\(buf\)/.test(confirm), 'синхронный вызов mods.install убран');
});

test('install-jobs: AGE2-код в inspect-ветке доходит до адаптера целиком', () => {
  // Для AGE2 передаём строку кода или декодированный буфер контейнера, а не обрезанный base64.
  assert.match(jobs, /startsWith\('AGE2\.'\)/, 'AGE2-код распознаётся в inspect-ветке');
  assert.ok(!/code\.startsWith\('AGE1\.'\) \|\| code\.startsWith\('AGE2\.'\)\)[^;]*Buffer\.from\(code\.slice\(5\), 'base64url'\)/.test(jobs),
    'AGE2-код не режется как AGE1 base64 перед разбором');
});

test('install-jobs: AGE1-код по-прежнему разбирается как base64 (legacy не сломан)', () => {
  assert.match(jobs, /AGE1\./, 'ветка AGE1 на месте');
  assert.match(jobs, /AGE1L|CODE_PREFIX/, 'ветка AGE1L Техника на месте');
});
