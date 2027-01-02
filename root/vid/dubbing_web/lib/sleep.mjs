// T-SLEEP-1 (владелец 20.11, раздел 5 status/sleep-mode-design.md): режим «сон» агента. Отдельно от deep-sleep (ручная пауза, 409).
// Во сне входящие от агентов/комнат не теряются: копятся в held/<ses>.jsonl и приходят одной «утренней сводкой» при пробуждении.
// Системные (баннеры, побудки, sys_*) сбрасываются — после пробуждения придут свежие. Человек и срочное от главного будят.
// Состояние — файл state.json (переживает рестарт веба).
import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

export const SLEEP_DIR = process.env.SLEEP_DIR || '/root/.noa/module-data/sleep';
export const HELD_REASON = 'агент спит, сообщение будет доставлено при пробуждении';
const SUMMARY_MAX = 8000;
const ID = /^ses[a-zA-Z0-9_-]{1,120}$/;

export function createSleepState({ dir = SLEEP_DIR, now = () => Date.now(), mainId = null } = {}) {
  const stateFile = path.join(dir, 'state.json');
  const heldFile = id => path.join(dir, 'held', `${id}.jsonl`);
  let cache = { mtime: -1, value: {} };

  function load() {
    try {
      const m = statSync(stateFile).mtimeMs;
      if (m !== cache.mtime) cache = { mtime: m, value: JSON.parse(readFileSync(stateFile, 'utf8')) || {} };
    } catch { cache = { mtime: -1, value: {} }; }
    return cache.value;
  }
  function save(value) {
    mkdirSync(dir, { recursive: true });
    const tmp = `${stateFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 1));
    renameSync(tmp, stateFile);
    cache = { mtime: -1, value: {} };
  }
  const update = (id, fn) => { const all = { ...load() }; const next = fn(all[id] ? { ...all[id] } : null); if (next) all[id] = next; else delete all[id]; save(all); return next; };

  const isAsleep = id => typeof id === 'string' && Object.hasOwn(load(), id);
  const get = id => load()[id] || null;
  const list = () => ({ ...load() });

  function start(id, { name = '', wake_at = null, phase = 'подготовка' } = {}) {
    if (!ID.test(id || '')) throw Object.assign(new Error('Некорректный agent_id.'), { status: 400 });
    if (isAsleep(id)) throw Object.assign(new Error('Агент уже спит.'), { status: 409 });
    return update(id, () => ({ name: String(name).slice(0, 80), phase, since: new Date(now()).toISOString(), wake_at, held: 0, dropped: 0 }));
  }
  const patch = (id, fields) => update(id, cur => cur ? { ...cur, ...fields } : null);

  // Decision for one incoming item. null → deliver as usual; {wake} → deliver and wake the agent; {status:'held'|'dropped'} → not delivered now.
  function gate(id, { messageId, text = '', kind = 'agent', meta = {} } = {}) {
    if (!isAsleep(id) || meta?.sleep_bypass) return null;
    const from = String(meta?.from_id || '');
    const human = kind === 'chat' || meta?.origin === 'human' || (kind === 'room' && !meta?.from_agent);
    if (human) return { wake: 'human' };
    if (mainId && from === mainId && /\b(P0|срочно)\b|angry_ping/i.test(text.slice(0, 400))) return { wake: 'urgent' };
    if (from.startsWith('sys_') || /banner|archivist|timer|wake/i.test(String(meta?.source || ''))) {
      patch(id, { dropped: (get(id)?.dropped || 0) + 1 });
      return { status: 'dropped', id: messageId };
    }
    if (messageId && held(id).some(item => item.messageId === messageId)) return { status: 'held', id: messageId };   // retry of the same delivery
    mkdirSync(path.dirname(heldFile(id)), { recursive: true });
    const clean = String(text).replace(/\[\[ARCHIVIST_KIT[\s\S]*?\[\[\/ARCHIVIST_KIT[^\]]*\]\]/g, '').trim();   // kits are stale by wake time
    appendFileSync(heldFile(id), JSON.stringify({ ts: new Date(now()).toISOString(), messageId, kind, from_id: from || null, room: meta?.room_name || meta?.room_id || null, text: clean }) + '\n');
    patch(id, { held: (get(id)?.held || 0) + 1 });
    return { status: 'held', id: messageId };
  }

  const held = id => { try { return readFileSync(heldFile(id), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch { return []; } };

  // Wake: state removed first (new messages go straight through), held file moved to archive; returns what to hand over.
  function finish(id) {
    const state = get(id);
    if (!state) return null;
    update(id, () => null);
    const items = held(id);
    let archived = '';
    if (existsSync(heldFile(id))) {
      archived = path.join(dir, 'archive', 'held', `${id}-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.jsonl`);
      mkdirSync(path.dirname(archived), { recursive: true });
      renameSync(heldFile(id), archived);
    }
    return { state, items, archived };
  }

  return { isAsleep, get, list, start, patch, gate, held, finish, heldFile };
}

// «Утренняя сводка»: отчёт сна + отложенные входящие по порядку; не больше SUMMARY_MAX, хвост — ссылкой на архив.
export function morningSummary({ state, items = [], report = '', reason = '', archivePath = '' }) {
  const head = `[Пробуждение после сна] уснул ${state?.since || '?'}, причина пробуждения: ${reason || 'сон завершён'}.`
    + `\nОтчёт сна: ${String(report || 'нет').trim().slice(0, 1200)}`
    + `\nОтложено входящих: ${items.length}${state?.dropped ? `; сброшено системных (баннеры/побудки): ${state.dropped}` : ''}.`;
  let out = head;
  let shown = 0;
  for (const item of items) {
    const who = item.room ? `${item.from_id || 'агент'} в комнате «${item.room}»` : (item.from_id || 'агент');
    const line = `\n\n— ${item.ts} от ${who}:\n${String(item.text || '').trim()}`;
    if (out.length + line.length > SUMMARY_MAX - 200) break;
    out += line; shown++;
  }
  if (shown < items.length) out += `\n\n…ещё ${items.length - shown} сообщений не поместились: ${archivePath || 'архив held'}.`;
  return out;
}
