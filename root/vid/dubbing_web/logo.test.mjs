import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
void TEST_ROOT;

// Platform logo «Novus Ordo Agentum» (Robert, 6 Oct 2026): mandatory in the web — must be present, visible and unchanged.
const SHA = { 'logo-seal.svg': '8291272e1cb7a9f40eec0b64a9ca0ffcf763b57eb268cc8fa5dacadd7ea6aa75', 'logo-seal-small.svg': '5cd9be658614889eb5da0fd000c8dceb63b69c69ecec47aa3482d7ded39e38fb' };

test('platform logo: header, favicon, PWA icons and chat tab; files unchanged; nothing hides it', async t => {
  const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
  const header = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)[1];
  const img = /<img id="platform-logo"[^>]*>/.exec(header)?.[0];
  assert.ok(img, 'logo in the header'); assert.match(img, /src="\/logo-seal\.svg\?v=\d+"/); assert.match(img, /alt="Novus Ordo Agentum"/);
  assert.doesNotMatch(img, /\bhidden\b|display\s*:\s*none|visibility|opacity/);
  // D-047: подпись «СЕТЬ АГЕНТОВ» из шапки убрана (#83: логотип → чат координатора → кнопки модулей); логотип — первый слева после ☰.
  assert.match(header, /^<button id="topbar-menu"[^>]*>[^<]*<\/button>(?:<!--[^>]*-->)?<a id="platform-logo-home"/, 'logo first in the header, right after the menu button');
  // A tap on the logo opens the main page (header link and chat-tab logo → window.noaGoHome).
  assert.match(header, /<a id="platform-logo-home" class="platform-logo-link" href="\/"[^>]*><img id="platform-logo"/, 'header logo is a link to the main page');
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/logo-seal-small\.svg\?v=\d+">/);
  const css = (await Promise.all(['chat-layout.css', 'style.css', 'mobile.css', 'chat.css', 'chat-media.css'].map(f => readFile(new URL(`./public/${f}`, import.meta.url), 'utf8').catch(() => '')))).join('\n');
  for (const rule of css.matchAll(/([^{}]*platform-logo[^{}]*)\{([^}]*)\}/g)) {
    assert.doesNotMatch(rule[2], /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])/, `CSS must not hide the logo: ${rule[1]}`);
    const size = /width\s*:\s*(\d+)px/.exec(rule[2]); if (size) assert.ok(Number(size[1]) >= 16, 'not shrunk to invisible');
  }
  const chat = await readFile(new URL('./public/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /session\.kind === 'chat'\) \{ const logo = document\.createElement\('img'\); logo\.className = 'platform-logo-small'; logo\.src = '\/logo-seal-small\.svg/, 'chat tab: small logo instead of 💬');
  assert.match(chat, /logo\.addEventListener\('click', event => \{ event\.preventDefault\(\); event\.stopPropagation\(\); window\.noaGoHome\?\.\(\); \}\)/, 'tab logo → main page');
  assert.match(chat, /querySelector\('#platform-logo-home'\)\?\.addEventListener\('click', event => \{ event\.preventDefault\(\); window\.noaGoHome\(\); \}\)/, 'header logo → main page');
  assert.match(chat, /window\.noaGoHome = \(\) => \{\n    if \(dialog\.open\) dialog\.close\(\);/, 'main page = chat closed');
  for (const [file, sha] of Object.entries(SHA)) assert.equal(createHash('sha256').update(await readFile(new URL(`./public/${file}`, import.meta.url))).digest('hex'), sha, `${file} unchanged`);
  const server = createApp({ store: new MemoryQueueStore() });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const file of Object.keys(SHA)) { const r = await fetch(`${base}/${file}`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type').split(';')[0], 'image/svg+xml'); }
  const manifest = await (await fetch(base + '/manifest.webmanifest')).json();
  assert.equal(manifest.theme_color, '#1b2420'); assert.ok(manifest.icons.some(i => i.src.startsWith('/logo-seal.svg')));
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'));
});
