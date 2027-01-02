// Провайдер «внешний цикл»: официальный `claude -p` ведёт свой цикл и инструменты сам.
// Адаптер переводит stream-json в события движка (для трассы/UI). claude не подменяем и не меняем.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createInterface } from 'node:readline';

// Чистая функция разбора одной строки stream-json → массив событий движка.
export function parseLine(line) {
  let m; try { m = JSON.parse(line); } catch { return []; }
  const out = [];
  if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta')
    out.push({ type: 'text', text: m.event.delta.text });
  else if (m.type === 'assistant') {
    for (const b of m.message?.content ?? []) if (b.type === 'tool_use') out.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input, external: true });
  }
  else if (m.type === 'result') {
    const u = m.usage ?? {};
    out.push({ type: 'usage', inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, costUsd: m.total_cost_usd });
    out.push({ type: 'stop', reason: m.is_error ? 'error' : 'end_turn', error: m.is_error ? String(m.result ?? 'error') : undefined });
  }
  return out;
}

export function claudeCliProvider({ bin = 'claude', env = {}, cwd, extraArgs = [], maxTurns = 60 } = {}) {
  return {
    name: 'claude-cli',
    external: true,
    async *stream({ messages, system, model, signal }) {
      const last = messages.at(-1);
      const prompt = typeof last.content === 'string' ? last.content : last.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
      const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--max-turns', String(maxTurns), ...(model ? ['--model', model] : []), ...(system ? ['--append-system-prompt', system] : []), ...extraArgs];
      const exe = process.env.NOA_CLAUDE_BIN ?? (bin === 'claude' && fs.existsSync(os.homedir() + '/.local/bin/claude') && !(process.env.PATH ?? '').includes('.local/bin') ? os.homedir() + '/.local/bin/claude' : bin);
      const child = spawn(exe, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
      let spawnErr = null; child.on('error', e => { spawnErr = e; }); child.stdin.on('error', () => {});
      signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
      child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
      const rl = createInterface({ input: child.stdout });
      for await (const line of rl) for (const ev of parseLine(line)) yield ev;
      if (spawnErr) yield { type: 'error', error: `не удалось запустить ${exe}: ${spawnErr.message} (задайте NOA_CLAUDE_BIN)` };
    },
  };
}
