import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createGroupRooms } from './group-rooms.mjs';

const agentList = () => [
  { id: 'ses_alina', title: 'координатор', kind: 'agent' },
  { id: 'ses_daniil', title: 'медиа-агент', kind: 'agent' },
  { id: 'ses_helper', title: 'Помощник', kind: 'subagent' },
  { id: 'ses_plain', title: 'Чат', kind: 'chat' },
];
const request = '11111111-1111-4111-8111-111111111111';

test('room preserves named participants/history, targets only explicit recipients and retries safely', async t => {
  const dir = await mkdtemp('/tmp/opencode/rooms-test-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = dir + '/rooms.json';
  const delivered = [];
  const store = createGroupRooms({ file, agents: agentList, deliver: async ({ recipientId, message, room }) => {
    delivered.push({ recipientId, text: message.text, room: room.id, context: room.context });
    return { status: 'accepted', prompt_id: `msg_${recipientId}` };
  } });
  await assert.rejects(store.create({ source_id: 'ses_plain', participant_ids: ['ses_alina'], title: 'wrong' }), { status: 400 });
  const room = await store.create({ source_id: 'ses_alina', participant_ids: ['ses_daniil'], title: 'План', context: 'Только этот контекст' });
  assert.equal((await store.pin(room.id, true)).pinned, true);
  assert.equal((await store.rename(room.id, 'Новый план')).title, 'Новый план');
  assert.equal((await store.get(room.id)).pinned, true);
  assert.equal((await store.create({ source_id: 'ses_alina', participant_ids: ['ses_daniil'], title: 'План', context: 'Только этот контекст', request_id: room.request_id })).id, room.id);
  await assert.rejects(store.create({ source_id: 'ses_alina', participant_ids: ['ses_daniil'], title: 'Другое', request_id: room.request_id }), { status: 409 });
  assert.equal(room.participants.length, 2);
  assert.ok(room.participants.every(item => item.name));
  await store.add(room.id, 'ses_helper');
  const message = await store.send(room.id, { request_id: request, text: 'Проверить задачу', to: 'all' });
  assert.equal(Object.keys(message.receipts).length, 3);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(delivered.map(item => item.recipientId).sort(), ['ses_alina', 'ses_daniil', 'ses_helper']);
  assert.ok(delivered.every(item => item.context === 'Только этот контекст'));
  assert.equal((await store.pendingReplies()).length, 3);
  const reply = await store.recordReply(room.id, message.id, 'ses_daniil', 'Проверено');
  assert.equal(reply.from.name, 'медиа-агент');
  assert.equal((await store.recordReply(room.id, message.id, 'ses_daniil', 'Проверено')).id, reply.id);
  assert.equal((await store.pendingReplies()).length, 2);
  assert.equal((await store.send(room.id, { request_id: request, text: 'Проверить задачу', to: 'all' })).id, message.id);
  assert.equal(delivered.length, 3);
  await assert.rejects(store.send(room.id, { request_id: request, text: 'Другое', to: 'all' }), { status: 409 });
  await store.removeParticipant(room.id, 'ses_daniil');
  const targeted = await store.send(room.id, { request_id: '22222222-2222-4222-8222-222222222222', text: 'Проверить снова', to: 'ses_helper' });
  assert.deepEqual(Object.keys(targeted.receipts), ['ses_helper']);
  await assert.rejects(store.send(room.id, { request_id: '33333333-3333-4333-8333-333333333333', text: 'Недоступно', to: 'ses_daniil' }), { status: 400 });
  const restarted = createGroupRooms({ file, agents: agentList, deliver: async () => ({ status: 'blocked', reason: 'No adapter' }) });
  const history = await restarted.get(room.id);
  assert.equal((await restarted.delta(room.id)).messages.length, 3);
  assert.equal(history.participants.find(item => item.id === 'ses_daniil').name, 'медиа-агент');
  assert.equal(history.participants.find(item => item.id === 'ses_daniil').active, false);
  assert.equal((await stat(`${dir}/rooms/${room.id}.json`)).mode & 0o777, 0o600);
  assert.ok((await readFile(`${dir}/rooms/${room.id}.json`, 'utf8')).includes('Проверить задачу'));
  await restarted.remove(room.id);
  assert.deepEqual(await restarted.list(), []);
});

test('#108: reply with a selected fragment stores quote, validates it and is idempotent', async t => {
  const dir = await mkdtemp('/tmp/opencode/rooms-test-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createGroupRooms({ file: dir + '/rooms.json', agents: agentList, deliver: async ({ recipientId }) => ({ status: 'accepted', prompt_id: `msg_${recipientId}` }) });
  const room = await store.create({ source_id: 'ses_alina', participant_ids: ['ses_daniil'], title: 'Цитаты' });
  const first = await store.send(room.id, { request_id: '22222222-2222-4222-8222-222222222222', text: 'Первая строка. Вторая строка.', to: 'all' });
  await assert.rejects(store.send(room.id, { request_id: '33333333-3333-4333-8333-333333333333', text: 'без reply', to: 'all', quote: 'Вторая' }), { status: 400 });
  await assert.rejects(store.send(room.id, { request_id: '33333333-3333-4333-8333-333333333333', text: 'длинная', to: 'all', reply_to: first.id, quote: 'x'.repeat(1001) }), { status: 400 });
  const reply = await store.send(room.id, { request_id: '44444444-4444-4444-8444-444444444444', text: 'Ответ', to: 'all', reply_to: first.id, quote: '  Вторая строка.  ' });
  assert.equal(reply.quote, 'Вторая строка.');
  assert.equal((await store.send(room.id, { request_id: '44444444-4444-4444-8444-444444444444', text: 'Ответ', to: 'all', reply_to: first.id, quote: 'Вторая строка.' })).id, reply.id);
  await assert.rejects(store.send(room.id, { request_id: '44444444-4444-4444-8444-444444444444', text: 'Ответ', to: 'all', reply_to: first.id, quote: 'Первая' }), { status: 409 });
  const { roomReplyNote } = await import('./room-delivery.mjs');
  const full = { messages: [first] }; // delivery passes the room with its last messages
  assert.match(roomReplyNote(full, reply), /^В ответ на фрагмент сообщения \(.+\): «Вторая строка\.»\n$/);
  assert.match(roomReplyNote(full, { reply_to: first.id }), /^В ответ на сообщение \(.+\): «Первая строка\. Вторая строка\.»\n$/);
  assert.equal(roomReplyNote(full, { text: 'x' }), '');
});
