import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Финальный контракт экспорта (владелец 21.10.2026, по API-CONTRACT Шифровальщика):
// одноразовость = только блок ПОВТОРНОГО export на источнике, если one-time был включён;
// .age автономен и не «сгорает» при install; reserve/commit и callback не нужны.
// Поля: canExport + export:{status:'available'|'exported', policy:'one-time', exportedAt}.
// UI при available: кнопка «⬇ Экспорт» + выбор «Одноразовый» (не отмечен → reusable, отмечен → one-time).
// При exported: кнопки и выбора нет, надпись «Передан (одноразовый экспорт)».
// Живые файлы UI: public/modules/modules.js (список /modules/) и public/modules/view.js (карточка модуля).
// public/modules-ui.js — legacy, оставлен только для отката: его не подключает ни одна страница.
const list = await readFile(new URL('./public/modules/modules.js', import.meta.url), 'utf8');
const view = await readFile(new URL('./public/modules/view.js', import.meta.url), 'utf8');
const listPage = await readFile(new URL('./public/modules/index.html', import.meta.url), 'utf8');
const viewPage = await readFile(new URL('./public/modules/view.html', import.meta.url), 'utf8');
// Оба живых UI обязаны следовать контракту.
for (const [name, src] of [['modules.js', list], ['view.js', view]]) {
  test(`${name}: выбор «Одноразовый» — не отмечен reusable, отмечен one-time`, () => {
    assert.match(src, /type: 'checkbox'/, `${name}: выбор политики — чекбокс`);
    assert.match(src, /const policy = once \? 'one-time' : 'reusable'/, `${name}: политика по чекбоксу`);
    assert.match(src, /export\?policy=\$\{policy\}/, `${name}: политика уходит на сервер в query`);
  });
  test(`${name}: после one-time — «Передан (одноразовый экспорт)», кнопки нет`, () => {
    assert.match(src, /m\.export \|\| \{\}/, `${name}: статус берётся из export`);
    assert.match(src, /e\.status === 'exported'[\s\S]{0,140}Передан \(одноразовый экспорт\)/, `${name}: надпись по контракту`);
    assert.match(src, /m\.canExport === false/, `${name}: canExport=false прячет кнопку`);
  });
  test(`${name}: повтор one-time → 409 показываем error как текст, сырой JSON не отдаём`, () => {
    assert.match(src, /r\.status === 409/, `${name}: 409 распознаётся`);
    assert.match(src, /j\.error \|\| 'Экспорт уже был выполнен как одноразовый'/, `${name}: текст ошибки берётся у сервера`);
    assert.match(src, /await r\.blob\(\)/, `${name}: файл скачивается как blob`);
    // Список обновляется через load(), карточка — через render() (в view.js say() затирает box).
    const refresh = name === 'modules.js' ? /await load\(\); return;/ : /await render\(\);[\s\S]{0,120}note\(/;
    assert.match(src, refresh, `${name}: после 409 список/карточка обновляются`);
  });
  test(`${name}: нет слепой ссылки на export — иначе сырой JSON вместо файла`, () => {
    assert.doesNotMatch(src, /location\.href = `\/api\/modules\/\$\{m\.id\}\/export`/,
      `${name}: экспорт идёт только через exportModule (fetch + blob), переход по ссылке убран`);
  });
  test(`${name}: запрещённые серверу поля в UI не упоминаются`, () => {
    for (const secret of ['redeemSecret', 'moduleDigest', 'sourceInstance', 'transferId', 'signerKeyId', 'recovery']) {
      assert.ok(!src.includes(secret), `${name}: запрещённое поле ${secret} не упоминается`);
    }
  });
  test(`${name}: устаревшие статусы pending/used убраны`, () => {
    assert.doesNotMatch(src, /status === 'pending'/, `${name}: статуса pending больше нет`);
    assert.doesNotMatch(src, /status === 'used'/, `${name}: статуса used больше нет`);
  });
  test(`${name}: нет самоссылки const X = X(...) — TDZ ломает страницу целиком`, () => {
    // Регрессия: `const btn = btn(...)` внутри функции → «Cannot access 'btn' before initialization»,
    // страница модулей переставала рисовать карточки. Проверяем все живые UI-файлы.
    assert.doesNotMatch(src, /const ([a-zA-Z_$][\w$]*) = \1\s*\(/,
      `${name}: нет инициализации через собственное имя`);
  });
}

test('версии скриптов подняты — браузер возьмёт новый код', () => {
  const listVersion = Number(/src="\/modules\.js\?v=(\d+)"/.exec(listPage)[1]);
  const viewVersion = Number(/src="\/view\.js\?v=(\d+)"/.exec(viewPage)[1]);
  assert.ok(listVersion >= 9, 'версия /modules.js поднята: ' + listVersion);
  assert.ok(viewVersion >= 8, 'версия /view.js поднята: ' + viewVersion);
});

test('UI показывает криптографический профиль доставки U/T (контракт 22.10)', () => {
  for (const [name, src] of [['modules.js', list], ['view.js', view]]) {
    assert.match(src, /deliveryLabel/, `${name}: есть подпись профиля доставки`);
    assert.match(src, /универсальный \(любая доверенная сеть\)/, `${name}: профиль universal описан понятно`);
    assert.match(src, /привязан к цели \(только эта цель\)/, `${name}: профиль target-bound описан понятно`);
    assert.match(src, /e\.deliveryMode/, `${name}: профиль берётся от сервера`);
  }
});

test('UI показывает время последней выдачи (export.exportedAt) и профиль доставки (контракт 22.10)', () => {
  for (const [name, src] of [['modules.js', list], ['view.js', view]]) {
    assert.match(src, /issuedLabel\(e\.exportedAt\)/, `${name}: время последней выдачи берётся от сервера`);
    assert.match(src, /export-issued/, `${name}: подпись времени выдачи выводится`);
    assert.match(src, /универсальный \(любая доверенная сеть\)/, `${name}: universal описан понятно`);
    assert.match(src, /привязан к цели \(только эта цель\)/, `${name}: target-bound описан понятно`);
  }
});
