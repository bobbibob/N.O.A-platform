// Клиент MCP (stdio, JSON-RPC 2.0 по строкам): initialize → tools/list → tools/call.
// Инструменты сервера регистрируются в ToolRegistry как mcp__<server>__<tool>.
import { spawn } from 'node:child_process';

export class McpClient {
  #p; #id = 0; #pending = new Map(); #buf = '';
  constructor({ command, args = [], env = {}, cwd, timeoutMs = 30000 }) { Object.assign(this, { command, args, env, cwd, timeoutMs }); }
  async start() {
    this.#p = spawn(this.command, this.args, { cwd: this.cwd, env: { ...process.env, ...this.env }, stdio: ['pipe', 'pipe', 'ignore'] });
    this.#p.stdout.setEncoding('utf8');
    this.#p.stdout.on('data', d => {
      this.#buf += d; let i;
      while ((i = this.#buf.indexOf('\n')) >= 0) {
        const line = this.#buf.slice(0, i).trim(); this.#buf = this.#buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        const w = this.#pending.get(m.id); if (!w) continue; this.#pending.delete(m.id);
        m.error ? w.reject(new Error(m.error.message ?? 'mcp error')) : w.resolve(m.result);
      }
    });
    this.#p.on('exit', () => { for (const w of this.#pending.values()) w.reject(new Error('mcp server exited')); this.#pending.clear(); });
    await this.#req('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'noa-engine', version: '0.1' } });
    this.#send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return this;
  }
  #send(o) { this.#p.stdin.write(JSON.stringify(o) + '\n'); }
  #req(method, params) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.#pending.delete(id); reject(new Error(`mcp timeout: ${method}`)); }, this.timeoutMs); t.unref?.();
      this.#pending.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
      this.#send({ jsonrpc: '2.0', id, method, params });
    });
  }
  async listTools() { return (await this.#req('tools/list', {})).tools ?? []; }
  async callTool(name, args) {
    const r = await this.#req('tools/call', { name, arguments: args ?? {} });
    const text = (r.content ?? []).map(c => c.type === 'text' ? c.text : `[${c.type}]`).join('\n');
    if (r.isError) throw new Error(text || 'mcp tool error');
    return text;
  }
  stop() { this.#p?.kill(); }
}

// Подключает сервер и добавляет его инструменты в реестр. Возвращает клиент (для stop()).
export async function addMcpServer(registry, name, cfg) {
  const client = await new McpClient(cfg).start();
  for (const t of await client.listTools()) {
    registry.add({ name: `mcp__${name}__${t.name}`, description: t.description ?? '', schema: t.inputSchema ?? { type: 'object', properties: {} },
      run: input => client.callTool(t.name, input) });
  }
  return client;
}
