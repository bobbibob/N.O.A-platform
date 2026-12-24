// Файловый почтовый ящик: письма переживают перезапуск и доходят между отдельными процессами noa.
// Раскладка: <dir>/inbox/<адресат>/<время>-<id>.json. Запись атомарна (tmp + rename).
import { mkdirSync, writeFileSync, renameSync, readdirSync, readFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { TYPES } from './mailbox.mjs';

const safe = s => String(s).replace(/[^\w.@-]/g, '_');
export function createFileMailbox({ dir, inlineLimit = 1500, maxPending = 50, now = Date.now } = {}) {
  const box = to => join(dir, 'inbox', safe(to));
  const list = to => existsSync(box(to)) ? readdirSync(box(to)).filter(f => f.endsWith('.json')).sort() : [];
  const read = (to, f) => { try { return JSON.parse(readFileSync(join(box(to), f), 'utf8')); } catch { return null; } };
  const render = m => {
    let body = m.text;
    if (body.length > inlineLimit) { const file = join(dir, `${safe(m.id)}.md`); writeFileSync(file, body); body = `${body.slice(0, 300)}…\n[полный текст (${body.length} симв.): ${file}]`; }
    return `[${m.type} от ${m.from}${m.reply_to ? `, в ответ на ${m.reply_to}` : ''}] ${body}`;
  };
  return {
    pendingFor: to => list(to).length,
    async send({ id, from, to, type = 'notice', text, reply_to }) {
      if (!TYPES.includes(type)) throw new Error('bad type');
      if (!id || !from || !to || from === to || typeof text !== 'string' || !text.trim()) throw new Error('bad message');
      mkdirSync(box(to), { recursive: true });
      const names = list(to);
      if (names.some(f => f.endsWith(`-${safe(id)}.json`))) return { id, status: 'duplicate' };
      if (names.length >= maxPending) return { id, status: 'mailbox_full' };
      const name = `${String(now()).padStart(15, '0')}-${safe(id)}.json`, tmp = join(box(to), name + '.tmp');
      writeFileSync(tmp, JSON.stringify({ id, from, to, type, text, reply_to, ts: now() })); renameSync(tmp, join(box(to), name));
      return { id, status: 'queued' };
    },
    // Непотребляющая проверка: есть ли во входящих письмо от `from` (опционально после since).
    peek(to, from, since = 0) { return list(to).map(f => read(to, f)).filter(m => m && (!from || m.from === from) && m.ts >= since); },
    drain(to) {
      const out = [];
      for (const f of list(to)) { const m = read(to, f); if (m) out.push(render(m)); try { unlinkSync(join(box(to), f)); } catch {} }
      return out.join('\n');
    },
  };
}
