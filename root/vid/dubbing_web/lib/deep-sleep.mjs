// T-DEEPSLEEP-1: «Глубокий сон» агента. Единый источник истины — файл (по id на строку, «# имя» — комментарий).
// Агенту во сне не доставляется НИКАКОЕ сообщение от моделей (агенты, комнаты, баннеры, наборы, побудки); сообщения человека проходят.
import { readFileSync, writeFileSync, renameSync, mkdirSync, statSync, appendFileSync } from 'node:fs';
import path from 'node:path';

export const DEEP_SLEEP_FILE = process.env.DEEP_SLEEP_FILE || '/root/.config/noa/deep-sleep.txt';
export const DEEP_SLEEP_REASON = 'агент в глубоком сне, сообщение не доставлено';
export const BLOCKED_LOG = process.env.DEEP_SLEEP_LOG || '/root/.noa/module-data/deep-sleep/blocked.jsonl';
let cache = { mtime: -1, ids: new Set() };

function load() {
  try {
    const m = statSync(DEEP_SLEEP_FILE).mtimeMs;
    if (m !== cache.mtime) {
      const ids = new Set(readFileSync(DEEP_SLEEP_FILE, 'utf8').split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean));
      cache = { mtime: m, ids };
    }
  } catch { cache = { mtime: -1, ids: new Set() }; }
  return cache.ids;
}

export const isDeepSleep = id => typeof id === 'string' && !!id && load().has(id);
export const deepSleepList = () => [...load()];

export function setDeepSleep(id, on, name = '') {
  if (!/^ses[a-zA-Z0-9_-]{1,120}$/.test(id || '')) throw Object.assign(new Error('Некорректный agent_id.'), { status: 400 });
  const lines = (() => { try { return readFileSync(DEEP_SLEEP_FILE, 'utf8').split('\n').filter(l => l.trim()); } catch { return []; } })();
  const rest = lines.filter(l => l.replace(/#.*/, '').trim() !== id);
  if (on) rest.push(`${id}${name ? ` # ${String(name).replace(/[\r\n]/g, ' ').slice(0, 80)}` : ''}`);
  mkdirSync(path.dirname(DEEP_SLEEP_FILE), { recursive: true });
  const tmp = `${DEEP_SLEEP_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, rest.join('\n') + (rest.length ? '\n' : ''));
  renameSync(tmp, DEEP_SLEEP_FILE);
  cache = { mtime: -1, ids: new Set() };
  return load().has(id);
}

// ctx: { from, via ('send'|'room'|'banner'|'archivist'|'timer'|'restart'|'script'), text } — every blocked attempt is journaled.
export function assertAwake(id, ctx = {}) {
  if (!isDeepSleep(id)) return;
  try {
    mkdirSync(path.dirname(BLOCKED_LOG), { recursive: true });
    const text = String(ctx.text || '').replace(/\s+/g, ' ').slice(0, 80);
    const via = ctx.via || (/ARCHIVIST_KIT/.test(text) ? 'archivist' : /баннер|напомин/i.test(text) ? 'banner' : 'send');
    appendFileSync(BLOCKED_LOG, JSON.stringify({ ts: new Date().toISOString(), to: id, from: ctx.from || null, via, text }) + '\n');
  } catch {}
  throw Object.assign(new Error(DEEP_SLEEP_REASON), { status: 409 });
}
