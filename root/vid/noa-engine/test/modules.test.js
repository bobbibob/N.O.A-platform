import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createModules, zipPack, zipUnpack, validateManifest } from '../src/modules.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'noa-mod-'));
const pkg = (over = {}, extra = {}) => zipPack({
  'module.json': JSON.stringify({ id: 'links', name: 'Ссылки', version: '1.0.0', icon: 'icon.svg', entry: 'main.mjs', permissions: ['net'], ...over }),
  'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', 'main.mjs': 'export default ctx => { ctx.log.push(ctx.module.id + ":" + (ctx.settings.k ?? "")); };', ...extra });

test('zip: туда-обратно, в т.ч. кириллица и сжатие', () => {
  const f = { 'a.txt': 'x'.repeat(5000), 'д/б.json': '{"ё":1}' };
  const out = zipUnpack(zipPack(f)); assert.equal(out['a.txt'].toString(), f['a.txt']); assert.equal(out['д/б.json'].toString(), f['д/б.json']);
});
test('zip: путь с .. отклоняется', () => { assert.throws(() => zipUnpack(zipPack({ '../x': '1' })), /Недопустимый путь/); });
test('манифест: валидация', () => {
  assert.throws(() => validateManifest({ id: 'X', name: 'a', version: '1.0.0' }), /id/);
  assert.throws(() => validateManifest({ id: 'ok', name: 'a', version: 'v1' }), /version/);
  assert.equal(validateManifest({ id: 'ok', name: 'a', version: '1.2.3' }).kind, 'module');
});
test('установка → список с иконкой → отключение → настройки → экспорт → удаление с бэкапом', async () => {
  const home = tmp(), m = createModules(home, { builtins: [{ id: 'task-board', name: 'Задачи', version: '1.0.0' }] });
  const r = m.install(pkg()); assert.equal(r.id, 'links'); assert.deepEqual(r.permissions, ['net']);
  const l = m.list().find(x => x.id === 'links'); assert.ok(l.icon.startsWith('data:image/svg+xml;base64,')); assert.equal(l.enabled, true);
  m.setSettings('links', { k: 'v' });
  const log = []; assert.deepEqual(await m.applyAll({ log }), ['links']); assert.deepEqual(log, ['links:v']);
  m.setEnabled('links', false); assert.deepEqual(await m.applyAll({ log }), []);
  const exp = m.exportModule('links'); const home2 = tmp(); const m2 = createModules(home2);
  assert.equal(m2.install(exp).id, 'links');
  const u = m.uninstall('links'); assert.ok(fs.existsSync(u.backup)); assert.equal(m.list().some(x => x.id === 'links'), false);
});
test('встроенный: можно отключить, нельзя удалить/перекрыть', () => {
  const m = createModules(tmp(), { builtins: [{ id: 'task-board', name: 'Задачи', version: '1.0.0' }] });
  m.setEnabled('task-board', false); assert.equal(m.list()[0].enabled, false);
  assert.throws(() => m.uninstall('task-board'), /нельзя удалить/);
  assert.throws(() => m.install(pkg({ id: 'task-board' })), /занят/);
});
test('переустановка делает бэкап, битый архив отклоняется', () => {
  const home = tmp(), m = createModules(home); m.install(pkg());
  assert.ok(m.install(pkg({ version: '1.1.0' })).backup);
  assert.throws(() => m.install(Buffer.from('not a zip')), /zip/);
  assert.throws(() => m.install(zipPack({ 'x.txt': '1' })), /module.json/);
});

test('ui.button: валидный проходит, внешний href отклоняется', () => {
  const ok = validateManifest({ id: 'x-mod', name: 'X', version: '1.0.0', ui: { button: { label: 'Икс', href: '/x/' } } });
  assert.equal(ok.ui.button.href, '/x/');
  assert.throws(() => validateManifest({ id: 'x-mod', name: 'X', version: '1.0.0', ui: { button: { label: 'a', href: '//evil.com' } } }));
});
test('экспорт: .bak-* и .before-* не входят в пакет (D-018)', () => {
  const home = tmp(), m = createModules(home);
  m.install(pkg({}, { 'main.mjs.bak-1': 'x', 'live.before-fix.mjs': 'x', 'ok.mjs': 'x' }));
  const files = Object.keys(zipUnpack(m.exportModule('links')));
  assert.ok(files.includes('ok.mjs') && files.includes('main.mjs'));
  assert.equal(files.some(f => /\.bak|\.before-/.test(f)), false);
});
