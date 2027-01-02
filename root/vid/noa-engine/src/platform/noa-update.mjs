#!/usr/bin/env node
// CLI: node noa-update.mjs keygen <файл> | build <src> <out> <версия> <заголовок> <whatsnew.json> <ключ> | check|apply <пакет> | rollback | status
// Окружение: NOA_ROOT (корень движка), NOA_STATE (каталог состояния), NOA_TRUST (файл с доверенными публичными ключами, по строке).
import fs from 'node:fs';
import { createPrivateKey } from 'node:crypto';
import { buildPackage, createUpdater, newSigningKey } from './updates.mjs';
const [cmd, ...a] = process.argv.slice(2);
const upd = () => createUpdater({ root: process.env.NOA_ROOT, stateDir: process.env.NOA_STATE, trustedKeys: (fs.existsSync(process.env.NOA_TRUST) ? fs.readFileSync(process.env.NOA_TRUST, 'utf8') : '').split('\n').map(s => s.trim()).filter(Boolean) });
if (cmd === 'keygen') { const k = newSigningKey(); fs.writeFileSync(a[0], JSON.stringify({ publicKey: k.publicKey, privateKey: k.privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 }); console.log('публичный ключ:', k.publicKey); }
else if (cmd === 'build') { const k = JSON.parse(fs.readFileSync(a[5], 'utf8')); const m = buildPackage({ srcDir: a[0], outDir: a[1], version: a[2], title: a[3], whatsNew: JSON.parse(fs.readFileSync(a[4], 'utf8')), key: { publicKey: k.publicKey, privateKey: createPrivateKey(k.privateKey) } }); console.log('собран', m.version, m.files.length, 'файлов'); }
else if (cmd === 'check') console.log(JSON.stringify(upd().check(a[0])));
else if (cmd === 'apply') console.log(JSON.stringify(await upd().apply(a[0])));
else if (cmd === 'rollback') console.log(JSON.stringify(upd().rollback()));
else if (cmd === 'status') console.log(upd().version());
else { console.log('команды: keygen build check apply rollback status'); process.exit(2); }
