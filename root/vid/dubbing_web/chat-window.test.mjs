import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
void TEST_ROOT;

// owner, 6 Oct 2026: the drawer does not open by itself; the chat is a desktop window (move, resize, tear a tab off).
test('chat window: no auto drawer, move/resize/tear-off wired and served', async t => {
  const read = file => readFile(new URL(`./public/${file}`, import.meta.url), 'utf8');
  const [chat, html, js, css] = await Promise.all([read('chat.js'), read('index.html'), read('chat-window.js'), read('chat-window.css')]);
  const openChat = chat.slice(chat.indexOf('async function openChat('), chat.indexOf('async function openChat(') + 400);
  assert.doesNotMatch(openChat, /toggleDrawer\(true\)/, 'opening the chat does not open the drawer');
  assert.match(html, /<script src="\/chat-window\.js\?v=\d+" defer><\/script>(?:<script src="\/chat-cache\.js\?v=\d+" defer><\/script>)?<script src="\/chat\.js\?v=\d+" defer><\/script>/, 'chat-window.js before chat.js');
  assert.match(html, /<link rel="stylesheet" href="\/chat-window\.css\?v=\d+">/);
  assert.match(chat, /window\.noaOpenRoom = id => openRoom\(id\)/);
  assert.match(chat, /chat-solo'\) \? 'noa-chat-open-tabs-solo-v1'/, 'a torn-off window keeps its own tabs');
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) assert.match(js, new RegExp(`'${dir}'`));
  assert.match(js, /window\.open\(`\/\?chat-window=\$\{encodeURIComponent\(id\)\}`/);
  assert.match(js, /\^\(ses_\[A-Za-z0-9_\]\{6,80\}\|room_\[a-f0-9-\]\{36\}\)\$/, 'only a valid chat id opens a window');
  // D-052: pointer:fine заменён на min-height:500px — планшеты с тачем получают окно, телефон в ландшафте (высота < 500) остаётся во весь экран.
  assert.match(css, /@media \(min-width:761px\) and (?:\(pointer:fine\)|\(min-height:500px\))/, 'phones keep the full-screen chat');
  assert.doesNotMatch(css + js, /platform-logo/, 'the mandatory logo is not touched');
  const server = createApp({ store: new MemoryQueueStore() });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [path, type] of [['/chat-window.js', 'text/javascript'], ['/chat-window.css', 'text/css']]) {
    const response = await fetch(base + path); assert.equal(response.status, 200, path); assert.equal(response.headers.get('content-type').split(';')[0], type);
  }
});
