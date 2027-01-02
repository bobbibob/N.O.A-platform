// Portable task board storage for the coordinator (координатор) and registered web agents.
// Single-file JSON storage with advisory lock file, atomic rename writes and
// optimistic version checks. No secrets are ever accepted into a card.
//
// Used by:
//   - /opt/noa/task_board/tasks-cli.mjs (local coordinator CLI, the only writer)
//   - dubbing_web/server.mjs (read-only GET /api/tasks routes)
//   - portable copy for the second web (see portable/INSTRUCTION.md)
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export const TASK_STATUSES = ['preparing', 'running', 'blocked', 'completed'];
export const TASK_SCOPES = ['first', 'second', 'shared'];
export const TASK_STATUS_LABELS = { preparing: 'Подготовка', running: 'В работе', blocked: 'Заблокировано', completed: 'Готово' };
export const TASK_SCOPE_LABELS = { first: 'Первый VPS', second: 'Второй VPS', shared: 'Общее' };

// Same default/pattern as dubbing_web/chat-sessions.mjs's projectOf(), so a
// card's project lines up with the session project selector (#25.2).
export const DEFAULT_PROJECT = 'brasil-passport';
const PROJECT_PATTERN = /^[a-z0-9-]{1,40}$/;

export const LIMITS = { title: 120, description: 2000, executor: 60, result: 2000, blocker: 1000, linkLabel: 80, links: 10, url: 2048,
  groups: 50, groupItems: 60, groupId: 60, groupTitle: 120, state: 40, itemName: 120, itemStatus: 40, itemNote: 300 };
export const ID_PATTERN = /^tsk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Credentials never belong in a status card.
const SECRET_PATTERN = /(?:api[_-]?key|secret|pass(?:word)?|token)\s*[:=]\s*['"]?[^\s'"]{8,}/i;
const SECRET_PARAMS = new Set(['api_key', 'apikey', 'key', 'token', 'secret', 'password', 'passwd', 'access_token', 'client_secret']);

const bad = (message, status = 400) => Object.assign(new Error(message), { status });

function text(value, label, max, { required = false, allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw bad(`${label} обязательно.`);
    return undefined;
  }
  if (typeof value !== 'string') throw bad(`${label} должно быть текстом.`);
  const trimmed = value.trim();
  if (!trimmed && !allowEmpty) {
    if (required) throw bad(`${label} обязательно.`);
    return '';
  }
  if (trimmed.length > max) throw bad(`${label} — не больше ${max} символов.`);
  if (SECRET_PATTERN.test(trimmed)) throw bad(`${label} не должно содержать ключи, токены или пароли.`);
  return trimmed;
}

function enum_(value, values, label, required = false) {
  if (value === undefined || value === null) {
    if (required) throw bad(`${label} обязательно.`);
    return undefined;
  }
  if (typeof value !== 'string' || !values.includes(value)) throw bad(`${label}: разрешены только ${values.join(', ')}.`);
  return value;
}

function project(value, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !PROJECT_PATTERN.test(value)) throw bad(`${label}: латиница, цифры, дефис, до 40 символов.`);
  return value;
}

export function validateLink(link) {
  if (!link || typeof link !== 'object' || Array.isArray(link)) throw bad('Ссылка должна быть объектом { label, url }.');
  const label = text(link.label, 'Подпись ссылки', LIMITS.linkLabel, { required: true });
  const raw = link.url;
  if (typeof raw !== 'string') throw bad('URL ссылки должен быть текстом.');
  const url = raw.trim();
  if (!url || url.length > LIMITS.url) throw bad(`URL ссылки — не больше ${LIMITS.url} символов.`);
  let parsed;
  try { parsed = new URL(url); } catch { throw bad('Ссылка должна быть корректным URL.'); }
  if (parsed.protocol !== 'https:') throw bad('Разрешены только HTTPS-ссылки.');
  if (parsed.username || parsed.password) throw bad('Ссылка не должна содержать учётные данные.');
  for (const [key, value] of parsed.searchParams) {
    if (SECRET_PARAMS.has(key.toLowerCase()) && value) throw bad('Ссылка не должна содержать ключи или токены в адресе.');
  }
  if (SECRET_PATTERN.test(url)) throw bad('Ссылка не должна содержать ключи, токены или пароли.');
  return { label, url: parsed.toString() };
}

