#!/usr/bin/env node
// Инструмент разработчика тем: th-tool.mjs new|keygen|pack|inspect|unpack. Платформу не трогаем — тема это .th-пакет.
import fs from 'node:fs'; import path from 'node:path';
import { generateKeyPairSync, createPrivateKey } from 'node:crypto';
import { buildTheme, inspectTheme, unpackTheme, THEME_VARS } from './th.mjs';
import { keyFingerprint } from '../age.mjs';
import { solidPng } from './png.mjs';
const [cmd, a, b, c] = process.argv.slice(2);
const die = m => { console.error(m); process.exit(1); };
const files = (dir, pre = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name), pre + e.name + '/') : e.isFile() ? [{ name: pre + e.name, data: fs.readFileSync(path.join(dir, e.name)) }] : []);
if (cmd === 'keygen') {
  const out = a || 'theme-signing.key.json'; if (fs.existsSync(out)) die('Файл ключа уже есть: ' + out);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  fs.writeFileSync(out, JSON.stringify({ publicKey: pub, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
  console.log('Ключ записан в', out, '(секрет, не коммитить). Отпечаток:', keyFingerprint(pub));
} else if (cmd === 'new') {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(a || '')) die('Использование: new <id> (латиница, цифры, дефис)');
  fs.mkdirSync(a + '/assets', { recursive: true });
  fs.writeFileSync(a + '/theme.json', JSON.stringify({ id: a, title: a, version: '0.1.0', base: 'dark', author: '', contact: '', license: 'CC-BY-4.0', description: 'Что это за тема', requires: { core: 1 }, css: 'theme.css',
    vars: { '--paper': '#101820', '--ink': '#e8f0f2', '--muted': '#8fa3aa', '--line': '#2a3b44', '--green': '#4fc3a1', '--soft': '#17242c', '--surface': '#14202a', '--mx-accent': '#4fc3a1' } }, null, 2));
  fs.writeFileSync(a + '/theme.css', '/* Только оформление. Картинки — url(assets/файл.png). Логотип платформы трогать нельзя. */\nbody{background-color:var(--paper)}\n');
  fs.writeFileSync(a + '/preview.png', solidPng(320, 180, [16, 24, 32]));
  console.log('Заготовка создана:', a, '\nПеременные:', THEME_VARS.join(' '), '\nДальше: node th-tool.mjs pack', a, '[ключ.json] [выход.th]');
} else if (cmd === 'pack') {
  if (!a || !fs.existsSync(a + '/theme.json')) die('Использование: pack <папка> [ключ.json] [выход.th]');
  const manifest = JSON.parse(fs.readFileSync(a + '/theme.json', 'utf8')); delete manifest.files; delete manifest.signer; delete manifest.format;
  let key; if (b) { const k = JSON.parse(fs.readFileSync(b, 'utf8')); key = { publicKey: k.publicKey, privateKey: createPrivateKey(k.privateKey) }; }
  const out = c || `${manifest.id}-${manifest.version}.th`;
  fs.writeFileSync(out, buildTheme({ manifest, files: files(a).filter(f => f.name !== 'theme.json' && f.name !== 'theme.inf'), key }));
  console.log('Собрано', out, key ? '(подписана, отпечаток ' + keyFingerprint(key.publicKey) + ')' : '(БЕЗ подписи)');
} else if (cmd === 'inspect') {
  const r = inspectTheme(fs.readFileSync(a)); console.log(JSON.stringify({ ...r.manifest, files: Object.keys(r.manifest.files).length, signature: r.signature }, null, 2));
} else if (cmd === 'unpack') {
  if (!a || !b) die('Использование: unpack <файл.th> <папка>'); if (fs.existsSync(b)) die('Папка уже есть: ' + b);
  const t = unpackTheme(fs.readFileSync(a)); const m = { ...t.manifest }; delete m.files; delete m.signer; delete m.format;
  fs.mkdirSync(b + '/assets', { recursive: true }); fs.writeFileSync(b + '/theme.json', JSON.stringify(m, null, 2)); fs.writeFileSync(b + '/preview.png', t.preview);
  if (t.css) fs.writeFileSync(b + '/' + m.css, t.css); for (const x of t.assets) fs.writeFileSync(path.join(b, x.name), x.data);
  console.log('Распаковано в', b, '(подпись при новой упаковке нужна своя)');
} else die('Команды: keygen [файл] | new <id> | pack <папка> [ключ.json] [выход.th] | inspect <файл.th> | unpack <файл.th> <папка>');
