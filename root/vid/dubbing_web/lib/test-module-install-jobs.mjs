import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http'; import fs from 'node:fs';
import { createInstallJobs } from './module-install-jobs.mjs';
const AGE = '/opt/noa/web-agents/agent-mvc3ow7w-0ad9a7/agent-transfer-module/agent-transfer.age';
const send = (res, c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = async req => { const c = []; for await (const x of req) c.push(x); return JSON.parse(Buffer.concat(c).toString() || '{}'); };
function mk(over = {}) {
  const got = []; const mods = { install: b => { if (b.length < 10) throw new Error('Не архив .age'); got.push(b.length); return { id: 'x', version: '1' }; } };
  const jobs = createInstallJobs({ mods, reconcile: async () => {}, send, body, allowPrivate: true, ...over });
  const srv = http.createServer((q, s) => { const u = new URL(q.url, 'http://x'); jobs.handle(q, s, u.pathname, u).then(h => h || send(s, 404, {})); });
  return new Promise(r => srv.listen(0, () => r({ srv, got, base: 'http://127.0.0.1:' + srv.address().port })));
}
const J = (b, p, o = {}) => fetch(b + p, o).then(r => r.json());
const wait = async (b, id) => { for (let i = 0; i < 50; i++) { const j = await J(b, '/api/modules/install/jobs/' + id); if (j.state !== 'running') return j; await new Promise(r => setTimeout(r, 20)); } throw new Error('timeout'); };
test('чанками: upload → finish → job done 100%', async () => {
  const { srv, got, base } = await mk(); const buf = fs.readFileSync(AGE);
  const s = await J(base, '/api/modules/install/upload/start', { method: 'POST', body: JSON.stringify({ size: buf.length }) });
  const half = Math.floor(buf.length / 2);
  let r = await J(base, `/api/modules/install/upload/${s.id}/chunk?offset=0`, { method: 'POST', body: buf.subarray(0, half) }); assert.equal(r.received, half);
  r = await J(base, `/api/modules/install/upload/${s.id}/chunk?offset=0`, { method: 'POST', body: buf.subarray(0, 5) }); assert.match(r.error, /Смещение/);
  r = await J(base, `/api/modules/install/upload/${s.id}/finish`, { method: 'POST' }); assert.match(r.error, /не полностью/);
  await J(base, `/api/modules/install/upload/${s.id}/chunk?offset=${half}`, { method: 'POST', body: buf.subarray(half) });
  const f = await J(base, `/api/modules/install/upload/${s.id}/finish`, { method: 'POST' });
  const j = await wait(base, f.job); assert.equal(j.state, 'done'); assert.equal(j.progress, 100); assert.deepEqual(got, [buf.length]); srv.close();
});
test('ссылка и код; битый архив → error', async () => {
  const { srv, got, base } = await mk(); const buf = fs.readFileSync(AGE);
  const fs2 = http.createServer((q, s) => { s.setHeader('content-length', q.url === '/bad' ? 3 : buf.length); s.end(q.url === '/bad' ? 'abc' : buf); });
  await new Promise(r => fs2.listen(0, r)); const u = 'http://127.0.0.1:' + fs2.address().port;
  let r = await J(base, '/api/modules/install/url', { method: 'POST', body: JSON.stringify({ url: u + '/ok' }) }); assert.equal((await wait(base, r.job)).state, 'done');
  r = await J(base, '/api/modules/install/url', { method: 'POST', body: JSON.stringify({ url: u + '/bad' }) }); const j = await wait(base, r.job); assert.equal(j.state, 'error'); assert.match(j.error, /архив/);
  r = await J(base, '/api/modules/install/code', { method: 'POST', body: JSON.stringify({ code: 'AGE1.' + buf.toString('base64url') }) }); assert.equal((await wait(base, r.job)).state, 'done');
  assert.equal(got.length, 2); srv.close(); fs2.close();
});
test('внутренние адреса запрещены по умолчанию', async () => {
  const { srv, base } = await mk({ allowPrivate: false });
  const r = await J(base, '/api/modules/install/url', { method: 'POST', body: JSON.stringify({ url: 'http://127.0.0.1:1/x.age' }) }); assert.match(r.error, /внутренней/);
  const r2 = await J(base, '/api/modules/install/url', { method: 'POST', body: JSON.stringify({ url: 'file:///etc/passwd' }) }); assert.match(r2.error, /http/); srv.close();
});