function validateLinks(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw bad('Ссылки должны быть списком.');
  if (value.length > LIMITS.links) throw bad(`Не больше ${LIMITS.links} ссылок.`);
  return value.map(validateLink);
}

// Optional progress 0–100 (rounded to an integer); null clears it.
function percent(value, label) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) throw bad(`${label}: число от 0 до 100.`);
  return Math.round(value);
}

const plain = value => value && typeof value === 'object' && !Array.isArray(value);
// Optional cover picture of a group/row: only our own /api/covers/<YouTube id>/<main|language>.jpg (owner, 7 Oct 2026).
const COVER = /^\/api\/covers\/[A-Za-z0-9_-]{11}\/(?:main|[a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\.jpg$/;
function cover(value, where) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !COVER.test(value)) throw bad(`${where}: обложка должна быть /api/covers/<id>/<main|язык>.jpg.`);
  return value;
}

// Optional Instagram video id of a group/row: ролик из локальной библиотеки канала. Только цифры (одиночный или пара через «_») → без обхода путей.
const IG = /^\d{15,25}(?:_\d{15,25})?$/;
function igId(value, where) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !IG.test(value)) throw bad(`${where}: id Instagram — только цифры (или пара через «_»).`);
  return value;
}

// Generic progress breakdown: groups [{ id, title, state, progress, items: [{ name, progress, status, note }] }].
function validateGroups(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value)) throw bad('Группы должны быть списком.');
  if (value.length > LIMITS.groups) throw bad(`Не больше ${LIMITS.groups} групп.`);
  const ids = new Set();
  return value.map((group, gi) => {
    const where = `Группа ${gi + 1}`;
    if (!plain(group)) throw bad(`${where} должна быть объектом { id, title, state, progress, items }.`);
    const id = text(group.id, `${where}: id`, LIMITS.groupId) || `g${gi + 1}`;
    if (ids.has(id)) throw bad(`${where}: id «${id}» повторяется.`);
    ids.add(id);
    const out = { id, title: text(group.title, `${where}: название`, LIMITS.groupTitle, { required: true }) };
    const state = text(group.state, `${where}: состояние`, LIMITS.state);
    if (state) out.state = state;
    const progress = percent(group.progress, `${where}: прогресс`);
    if (typeof progress === 'number') out.progress = progress;
    const groupCover = cover(group.cover, `${where}: обложка`);
    if (groupCover) out.cover = groupCover;
    const groupIg = igId(group.ig, `${where}: Instagram`);
    if (groupIg) out.ig = groupIg;
    const items = group.items ?? [];
    if (!Array.isArray(items)) throw bad(`${where}: items должны быть списком.`);
    if (items.length > LIMITS.groupItems) throw bad(`${where}: не больше ${LIMITS.groupItems} строк.`);
    out.items = items.map((item, ii) => {
      const at = `${where}, строка ${ii + 1}`;
      if (!plain(item)) throw bad(`${at} должна быть объектом { name, progress, status, note }.`);
      const row = { name: text(item.name, `${at}: название`, LIMITS.itemName, { required: true }) };
      const p = percent(item.progress, `${at}: прогресс`);
      if (typeof p === 'number') row.progress = p;
      const status = text(item.status, `${at}: статус`, LIMITS.itemStatus);
      if (status) row.status = status;
      const note = text(item.note, `${at}: заметка`, LIMITS.itemNote);
      if (note) row.note = note;
      const rowCover = cover(item.cover, `${at}: обложка`);
      if (rowCover) row.cover = rowCover;
      const rowIg = igId(item.ig, `${at}: Instagram`);
      if (rowIg) row.ig = rowIg;
      return row;
    });
    return out;
  });
}

