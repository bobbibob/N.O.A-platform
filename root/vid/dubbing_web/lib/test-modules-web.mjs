import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { Readable } from 'node:stream';
import { createModulesWeb, agentsForModule, AGENTS_FULL_ACCESS } from './modules-web.mjs';
import { zipPack } from '/opt/noa/noa-engine/src/modules.js';
const mk = (method, headers = {}, raw) => Object.assign(raw ? Readable.from([raw]) : Readable.from([]), { method, headers });
const call = async (h, method, url, data, ct = 'application/json', raw) => { let code, out, hdr, buf; const res = { writeHead: (c, hh) => { code = c; hdr = hh; }, end: b => { buf = b; } };
  const handled = await h(mk(method, { 'content-type': ct }, raw), res, url, { send: (_r, c, o) => { code = c; out = o; }, body: async () => data }); return { handled, code, out, hdr, buf }; };
test('список, установка файлом и кодом, вкл/откл, настройки, экспорт, удаление', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-')), h = createModulesWeb({ home });
  assert.equal((await call(h, 'GET', '/x')).handled, false);
  const l0 = (await call(h, 'GET', '/api/modules')).out.modules; assert.ok(l0.length >= 3 && l0.every(m => m.builtin && m.icon));
  const age = zipPack({ 'module.json': JSON.stringify({ id: 'demo-mod', name: 'Демо', version: '1.0.0', icon: 'i.svg', permissions: [] }), 'i.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' });
  const r = await call(h, 'POST', '/api/modules/install', null, 'application/octet-stream', age); assert.equal(r.out.id, 'demo-mod');
  assert.equal((await call(h, 'POST', '/api/modules/install', { code: 'AGE1.' + age.toString('base64url') })).out.ok, true);
  assert.equal((await call(h, 'POST', '/api/modules/install', { code: 'bad' })).code, 400);
  assert.equal((await call(h, 'POST', '/api/modules/install', null, 'application/octet-stream', Buffer.from('мусор'))).code, 400);
  assert.equal((await call(h, 'POST', '/api/modules/demo-mod/disable')).out.enabled, false);
  assert.equal((await call(h, 'PUT', '/api/modules/demo-mod/settings', { values: { a: 1 } })).out.values.a, 1);
  assert.equal((await call(h, 'GET', '/api/modules')).out.modules.find(m => m.id === 'demo-mod').enabled, false);
  // экспорт подписывается ключом автора (age2); без него сервер честно отвечает 503 — так в открытом пакете
  const ex = await call(h, 'GET', '/api/modules/demo-mod/export');
  if (ex.code === 503) assert.match(ex.out.error, /AGE2/); else assert.ok(ex.buf.length > 20);
  assert.equal((await call(h, 'DELETE', '/api/modules/links')).code, 400);
  const d = await call(h, 'DELETE', '/api/modules/demo-mod'); assert.ok(fs.existsSync(d.out.backup));
  assert.equal((await call(h, 'GET', '/api/modules')).out.modules.some(m => m.id === 'demo-mod'), false);
});
test('состав верхней панели: pins сохраняются, неверный ввод отклоняется', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-pins-')), h = createModulesWeb({ home });
  assert.equal((await call(h, 'GET', '/api/modules/pins')).out.pins, null);
  assert.deepEqual((await call(h, 'PUT', '/api/modules/pins', { pins: ['cpu', 'links', 'cpu'] })).out.pins, ['cpu', 'links']);
  assert.deepEqual((await call(createModulesWeb({ home }), 'GET', '/api/modules/pins')).out.pins, ['cpu', 'links']);
  assert.equal((await call(h, 'PUT', '/api/modules/pins', { pins: ['../x'] })).code, 400);
  assert.equal((await call(h, 'PUT', '/api/modules/pins', { pins: 'cpu' })).code, 400);
  assert.deepEqual((await call(h, 'PUT', '/api/modules/pins', { pins: [] })).out.pins, []);
});
test('ctx.platform.agents: полный доступ только allowlist-модулям (one-shot-task, agent-transfer), остальным list/activity/send/mainId/main', () => {
  const full = { list: () => 'L', activity: () => 'A', send: () => 'S', remove: () => 'R', createAgent: () => 'C', updateSettings: () => 'U', getEntry: () => 'G', signing: 'K', trusted: () => 'T', ensureKey: () => 'E', get mainId() { return 'main-1'; }, get main() { return { id: 'main-1' }; } };
  assert.deepEqual([...AGENTS_FULL_ACCESS], ['one-shot-task', 'agent-transfer']);
  for (const id of ['one-shot-task', 'agent-transfer']) assert.equal(agentsForModule({ platform: { agents: full } }, id), full);
  for (const id of ['teach', 'studio', 'github-account', 'banners', 'internal-comms', 'departments', 'agent-board']) {
    const a = agentsForModule({ platform: { agents: full } }, id);
    assert.equal(a.list(), 'L'); assert.equal(a.activity(), 'A'); assert.equal(a.send(), 'S');
    assert.equal(a.mainId, 'main-1'); assert.deepEqual(a.main, { id: 'main-1' });
    for (const k of ['remove', 'createAgent', 'updateSettings', 'getEntry', 'signing', 'trusted', 'ensureKey', 'paths', 'network']) assert.equal(k in a, false);
  }
  assert.equal(agentsForModule({ platform: {} }, 'teach'), undefined);
});
