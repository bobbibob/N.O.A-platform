import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

void TEST_ROOT;
test('emoji data: local Unicode/CLDR set, WhatsApp-like categories, ru/en search names, skin tones, licence alongside', async () => {
  const data = JSON.parse(await readFile(new URL('./public/emoji-data.json', import.meta.url), 'utf8'));
  assert.deepEqual(data.groups.map(g => g.id), ['smileys', 'animals', 'food', 'travel', 'activities', 'objects', 'symbols', 'flags']);
  const all = data.groups.flatMap(g => g.emoji);
  assert.ok(all.length > 1800, `${all.length} emoji`);
  assert.equal(new Set(all.map(r => r[0])).size, all.length, 'each emoji once');
  assert.ok(all.some(r => r[0] === '😀' && /улыб/.test(r[2]) && /grin/.test(r[3])), 'ru and en names');
  assert.ok(all.find(r => r[0] === '👍')[1] === 1 && all.find(r => r[0] === '😀')[1] === 0, 'skin tone only where Unicode has it');
  assert.ok(!all.some(r => /[\u{1F3FB}-\u{1F3FF}]/u.test(r[0])), 'tone variants are produced on the client, not stored');
  assert.ok(all.some(r => r[0] === '🇷🇺') && all.some(r => r[0] === '🫨'), 'flags and Emoji 15 present');
  assert.equal(data.tones.length, 5);
  assert.match(await readFile(new URL('./public/emoji-data.LICENSE.txt', import.meta.url), 'utf8'), /UNICODE LICENSE V3/);
  const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="chat-emoji-button"/); assert.match(html, /\/emoji\.js\?v=\d+/);
  assert.doesNotMatch(await readFile(new URL('./public/emoji.js', import.meta.url), 'utf8'), /https?:\/\//, 'no external CDN');
});

test('lone emoji messages (1–3) are detected for the large size; text with emoji is not', async () => {
  const window = {};
  vm.runInNewContext(await readFile(new URL('./public/emoji.js', import.meta.url), 'utf8'), { window, document: { querySelector: () => null }, matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null }, Intl });
  const only = window.noaEmojiOnly;
  assert.equal(only('😂'), 1); assert.equal(only(' 👍🏽 '), 1); assert.equal(only('👨‍👩‍👧'), 1); assert.equal(only('🇷🇺🎉'), 2); assert.equal(only('❤️❤️❤️'), 3);
  assert.equal(only('😂😂😂😂'), 0, 'four and more — normal size'); assert.equal(only('привет 😂'), 0); assert.equal(only('123'), 0); assert.equal(only(''), 0);
});

function harness(src, { coarse, phoneClass }) {
  const handlers = {}, on = name => (type, fn) => { (handlers[name + ':' + type] ||= []).push(fn); };
  const store = new Map();
  const cls = () => { const set = new Set(); return { add: (...c) => c.forEach(x => set.add(x)), remove: (...c) => c.forEach(x => set.delete(x)), toggle: (c, v) => (v ?? !set.has(c)) ? set.add(c) : set.delete(c), contains: c => set.has(c) }; };
  const formEl = { addEventListener: on('form'), classList: cls(), append: p => { input.movedAfter = p; } };
  const document = { activeElement: null, documentElement: { classList: { contains: c => c === 'chat-phone' && phoneClass } }, addEventListener: on('document'), createElement: () => ({}) };
  const input = { value: 'привет мир', selectionStart: 7, selectionEnd: 7, maxLength: 8000, focused: 0, blurred: 0,
    setRangeText(t, s, e) { this.value = this.value.slice(0, s) + t + this.value.slice(e); this.selectionStart = this.selectionEnd = s + t.length; },
    dispatchEvent() {}, focus() { this.focused++; document.activeElement = input; handlers['input:focus']?.forEach(f => f()); }, blur() { this.blurred++; document.activeElement = null; }, addEventListener: on('input'),
    closest: sel => sel === 'form' ? formEl : { after: p => { input.movedAfter = p; } } };
  const panel = { hidden: true, addEventListener: on('panel'), contains: t => t === 'inside', replaceChildren() {}, querySelectorAll: () => [], classList: cls(), style: { setProperty() {} } };
  const button = { setAttribute() {}, classList: cls(), addEventListener: on('button'), contains: t => t === 'button', textContent: '😊' };
  document.querySelector = s => ({ '#chat-emoji-button': button, '#chat-emoji-panel': panel, '#chat-input': input })[s] || null;
  document.activeElement = input;
  const window = { innerWidth: 412, innerHeight: 915, addEventListener: on('window') };
  vm.runInNewContext(src, { window, document, matchMedia: () => ({ matches: coarse }), localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, Intl, Event: class { constructor(t) { this.type = t; } },
    fetch: () => new Promise(() => {}) });
  return { handlers, store, input, panel, button, formEl, document, window };
}