// A language row counts as done once it is published / fully progressed.
const DONE_STATUSES = new Set(['опубликовано', 'готово', 'завершено', 'completed', 'done', 'published']);
function itemDone(item) {
  if (!item) return false;
  if (typeof item.progress === 'number' && item.progress >= 100) return true;
  return DONE_STATUSES.has((item.status || '').trim().toLowerCase());
}
// done_at: stamp the moment a language first becomes done, keep it while it stays
// done, drop it if it regresses. Lets the board show «+N за последние 30 минут».
// validateGroups strips the field on every write, so we re-derive it here by
// diffing the incoming groups against the previously stored ones.
function stampGroupsDoneAt(groups, existingGroups, now) {
  if (!Array.isArray(groups)) return groups;
  const prev = new Map();
  for (const g of Array.isArray(existingGroups) ? existingGroups : []) {
    for (const it of Array.isArray(g.items) ? g.items : []) {
      if (it && it.done_at) prev.set(`${g.id}\u0000${it.name}`, it.done_at);
    }
  }
  for (const g of groups) {
    for (const it of Array.isArray(g.items) ? g.items : []) {
      if (itemDone(it)) it.done_at = prev.get(`${g.id}\u0000${it.name}`) || now;
      else if (it && 'done_at' in it) delete it.done_at;
    }
  }
  return groups;
}

// Validates a partial or full card input. On update, `existing` supplies the
// current values so status-dependent rules see the merged state.
export function normalizeCardInput(input, { isCreate = false, existing = null } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Некорректный запрос.');
  const card = {};
  if (isCreate) {
    card.title = text(input.title, 'Название', LIMITS.title, { required: true });
    card.status = enum_(input.status, TASK_STATUSES, 'Статус', true);
    card.executor = text(input.executor, 'Исполнитель', LIMITS.executor, { required: true });
    card.scope = enum_(input.scope, TASK_SCOPES, 'Область', true);
    card.project = project(input.project, 'Проект') || DEFAULT_PROJECT;
  } else {
    if (input.id !== undefined) {
      if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) throw bad('Некорректный идентификатор задачи.');
      card.id = input.id;
    }
    if (input.title !== undefined) card.title = text(input.title, 'Название', LIMITS.title, { required: true });
    if (input.status !== undefined) card.status = enum_(input.status, TASK_STATUSES, 'Статус', true);
    if (input.executor !== undefined) card.executor = text(input.executor, 'Исполнитель', LIMITS.executor, { required: true });
    if (input.scope !== undefined) card.scope = enum_(input.scope, TASK_SCOPES, 'Область', true);
    if (input.project !== undefined) card.project = project(input.project, 'Проект') || DEFAULT_PROJECT;
  }
  if (input.description !== undefined) card.description = text(input.description, 'Описание', LIMITS.description);
  if (input.result !== undefined) card.result = text(input.result, 'Проверенный результат', LIMITS.result);
  if (input.blocker !== undefined) card.blocker = text(input.blocker, 'Блокер', LIMITS.blocker);
  if (input.links !== undefined) card.links = validateLinks(input.links);
  if (input.progress !== undefined) card.progress = percent(input.progress, 'Прогресс');
  if (input.groups !== undefined) card.groups = validateGroups(input.groups);
  if (input.updated_by !== undefined) card.updated_by = text(input.updated_by, 'Кто обновил', LIMITS.executor);
  const merged = existing ? { ...existing, ...card } : card;
  if (merged.status === 'blocked' && !(merged.blocker || '').trim()) throw bad('Статус blocked требует blocker: что именно остановлено и почему.');
  if (merged.status === 'completed' && !(merged.result || '').trim()) throw bad('Статус completed требует result: проверенный итог.');
  return card;
}

function freshId() { return 'tsk_' + randomUUID(); }

