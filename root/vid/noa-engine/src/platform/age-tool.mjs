#!/usr/bin/env node
// Инструмент разработчика модулей: age-tool.mjs new|keygen|pack|inspect. Ядро платформы не трогаем — делаем свой модуль.
import fs from 'node:fs'; import path from 'node:path';
import { generateKeyPairSync, createPrivateKey } from 'node:crypto';
import { buildAge, inspectAge, keyFingerprint } from './age.mjs';
const [cmd, a, b] = process.argv.slice(2);
const die = m => { console.error(m); process.exit(1); };
const files = (dir, pre = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name), pre + e.name + '/') : e.isFile() && pre + e.name !== 'module.json' ? [{ name: pre + e.name, data: fs.readFileSync(path.join(dir, e.name)) }] : []);
if (cmd === 'keygen') {
  const out = a || 'module-signing.key.json'; if (fs.existsSync(out)) die('Файл ключа уже есть: ' + out);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519'); const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  fs.writeFileSync(out, JSON.stringify({ publicKey: pub, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
  console.log('Ключ записан в', out, '(хранить в секрете, не коммитить). Отпечаток для доверия:', keyFingerprint(pub));
} else if (cmd === 'new') {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(a || '')) die('Использование: new <id> (латиница, цифры, дефис)');
  fs.mkdirSync(a + '/server', { recursive: true }); fs.mkdirSync(a + '/ui', { recursive: true });
  fs.writeFileSync(a + '/module.json', JSON.stringify({ kind: 'module', id: a, version: '0.1.0', title: a, icon: '🧩', description: 'Что делает модуль', requires: { core: 1 }, server: 'server/index.mjs', ui: { tab: { id: a, label: a }, script: 'ui/panel.js' } }, null, 2));
  fs.writeFileSync(a + '/server/index.mjs', `// Серверная часть. Маршруты монтируются как /api/modules/${a}/*; api.dataDir — ваши данные.\nexport default function register(api) {\n  api.route('GET', '/ping', async ({ res }) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, module: api.id })));\n}\n`);
  fs.writeFileSync(a + '/ui/panel.js', `// Интерфейс. Вызывается как window.NOA.registerModule("${a}", { mount(el, ctx) {...} }).\nwindow.NOA.registerModule('${a}', { mount(el) { el.textContent = 'Модуль ${a} работает'; } });\n`);
  console.log('Заготовка создана:', a, '\nДальше: node age-tool.mjs pack', a, '<ключ.json>');
} else if (cmd === 'pack') {
  if (!a || !fs.existsSync(a + '/module.json')) die('Использование: pack <папка модуля> [ключ.json] [выход.age]');
  const manifest = JSON.parse(fs.readFileSync(a + '/module.json', 'utf8'));
  let key; if (b) { const k = JSON.parse(fs.readFileSync(b, 'utf8')); key = { publicKey: k.publicKey, privateKey: createPrivateKey(k.privateKey) }; }
  const out = process.argv[5] || `${manifest.id}-${manifest.version}.age`;
  fs.writeFileSync(out, buildAge({ manifest: Object.fromEntries(Object.entries(manifest).filter(([k]) => !['files', 'signer', 'format'].includes(k))), files: files(a), key }));
  console.log('Собрано', out, key ? '(подписан, отпечаток ' + keyFingerprint(key.publicKey) + ')' : '(БЕЗ подписи)');
} else if (cmd === 'inspect') {
  const r = inspectAge(fs.readFileSync(a)); console.log(JSON.stringify({ ...r.manifest, files: Object.keys(r.manifest.files).length, signature: r.signature }, null, 2));
} else die('Команды: keygen [файл] | new <id> | pack <папка> [ключ.json] [выход.age] | inspect <файл.age>');
