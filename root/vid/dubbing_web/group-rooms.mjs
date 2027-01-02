import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { departmentForRoom } from './lib/department-rooms.mjs';
import { createRoomsStore } from './lib/rooms-store.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const roomID = /^room_[a-f0-9-]{36}$/;
export const MAX_ROOM_HOPS = 60;
export const ROOM_HOP_WINDOW_MS = 30 * 60_000;   // sliding window: at most MAX_ROOM_HOPS agent->agent relays per window
const fail = (message, status = 400) => { const error = new Error(message); error.status = status; throw error; };

// Durable room history is separate from the personal OpenCode histories.
// The caller supplies only registered agents and an idempotent delivery adapter.
export function createGroupRooms({ file = '/root/.config/noa/group-rooms.json', agents, deliver, channelRule = null, departmentActive = () => false, now = Date.now, brandRoomsDir = '/opt/noa/brand-rooms' } = {}) {
  // Аватар комнаты: эмодзи (до 16 символов) или /brand-rooms/<имя>.<svg|png|webp>; пусто = клиент показывает 🏠.
  const avatarOk = value => typeof value === 'string' && (value === '' || (/^\/brand-rooms\/[a-z0-9-]+\.(svg|png|webp)$/.test(value)) || (value.length <= 16 && !/[<>"'`\\\/]/.test(value)));
  const brandAvatar = slug => { for (const ext of ['svg', 'png', 'webp']) if (/^[a-z0-9-]+$/i.test(slug) && existsSync(path.join(brandRoomsDir, `${slug.toLowerCase()}.${ext}`))) return `/brand-rooms/${slug.toLowerCase()}.${ext}`; return ''; };
  if (typeof agents !== 'function' || typeof deliver !== 'function') throw new Error('Room registry and delivery are required');
  let loaded;
  let mutation = Promise.resolve();
  const inFlight = new Map();
  // Комнаты хранятся по файлам (lib/rooms-store.mjs): в памяти у комнаты последние сообщения, старые — в архиве.
  const store = createRoomsStore({ file });
  async function state() {
    if (!loaded) loaded = store.load(migrate);
    return loaded;
  }
  // Lazy v1 -> v2 migration: monotonic per-room seq, via, topic. Idempotent; persisted on the next save.
  function migrate(room) {
    if (room.version === 2) return room;
    let seq = 0;
    for (const message of room.messages) {
      message.seq = ++seq;
      message.via ??= message.in_reply_to ? 'collect' : 'user';
      if (message.in_reply_to) message.reply_to ??= message.in_reply_to;
    }
    Object.assign(room, { last_seq: seq, topic: room.topic ?? '', agent_hops: 0, version: 2 });
    return room;
  }
  const append = (room, message) => { message.seq = ++room.last_seq; room.messages.push(message); return message; };
  const save = () => store.save();
  function serialize(operation) {
    const next = mutation.then(async () => { const value = await state(); let result; try { result = await operation(value); } finally { store.finish(); } await save(); return result; });
    mutation = next.catch(() => {});
    return next;
  }
  const copy = value => structuredClone(value);
  const registered = () => new Map(agents().filter(item => ['agent', 'subagent'].includes(item.kind) && typeof item.title === 'string' && item.title.trim()).map(item => [item.id, item]));
  function roomFrom(value, id) {
    if (!roomID.test(id || '')) fail('Некорректная комната.');
    const room = value.rooms.find(item => item.id === id);
    if (!room) fail('Комната не найдена.', 404);
    return room;
  }
  // Комната для изменения: помечается как изменённая, чтобы на диск ушла только она.
  const mroom = (value, id) => { const room = roomFrom(value, id); store.touch(room.id); return room; };
  const count = room => (room.archived_count || 0) + room.messages.length;
  function participant(id, registry) {
    const item = registry.get(id);
    if (!item) fail('Выберите зарегистрированного агента или подагента.');
    return { id, name: item.title.trim(), kind: item.kind, active: true };
  }
  function deliverOne(roomId, messageId, recipientId) {
    const key = `${roomId}:${messageId}:${recipientId}`;
    if (inFlight.has(key)) return inFlight.get(key);
    const delivery = (async () => {
      try {
      const value = await state();
      const room = value.rooms.find(item => item.id === roomId);
      if (!room) return;
      const message = room.messages.find(item => item.id === messageId);
      if (!message || !['queued', 'blocked'].includes(message.receipts[recipientId]?.status)) return;
      if (!room.participants.some(item => item.id === recipientId && item.active)) return;
      let result;
      try { result = await deliver({ room: copy({ id: room.id, title: room.title, context: room.context, participants: room.participants, messages: room.messages.slice(-30).map(({ id, seq, from, text, created_at }) => ({ id, seq, from, text, created_at })) }), message: copy(message), recipientId }); }
      catch (error) { result = { status: 'blocked', reason: String(error.message || 'Доставка не подтверждена').slice(0, 160) }; }
      if (!['accepted', 'blocked'].includes(result?.status)) result = { status: 'blocked', reason: 'Доставка не подтверждена' };
      await serialize(value => {
        const droom = value.rooms.find(item => item.id === roomId);
        const receipt = droom?.messages.find(item => item.id === messageId)?.receipts[recipientId];
        if (receipt) store.touch(roomId);
        if (receipt && receipt.status !== 'accepted') Object.assign(receipt, { status: result.status, ...(result.status === 'blocked' ? { reason: result.reason || 'Доставка не подтверждена' } : { prompt_id: result.prompt_id }), updated_at: new Date().toISOString() });
      });
      } finally { inFlight.delete(key); }
    })();
    inFlight.set(key, delivery);
    return delivery;
  }
  return {
    async list() { return copy((await state()).rooms.filter(room => !room.archived).map(({ messages, ...room }) => ({ ...room, message_count: count({ archived_count: room.archived_count, messages }), department: room.department_id ?? departmentForRoom(room.id), avatar: room.avatar || '' }))); },
    async get(id) { const { messages, ...room } = roomFrom(await state(), id); return copy({ ...room, message_count: count({ archived_count: room.archived_count, messages }), department: room.department_id ?? departmentForRoom(room.id), avatar: room.avatar || '' }); },
    async create({ source_id, participant_ids, title, context = '', request_id = randomUUID() }) {
      const registry = registered();
      if (!uuid.test(request_id) || !registry.has(source_id) || !Array.isArray(participant_ids) || participant_ids.some(id => typeof id !== 'string') || typeof title !== 'string' || !title.trim() || title.length > 100 || typeof context !== 'string' || context.length > 2000) fail('Укажите исходного агента, участников и название комнаты.');
      const ids = [...new Set([source_id, ...participant_ids])];
      if (ids.length < 2 || ids.length > registry.size) fail('Выберите хотя бы одного другого зарегистрированного участника.');
      const members = ids.map(id => participant(id, registry));
      return serialize(value => {
        const existing = value.rooms.find(item => item.request_id === request_id);
        if (existing) {
          if ((existing.creation_title || existing.title) !== title.trim() || existing.context !== context.trim() || existing.source_id !== source_id || JSON.stringify(existing.participants.map(item => item.id)) !== JSON.stringify(ids)) fail('Этот идентификатор уже использован для другой комнаты.', 409);
          return copy(existing);
        }
        if (value.rooms.length >= 100) fail('Достигнут лимит комнат; удалите ненужную.', 429);
        const room = { id: `room_${randomUUID()}`, request_id, source_id, title: title.trim(), creation_title: title.trim(), context: context.trim(), created_at: new Date().toISOString(), participants: members, messages: [], version: 2, last_seq: 0, topic: '', agent_hops: 0 };
        value.rooms.push(room); return copy(room);
      });
    },
    async add(id, agentId) {
      const member = participant(agentId, registered());
      return serialize(value => {
        const room = mroom(value, id);
        const previous = room.participants.find(item => item.id === agentId);
        if (previous) { previous.active = true; previous.name = member.name; delete previous.auto; }
        else room.participants.push(member);
        return copy(room);
      });
    },
    async rename(id, title) {
      if (typeof title !== 'string' || !title.trim() || title.length > 100) fail('Укажите название комнаты до 100 символов.');
      return serialize(value => {
        const room = mroom(value, id);
        room.title = title.trim();
        return copy(room);
      });
    },
    async pin(id, pinned) {
      if (typeof pinned !== 'boolean') fail('Укажите, закрепить или открепить комнату.');
      return serialize(value => {
        const room = mroom(value, id);
        room.pinned = pinned;
        return copy(room);
      });
    },
    async removeParticipant(id, agentId) {
      return serialize(value => {
        const room = mroom(value, id);
        const member = room.participants.find(item => item.id === agentId && item.active);
        if (!member) fail('Участник не найден.', 404);
        member.active = false;
        return copy(room);
      });
    },
    async send(id, { request_id, text, to, reply_to, quote, files }) {
      // files: already resolved by the server from chat_uploads ids ({id,name,mime,previewMime,size,path}); text may be empty when files are present.
      if (files !== undefined && (!Array.isArray(files) || files.length > 5 || files.some(f => !f || !/^[a-f0-9-]{36}$/.test(f.id || '') || typeof f.name !== 'string' || typeof f.path !== 'string' || !Number.isFinite(f.size)))) fail('Некорректные вложения.');
      const attached = (files || []).map(({ id: fid, name, mime, previewMime, size, path: fpath }) => ({ id: fid, name, mime, previewMime, size, path: fpath }));
      if (!uuid.test(request_id || '') || typeof text !== 'string' || (!text.trim() && !attached.length) || text.length > 8000 || typeof to !== 'string') fail('Укажите сообщение, адресата и идентификатор отправки.');
      if (reply_to !== undefined && reply_to !== null && typeof reply_to !== 'string') fail('Некорректная ссылка на сообщение.');
      // quote: optional selected fragment of the replied message (reply-to-selection); only together with reply_to.
      if (quote !== undefined && quote !== null && (typeof quote !== 'string' || quote.length > 1000 || !reply_to)) fail('Некорректная цитата.');
      const quoted = typeof quote === 'string' ? quote.trim() : '';
      const result = await serialize(async value => {
        const room = mroom(value, id);   // deleted or unknown room -> 404, never resurrected
        // A retry of an operation this room ALREADY accepted returns that original message, even if its
        // recipient has since left (response lost -> participant removed -> same request_id). Only this
        // room's own messages are searched, and the payload must be identical (otherwise 409).
        const existing = room.messages.find(item => item.request_id === request_id);
        if (existing) {
          if (existing.text !== text.trim() || existing.to !== to || (existing.files || []).map(f => f.id).join() !== attached.map(f => f.id).join() || (existing.reply_to || null) !== (reply_to || null) || (existing.quote || '') !== quoted) fail('Этот идентификатор уже использован для другого сообщения.', 409);
          return copy({ roomId: room.id, message: existing });
        }
        // An explicit reply must point at a message that actually exists in this room.
        if (reply_to && !room.messages.some(item => item.id === reply_to) && !(room.archived_count && (await store.readArchive(room.id)).some(item => item.id === reply_to))) fail('Сообщение-оригинал не найдено.', 404);
        // A NEW message still needs at least one active, registered recipient.
        const active = room.participants.filter(item => item.active && registered().has(item.id));
        const recipients = to === 'all' ? active.map(item => item.id) : active.some(item => item.id === to) ? [to] : [];
        if (!recipients.length) fail('Активный адресат не найден.');
        const message = append(room, { id: `rmsg_${randomUUID()}`, request_id, via: 'user', from: { kind: 'user', name: 'Вы' }, to, text: text.trim(), ...(attached.length ? { files: attached } : {}), ...(reply_to ? { reply_to } : {}), ...(reply_to && quoted ? { quote: quoted } : {}), created_at: new Date().toISOString(), receipts: Object.fromEntries(recipients.map(recipient => [recipient, { status: 'queued' }])) });
        for (const recipient of recipients) { try { channelRule?.noteHuman(recipient, `room:${room.id}`); } catch {} }   // channel rule: asked in the room -> answer in the room
        room.agent_hops = 0; room.agent_hop_ts = [];   // a human message resets the agent-to-agent relay budget
        return copy({ roomId: room.id, message });
      });
      for (const [recipient, receipt] of Object.entries(result.message.receipts)) if (receipt.status === 'queued' || receipt.status === 'blocked') void deliverOne(result.roomId, result.message.id, recipient).catch(() => {});
      return result.message;
    },
    // Server-owned agent post: the sender comes from the authenticated turn, never from model arguments.
    async postAgent(id, { sender_id, text, to = 'all', request_id = randomUUID() }) {
      if (!uuid.test(request_id) || typeof text !== 'string' || !text.trim() || text.length > 8000 || typeof to !== 'string' || typeof sender_id !== 'string') fail('Укажите текст, адресата и идентификатор отправки.');
      const result = await serialize(value => {
        const room = mroom(value, id);
        const sender = room.participants.find(item => item.id === sender_id && item.active);
        if (!sender) fail('Отправитель не состоит в комнате.', 403);
        channelRule?.checkPost(sender_id, { to, roomId: room.id });
        const existing = room.messages.find(item => item.request_id === request_id && item.from?.id === sender_id);
        if (existing) {
          if (existing.text !== text.trim() || existing.to !== to) fail('Этот идентификатор уже использован для другого сообщения.', 409);
          return copy({ roomId: room.id, message: existing });
        }
        const active = room.participants.filter(item => item.active && item.id !== sender_id && registered().has(item.id));   // echo filter: never deliver back to the author
        if (to !== 'all' && to !== 'user' && !active.some(item => item.id === to)) fail('Активный адресат не найден.');
        const recipients = to === 'all' ? active.map(item => item.id) : to === 'user' ? [] : [to];
        room.agent_hop_ts = (room.agent_hop_ts || []).filter(t => now() - t < ROOM_HOP_WINDOW_MS);   // old relays expire by themselves
        if (recipients.length && room.agent_hop_ts.length >= MAX_ROOM_HOPS) fail('Лимит пересылок между агентами исчерпан; ответьте пользователю.', 429);
        // The post answers whatever was delivered to this agent and is still awaiting a reply, so the collector adds no duplicate.
        const answered = room.messages.filter(item => item.receipts?.[sender_id]?.status === 'accepted');
        const message = append(room, { id: `rmsg_${randomUUID()}`, request_id, via: 'room_post', from: { kind: sender.kind, id: sender.id, name: sender.name }, to, text: text.trim(), created_at: new Date().toISOString(), receipts: Object.fromEntries(recipients.map(recipient => [recipient, { status: 'queued' }])) });
        if (answered.length) { message.in_reply_to = message.reply_to = answered.at(-1).id; for (const item of answered) Object.assign(item.receipts[sender_id], { status: 'completed', reply_id: message.id, via: 'room_post', updated_at: message.created_at }); }
        if (recipients.length) { room.agent_hops = (room.agent_hops || 0) + 1; room.agent_hop_ts.push(now()); }
        return copy({ roomId: room.id, message });
      });
      for (const [recipient, receipt] of Object.entries(result.message.receipts)) if (receipt.status === 'queued') void deliverOne(result.roomId, result.message.id, recipient).catch(() => {});
      return result.message;
    },
    // Cursor read for clients/agents: only messages newer than after_seq, or (for initial/backward
    // load) only messages older than before_seq — keeps room.get() cheap and lets the client page
    // through history instead of pulling the full array on every open.
    async delta(id, { after_seq = 0, before_seq, limit = 100 } = {}) {
      const room = roomFrom(await state(), id);
      const max = Math.min(Math.max(Number(limit) || 100, 1), 200);
      // В памяти и в файле комнаты — последние сообщения; всё, что старше, лежит в архиве (rooms/<id>.archive.jsonl).
      const hotFirst = () => room.messages[0]?.seq ?? ((room.last_seq || 0) + 1);
      if (before_seq !== undefined && before_seq !== null && before_seq !== '') {
        const before = Number.isSafeInteger(Number(before_seq)) ? Math.max(0, Number(before_seq)) : 0;
        let older = room.messages.filter(item => item.seq < before);
        if (room.archived_count && older.length < max) {
          const cold = await store.readArchive(room.id);
          const first = hotFirst();
          older = [...cold.filter(item => item.seq < before && item.seq < first), ...room.messages.filter(item => item.seq < before)];
        }
        return copy({ room_id: room.id, topic: room.topic || '', last_seq: room.last_seq || 0, messages: older.slice(Math.max(0, older.length - max)) });
      }
      const after = Number.isSafeInteger(Number(after_seq)) ? Math.max(0, Number(after_seq)) : 0;
      let newer = room.messages.filter(item => item.seq > after);
      if (room.archived_count && after < hotFirst() - 1) {
        const cold = await store.readArchive(room.id);
        const first = hotFirst();
        newer = [...cold.filter(item => item.seq > after && item.seq < first), ...room.messages.filter(item => item.seq > after)];
      }
      return copy({ room_id: room.id, topic: room.topic || '', last_seq: room.last_seq || 0, messages: newer.slice(0, max) });
    },
    async setAvatar(id, avatar) {
      if (!avatarOk(avatar)) fail('Аватар: эмодзи или файл из /brand-rooms/.');
      return serialize(value => { const room = mroom(value, id); room.avatar = avatar.trim(); return copy(room); });
    },
    async setTopic(id, topic) {
      if (typeof topic !== 'string' || topic.length > 200) fail('Тема комнаты — до 200 символов.');
      return serialize(value => { const room = mroom(value, id); room.topic = topic.trim(); return copy(room); });
    },
    async pendingReplies() {
      // A caller asking for receipts expects a stable snapshot. Delivery stays
      // asynchronous for the HTTP 202 path, but this read waits for deliveries
      // already admitted by this process instead of relying on timing sleeps.
      await Promise.allSettled([...inFlight.values()]);
      const value = await state();
      const pending = value.rooms.flatMap(room => room.messages.flatMap(message =>
        Object.entries(message.receipts || {})
          .filter(([, receipt]) => receipt.status === 'accepted')
          .map(([recipientId, receipt]) => ({ roomId: room.id, messageId: message.id, recipientId, promptId: receipt.prompt_id }))
      ));
      return copy(pending);
    },
    async recordReply(roomId, messageId, recipientId, text) {
      if (typeof text !== 'string' || !text.trim() || text.length > 20_000) fail('Некорректный ответ агента.');
      return serialize(value => {
        const room = mroom(value, roomId);
        const message = room.messages.find(item => item.id === messageId);
        const receipt = message?.receipts[recipientId];
        if (!receipt || !['accepted', 'completed'].includes(receipt.status)) fail('Нет подтверждённой доставки участнику.', 409);
        if (receipt.status === 'completed') return copy(room.messages.find(item => item.id === receipt.reply_id));
        const author = room.participants.find(item => item.id === recipientId);
        if (!author) fail('Участник не найден.', 404);
        const reply = append(room, { id: `rmsg_${randomUUID()}`, in_reply_to: messageId, reply_to: messageId, via: 'collect', from: { kind: author.kind, id: author.id, name: author.name }, to: 'all', text: text.trim(), created_at: new Date().toISOString(), receipts: {} });
        Object.assign(receipt, { status: 'completed', reply_id: reply.id, updated_at: reply.created_at });
        return copy(reply);
      });
    },
    async remove(id) {
      return serialize(value => {
        const target = roomFrom(value, id);
        const deptId = target.department_id ?? departmentForRoom(id);
        if (deptId && departmentActive(deptId)) fail('Комнату отдела нельзя удалить, пока отдел существует.', 409);
        value.rooms = value.rooms.filter(item => item.id !== id);
        return { removed: id };
      });
    },
    // P-DEPROOM: комната отдела живёт в движке. Идемпотентно по department_id; существующую комнату только помечаем.
    async ensureDepartmentRoom({ department_id, title, adopt_room_id = null }) {
      if (typeof department_id !== 'string' || !/^[a-z0-9-]+$/i.test(department_id) || typeof title !== 'string' || !title.trim()) fail('Некорректный отдел.');
      return serialize(value => {
        const bound = value.rooms.find(item => item.department_id === department_id);
        if (bound) { store.touch(bound.id); if (bound.archived) { delete bound.archived; delete bound.archived_at; } if (!bound.avatar) bound.avatar = brandAvatar(department_id); return { room: copy(bound), created: false }; }
        const adopt = adopt_room_id && value.rooms.find(item => item.id === adopt_room_id && !item.department_id);
        if (adopt) { store.touch(adopt.id); adopt.department_id = department_id; if (!adopt.avatar) adopt.avatar = brandAvatar(department_id); return { room: copy(adopt), created: false }; }
        if (value.rooms.length >= 100) fail('Достигнут лимит комнат; удалите ненужную.', 429);
        const room = { id: `room_${randomUUID()}`, request_id: randomUUID(), source_id: '', title: `Отдел «${title.trim().slice(0, 90)}»`, creation_title: `Отдел «${title.trim().slice(0, 90)}»`, context: '', created_at: new Date().toISOString(), participants: [], messages: [], version: 2, last_seq: 0, topic: '', agent_hops: 0, department_id, avatar: brandAvatar(department_id) };
        value.rooms.push(room); return { room: copy(room), created: true };
      });
    },
    // Отдел удалён: комнату и сообщения не удаляем, только помечаем архивной (идемпотентно).
    async archiveDepartmentRoom(department_id) {
      return serialize(value => {
        const room = value.rooms.find(item => item.department_id === department_id);
        if (!room || room.archived) return { archived: false };
        store.touch(room.id);
        room.archived = true; room.archived_at = new Date().toISOString(); return { archived: true, room: copy(room) };
      });
    },
    // Явный выбор владельца при удалении отдела (delete_room=true): комнату и сообщения удаляем безвозвратно. Идемпотентно.
    async deleteDepartmentRoom(department_id) {
      return serialize(value => {
        const room = value.rooms.find(item => item.department_id === department_id);
        if (!room) return { deleted: false };
        value.rooms = value.rooms.filter(item => item.id !== room.id);
        return { deleted: true, removed: room.id };
      });
    },
    // desired — id агентов, которые должны быть в комнате. Добавленные движком помечаются auto; вручную добавленных не трогаем.
    async syncDepartmentMembers(department_id, desired) {
      const registry = registered();
      return serialize(value => {
        const room = value.rooms.find(item => item.department_id === department_id);
        if (!room) return { added: [], removed: [] };
        store.touch(room.id);
        const want = new Set(desired.filter(id => registry.has(id)));
        const added = [], removed = [];
        for (const id of want) {
          const member = room.participants.find(item => item.id === id);
          if (!member) { room.participants.push({ ...participant(id, registry), auto: true }); added.push(id); }
          else if (!member.active && member.auto) { member.active = true; added.push(id); }
        }
        for (const member of room.participants) if (member.active && member.auto && !want.has(member.id)) { member.active = false; removed.push(member.id); }
        return { added, removed };
      });
    },
    async resume() {
      for (const room of (await state()).rooms) for (const message of room.messages) for (const [recipient, receipt] of Object.entries(message.receipts)) if (receipt.status === 'queued') void deliverOne(room.id, message.id, recipient).catch(() => {});
    },
  };
}
