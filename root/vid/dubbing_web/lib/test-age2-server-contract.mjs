import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createModulesWeb } from './modules-web.mjs';
import { zipPack } from '/opt/noa/noa-engine/src/modules.js';
const { isAge2 } = await import(process.env.NOA_AGE2_MODULE || '/opt/noa/noa-engine/src/age2.js');

const mk = (method, url, headers = {}, raw) => Object.assign(raw ? Readable.from([raw]) : Readable.from([]), { method, url, headers });
const call = async (handler, method, url, data, contentType = 'application/json', raw) => {
  let code, out, headers, buffer;
  const res = { writeHead: (status, h) => { code = status; headers = h; }, end: body => { buffer = body; } };
  const handled = await handler(mk(method, url, { 'content-type': contentType }, raw), res, new URL(url, 'http://x').pathname, { send: (_r, status, value) => { code = status; out = value; }, body: async () => data });
  return { handled, code, out, headers, buffer: Buffer.from(buffer ?? '') };
};

test('AGE2 server contract: reusable remains available, one-time locks locally, import is offline', async () => {
  const sourceHome = fs.mkdtempSync(path.join(os.tmpdir(), 'age2-source-'));
  const targetHome = fs.mkdtempSync(path.join(os.tmpdir(), 'age2-target-'));
  const source = createModulesWeb({ home: sourceHome, instanceId: 'test-source' });
  const legacy = zipPack({ 'module.json': JSON.stringify({ id: 'sunset', name: 'Demo', version: '1.0.0', kind: 'theme', permissions: [] }), 'x.txt': 'hello' });
  assert.equal((await call(source, 'POST', '/api/modules/install', null, 'application/octet-stream', legacy)).code, 200);

  let module = (await call(source, 'GET', '/api/modules')).out.modules.find(x => x.id === 'sunset');
  assert.deepEqual({ canExport: module.canExport, export: module.export }, { canExport: true, export: { status: 'available', policy: 'reusable', deliveryMode: 'universal', exportedAt: null } });
  assert.equal(JSON.stringify(module).match(/exportId|moduleDigest|keyId|recovery/), null);
  assert.equal((await call(source, 'GET', '/api/modules/sunset/export?policy=bad')).code, 400);

  const reusable = await call(source, 'GET', '/api/modules/sunset/export?policy=reusable');
  assert.equal(reusable.code, 200); assert.equal(isAge2(reusable.buffer), true);
  assert.equal(reusable.buffer.readUInt16BE(10), 2, 'reusable must use universal signed-only profile');
  module = (await call(source, 'GET', '/api/modules')).out.modules.find(x => x.id === 'sunset');
  assert.equal(module.canExport, true); assert.equal(module.export.status, 'available');

  const target = createModulesWeb({ home: targetHome, instanceId: 'test-target' });
  const installed = await call(target, 'POST', '/api/modules/install', null, 'application/octet-stream', reusable.buffer);
  assert.equal(installed.code, 200); assert.equal(installed.out.transport, 'AGE2'); assert.equal(installed.out.deliveryMode, 'universal'); assert.equal(installed.out.id, 'sunset');

  const once = await call(source, 'GET', '/api/modules/sunset/export?policy=one-time');
  assert.equal(once.code, 200); assert.equal(isAge2(once.buffer), true);
  assert.equal(once.buffer.readUInt16BE(10), 3, 'one-time must use target-bound encrypted profile');
  module = (await call(source, 'GET', '/api/modules')).out.modules.find(x => x.id === 'sunset');
  assert.equal(module.canExport, false); assert.equal(module.export.status, 'exported'); assert.equal(module.export.policy, 'one-time'); assert.equal(module.export.deliveryMode, 'target-bound');
  const repeat = await call(source, 'GET', '/api/modules/sunset/export?policy=reusable');
  assert.equal(repeat.code, 409); assert.equal(repeat.out.error, 'Экспорт уже был выполнен как одноразовый');
  assert.equal(repeat.out.canExport, false); assert.equal(repeat.out.export.status, 'exported');
});
