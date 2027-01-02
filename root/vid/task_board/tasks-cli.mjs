#!/usr/bin/env node
// Local coordinator CLI — единственный способ менять карточки задач.
// Запускается на сервере (локально), валидирует ввод и пишет в хранилище
// напрямую. Публичного write-эндпоинта в вебе нет: веб только читает.
//
// Примеры:
//   node tasks-cli.mjs list
//   node tasks-cli.mjs get --id tsk_...
//   node tasks-cli.mjs create --title "Тест" --status running --executor "координатор" --scope first --project brasil-passport
//   node tasks-cli.mjs update --id tsk_... --status blocked --blocker "Причина" --as "координатор"
//   node tasks-cli.mjs update --id tsk_... --status running --expected-version 3 --as "координатор"
//   node tasks-cli.mjs update --id tsk_... --clear-blocker --clear-result --clear-links
//   node tasks-cli.mjs update --id tsk_... --progress 40 --groups-file groups.json --expected-version 4 --as "маркетолог"
//
// Параметры:
//   --file F        файл хранилища (по умолчанию data/tasks.json рядом с CLI)
//   --as КТО        кто обновил (исполнитель изменения, например "координатор")
//   --project P     проект карточки (латиница, цифры, дефис; по умолчанию brasil-passport)
//   --expected-version N  версия для защиты от одновременных правок (409 при расхождении)
//   --link "Подпись|https://example.com/x"  ссылка (можно несколько раз)
//   --progress N    общий прогресс задачи 0–100
//   --groups-file F JSON-файл с группами прогресса: [{ id, title, state, progress, items: [{ name, progress, status, note }] }]
//                   (или { "groups": [...] }); до 50 групп, до 60 строк в группе. Файл заменяет группы целиком.
//   --clear-blocker / --clear-result / --clear-links / --clear-progress / --clear-groups  очистить поле
import { createTaskStore, TASK_STATUSES, TASK_SCOPES } from './tasks-store.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const args = {};
const fail = message => { console.error(JSON.stringify({ error: message })); process.exit(1); };
// --clear-* are switches without a value; everything else is "--параметр значение".
for (let i = 3; i < process.argv.length; i += 1) {
  const flag = process.argv[i];
  if (!flag.startsWith('--')) fail('Ожидается --параметр значение.');
  if (flag.startsWith('--clear-')) { args[flag.slice(2)] = true; continue; }
  if (process.argv[i + 1] === undefined) fail('Ожидается --параметр значение.');
  args[flag.slice(2)] = process.argv[++i];
}
const command = process.argv[2];
const store = createTaskStore({ file: args.file ? path.resolve(args.file) : path.join(root, 'data', 'tasks.json') });

function links() {
  const raw = args.link ? [args.link] : [];
  if (args.links) for (const item of String(args.links).split('\n')) if (item.trim()) raw.push(item);
  if (!raw.length) return undefined;
  return raw.map(item => {
    const separator = String(item).indexOf('|');
    if (separator < 1) { console.error(JSON.stringify({ error: 'Ссылка задаётся как "Подпись|https://..."' })); process.exit(1); }
    return { label: String(item).slice(0, separator).trim(), url: String(item).slice(separator + 1).trim() };
  });
}

function progress() {
  if (args.progress === undefined) return undefined;
  const value = Number(args.progress);
  if (String(args.progress).trim() === '' || !Number.isFinite(value)) fail('--progress: число от 0 до 100.');
  return value;
}

function groups() {
  if (args['groups-file'] === undefined) return undefined;
  let data;
  try { data = JSON.parse(readFileSync(path.resolve(args['groups-file']), 'utf8')); }
  catch (error) { fail(`--groups-file: не удалось прочитать JSON (${error.code || error.message}).`); }
  return Array.isArray(data?.groups) ? data.groups : data;
}

const statusLabel = () => (args.status ? ` (${args.status})` : '');

try {
  if (command === 'list') {
    const tasks = await store.list();
    console.log(JSON.stringify({ count: tasks.length, tasks }, null, 2));
  } else if (command === 'get') {
    if (!args.id) { console.error(JSON.stringify({ error: 'Нужен --id.' })); process.exit(1); }
    const task = await store.get(args.id);
    if (!task) { console.error(JSON.stringify({ error: 'Задача не найдена.' })); process.exit(1); }
    console.log(JSON.stringify(task, null, 2));
  } else if (command === 'create') {
    const card = await store.create({
      title: args.title, status: args.status, executor: args.executor, scope: args.scope, project: args.project,
      description: args.description, result: args.result, blocker: args.blocker,
      links: links(), progress: progress(), groups: groups(), updated_by: args.as,
    });
    console.log(JSON.stringify({ created: card }));
  } else if (command === 'update') {
    if (!args.id) { console.error(JSON.stringify({ error: 'Нужен --id.' })); process.exit(1); }
    const patch = {
      title: args.title, status: args.status, executor: args.executor, scope: args.scope, project: args.project,
      description: args.description, result: args.result, blocker: args.blocker,
      links: links(), progress: progress(), groups: groups(), updated_by: args.as,
    };
    const cleared = { blocker: '', result: '', links: [], progress: null, groups: null };
    for (const field of Object.keys(cleared)) if (args[`clear-${field}`]) patch[field] = cleared[field];
    if (Object.keys(patch).every(key => patch[key] === undefined)) {
      console.error(JSON.stringify({ error: 'Нет изменений: укажите хотя бы одно поле или --clear-*.' }));
      process.exit(1);
    }
    // { expectedVersion }: a mismatch is a 409 (exit code 3), the card stays untouched.
    const card = await store.update(args.id, patch, args['expected-version'] !== undefined ? { expectedVersion: args['expected-version'] } : {});
    console.log(JSON.stringify({ updated: card }));
  } else {
    console.error(JSON.stringify({ error: 'Команда: list | get | create | update. Статусы: ' + TASK_STATUSES.join(', ') + '. Области: ' + TASK_SCOPES.join(', ') + '.' }));
    process.exit(1);
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.message || String(error) }));
  process.exit(error.status === 409 ? 3 : error.status === 404 ? 2 : 1);
}
