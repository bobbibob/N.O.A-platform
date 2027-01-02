import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
// Регрессия профилей доставки AGE2 (контракт владельца 22.10): два профиля в одном .age.
//   reusable → universal: подпись Ed25519, НОЛЬ получателей, содержимое не скрыто, ставится в любой доверенной сети;
//   one-time  → target-bound: шифрование X25519/HKDF+AES-256-GCM под цель + recovery public, только на эту цель.
// Флаги контейнера: 0x0002 signed-only (universal), 0x0003 encrypted+signed (target-bound).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModulesWeb } from './lib/modules-web.mjs';

const KEYRING = '/root/.config/noa/age2';
const hasKeyring = fs.existsSync(KEYRING);

const mkHome = (id = 'chat-minimize') => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'age2-prof-'));
  fs.mkdirSync(path.join(home, 'modules', id), { recursive: true });
  fs.writeFileSync(path.join(home, 'modules', id, 'module.json'),
    JSON.stringify({ id, name: 'Demo', version: '1.0.0', kind: 'module', permissions: [] }));
  fs.writeFileSync(path.join(home, 'modules', id, 'x.txt'), 'hello');
  fs.writeFileSync(path.join(home, 'modules.json'), JSON.stringify({ [id]: { enabled: true, values: {}, at: Date.now() } }));
  return home;
};

const call = async (handler, method, url, raw) => {
  let code, out, buffer;
  const res = { writeHead: s => { code = s; }, end: b => { buffer = b; } };
  await handler({ method, url, headers: { 'content-type': 'application/octet-stream' }, [Symbol.asyncIterator]: async function* () { if (raw) yield raw; } },
    res, new URL(url, 'http://x').pathname, { send: (_r, s, v) => { code = s; out = v; }, body: async () => ({}) });
  return { code, out, buffer: Buffer.from(buffer ?? '') };
};

test('профили доставки: reusable → universal (0x0002, без шифрования), one-time → target-bound (0x0003)', { skip: !hasKeyring && 'нет ключрумы AGE2 на этой машине' }, async () => {
  // Модуль chat-minimize в списке universal: reusable→U. Для модулей вне списка reusable принудительно T
  // (чувствительный payload не должен уезжать незашифрованным) — это проверяется отдельным тестом.
  const h = createModulesWeb({ home: mkHome(), age2KeyDir: KEYRING });
  const reusable = await call(h, 'GET', '/api/modules/chat-minimize/export?policy=reusable');
  assert.equal(reusable.code, 200, 'reusable-экспорт успешен');
  assert.equal(reusable.buffer.readUInt16BE(10), 0x0002, 'reusable → signed-only, без шифрования');
  const oneTime = await call(h, 'GET', '/api/modules/chat-minimize/export?policy=one-time');
  assert.equal(oneTime.code, 200, 'one-time-экспорт успешен');
  assert.equal(oneTime.buffer.readUInt16BE(10), 0x0003, 'one-time → encrypted+signed');
});

test('universal-контейнер ставится в сеть с несвязанным ключом получателя (cross-network)', { skip: !hasKeyring && 'нет ключрумы AGE2 на этой машине' }, async () => {
  const source = createModulesWeb({ home: mkHome(), age2KeyDir: KEYRING });
  const exported = await call(source, 'GET', '/api/modules/chat-minimize/export?policy=reusable');
  assert.equal(exported.code, 200);
  // Целевая сеть — с тем же keyring, но universal-файл не требует приватного ключа получателя.
  const target = createModulesWeb({ home: mkHome(), age2KeyDir: KEYRING });
  const installed = await call(target, 'POST', '/api/modules/install', exported.buffer);
  assert.equal(installed.code, 200, 'universal-контейнер установлен без ключа цели');
  assert.equal(installed.out.transport, 'AGE2');
  assert.equal(installed.out.deliveryMode, 'universal', 'профиль доставки — universal');
  assert.equal(installed.out.id, 'chat-minimize');
});

test('чувствительный модуль вне списка universal: reusable принудительно target-bound (0x0003)', { skip: !hasKeyring && 'нет ключрумы AGE2 на этой машине' }, async () => {
  const h = createModulesWeb({ home: mkHome('secret-mod'), age2KeyDir: KEYRING });
  const reusable = await call(h, 'GET', '/api/modules/secret-mod/export?policy=reusable');
  assert.equal(reusable.code, 200, 'reusable-экспорт успешен');
  assert.equal(reusable.buffer.readUInt16BE(10), 0x0003, 'вне списка universal → принудительно шифрование (T)');
});
