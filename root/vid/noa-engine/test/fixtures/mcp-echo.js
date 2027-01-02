// Минимальный MCP-сервер для тестов: инструмент echo.
import readline from 'node:readline';
const send = o => process.stdout.write(JSON.stringify(o) + '\n');
readline.createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l); if (m.id === undefined) return;
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } } });
  else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }, { name: 'boom', inputSchema: { type: 'object' } }] } });
  else if (m.method === 'tools/call') m.params.name === 'boom'
    ? send({ jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: 'fail' }] } })
    : send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'echo:' + m.params.arguments.text }] } });
  else send({ jsonrpc: '2.0', id: m.id, error: { message: 'unknown' } });
});
