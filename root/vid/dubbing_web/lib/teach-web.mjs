// Веб-мастер «Обучить агента»: черновик навыка от модели → правки → сохранение в ~/.noa/skills.
// Без состояния на сервере: клиент присылает цель/материал/замечания. Модель — `claude -p` без инструментов (подписка).
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createSkills, slug } from '/opt/noa/noa-engine/src/plugins/skills.js';
import { ALL_CAPS } from '/opt/noa/noa-engine/src/plugins/senses.js';

const DRAFT = (goal, material, notes) => `Составь навык для ИИ-агента: короткую пошаговую инструкцию на русском (5–12 пунктов, markdown), как выполнять задачу. Без вступлений.\nЗадача: ${goal}\n${material ? `Материал-источник:\n${material.slice(0, 12000)}\n` : ''}${notes.length ? `Замечания к предыдущим черновикам:\n- ${notes.join('\n- ')}\n` : ''}`;

const serverEnv = () => {
  let token = '';
  try { token = readFileSync(process.env.CLAUDE_OAUTH_TOKEN_FILE || '/root/.config/noa/claude-oauth-token-2', 'utf8').trim(); } catch {}
  return { PATH: process.env.PATH, HOME: '/root', CLAUDE_CONFIG_DIR: '/root/.claude', ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}) };
};
export const claudeGenerate = (prompt, { bin = process.env.CLAUDE_BIN || '/root/.local/bin/claude', timeoutMs = 120000 } = {}) => new Promise((resolve, reject) => {
  const p = spawn(bin, ['-p', '--tools', '', '--max-turns', '1'], { stdio: ['pipe', 'pipe', 'pipe'], env: serverEnv() });
  let out = '', err = ''; const t = setTimeout(() => { p.kill(); reject(new Error('модель не ответила вовремя')); }, timeoutMs);
  p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
  p.on('error', e => { clearTimeout(t); reject(e); });
  p.on('close', c => { clearTimeout(t); c === 0 && out.trim() ? resolve(out.trim()) : reject(new Error((err.trim() || out.trim()).slice(0, 200) || 'пустой ответ модели')); });
  p.stdin.end(prompt);
});

// Копия навыка на Google Drive через rclone (папка вне videos). Не перетирает чужое: только наши <slug>.md в своей папке.
const run = (cmd, args, ms = 60000) => new Promise(res => execFile(cmd, args, { timeout: ms, env: { ...process.env, HOME: '/root' } }, (e, out, err) => res({ ok: !e, out: String(out), err: String(err || e?.message || '') })));
export const DRIVE_DIR = 'gdrive:Навыки агентов'; // рабочий Диск с 14.12 (gdrive: переполнен)
export async function rcloneBackup(file) {
  const remotes = await run('rclone', ['listremotes'], 15000);
  if (!remotes.ok || !remotes.out.split('\n').includes(DRIVE_DIR.split(':')[0] + ':')) return { drive: 'off' };
  const name = path.basename(file), size = statSync(file).size;
  const cp = await run('rclone', ['copyto', file, `${DRIVE_DIR}/${name}`]);
  if (!cp.ok) return { drive: 'error', error: cp.err.slice(0, 160) };
  const sz = await run('rclone', ['size', '--json', `${DRIVE_DIR}/${name}`], 30000);
  let remote = -1; try { remote = JSON.parse(sz.out).bytes; } catch {}
  return remote === size ? { drive: 'ok' } : { drive: 'error', error: `размер на Drive ${remote} ≠ ${size}` };
}

