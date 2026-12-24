import test from 'node:test'; import assert from 'node:assert/strict';
import http from 'node:http'; import fs from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path';
import { createModules, CORE_API } from '../../src/platform/modules.mjs'; import { buildAge, inspectAge } from '../../src/platform/age.mjs';
import { newSigningKey } from '../../src/platform/updates.mjs';
const key = newSigningKey(); const fpr = inspectAge(buildAge({ manifest: { kind: 'module', id: 'xx', version: '1.0.0', title: 'x' }, files: [], key })).signature.signer;
const pkg = (code, extra = {}, files = []) => buildAge({ key, manifest: { kind: 'module', id: 'sal', version: '1.0.0', title: 'S', requires: { core: 2 }, server: 'server/index.mjs', ...extra }, files: [{ name: 'server/index.mjs', data: code }, ...files] });
// «ядро»: эхо пути + редирект + cookie с Path=/ ; /api/x и /files/x доступны ядру напрямую.
const core = async (req, res) => {
  if (req.url === '/redir') { res.writeHead(302, { Location: '/login', 'Set-Cookie': 'sid=1; Path=/; HttpOnly' }); return res.end(); }
  if (req.url === '/redir2') { res.setHeader('Location', '/x'); res.setHeader('Set-Cookie', ['a=1; Path=/', 'b=2']); res.writeHead(302); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/plain' }); res.end('core:' + req.url);
};
async function boot(code, extra, files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'modv2-')); const M = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M.init(); await M.install(pkg(code, extra, files));
  const srv = http.createServer(async (q, r) => { if (await M.intercept(q, r, core)) return; await core(q, r); }); await new Promise(r => srv.listen(0, r));
  const get = (p, o = {}) => new Promise((ok, no) => http.request({ port: srv.address().port, path: p, method: o.method || 'GET', agent: false, headers: o.headers }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => ok({ code: r.statusCode, headers: r.headers, body: b })); }).on('error', no).end());
  return { M, srv, get, dir };
}
test('CORE_API is 2; v1 module (requires.core 1) works, but cannot use v2 API', async () => {
  assert.equal(CORE_API, 2);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'modv2-')); const M = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M.init();
  await assert.rejects(M.install(pkg("export default api => api.use(()=>true)", { requires: { core: 1 } })), /requires\.core: 2/);
  await M.install(pkg("export default api => api.route('GET','/a',async({res})=>res.writeHead(200).end('ok'))", { requires: { core: 1 } })); assert.equal(M.list()[0].running, true);
});
test('v2 module refused by a v1 core', async () => { /* requires.core 3 > 2 */
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'modv2-')); const M = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M.init();
  await assert.rejects(M.install(pkg("export default api=>{}", { requires: { core: 3 } })), /версия ядра/);
});
test('middleware: intercepts only matching, passes rest, fail-closed on error', async () => {
  const t = await boot("export default api => { api.use(async (req,res)=>{ if(req.url==='/api/lock/status'){res.writeHead(200).end('locked');return true;} if(req.url==='/boom') throw new Error('x'); }, {paths:['/api/lock','/boom']}); }");
  assert.equal((await t.get('/api/lock/status')).body, 'locked'); assert.equal((await t.get('/hello')).body, 'core:/hello');
  const b = await t.get('/boom'); assert.equal(b.code, 500); assert.ok(!b.body.includes('core:')); t.srv.close();
});
test('middleware failOpen is opt-in', async () => {
  const t = await boot("export default api => api.use(async()=>{throw new Error('x')},{failOpen:true})"); assert.equal((await t.get('/z')).body, 'core:/z'); t.srv.close();
});
test('mount: static, core proxy with stripped prefix, deny /api /files, Location/Set-Cookie rewrite, headers, 308', async () => {
  const t = await boot("export default api => api.mount('/sal/',{staticDir:'public',headers:{'Content-Security-Policy':\"default-src 'self'\",'Service-Worker-Allowed':'/sal/'}})", {}, [{ name: 'public/index.html', data: '<h1>sal</h1>' }, { name: 'public/app.js', data: 'x' }]);
  let r = await t.get('/sal/'); assert.equal(r.body, '<h1>sal</h1>'); assert.equal(r.headers['content-security-policy'], "default-src 'self'"); assert.equal(r.headers['service-worker-allowed'], '/sal/');
  assert.equal((await t.get('/sal/app.js')).body, 'x');
  assert.equal((await t.get('/sal/other')).body, 'core:/other');
  for (const p of ['/sal/api/x', '/sal/attachments/a', '/sal/files/a', '/sal/modules/z', '/sal/api']) assert.equal((await t.get(p)).code, 404, p);
  assert.equal((await t.get('/sal/%2e%2e%2fmodule.json')).code, 400);
  r = await t.get('/sal/redir'); assert.equal(r.headers.location, '/sal/login'); assert.match(r.headers['set-cookie'][0], /Path=\/sal\//);
  r = await t.get('/sal/redir2'); assert.equal(r.headers.location, '/sal/x'); assert.match(r.headers['set-cookie'][0], /Path=\/sal\//); assert.equal(r.headers['set-cookie'][1], 'b=2');
  r = await t.get('/sal'); assert.equal(r.code, 308); assert.equal(r.headers.location, '/sal/');
  assert.equal((await t.get('/redir')).headers.location, '/login'); // вне mount ядро не трогаем
  t.srv.close();
});
test('mount: invalid / reserved / conflicting prefix; staticDir escape', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'modv2-')); const M = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M.init();
  for (const p of ['/api/', '/files/', '/', 'sal/', '/Sal/', '/a/b/']) await assert.rejects(M.install(pkg(`export default api=>api.mount(${JSON.stringify(p)})`)), /не запустился/, p);
  await assert.rejects(M.install(pkg("export default api=>api.mount('/s/',{staticDir:'../..'})")), /не запустился/);
  await M.install(pkg("export default api=>api.mount('/s/')"));
  const other = buildAge({ key, manifest: { kind: 'module', id: 'oth', version: '1.0.0', title: 'o', requires: { core: 2 }, server: 'server/index.mjs' }, files: [{ name: 'server/index.mjs', data: "export default api=>api.mount('/s/')" }] });
  await assert.rejects(M.install(other), /занят/);
});
test('override static: serves module file, refuses /api paths, removed with module', async () => {
  const t = await boot("export default api => api.override({'/app.js':'ui/app.js'})", {}, [{ name: 'ui/app.js', data: 'custom' }]);
  assert.equal((await t.get('/app.js')).body, 'custom'); assert.equal((await t.get('/other.js')).body, 'core:/other.js');
  await t.M.remove('sal'); assert.equal((await t.get('/app.js')).body, 'core:/app.js'); t.srv.close();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'modv2-')); const M = createModules({ dataDir: dir, trusted: () => new Set([fpr]) }); await M.init();
  await assert.rejects(M.install(pkg("export default api=>api.override({'/api/x':'ui/a.js'})", {}, [{ name: 'ui/a.js', data: '1' }])), /не запустился/);
});
test('secretsDir exists with 0700 and survives module update', async () => {
  const t = await boot("import fs from 'node:fs/promises'; export default async api => { await fs.writeFile(api.secretsDir+'/k', 'v', {mode:0o600}); }");
  const sd = path.join(t.dir, 'modules', 'sal', 'data', 'secrets'); assert.equal((await fs.stat(sd)).mode & 0o777, 0o700); assert.equal((await fs.stat(sd + '/k')).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(t.M.list()).includes(sd)); t.srv.close();
});
test('disabled module: nothing intercepted', async () => {
  const t = await boot("export default api => { api.use(async(q,r)=>{r.writeHead(200).end('mw');return true;}); }"); assert.equal((await t.get('/q')).body, 'mw');
  await t.M.setEnabled('sal', false); assert.equal((await t.get('/q')).body, 'core:/q'); t.srv.close();
});
