// Память агента вне контекста: заметки-файлы + индекс, структурная сводка, сборка контекста после сброса.
// Чистый Node, без зависимостей; к боевой системе не подключено.
import { mkdir, readFile, writeFile, appendFile, readdir, rename } from 'node:fs/promises';
import path from 'node:path';

const TYPES = new Set(['decision', 'task', 'fact', 'file']);
const slug = (s) => String(s).toLowerCase().replace(/[^a-zа-я0-9]+/giu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'note';

export function createMemory({ dir, now = () => new Date().toISOString() }) {
  const notesDir = path.join(dir, 'notes');
  const indexFile = path.join(dir, 'MEMORY.md');
  const journal = path.join(dir, 'journal.jsonl');
  let chain = Promise.resolve(); // записи по очереди: два писателя не портят индекс
  const serial = (fn) => (chain = chain.then(fn, fn));

  // Запись заметки. Решения не перезаписываются: новая версия получает суффикс, старая остаётся.
  const save = ({ type, title, body, ref }) => serial(async () => {
    if (!TYPES.has(type)) throw new Error(`type must be one of ${[...TYPES]}`);
    if (!title || !body) throw new Error('title and body required');
    await mkdir(notesDir, { recursive: true });
    let name = `${type}-${slug(title)}`, n = 1, file;
    for (;;) {
      file = path.join(notesDir, `${name}${n > 1 ? '-v' + n : ''}.md`);
      try { await readFile(file); if (type !== 'decision' && type !== 'task') break; n++; } catch { break; }
    }
    const tmp = file + '.tmp';
    await writeFile(tmp, `---\ntype: ${type}\ntitle: ${title}\nat: ${now()}\n${ref ? `ref: ${ref}\n` : ''}---\n${body}\n`);
    await rename(tmp, file);
    await appendFile(journal, JSON.stringify({ at: now(), type, title, file: path.basename(file) }) + '\n');
    await rebuildIndex();
    return path.basename(file);
  });

  async function rebuildIndex() {
    const files = (await readdir(notesDir)).filter((f) => f.endsWith('.md')).sort();
    const lines = [];
    for (const f of files) {
      const t = (await readFile(path.join(notesDir, f), 'utf8')).match(/^title: (.*)$/m)?.[1] || f;
      lines.push(`- [${t}](notes/${f})`);
    }
    await writeFile(indexFile, lines.join('\n') + '\n');
  }

  const load = async (file) => {
    const raw = await readFile(path.join(notesDir, file), 'utf8');
    return { file, type: raw.match(/^type: (.*)$/m)?.[1], title: raw.match(/^title: (.*)$/m)?.[1], body: raw.split(/^---$/m).slice(2).join('---').trim() };
  };

  // Поиск по запросу (подстрока в заголовке/теле), а не загрузка всей памяти в контекст.
  const search = async (q, { limit = 5 } = {}) => {
    let files; try { files = (await readdir(notesDir)).filter((f) => f.endsWith('.md')); } catch { return []; }
    const needle = String(q).toLowerCase(), out = [];
    for (const f of files) {
      const n = await load(f);
      if ((n.title + ' ' + n.body).toLowerCase().includes(needle)) out.push(n);
    }
    return out.slice(0, limit);
  };

  const byType = async (type) => {
    let files; try { files = (await readdir(notesDir)).filter((f) => f.startsWith(type + '-')); } catch { return []; }
    return Promise.all(files.sort().map(load));
  };

  return { save, search, byType, indexFile, journal };
}

// Структурная сводка вместо свободного пересказа. Решения и поручение владельца — дословно.
export function buildSummary({ goal, lastOrder, done = [], todo = [], decisions = [], files = [] }) {
  if (!lastOrder) throw new Error('lastOrder (дословное последнее поручение) обязательно');
  const sec = (h, a) => (a.length ? `## ${h}\n${a.map((x) => `- ${x}`).join('\n')}\n` : '');
  return `# Сводка перед сбросом контекста\n## Цель\n${goal || '—'}\n## Последнее поручение владельца (дословно)\n${lastOrder}\n` +
    sec('Сделано', done) + sec('Осталось', todo) + sec('Решения и ограничения', decisions) + sec('Файлы и результаты', files);
}

// Новый контекст: стабильный префикс (кэшируется) + сводка + хвост последних реплик дословно.
export function assembleContext({ prefix, summary, tail = [], tailLimit = 6 }) {
  return { prefix, summary, tail: tail.slice(-tailLimit) };
}
