import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
void TEST_ROOT;

const read = file => readFile(new URL(`./public/${file}`, import.meta.url), 'utf8');

// A tiny browser stand-in: enough DOM for matrix-page.js (theme attributes, one canvas, events, rAF).
function browser({ stored = null, reduced = false, hidden = false } = {}) {
  const listeners = {}, docListeners = {}, storage = new Map(stored ? [['noa-page-theme', stored]] : []);
  const frames = [];
  const grad = { addColorStop() {} };
  const ctx = { fillRect() {}, createLinearGradient: () => grad, createRadialGradient: () => grad, save() {}, restore() {}, drawImage() {}, translate() {}, rotate() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, fillText() { ctx.texts++; }, setTransform() {}, texts: 0, set fillStyle(v) { ctx.styles.push(v); }, styles: [], set font(v) {}, set strokeStyle(v) {}, set lineCap(v) {}, set lineWidth(v) {} };
  const created = [];
  const document = {
    documentElement: { dataset: {} }, hidden,
    body: { prepend(node) { created.push(node); } },
    querySelector: () => null,
    createElement: () => ({ id: '', hidden: false, width: 0, height: 0, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getContext: () => ctx }),
    addEventListener(t, f) { (docListeners[t] ||= []).push(f); },
  };
  const window = {
    innerWidth: 390, innerHeight: 844, HTMLCanvasElement: function () {},
    matchMedia: () => ({ matches: reduced, addEventListener() {} }),
    addEventListener(t, f) { (listeners[t] ||= []).push(f); },
  };
  const context = { window, document, localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) }, requestAnimationFrame: f => frames.push(f), setTimeout, clearTimeout, console };
  window.window = window;
  return { context, window, document, ctx, created, storage, frames, docListeners, fire: t => (docListeners[t] || []).forEach(f => f()) };
}

test('page theme «Матрица» ⇄ «Светлая»: default Матрица, instant switch, remembered, no rain in the light theme', async () => {
  const [code, agents] = await Promise.all([read('matrix-page.js'), read('agents.js')]);
  const b = browser();
  vm.createContext(b.context);
  vm.runInContext(code, b.context);
  assert.equal(b.document.documentElement.dataset.pageTheme, 'matrix', 'default before the first paint');
  // The real rain generator of the eye panel (agents.js exports window.NoaAgentTree).
  const generator = /window\.NoaAgentTree = \{[^}]*\};/.exec(agents)[0];
  const start = agents.indexOf('  const GLYPHS'), end = agents.indexOf(generator);
  vm.runInContext(`(() => {${agents.slice(start, end)} window.NoaAgentTree = { matrixPlan, createRain, stepRain, glyphAt };})()`, b.context);
  b.fire('DOMContentLoaded');
  assert.equal(b.created.length, 1, 'one canvas for the whole page'); assert.equal(b.created[0].id, 'page-matrix'); assert.equal(b.created[0].attrs['aria-hidden'], 'true');
  assert.equal(b.window.noaPageTheme.get(), 'matrix');
  assert.equal(b.window.noaPageTheme.running(), true, 'rain animates in Матрица');
  assert.ok(b.window.__pageMatrixFrames >= 1);
  // Frames are capped (~20 fps): two rAF ticks 10 ms apart draw nothing new.
  const before = b.window.__pageMatrixFrames; b.frames.shift()(1000); b.frames.shift()(1010); b.frames.shift()(1030);
  assert.equal(b.window.__pageMatrixFrames, before + 1, 'one frame per ≥ 50 ms');
  b.frames.shift()(1051); assert.equal(b.window.__pageMatrixFrames, before + 2);
  // Dimmed rain: heads ≤ 0.25 alpha, tails ≤ 0.3.
  for (const style of b.ctx.styles.filter(s => s.startsWith('rgba(142'))) assert.ok(Number(/, ([\d.]+)\)$/.exec(style)[1]) <= 0.25, style);
  // Switch cycles Матрица → Светлая Матрица → Светлая → Матрица (via the appearance select, theme-select.js
  // forwards it to window.noaPageTheme.set): canvas and rain stop in the legacy «Светлая Матрица»
  // (kept only for the old toggle, now blanked), the sky animates in «Светлая».
  b.window.noaPageTheme.set('lightmatrix');
  assert.equal(b.document.documentElement.dataset.pageTheme, 'lightmatrix'); assert.equal(b.storage.get('noa-page-theme'), 'lightmatrix');
  assert.equal(b.created[0].hidden, true); assert.equal(b.window.noaPageTheme.running(), false, 'legacy lightmatrix is blanked: no rain, no sun');
  const frozen = b.window.__pageMatrixFrames; while (b.frames.length) b.frames.shift()(4000 + Math.random());
  assert.equal(b.window.__pageMatrixFrames, frozen, 'no frames in lightmatrix');
  // Switch → light: instant, remembered, canvas shows the sky (sun + clouds).
  b.window.noaPageTheme.set('light');
  assert.equal(b.document.documentElement.dataset.pageTheme, 'light'); assert.equal(b.storage.get('noa-page-theme'), 'light');
  assert.equal(b.created[0].hidden, false); assert.equal(b.window.noaPageTheme.running(), true, 'sky animates in light');
  b.window.noaPageTheme.set('matrix'); assert.equal(b.document.documentElement.dataset.pageTheme, 'matrix'); assert.equal(b.window.noaPageTheme.running(), true);
  // #99/#102: under the geo/brazilpasport variant the page shows its own full-page background —
  // the «Матрица» rain must not run there, and comes back once the variant is «Матрица» again.
  b.document.documentElement.dataset.theme = 'geo';
  b.window.noaPageTheme.set('matrix');
  assert.equal(b.window.noaPageTheme.running(), false, 'no rain under the «Гео» variant');
  b.document.documentElement.dataset.theme = 'matrix';
  b.window.noaPageTheme.set('matrix');
  assert.equal(b.window.noaPageTheme.running(), true, 'rain is back under the «Матрица» variant');
  // A remembered «Светлая» is applied before the page draws; hidden tab and reduced motion: no animation.
  const light = browser({ stored: 'light' }); vm.createContext(light.context); vm.runInContext(code, light.context);
  assert.equal(light.document.documentElement.dataset.pageTheme, 'light');
  const calm = browser({ reduced: true }); vm.createContext(calm.context); vm.runInContext(code, calm.context);
  vm.runInContext(`(() => {${agents.slice(start, end)} window.NoaAgentTree = { matrixPlan, createRain, stepRain, glyphAt };})()`, calm.context);
  calm.fire('DOMContentLoaded');
  assert.equal(calm.window.noaPageTheme.running(), false, 'prefers-reduced-motion: static frame only'); assert.equal(calm.window.__pageMatrixFrames, 1);
  b.document.hidden = true; b.fire('visibilitychange'); assert.equal(b.window.noaPageTheme.running(), false, 'paused in a hidden tab');
  b.document.hidden = false; b.fire('visibilitychange'); assert.equal(b.window.noaPageTheme.running(), true);
});

