// Хранение транскрипта Claude Code по частям (rollq №735-б): <id>.json — шапка + последние KEEP сообщений,
// <id>.archive.jsonl — старые сообщения, только дозапись. Раньше каждая запись сериализовала весь транскрипт
// (до 43 МБ, ~3,6 с stringify). Изменённое старое сообщение дописывается в архив ещё раз: при чтении побеждает
// последняя строка с тем же id, позиция — первой. Сообщения из шапки в архиве не учитываются (шапка новее).
// Первый перенос в архив делает копию старого файла <id>.json.legacy-<дата>; если копия или архив не записались —
// эта сессия работает в старом режиме (весь транскрипт одним файлом). CLAUDE_TRANSCRIPT_KEEP=0 — старый режим везде.
// Откат на старый код: `node claude-transcript-store.mjs unarchive <папка>` собирает файлы обратно в один.
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, mkdir, appendFile, copyFile, rm, readdir } from 'node:fs/promises';
import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, copyFileSync, constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KEEP = 500, SLACK = 100;
export const archiveOf = file => file.replace(/\.json$/, '.archive.jsonl');

// Archive lines by id (last wins, first position), without the ids that are still in the head.
function archived(text, head) {
  const inHead = new Set(head.map(item => item.id)), byId = new Map();
  for (const line of text.split('\n')) {
    if (!line) continue;
    let item; try { item = JSON.parse(line); } catch { continue; }   // a torn last line after a crash
    if (item && typeof item.id === 'string' && !inHead.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()];
}
function merge(head, archiveText) {
  const tail = Array.isArray(head?.messages) ? head.messages : [];
  const old = head?.archived_count > 0 ? archived(archiveText ?? '', tail) : [];
  const { archived_count, ...rest } = head;
  return { value: { ...rest, version: 1, messages: [...old, ...tail] }, archivedCount: old.length, partial: archived_count > 0 };
}
const readOptional = async file => { try { return await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

/** Full transcript from disk (head + archive) or null; for readers outside the runner (migrate-agent). */
export async function readTranscript(file) {
  const raw = await readOptional(file);
  if (raw === null) return null;
  const head = JSON.parse(raw);
  return merge(head, head?.archived_count > 0 ? await readOptional(archiveOf(file)) : '').value;
}

// What a later write must notice in an archived message (everything else is fixed at creation).
const snap = item => ({ status: item.status, text: item.text, parts: item.parts?.length || 0, files: item.files?.length || 0, started: item.started, batch_leader: item.batch_leader, recreated: item.recreated });
const same = (a, b) => a.status === b.status && a.text === b.text && a.parts === b.parts && a.files === b.files && a.started === b.started && a.batch_leader === b.batch_leader && a.recreated === b.recreated;
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');

export function createTranscriptStore({ keep = Number(process.env.CLAUDE_TRANSCRIPT_KEEP ?? KEEP), slack = SLACK, log = console } = {}) {
  const states = new Map();   // file -> { mode, archived, backup, seen }
  const fresh = (extra = {}) => ({ mode: keep > 0 ? 'files' : 'legacy', archived: 0, backup: false, seen: new WeakMap(), ...extra });
  const state = file => { let s = states.get(file); if (!s) states.set(file, s = fresh()); return s; };

  async function load(file) {
    const raw = await readOptional(file);
    if (raw === null) { states.set(file, fresh()); return null; }
    const head = JSON.parse(raw);
    if (!head || !Array.isArray(head.messages)) { states.set(file, fresh()); return head; }
    const { value, archivedCount, partial } = merge(head, head.archived_count > 0 ? await readOptional(archiveOf(file)) : '');
    if (partial && archivedCount !== head.archived_count) log.warn?.(JSON.stringify({ event: 'claude_transcript_archive_mismatch', file: path.basename(file), expected: head.archived_count, found: archivedCount }));
    const s = fresh({ archived: archivedCount, backup: !('archived_count' in head) && value.messages.length > keep + slack });
    for (let i = 0; i < archivedCount; i++) s.seen.set(value.messages[i], snap(value.messages[i]));
    states.set(file, s);
    return value;
  }

  // The plan is built synchronously (one consistent snapshot); state moves only after a successful write.
  function plan(file, value) {
    const s = state(file), messages = value.messages;
    if (s.mode === 'legacy') return { s, legacy: JSON.stringify(value) };
    const lines = [], seen = [];
    for (let i = 0; i < s.archived; i++) { const item = messages[i], prev = s.seen.get(item), now = snap(item); if (!prev || !same(prev, now)) { lines.push(item); seen.push([item, now]); } }
    let next = s.archived;
    if (messages.length - next > keep + slack) {
      for (let i = next; i < messages.length - keep; i++) { lines.push(messages[i]); seen.push([messages[i], snap(messages[i])]); }
      next = messages.length - keep;
    }
    const { messages: _, ...rest } = value;
    const head = JSON.stringify({ ...rest, version: next ? 2 : 1, archived_count: next, messages: next ? messages.slice(next) : messages });
    // The first move into the archive replaces any stale archive file (left by an earlier failed migration).
    const replace = s.archived === 0 && next > 0;
    const archive = lines.length ? (replace ? messages.slice(0, next) : lines).map(item => JSON.stringify(item)).join('\n') + '\n' : '';
    return { s, head, archive, replace, backup: s.backup && next > 0, next, seen, migrating: replace };
  }
  function commit(p) { p.s.archived = p.next; p.s.backup = false; for (const [item, now] of p.seen) p.s.seen.set(item, now); }
  const fallback = (file, p, error) => {
    p.s.mode = 'legacy';
    log.warn?.(JSON.stringify({ event: 'claude_transcript_legacy_mode', file: path.basename(file), error: String(error?.message || error).slice(0, 200) }));
  };

  async function write(file, value) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const replaceFile = async (target, text) => { const t = `${target}.${randomUUID()}.tmp`; await writeFile(t, text, { mode: 0o600 }); await rename(t, target); };
    let p = plan(file, value);
    if (p.migrating) {
      try {
        if (p.backup) await copyFile(file, `${file}.legacy-${stamp()}`, constants.COPYFILE_EXCL).catch(error => { if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error; });
        await replaceFile(archiveOf(file), p.archive);
      } catch (error) { fallback(file, p, error); p = plan(file, value); }
    } else if (p.archive) await appendFile(archiveOf(file), p.archive, { mode: 0o600 });
    await replaceFile(file, p.legacy ?? p.head);
    if (!p.legacy) commit(p);
  }
  function writeSync(file, value) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const replaceFile = (target, text) => { const t = `${target}.${randomUUID()}.tmp`; writeFileSync(t, text, { mode: 0o600 }); renameSync(t, target); };
    let p = plan(file, value);
    if (p.migrating) {
      try {
        if (p.backup) try { copyFileSync(file, `${file}.legacy-${stamp()}`, constants.COPYFILE_EXCL); } catch (error) { if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error; }
        replaceFile(archiveOf(file), p.archive);
      } catch (error) { fallback(file, p, error); p = plan(file, value); }
    } else if (p.archive) appendFileSync(archiveOf(file), p.archive, { mode: 0o600 });
    replaceFile(file, p.legacy ?? p.head);
    if (!p.legacy) commit(p);
  }
  async function remove(file) {
    states.delete(file);
    await rm(file, { force: true });
    await rm(archiveOf(file), { force: true });
  }
  return { load, write, writeSync, remove, state: file => states.get(file) };
}

/** Rollback helper: every split transcript in `dir` becomes one full file again (archive kept as .unarchived-<date>). */
export async function unarchiveAll(dir, log = console) {
  const done = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    let head; try { head = JSON.parse(await readFile(file, 'utf8')); } catch { continue; }
    if (!(head?.archived_count > 0)) continue;
    const value = await readTranscript(file);
    const t = `${file}.${randomUUID()}.tmp`; await writeFile(t, JSON.stringify(value), { mode: 0o600 }); await rename(t, file);
    await rename(archiveOf(file), `${archiveOf(file)}.unarchived-${stamp()}`).catch(() => {});
    done.push({ file: name, messages: value.messages.length });
  }
  log.log?.(JSON.stringify({ event: 'claude_transcript_unarchived', files: done }));
  return done;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) && process.argv[2] === 'unarchive') {
  await unarchiveAll(process.argv[3] || '/root/.config/noa/web-chat-sessions.json.claude');
}
