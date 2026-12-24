// Провайдер «внешний цикл» на free-моделях OpenCode: free-тариф работает только изнутри OpenCode, поэтому цикл ведёт `opencode run`,
// а ВСЕ инструменты NOA (почта, комнаты, память, навыки, cron, чувства, баннер…) подключаются к нему как MCP-сервер `noa`.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Разбор одной строки `opencode run --format json` → события движка (терпимо к вариациям схемы).
export function parseLine(line) {
  let m; try { m = JSON.parse(line); } catch { return []; }
  const p = m.part ?? {};
  if (m.type === 'text' && (p.text ?? m.text)) return [{ type: 'text', text: p.text ?? m.text }];
  if (m.type === 'tool_use') return [{ type: 'tool_call', id: p.callID ?? p.id, name: p.tool ?? m.tool, input: p.state?.input ?? {}, external: true }];
  if (m.type === 'step_finish') { const t = p.tokens ?? {}; return [{ type: 'usage', inputTokens: t.input ?? 0, outputTokens: t.output ?? 0, costUsd: p.cost ?? 0 }]; }
  if (m.type === 'error') return [{ type: 'error', error: m.error?.message ?? m.error?.data?.message ?? JSON.stringify(m.error ?? m).slice(0, 300) }];
  return [];
}

// mcp: { command: [..], environment: {..} } — как поднять инструменты NOA; model: «deepseek-v4.1-flash-free» или «opencode/…».
export function opencodeCliProvider({ bin = 'opencode', cwd, mcp, env = {} } = {}) {
  return {
    name: 'opencode-cli', external: true,
    async *stream({ messages, system, model, signal }) {
      const last = messages.at(-1);
      let prompt = typeof last.content === 'string' ? last.content : last.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
      if (system) prompt = system + '\n\n' + prompt;
      const cfg = { mcp: mcp ? { noa: { type: 'local', command: mcp.command, environment: mcp.environment ?? {}, enabled: true } } : {} };
      const m = model ? (model.includes('/') ? model : 'opencode/' + model) : undefined;
      const args = ['run', '--standalone', '--format', 'json', '--auto', ...(m ? ['-m', m] : []), prompt];
      const child = spawn(process.env.NOA_OPENCODE_BIN ?? bin, args, { cwd, env: { ...process.env, ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg) }, stdio: ['ignore', 'pipe', 'inherit'] });
      let spawnErr = null, failed = false; child.on('error', e => { spawnErr = e; });
      signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
      for await (const line of createInterface({ input: child.stdout })) for (const ev of parseLine(line)) { if (ev.type === 'error') failed = true; yield ev; }
      if (spawnErr) { yield { type: 'error', error: 'не удалось запустить opencode: ' + spawnErr.message }; failed = true; }
      yield { type: 'stop', reason: failed ? 'error' : 'end_turn' };
    },
  };
}
