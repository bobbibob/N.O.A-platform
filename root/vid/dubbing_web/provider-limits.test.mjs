import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createProviderLimits } from './provider-limits.mjs';

test('checks providers, caches results, forces refresh, never exposes keys', async () => {
  const dir = await mkdtemp('/tmp/opencode/provider-limits-');
  const keysFile = path.join(dir, 'keys.env');
  await writeFile(keysFile, 'OPENROUTER_API_KEY=secret-router\nGROQ_API_KEY=secret-groq\nBERGET_API_KEY=secret-berget\n');
  let calls = 0;
  const fetchImpl = async url => {
    calls++;
    if (url.includes('openrouter')) return { ok: true, json: async () => ({ data: { limit: 12, limit_remaining: 0, effective_budget: { resets_at: '2026-10-12T00:00:00Z' } } }) };
    return { ok: true, json: async () => ({ data: [] }) };
  };
  const limits = createProviderLimits({ keysFile, fetchImpl });
  const result = await limits();
  assert.equal(result.length, 5);
  assert.equal(result[0].remaining_usd, 0);
  assert.equal(result[2].status, 'unknown'); // Models != available funds.
  assert.ok(result.every(item => item.checked_at));
  assert.ok(!JSON.stringify(result).includes('secret-'));
  await limits();
  assert.equal(calls, 5);
  await limits({ force: true });
  assert.equal(calls, 10);
});

test('missing keys and failed probes remain explicit', async () => {
  const limits = createProviderLimits({ keysFile: '/nonexistent', fetchImpl: async () => { throw new Error('secret-value'); } });
  const results = await limits();
  assert.equal(results[0].status, 'not_configured');
  assert.equal(results[4].status, 'unavailable');
  assert.ok(!JSON.stringify(results).includes('secret-value'));
});
