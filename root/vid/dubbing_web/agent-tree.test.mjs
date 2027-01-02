import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Load the real browser script; without the DOM it only exports its pure model/layout functions.
async function tree() {
  const window = {};
  vm.runInNewContext(await readFile(new URL('./public/agents.js', import.meta.url), 'utf8'), { window, document: { querySelector: () => null } });
  return window.NoaAgentTree;
}
const real = async () => JSON.parse(await readFile(new URL('./test-fixtures/sessions-20261005.json', import.meta.url), 'utf8'));

test('tree from the real /api/chat/sessions: trunk = main agent, 20 of its subagents in the crown, 10 root branches, every agent once', async () => {
  const { buildTree } = await tree();
  const listed = await real();
  const t = buildTree(listed);
  assert.equal(t.core.id, listed.main_id);
  assert.equal(t.count, 31);
  assert.equal(t.coreChildren.length, 20);
  assert.equal(t.branches.length, 10);
  const ids = [t.core.id, ...t.coreChildren.map(c => c.agent.id), ...t.branches.flatMap(b => [b.agent.id, ...b.twigs.map(c => c.agent.id)])];
  assert.equal(ids.length, 31); assert.equal(new Set(ids).size, 31, 'each agent exactly once');
  assert.ok(!ids.some(id => listed.sessions.find(s => s.id === id).kind === 'chat'), 'plain chats are not in the tree');
});

test('orphans and nested subagents: unknown parent -> own branch; sub-subagent -> deeper twig; cycles do not hang', async () => {
  const { buildTree } = await tree();
  const t = buildTree({ main_id: 'ses_main', sessions: [
    { id: 'ses_main', kind: 'agent', title: 'координатор' },
    { id: 'ses_a', kind: 'agent', title: 'A' },
    { id: 'ses_a1', kind: 'subagent', title: 'A1', parent_id: 'ses_a' },
    { id: 'ses_a11', kind: 'subagent', title: 'A11', parent_id: 'ses_a1' },
    { id: 'ses_orphan', kind: 'subagent', title: 'Сирота', parent_id: 'ses_gone' },
    { id: 'ses_x', kind: 'subagent', title: 'X', parent_id: 'ses_y' }, { id: 'ses_y', kind: 'subagent', title: 'Y', parent_id: 'ses_x' },
    { id: 'ses_chat', kind: 'chat', title: 'Чат' },
  ] });
  const a = t.branches.find(b => b.agent.id === 'ses_a');
  assert.equal(JSON.stringify(a.twigs.map(c => [c.agent.id, c.depth])), JSON.stringify([['ses_a1', 1], ['ses_a11', 2]]));   // vm realm: compare as JSON
  assert.ok(t.branches.some(b => b.agent.id === 'ses_orphan'), 'orphan grows from the trunk');
  assert.equal(t.count, 7);
  const shown = [t.core.id, ...t.coreChildren.map(c => c.agent.id), ...t.branches.flatMap(b => [b.agent.id, ...b.twigs.map(c => c.agent.id)])];
  assert.equal(JSON.stringify([...shown].sort()), JSON.stringify(['ses_a', 'ses_a1', 'ses_a11', 'ses_main', 'ses_orphan', 'ses_x', 'ses_y']), 'everybody is on the tree (cycle members too)');
});

