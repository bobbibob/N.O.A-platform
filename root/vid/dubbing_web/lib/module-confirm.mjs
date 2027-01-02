// #80: подтверждённая установка + тревога технику сети при ошибке зависимостей.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const USER_ERROR = 'Ошибка установки, вызван техник сети. Модуль не установлен, прежняя версия не тронута.';

// Техник сети — не хардкод: env NOA_TECH_AGENT_ID или /root/.config/noa/tech-agent.json {"id":"ses_…"} (свой файл в каждой сети).
export function resolveTechAgent({ env = process.env, file = env.NOA_TECH_AGENT_FILE || '/root/.config/noa/tech-agent.json' } = {}) {
  if (env.NOA_TECH_AGENT_ID) return env.NOA_TECH_AGENT_ID;
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return typeof j.id === 'string' && j.id ? j.id : null; } catch { return null; }
}

// npm без скриптов установки, в каталог модуля. Возвращает {ok, log}.
export const npmInstall = (dir, pkgs) => new Promise(res => {
  const specs = pkgs.map(p => p.version && p.version !== '*' ? `${p.name}@${p.version}` : p.name);
  execFile('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', dir, ...specs], { timeout: 180e3, maxBuffer: 4e6 },
    (e, out, err) => res({ ok: !e, log: String((err || out || e?.message || '')).slice(-1500) }));
});

export function buildAlert({ manifest, step, error, log, network = os.hostname() }) {
  const m = manifest.module, dep = step?.name ? `${step.kind} ${step.name}${step.version ? ' ' + step.version : ''}` : '—';
  return [`ТРЕВОГА установки модуля (сеть ${network})`, `Модуль: ${m.name} (${m.id}) ${m.version}${manifest.update ? `, обновление с ${manifest.update.from}` : ''}`,
    `Зависимость: ${dep}`, `Ошибка: ${String(error).slice(0, 500)}`, log ? `Лог:\n${String(log).slice(-1200)}` : '', `sha256 файла: ${m.sha256}`,
    'Модуль НЕ установлен, прежняя версия сохранена. Разберись и сообщи координатору.'].filter(Boolean).join('\n');
}

// pending — createPending(); notifyTech(toId, text) — send_message ядра (ставит разработчик).
export async function confirmInstall(token, { publisherConfirmed = false, pending, mods, reconcile, modulesDir, install = npmInstall, notifyTech, techAgentId = resolveTechAgent }) {
  const peeked = pending.peek?.(token);
  if (peeked?.manifest?.needsPublisherConfirm && publisherConfirmed !== true)
    return { ok: false, status: 409, error: 'Издатель не в доверенных. Подтвердите, что знаете его, и повторите установку.', code: 'needs-confirm-publisher' };
  const p = pending.take(token);
  if (!p) return { ok: false, status: 404, error: 'Подтверждение устарело или уже использовано. Загрузите файл заново.' };
  const { manifest, buf } = p;
  if (!manifest.canInstall) return { ok: false, status: 409, error: 'Не хватает обязательных зависимостей: ' + manifest.blockers.join('; ') };
  const fail = async (step, error, log) => {
    let alerted = false;
    const to = typeof techAgentId === 'function' ? techAgentId() : techAgentId;
    if (to && notifyTech) { try { await notifyTech(to, buildAlert({ manifest, step, error, log })); alerted = true; } catch {} }
    return { ok: false, status: 500, error: USER_ERROR, alerted, techAgent: !!to };
  };
  let r;
  try { r = await mods.install(buf); } catch (e) { return fail(null, e.message || e); }
  const pkgs = manifest.needs.filter(n => n.kind === 'package' && n.status === 'will-install');
  if (pkgs.length) {
    const res = await install(path.join(modulesDir, manifest.module.id), pkgs);
    if (!res.ok) {
      try { mods.uninstall(manifest.module.id); if (r.backup) fs.cpSync(r.backup, path.join(modulesDir, manifest.module.id), { recursive: true }); } catch {}
      return fail(pkgs[0], 'npm install не удался', res.log);
    }
  }
  try { await reconcile(); } catch (e) { return fail(null, 'подключение модуля: ' + (e.message || e)); }
  return { ok: true, status: 200, id: r.id, version: r.version, permissions: r.permissions };
}