export function createTeachWeb({ skillsDir, generate = claudeGenerate, backup = rcloneBackup } = {}) {
  const skills = createSkills(skillsDir);
  const fileOf = n => { const f = path.join(skillsDir, slug(n) + '.md'); return slug(n) && existsSync(f) ? f : null; };
  const info = () => skills.list().map(s => { const f = fileOf(s.name); let created = ''; try { created = /^created: (.*)$/m.exec(readFileSync(f, 'utf8'))?.[1] || ''; } catch {} return { ...s, file: f && path.basename(f), size: f ? statSync(f).size : 0, created }; });
  const str = (v, max) => String(v ?? '').slice(0, max);
  // true — запрос обработан. send(res, code, obj), body(req) -> объект — из server.mjs.
  return async function handle(req, res, pathname, { send, body }) {
    if (!pathname.startsWith('/api/teach/')) return false;
    if (pathname === '/api/teach/skills' && req.method === 'GET') return send(res, 200, { skills: info(), caps: ALL_CAPS }), true;
    const q = new URL(req.url || pathname, 'http://x').searchParams;
    if (req.method === 'GET' && pathname === '/api/teach/skill') { const f = fileOf(q.get('name') || ''); if (!f) return send(res, 404, { error: 'Навык не найден.' }), true; const text = readFileSync(f, 'utf8'); if (q.get('download')) { res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(f))}` }); res.end(text); return true; } return send(res, 200, { name: q.get('name'), text }), true; }
    if (req.method === 'GET' && pathname === '/api/teach/download-all') { if (!readdirSync(skillsDir).some(f => f.endsWith('.md'))) return send(res, 404, { error: 'Навыков пока нет.' }), true; res.writeHead(200, { 'content-type': 'application/gzip', 'content-disposition': 'attachment; filename="skills.tar.gz"' }); const t = spawn('tar', ['-czf', '-', '-C', skillsDir, '--wildcards', '*.md']); t.stdout.pipe(res); return true; }
    if (req.method === 'POST' && pathname === '/api/teach/sync') { const out = []; for (const x of info()) out.push({ name: x.name, ...(await backup(path.join(skillsDir, x.file))) }); return send(res, 200, { results: out }), true; }
    if (req.method !== 'POST' || !['/api/teach/draft', '/api/teach/save'].includes(pathname)) return false;
    if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' }), true;
    let i; try { i = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }), true; }
    if (pathname === '/api/teach/draft') {
      const goal = str(i?.goal, 1000).trim(); if (!goal) return send(res, 400, { error: 'Укажи, чему учить агента.' }), true;
      const notes = (Array.isArray(i.notes) ? i.notes : []).slice(-5).map(n => str(n, 500)).filter(Boolean);
      const hint = str(i.hint, 1000).trim(); if (hint) notes.unshift(hint);
      const prompt = DRAFT(goal, str(i.material, 12000), notes);
      if (i.stream === true) { // живой статус: NDJSON-события start/tick/done/error, пока модель думает
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
        const t0 = Date.now(), ev = o => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
        ev({ t: 'start', stage: 'Запускаю модель' });
        const hb = setInterval(() => ev({ t: 'tick', sec: Math.round((Date.now() - t0) / 1000) }), 1000);
        try { const draft = (await generate(prompt)).trim(); ev({ t: 'done', draft, sec: Math.round((Date.now() - t0) / 1000) }); }
        catch (e) { ev({ t: 'error', error: 'Не удалось получить черновик: ' + e.message, sec: Math.round((Date.now() - t0) / 1000) }); }
        finally { clearInterval(hb); res.end(); }
        return true;
      }
      try { return send(res, 200, { draft: (await generate(prompt)).trim() }), true; }
      catch (e) { return send(res, 502, { error: 'Не удалось получить черновик: ' + e.message }), true; }
    }
    const name = str(i?.name, 80).trim(), bodyText = str(i?.body, 20000);
    if (!slug(name) || !bodyText.trim()) return send(res, 400, { error: 'Нужны имя и текст навыка.' }), true;
    const caps = (Array.isArray(i.caps) ? i.caps : ALL_CAPS).filter(c => ALL_CAPS.includes(c));
    const r = skills.save({ name, when: str(i.when, 300).trim() || str(i.goal, 300), body: bodyText, caps });
    const f = fileOf(name); const d = f ? await backup(f).catch(e => ({ drive: 'error', error: e.message })) : { drive: 'off' };
    return send(res, 200, { ok: true, name, updated: !!r?.updated, ...d }), true;
  };
}
