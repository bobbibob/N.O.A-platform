// Test isolation guard: imported FIRST by every *.test.mjs (enforced by test-isolation.test.mjs).
// 1) Production defaults that read env (sessions, tasks, phone browser, ElevenLabs key file) point into a
//    per-process temp root, so a test that forgets to inject a path cannot touch live data.
// 2) Any write/rename/delete/mkdir under a LIVE data root throws before touching the disk.
// 3) fetch() may only reach loopback; external network is refused.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

export const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dubbing-test-root-'));
const defaults = {
  DUBBING_WEB_SESSION_FILE: path.join(TEST_ROOT, 'web-sessions.json'),
  DUBBING_TASKS_FILE: path.join(TEST_ROOT, 'tasks.json'),
  PHONE_BROWSER_FILE: path.join(TEST_ROOT, 'phone-browser.json'),
  ELEVENLABS_KEY_FILE: path.join(TEST_ROOT, 'no-elevenlabs-key'),
  CLAUDE_HEAL_CGROUP: path.join(TEST_ROOT, 'no-cgroup'),          // #33: автолечение из теста не пишет в живой memory.reclaim слайса
  BROWSER_BRIDGE_KEY_FILE: path.join(TEST_ROOT, 'browser-bridge-key'),  // на чистой машине ключа ещё нет: тест не создаёт его в /root/.config
  NOA_HOSTS_FILE: path.join(TEST_ROOT, 'hosts.json'),             // пример hosts.json: адреса 192.0.2.x из документации, как в тестах ссылок
  NOA_OWNER_FILE: path.join(TEST_ROOT, 'owner.json'),             // владелец тестов живёт в UTC−3: сброс квот в 21:00 его времени
  NOA_PUSH_AUDIT_LOG: path.join(TEST_ROOT, 'push-audit.log'),      // D-055: push_robert из теста не пишет в живой status/push-audit.log   // missing on purpose: quota stays "unknown", no request
};
for (const [key, value] of Object.entries(defaults)) process.env[key] = value;
fs.writeFileSync(defaults.NOA_OWNER_FILE, JSON.stringify({ name: 'Владелец', genitive: 'владельца', dative: 'владельцу', instrumental: 'владельцем', utc_offset_hours: -3 }));
fs.copyFileSync(new URL('./hosts.example.json', import.meta.url), defaults.NOA_HOSTS_FILE);  // серверы тестов — из примера hosts.json
delete process.env.ELEVENLABS_API_KEY;
// Студия — устанавливаемый модуль (studio.age): тесты работают с временным реестром модулей, где он установлен.
{
  const { createModules } = await import('/opt/noa/noa-engine/src/modules.js');
  const home = path.join(TEST_ROOT, 'noa');
  fs.mkdirSync(home, { recursive: true });
  const age = process.env.STUDIO_AGE || '/opt/noa/web-agents/agent-mvc3ow7w-0ad9a7/studio-module/studio.age';
  if (fs.existsSync(age)) createModules(home).install(fs.readFileSync(age));  // в открытом пакете студии нет — тесты идут без неё
  process.env.NOA_MODULES_HOME = home;
}

export const PROTECTED_ROOTS = ['/root/.config/noa', '/opt/noa/task_board/data', '/opt/noa/chat_uploads', '/opt/noa/chat_outbox',
  '/opt/noa/archivist/active/data', '/root/.claude', '/var/lib/artur-agents'];
export function isProtected(target) {
  if (typeof target !== 'string' && !(target instanceof URL) && !Buffer.isBuffer(target)) return false;
  const resolved = path.resolve(target instanceof URL ? target.pathname : String(target));
  return PROTECTED_ROOTS.some(root => resolved === root || resolved.startsWith(root + path.sep));
}
const refusal = target => Object.assign(new Error(`TEST ISOLATION: write to live data path refused: ${target}`), { code: 'ETESTISOLATION' });
const writeFlag = flags => typeof flags === 'string' ? /[wax+]/.test(flags) : typeof flags === 'number' ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND)) !== 0 : false;

function guard(object, name, pathArgs, opensWith) {
  const original = object[name];
  if (typeof original !== 'function') return;
  // fs.promises reports through a rejected promise (like the real API); sync/callback APIs throw.
  const fail = object === fs.promises ? target => Promise.reject(refusal(target)) : target => { throw refusal(target); };
  object[name] = function guarded(...args) {
    if (opensWith !== undefined) { if (writeFlag(args[opensWith]) && isProtected(args[0])) return fail(args[0]); }
    else for (const i of pathArgs) if (isProtected(args[i])) return fail(args[i]);
    return original.apply(this, args);
  };
}
for (const target of [fs, fs.promises]) {
  for (const name of ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'mkdir', 'mkdirSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync',
    'unlink', 'unlinkSync', 'truncate', 'truncateSync', 'chmod', 'chmodSync', 'utimes', 'utimesSync', 'mkdtemp', 'mkdtempSync']) guard(target, name, [0]);
  for (const name of ['rename', 'renameSync', 'copyFile', 'copyFileSync', 'cp', 'cpSync', 'link', 'linkSync', 'symlink', 'symlinkSync']) guard(target, name, [0, 1]);
  for (const name of ['open', 'openSync']) guard(target, name, [], 1);
}
guard(fs, 'createWriteStream', [0]);
syncBuiltinESMExports();   // named ESM imports of node:fs / node:fs/promises see the guarded functions

const realFetch = globalThis.fetch;
if (typeof realFetch === 'function') {
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return Promise.reject(new Error(`TEST ISOLATION: external network refused: ${url.hostname}`));
    return realFetch(input, init);
  };
}
const cleanup = () => { try { fs.rmSync(TEST_ROOT, { recursive: true, force: true }); } catch {} };
process.on('exit', cleanup);
// 'exit' does not fire on a signal (timeout/cancel of the run): clean up, then die by the same signal as without us.
// If the code under test has its own handler (onShutdown), leave the exit to it — 'exit' above cleans up.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => {
  if (process.listenerCount(signal) === 0) { cleanup(); process.kill(process.pid, signal); }
});
