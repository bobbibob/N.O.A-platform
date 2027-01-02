import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
// Сверка живых файлов с финальным контрактом AGE2
// (noam2-prototype/integration/API-CONTRACT.md, 21.10.2026, после решений authority/agent/#81).
// Контракт сервера живёт в адаптере и registry, контракт UI — в двух живых ветках
// (public/modules/modules.js, public/modules/view.js). Скрипт-исполнитель: age2-contract-check.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { deliveryModeFor } = await import('./lib/module-export-registry.mjs');
const R = new URL('./', import.meta.url);
const read = p => readFile(new URL(p, R), 'utf8');
const [web, reg, adapter, lst, vw] = await Promise.all([
  read('lib/modules-web.mjs'), read('lib/module-export-registry.mjs'), read('lib/secure-modules-adapter.mjs'),
  read('public/modules/modules.js'), read('public/modules/view.js'),
]);
const ui = lst + vw;
const has = (s, needle) => s.includes(needle);

test('контракт AGE2: проекция canExport + export{status,policy,exportedAt}', () => {
  assert.ok(has(web, 'listPublic()') && has(web, 'exportIssuer.projection'), 'GET /api/modules отдаёт проекцию');
  assert.ok(has(web, "m.builtin ? { ...m, canExport: false }"), 'у встроенных canExport:false');
  for (const f of ['canExport', 'status:', 'policy:', 'exportedAt']) assert.ok(has(reg, f), 'в проекции есть ' + f);
});

test('контракт AGE2: policy в запросе — по умолчанию reusable, иное значение 400', () => {
  assert.ok(has(web, "searchParams.get('policy') || 'reusable'"), 'параметр отсутствует → reusable');
  assert.ok(has(web, "!['one-time', 'reusable'].includes(policy)"), 'недопустимый policy отклоняется');
});

test('контракт AGE2: порядок сервера — проверка registry до сборки, lock после сборки', () => {
  assert.ok(adapter.indexOf('assertCanExport') < adapter.indexOf('const container = pack('),
    'one-time проверяется ДО сборки контейнера');
  assert.ok(adapter.indexOf('const container = pack(') < adapter.indexOf('await exportIssuer.record(exportMetadata)'),
    'oneTimeExported пишется ПОСЛЕ успешной сборки');
});

test('контракт AGE2: 409 с текстом «Экспорт уже был выполнен как одноразовый» и проекцией', () => {
  assert.ok(has(reg, "new Error('Экспорт уже был выполнен как одноразовый')"), 'текст ошибки ровно по контракту');
  assert.ok(has(web, 'AGE2_EXPORT_LOCKED') && has(web, '...e.projection'), 'тело 409 = error + canExport:false + export');
});

test('контракт AGE2: UI available → кнопка «⬇ Экспорт» + выбор «Одноразовый»', () => {
  assert.ok(has(ui, '⬇ Экспорт'), 'кнопка экспорта');
  assert.ok(has(ui, 'Одноразовый') && has(ui, "type: 'checkbox'"), 'выбор политики — чекбокс');
  assert.ok(has(lst, "once ? 'one-time' : 'reusable'") && has(vw, "once ? 'one-time' : 'reusable'"),
    'не отмечен → reusable, отмечен → one-time');
});

test('контракт AGE2: UI exported → «Передан (одноразовый экспорт)», кнопки и выбора нет', () => {
  assert.ok(has(ui, 'Передан (одноразовый экспорт)'), 'надпись по контракту');
  assert.ok(has(ui, "e.status === 'exported'"), 'ветка exported');
  assert.ok(has(ui, 'm.export || {}'), 'статус берётся из export');
  assert.ok(!/m\.transfer/.test(ui), 'устаревшего поля transfer нет');
});

test('контракт AGE2: 200 → blob <id>.age + refresh; 409 → текст error + refresh, без сырого JSON', () => {
  assert.ok(has(ui, 'download: `${m.id}.age`'), 'файл сохраняется как <id>.age');
  assert.ok(has(ui, "j.error || 'Экспорт уже был выполнен как одноразовый'"), 'показываем поле error как текст');
  assert.ok(!/location\.href = `\/api\/modules/.test(ui), 'слепой ссылки на export нет');
  assert.ok(has(lst, 'await load()') && has(vw, 'await render()'), 'после 200 список обновляется');
  assert.ok(has(lst, 'await load(); return;') && has(vw, 'await render();'), 'после 409 список обновляется');
});

test('контракт AGE2: наружу только canExport/status/policy/exportedAt — запрещённого в UI нет', () => {
  for (const forbidden of ['exportId', 'moduleDigest', 'signerKeyId', 'recovery', 'sourceInstance']) {
    assert.ok(!ui.includes(forbidden), 'запрещённое поле ' + forbidden + ' не упоминается в UI');
  }
  assert.ok(!/status === 'pending'|status === 'used'/.test(ui), 'устаревших статусов pending/used нет');
  assert.ok(!/installCallback|onInstall|install-callback/.test(ui), 'install callback в UI нет');
});

// Профиль доставки (deliveryMode) — независимое поле: он не выводится из policy.
// Обычные модули: reusable/universal; чувствительные (agent-transfer и неизвестные): reusable/target-bound.
test('контракт AGE2: deliveryMode — независимое поле, policy его не определяет', () => {
  for (const id of ['chat-minimize', 'studio', 'sunset', 'teach', 'theme-loader']) {
    assert.equal(deliveryModeFor(id, 'reusable'), 'universal', id + ' → universal при reusable');
    assert.equal(deliveryModeFor(id, 'one-time'), 'target-bound', id + ' → target-bound при one-time');
  }
  for (const id of ['agent-transfer', 'demo-mod', 'неизвестный-модуль']) {
    assert.equal(deliveryModeFor(id, 'reusable'), 'target-bound', id + ' → target-bound даже при reusable');
  }
});

test('контракт AGE2: UI показывает профиль U/T и не раскрывает ключи', () => {
  for (const [name, src] of [['modules.js', lst], ['view.js', vw]]) {
    assert.match(src, /U · универсальный \(любая доверенная сеть\)/, name + ': профиль U описан');
    assert.match(src, /T · привязан к цели \(только эта цель\)/, name + ': профиль T описан');
    assert.match(src, /e\.deliveryMode/, name + ': профиль берётся у сервера, а не выводится из policy');
    // Никаких ключей, слотов, digest и прочих запрещённых данных в UI.
    for (const secret of ['keyId', 'keyIds', 'recipientSlots', 'moduleDigest', 'recoveryPrivate', 'sourceInstanceId', 'exportId']) {
      assert.ok(!src.includes(secret), name + ': запрещённое поле ' + secret + ' не упоминается');
    }
  }
});
