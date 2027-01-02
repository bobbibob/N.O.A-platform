import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from './server.mjs';
import { createGroupRooms } from './group-rooms.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createGeo } from './lib/geo-web.mjs';

test('room API validates recipients, persists history and confirms room-only deletion', async t => {
  const dir = await mkdtemp('/tmp/opencode/room-api-'); t.after(() => rm(dir, { recursive: true, force: true }));
  const agents = () => [{ id: 'ses_alina', title: 'координатор', kind: 'agent' }, { id: 'ses_daniil', title: 'медиа-агент', kind: 'agent' }];
  const rooms = createGroupRooms({ file: dir + '/rooms.json', agents, deliver: async () => ({ status: 'accepted', prompt_id: 'msg_room_test' }) });
  const server = createApp({ store: new MemoryQueueStore(), authPassword: 'test', groupRooms: rooms, geo: createGeo({ dir }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, method = 'GET', data, cookie) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie') };
  };
  assert.equal((await call('/api/rooms')).status, 200); // доступ открыт (решение владельца 15.10.2026)
  const cookie = '';
  const createRequest = { source_id: 'ses_alina', participant_ids: ['ses_daniil'], title: 'Новая комната', request_id: '44444444-4444-4444-8444-444444444444' };
  const created = await call('/api/rooms', 'POST', createRequest, cookie);
  assert.equal(created.status, 201);
  const id = created.data.room.id;
  assert.equal((await call('/api/rooms', 'POST', createRequest, cookie)).data.room.id, id);
  assert.equal((await call('/api/rooms', 'POST', { source_id: 'ses_alina', participant_ids: ['ses_unknown'], title: 'Wrong' }, cookie)).status, 400);
  assert.equal((await call(`/api/rooms/${id}/pin`, 'POST', { pinned: true }, cookie)).data.room.pinned, true);
  assert.equal((await call(`/api/rooms/${id}/rename`, 'POST', { title: 'Новое имя' }, cookie)).data.room.title, 'Новое имя');
  assert.equal((await call(`/api/rooms/${id}/rename`, 'POST', { title: '' }, cookie)).status, 400);
  assert.equal((await call(`/api/rooms/${id}/pin`, 'POST', { pinned: 'true' }, cookie)).status, 400);
  assert.equal((await call('/api/rooms', 'GET', undefined, cookie)).data.rooms[0].pinned, true);
  const request = { request_id: '11111111-1111-4111-8111-111111111111', text: 'Привет', to: 'ses_daniil' };
  const message = await call(`/api/rooms/${id}/messages`, 'POST', request, cookie);
  assert.equal(message.status, 202);
  assert.equal((await call(`/api/rooms/${id}/messages`, 'POST', request, cookie)).data.message.id, message.data.message.id);
  assert.equal((await call(`/api/rooms/${id}/messages`, 'GET', undefined, cookie)).data.messages.length, 1);
  assert.equal((await call(`/api/rooms/${id}/delete`, 'POST', { confirm: 'Wrong' }, cookie)).status, 400);
  assert.equal((await call(`/api/rooms/${id}/delete`, 'POST', { confirm: 'Новое имя' }, cookie)).status, 200);
  assert.equal((await call('/api/rooms', 'GET', undefined, cookie)).data.rooms.length, 0);
});
