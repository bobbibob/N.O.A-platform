import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path';
import { createModules } from '../../src/platform/modules.mjs'; import { buildAge, inspectAge } from '../../src/platform/age.mjs';
import { newSigningKey } from '../../src/platform/updates.mjs';
const key = newSigningKey(); const fpr = inspectAge(buildAge({ manifest: { kind: 'module', id: 'xx', version: '1.0.0', title: 'x' }, files: [], key })).signature.signer;
const pkg = (extra = {}, code = "export default api => api.route('GET','/hi/:n',async({res,params})=>res.writeHead(200).end('hi '+params.n))") => buildAge({ key, manifest: { kind: 'module', id: 'demo', version: '1.0.0', title: 'Демо', server: 'server/index.mjs', ui: { tab: { id: 'demo', label: 'Демо' }, script: 'ui/p.js' }, ...extra }, files: [{ name: 'server/index.mjs', data: code }, { name: 'ui/p.js', data: 'console.log(1)' }] });
const mkRes = () => { const r = { code: 0, body: '', headersSent: false, writeHead(c) { r.code = c; r.headersSent = true; return r; }, end(b) { r.body = String(b ?? ''); return r; } }; return r; };
test('install, route, static, hide server code, disable, remove, rollback on bad code', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mod-')); const M = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M.init();
  await M.install(pkg()); assert.equal(M.ui()[0].script, '/modules/demo/ui/p.js');
  let res = mkRes(); assert.equal(await M.handle({ method: 'GET' }, res, new URL('http://x/api/modules/demo/hi/Bob')), true); assert.equal(res.body, 'hi Bob');
  res = mkRes(); await M.handle({ method: 'GET' }, res, new URL('http://x/modules/demo/ui/p.js')); assert.equal(res.body, 'console.log(1)');
  res = mkRes(); await M.handle({ method: 'GET' }, res, new URL('http://x/modules/demo/server/index.mjs')); assert.equal(res.code, 404);
  await M.setEnabled('demo', false); assert.equal(await M.handle({ method: 'GET' }, mkRes(), new URL('http://x/api/modules/demo/hi/a')), false);
  await M.setEnabled('demo', true);
  await assert.rejects(M.install(pkg({ version: '1.1.0' }, 'throw new Error("boom")')), /не запустился/);
  assert.equal(M.list()[0].version, '1.0.0'); assert.equal(M.list()[0].running, true);
  const M2 = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M2.init(); assert.equal(M2.list()[0].running, true);
  await M.remove('demo'); assert.equal(M.list().length, 0);
});
test('untrusted server module refused; broken handler isolated', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mod-')); const M = createModules({ dataDir: dir, trusted: () => new Set() }); await M.init();
  await assert.rejects(M.install(pkg()), /доверенным/);
  const M2 = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M2.init();
  await M2.install(pkg({}, "export default api => api.route('GET','/b',async()=>{throw new Error('x')})"));
  const res = mkRes(); await M2.handle({ method: 'GET' }, res, new URL('http://x/api/modules/demo/b')); assert.equal(res.code, 500);
});

test('foreign-network module: untrusted until key is trusted explicitly', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mod-')); const M = createModules({ dataDir: dir }); await M.init();
  const pv = M.preview(pkg()); assert.equal(pv.needsTrust, true); await assert.rejects(M.install(pkg()), /доверенным/);
  await M.trust(pv.signature.signer, 'Техник VPS1'); await M.install(pkg()); assert.equal(M.list()[0].trusted, true);
  const M2 = createModules({ dataDir: dir }); await M2.init(); assert.equal(M2.list()[0].running, true);
});
test('module settings: schema, validation, secret masking, persistence, onSettings', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mod-')); const M = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M.init();
  const settings = [{ key: 'name', type: 'text', default: 'a' }, { key: 'n', type: 'number', min: 1, max: 5, default: 2 }, { key: 'tok', type: 'secret' }, { key: 'on', type: 'bool' }];
  await M.install(pkg({ settings }, "export default api => { globalThis.__seen = []; api.onSettings(s => globalThis.__seen.push(s.name)); api.route('GET','/s',async({res})=>res.writeHead(200).end(JSON.stringify(api.settings()))) }"));
  assert.equal(M.list()[0].settingsSchema.length, 4);
  await assert.rejects(M.setSettings('demo', { n: 9 }), /неверное число/);
  await M.setSettings('demo', { name: 'z', n: 3, tok: 'sekret', on: true });
  assert.equal(M.list()[0].settings.tok, '********'); assert.ok(!JSON.stringify(M.list()).includes('sekret'));
  await M.setSettings('demo', { tok: '********' });
  const res = mkRes(); await M.handle({ method: 'GET' }, res, new URL('http://x/api/modules/demo/s')); assert.equal(JSON.parse(res.body).tok, 'sekret'); assert.equal(JSON.parse(res.body).name, 'z');
  assert.deepEqual(globalThis.__seen, ['z', 'z']);
  const M2 = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M2.init(); assert.equal(M2.list()[0].settings.n, 3);
});
