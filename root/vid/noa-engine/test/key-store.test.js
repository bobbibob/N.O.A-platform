import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { readKeyFile, providerKey, inventory, envKey } from '../src/key-store.js';
import { resolveService } from '../src/media-services.js';

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-'));
const kf = path.join(d, 'tok'); fs.writeFileSync(kf, 'SECRET123\n');
const env1 = path.join(d, 'k.env'); fs.writeFileSync(env1, 'FAL_KEY=fromfile\nEMPTY=\n');
const pf = path.join(d, 'p.json'); fs.writeFileSync(pf, JSON.stringify({ providers: [{ id: 'cf', auth: { key_file: kf } }, { id: 'nokey', auth: { key_file: path.join(d, 'none') } }] }));

test('readKeyFile: одна строка и KEY=значение', () => {
  assert.equal(readKeyFile(kf), 'SECRET123');
  assert.equal(readKeyFile(env1.replace('k.env', 'none')), null);
});
test('providerKey берёт key_file из каталога', () => { assert.equal(providerKey('cf', pf), 'SECRET123'); assert.equal(providerKey('nokey', pf), null); });
test('envKey: env приоритетнее файла', () => {
  assert.equal(envKey('FAL_KEY', {}, [env1]), 'fromfile');
  assert.equal(envKey('FAL_KEY', { FAL_KEY: 'e' }, [env1]), 'e');
});
test('inventory не содержит значений', () => {
  const inv = inventory({ files: [env1], providersFile: pf });
  assert.ok(inv.find(x => x.name === 'FAL_KEY' && x.present));
  assert.ok(inv.find(x => x.name === 'nokey' && !x.present));
  assert.ok(!JSON.stringify(inv).includes('SECRET123') && !JSON.stringify(inv).includes('fromfile'));
});
test('resolveService: apiKeyFile', () => {
  const r = resolveService({ service: 'fal', model: 'm', apiKeyFile: kf }, 'image', {});
  assert.ok(JSON.stringify(r).includes('SECRET123'));
});
