// #24 (владелец/координатор 24.11.2026): a Claude session whose jsonl grew past the limit (default 200 MB) is rotated
// at a turn boundary: the agent gets a new UUID, the old jsonl (and its <uuid>/ side folder) is moved — never
// deleted — to archive/claude-sessions/<agent>/, the context card is copied under the new key and the first
// turn of the new session gets a "[РОТАЦИЯ]" start packet. Called only before a turn starts, never during one.
import { stat, mkdir, rename, copyFile, readFile, appendFile, unlink } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export const projectSlug = directory => String(directory).replace(/[^a-zA-Z0-9]/g, '-');
export const rotateLimitMb = () => { const value = Number(process.env.CLAUDE_ROTATE_MB); return Number.isFinite(value) && value >= 0 ? value : 200; };

// base64-картинки — главный источник роста транскрипта. trimImageBlobs потоково (без загрузки файла
// в память) заменяет каждый блок {"type":"image",...} на {"type":"text","text":"[image removed]"},
// сохраняя число строк и все uuid/parentUuid. Боевой файл перезаписывается ТОЛЬКО если что-то
// реально менялось (были картинки) — image-free файлы не трогаем вовсе. Безопасно лишь на границе
// хода (контракт maybeRotate: вызов до начала хода, никто не пишет). Возвращает актуальный размер.
const stripImages = value => {
  if (Array.isArray(value)) return value.map(stripImages);
  if (value && typeof value === 'object') {
    if (value.type === 'image') return { type: 'text', text: '[image removed]' };
    const out = {};
    for (const k of Object.keys(value)) out[k] = stripImages(value[k]);
    return out;
  }
  return value;
};
const IMG_HINT = /"type"\s*:\s*"image"/;
export async function trimImageBlobs(source) {
  const tmp = `${source}.trim-${process.pid}`;
  let changed = false;
  await new Promise((resolve, reject) => {
    const rl = createInterface({ input: createReadStream(source, { encoding: 'utf8' }), crlfDelay: Infinity });
    const out = createWriteStream(tmp, { encoding: 'utf8' });
    rl.on('line', line => {
      let emit = line;
      if (IMG_HINT.test(line)) { try { const s = JSON.stringify(stripImages(JSON.parse(line))); if (s !== line) { emit = s; changed = true; } } catch { emit = line; } }
      out.write(emit + '\n');
    });
    rl.on('close', () => out.end(resolve));
    rl.on('error', reject);
    out.on('error', reject);
  });
  if (!changed) { await unlink(tmp).catch(() => {}); return stat(source).then(s => s.size).catch(() => 0); }
  await rename(tmp, source);
  return stat(source).then(s => s.size).catch(() => 0);
}

export async function maybeRotate({ id, directory, sessionId, projectsRoot, archiveRoot = '/opt/noa/archive/claude-sessions', cardsDir = '/opt/noa/status/context/cards', limitMb = rotateLimitMb(), persist, now = () => new Date() }) {
  if (!limitMb || !directory || !sessionId || typeof persist !== 'function') return null;
  const source = path.join(projectsRoot, projectSlug(directory), sessionId + '.jsonl');
  const size = await stat(source).then(s => s.size).catch(() => 0);
  if (size <= limitMb * 1024 * 1024) return null;
  // Сначала пробуем усушку на месте: вырезаем base64-картинки, сохраняя историю и ту же сессию.
  // Если этого хватает (файл ≤ лимита) — ротация не нужна, claude --resume подхватит усушенный транскрипт.
  try {
    const trimmed = await trimImageBlobs(source);
    if (trimmed <= limitMb * 1024 * 1024) {
      const ev = { event: 'claude_session_trimmed', at: now().toISOString(), agent: id, session: sessionId, mb_before: Math.round(size / 1048576), mb_after: Math.round(trimmed / 1048576) };
      console.warn(JSON.stringify(ev));
      await mkdir(archiveRoot, { recursive: true, mode: 0o700 }).catch(() => {});
      await appendFile(path.join(archiveRoot, 'rotations.jsonl'), JSON.stringify(ev) + '\n').catch(() => {});
      return null;
    }
  } catch (error) {
    console.warn(JSON.stringify({ event: 'claude_session_trim_failed', agent: id, session: sessionId, error: String(error?.message || error).slice(0, 160) }));
  }
  // Усушки не хватило или она не удалась — прежнее поведение: fresh-ротация в новую сессию.
  const newId = randomUUID();
  // The new id is saved first: if that fails, nothing has moved and the old session simply continues.
  await persist(newId);
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const folder = path.join(archiveRoot, String(id).replace(/[^a-zA-Z0-9_-]/g, '_'));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const archived = path.join(folder, `${sessionId}-${stamp}.jsonl`);
  let moveError = null;
  await rename(source, archived).catch(error => { moveError = String(error?.code || error); });
  await rename(path.join(path.dirname(source), sessionId), path.join(folder, `${sessionId}-${stamp}`)).catch(() => {});
  const card = await readFile(path.join(cardsDir, sessionId + '.md'), 'utf8').catch(() => '');
  if (card) await copyFile(path.join(cardsDir, sessionId + '.md'), path.join(cardsDir, newId + '.md')).catch(() => {});
  const event = { event: 'claude_session_rotated', at: now().toISOString(), agent: id, old: sessionId, new: newId, mb: Math.round(size / 1048576), archived: moveError ? null : archived, ...(moveError ? { move_error: moveError } : {}) };
  console.warn(JSON.stringify(event));
  await appendFile(path.join(archiveRoot, 'rotations.jsonl'), JSON.stringify(event) + '\n').catch(() => {});
  const note = `[РОТАЦИЯ] Прежняя Claude-сессия этого агента (${sessionId}, ${event.mb} МБ) переросла лимит ${limitMb} МБ и перенесена в архив${moveError ? '' : ` (${archived})`}; это первый ход новой сессии ${newId}. Стартовый пакет: 1) карточка контекста ниже (копия: status/context/cards/${newId}.md); 2) выполни команды старта из AGENTS.md своей папки — mem.py index и active.py show; 3) ниже хвост общей истории. Продолжай текущие задачи с того же шага, ничего не повторяй.`;
  return { ...event, note: card ? `${note}\n\n<card>\n${card.slice(0, 6000)}\n</card>` : note };
}
