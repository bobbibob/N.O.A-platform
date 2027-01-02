// Расписание задач агента (Hermes-стиль). Хранилище — JSON; запускать `noa --cron-tick` из системного таймера раз в минуту.
// when: "every 30m" | "every 2h" | "m h dom mon dow" (5 полей: *, число, список a,b, шаг */n).
import fs from 'node:fs';
const field = (f, v) => f === '*' || f.split(',').some(p => p.startsWith('*/') ? v % Number(p.slice(2)) === 0 : Number(p) === v);
export function isDue(when, now, lastRun = 0) {
  const ev = /^every\s+(\d+)\s*([mhd])$/i.exec(when.trim());
  if (ev) return now - lastRun >= Number(ev[1]) * { m: 60e3, h: 3600e3, d: 86400e3 }[ev[2].toLowerCase()];
  const f = when.trim().split(/\s+/); if (f.length !== 5) throw new Error(`неверное расписание: ${when}`);
  const d = new Date(now); if (Math.floor(lastRun / 60e3) === Math.floor(now / 60e3)) return false;
  return [d.getMinutes(), d.getHours(), d.getDate(), d.getMonth() + 1, d.getDay()].every((v, i) => field(f[i], v));
}
export function createCron(file) {
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } };
  const save = l => fs.writeFileSync(file, JSON.stringify(l, null, 1));
  return {
    list: load,
    add(when, prompt) { isDue(when, 0); const l = load(), job = { id: String(Date.now()), when, prompt, lastRun: Date.now() }; l.push(job); save(l); return job; },
    remove(id) { save(load().filter(j => j.id !== id)); },
    // возвращает задания к запуску и отмечает время
    due(now = Date.now()) { const l = load(), out = l.filter(j => isDue(j.when, now, j.lastRun)); out.forEach(j => { j.lastRun = now; }); if (out.length) save(l); return out; },
  };
}
export function cronTools(cron) {
  return [
    { name: 'cron_add', description: 'Добавить периодическое задание: when «every 30m» или «m h dom mon dow»', schema: { type: 'object', properties: { when: { type: 'string' }, prompt: { type: 'string' } }, required: ['when', 'prompt'] }, async run({ when, prompt }) { return JSON.stringify(cron.add(when, prompt)); } },
    { name: 'cron_list', description: 'Список периодических заданий', readOnly: true, schema: { type: 'object', properties: {} }, async run() { return JSON.stringify(cron.list()); } },
    { name: 'cron_remove', description: 'Удалить задание по id', schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, async run({ id }) { cron.remove(id); return 'ok'; } },
  ];
}
