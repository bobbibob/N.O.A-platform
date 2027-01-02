#!/usr/bin/env node
// Сверка живого UI с финальным контрактом AGE2 (источник истины — API-CONTRACT.md Шифровальщика).
// Задача: после обновления контракта (напр. появление deliveryMode) сказать, нужна ли правка UI.
//
// Использование: node age2-contract-watch.mjs [путь-к-контракту]
// Код: 0 — UI соответствует контракту, правка не нужна; 1 — требуется правка (перечислено в выводе).
import fs from 'node:fs';

const CONTRACT = process.argv[2] || '/opt/noa/web-agents/agent-mvi1gn6d-37902f/noam2-prototype/integration/API-CONTRACT.md';
const WEB = '/opt/noa/dubbing_web/';
const read = p => fs.readFileSync(p, 'utf8');

const contract = read(CONTRACT);
const list = read(WEB + 'public/modules/modules.js');
const view = read(WEB + 'public/modules/view.js');
const ui = list + view;

// Поля, которые контракт разрешает отдавать в браузер.
const allowedLine = contract.split('\n').find(l => /разрешены только|разрешено наружу|разрешено только/i.test(l)) || '';
const allowed = [...allowedLine.matchAll(/`?([a-zA-Z][a-zA-Z0-9.]*)`?/g)]
  .map(m => m[1])
  .filter(f => /^(canExport|export\.|export$|status|policy|exportedAt|deliveryMode)/.test(f));
const allowedSet = new Set(allowed);

// Что UI читает из ответа сервера по экспорту.
const used = new Set();
for (const m of ui.matchAll(/\bm\.(canExport|export)\b/g)) used.add(m[1]);
for (const m of ui.matchAll(/\be\.(status|policy|exportedAt|deliveryMode)\b/g)) used.add('export.' + m[1]);
for (const m of ui.matchAll(/\bexport\.(status|policy|exportedAt|deliveryMode)\b/g)) used.add('export.' + m[1]);

// Поля контракта, которые UI сейчас НЕ показывает (кандидаты на UI-правку).
// Поля, которые контракт разрешает, но UI не показывает: deliveryMode теперь обязателен к отображению
// («отображение режима U/T»), exportedAt — серверное (время выдачи), показывать не требуется.
const MUST_SHOW = new Set(['export.deliveryMode', 'export.exportedAt']);
const notShown = [...allowedSet].filter(f => !used.has(f) && f !== 'export' && !MUST_SHOW.has(f));
const mustShowMissing = [...MUST_SHOW].filter(f => allowedSet.has(f) && !used.has(f));

// UI не должен читать ничего, чего контракт не разрешает.
const forbiddenRead = [...used].filter(f => !allowedSet.has(f) && !/^export$/.test(f));

console.log('контракт:', CONTRACT);
console.log('  версия на диске: mtime ' + fs.statSync(CONTRACT).mtime.toISOString().slice(0, 16));
console.log('  разрешено наружу:', allowed.length ? allowed.join(', ') : '(строка не найдена — проверь вручную)');
console.log('  UI читает:', [...used].join(', '));
console.log('  UI показывает, но контракт разрешает:', notShown.length ? notShown.join(', ') : '—');

let need = false;
if (forbiddenRead.length) {
  console.log('  ПРОБЛЕМА: UI читает поля, которых нет в контракте:', forbiddenRead.join(', '));
  need = true;
}
if (mustShowMissing.length) {
  console.log('  ПРОБЛЕМА: контракт требует показывать, а UI не показывает:', mustShowMissing.join(', '));
  need = true;
}
if (notShown.length) {
  console.log('  серверные поля (показывать не требуется):', notShown.join(', '));
}

// Обязательные инварианты, которые UI обязан соблюдать независимо от версии контракта.
const checks = [
  ['статус exported → надпись «Передан (одноразовый экспорт)»', /exported[\s\S]{0,120}Передан \(одноразовый экспорт\)/.test(ui)],
  ['canExport === false → кнопка скрыта', /m\.canExport === false/.test(ui)],
  ['чекбокс «Одноразовый» → policy=one-time, без него → reusable', /once \? 'one-time' : 'reusable'/.test(ui)],
  ['409 → показывается поле error как текст, сырой JSON не открывается', /j\.error \|\|/.test(ui) && !/location\.href = `\/api\/modules/.test(ui)],
  ['после 200/409 список обновляется', /await load\(\)/.test(list) && /await render\(\)/.test(view)],
  ['в UI нет pending/used/transfer', !/status === 'pending'|status === 'used'|m\.transfer/.test(ui)],
];
console.log('  инварианты UI:');
for (const [name, ok] of checks) {
  console.log('   ', ok ? 'OK  ' : 'ПРОВАЛ', name);
  if (!ok) need = true;
}
if (/deliveryMode/.test(contract) && !used.has('export.deliveryMode')) {
  console.log('  ВНИМАНИЕ: контракт требует deliveryMode, UI его не читает.');
  need = true;
}
console.log(need ? '\nИТОГ: нужна UI-правка (см. выше).' : '\nИТОГ: UI соответствует контракту, правка не нужна.');
process.exit(need ? 1 : 0);
