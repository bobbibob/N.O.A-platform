// Трасса: каждое событие цикла — строка JSONL; replay воспроизводит события как провайдер (для регрессионных тестов без модели).
import fs from 'node:fs';
import path from 'node:path';

export function createTrace(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { file, record(ev) { const { messages, ...rest } = ev; fs.appendFileSync(file, JSON.stringify({ ts: Date.now(), ...rest }) + '\n'); } };
}
export const readTrace = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

// replayProvider: отдаёт записанные text/tool_call/usage по ходам (ход заканчивается на done или после tool_result-пачки).
export function replayProvider(events) {
  const turns = []; let cur = [];
  for (const e of events) {
    if (e.type === 'text' || e.type === 'tool_call' || e.type === 'usage') cur.push(e);
    else if (e.type === 'tool_result' && cur.length) { turns.push(cur); cur = []; }
    else if (e.type === 'done') { turns.push(cur); cur = []; }
  }
  if (cur.length) turns.push(cur);
  let i = 0;
  return { name: 'replay', async *stream() { for (const e of turns[i++] ?? []) yield e; yield { type: 'stop', reason: 'end_turn' }; } };
}
