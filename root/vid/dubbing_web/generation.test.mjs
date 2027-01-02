import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createGeneration, ADAPTERS } from './generation.mjs';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createChatOutbox } from './chat-outbox.mjs';

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 5)]);
const fakeAdapters = { ...ADAPTERS, 'cloudflare-workers-ai': () => ({ async ready() { return { ok: true }; }, async run({ prompt, format }) { return { buffer: jpeg, ext: 'jpg', mime: 'image/jpeg', model: '@cf/black-forest-labs/flux-1-schnell', width: 1024, height: format === 'square' ? 1024 : 576, prompt_en: 'en: ' + prompt }; } }) };
async function setup(name, { perDay } = {}) {
  const dir = join(TEST_ROOT, name); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'gen-key-daniil'), 'd'.repeat(64)); await writeFile(join(dir, 'gen-key-agents'), 'a'.repeat(64));
  let clock = Date.parse('2026-10-06T15:00:00Z');
  const gen = createGeneration({ configDir: dir, adapters: fakeAdapters, now: () => clock });
  if (perDay) { const cfg = await gen.config(); cfg.quota.per_day = perDay; await writeFile(join(dir, 'generation-providers.json'), JSON.stringify(cfg)); clock += 6000; }
  return { gen, dir, tick: ms => { clock += ms; } };
}

test('registry and quotas: 150/day split covers 112 (media agent) / chats 38; each bucket stops with its own message; total never exceeds', async () => {
  const { gen, dir } = await setup('gen-quota');
  await gen.config();   // the first use writes the default registry for the technician
  const cfg = JSON.parse(await readFile(join(dir, 'generation-providers.json'), 'utf8'));
  assert.equal(cfg.quota.per_day, 150); assert.ok(cfg.providers.some(p => p.kind === 'video' && !p.enabled), 'video adapters prepared, off');
  const q = await gen.quota(); assert.deepEqual([q.buckets.covers.limit, q.buckets.chats.limit, q.limit], [112, 38, 150]);
  assert.equal(await gen.callerBucket('d'.repeat(64)), 'covers'); assert.equal(await gen.callerBucket(''), 'chats');
  await assert.rejects(gen.callerBucket('wrong-key-wrong-key-wrong-key'), /Неверный ключ/);
  const small = await setup('gen-quota-small', { perDay: 4 });   // covers 3, chats 1
  await small.gen.generate({ prompt: 'кот', bucket: 'chats' });
  await assert.rejects(small.gen.generate({ prompt: 'кот', bucket: 'chats' }), e => e.status === 429 && /Чаты и агенты/.test(e.message) && /21:00/.test(e.message));
  for (let i = 0; i < 3; i++) await small.gen.generate({ prompt: 'обложка ' + i, bucket: 'covers', format: 'landscape' });
  await assert.rejects(small.gen.generate({ prompt: 'обложка', bucket: 'covers', format: 'landscape' }), e => e.status === 429 && /Обложки медиа-агента/.test(e.message));
  assert.equal((await small.gen.quota()).used, 4, 'total = sum, never above per_day');
  small.tick(24 * 3600_000); assert.equal((await small.gen.quota()).used, 0, 'new UTC day');
});

