import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomDelivery, createRoomReplyCollector, roomPromptId, roomReplyMarker } from './room-delivery.mjs';

const room = { id: 'room_11111111-1111-4111-8111-111111111111', title: 'Проверка', context: 'Только выбранный контекст', participants: [{ id: 'ses_alina', name: 'координатор', active: true }, { id: 'ses_daniil', name: 'медиа-агент', active: true }] };
const message = { id: 'rmsg_22222222-2222-4222-8222-222222222222', text: 'Проверь страницу', receipts: { ses_daniil: { status: 'queued' } } };

test('room delivery queues one verified prompt in the existing named agent session', async () => {
  let prompt;
  const deliver = createRoomDelivery({ run: async (_, args) => {
    assert.deepEqual(args.slice(0, 3), ['api', 'post', '/api/session/ses_daniil/prompt']);
    prompt = JSON.parse(args[4]);
    return { stdout: JSON.stringify({ data: { id: prompt.id, payload: prompt } }) };
  } });
  const result = await deliver({ room, message, recipientId: 'ses_daniil' });
  assert.equal(result.prompt_id, roomPromptId(room.id, message.id, 'ses_daniil'));
  assert.equal(prompt.delivery, 'queue');
  assert.equal(prompt.resume, true);
  assert.equal(prompt.metadata.room_message_id, message.id);
  assert.equal(prompt.metadata.reply_marker, roomReplyMarker(room.id, message.id, 'ses_daniil', prompt.id));
  assert.ok(prompt.text.includes(prompt.metadata.reply_marker));
  assert.ok(prompt.text.includes('Только выбранный контекст'));
  assert.ok(!prompt.text.includes('личные переписки:'));
});

test('new room replies require an exact envelope, strip it from UI text and reject parallel-room markers', async () => {
  const promptId = roomPromptId(room.id, message.id, 'ses_daniil');
  const marker = roomReplyMarker(room.id, message.id, 'ses_daniil', promptId);
  const otherMarker = roomReplyMarker('room_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', message.id, 'ses_daniil', promptId);
  const prompt = { id: promptId, type: 'user', time: { created: 10 }, metadata: { source: 'alina-group-room', room_id: room.id, room_message_id: message.id, recipient_id: 'ses_daniil', reply_marker: marker } };
  let answerMarker = marker;
  const collector = createRoomReplyCollector({ run: async (_, args) => {
    const endpoint = args[2];
    const data = endpoint === '/api/session/active' ? { ses_daniil: { type: 'idle' } } : endpoint.endsWith(`/${promptId}`) ? prompt : [
      { id: 'msg_answer_enveloped', type: 'assistant', time: { created: 11, completed: 12 }, content: [{ type: 'text', text: `${answerMarker}\nОтвет без служебной строки` }] }, prompt
    ];
    return { stdout: JSON.stringify({ data }) };
  } });
  const input = { roomId: room.id, messageId: message.id, recipientId: 'ses_daniil', promptId };
  const visible = await collector(input);
  assert.equal(visible, 'Ответ без служебной строки');
  assert.ok(!visible.includes('ALINA_ROOM_REPLY'));
  answerMarker = otherMarker;
  assert.equal(await collector(input), null);
  assert.notEqual(marker, otherMarker);
});

test('ambiguous admission recovers by the same ID and rejects a collision', async () => {
  let prompt;
  const deliver = createRoomDelivery({ run: async (_, args) => {
    if (args[1] === 'post') { prompt = JSON.parse(args[4]); throw new Error('Timeout after admission'); }
    return { stdout: JSON.stringify({ data: [{ id: prompt.id, payload: prompt }] }) };
  } });
  assert.equal((await deliver({ room, message, recipientId: 'ses_daniil' })).status, 'accepted');
  const collision = createRoomDelivery({ run: async (_, args) => {
    const payload = JSON.parse(args[4]); return { stdout: JSON.stringify({ data: { id: payload.id, payload: { ...payload, text: 'other' } } }) };
  } });
  await assert.rejects(collision({ room, message, recipientId: 'ses_daniil' }), { status: 409 });
});

