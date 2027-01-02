import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createImageGenerator } from './cf-image.mjs';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createChatOutbox } from './chat-outbox.mjs';

const TOKEN = 'tok_' + 'x'.repeat(36), ACCOUNT = 'a'.repeat(32);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
async function keys(name) { const dir = join(TEST_ROOT, name); await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'cloudflare-ai-token'), TOKEN); await writeFile(join(dir, 'cloudflare-account-id'), ACCOUNT); return dir; }
function fakeCloudflare({ schnellFails = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const model = url.split('/ai/run/')[1]; const form = init.body instanceof FormData ? Object.fromEntries(init.body) : null;
    calls.push({ model, auth: init.headers.Authorization, body: form || JSON.parse(init.body) });
    if (model.includes('m2m100')) return new Response(JSON.stringify({ success: true, result: { translated_text: 'a red cat on a sofa' } }));
    if (model.includes('flux-1-schnell') && schnellFails) return new Response(JSON.stringify({ success: false, errors: [{ message: 'capacity' }] }), { status: 503 });
    return new Response(JSON.stringify({ success: true, result: { image: jpeg.toString('base64') } }));
  };
  return { calls, fetchImpl };
}

test('generator: square → FLUX.1 schnell, 16:9/9:16 → FLUX.2 klein with width/height, fallback, ru prompt translated, en kept', async () => {
  const cf = fakeCloudflare(); let clock = Date.parse('2026-10-06T10:00:00Z');
  const gen = createImageGenerator({ dir: await keys('gen1'), fetchImpl: cf.fetchImpl, now: () => clock });
  const square = await gen.generate({ prompt: 'красный кот на диване', size: 'square' });
  assert.deepEqual(cf.calls.map(c => c.model), ['@cf/meta/m2m100-1.2b', '@cf/black-forest-labs/flux-1-schnell']);
  assert.equal(cf.calls[0].body.source_lang, 'ru'); assert.equal(cf.calls[1].body.prompt, 'a red cat on a sofa'); assert.equal(cf.calls[1].body.steps, 4);
  assert.equal(cf.calls[1].auth, `Bearer ${TOKEN}`); assert.equal(square.prompt, 'красный кот на диване', 'prompt kept as written'); assert.equal(square.ext, 'jpg');
  cf.calls.length = 0;
  const wide = await gen.generate({ prompt: 'a lighthouse at dusk', size: 'landscape' });
  assert.deepEqual(cf.calls.map(c => c.model), ['@cf/black-forest-labs/flux-2-klein-4b'], 'English prompt is not translated');
  assert.deepEqual([cf.calls[0].body.width, cf.calls[0].body.height], ['1024', '576']); assert.equal(wide.height, 576);
  const tall = await gen.generate({ prompt: 'a tower', size: 'portrait' }); assert.deepEqual([tall.width, tall.height], [576, 1024]);
  const failing = fakeCloudflare({ schnellFails: true });
  const fallback = await createImageGenerator({ dir: await keys('gen2'), fetchImpl: failing.fetchImpl, now: () => clock }).generate({ prompt: 'a boat' });
  assert.equal(fallback.model, '@cf/black-forest-labs/flux-2-klein-4b', 'schnell down → klein');
  await assert.rejects(gen.generate({ prompt: '' }), /от 1 до 1000/); await assert.rejects(gen.generate({ prompt: 'x', size: 'huge' }), /Размер/);
  await assert.rejects(createImageGenerator({ dir: join(TEST_ROOT, 'no-keys'), fetchImpl: cf.fetchImpl }).generate({ prompt: 'x' }), /не настроена/);
});

test('daily limit: 150 per UTC day with a clear message, resets at 00:00 UTC (21:00 BRT у владельца); usage file 0600', async () => {
  const cf = fakeCloudflare(); let clock = Date.parse('2026-10-06T16:00:00Z');
  const dir = await keys('gen-limit');
  const gen = createImageGenerator({ dir, fetchImpl: cf.fetchImpl, now: () => clock, limit: 3 });
  for (let i = 0; i < 3; i++) await gen.generate({ prompt: 'a cat ' + i });
  await assert.rejects(gen.generate({ prompt: 'a cat 4' }), error => error.status === 429 && /исчерпан/.test(error.message) && /21:00/.test(error.message) && !/UTC/.test(error.message));
  assert.equal((await gen.usage()).remaining, 0);
  clock = Date.parse('2026-10-07T00:00:05Z');
  assert.equal((await gen.usage()).images, 0, 'new UTC day'); await gen.generate({ prompt: 'a dog' });
  assert.equal((await gen.usage()).images, 1);
  assert.ok(!(await readFile(join(dir, 'cf-image-usage.json'), 'utf8')).includes(TOKEN));
});

test('/api/chat/generate/image publishes the picture into the chat (outbox) with the prompt as written; token never in the answer', async t => {
  const cf = fakeCloudflare();
  const dir = await keys('gen-api');
  const { createGeneration, ADAPTERS } = await import('./generation.mjs');
  const generation = createGeneration({ configDir: dir, adapters: { ...ADAPTERS, 'cloudflare-workers-ai': provider => ({ ...ADAPTERS['cloudflare-workers-ai'](provider), run: async ({ prompt, format }) => { const made = await createImageGenerator({ dir, fetchImpl: cf.fetchImpl, limit: Infinity }).generate({ prompt, size: format }); return { buffer: made.image, ext: made.ext, mime: 'image/jpeg', model: made.model, width: made.width, height: made.height, prompt_en: made.prompt_en }; } }) } });
  const chatOutbox = createChatOutbox({ directory: join(TEST_ROOT, 'outbox-gen') });
  const refreshed = [];
  const chatSessions = { resolve: id => { if (id && id !== 'ses_main') throw new Error('no'); return {}; }, mainId: 'ses_main', list: () => [] };
  const server = createApp({ store: new MemoryQueueStore(), generation, chatOutbox, chatSessions, chat: {}, chatEvents: { publish: (s, e) => refreshed.push([s, e]), subscribe: () => () => {} } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, data) => { const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify(data) }); return { status: response.status, text: await response.text() }; };
  const made = await post('/api/chat/generate/image?session_id=ses_main', { prompt: 'красный кот на диване', size: 'square' });
  assert.equal(made.status, 201, made.text); assert.ok(!made.text.includes(TOKEN) && !made.text.includes(ACCOUNT), 'no token/account in the answer');
  const data = JSON.parse(made.text);
  assert.equal(data.file.mime, 'image/jpeg'); assert.match(data.file.text, /^🎨 красный кот на диване\n1:1 · 1024×1024 · flux-1-schnell$/); assert.equal(data.prompt_en, 'a red cat on a sofa');
  const listed = await chatOutbox.list('ses_main'); assert.equal(listed.length, 1); assert.equal(listed[0].id, data.file.id);
  assert.deepEqual(refreshed[0], ['ses_main', 'refresh']);
  assert.equal((await post('/api/chat/generate/image', { prompt: 'x', size: 'square', model: 'other' })).status, 400, 'unknown fields refused');
  assert.equal((await post('/api/chat/generate/image?session_id=ses_unknown', { prompt: 'x' })).status, 404);
  const usage = JSON.parse(await (await fetch(base + '/api/chat/generate/usage')).text()).usage; assert.equal(usage.images, 1); assert.equal(usage.limit, 38, 'chats share of 150'); assert.equal(usage.total.limit, 150);
});
