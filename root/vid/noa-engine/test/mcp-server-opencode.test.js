import test from 'node:test'; import assert from 'node:assert/strict';
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseLine } from '../src/providers/opencode-cli.js';

test('noa --serve-mcp отдаёт инструменты NOA и вызывает их (память, комнаты)', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'noa-mcp-'));
  const c = spawn(process.execPath, ['bin/noa.js', '--serve-mcp', '--id', 't', '--root', home], { env: { ...process.env, NOA_HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] });
  const rl = createInterface({ input: c.stdout }), pending = new Map(); let n = 0;
  rl.on('line', l => { const m = JSON.parse(l); pending.get(m.id)?.(m); });
  const rpc = (method, params) => new Promise(r => { const id = ++n; pending.set(id, r); c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  try {
    assert.equal((await rpc('initialize', {})).result.serverInfo.name, 'noa');
    const names = (await rpc('tools/list')).result.tools.map(t => t.name);
    for (const x of ['room_post', 'room_read', 'mail_send', 'angry_ping', 'read', 'memory_save', 'skill_use']) assert.ok(names.includes(x), x);
    await rpc('tools/call', { name: 'room_post', arguments: { room: 'r1', text: 'привет' } });
    const r = await rpc('tools/call', { name: 'room_read', arguments: { room: 'r1' } });
    assert.match(r.result.content[0].text, /привет/);
    assert.equal((await rpc('tools/call', { name: 'nope', arguments: {} })).result.isError, true);
  } finally { c.kill(); }
});

test('opencode-cli: разбор событий json-потока', () => {
  assert.deepEqual(parseLine('{"type":"text","part":{"text":"ок"}}'), [{ type: 'text', text: 'ок' }]);
  assert.equal(parseLine('{"type":"tool_use","part":{"callID":"1","tool":"noa_room_post","state":{"input":{"a":1}}}}')[0].name, 'noa_room_post');
  assert.equal(parseLine('{"type":"error","error":{"message":"лимит"}}')[0].error, 'лимит');
  assert.deepEqual(parseLine('мусор'), []);
});
