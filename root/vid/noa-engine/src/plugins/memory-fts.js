// Долгая память в стиле Hermes: полнотекстовый поиск SQLite FTS5 + профиль пользователя.
// Работает через системный sqlite3 (без npm-зависимостей); если его нет — запасной поиск по подстроке в JSONL.
import { execFileSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
const q = s => `'${String(s).replace(/\0/g, '').replace(/'/g, "''")}'`;
const hasSqlite = (() => { try { execFileSync('sqlite3', ['-version'], { stdio: 'pipe' }); return true; } catch { return false; } })();
const ftsQuery = s => (String(s).match(/[\p{L}\p{N}_]+/gu) ?? []).map(w => `"${w}"*`).join(' OR ');

export function createMemory({ dir, sqlite = hasSqlite } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const db = path.join(dir, 'memory.db'), jsonl = path.join(dir, 'memory.jsonl'), prof = path.join(dir, 'profile.json');
  const sql = (s, json = false) => execFileSync('sqlite3', json ? ['-json', db] : [db], { input: s, encoding: 'utf8' });
  if (sqlite) sql("create virtual table if not exists mem using fts5(text, tags, ts unindexed, tokenize='unicode61 remove_diacritics 2');");
  const profile = () => { try { return JSON.parse(fs.readFileSync(prof, 'utf8')); } catch { return {}; } };
  return {
    sqlite,
    save(text, tags = '') {
      if (!String(text).trim()) throw new Error('пустая запись');
      const ts = new Date().toISOString();
      if (sqlite) sql(`insert into mem(text,tags,ts) values(${q(text)},${q(tags)},${q(ts)});`);
      else fs.appendFileSync(jsonl, JSON.stringify({ text, tags, ts }) + '\n');
      return { saved: true, ts };
    },
    search(query, limit = 5) {
      if (sqlite) {
        const m = ftsQuery(query); if (!m) return [];
        const out = sql(`select text,tags,ts from mem where mem match ${q(m)} order by rank limit ${Math.max(1, Math.min(50, limit | 0))};`, true).trim();
        return out ? JSON.parse(out) : [];
      }
      const words = (String(query).toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
      if (!fs.existsSync(jsonl)) return [];
      return fs.readFileSync(jsonl, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
        .map(r => ({ r, n: words.filter(w => r.text.toLowerCase().includes(w)).length })).filter(x => x.n).sort((a, b) => b.n - a.n).slice(0, limit).map(x => x.r);
    },
    setProfile(key, value) { const p = profile(); p[key] = value; fs.writeFileSync(prof, JSON.stringify(p, null, 1)); return p; },
    getProfile: profile,
  };
}
export function memoryTools(mem) {
  return [
    { name: 'memory_save', description: 'Сохранить факт в долгую память (находится потом поиском)', schema: { type: 'object', properties: { text: { type: 'string' }, tags: { type: 'string' } }, required: ['text'] }, async run({ text, tags }) { return JSON.stringify(mem.save(text, tags)); } },
    { name: 'memory_search', description: 'Полнотекстовый поиск по долгой памяти', readOnly: true, schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] }, async run({ query, limit }) { return JSON.stringify(mem.search(query, limit)); } },
    { name: 'profile_set', description: 'Запомнить свойство профиля пользователя (имя, предпочтения)', schema: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key', 'value'] }, async run({ key, value }) { return JSON.stringify(mem.setProfile(key, value)); } },
  ];
}
