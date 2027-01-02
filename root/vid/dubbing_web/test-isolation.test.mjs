import { TEST_ROOT, isProtected } from './test-isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { writeFile, rename, mkdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// Probes target a parent that does not exist: even a broken guard could not create anything there.
const probe = '/root/.config/noa/__isolation_probe_does_not_exist__/x.json';

test('every test file imports the isolation guard first (catches new test files without it)', () => {
  const files = fs.readdirSync(here).filter(f => f.endsWith('.test.mjs'));
  assert.ok(files.length > 10);
  const missing = files.filter(f => !/^import [^;]*from '\.\/test-isolation\.mjs';/.test(fs.readFileSync(path.join(here, f), 'utf8')));
  assert.deepEqual(missing, [], 'add as FIRST line: import { TEST_ROOT } from \'./test-isolation.mjs\';');
});

test('writes into live data roots are refused before the disk is touched (promise, sync, callback, named ESM)', async () => {
  assert.equal(isProtected('/root/.config/noa/web-sessions.json'), true);
  assert.equal(isProtected('/var/lib/artur-agents/state.json'), true);
  assert.equal(isProtected(path.join(TEST_ROOT, 'x')), false);
  await assert.rejects(writeFile(probe, 'x'), e => e.code === 'ETESTISOLATION');
  await assert.rejects(rename(path.join(TEST_ROOT, 'a'), probe), e => e.code === 'ETESTISOLATION');
  await assert.rejects(mkdir(path.dirname(probe)), e => e.code === 'ETESTISOLATION');
  assert.throws(() => fs.writeFileSync(probe, 'x'), e => e.code === 'ETESTISOLATION');
  assert.throws(() => fs.openSync(probe, 'w'), e => e.code === 'ETESTISOLATION');
  assert.throws(() => fs.createWriteStream(probe), e => e.code === 'ETESTISOLATION');
  assert.throws(() => fs.writeFile(probe, 'x', () => {}), e => e.code === 'ETESTISOLATION');
  assert.equal(fs.existsSync(path.dirname(probe)), false, 'nothing was created');
  assert.ok(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8').length > 0, 'reads stay allowed');
});

test('temp root is writable and production defaults point into it', async () => {
  await writeFile(path.join(TEST_ROOT, 'ok.txt'), 'ok');
  assert.equal(fs.readFileSync(path.join(TEST_ROOT, 'ok.txt'), 'utf8'), 'ok');
  for (const key of ['DUBBING_WEB_SESSION_FILE', 'DUBBING_TASKS_FILE', 'PHONE_BROWSER_FILE', 'ELEVENLABS_KEY_FILE', 'NOA_PUSH_AUDIT_LOG']) assert.ok(process.env[key].startsWith(TEST_ROOT), key);
  assert.equal(process.env.ELEVENLABS_API_KEY, undefined);
});

test('fetch reaches loopback only', async t => {
  await assert.rejects(fetch('https://api.elevenlabs.io/v1/user/subscription'), /external network refused/);
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await response.text(), 'ok');
});
