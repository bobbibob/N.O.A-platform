import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createPhoneBrowserBridge } from './phone-browser-bridge.mjs';

test('привязка по адресу, запрет чужих команд и ответ только на выданную задачу', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'phone-bridge-'));
  const file = path.join(dir, 'credentials.json');
  await writeFile(file, JSON.stringify({ adminToken: 'a'.repeat(64), phoneToken: null }), { mode: 0o600 });
  const bridge = createPhoneBrowserBridge({ file });
  const server = http.createServer(async (req, res) => { try { await bridge.handle(req, res, new URL(req.url, 'http://localhost').pathname); } catch (e) { res.writeHead(500); res.end(e.message); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/phone-browser/`;
  const call = async (route, token, body) => {
    const response = await fetch(base + route, { method: body ? 'POST' : 'GET', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  };
  try {
    assert.equal((await call('status')).status, 401);
    const paired = await call('connect', null, {});
    assert.equal(paired.status, 200);
    assert.match(paired.data.token, /^[a-f0-9]{64}$/);
    assert.equal((await call('poll', paired.data.token)).status, 200);
    const command = call('command', 'a'.repeat(64), { action: 'read', value: '' });
    let task;
    for (let tries = 0; tries < 20; tries++) {
      task = await call('poll', paired.data.token);
      if (task.data.task) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(task.data.task.action, 'read');
    assert.equal((await call('command', 'a'.repeat(64), { action: 'read', value: '' })).status, 409);
    assert.equal((await call('poll', paired.data.token)).data.task, null);
    assert.equal((await call('result', paired.data.token, { id: 'invalid', ok: true })).status, 409);
    assert.equal((await call('result', paired.data.token, { id: task.data.task.id, ok: true, text: 'ok' })).status, 200);
    assert.deepEqual(await command, { status: 200, data: { ok: true, text: 'ok', url: '' } });
    assert.equal((await call('result', paired.data.token, { id: task.data.task.id })).status, 409);
    assert.equal((await call('command', 'a'.repeat(64), { action: 'navigate', value: 'https://192.168.1.1/' })).status, 400);
    assert.equal((await call('command', 'a'.repeat(64), { action: 'delete', value: '' })).status, 400);
    assert.equal((await call('command', 'a'.repeat(64), { action: 'click', value: '' })).status, 400);
    assert.equal((await call('command', 'a'.repeat(64), { action: 'fill', value: 'input', text: 'x'.repeat(8001) })).status, 400);
    assert.equal((await call('command', 'a'.repeat(64), { action: 'fill', value: 'input' })).status, 400);
    assert.equal((await call('status', 'a'.repeat(64))).data.connected, true);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).phoneToken, paired.data.token);
    const replaced = await call('connect', null, { replace: true });
    assert.equal(replaced.status, 200);
    assert.notEqual(replaced.data.token, paired.data.token);
    assert.equal((await call('poll', paired.data.token)).status, 401);
    const ordinaryReconnect = await call('connect', null, { replace: false });
    assert.equal(ordinaryReconnect.status, 200);
    assert.equal((await call('poll', replaced.data.token)).status, 401);
    assert.equal((await call('poll', ordinaryReconnect.data.token)).status, 200);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); }
});
