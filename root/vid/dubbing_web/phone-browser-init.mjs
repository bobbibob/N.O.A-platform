import { mkdir, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const file = process.env.PHONE_BROWSER_FILE || '/root/.config/noa/phone-browser.json';
await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
try {
  await writeFile(file, JSON.stringify({ adminToken: randomBytes(32).toString('hex'), phoneToken: null }), { mode: 0o600, flag: 'wx' });
  console.log('Мост подготовлен. В расширении достаточно указать HTTPS-ссылку на сервер.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('Мост уже настроен; ключи не менялись.');
}