// Synthetic registry on top of the real one: root agents with 2 / 6 / 15 subagents, a nested one and an orphan.
const withSubagents = async () => {
  const data = await real();
  const roots = data.sessions.filter(s => s.kind === 'agent' && s.id !== data.main_id).slice(0, 3);
  [2, 6, 15].forEach((n, k) => { for (let i = 0; i < n; i++) data.sessions.push({ id: `ses_s${k}_${i}`, kind: 'subagent', parent_id: roots[k].id, title: `Подагент ${k}.${i}`, status: i % 3 ? 'idle' : 'running' }); });
  data.sessions.push({ id: 'ses_nested', kind: 'subagent', parent_id: 'ses_s0_0', title: 'Под-подагент' }, { id: 'ses_orphan', kind: 'subagent', parent_id: 'ses_gone', title: 'Сирота' });
  return data;
};
const everyoneOnce = (map, tree) => {
  const ids = [];
  // An unfolded toggle ("−") does not hold agents itself: they are on the ring.
  for (const n of map.nodes) if (n.agent) ids.push(n.agent.id); else if (!(n.toggle && n.expanded)) ids.push(...n.more.map(a => a.id));
  assert.equal(ids.length, tree.count, 'every agent is shown once (as a bulb or inside a "+N")');
  assert.equal(new Set(ids).size, ids.length);
};
for (const compact of [false, true]) test(`eye layout${compact ? ' (phone 390 px)' : ' (desktop)'}: pupil = main agent, roots on the first circle, everyone once, no overlapping tap targets, ≥ 40 px for a finger`, async () => {
  const { buildTree, eyeLayout, EYE_PHOTO } = await tree();
  for (const data of [await real(), await withSubagents()]) {
    for (const expandInner of [false, true]) {
    const t = buildTree(data), map = eyeLayout(t, { compact, expandInner, showAll: false });
    const core = map.nodes.find(n => n.role === 'core');
    assert.equal(core.agent.id, data.main_id, 'the pupil is the main agent');
    // The photo's pupil lies exactly under the main agent.
    const s = map.photo.width / EYE_PHOTO.width;
    assert.ok(Math.abs(map.photo.x + EYE_PHOTO.cx * s - core.x) < 0.5 && Math.abs(map.photo.y + EYE_PHOTO.cy * s - core.y) < 0.5, 'photo pupil under the core');
    assert.equal(map.nodes.filter(n => n.role === 'root').length, t.branches.length, 'one bulb per root agent');
    everyoneOnce(map, t);
    for (const n of map.nodes) assert.ok(n.x - n.hit >= -0.5 && n.x + n.hit <= map.width + 0.5 && n.y - n.hit >= -0.5 && n.y + n.hit <= map.height + 0.5, `inside the view: ${n.agent?.title || n.id}`);
    for (let i = 0; i < map.nodes.length; i++) for (let j = i + 1; j < map.nodes.length; j++) {
      const a = map.nodes[i], b = map.nodes[j];
      if (a.role === 'core' || b.role === 'core') continue;
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.hit + b.hit - 0.5, `tap targets overlap: ${a.agent?.title || a.id} / ${b.agent?.title || b.id}`);
    }
    for (const n of map.nodes) if (n.role !== 'core') assert.ok(Math.hypot(n.x - core.x, n.y - core.y) >= map.photo.pupil + n.hit, 'nothing on the pupil');
    const scale = map.minShown / map.width;
    for (const n of map.nodes) assert.ok(2 * n.hit * scale >= (compact ? 40 : 40), `tap target ≥ 40 px: ${n.role}`);
    // Roots: evenly on an ellipse around the pupil, first one straight above.
    const roots = map.nodes.filter(n => n.role === 'root');
    assert.ok(roots[0].y < core.y && Math.abs(roots[0].x - core.x) < 1, 'first root above the pupil');
    // Subagents continue their agent's ray (further out, same direction).
    for (const n of map.nodes.filter(n => n.role === 'fan' || n.role === 'more' && n.parent !== core.id)) {
      const parent = map.nodes.find(m => m.id === n.parent);
      const d = Math.hypot(n.x - core.x, n.y - core.y), dp = Math.hypot(parent.x - core.x, parent.y - core.y);
      const cos = ((n.x - core.x) * (parent.x - core.x) + (n.y - core.y) * (parent.y - core.y)) / (d * dp);
      assert.ok(d > dp && cos > 0.8, `subagent beyond its agent on the same ray: ${n.agent?.title || n.id}`);
    }
    assert.equal(map.threads.length, map.nodes.length - 1, 'one thread to every bulb');
    for (const th of map.threads) assert.match(th.d, /^M [\d.-]+ [\d.-]+ Q [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+$/);
    }
  }
});

test('eye layout: the main agent\'s 20 old subagents are folded into "+20" by default and unfold on tap; a big group overflows into "+N"', async () => {
  const { buildTree, eyeLayout } = await tree();
  const real20 = buildTree(await real());
  for (const compact of [false, true]) {
    const folded = eyeLayout(real20, { compact, showAll: false });
    const toggle = folded.nodes.find(n => n.toggle);
    assert.ok(toggle && toggle.more.length === 20 && !toggle.expanded, '"+20" next to the pupil');
    assert.equal(folded.nodes.filter(n => n.role === 'inner').length, 0, 'nothing else around the iris by default');
    const open = eyeLayout(real20, { compact, expandInner: true, showAll: false });
    const ring = open.nodes.filter(n => n.role === 'inner').length, rest = open.nodes.filter(n => n.role === 'more' && !n.toggle).reduce((a, n) => a + n.more.length, 0);
    assert.equal(ring + rest, 20, 'unfolded: all 20 on the ring or in a "+N" list');
    if (!compact) assert.ok(ring >= 15, `desktop shows most of them (${ring})`);
    everyoneOnce(open, real20);
  }
  const big = eyeLayout(buildTree(await withSubagents()), { compact: true, showAll: false });
  assert.ok(big.nodes.some(n => n.role === 'more' && !n.toggle && n.more.some(a => a.id.startsWith('ses_s2_'))), '15 subagents do not fit: "+N"');
  assert.ok(big.nodes.some(n => n.role === 'root' && n.agent.id === 'ses_orphan'), 'orphan is a root agent of its own');
});

