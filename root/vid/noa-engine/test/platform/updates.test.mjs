import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPackage, createUpdater, newSigningKey } from '../../src/platform/updates.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
function setup() {
  const root = tmp(), state = tmp(), key = newSigningKey();
  fs.writeFileSync(path.join(root, 'a.txt'), 'old');
  const mk = (version, files, whatsNew = { title: 'Новое ' + version, text: 'коротко' }) => {
    const src = tmp(), out = tmp();
    for (const [p, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(src, p)), { recursive: true }); fs.writeFileSync(path.join(src, p), c); }
    buildPackage({ srcDir: src, outDir: out, version, title: 't', whatsNew, key });
    return out;
  };
  return { root, state, key, mk, up: createUpdater({ root, stateDir: state, trustedKeys: [key.publicKey] }) };
}

test('применение: файлы записаны, версия, демонстрация один раз на клиента', async () => {
  const s = setup();
  const r = await s.up.apply(s.mk('1.0.0', { 'a.txt': 'new', 'sub/b.txt': 'b' }));
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(s.root, 'a.txt'), 'utf8'), 'new');
  assert.equal(s.up.version(), '1.0.0');
  assert.equal(s.up.nextDemo('c1').id, '1.0.0');
  s.up.markSeen('c1', '1.0.0');
  assert.equal(s.up.nextDemo('c1'), null);
  assert.equal(s.up.nextDemo('c2'), null); // закрыто на одном устройстве — не показывается в сети
});

test('сбой смоука: автоматический откат, демонстрации нет', async () => {
  const s = setup();
  const r = await s.up.apply(s.mk('1.0.0', { 'a.txt': 'bad', 'n.txt': 'x' }), { smoke: async () => false });
  assert.equal(r.rolledBack, true);
  assert.equal(fs.readFileSync(path.join(s.root, 'a.txt'), 'utf8'), 'old');
  assert.equal(fs.existsSync(path.join(s.root, 'n.txt')), false);
  assert.equal(s.up.version(), '0.0.0');
  assert.equal(s.up.nextDemo('c'), null);
});

test('ручной откат возвращает файлы и убирает демонстрацию', async () => {
  const s = setup();
  await s.up.apply(s.mk('1.0.0', { 'a.txt': 'v1' }));
  await s.up.apply(s.mk('1.1.0', { 'a.txt': 'v2', 'z.txt': 'z' }));
  assert.equal(s.up.nextDemo('c').id, '1.1.0');
  const r = s.up.rollback();
  assert.equal(r.version, '1.0.0');
  assert.equal(fs.readFileSync(path.join(s.root, 'a.txt'), 'utf8'), 'v1');
  assert.equal(fs.existsSync(path.join(s.root, 'z.txt')), false);
  assert.equal(s.up.nextDemo('c').id, '1.0.0');
});

test('защита: чужая подпись, подмена файла, старая версия, выход за корень', async () => {
  const s = setup();
  const pkg = s.mk('1.0.0', { 'a.txt': 'x' });
  fs.writeFileSync(path.join(pkg, 'files', 'a.txt'), 'tampered');
  assert.match((await s.up.apply(pkg)).reason, /хэш/);
  const foreign = createUpdater({ root: s.root, stateDir: tmp(), trustedKeys: [newSigningKey().publicKey] });
  assert.match((await foreign.apply(s.mk('1.0.1', { 'a.txt': 'x' }))).reason, /не доверенный/);
  await s.up.apply(s.mk('2.0.0', { 'a.txt': 'x' }));
  assert.match((await s.up.apply(s.mk('1.5.0', { 'a.txt': 'x' }))).reason, /не новее/);
  const evil = s.mk('3.0.0', { 'a.txt': 'x' });
  const m = JSON.parse(fs.readFileSync(path.join(evil, 'manifest.json')));
  m.files[0].path = '../evil.txt'; fs.writeFileSync(path.join(evil, 'manifest.json'), JSON.stringify(m));
  assert.equal((await s.up.apply(evil)).ok, false);
});

test('старые непоказанные демонстрации закрываются показанной новой', async () => {
  const s = setup();
  await s.up.apply(s.mk('1.0.0', { 'a.txt': '1' }));
  await s.up.apply(s.mk('1.1.0', { 'a.txt': '2' }));
  s.up.markSeen('c', s.up.nextDemo('c').id);
  assert.equal(s.up.nextDemo('c'), null);
});
