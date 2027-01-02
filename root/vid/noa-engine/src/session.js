import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// Сессии: JSONL-файл на сессию в ~/.noa/sessions (или dir). Строка = одно сообщение history.
export const sessionsDir = (dir) => dir ?? path.join(process.env.NOA_HOME ?? path.join(os.homedir(), ".noa"), "sessions");

export class SessionStore {
  constructor(dir = sessionsDir()) { this.dir = dir; fs.mkdirSync(dir, { recursive: true }); }
  file(id) { return path.join(this.dir, `${id}.jsonl`); }
  create() { return 's-' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'); }
  append(id, msgs) { if (msgs.length) fs.appendFileSync(this.file(id), msgs.map(m => JSON.stringify(m)).join('\n') + '\n'); }
  // Перезапись целиком (после компактизации); прежний файл сохраняется как .bak для отката.
  replace(id, msgs) {
    const f = this.file(id);
    if (fs.existsSync(f)) fs.copyFileSync(f, f + '.bak-' + Date.now());
    fs.writeFileSync(f, msgs.map(m => JSON.stringify(m)).join('\n') + '\n');
  }
  load(id) {
    try { return fs.readFileSync(this.file(id), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }
  list() {
    return fs.readdirSync(this.dir).filter(f => f.endsWith('.jsonl')).map(f => {
      const st = fs.statSync(path.join(this.dir, f));
      return { id: f.slice(0, -6), mtime: st.mtimeMs, size: st.size };
    }).sort((a, b) => b.mtime - a.mtime);
  }
  last() { return this.list()[0]?.id; }
}

// Грубая оценка токенов: ~4 символа на токен.
export const estimateTokens = (msgs) => Math.ceil(JSON.stringify(msgs).length / 4);

// Большие результаты инструментов уходят в файлы, в контексте остаётся голова и ссылка.
export function offloadBig(msgs, dir, limit = 4000) {
  fs.mkdirSync(dir, { recursive: true });
  return msgs.map(m => {
    if (m.role !== 'user' || !Array.isArray(m.content)) return m;
    return { ...m, content: m.content.map(b => {
      if (b.type !== 'tool_result' || typeof b.output !== 'string' || b.output.length <= limit || b.offloaded) return b;
      const f = path.join(dir, `${b.id}.txt`); fs.writeFileSync(f, b.output);
      return { ...b, offloaded: true, output: `${b.output.slice(0, 1000)}\n…[${b.output.length} симв., полный вывод: ${f}]` };
    }) };
  });
}

// Компактизация: при превышении порога старая часть заменяется сводкой (summarize(msgs)->string), хвост из keep сообщений сохраняется.
// Граница не должна разрывать пару tool_call/tool_result: хвост начинается с user-сообщения без tool_result.
export async function compact(msgs, { summarize, threshold = 100_000, keep = 6 } = {}) {
  if (estimateTokens(msgs) <= threshold || msgs.length <= keep + 1) return { msgs, compacted: false };
  let cut = msgs.length - keep;
  const isToolRes = m => m.role === 'user' && Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result');
  while (cut > 1 && (isToolRes(msgs[cut]) || msgs[cut].role !== 'user')) cut--;
  if (cut <= 0) return { msgs, compacted: false };
  const summary = await summarize(msgs.slice(0, cut));
  const head = { role: 'user', content: `[Сводка предыдущего контекста]\n${summary}` };
  return { msgs: [head, ...msgs.slice(cut)], compacted: true, dropped: cut };
}

// Сводка через провайдер: отдельный запрос без инструментов.
export function providerSummarizer(provider, model) {
  return async (old) => {
    const prompt = 'Сожми диалог в сводку: цель, принятые решения, изменённые файлы, открытые задачи, важные факты. Кратко, по пунктам.\n\n' +
      old.map(m => `${m.role}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n').slice(-60_000);
    let out = '';
    for await (const ev of provider.stream({ system: '', messages: [{ role: 'user', content: prompt }], tools: [], model })) if (ev.type === 'text') out += ev.text;
    return out.trim() || '(пусто)';
  };
}

// Память: AGENTS.md вверх от cwd + ~/.noa/memory.md → системный промпт.
export function loadMemory(cwd, home = path.join(os.homedir(), '.noa')) {
  const parts = []; const seen = new Set();
  for (let d = path.resolve(cwd); !seen.has(d); d = path.dirname(d)) {
    seen.add(d);
    const f = path.join(d, 'AGENTS.md');
    if (fs.existsSync(f)) parts.unshift(`# ${f}\n${fs.readFileSync(f, 'utf8')}`);
  }
  const mem = path.join(home, 'memory.md');
  if (fs.existsSync(mem)) parts.push(`# Память\n${fs.readFileSync(mem, 'utf8')}`);
  return parts.join('\n\n');
}
export function remember(note, home = path.join(os.homedir(), '.noa')) {
  fs.mkdirSync(home, { recursive: true });
  fs.appendFileSync(path.join(home, 'memory.md'), `- ${new Date().toISOString().slice(0, 10)} ${note}\n`);
}