test('bulb colour by status: running green, idle/interrupted red, queue/permission yellow, error red with a mark; activity fallback', async () => {
  const { bulbState, responsibility } = await tree();
  assert.equal(bulbState({ id: 'a', status: 'running' }), 'on');
  assert.equal(bulbState({ id: 'a', status: 'idle' }), 'off');
  assert.equal(bulbState({ id: 'a', status: 'interrupted' }), 'off');
  assert.equal(bulbState({ id: 'a', status: 'queued' }), 'wait');
  assert.equal(bulbState({ id: 'a', status: 'approval' }), 'wait');
  assert.equal(bulbState({ id: 'a', status: 'error' }), 'error');
  assert.equal(bulbState({ id: 'a' }, { a: true }), 'on', 'older server: activity map');
  assert.equal(bulbState({ id: 'a' }, { a: false }), 'off');
  // Responsibility: instructions first meaningful line -> title after "—" -> nothing (UI shows a hint).
  assert.equal(responsibility({ title: 'маркетолог — YouTube/Google Ads' }, '# Роль\n\nВедёт рекламу на YouTube и отчёты.'), 'Роль');
  assert.equal(responsibility({ title: 'маркетолог — YouTube/Google Ads' }, ''), 'YouTube/Google Ads');
  assert.equal(responsibility({ title: 'медиа-агент' }, ''), '');
  assert.equal(responsibility({ title: 'X' }, 'а'.repeat(300)).length, 140);
});

test('Matrix background: lighter on phones, frame rate capped, static with reduced motion; rain falls, wraps and is deterministic', async () => {
  const { matrixPlan, createRain, stepRain, GLYPHS, COMMANDS, glyphAt } = await tree();
  const desktop = matrixPlan({ width: 1120, height: 1800 }), phone = matrixPlan({ width: 390, height: 1900 });
  assert.ok(desktop.fps <= 30 && phone.fps <= 30 && phone.fps <= desktop.fps, 'fps capped (20–30)');
  assert.ok(desktop.scale < 1 && phone.scale <= desktop.scale, 'reduced internal resolution');
  assert.ok(desktop.idleFps < desktop.fps && desktop.idleAfterMs >= 30_000, 'slower while the user is idle');
  assert.ok(phone.total <= desktop.total * 0.3, `phone columns ${phone.total} vs desktop ${desktop.total}`);
  assert.equal(desktop.layers.length, 3, 'three depth layers');
  assert.ok(desktop.layers[0].alpha < desktop.layers[2].alpha && desktop.layers[0].font < desktop.layers[2].font, 'far layer is smaller and dimmer');
  assert.equal(matrixPlan({ width: 1120, height: 1800, reducedMotion: true }).static, true);
  assert.equal(GLYPHS, '0123456789', 'only digits for the flicker');
  assert.ok(COMMANDS.includes('su') && COMMANDS.includes('ls') && COMMANDS.every(c => /^[a-z]{2,5}$/.test(c)), 'short Linux commands');
  // Every column is made of commands and digit groups only, and reads top-down cell by cell.
  const rainText = createRain(matrixPlan({ width: 1200, height: 800 }), { width: 1200, height: 800 });
  for (const drop of rainText.drops) for (const word of drop.text.trim().split(' ')) assert.ok(COMMANDS.includes(word) || /^\d{1,3}$/.test(word), `word «${word}»`);
  const d = rainText.drops[0]; d.y = d.font * 100;
  const column = Array.from({ length: d.text.length }, (_, i) => glyphAt(rainText, d, d.text.length - 1 - i)).join('');
  assert.ok((column + column).includes(d.text), 'a column shows its text top-down');
  assert.ok(!/[ｱ-ﾝ]/.test(rainText.drops.map(x => x.text).join('')), 'no katakana');
  const a = createRain(desktop, { width: 1120, height: 1800, seed: 3 }), b = createRain(desktop, { width: 1120, height: 1800, seed: 3 });
  assert.equal(JSON.stringify(a.drops), JSON.stringify(b.drops), 'same seed -> same rain');
  assert.equal(a.drops.length, desktop.total);
  const before = a.drops.map(d => d.y);
  stepRain(a, desktop, 1 / desktop.fps);
  assert.ok(a.drops.every((d, i) => d.y > before[i] || d.y < 0), 'drops fall');
  const drop = a.drops[0]; drop.y = 1800 + drop.length * 40;
  stepRain(a, desktop, 0.04);
  assert.ok(drop.y <= 0, 'a drop below the bottom restarts above the top');
});

