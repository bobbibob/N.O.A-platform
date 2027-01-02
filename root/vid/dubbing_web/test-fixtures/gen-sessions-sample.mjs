#!/usr/bin/env node
// Генератор синтетической фикстуры реестра сессий для тестов публичного пакета N.O.A.
// Полностью синтетический: ни одного поля из живых данных (ни заголовков, ни UUID, ни ses_id,
// ни структуры родителей реального реестра). Детерминирован: фиксированный seed -> тот же файл.
// Форма подобрана под agent-tree.test.mjs: главный агент + 20 его подагентов + 10 корневых агентов
// (дерево из 31 узла) и 12 простых чатов вне дерева — всего 43 записи.
//
// Запуск: node gen-sessions-sample.mjs [путь-вывода]
// По умолчанию пишет ./sessions-sample.json рядом с собой.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SEED = 0x6e6f6131; // "noa1" — фиксированный seed, единственный источник случайности
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(SEED);
const pick = arr => arr[Math.floor(rnd() * arr.length)];
const hex = n => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('');
// Синтетический UUID-подобный идентификатор иконки (версия/вариант проставлены как у v4, но значение случайное из seed).
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`;
const nn = i => String(i).padStart(2, '0');

const STATUSES = ['idle', 'idle', 'running', 'queued', 'approval'];
const ENGINES = ['claude', 'opencode'];

const mainId = 'ses_sample_main';
const mainTitle = 'Демо-агент 00 (главный)';
const sessions = [];

// 1) главный агент (ствол дерева)
sessions.push({ id: mainId, title: mainTitle, kind: 'agent', status: pick(STATUSES), engine: pick(ENGINES), icon_id: uuid(), main: true, isAgentMain: true });

// 2) 20 подагентов главного (крона)
for (let i = 1; i <= 20; i++) {
  sessions.push({ id: `ses_sample_s${nn(i)}`, title: `Демо-подагент ${nn(i)}`, kind: 'subagent', status: pick(STATUSES), engine: pick(ENGINES), icon_id: uuid(), main: false, isAgentMain: false, parent_id: mainId, parent_title: mainTitle });
}

// 3) 10 корневых агентов (ветви от ствола, без подагентов)
for (let i = 1; i <= 10; i++) {
  sessions.push({ id: `ses_sample_a${nn(i)}`, title: `Демо-агент ${nn(i)}`, kind: 'agent', status: pick(STATUSES), engine: pick(ENGINES), icon_id: uuid(), main: false, isAgentMain: false });
}

// 4) 12 простых чатов (не входят в дерево агентов)
for (let i = 1; i <= 12; i++) {
  sessions.push({ id: `ses_sample_c${nn(i)}`, title: `Демо-чат ${nn(i)}`, kind: 'chat', status: null, engine: null, icon_id: uuid() });
}

const out = { main_id: mainId, main_title: mainTitle, sessions };
const dst = process.argv[2] || fileURLToPath(new URL('./sessions-sample.json', import.meta.url));
writeFileSync(dst, JSON.stringify(out, null, 2) + '\n');
console.log(`sessions-sample.json: ${sessions.length} записей (главный + 20 подагентов + 10 корневых + 12 чатов), seed 0x${SEED.toString(16)} -> ${dst}`);