export function createTaskStore({ file = process.env.DUBBING_TASKS_FILE || '/opt/noa/task_board/data/tasks.json', lockTimeoutMs = 5000, staleAfterMs = 60_000 } = {}) {
  let chain = Promise.resolve();

  async function readAll() {
    let raw;
    try { raw = await readFile(file, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw bad(`Не удалось прочитать хранилище задач: ${error.message}`, 503);
    }
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { throw bad('Файл задач повреждён: неверный JSON. Восстановите из резервной копии.', 503); }
    if (!Array.isArray(parsed)) throw bad('Файл задач повреждён: ожидается список.', 503);
    return parsed;
  }

  async function writeAll(cards) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(cards, null, 2) + '\n', { mode: 0o600 });
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw bad(`Не удалось сохранить задачи: ${error.message}`, 503);
    }
  }

  // Advisory lock file with stale-lock recovery. Serializes writers across
  // processes and concurrent CLI invocations; rename keeps readers atomic.
  async function withLock(fn) {
    const lockPath = file + '.lock';
    const deadline = Date.now() + lockTimeoutMs;
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    for (;;) {
      try {
        await writeFile(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600, flag: 'wx' });
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw bad(`Не удалось создать блокировку: ${error.message}`, 503);
        try {
          const meta = JSON.parse(await readFile(lockPath, 'utf8'));
          if (Number.isFinite(meta.at) && Date.now() - meta.at > staleAfterMs) { await rm(lockPath, { force: true }); continue; }
        } catch { /* unreadable lock: keep waiting until timeout or stale mtime */ }
        if (Date.now() > deadline) throw bad('Хранилище задач занято другой операцией. Повторите через несколько секунд.', 503);
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    try { return await fn(); }
    finally { await rm(lockPath, { force: true }).catch(() => {}); }
  }

  const serialize = fn => { const next = chain.then(fn); chain = next.catch(() => {}); return next; };

  return {
    file,
    async list() {
      return serialize(async () => {
        const cards = await readAll();
        return cards
          .map(card => ({ ...card, links: Array.isArray(card.links) ? card.links.map(link => ({ ...link })) : [] }))
          .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
      });
    },
    async get(id) {
      return serialize(async () => {
        if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw bad('Некорректный идентификатор задачи.');
        const card = (await readAll()).find(item => item.id === id);
        return card ? { ...card, links: Array.isArray(card.links) ? card.links.map(link => ({ ...link })) : [] } : null;
      });
    },
    async create(input) {
      return serialize(() => withLock(async () => {
        const cards = await readAll();
        const patch = normalizeCardInput(input, { isCreate: true });
        const now = new Date().toISOString();
        const card = {
          id: freshId(), version: 1, created_at: now, updated_at: now,
          title: patch.title, description: patch.description || '',
          status: patch.status, executor: patch.executor, scope: patch.scope, project: patch.project,
          result: patch.result || '', blocker: patch.blocker || '',
          links: patch.links || [], updated_by: patch.updated_by || 'coordinator',
        };
        // Progress fields only when given: a card without them looks as before.
        if (typeof patch.progress === 'number') card.progress = patch.progress;
        if (Array.isArray(patch.groups)) card.groups = stampGroupsDoneAt(patch.groups, null, now);
        cards.push(card);
        await writeAll(cards);
        return structuredClone(card);
      }));
    },
    // expectedVersion enables optimistic concurrency: mismatch throws status 409.
    async update(id, input, { expectedVersion } = {}) {
      return serialize(() => withLock(async () => {
        const cards = await readAll();
        const index = cards.findIndex(item => item.id === id);
        if (index === -1) throw bad('Задача не найдена.', 404);
        const existing = cards[index];
        if (expectedVersion !== undefined) {
          const expected = Number(expectedVersion);
          if (!Number.isSafeInteger(expected) || expected < 1) throw bad('Ожидаемая версия должна быть целым числом от 1.');
          if (existing.version !== expected) throw bad(`Конфликт версий: карточка уже обновлена (версия ${existing.version}, ожидалась ${expected}). Прочитайте карточку заново и повторите.`, 409);
        }
        const patch = normalizeCardInput(input, { existing });
        if (patch.id && patch.id !== id) throw bad('Идентификатор в теле не совпадает с адресом.');
        const now = new Date().toISOString();
        const card = { ...existing, ...patch, id: existing.id, version: existing.version + 1, created_at: existing.created_at, updated_at: now };
        // null clears the optional progress fields.
        for (const key of ['progress', 'groups']) if (card[key] === null) delete card[key];
        if (Array.isArray(patch.groups)) card.groups = stampGroupsDoneAt(card.groups, existing.groups, now);
        cards[index] = card;
        await writeAll(cards);
        return structuredClone(card);
      }));
    },
  };
}