test('chat tabs: a background tab counts finished turns as unread, the active tab and closed tabs have none', async () => {
  const window = {};
  vm.runInNewContext(await readFile(new URL('./public/agents.js', import.meta.url), 'utf8'), { window, document: { querySelector: () => null } });
  const { nextUnread } = window.NoaChatTabs;
  const open = ['alina', 'daniil', 'grisha'];
  let unread = nextUnread({}, { alina: true, daniil: true, grisha: false }, open, 'alina', {});
  assert.deepEqual(JSON.parse(JSON.stringify(unread)), {}, 'first poll (no previous state) marks nothing');
  unread = nextUnread({ alina: true, daniil: true, grisha: false }, { alina: false, daniil: false, grisha: false }, open, 'alina', unread);
  assert.deepEqual(JSON.parse(JSON.stringify(unread)), { daniil: 1 }, 'daniil finished in the background; alina is active');
  unread = nextUnread({ daniil: false }, { daniil: true }, open, 'alina', unread);
  unread = nextUnread({ daniil: true }, { daniil: false }, open, 'alina', unread);
  assert.equal(unread.daniil, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(nextUnread({}, {}, open, 'daniil', unread))), {}, 'switching to the tab reads it');
  assert.deepEqual(JSON.parse(JSON.stringify(nextUnread({}, {}, ['alina'], 'alina', unread))), {}, 'closed tabs lose their counter');
  assert.equal(nextUnread({ x: true }, { x: false }, ['x'], 'a', { x: 99 }).x, 99, 'capped');
});

test('images in agent replies: only this server\'s /api/chat/files/<uuid> becomes an image; external or malformed addresses stay text', async () => {
  const window = {};
  vm.runInNewContext(await readFile(new URL('./public/agents.js', import.meta.url), 'utf8'), { window, document: { querySelector: () => null } });
  const { imageParts } = window.NoaChatImages;
  const id = '0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';
  const plain = parts => JSON.parse(JSON.stringify(parts));
  assert.deepEqual(plain(imageParts(`Готово:\n![Глаз](/api/chat/files/${id})\nдальше`)), [{ type: 'text', text: 'Готово:\n' }, { type: 'image', alt: 'Глаз', src: `/api/chat/files/${id}` }, { type: 'text', text: '\nдальше' }]);
  for (const bad of ['![x](https://evil.example/a.png)', '![x](http://192.0.2.10/api/chat/files/' + id + ')', '![x](/api/chat/files/../../etc/passwd)', '![x](/api/chat/files/' + id.toUpperCase() + ')', '![x](/api/chat/files/' + id + '?track=1)', '![x](/api/chat/files/' + id.slice(0, 35) + ')', '![x](//evil.example/api/chat/files/' + id + ')']) {
    assert.deepEqual(plain(imageParts(bad)), [{ type: 'text', text: bad }], `stays text: ${bad}`);
  }
  assert.equal(imageParts(`![a](/api/chat/files/${id}) ![b](/api/chat/files/${id})`).filter(p => p.type === 'image').length, 2, 'several images');
  assert.deepEqual(plain(imageParts('')), []);
});

test('eye layout (default showAll, owner 8 Oct 2026): every subagent is its own bulb, no "+N" overflow among roots\' fans', async () => {
  const { buildTree, eyeLayout } = await tree();
  const t = buildTree(await withSubagents()), map = eyeLayout(t, { compact: true });
  assert.ok(!map.nodes.some(n => n.role === 'more' && n.parent !== t.core.id), 'no overflow bulbs');
  everyoneOnce(map, t);
});
