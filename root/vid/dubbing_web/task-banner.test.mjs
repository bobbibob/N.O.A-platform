import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Standalone unit coverage for task-banner.js (#45 unification, Техник condition 3): escText's
// escaping and the cover/IG URL allowlists, loaded without tasks.js/chat.js so a regression here
// can't hide behind their own assertions.
void TEST_ROOT;
const bannerSource = await readFile(new URL('./public/task-banner.js', import.meta.url), 'utf8');

function load() {
  const window = {};
  const document = { addEventListener() {} };
  const sandbox = vm.createContext({ window, document, console });
  vm.runInContext(bannerSource, sandbox);
  return window.NoaTaskProgress;
}

test('window.NoaTaskProgress keeps its exact signature', () => {
  const api = load();
  assert.deepEqual(Object.keys(api).sort(), ['bar', 'escText', 'openGroups', 'progressHtml', 'saveOpenGroups', 'setServerNow']);
  assert.equal(typeof api.progressHtml, 'function');
  // openGroups is a Set from the vm sandbox's own realm, so `instanceof Set` (this file's Set) never matches — duck-type it instead.
  assert.equal(Object.prototype.toString.call(api.openGroups), '[object Set]');
  assert.equal(typeof api.openGroups.has, 'function');
});

test('escText escapes &<>"\' in every label reachable from progressHtml', () => {
  const api = load();
  const payload = `<img src=x onerror=alert(1)>&'"`;
  const task = { id: 't', progress: 10, groups: [{ id: 'g', title: payload, state: payload,
    items: [{ name: payload, status: payload, note: payload }] }] };
  const html = api.progressHtml(task, new Set(['t:*', 't:g']));
  assert.doesNotMatch(html, /<img/, 'raw tag must never reach the DOM');
  // "onerror=alert(1)" is expected to survive as inert escaped text (< > are escaped, so it can't form a tag) — not a real sink.
  const escaped = '&lt;img src=x onerror=alert(1)&gt;&amp;&#39;&quot;';
  const occurrences = html.split(escaped).length - 1;
  // title, state, item name (×2: visible text + aria-label), status, note → at least 5 escaped copies.
  assert.ok(occurrences >= 5, `expected the escaped payload at least 5 times, got ${occurrences}`);
});

test('escText escapes quotes inside attribute values, not just text nodes', () => {
  const api = load();
  const task = { id: 't', groups: [{ id: 'g', title: 'a"b', cover: '/api/covers/AAAAAAAAAAA/main.jpg', items: [] }] };
  const html = api.progressHtml(task, new Set(['t:*']));
  assert.doesNotMatch(html, /data-label="a"b"/, 'an unescaped quote would break out of the attribute');
  assert.match(html, /data-label="a&quot;b"/);
});

test('cover URLs are only accepted for our own /api/covers/<11-char-id>/<code>.jpg shape', () => {
  const api = load();
  const good = '/api/covers/FP6hXLUZTxo/main.jpg';
  const bad = ['https://evil.example/x.jpg', '/api/covers/FP6hXLUZTxo/../main.jpg', '/api/covers/short/main.jpg', 'javascript:alert(1)'];
  for (const cover of [good, ...bad]) {
    const html = api.progressHtml({ id: 't', groups: [{ id: 'g', title: 'v', cover, items: [] }] }, new Set(['t:*']));
    if (cover === good) assert.match(html, /class="task-cover"/, cover);
    else assert.doesNotMatch(html, /class="task-cover"/, cover);
  }
});

test('Instagram ids: 15-25 digits (optionally two parts joined by _) are accepted, everything else is dropped', () => {
  const api = load();
  const good = ['123456789012345', '123456789012345_987654321098765'];
  const bad = ['12345678901234', '1'.repeat(26), '123456789012345_', 'abc123456789012'];
  for (const ig of [...good, ...bad]) {
    const html = api.progressHtml({ id: 't', groups: [{ id: 'g', title: 'v', ig, items: [] }] }, new Set(['t:*']));
    if (good.includes(ig)) assert.match(html, /data-ig="/, ig);
    else assert.doesNotMatch(html, /data-ig="/, ig);
  }
});

test('setServerNow feeds the "+N за 30 минут" freshness window used by progressHtml', () => {
  const api = load();
  const now = Date.parse('2026-10-19T12:00:00Z');
  api.setServerNow(now);
  const recent = new Date(now - 5 * 60 * 1000).toISOString();
  const stale = new Date(now - 60 * 60 * 1000).toISOString();
  const task = { id: 't', groups: [{ id: 'g', title: 'v', items: [{ name: 'a', done_at: recent }, { name: 'b', done_at: stale }] }] };
  const html = api.progressHtml(task, new Set(['t:*', 't:g']));
  assert.match(html, /task-group-recent[^]*\+1</);
});
