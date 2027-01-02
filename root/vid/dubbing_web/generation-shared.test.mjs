import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createGeneration, ADAPTERS } from './generation.mjs';

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 5)]);
const fakeAdapters = { ...ADAPTERS, 'cloudflare-workers-ai': () => ({ async ready() { return { ok: true }; }, async run({ prompt, format, model }) { return { buffer: jpeg, ext: 'jpg', mime: 'image/jpeg', model: model || '@cf/black-forest-labs/flux-1-schnell', width: 1024, height: format === 'square' ? 1024 : 576, prompt_en: 'en: ' + prompt }; } }) };

// A registry where one backend serves photo and video («общий»), plus a photo-only service.
async function setup(name) {
  const dir = join(TEST_ROOT, name); await mkdir(dir, { recursive: true });
  const gen = createGeneration({ configDir: dir, adapters: fakeAdapters });
  const cfg = await gen.config();
  cfg.providers = [
    { id: 'shared-one', kinds: ['image', 'video'], title: 'Один бэкенд на всё', adapter: 'cloudflare-workers-ai', enabled: true, default: true, formats: ['square', 'landscape'], durations: [4], models_list: [{ id: 'model-a', title: 'Модель A' }, { id: 'model-b', title: 'Модель B' }] },
    { id: 'photo-only', kind: 'image', title: 'Только фото', adapter: 'cloudflare-workers-ai', enabled: true, formats: ['square'] },
    { id: 'video-only', kind: 'video', title: 'Только видео', adapter: 'cloudflare-workers-ai', enabled: true, formats: ['landscape'], durations: [6] },
  ];
  await writeFile(join(dir, 'generation-providers.json'), JSON.stringify(cfg));
  return gen;
}

test('«общий» бэкенд виден и для фото, и для видео', async () => {
  const gen = await setup('gen-shared');
  const caps = await gen.capabilities('ses_a');
  assert.ok(caps.kinds.image.providers.some(p => p.id === 'shared-one' && p.shared === true), 'общий сервис в списке картинок');
  assert.ok(caps.kinds.video.providers.some(p => p.id === 'shared-one' && p.shared === true), 'общий сервис в списке видео');
  assert.ok(caps.kinds.image.providers.some(p => p.id === 'photo-only' && !p.shared), 'свой сервис только для фото');
  assert.ok(!caps.kinds.video.providers.some(p => p.id === 'photo-only'), 'сервис только для фото не попадает в видео');
});

test('модель сервиса выбирается и сохраняется для сессии', async () => {
  const gen = await setup('gen-model');
  const caps = await gen.capabilities('ses_a');
  const shared = caps.kinds.image.providers.find(p => p.id === 'shared-one');
  assert.deepEqual(shared.models.map(m => m.id), ['model-a', 'model-b'], 'модели сервиса доступны владельцу');
  await gen.setPreference('ses_a', 'image', 'shared-one', 'model-b');
  const after = await gen.capabilities('ses_a');
  assert.equal(after.kinds.image.model, 'model-b', 'выбранная модель сохранена и видна');
  assert.equal(after.kinds.image.selected, 'shared-one');
});

test('чужая модель или модель без списка отвергаются', async () => {
  const gen = await setup('gen-model-bad');
  await assert.rejects(gen.setPreference('ses_a', 'image', 'shared-one', 'no-such-model'), e => e.status === 400 && /Нет такой модели/.test(e.message));
  await assert.rejects(gen.setPreference('ses_a', 'image', 'photo-only', 'model-a'), e => e.status === 400 && /нельзя выбрать модель/.test(e.message), 'у сервиса без списка моделей модель не выбирается');
});

test('генерация идёт с выбранной моделью', async () => {
  const gen = await setup('gen-model-run');
  const made = await gen.generate({ kind: 'image', prompt: 'кот', provider: 'shared-one', model: 'model-b', session: 'ses_a' });
  assert.equal(made.model, 'model-b', 'адаптер получил выбранную модель');
  assert.equal(made.provider, 'shared-one');
});

test('общий сервис выбирается и для видео', async () => {
  const gen = await setup('gen-shared-video');
  const made = await gen.generate({ kind: 'video', prompt: 'море', provider: 'shared-one', format: 'landscape', duration: 4, session: 'ses_a' });
  assert.equal(made.provider, 'shared-one', 'общий бэкенд обслуживает видео');
  await assert.rejects(gen.generate({ kind: 'video', prompt: 'море', provider: 'photo-only', session: 'ses_a' }), e => e.status === 404 || e.status === 409);
});