test('emoji panel: phone — takes the keyboard place (8 columns, whole rows, categories below), ⌨️/tap on input brings the keyboard back', async () => {
  const src = await readFile(new URL('./public/emoji.js', import.meta.url), 'utf8');
  assert.match(src, /pointerdown', keepFocus\)/, 'taps on the panel do not steal focus');
  assert.match(src, /alina-emoji-kbd-v1/, 'keyboard height is remembered');
  const css = await readFile(new URL('./public/chat-layout.css', import.meta.url), 'utf8');
  assert.match(css, /\.emoji-panel\.emoji-dock\{position:relative;[^}]*border-radius:0/, 'docked in the form flow, not over the messages');
  assert.match(css, /\.emoji-dock \.emoji-grid\{grid-template-columns:repeat\(8,/, '8 columns');
  assert.match(css, /\.emoji-dock \.emoji-cell\{[^}]*aspect-ratio:1\/1/, 'square cells');
  assert.match(css, /\.emoji-tabs\{order:2/, 'categories at the bottom'); assert.match(css, /\.emoji-body\{[^}]*overflow-y:auto/);
  assert.match(css, /\.emoji-search\{[^}]*height:32px/, 'compact search');
  const h = harness(src, { coarse: true, phoneClass: true });
  assert.equal(h.input.movedAfter, h.panel, 'panel goes last in the form, under the input row');
  h.window.noaEmoji.insert('😀'); assert.equal(h.input.value, 'привет 😀мир');
  h.window.noaEmoji.open();
  assert.equal(h.panel.hidden, false); assert.ok(h.panel.classList.contains('emoji-dock'), 'docked'); assert.ok(h.formEl.classList.contains('emoji-docked'));
  assert.equal(h.input.blurred, 1, 'the keyboard hides — the panel stands in for it'); assert.equal(h.button.textContent, '⌨️');
  const before = h.input.focused; h.window.noaEmoji.insert('🎉');
  assert.equal(h.input.value, 'привет 😀🎉мир'); assert.equal(h.input.focused, before, 'inserting does not pop the keyboard');
  assert.deepEqual(JSON.parse(h.store.get('noa-emoji-recent-v1')), ['🎉', '😀'], 'last used first');
  h.handlers['document:pointerdown'][0]({ target: 'messages' }); assert.equal(h.panel.hidden, false, 'docked panel stays while the chat is scrolled');
  h.handlers['form:submit'][0](); assert.equal(h.panel.hidden, false, 'stays after sending, as in WhatsApp');
  h.input.focus(); assert.equal(h.panel.hidden, true, 'tap on the input: keyboard replaces the panel'); assert.equal(h.button.textContent, '😊');
  h.window.noaEmoji.open(); h.handlers['button:click'][0]();
  assert.equal(h.panel.hidden, true); assert.equal(h.document.activeElement, h.input, '⌨️ brings the keyboard back');
});

test('emoji panel: desktop — popup over the messages, keeps input focus, closes outside/Esc/send', async () => {
  const src = await readFile(new URL('./public/emoji.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('./public/chat-layout.css', import.meta.url), 'utf8');
  assert.match(css, /\.emoji-panel\{position:absolute;[^}]*bottom:calc\(100% - 2px\)/, 'popup above the input');
  const h = harness(src, { coarse: false, phoneClass: false });
  h.window.noaEmoji.open();
  assert.equal(h.panel.hidden, false); assert.ok(!h.panel.classList.contains('emoji-dock')); assert.equal(h.input.blurred, 0, 'desktop keeps focus');
  assert.equal(h.button.textContent, '😊');
  h.window.noaEmoji.insert('😀'); assert.equal(h.input.value, 'привет 😀мир'); assert.equal(h.document.activeElement, h.input);
  h.handlers['document:pointerdown'][0]({ target: 'inside' }); assert.equal(h.panel.hidden, false, 'tap inside keeps it');
  h.handlers['document:pointerdown'][0]({ target: h.input }); assert.equal(h.panel.hidden, false, 'tap on the input keeps it');
  h.input.focus(); assert.equal(h.panel.hidden, false, 'focusing the input does not close the desktop popup');
  h.handlers['document:pointerdown'][0]({ target: 'messages' }); assert.equal(h.panel.hidden, true, 'tap outside closes');
  h.window.noaEmoji.open(); h.handlers['document:keydown'][0]({ key: 'Escape', stopPropagation() {}, preventDefault() {} }); assert.equal(h.panel.hidden, true, 'Esc closes');
  h.window.noaEmoji.open(); h.handlers['form:submit'][0](); assert.equal(h.panel.hidden, true, 'sending closes');
});
