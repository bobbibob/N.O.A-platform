import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { mediaTools, pickBackend, setShared, loadMediaConfig } from '../src/plugins/media.js';
const out = () => fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
const png = Buffer.from('PNGDATA');
test('pickBackend: shared → common, иначе по виду', () => {
  const c = { shared: true, common: { a: 1 }, image: { a: 2 }, video: { a: 3 } };
  assert.equal(pickBackend(c, 'video').a, 1);
  assert.equal(pickBackend({ ...c, shared: false }, 'video').a, 3);
  assert.throws(() => pickBackend({ shared: false, image: {} }, 'video'), /видео/);
});
test('фото: openai-images', async () => {
  const fetchImpl = async (u, o) => { assert.match(u, /images\/generations$/); assert.equal(JSON.parse(o.body).prompt, 'кот'); return { ok: true, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) }; };
  const [img] = mediaTools({ shared: true, common: { type: 'openai-images', baseUrl: 'http://x/v1', model: 'm' } }, { outDir: out(), fetchImpl });
  const f = JSON.parse(await img.run({ prompt: 'кот' })).file; assert.equal(fs.readFileSync(f).toString(), 'PNGDATA');
});
test('видео: http-job с опросом, отдельный бэкенд', async () => {
  let polls = 0;
  const fetchImpl = async (u) => {
    if (u === 'http://v/submit') return { ok: true, json: async () => ({ id: 'j1' }) };
    if (u === 'http://v/st/j1') return { ok: true, json: async () => (++polls < 2 ? { status: 'running' } : { status: 'done', output: ['http://v/f.mp4'] }) };
    if (u === 'http://v/f.mp4') return { arrayBuffer: async () => Buffer.from('VID') };
    throw new Error('url ' + u);
  };
  const cfg = { shared: false, image: { type: 'openai-images', baseUrl: 'http://i' }, video: { type: 'http-job', submitUrl: 'http://v/submit', statusUrl: 'http://v/st/{id}' } };
  const vid = mediaTools(cfg, { outDir: out(), fetchImpl, sleep: async () => {} })[1];
  const f = JSON.parse(await vid.run({ prompt: 'волна' })).file; assert.match(f, /\.mp4$/); assert.equal(fs.readFileSync(f).toString(), 'VID'); assert.equal(polls, 2);
});
test('галочка общий сохраняется', () => {
  const f = path.join(out(), 'media.json'); setShared(f, true); assert.equal(loadMediaConfig(f).shared, true); setShared(f, false); assert.equal(loadMediaConfig(f).shared, false);
});
import { listMediaModels, classify, resolveRef } from '../src/media-models.js';
test('модели генерации из списка провайдеров', async () => {
  const chain = [{ type: 'claude' }, { name: 'zen', type: 'openai', baseUrl: 'http://z/v1', model: 'gpt-4o', models: ['flux-1'] }];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ data: [{ id: 'sora-2' }, { id: 'gpt-4o' }, { id: 'gpt-image-1' }] }) });
  const m = await listMediaModels(chain, { fetchImpl });
  assert.deepEqual(m.map(x => `${x.kind}:${x.model}`).sort(), ['image:flux-1', 'image:gpt-image-1', 'video:sora-2']);
  assert.equal(classify('llama-3'), 'chat');
});
test('ref на провайдера и видео openai-videos', async () => {
  const chain = [{ name: 'zen', type: 'openai', baseUrl: 'http://z/v1', apiKey: 'k' }];
  const b = resolveRef({ ref: 'zen', model: 'sora-2' }, chain, 'video'); assert.equal(b.type, 'openai-videos'); assert.equal(b.apiKey, 'k');
  let polls = 0;
  const fetchImpl = async (u) => {
    if (u === 'http://z/v1/videos') return { ok: true, json: async () => ({ id: 'v1' }) };
    if (u === 'http://z/v1/videos/v1') return { ok: true, json: async () => (++polls < 2 ? { status: 'in_progress' } : { status: 'completed' }) };
    if (u === 'http://z/v1/videos/v1/content') return { arrayBuffer: async () => Buffer.from('MP4') };
    throw new Error(u);
  };
  const vid = mediaTools({ shared: false, video: { ref: 'zen', model: 'sora-2' } }, { chain, outDir: out(), fetchImpl, sleep: async () => {} })[1];
  assert.equal(fs.readFileSync(JSON.parse(await vid.run({ prompt: 'x' })).file).toString(), 'MP4');
});
import { resolveService, listServices } from '../src/media-services.js';
test('сервис replicate: пресет, обёртка input, статус succeeded', async () => {
  const b = resolveService({ service: 'replicate', apiKey: 'k', model: 'o/m' }, 'image'); assert.match(b.submitUrl, /models\/o\/m\/predictions/);
  const calls = [];
  const fetchImpl = async (u, o) => { calls.push([u, o?.body]);
    if (u.endsWith('/predictions')) return { ok: true, json: async () => ({ id: 'p1' }) };
    if (u.endsWith('/predictions/p1')) return { ok: true, json: async () => ({ status: 'succeeded', output: ['http://r/o.png'] }) };
    return { arrayBuffer: async () => Buffer.from('IMG') }; };
  const [img] = mediaTools({ shared: true, common: { service: 'replicate', apiKey: 'k', model: 'o/m' } }, { outDir: out(), fetchImpl, sleep: async () => {} });
  const f = JSON.parse(await img.run({ prompt: 'кот' })).file; assert.equal(fs.readFileSync(f).toString(), 'IMG');
  assert.deepEqual(JSON.parse(calls[0][1]), { input: { prompt: 'кот' } });
});
test('сервис fal: Key-авторизация, COMPLETED → результат из resultUrl', async () => {
  const fetchImpl = async (u, o) => {
    if (u === 'https://queue.fal.run/fal-ai/x') { assert.equal(o.headers.authorization, 'Key k'); return { ok: true, json: async () => ({ request_id: 'r1' }) }; }
    if (u.endsWith('/status')) return { ok: true, json: async () => ({ status: 'COMPLETED' }) };
    if (u.endsWith('/requests/r1')) return { ok: true, json: async () => ({ video: { url: 'http://f/v.mp4' } }) };
    return { arrayBuffer: async () => Buffer.from('V') }; };
  const vid = mediaTools({ shared: false, video: { service: 'fal', apiKey: 'k', model: 'fal-ai/x' } }, { outDir: out(), fetchImpl, sleep: async () => {} })[1];
  assert.match(JSON.parse(await vid.run({ prompt: 'x' })).file, /\.mp4$/);
});
test('сервис без ключа / неизвестный', () => {
  assert.throws(() => resolveService({ service: 'fal', model: 'm' }, 'image', {}), /нет ключа/);
  assert.throws(() => resolveService({ service: 'zzz' }, 'image'), /неизвестный/);
  assert.ok(listServices().length >= 4);
});
import { loadOpenCodeServices, mergeServices } from '../src/opencode-services.js';
test('сервисы OpenCode попадают в общий список моделей генерации', async () => {
  const f = path.join(out(), 'oc.json');
  fs.writeFileSync(f, JSON.stringify({ provider: { fal: { options: { baseURL: 'http://x/v1', apiKey: 'k' }, models: { 'flux-dev': {}, 'gpt-4': {} } }, nobase: { options: {} } } }));
  const oc = loadOpenCodeServices([f]); assert.equal(oc.length, 1);
  const all = mergeServices([{ type: 'openai', name: 'fal', baseUrl: 'http://other' }], oc); assert.equal(all.length, 1);
  const list = await listMediaModels(mergeServices([], oc), { live: false });
  assert.deepEqual(list, [{ provider: 'fal', kind: 'image', model: 'flux-dev' }]);
});
