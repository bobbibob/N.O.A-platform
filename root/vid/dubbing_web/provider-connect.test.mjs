import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviderConnections } from './provider-connect.mjs';
test('provider catalog omits credentials and connections use discovered methods only', async () => {
  const calls = [];
  const connect = createProviderConnections({ run: async (_, args) => {
    calls.push(args);
    if (args[2] === '/api/integration') return { stdout: JSON.stringify({ data: [{ id: 'test', name: 'Test', methods: [{ type: 'key' }, { type: 'oauth', id: 'device', label: 'Войти' }], connections: [{ key: 'secret-key' }], metadata: { private: 'hidden' } }] }) };
    if (args[2].endsWith('/oauth')) return { stdout: JSON.stringify({ data: { attemptID: 'attempt_test', url: 'https://example.com/login', instructions: 'Войти', mode: 'code', secret: 'hidden' } }) };
    return { stdout: '' };
  } });
  const catalog = await connect.list(); assert.ok(!JSON.stringify(catalog).includes('secret-key')); assert.ok(!JSON.stringify(catalog).includes('hidden'));
  await assert.rejects(connect.connect({ provider_id: 'unknown', method_id: 'key', key: 'x' }), error => error.status === 400);
  await connect.connect({ provider_id: 'test', method_id: 'key', key: 'test-key' }); assert.deepEqual(JSON.parse(calls.at(-1)[4]), { key: 'test-key', answer: {} });
  const oauth = await connect.connect({ provider_id: 'test', method_id: 'device' }); assert.equal(oauth.attempt.id, 'attempt_test'); assert.ok(!JSON.stringify(oauth).includes('hidden'));
  await assert.rejects(connect.complete('unknown', 'code'), error => error.status === 400);
  await connect.complete('attempt_test', 'test-code'); assert.ok(calls.at(-1)[2].endsWith('/oauth/attempt_test/complete'));
});
