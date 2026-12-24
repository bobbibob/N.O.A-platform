import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
void TEST_ROOT;

// Chat background (owner, 6 Oct 2026): the theme colour + the platform seal as a blurred ~10 % watermark in the centre,
// fixed while messages scroll, never catching taps; the mandatory header/tab logo stays as it is (logo.test.mjs).
// D-049: знак перевыпущен 15.10.2026 по решению владельца («печать в чате более блеклой», OWNER-DECISIONS) — эталон обновлён.
const WATERMARK_SHA = 'aa68417b543ca8580c9311b7ae4862ce7facab2eaac7231df8afe38bdc670400';

test('web chat is translucent without a watermark (owner 06.10; the Android app keeps the seal background)', async t => {
  const read = file => readFile(new URL(`./public/${file}`, import.meta.url));
  const [cssRaw, html, mark] = await Promise.all([read('chat-bg.css').then(String), read('index.html').then(String), read('chat-watermark.webp')]);
  const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '');   // rules only, not the comments
  assert.match(html, /<link rel="stylesheet" href="\/chat-bg\.css\?v=\d+">/);
  assert.match(css, /:is\(#chat-messages,#room-messages\)\{background:transparent url\(\/chat-watermark\.webp(?:\?v=\d+)?\) center\/min\(62%,340px\) no-repeat !important\}/, 'one rule for the agent chat and the rooms');
  assert.match(css, /\.chat-dialog\{background:color-mix\(in srgb,var\(--paper,#fafbf7\) \d+%,transparent\)/, 'light: translucent window');
  assert.match(css, /html\[data-page-theme=matrix\] \.chat-dialog\{background:color-mix\(in srgb,#0f1a15 \d+%,transparent\)/, 'matrix: the rain shows through');
  assert.match(css, /chat-watermark\.webp/, 'faint static watermark approved by owner 14.10');
  assert.doesNotMatch(css, /pointer-events/, 'no overlay element');
  assert.doesNotMatch(css, /platform-logo/, 'the mandatory logo is not touched');
  assert.equal(createHash('sha256').update(mark).digest('hex'), WATERMARK_SHA, 'the watermark made from brand/logo-seal-512.png (blur ≈ 6 px, 10 %)');
  assert.equal(mark.subarray(8, 12).toString(), 'WEBP');
  const server = createApp({ store: new MemoryQueueStore() });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [path, type] of [['/chat-bg.css', 'text/css'], ['/chat-watermark.webp', 'image/webp']]) {
    const response = await fetch(base + path); assert.equal(response.status, 200, path); assert.equal(response.headers.get('content-type').split(';')[0], type);
  }
});