test('markup: theme set before the first paint, the variant/mode pickers live in the appearance settings, styles keep the logo and let only light variants repaint the eye block', async () => {
  const [html, css] = await Promise.all([read('index.html'), read('matrix-page.css')]);
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(head.indexOf('<script src="/matrix-page.js?v=') < /<link rel="stylesheet" href="\/style\.css(\?v=\d+)?">/.exec(head).index, 'synchronous, before styles');
  assert.doesNotMatch(/<script src="\/matrix-page\.js[^>]*>/.exec(head)[0], /defer|async/);
  assert.match(head, /<link rel="stylesheet" href="\/matrix-page\.css\?v=\d+">/);
  // owner, #99/#102: the browser checkbox was replaced by a единый selector of three themes (Матрица/Гео/Brasil
  // passport) plus a light/dark switch, both inside #appearance-settings (☰ drawer → Студия → Оформление).
  const appearance = /<section id="appearance-settings"[\s\S]*?<\/section>/.exec(html)[0];
  assert.match(appearance, /<select id="theme-variant-select">/, 'the variant picker (Матрица/Гео/Brasil passport)');
  assert.match(appearance, /<input id="theme-mode-toggle" type="checkbox"/, 'the light/dark switch');
  assert.match(css, /html\[data-page-theme=lightmatrix\] #page-matrix\{display:none\}/);
  assert.match(css, /#page-matrix\{position:fixed;inset:0;[^}]*z-index:-1;pointer-events:none/);
  assert.doesNotMatch(css, /platform-logo/, 'the theme never touches the logo');
  // #99/#102: the eye block gets its own background per page theme — dark in «Матрица»,
  // light in lightmatrix/light (geo/brazilpasport paint it themselves via --eye-base, see their own css).
  assert.match(css, /html\[data-page-theme=matrix\] \.agent-tree\{background:#010703\}/, 'the eye block keeps its own dark background in «Матрица»');
  assert.match(css, /html\[data-page-theme=lightmatrix\] \.agent-tree,html\[data-page-theme=light\] \.agent-tree\{--eye-base:#ecf4ee/, 'light variants repaint the eye block to match their palette');
});