test('capabilities: picture ready with formats; video unavailable with a reason; preference saved per session; jobs report progress and deliver', async () => {
  const { gen } = await setup('gen-caps');
  const caps = await gen.capabilities('ses_a');
  assert.equal(caps.kinds.image.available, true); assert.equal(caps.kinds.image.selected, 'cloudflare-flux');
  assert.deepEqual(caps.kinds.image.formats.map(f => f.id), ['square', 'landscape', 'portrait']);
  assert.equal(caps.kinds.video.available, false); assert.match(caps.kinds.video.reason, /недоступно/);
  assert.ok(caps.kinds.video.providers.every(p => p.status === 'unavailable' && p.reason));
  await assert.rejects(gen.setPreference('ses_a', 'video', 'hf-space-video'), /недоступен/);
  await gen.setPreference('ses_a', 'image', 'cloudflare-flux');
  await assert.rejects(gen.generate({ kind: 'video', prompt: 'море' }), e => e.status === 409 && /видео пока недоступна/i.test(e.message));
  const delivered = [];
  const job = gen.startJob({ kind: 'image', prompt: 'кот', format: 'portrait', session: 'ses_a', bucket: 'chats' }, async made => { delivered.push(made); return { id: 'file1' }; });
  assert.equal(job.status, 'running');
  for (let i = 0; i < 50 && gen.job(job.id).status === 'running'; i++) await new Promise(r => setTimeout(r, 10));
  const done = gen.job(job.id); assert.equal(done.status, 'done'); assert.deepEqual(done.file, { id: 'file1' }); assert.equal(delivered[0].height, 576);
  const bad = gen.startJob({ kind: 'image', prompt: '', session: 'ses_a' }, async () => ({}));
  for (let i = 0; i < 50 && gen.job(bad.id).status === 'running'; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(gen.job(bad.id).status, 'error'); assert.match(gen.job(bad.id).error, /от 1 до 1000/);
});

test('HTTP: job → picture in the chat; covers only locally with media agent key; agents only in a user turn (Claude and OpenCode)', async t => {
  const { gen } = await setup('gen-http');
  const chatOutbox = createChatOutbox({ directory: join(TEST_ROOT, 'gen-outbox') });
  let userTurn = true;
  const chatSessions = { resolve: id => { if (id && !/^ses_(main|agent)$/.test(id)) throw new Error('no'); return {}; }, mainId: 'ses_main', list: () => [],
    claudeTools: { tokenValid: () => true, userTurn: () => userTurn, agents: () => [] } };
  const server = createApp({ store: new MemoryQueueStore(), generation: gen, chatOutbox, chatSessions, chat: {}, chatEvents: { publish() {}, subscribe: () => () => {} } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port, base = `http://127.0.0.1:${port}`;
  const call = async (method, path, data, headers = {}) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: data === undefined ? undefined : JSON.stringify(data) }); return { status: r.status, data: await r.json() }; };
  const caps = await call('GET', '/api/chat/generate/capabilities?session_id=ses_main'); assert.equal(caps.status, 200); assert.equal(caps.data.kinds.video.available, false);
  const person = { origin: base, 'x-forwarded-for': '203.0.113.7' };   // people come through the proxy / tunnel
  const direct = await call('POST', '/api/chat/generate?session_id=ses_main', { kind: 'image', prompt: 'для себя', format: 'square' }, { origin: base });
  assert.equal(direct.status, 403, 'a direct local call (agent script) is refused'); assert.match(direct.data.error, /generate_image/);
  const started = await call('POST', '/api/chat/generate?session_id=ses_main', { kind: 'image', prompt: 'красный кот', format: 'landscape' }, person);
  assert.equal(started.status, 202);
  let job; for (let i = 0; i < 50; i++) { job = (await call('GET', `/api/chat/generate/jobs/${started.data.job.id}`)).data.job; if (job.status !== 'running') break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(job.status, 'done'); assert.match(job.file.text, /^🎨 красный кот\n16:9/);
  assert.equal((await chatOutbox.list('ses_main')).length, 1);
  assert.equal((await call('POST', '/api/chat/generate?session_id=ses_main', { kind: 'video', prompt: 'море', format: 'landscape', duration: 4 }, person)).status, 202, 'video job is accepted and fails with the reason');
  assert.equal((await call('POST', '/api/chat/generate/preferences?session_id=ses_main', { kind: 'image', provider: 'cloudflare-flux' }, { origin: base })).status, 200);
  const cover = await call('POST', '/api/generate/cover', { prompt: 'обложка про космос', format: 'landscape' }, { 'x-generation-key': 'd'.repeat(64) });
  assert.equal(cover.status, 200); assert.equal(Buffer.from(cover.data.image_base64, 'base64').length, jpeg.length); assert.equal(cover.data.quota.buckets.covers.used, 1);
  assert.equal((await call('POST', '/api/generate/cover', { prompt: 'x' }, { 'x-generation-key': 'a'.repeat(64) })).status, 403, 'agents key is not the covers key');
  assert.equal((await call('POST', '/api/generate/cover', { prompt: 'x' }, { 'x-generation-key': 'd'.repeat(64), 'x-forwarded-for': '1.2.3.4' })).status, 403, 'not through the proxy');
  const claudeOk = await call('POST', '/api/internal/claude-tools/generate-image', { prompt: 'схема', format: 'square' }, { 'x-claude-tools-agent': 'ses_agent', 'x-claude-tools-token': 't' });
  assert.equal(claudeOk.status, 201, JSON.stringify(claudeOk.data)); assert.equal((await chatOutbox.list('ses_agent')).length, 1);
  userTurn = false;
  const refused = await call('POST', '/api/internal/claude-tools/generate-image', { prompt: 'для агента' }, { 'x-claude-tools-agent': 'ses_agent', 'x-claude-tools-token': 't' });
  assert.equal(refused.status, 403); assert.match(refused.data.error, /только для человека/);
  assert.equal((await call('POST', '/api/internal/agent-tools/generate-image', { session_id: 'ses_agent', user_turn: false, prompt: 'x' }, { 'x-generation-key': 'a'.repeat(64) })).status, 403);
  assert.equal((await call('POST', '/api/internal/agent-tools/generate-image', { session_id: 'ses_agent', user_turn: true, prompt: 'x' }, {})).status, 403, 'needs the agents key');
  assert.equal((await call('POST', '/api/internal/agent-tools/generate-image', { session_id: 'ses_agent', user_turn: true, prompt: 'кот' }, { 'x-generation-key': 'a'.repeat(64) })).status, 201);
  const legacy = await call('POST', '/api/chat/generate/image?session_id=ses_main', { prompt: 'кот', size: 'square' }, person);
  assert.equal(legacy.status, 201); assert.equal(legacy.data.usage.limit, 38, '0.8.1 app sees the chats quota');
});

test('chat capabilities: picture generation comes from the server registry for any engine (Claude says image_output:false)', async t => {
  const { gen } = await setup('gen-chat-caps');
  const claudeChat = { capabilities: async () => ({ text: true, image_input: true, image_output: false, video_output: false, output_modalities: ['text'], note: 'Claude Code' }) };
  const chatSessions = { resolve: id => { if (id && id !== 'ses_main') throw new Error('no'); return claudeChat; }, mainId: 'ses_main', list: () => [] };
  const server = createApp({ store: new MemoryQueueStore(), generation: gen, chatOutbox: createChatOutbox({ directory: join(TEST_ROOT, 'outbox-chat-caps') }), chatSessions, chat: claudeChat, chatEvents: { publish() {}, subscribe: () => () => {} } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const data = await (await fetch(`http://127.0.0.1:${server.address().port}/api/chat/capabilities?session_id=ses_main`)).json();
  assert.equal(data.image_output, true); assert.equal(data.video_output, false); assert.deepEqual(data.output_modalities, ['text', 'image']);
  assert.equal(data.generation.kinds.image.selected, 'cloudflare-flux'); assert.match(data.generation.kinds.video.reason, /недоступно/);
  assert.equal(data.note, 'Claude Code', 'the engine part stays');
});

