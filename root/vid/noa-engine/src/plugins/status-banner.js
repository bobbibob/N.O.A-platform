// Плагин «status-banner»: баннер собирается из ФАКТОВ (реальный прогон тестов, целостность логотипа, файл вех),
// а не пишется вручную — поэтому не устаревает. publish(text) инжектируется (HTTP к веб-панели, MCP, файл).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { brandIntact } from '../brand.js';

export function runTests(cwd, run = spawnSync) {
  const r = run('node', ['--test', 'test/'], { cwd, encoding: 'utf8', timeout: 180000 });
  const out = String(r.stdout ?? '');
  const n = k => Number(out.match(new RegExp(`^# ${k} (\\d+)`, 'm'))?.[1] ?? NaN);
  return { pass: n('pass'), fail: n('fail'), ok: r.status === 0 };
}

// milestonesFile: JSON { title, done:[..], doing:[..], next:[..], notes:[..] } — единственное, что ведётся вручную.
export function collect({ cwd, milestonesFile, tests = runTests, now = () => new Date() } = {}) {
  let m = {}; try { m = JSON.parse(fs.readFileSync(milestonesFile, 'utf8')); } catch {}
  const t = tests(cwd);
  return { title: m.title ?? 'NOA Engine', task: m.task, done: m.done ?? [], doing: m.doing ?? [], next: m.next ?? [], notes: m.notes ?? [], tests: t, brand: brandIntact(), at: now() };
}

// Стандарт баннера (владелец, 19.10.2026): КОРОТКИЙ живой прогресс АКТИВНОЙ задачи — задача, ресурс/стоимость, шкала, X/Y, %, задание N из M, скорость.
// Нет активной задачи (milestones.task отсутствует) — баннера нет: render вернёт null. Длинные списки статусов запрещены на уровне движка.
export const bar = (cur, total, w = 10) => { const f = total > 0 ? Math.max(0, Math.min(w, Math.round(w * cur / total))) : 0; return '▓'.repeat(f) + '░'.repeat(w - f); };
export function render(s) {
  const k = s.task; if (!k || !(k.total > 0)) return null;
  const pct = Math.round(100 * k.current / k.total);
  const head = k.resource ? `${k.name} (${k.resource})` : k.name;
  const parts = [`[${bar(k.current, k.total)}] ~${k.current}/${k.total}${k.unit ? ' ' + k.unit : ''} (~${pct}%)`];
  if (k.job?.length === 2) parts.push(`задание ${k.job[0]} из ${k.job[1]}`);
  if (k.speed) parts.push((/^\d/.test(k.speed) ? `~${k.speed}` : k.speed));
  const flags = [s.tests.fail ? `тесты падают: ${s.tests.fail}` : '', s.brand ? '' : 'ЛОГОТИП НАРУШЕН', k.blocker ? `блокер: ${k.blocker}` : ''].filter(Boolean);
  return `${head}: ${parts.join(', ')}${flags.length ? '. ' + flags.join('; ') : ''}`.slice(0, 400);
}

// Публикация только при изменении; нет задачи — снимаем баннер один раз (clear) и молчим.
export function createBannerPlugin({ cwd, milestonesFile, publish, clear, intervalMs = 600000, tests, now }) {
  let last = null, timer;
  async function tick(force = false) {
    const text = render(collect({ cwd, milestonesFile, tests, now }));
    if (text === null) { if (last === null) return false; last = null; await clear?.(); return true; }
    if (!force && text === last) return false;
    await publish(text); last = text; return true;
  }
  return { tick, start(keepAlive = false) { tick(true).catch(() => {}); timer = setInterval(() => tick().catch(() => {}), intervalMs); if (!keepAlive) timer.unref?.(); }, stop() { clearInterval(timer); } };
}

// HTTP-приёмник: веб-панель /api/internal/agent-tools/pinned-banner (нужны x-generation-key и session_id).
export function httpPublisher({ url, key, sessionId, fetchImpl = fetch }) {
  return async text => {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-generation-key': key }, body: JSON.stringify({ session_id: sessionId, text }) });
    if (!r.ok) throw new Error('banner publish HTTP ' + r.status);
  };
}
