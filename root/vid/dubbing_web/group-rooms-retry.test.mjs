import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createGroupRooms } from './group-rooms.mjs';

// Retry of an ALREADY ACCEPTED room message after its only recipient left (QA: ANDROID-ROOM-FINAL-QA.md).
async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rooms-retry-'));
  const deliveries = [];
  const agents = () => [{ id: 'ses_a', title: 'A', kind: 'agent' }, { id: 'ses_b', title: 'B', kind: 'agent' }, { id: 'ses_c', title: 'C', kind: 'agent' }];
  const rooms = createGroupRooms({ file: path.join(dir, 'rooms.json'), agents, deliver: async ({ recipientId, message }) => { deliveries.push([recipientId, message.id]); return { status: 'accepted', prompt_id: 'p_' + recipientId }; } });
  const room = await rooms.create({ source_id: 'ses_a', participant_ids: ['ses_b', 'ses_c'], title: 'R', context: '', request_id: randomUUID() });
  return { dir, rooms, room: room.room ?? room, deliveries };
}
const settle = rooms => rooms.pendingReplies();   // waits for deliveries admitted by this process

test('lost response -> recipient removed -> retry with the same id/payload returns the original, no second message or delivery', async () => {
  const { dir, rooms, room, deliveries } = await setup();
  const msg = { request_id: randomUUID(), text: 'Только B', to: 'ses_b' };
  const first = await rooms.send(room.id, msg); await settle(rooms);
  assert.equal(deliveries.length, 1);
  await rooms.removeParticipant(room.id, 'ses_b');
  const retry = await rooms.send(room.id, { ...msg, text: '  Только B ' });   // same payload after trim
  await settle(rooms);
  assert.equal(retry.id, first.id, 'the original confirmation');
  assert.equal(deliveries.length, 1, 'no new delivery (accepted receipt, recipient gone)');
  const stored = (await rooms.delta(room.id, { after_seq: 0, limit: 200 })).messages.filter(m => m.request_id === msg.request_id);
  assert.equal(stored.length, 1, 'exactly one message');
  await rm(dir, { recursive: true, force: true });
});

test('same id with a changed payload is 409; a NEW id without active recipients is still 400', async () => {
  const { dir, rooms, room } = await setup();
  const msg = { request_id: randomUUID(), text: 'Только B', to: 'ses_b' };
  await rooms.send(room.id, msg); await settle(rooms);
  await rooms.removeParticipant(room.id, 'ses_b');
  await assert.rejects(rooms.send(room.id, { ...msg, text: 'Другой текст' }), e => e.status === 409);
  await assert.rejects(rooms.send(room.id, { ...msg, to: 'ses_c' }), e => e.status === 409, 'changed recipient is a different message');
  await assert.rejects(rooms.send(room.id, { request_id: randomUUID(), text: 'Новое', to: 'ses_b' }), e => e.status === 400 || /адресат/.test(e.message));
  await rm(dir, { recursive: true, force: true });
});

test('scope: the id is never a key into another room; a deleted room is not resurrected', async () => {
  const { dir, rooms, room } = await setup();
  const other = await rooms.create({ source_id: 'ses_a', participant_ids: ['ses_c'], title: 'Other', context: '', request_id: randomUUID() });
  const otherRoom = other.room ?? other;
  const msg = { request_id: randomUUID(), text: 'Только B', to: 'ses_b' };
  const sent = await rooms.send(room.id, msg); await settle(rooms);
  await assert.rejects(rooms.send(otherRoom.id, msg), e => e.status === 400 || /адресат/.test(e.message), 'other room: the same id does not return the first room message');
  assert.equal((await rooms.delta(otherRoom.id, { after_seq: 0, limit: 200 })).messages.some(m => m.id === sent.id), false);
  await rooms.remove(room.id);
  await assert.rejects(rooms.send(room.id, msg), e => e.status === 404, 'deleted room stays deleted');
  await rm(dir, { recursive: true, force: true });
});

test('normal flow unchanged: new message delivered once per active recipient; plain retry returns the same message', async () => {
  const { dir, rooms, room, deliveries } = await setup();
  const msg = { request_id: randomUUID(), text: 'Всем', to: 'all' };
  const a = await rooms.send(room.id, msg); await settle(rooms);
  const b = await rooms.send(room.id, msg); await settle(rooms);
  assert.equal(a.id, b.id);
  assert.deepEqual(deliveries.map(d => d[0]).sort(), ['ses_a', 'ses_b', 'ses_c'], 'each active participant exactly once, retry adds nothing');
  await rm(dir, { recursive: true, force: true });
});
