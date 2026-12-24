#!/usr/bin/env node
// Сверка живых файлов с финальным контрактом AGE2
// (noam2-prototype/integration/API-CONTRACT.md, 21.10.2026, после решений authority/agent/#81).
// Контракт сервера живёт в адаптере и registry, контракт UI — в двух живых ветках
// (public/modules/modules.js, public/modules/view.js).
import { readFile } from 'node:fs/promises';

const R = '/opt/noa/dubbing_web/';
const read = p => readFile(R + p, 'utf8');
const [web, reg, adapter, lst, vw] = await Promise.all([
  read('lib/modules-web.mjs'), read('lib/module-export-registry.mjs'), read('lib/secure-modules-adapter.mjs'),
  read('public/modules/modules.js'), read('public/modules/view.js'),
]);
const ui = lst + vw;
const has = (s, needle) => s.includes(needle);

const checks = [
  ['п.1 GET /api/modules отдаёт canExport + export{status,policy,exportedAt}',
    has(web, 'listPublic()') && has(web, 'exportIssuer.projection') && has(reg, 'canExport')
    && has(reg, 'status:') && has(reg, 'policy:') && has(reg, 'exportedAt')],
  ['п.1 у встроенных canExport:false, у остальных — проекция',
    has(web, "m.builtin ? { ...m, canExport: false }")],
  ['п.2 policy отсутствует → reusable', has(web, "searchParams.get('policy') || 'reusable'")],
  ['п.3 неверный policy → 400',
    has(web, "!['one-time', 'reusable'].includes(policy)") && has(web, '400')],
  ['п.4 шаг 1: проверка registry ДО сборки контейнера',
    adapter.indexOf('assertCanExport') < adapter.indexOf('const container = pack(')],
  ['п.4 шаг 4: oneTimeExported пишется ПОСЛЕ успешной сборки',
    adapter.indexOf('const container = pack(') < adapter.indexOf('await exportIssuer.record(exportMetadata)')],
  ['п.5 409: error + canExport:false + export projection',
    has(web, 'AGE2_EXPORT_LOCKED') && has(web, '...e.projection')],
  ['п.5 текст 409 ровно «Экспорт уже был выполнен как одноразовый»',
    has(reg, "new Error('Экспорт уже был выполнен как одноразовый')")],
  ['п.6 UI available: кнопка «⬇ Экспорт»', has(ui, '⬇ Экспорт')],
  ['п.6 UI available: выбор «Одноразовый» (чекбокс)', has(ui, 'Одноразовый') && has(ui, "type: 'checkbox'")],
  ['п.6 UI exported: «Передан (одноразовый экспорт)», кнопки нет',
    has(ui, 'Передан (одноразовый экспорт)') && has(ui, "e.status === 'exported'")],
  ['п.6 не отмечен → reusable, отмечен → one-time',
    has(lst, "once ? 'one-time' : 'reusable'") && has(vw, "once ? 'one-time' : 'reusable'")],
  ['п.6 UI читает статус из export, а не из transfer', has(ui, 'm.export || {}') && !/m\.transfer/.test(ui)],
  ['п.7 200: blob сохраняем как <id>.age', has(ui, 'download: `${m.id}.age`')],
  ['п.7 409: показываем error как текст, сырой JSON не открываем',
    has(ui, "j.error || 'Экспорт уже был выполнен как одноразовый'")
    && !/location\.href = `\/api\/modules/.test(ui)],
  ['п.7 после 200 обновляем список', has(lst, 'await load()') && has(vw, 'await render()')],
  ['п.7 после 409 обновляем список', has(lst, 'await load(); return;') && has(vw, 'await render();')],
  ['п.8 наружу только canExport/status/policy/exportedAt; запрещённого в UI нет',
    !/exportId|moduleDigest|signerKeyId|recovery|sourceInstance/.test(ui)],
  ['п.8 в UI нет устаревших pending/used', !/status === 'pending'|status === 'used'/.test(ui)],
  ['п.8 нет install callback в UI', !/installCallback|onInstall|install-callback/.test(ui)],
];

let bad = 0;
for (const [name, ok] of checks) { console.log((ok ? '  OK    ' : ' ПРОВАЛ ') + name); if (!ok) bad++; }
console.log(`\n${checks.length - bad}/${checks.length} пунктов финального контракта соблюдено`);
process.exit(bad ? 1 : 0);
