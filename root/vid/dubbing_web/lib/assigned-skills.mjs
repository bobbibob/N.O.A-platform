// Навыки, выданные агенту через POST /api/teach/assign (модуль teach): ~/.noa/skill-assignments.json {slug: [agentId]}
// + тела ~/.noa/skills/<slug>.md. Блок кладётся в системный промпт на каждом ходе, поэтому переживает компактизацию.
// Читается при каждом ходе: новое назначение действует без рестарта веба.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const NOA = process.env.NOA_HOME || '/root/.noa';
const slug = s => String(s).toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60);
const parse = txt => { const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(txt); if (!m) return { meta: {}, body: txt.trim() }; const meta = {}; for (const l of m[1].split('\n')) { const i = l.indexOf(':'); if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } return { meta, body: m[2].trim() }; };

export async function assignedSkills(agentId, { assignmentsFile = path.join(NOA, 'skill-assignments.json'), skillsDir = path.join(NOA, 'skills'), perSkill = 8000, total = 16000 } = {}) {
  if (!agentId) return [];
  let map; try { map = JSON.parse(await readFile(assignmentsFile, 'utf8')); } catch { return []; }
  if (!map || typeof map !== 'object') return [];
  const out = [];
  for (const [key, ids] of Object.entries(map)) {
    if (!Array.isArray(ids) || !ids.includes(agentId) || !slug(key)) continue;
    let s; try { s = parse(await readFile(path.join(skillsDir, slug(key) + '.md'), 'utf8')); } catch { continue; }
    if (s.body) out.push({ name: s.meta.name || key, when: s.meta.when || '', body: s.body.length > perSkill ? s.body.slice(0, perSkill) + '\n…(обрезано)' : s.body });
  }
  let left = total;
  return out.filter(s => (left -= s.body.length) >= 0);
}

export async function assignedSkillsBlock(agentId, options) {
  const list = await assignedSkills(agentId, options).catch(() => []);
  if (!list.length) return '';
  return `## Выданные тебе навыки\nЭти навыки выданы тебе через модуль «Обучение». Применяй навык, когда задача подходит под «Когда применять».\n\n${list.map(s => `### Навык «${s.name}»${s.when ? `\nКогда применять: ${s.when}` : ''}\n\n${s.body}`).join('\n\n')}`;
}
