// MCP-сервер (stdio, JSON-RPC по строкам): отдаёт инструменты реестра NOA внешним циклам (opencode, любой MCP-клиент).
import { createInterface } from 'node:readline';
export function mcpServe(tools, { input = process.stdin, output = process.stdout, ctx = {}, name = 'noa' } = {}) {
  const send = m => output.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const text = r => typeof r === 'string' ? r : JSON.stringify(r);
  const handle = async m => {
    const { id, method, params } = m;
    if (id === undefined) return; // notification
    try {
      if (method === 'initialize') return send({ id, result: { protocolVersion: params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name, version: '1' } } });
      if (method === 'ping') return send({ id, result: {} });
      if (method === 'tools/list') return send({ id, result: { tools: tools.list().map(t => ({ name: t.name, description: t.description ?? '', inputSchema: t.schema ?? { type: 'object', properties: {} } })) } });
      if (method === 'tools/call') {
        const t = tools.get(params?.name);
        if (!t) return send({ id, result: { isError: true, content: [{ type: 'text', text: 'неизвестный инструмент ' + params?.name }] } });
        try { return send({ id, result: { content: [{ type: 'text', text: text(await t.run(params.arguments ?? {}, ctx)) }] } }); }
        catch (e) { return send({ id, result: { isError: true, content: [{ type: 'text', text: String(e.message ?? e) }] } }); }
      }
      send({ id, error: { code: -32601, message: 'method not found: ' + method } });
    } catch (e) { send({ id, error: { code: -32603, message: String(e.message ?? e) } }); }
  };
  const rl = createInterface({ input });
  rl.on('line', l => { let m; try { m = JSON.parse(l); } catch { return; } handle(m); });
  return new Promise(res => rl.on('close', res));
}
