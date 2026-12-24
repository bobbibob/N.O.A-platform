import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ToolRegistry } from '../src/tools.js';
import { addMcpServer } from '../src/mcp.js';

const srv = fileURLToPath(new URL('./fixtures/mcp-echo.js', import.meta.url));
test('MCP: инструменты сервера регистрируются и вызываются', async () => {
  const reg = new ToolRegistry(); const c = await addMcpServer(reg, 'echo', { command: process.execPath, args: [srv] });
  try {
    assert.deepEqual(reg.list().map(t => t.name), ['mcp__echo__echo', 'mcp__echo__boom']);
    assert.equal(await reg.get('mcp__echo__echo').run({ text: 'hi' }), 'echo:hi');
    await assert.rejects(reg.get('mcp__echo__boom').run({}), /fail/);
  } finally { c.stop(); }
});
test('MCP: падение сервера — ошибка, не зависание', async () => {
  await assert.rejects(addMcpServer(new ToolRegistry(), 'x', { command: process.execPath, args: ['-e', 'process.exit(1)'], timeoutMs: 3000 }), /exited|timeout|EPIPE/);
});
