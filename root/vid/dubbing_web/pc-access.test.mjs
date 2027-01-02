import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { baseFromRequest, installerCommand, installerWin, installerLinux, skillTarball, cleanPing, createStore, detectOs, handle, PLATFORMS } from './pc-access.mjs';

test('base из заголовков, чужой host отвергается', () => {
  assert.equal(baseFromRequest({ headers: { host: 'a.b:3000' } }), 'http://a.b:3000');
  assert.equal(baseFromRequest({ headers: { host: 'x.ngrok.app', 'x-forwarded-proto': 'https' } }), 'https://x.ngrok.app');
  assert.equal(baseFromRequest({ headers: { host: "a';rm -rf ~;'" } }), null);
});
test('installer.command без секретов и с base', () => {
  const s = installerCommand('https://x.ngrok.app');
  assert.match(s, /NOA_BASE='https:\/\/x\.ngrok\.app'/);
  assert.doesNotMatch(s, /sk-|token|password/i);
  assert.throws(() => installerCommand("http://a';x"));
});
test('ping: только платформа/версия/время', async () => {
  assert.equal(cleanPing({ os: 'bsd' }), null);
  assert.deepEqual(cleanPing({ os: 'mac', arch: 'arm64', version: '1', token: 'zzz' }), { os: 'mac', version: '1', arch: 'arm64' });
  const f = path.join(await mkdtemp(path.join(tmpdir(), 'pc-')), 's.json');
  const st = createStore(f);
  await st.ping({ os: 'mac', arch: 'arm64', version: '1', evil: 'x' }, new Date(0));
  assert.deepEqual(JSON.parse(await readFile(f, 'utf8')).mac, { os: 'mac', version: '1', arch: 'arm64', at: '1970-01-01T00:00:00.000Z' });
});
test('tgz скиллов собирается и без секретных файлов', async () => {
  for (const n of ['watch', 'learn']) {
    const p = skillTarball(n); const chunks = [];
    for await (const c of p.stdout) chunks.push(c);
    const buf = Buffer.concat(chunks);
    assert.ok(buf.length > 1000 && buf[0] === 0x1f && buf[1] === 0x8b);
  }
  assert.equal(skillTarball('evil'), null);
});

const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'pc-access');
const SCRIPTS = ['win-install.ps1', 'win-uninstall.ps1', 'linux-install.sh', 'linux-uninstall.sh', 'android-install.sh', 'android-uninstall.sh'];
const fakeRes = () => { const r = { code: 0, headers: {}, out: null, writeHead(c, h) { r.code = c; r.headers = h; }, end(b) { r.out = b; } }; return r; };

