import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
// Регрессия: сеть БЕЗ ключрумы AGE2 (например VPS2 до выката ключей) не должна падать на старте.
// Раньше loadKeyring бросал исключение в конструкторе createModulesWeb → весь веб не поднимался.
// Ожидание: /api/modules отвечает 200, экспорт модуля честно 503 (а не падение и не пустой файл).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createModulesWeb } from './lib/modules-web.mjs';

const mk = (method, url) => Object.assign(Readable.from([]), { method, url, headers: {} });
const call = async (handler, method, url) => {
  let code, out;
  const res = { writeHead: s => { code = s; }, end: b => { out = b; } };
  await handler(mk(method, url), res, new URL(url, 'http://x').pathname, {
    send: (_r, s, v) => { code = s; out = v; }, body: async () => ({}),
  });
  return { code, out };
};

test('без ключрумы AGE2 веб поднимается, а экспорт отвечает 503', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nokey-age2-'));
  const handler = createModulesWeb({ home, age2KeyDir: path.join(home, 'no-such-keyring') });

  const list = await call(handler, 'GET', '/api/modules');
  assert.equal(list.code, 200, 'список модулей отдаётся');
  assert.ok(Array.isArray(list.out.modules) && list.out.modules.length > 0, 'модули перечислены');
  for (const m of list.out.modules) {
    assert.equal(m.canExport, false, 'без ключрумы экспорт недоступен: ' + m.id);
  }

  const exp = await call(handler, 'GET', '/api/modules/links/export?policy=reusable');
  assert.equal(exp.code, 503, 'экспорт честно отвечает 503, а не падает');
  assert.match(exp.out.error, /AGE2|подписан|недоступен/i, 'в тексте ошибки сказано, что не настроено подписание');

  const bad = await call(handler, 'GET', '/api/modules/links/export?policy=bad');
  assert.equal(bad.code, 400, 'неверный policy → 400 даже без ключрумы');
});
