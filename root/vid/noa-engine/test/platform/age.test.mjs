import test from 'node:test'; import assert from 'node:assert/strict';
import { packAge, unpackAge, buildAge, inspectAge, safeName } from '../../src/platform/age.mjs';
import { newSigningKey } from '../../src/platform/updates.mjs';
const key = newSigningKey();
const m = { kind: 'module', id: 'demo', version: '1.0.0', title: 'Демо' };
test('pack/unpack roundtrip incl. big and binary', () => {
  const big = Buffer.alloc(200000, 'abc'); const bin = Buffer.from([0, 255, 1, 2]);
  const z = unpackAge(packAge([{ name: 'a/b.txt', data: 'привет' }, { name: 'big', data: big }, { name: 'bin', data: bin }]));
  assert.equal(z.get('a/b.txt').toString(), 'привет'); assert.deepEqual(z.get('big'), big); assert.deepEqual(z.get('bin'), bin);
});
test('names: zip-slip rejected', () => {
  for (const n of ['../x', '/x', 'a/../b', 'a\\b', '', 'a//b', 'C:x']) assert.equal(safeName(n), false, n);
  assert.throws(() => packAge([{ name: '../x', data: '1' }]));
  // craft zip with evil name by patching a good archive
  const z = packAge([{ name: 'aaaa', data: '1' }]); const evil = Buffer.from(z); evil.write('../a', evil.indexOf('aaaa'), 'utf8'); evil.write('../a', evil.lastIndexOf('aaaa'), 'utf8');
  assert.throws(() => unpackAge(evil), /Недопустимое имя/);
});
test('corruption and truncation detected', () => {
  const z = packAge([{ name: 'f', data: 'hello world' }]); const c = Buffer.from(z); c[35] ^= 1;
  assert.throws(() => unpackAge(c)); assert.throws(() => unpackAge(z.subarray(0, 20)));
});
test('signed archive verifies; tamper, extra file, missing hash fail', () => {
  const age = buildAge({ manifest: m, files: [{ name: 'server/index.mjs', data: 'export default 1' }], key });
  const r = inspectAge(age, { trusted: new Set([inspectAge(age).signature.signer]) });
  assert.equal(r.signature.signed, true); assert.equal(r.signature.trusted, true); assert.equal(r.manifest.id, 'demo');
  assert.equal(inspectAge(age).signature.trusted, false);
  const e = unpackAge(age); e.set('server/index.mjs', Buffer.from('evil'));
  assert.throws(() => inspectAge(packAge([...e].map(([name, data]) => ({ name, data })))), /Хеш/);
  e.set('extra.js', Buffer.from('x')); e.set('server/index.mjs', Buffer.from('export default 1'));
  assert.throws(() => inspectAge(packAge([...e].map(([name, data]) => ({ name, data })))), /Лишний/);
});
test('manifest signature tamper rejected; unsigned allowed but flagged', () => {
  const age = buildAge({ manifest: m, files: [], key }); const e = unpackAge(age);
  e.set('module.json', Buffer.from(e.get('module.json').toString().replace('"1.0.0"', '"9.9.9"')));
  assert.throws(() => inspectAge(packAge([...e].map(([name, data]) => ({ name, data })))), /Подпись/);
  assert.equal(inspectAge(buildAge({ manifest: m, files: [] })).signature.signed, false);
});