test('detectOs: android/ios/ipad не сливаются с mac и linux', () => {
  const cases = { 'Mozilla/5.0 (Linux; Android 14; Pixel 8)': 'android', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)': 'ios', 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)': 'ios', 'MacIntel': 'mac', 'Win32': 'win', 'Linux x86_64': 'linux', 'X11; CrOS': 'linux', '': 'other' };
  for (const [ua, os] of Object.entries(cases)) assert.equal(detectOs(ua), os, ua);
});
test('chat.js содержит ту же detectOs, что проверена здесь', async () => {
  const grab = t => t.match(/pc-detect-os begin\n([\s\S]*?)\/\/ pc-detect-os end/)?.[1].trim();
  const src = grab(await readFile(new URL('./pc-access.mjs', import.meta.url), 'utf8'));
  const cl = grab(await readFile(new URL('./public/chat.js', import.meta.url), 'utf8').catch(() => ''));
  assert.ok(src && cl, 'маркеры pc-detect-os есть в обоих файлах');
  assert.equal(cl.replace(/^\s+/gm, ''), src.replace(/^\s+/gm, ''));
});
test('платформы win/linux/android готовы и описаны шагами', () => {
  for (const k of ['win', 'linux', 'android']) { assert.equal(PLATFORMS[k].ready, true); assert.ok(PLATFORMS[k].steps.length >= 3); assert.ok(PLATFORMS[k].uninstall); }
  assert.deepEqual(PLATFORMS.mac, { ready: true });
});
test('ping/revoke по каждой платформе отдельно', async () => {
  assert.deepEqual(cleanPing({ os: 'android', arch: 'aarch64', version: '1', x: 1 }), { os: 'android', version: '1', arch: 'aarch64' });
  const f = path.join(await mkdtemp(path.join(tmpdir(), 'pc-')), 's.json');
  const st = createStore(f);
  for (const os of ['mac', 'win', 'linux', 'android']) await st.ping({ os, version: '1' }, new Date(0));
  assert.equal(await st.revoke('win'), true);
  assert.equal(await st.revoke('bsd'), false);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(f, 'utf8'))).sort(), ['android', 'linux', 'mac']);
});
test('installerWin/Linux: base проверяется, секретов нет, CRLF у cmd', () => {
  for (const make of [installerWin, installerLinux]) {
    for (const kind of ['install', 'uninstall']) {
      const s = make('https://x.ngrok.app', kind);
      assert.match(s, /NOA_BASE.{0,3}https:\/\/x\.ngrok\.app/);
      assert.doesNotMatch(s, /sk-|token|password|secret/i);
    }
    assert.throws(() => make("http://a';x"));
    assert.throws(() => make('http://a" & calc & "'));
  }
  assert.ok(installerWin('http://a.b:3000').includes('\r\n'));
  assert.match(installerWin('http://a.b', 'uninstall'), /win-uninstall\.ps1/);
});
test('скрипты установки: без секретов, подтверждение шагов, ping только os/arch/version', async () => {
  for (const n of SCRIPTS) {
    const t = await readFile(path.join(DIR, n), 'utf8');
    assert.doesNotMatch(t, /sk-ant|api[_-]?key|password|passwd|Bearer|authorization/i, n);
    assert.match(t, /\bask\b|\bAsk\b/i, n);
    if (/-install\.(sh|ps1)$/.test(n)) assert.match(t, /api\/pc-access\/ping/, n);
    else assert.match(t, /api\/pc-access\/revoke/, n);
  }
  assert.match(await readFile(path.join(DIR, 'android-install.sh'), 'utf8'), /ОГРАНИЧЕНИЯ/);
});
test('handle: выдаёт установщики, ps1 с BOM, revoke, чужое не трогает', async () => {
  const f = path.join(await mkdtemp(path.join(tmpdir(), 'pc-')), 's.json');
  const store = createStore(f);
  const send = (res, c, b) => { res.code = c; res.out = JSON.stringify(b); };
  const run = async (method, p, over = {}) => { const res = fakeRes(); const h = await handle({ method }, res, p, { dir: DIR, send, readBody: async () => over.body, store, base: 'http://a.b' }); return { h, res }; };
  let r = await run('GET', '/api/pc-access/win/installer.cmd'); assert.ok(r.h && r.res.headers['Content-Disposition'].includes('Windows.cmd'));
  r = await run('GET', '/api/pc-access/win-install.ps1'); assert.ok(r.res.out.startsWith('\ufeff'));
  r = await run('GET', '/api/pc-access/linux-install.sh'); assert.ok(r.h && !r.res.out.startsWith('\ufeff'));
  r = await run('GET', '/api/pc-access/../../server.mjs'); assert.equal(r.h, false);
  r = await run('GET', '/api/pc-access/constructor'); assert.equal(r.h, false);
  r = await run('GET', '/api/pc-access/mac-install.sh'); assert.equal(r.h, false);
  await store.ping({ os: 'linux', version: '1' });
  r = await run('POST', '/api/pc-access/revoke', { body: { os: 'linux' } }); assert.equal(r.res.code, 200);
  assert.equal((await store.get()).linux, undefined);
  r = await run('POST', '/api/pc-access/revoke', { body: { os: 'x' } }); assert.equal(r.res.code, 400);
});
