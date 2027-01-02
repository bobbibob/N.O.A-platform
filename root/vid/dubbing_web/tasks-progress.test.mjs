import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Generic task progress in «Задачи» (6 Oct 2026): overall bar + %, group rows with «＋» that expand their items.
void TEST_ROOT;
const bannerSource = await readFile(new URL('./public/task-banner.js', import.meta.url), 'utf8');
const source = await readFile(new URL('./public/tasks.js', import.meta.url), 'utf8');

const task = {
  id: 'tsk_1', version: 3, status: 'running', scope: 'first', title: 'Публикация на YouTube', executor: 'маркетолог', updated_at: '2026-10-06T20:00:00Z',
  progress: 41.6,
  groups: [
    { id: 'v1', title: 'Видео <1>', state: 'загрузка', progress: 60, items: [{ name: 'ru', progress: 100, status: 'опубликовано' }, { name: 'en', progress: 20, status: 'загрузка', note: 'ждёт субтитры' }] },
    { id: 'v2', title: 'Видео 2', items: [] },
  ],
};
const plainTask = { id: 'tsk_2', version: 1, status: 'preparing', scope: 'shared', title: 'Старая карточка', executor: 'координатор', updated_at: '2026-10-06T20:00:00Z' };

// Just enough DOM for tasks.js: elements keep innerHTML/children, the list keeps its click handler.
function page(tasks) {
  const element = () => ({ innerHTML: '', textContent: '', children: [], handlers: {}, setAttribute() {}, append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; }, addEventListener(type, fn) { this.handlers[type] = fn; } });
  const nodes = { '#tasks-list': element(), '#tasks-status': element(), '#tasks-summary': element(), '#tasks-filter': element(), '#tasks-drawer': { hidden: false } };
  const window = {};
  const document = { hidden: false, querySelector: q => nodes[q] || null, createElement: element, addEventListener() {} };
  const fetch = async () => ({ ok: true, json: async () => ({ tasks }) });
  const sandbox = vm.createContext({ window, document, fetch, setInterval() {}, console });
  vm.runInContext(bannerSource, sandbox);
  vm.runInContext(source, sandbox);
  return { window, list: nodes['#tasks-list'] };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test('a task with progress shows the overall bar and one row per group, items folded', async () => {
  const { window } = page([]);
  const html = window.NoaTaskProgress.progressHtml(task, new Set(['tsk_1:*']));
  assert.match(html, /task-progress-overall[^]*aria-valuenow="42"[^]*42%/);
  assert.equal((html.match(/class="task-group"/g) || []).length, 2);
  assert.match(html, /Видео &lt;1&gt;/, 'titles are escaped');
  assert.match(html, /загрузка[^]*data-pct="60"[^]*60%/);
  assert.match(html, /data-group="tsk_1:v1" aria-expanded="false"[^>]*>＋</);
  assert.doesNotMatch(html, /task-item-name/, 'items hidden until «＋»');
  assert.doesNotMatch(html, /data-group="tsk_1:v2"/, 'a group without items has no «＋»');
});

test('an expanded group lists name, bar, % and status of every item', async () => {
  const { window } = page([]);
  const html = window.NoaTaskProgress.progressHtml(task, new Set(['tsk_1:*', 'tsk_1:v1']));
  assert.match(html, /aria-expanded="true"[^>]*>－</);
  assert.match(html, /task-item-name">ru<[^]*aria-valuenow="100"[^]*100%[^]*опубликовано/);
  assert.match(html, /task-item-name">en<[^]*20%[^]*загрузка[^]*ждёт субтитры/);
});

test('a card without progress fields renders as before', async () => {
  const { window } = page([]);
  assert.equal(window.NoaTaskProgress.progressHtml(plainTask), '');
  assert.equal(window.NoaTaskProgress.progressHtml({ ...plainTask, progress: '50', groups: 'x' }), '', 'garbage is ignored');
});

test('«＋» in the drawer expands the group and the state survives a refresh', async () => {
  const { list } = page([task, plainTask]);
  await settle();
  assert.equal(list.children.length, 2);
  assert.doesNotMatch(list.children[0].innerHTML, /task-item-name/);
  assert.doesNotMatch(list.children[1].innerHTML, /task-progress/, 'old card unchanged');
  const allButton = { dataset: { group: 'tsk_1:*' } };
  list.handlers.click({ target: { closest: selector => (selector === '.task-group-toggle' ? allButton : null) } });
  const button = { dataset: { group: 'tsk_1:v1' } };
  list.handlers.click({ target: { closest: selector => (selector === '.task-group-toggle' ? button : null) } });
  assert.match(list.children[0].innerHTML, /task-item-name">ru</);
  list.handlers.click({ target: { closest: () => button } });
  assert.doesNotMatch(list.children[0].innerHTML, /task-item-name/, 'second click folds it');
});

test('«🖼» appears only for our /api/covers URLs, on the video and on a language', async () => {
  const { window } = page([]);
  const withCover = { id: 'tsk_c', groups: [{ id: 'v', title: 'Видео', cover: '/api/covers/FP6hXLUZTxo/main.jpg', items: [
    { name: 'ar', cover: '/api/covers/FP6hXLUZTxo/ar.jpg' }, { name: 'xx', cover: 'https://evil.example/x.jpg' }] }] };
  const html = window.NoaTaskProgress.progressHtml(withCover, new Set(['tsk_c:*', 'tsk_c:v']));
  assert.equal((html.match(/class="task-cover"/g) || []).length, 2);
  assert.match(html, /data-cover="\/api\/covers\/FP6hXLUZTxo\/main.jpg"/);
  assert.match(html, /data-cover="\/api\/covers\/FP6hXLUZTxo\/ar.jpg"/);
  assert.doesNotMatch(html, /evil/);
});
