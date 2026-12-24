import test from 'node:test';
import assert from 'node:assert/strict';
import { tasksFromBanners, renderTasksHtml, chatLink } from '../src/plugins/task-board.js';

const banners = { ses_a: 'Техник · NOA\n✅ Срез готов\n🔄 Плагин задач\n⏳ MCP\nпросто текст', ses_b: 'медиа-агент\n❌ Нет ключа' };
test('задачи строятся из баннеров, ссылка ведёт в чат исполнителя', () => {
  const t = tasksFromBanners(banners);
  assert.equal(t.length, 4);
  assert.deepEqual(t.map(x => x.status), ['completed', 'running', 'preparing', 'blocked']);
  assert.equal(t[1].agentName, 'Техник'); assert.equal(t[1].chatLink, '/#chat=ses_a');
  assert.equal(t[3].agentId, 'ses_b');
});
test('html: кликабельно и экранируется', () => {
  const h = renderTasksHtml(tasksFromBanners({ s: 'A\n🔄 <b>x</b>' }));
  assert.match(h, /href="\/#chat=s"/); assert.match(h, /&lt;b&gt;/);
  assert.equal(chatLink('a b'), '/#chat=a%20b');
});
