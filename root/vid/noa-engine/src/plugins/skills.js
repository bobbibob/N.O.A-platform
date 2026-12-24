// Навыки агента (самообучение в стиле Hermes): markdown-файлы ~/.noa/skills/<имя>.md с frontmatter.
// В системный промпт попадает только индекс (имя — когда применять); тело подгружается инструментом skill_use.
import fs from 'node:fs'; import path from 'node:path';
export const slug = s => String(s).toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60);
const parse = txt => { const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(txt); if (!m) return { meta: {}, body: txt }; const meta = {}; for (const l of m[1].split('\n')) { const i = l.indexOf(':'); if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } return { meta, body: m[2].trim() }; };
export function createSkills(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = n => path.join(dir, slug(n) + '.md');
  const write = (name, meta, body) => fs.writeFileSync(file(name), `---\nname: ${name}\nwhen: ${meta.when ?? ''}\nuses: ${meta.uses ?? 0}\ncreated: ${meta.created ?? new Date().toISOString()}\ncaps: ${meta.caps ?? 'text,audio,video'}\n---\n${body.trim()}\n`);
  return {
    save({ name, when = '', body, caps }) {
      if (!slug(name)) throw new Error('нужно имя навыка'); if (!String(body).trim()) throw new Error('пустое тело навыка');
      const old = this.get(name); write(name, { when, uses: old?.meta.uses ?? 0, created: old?.meta.created, caps: caps ? [].concat(caps).join(',') : old?.meta.caps }, body); return { name, file: file(name), updated: !!old };
    },
    get(name) { try { return parse(fs.readFileSync(file(name), 'utf8')); } catch { return null; } },
    use(name) { const s = this.get(name); if (!s) return null; write(name, { ...s.meta, uses: Number(s.meta.uses || 0) + 1 }, s.body); return s.body; },
    list() { return fs.readdirSync(dir).filter(f => f.endsWith('.md')).map(f => parse(fs.readFileSync(path.join(dir, f), 'utf8')).meta).map(m => ({ name: m.name, when: m.when, uses: Number(m.uses || 0) })); },
    remove(name) { try { fs.unlinkSync(file(name)); return true; } catch { return false; } },
    index() { const l = this.list(); return l.length ? 'Навыки (загрузи нужный инструментом skill_use):\n' + l.map(s => `- ${s.name}${s.when ? ' — ' + s.when : ''}`).join('\n') : ''; },
  };
}
export function skillTools(skills, { onUse } = {}) {
  return [
    { name: 'skill_save', description: 'Сохранить навык (повторяемый приём) — после сложной задачи, чтобы в следующий раз сделать быстрее', schema: { type: 'object', properties: { name: { type: 'string' }, when: { type: 'string', description: 'когда применять' }, caps: { type: 'string', description: 'text,audio,video' }, body: { type: 'string', description: 'пошаговая инструкция' } }, required: ['name', 'body'] }, async run(a) { return JSON.stringify(skills.save(a)); } },
    { name: 'skill_use', description: 'Загрузить текст навыка по имени', readOnly: true, schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, async run({ name }) { const body = skills.use(name); if (body == null) return `нет навыка «${name}»`; const caps = (skills.get(name).meta.caps ?? 'text,audio,video').split(',').filter(Boolean); const got = onUse?.(caps) ?? []; return got.length ? `${body}\n\n[выданы инструменты: ${got.join(', ')}]` : body; } },
    { name: 'skill_list', description: 'Список навыков', readOnly: true, schema: { type: 'object', properties: {} }, async run() { return JSON.stringify(skills.list()); } },
  ];
}
