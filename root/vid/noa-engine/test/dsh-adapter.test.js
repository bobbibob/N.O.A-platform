import test from 'node:test'; import assert from 'node:assert/strict';
import { validateManifest, loadPlugin } from '../src/plugins/dsh-adapter.js';
const ok = { name: 'demo-plug', version: '1.0.0', license: 'MIT', capabilities: ['fs.read'] };
test('валидный manifest', () => assert.equal(validateManifest(ok).ok, true));
test('install-скрипты и неизвестные права отклоняются', () => {
  assert.equal(validateManifest({ ...ok, scripts: { postinstall: 'x' } }).ok, false);
  assert.equal(validateManifest({ ...ok, capabilities: ['root'] }).ok, false);
  assert.equal(validateManifest({ ...ok, license: '' }).ok, false);
});
test('без выданных прав — отказ; с правами — инструменты с префиксом', () => {
  const impl = { tools: [{ name: 'ls', readOnly: true, run() {} }] };
  assert.throws(() => loadPlugin(ok, impl, { grant: [] }), /не выданы/);
  const p = loadPlugin(ok, impl, { grant: ['fs.read'] });
  assert.equal(p.tools[0].name, 'demo_plug__ls'); assert.equal(p.tools[0].readOnly, true);
  assert.equal(loadPlugin({ ...ok, capabilities: ['fs.read', 'net'] }, impl, { grant: ['fs.read', 'net'] }).tools[0].readOnly, false);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadRegistry } from '../src/plugins/dsh-adapter.js';
test('реестр: грузит только код с совпавшим sha256', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-')), code = 'export default { tools: [{ name: "hi", description: "x", schema: {type:"object",properties:{}}, async run(){ return "hi"; } }] };';
  fs.writeFileSync(path.join(d, 'p.mjs'), code);
  const manifest = { name: 'demo-plugin', version: '1.0.0', license: 'MIT', capabilities: [] }, sha = crypto.createHash('sha256').update(code).digest('hex');
  fs.writeFileSync(path.join(d, 'reg.json'), JSON.stringify([{ manifest, entry: 'p.mjs', sha256: sha }, { manifest: { ...manifest, name: 'bad-plugin' }, entry: 'p.mjs', sha256: 'dead' }]));
  const logs = [], r = await loadRegistry(path.join(d, 'reg.json'), { baseDir: d, log: m => logs.push(m) });
  assert.equal(r.length, 1); assert.equal(r[0].tools[0].name, 'demo_plugin__hi'); assert.match(logs[0], /bad-plugin.*sha256/);
});
