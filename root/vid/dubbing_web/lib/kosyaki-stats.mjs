// техник 30.12 (задача владельца через координатора): вкладка «Косяки» — статистика из status/kosyaki.jsonl
// и блок «Платформа» из status/platform-incidents.jsonl (данные разработчика). Запись — status/kosyak.sh.
// GET /api/kosyaki[?dept=Отдел] → готовые агрегаты; файл читается на каждый запрос (маленький, без кэша).
import { readFile } from 'node:fs/promises';

const DIR = process.env.KOSYAKI_DIR || '/opt/noa/status';
export const CATS = ['срыв срока', 'молчание', 'нарушение запрета', 'неверные цифры владельцу', 'брак без проверки', 'прочее'];
const DAY = 86400000;

async function jsonl(file) {
  let text = '';
  try { text = await readFile(file, 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}
const day = (ts) => String(ts || '').slice(0, 10);
const days = (now, n) => Array.from({ length: n }, (_, i) => new Date(now - (n - 1 - i) * DAY).toISOString().slice(0, 10));
const top = (map, n) => [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n).map(([name, count]) => ({ name, count }));
const bump = (map, k, v = 1) => map.set(k, (map.get(k) || 0) + v);

export function kosyakiStats(kos, inc, { dept = '', now = Date.now() } = {}) {
  // Снятые позже записью withdraw (kosyak.sh withdraw) — по паре агент+номер.
  const off = new Set(kos.filter((r) => r.src === 'withdraw').map((r) => `${r.agent}#${r.num}`));
  const all = kos.map((r) => ({ ...r, cat: CATS.includes(r.cat) ? r.cat : 'прочее', withdrawn: !!r.withdrawn || (r.src !== 'withdraw' && off.has(`${r.agent}#${r.num}`)) }));
  const depts = [...new Set(all.map((r) => r.dept || 'прочее'))].sort();
  const rows = dept ? all.filter((r) => (r.dept || 'прочее') === dept) : all;
  const live = rows.filter((r) => !r.event && !r.withdrawn);
  const agents = new Map();
  for (const r of live) {
    const a = agents.get(r.agent) || { agent: r.agent, dept: r.dept || 'прочее', count: 0, deleted: false, last: '' };
    a.count += 1; a.deleted ||= !!r.deleted; if (r.ts > a.last) a.last = r.ts;
    agents.set(r.agent, a);
  }
  const perAgent = [...agents.values()].map((a) => ({ ...a, training: a.count >= 3 && !a.deleted }))
    .sort((a, b) => b.count - a.count || a.agent.localeCompare(b.agent));
  const d14 = days(now, 14);
  const byDay = d14.map((d) => { const o = { day: d, total: 0 }; for (const c of CATS) o[c] = 0; return o; });
  const idx = new Map(d14.map((d, i) => [d, i]));
  for (const r of live) { const i = idx.get(day(r.ts)); if (i !== undefined) { byDay[i][r.cat] += 1; byDay[i].total += 1; } }
  const since7 = new Date(now - 7 * DAY).toISOString();
  const a7 = new Map(), c7 = new Map();
  for (const r of live) if (r.ts >= since7) { bump(a7, r.agent); bump(c7, r.cat); }
  const recent = [...rows].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 20);
  return { cats: CATS, depts, dept, total: live.length, perAgent, byDay, topAgents7: top(a7, 5), topCats7: top(c7, 5), recent, platform: platformStats(inc, now) };
}

export function platformStats(inc, now = Date.now()) {
  const d14 = days(now, 14);
  const byDay = d14.map((d) => ({ day: d, count: 0, down_min: 0 }));
  const idx = new Map(d14.map((d, i) => [d, i]));
  const causes = new Map(); let down = 0, permanent = 0, spot = 0;
  for (const r of inc) {
    const m = Number(r.down_min) || 0; down += m;
    if (r.fix === 'permanent') permanent += 1; else if (r.fix === 'spot') spot += 1;
    bump(causes, String(r.cause || 'не указана'));
    const i = idx.get(day(r.ts)); if (i !== undefined) { byDay[i].count += 1; byDay[i].down_min += m; }
  }
  const fixed = permanent + spot;
  return { total: inc.length, down_min: down, byDay, topCauses: top(causes, 5), permanent, spot,
    permanent_pct: fixed ? Math.round((permanent / fixed) * 100) : null,
    recent: [...inc].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 10) };
}

export async function handleKosyaki(req, res, url, send) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Только чтение.' });
  const [kos, inc] = await Promise.all([jsonl(`${DIR}/kosyaki.jsonl`), jsonl(`${DIR}/platform-incidents.jsonl`)]);
  return send(res, 200, kosyakiStats(kos, inc, { dept: String(url.searchParams.get('dept') || '').slice(0, 60) }));
}
