// Встроенные инструменты: read, write, edit, glob, grep, bash. Песочница путей: всё внутри ctx.root.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

export function resolveIn(root, p, unrestricted = false) {
  if (unrestricted) return path.resolve(root, p);
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('path outside sandbox: ' + p);
  return abs;
}

const MAX_OUT = 100_000;
const clip = s => (s.length > MAX_OUT ? s.slice(0, MAX_OUT) + `\n…[обрезано ${s.length - MAX_OUT} симв.]` : s);

async function walk(dir, out = [], root = dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, out, root); else out.push(path.relative(root, full));
  }
  return out;
}
const globRe = g => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '(?:.*/)?') + '$');

export function builtinTools() {
  return [
    { name: 'read', readOnly: true, description: 'Прочитать файл (offset/limit — строки)',
      schema: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }, required: ['path'] },
      async run({ path: p, offset = 0, limit = 2000 }, ctx) {
        const lines = (await fs.readFile(resolveIn(ctx.root, p, ctx.unrestricted), 'utf8')).split('\n');
        return clip(lines.slice(offset, offset + limit).map((l, i) => `${offset + i + 1}\t${l}`).join('\n'));
      } },
    { name: 'write', description: 'Записать файл целиком (перезаписывает)',
      schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      async run({ path: p, content }, ctx) {
        const abs = resolveIn(ctx.root, p, ctx.unrestricted);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content);
        return `written ${content.length} chars to ${p}`;
      } },
    { name: 'edit', description: 'Заменить уникальную строку old на new в файле (replace_all — все вхождения)',
      schema: { type: 'object', properties: { path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old', 'new'] },
      async run({ path: p, old, new: neu, replace_all }, ctx) {
        const abs = resolveIn(ctx.root, p, ctx.unrestricted);
        const text = await fs.readFile(abs, 'utf8');
        const n = text.split(old).length - 1;
        if (!old || n === 0) throw new Error('old string not found');
        if (n > 1 && !replace_all) throw new Error(`old string not unique (${n} matches)`);
        await fs.writeFile(abs, text.split(old).join(neu));
        return `edited ${p} (${n} replacement${n > 1 ? 's' : ''})`;
      } },
    { name: 'glob', readOnly: true, description: 'Найти файлы по маске (*, **, ?)',
      schema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
      async run({ pattern }, ctx) {
        const re = globRe(pattern);
        return (await walk(ctx.root)).filter(f => re.test(f)).sort().slice(0, 500).join('\n') || '(нет совпадений)';
      } },
    { name: 'grep', readOnly: true, description: 'Поиск regexp по файлам (glob — фильтр имён)',
      schema: { type: 'object', properties: { pattern: { type: 'string' }, glob: { type: 'string' } }, required: ['pattern'] },
      async run({ pattern, glob }, ctx) {
        const re = new RegExp(pattern), gre = glob && globRe(glob), hits = [];
        for (const f of await walk(ctx.root)) {
          if (gre && !gre.test(f)) continue;
          let text; try { text = await fs.readFile(path.join(ctx.root, f), 'utf8'); } catch { continue; }
          if (text.includes('\u0000')) continue;
          text.split('\n').forEach((l, i) => { if (re.test(l) && hits.length < 300) hits.push(`${f}:${i + 1}:${l.slice(0, 300)}`); });
        }
        return hits.join('\n') || '(нет совпадений)';
      } },
    { name: 'bash', description: 'Выполнить shell-команду в корне (timeout мс, по умолчанию 120000)',
      schema: { type: 'object', properties: { command: { type: 'string' }, timeout: { type: 'number' } }, required: ['command'] },
      run({ command, timeout = 120_000 }, ctx) {
        return new Promise((resolve, reject) => {
          const child = spawn('bash', ['-c', command], { cwd: ctx.root, signal: ctx.signal });
          let out = '';
          const add = d => { if (out.length < MAX_OUT * 2) out += d; };
          child.stdout.on('data', add); child.stderr.on('data', add);
          const t = setTimeout(() => child.kill('SIGKILL'), timeout);
          child.on('error', e => { clearTimeout(t); reject(e); });
          child.on('close', (code, sig) => { clearTimeout(t); resolve(clip(out) + `\n[exit ${code ?? sig}]`); });
        });
      } },
  ];
}
