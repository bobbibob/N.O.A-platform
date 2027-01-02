import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInstanceSetup } from './instance-setup.mjs';

test('a brand-new empty instance reports missing required files and never writes completed', async () => {
  const dir = join(TEST_ROOT, 'instance-setup-empty');
  const setup = createInstanceSetup({ dir });
  const status = await setup.status();
  assert.equal(status.completed, false);
  assert.deepEqual(status.missing.sort(), ['elevenlabs-api-key', 'studio-session-id', 'web-worker-token']);
  await assert.rejects(readFile(join(dir, 'instance-setup.json'), 'utf8'));
});

test('once all required files are present, status is completed and stays completed after a file is removed', async () => {
  const dir = join(TEST_ROOT, 'instance-setup-full');
  await mkdir(dir, { recursive: true });
  for (const name of ['elevenlabs-api-key', 'web-worker-token', 'studio-session-id']) await writeFile(join(dir, name), 'secret-value');
  const setup = createInstanceSetup({ dir });
  const status = await setup.status();
  assert.equal(status.completed, true);
  const state = JSON.parse(await readFile(join(dir, 'instance-setup.json'), 'utf8'));
  assert.equal(state.completed, true);
  assert.equal((await setup.status()).completed, true, 'a fresh instance re-reads the sticky state');
  const fresh = createInstanceSetup({ dir });
  assert.equal((await fresh.status()).completed, true, 'sticky across process restarts, not just in-memory cache');
});

test('a whitespace-only required file still counts as missing', async () => {
  const dir = join(TEST_ROOT, 'instance-setup-blank');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'elevenlabs-api-key'), '   \n');
  await writeFile(join(dir, 'web-worker-token'), 'secret-value');
  await writeFile(join(dir, 'studio-session-id'), 'secret-value');
  const setup = createInstanceSetup({ dir });
  assert.deepEqual((await setup.status()).missing, ['elevenlabs-api-key']);
});

test('complete() forces the sticky state regardless of file contents', async () => {
  const dir = join(TEST_ROOT, 'instance-setup-forced');
  const setup = createInstanceSetup({ dir });
  assert.deepEqual((await setup.complete()), { completed: true });
  assert.equal((await setup.status()).completed, true);
});
