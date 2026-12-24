import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createGroupRooms } from './group-rooms.mjs';
import { createRoomDelivery, roomFeedDigest } from './room-delivery.mjs';

const agents = () => ['a', 'b', 'c'].map(x => ({ id: `ses_${x}`, title: `Агент ${x}`, kind: 'agent' }));
const req = n => `11111111-1111-4111-8111-11111111111${n}`;

test('рассылка all: каждый получает ленту комнаты, ответы идут только в room.messages', async t => {
  const dir = await mkdtemp('/tmp/opencode/rooms-feed-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const sent = [];
  const claude = { owns: () => true, enqueue: async (id, item) => { sent.push({ id, text: item.text }); return { id: item.messageId }; } };
  const deliver = createRoomDelivery({ claude });
  const store = createGroupRooms({ file: dir + '/r.json', agents, deliver });
  const room = await store.create({ source_id: 'ses_a', participant_ids: ['ses_b', 'ses_c'], title: 'Т' });
  const m1 = await store.send(room.id, { request_id: req(1), text: 'Первое', to: 'all' });
  await new Promise(r => setTimeout(r, 80));
  assert.deepEqual(sent.map(x => x.id).sort(), ['ses_a', 'ses_b', 'ses_c']);
  for (const id of ['ses_a', 'ses_b', 'ses_c']) await store.recordReply(room.id, m1.id, id, `Ответ ${id}`);
  const replies = (await store.delta(room.id, { after_seq: 0, limit: 200 })).messages.filter(m => m.in_reply_to === m1.id);
  assert.equal(replies.length, 3);
  sent.length = 0;
  await store.send(room.id, { request_id: req(2), text: 'Второе', to: 'all' });
  await new Promise(r => setTimeout(r, 80));
  assert.equal(sent.length, 3);
  for (const s of sent) { assert.match(s.text, /Лента комнаты/); assert.match(s.text, /Первое/); assert.match(s.text, /Ответ ses_b/); }
  await store.pendingReplies();   // drain in-flight deliveries so the temp dir is not removed mid-save
});

test('digest детерминирован, обрезан и не включает само сообщение/будущие', () => {
  const room = { messages: Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, from: { name: 'X' }, text: 't'.repeat(1000) + i, created_at: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z` })) };
  const msg = room.messages[30];
  const d = roomFeedDigest(room, msg);
  assert.equal(d, roomFeedDigest(room, msg));
  assert.ok(d.length < 3200);
  assert.ok(!d.includes('t'.repeat(1000) + '30') && !d.includes('31'));
});
