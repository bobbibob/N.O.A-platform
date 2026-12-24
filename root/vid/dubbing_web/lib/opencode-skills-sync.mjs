// Навыки, выданные через модуль «Обучение» (~/.noa/skill-assignments.json + ~/.noa/skills/<slug>.md),
// раскладываются OpenCode-агентам файлами <папка агента>/.opencode/skills/<slug>/SKILL.md — OpenCode сканирует их сам (live-reload).
// Трогаем только папки с нашей меткой metadata.noa-sync; чужие/ручные навыки не перезаписываем и не удаляем.
// Идемпотентно: файл пишется, только если содержимое изменилось. Запуск — при старте веба и при изменении назначений/навыков.
import { readFile, writeFile, mkdir, readdir, rm, access } from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';

const NOA = process.env.NOA_HOME || '/root/.noa';
const MARK = 'noa-sync: "teach-assign"';
export const slug = s => String(s).toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60);
const parse = txt => { const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(txt); if (!m) return { meta: {}, body: txt.trim() }; const meta = {}; for (const l of m[1].split('\n')) { const i = l.indexOf(':'); if (i > 0) meta[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } return { meta, body: m[2].trim() }; };
const exists = f => access(f).then(() => true, () => false);
const readText = f => readFile(f, 'utf8').catch(() => null);
const isOurs = txt => { const m = /^---\n([\s\S]*?)\n---/.exec(txt || ''); return !!m && m[1].split('\n').some(l => l.trim() === MARK); };

export const skillFile = (key, meta, body) => `---\nname: ${JSON.stringify(key)}\ndescription: ${JSON.stringify(meta.when || meta.name || key)}\nmetadata:\n  ${MARK}\n---\n${body}\n`;

export async function syncOpencodeSkills({
  registryFile = '/root/.config/noa/web-chat-sessions.json',
  assignmentsFile = path.join(NOA, 'skill-assignments.json'),
  skillsDir = path.join(NOA, 'skills'),
  log = o => console.warn(JSON.stringify({ event: 'opencode_skills_sync', ...o })),
} = {}) {
  // Нечитаемые реестр/назначения (в т.ч. файл в момент записи) — ничего не делаем, чтобы не удалить навыки по ошибке.
  let agents, map;
  try { agents = JSON.parse(await readFile(registryFile, 'utf8')); map = JSON.parse(await readFile(assignmentsFile, 'utf8')); }
  catch (e) { log({ status: 'skip_unreadable', error: e.message }); return { ok: false }; }
  if (!Array.isArray(agents) || !map || typeof map !== 'object') { log({ status: 'skip_unreadable' }); return { ok: false }; }
  const bodies = new Map();
  for (const key of Object.keys(map)) {
    const s = slug(key); if (!s || bodies.has(s)) continue;
    const txt = await readText(path.join(skillsDir, s + '.md')); if (txt == null) continue;
    const p = parse(txt); if (p.body) bodies.set(s, skillFile(s, p.meta, p.body));
  }
  const stats = { agents: 0, written: 0, removed: 0, foreign: 0 };
  for (const a of agents) {
    if (!a?.app_managed || !a.id || typeof a.directory !== 'string' || !path.isAbsolute(a.directory)) continue;
    if (!await exists(path.join(a.directory, '.alina-web-agent.json'))) continue;
    stats.agents++;
    const root = path.join(a.directory, '.opencode', 'skills');
    const want = new Set(Object.entries(map).filter(([k, ids]) => Array.isArray(ids) && ids.includes(a.id) && bodies.has(slug(k))).map(([k]) => slug(k)));
    for (const s of want) {
      const f = path.join(root, s, 'SKILL.md'), cur = await readText(f);
      if (cur === bodies.get(s)) continue;
      if (cur != null ? !isOurs(cur) : await exists(path.join(root, s))) { stats.foreign++; log({ status: 'skip_foreign', dir: a.directory, slug: s }); continue; }
      await mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
      await writeFile(f, bodies.get(s), { mode: 0o600 }); stats.written++;
    }
    let names = []; try { names = await readdir(root); } catch {}
    for (const s of names) {
      if (want.has(s)) continue;
      if (!isOurs(await readText(path.join(root, s, 'SKILL.md')))) continue;
      await rm(path.join(root, s), { recursive: true, force: true }); stats.removed++;
    }
  }
  if (stats.written || stats.removed) log({ status: 'synced', ...stats });
  return { ok: true, ...stats };
}

// Старт + слежение за назначениями и текстами навыков (debounce: teach пишет файл не атомарно).
export function startOpencodeSkillsSync(options = {}, { delayMs = 1500 } = {}) {
  const assignmentsFile = options.assignmentsFile || path.join(NOA, 'skill-assignments.json');
  const skillsDir = options.skillsDir || path.join(NOA, 'skills');
  let timer = null, running = false, again = false;
  const run = async () => {
    if (running) { again = true; return; }
    running = true;
    try { await syncOpencodeSkills(options); } catch (e) { console.warn(JSON.stringify({ event: 'opencode_skills_sync', status: 'error', error: e.message })); }
    running = false;
    if (again) { again = false; schedule(); }
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(run, delayMs); timer.unref?.(); };
  const watchers = [];
  const base = path.basename(assignmentsFile);
  for (const [dir, filter] of [[path.dirname(assignmentsFile), n => n === base], [skillsDir, n => String(n).endsWith('.md')]]) {
    try { const w = watch(dir, (_, n) => { if (!n || filter(n)) schedule(); }); w.on('error', () => {}); w.unref?.(); watchers.push(w); } catch {}
  }
  schedule();
  return { run: schedule, close: () => { clearTimeout(timer); watchers.forEach(w => w.close()); } };
}