test('completed room reply is attributed only to its exact prompt, not later personal messages', async () => {
  const promptId = roomPromptId(room.id, message.id, 'ses_daniil');
  const prompt = { id: promptId, type: 'user', time: { created: 10 }, metadata: { source: 'alina-group-room', room_id: room.id, room_message_id: message.id, recipient_id: 'ses_daniil' } };
  const assistant = { id: 'msg_answer', type: 'assistant', time: { created: 11, completed: 12 }, content: [{ type: 'reasoning', text: 'private thoughts' }, { type: 'text', text: 'Ответ комнате' }] };
  const personal = { id: 'msg_personal', type: 'user', time: { created: 13 } };
  const other = { id: 'msg_other', type: 'assistant', time: { created: 14, completed: 15 }, content: [{ type: 'text', text: 'Чужой ответ' }] };
  let busy = false;
  const collector = createRoomReplyCollector({ run: async (_, args) => {
    const endpoint = args[2];
    const data = endpoint === '/api/session/active' ? { ses_daniil: busy ? { type: 'running' } : { type: 'idle' } } : endpoint.endsWith(`/${promptId}`) ? prompt : [other, personal, assistant, prompt];
    return { stdout: JSON.stringify({ data }) };
  } });
  const input = { roomId: room.id, messageId: message.id, recipientId: 'ses_daniil', promptId };
  busy = true; assert.equal(await collector(input), null);
  busy = false; assert.equal(await collector(input), 'Ответ комнате');
  assert.equal(await collector({ ...input, messageId: 'rmsg_other' }), null);
});

test('collector paginates with the API maximum when exact room prompt is more than 100 events behind', async () => {
  const promptId = roomPromptId(room.id, message.id, 'ses_daniil');
  const prompt = { id: promptId, type: 'user', time: { created: 1 }, metadata: { source: 'alina-group-room', room_id: room.id, room_message_id: message.id, recipient_id: 'ses_daniil' } };
  const answer = { id: 'msg_deep_answer', type: 'assistant', time: { created: 2, completed: 3 }, content: [{ type: 'text', text: 'Глубокий точный ответ' }] };
  const nextUser = { id: 'msg_next_user', type: 'user', time: { created: 4 } };
  const noise = Array.from({ length: 230 }, (_, i) => ({ id: `msg_noise_${i}`, type: i % 2 ? 'assistant' : 'user', time: { created: 10 + i, completed: 11 + i }, content: [{ type: 'text', text: 'Не ответ комнаты' }] })).reverse();
  const descending = [...noise, nextUser, answer, prompt];
  const endpoints = [];
  const collector = createRoomReplyCollector({ run: async (_, args) => {
    const endpoint = args[2]; endpoints.push(endpoint);
    if (endpoint === '/api/session/active') return { stdout: JSON.stringify({ data: { ses_daniil: { type: 'idle' } } }) };
    if (endpoint.endsWith(`/${promptId}`)) return { stdout: JSON.stringify({ data: prompt }) };
    if (endpoint.includes('order=desc')) return { stdout: JSON.stringify({ data: descending.slice(0, 200), cursor: { next: 'older-page' } }) };
    if (endpoint.includes('cursor=older-page')) return { stdout: JSON.stringify({ data: descending.slice(200), cursor: {} }) };
    throw new Error('Unexpected endpoint');
  } });
  assert.equal(await collector({ roomId: room.id, messageId: message.id, recipientId: 'ses_daniil', promptId }), 'Глубокий точный ответ');
  assert.ok(endpoints.some(endpoint => endpoint.includes('limit=200&order=desc')));
  assert.ok(endpoints.some(endpoint => endpoint.includes('limit=200&cursor=older-page')));
});

test('native flag (or agent author) switches the prompt to room_post instead of the reply marker', async () => {
  const prompts = [];
  const run = async (_, args) => { const p = JSON.parse(args[4]); prompts.push(p); return { stdout: JSON.stringify({ data: { id: p.id, payload: p } }) }; };
  await createRoomDelivery({ run, native: () => true })({ room, message, recipientId: 'ses_daniil' });
  assert.ok(prompts[0].text.includes('room_post') && prompts[0].text.includes(room.id));
  assert.ok(!prompts[0].text.includes('ALINA_ROOM_REPLY_V1 '));
  const fromAgent = { ...message, id: 'rmsg_33333333-3333-4333-8333-333333333333', from: { kind: 'agent', id: 'ses_alina', name: 'координатор' }, receipts: { ses_daniil: { status: 'queued' } } };
  await createRoomDelivery({ run, native: () => false })({ room, message: fromAgent, recipientId: 'ses_daniil' });
  assert.ok(prompts[1].text.includes('room_post') && prompts[1].text.includes('сообщение агента'));
});
