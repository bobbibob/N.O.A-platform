import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { buildPackage, createUpdater, newSigningKey } from '../../src/platform/updates.mjs';
import { handleWhatsNew, CLIENT_SCRIPT } from '../../src/platform/whatsnew-http.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wn-'));
const call = async (up, method, pathname, query = '', b) => {
  let code, out, hdr;
  const res = { writeHead: (c, h) => { code = c; hdr = h; }, end: s => { out = s; } };
  const handled = await handleWhatsNew(up, { req: { method }, res, pathname, url: new URL('http://x/?' + query), body: async () => b });
  return { handled, code, out, hdr };
};
test('API: демонстрация отдаётся, закрытие запоминается', async () => {
  const key = newSigningKey(), src = tmp(), out = tmp(), root = tmp();
  fs.writeFileSync(path.join(src, 'f.txt'), '1');
  buildPackage({ srcDir: src, outDir: out, version: '1.0.0', title: 'T', whatsNew: { title: 'Экспорт чата', text: 'QR', steps: ['Откройте чат'] }, key });
  const up = createUpdater({ root, stateDir: tmp(), trustedKeys: [key.publicKey] });
  await up.apply(out);
  let r = await call(up, 'GET', '/api/whats-new', 'client=c1');
  assert.equal(JSON.parse(r.out).demo.title, 'Экспорт чата');
  assert.equal((await call(up, 'POST', '/api/whats-new/seen', '', { client: 'c1', id: '1.0.0' })).code, 200);
  assert.equal(JSON.parse((await call(up, 'GET', '/api/whats-new', 'client=c1')).out).demo, null);
  assert.equal((await call(up, 'POST', '/api/whats-new/seen', '', { client: '' })).code, 400);
  assert.equal((await call(up, 'GET', '/nope')).handled, false);
});
test('клиентский скрипт: синтаксис верный, есть крестик', () => {
  new vm.Script(CLIENT_SCRIPT);
  assert.match(CLIENT_SCRIPT, /'aria-label', 'Закрыть'/);
  assert.match(CLIENT_SCRIPT, /Escape/);
});
