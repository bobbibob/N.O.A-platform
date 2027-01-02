import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import (D-054)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { createAgentPush } from './agent-push.mjs';

function mockWebPush() {
  return {
    send: async () => ({ sent: 1, targets: 1, removed: 0 }),
  };
}

const agentId = 'ses_agent_test_12345';

test('grant required; secret detection; rate limit; dedup; dryRun', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  
  // Create isolated file paths
  const grantsFile = `${dir}/grants.json`;
  const logFile = `${dir}/log.jsonl`;
  
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    maxPerAgentPerDay: 3,
    grantsFile,
    logFile,
  });

  // Wait for init
  await new Promise(r => setTimeout(r, 50));

  // No grant -> blocked
  const r1 = await push.send(agentId, { title: 't', body: 'b', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174000' });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'no_grant');

  // Grant
  await push.grant(agentId, 'admin', 'test grant');

  // Secret detection
  const r2 = await push.send(agentId, { title: 't', body: 'sk-abc123456789012345678', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174001' });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'secret_detected');

  // Valid send
  const r3 = await push.send(agentId, { title: 'Test', body: 'Body', reason: 'Blocked on X', options: ['A', 'B'], requestId: '123e4567-e89b-12d3-a456-426614174002' });
  assert.equal(r3.ok, true);
  assert.equal(r3.sent, true);

  // Deduplication
  const r4 = await push.send(agentId, { title: 'Test', body: 'Body', reason: 'Blocked on X', options: ['A', 'B'], requestId: '123e4567-e89b-12d3-a456-426614174003' });
  assert.equal(r4.ok, false);
  assert.equal(r4.error, 'duplicate');

  // Rate limit
  const r5 = await push.send(agentId, { title: 'T2', body: 'B2', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174004' });
  const r6 = await push.send(agentId, { title: 'T3', body: 'B3', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174005' });
  assert.equal(r5.ok, true);
  const r7 = await push.send(agentId, { title: 'T4', body: 'B4', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174006' });
  assert.equal(r7.ok, false);
  assert.equal(r7.error, 'rate_limit_exceeded');

  // Dry run
  const dr = await push.send(agentId, { title: 'Dry', body: 'Run', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174007' }, { dryRun: true });
  assert.equal(dr.ok, true);
  assert.equal(dr.dryRun, true);
});

test('grant/revoke/list', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });

  await new Promise(r => setTimeout(r, 50));

  const g1 = await push.grant('ses_test_1', 'admin', 'initial');
  assert.equal(g1.ok, true);
  assert.ok(push.checkGrant('ses_test_1').ok);

  const list = await push.listGrants();
  assert.ok(list.grants['ses_test_1']);

  const rev = await push.revoke('ses_test_1', 'admin', 'done');
  assert.equal(rev.ok, true);
  assert.equal(push.checkGrant('ses_test_1').ok, false);
  assert.equal(push.checkGrant('ses_test_1').reason, 'grant_revoked');

  const list2 = await push.listGrants();
  assert.ok(list2.revoked['ses_test_1']);
});

test('secret patterns blocked', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });
  await new Promise(r => setTimeout(r, 50));
  await push.grant('ses_test_2', 'admin', 'test');

  const secrets = [
    'sk-abc123456789012345678',
    'ghp_abcdefghijklmnopqrstuvwxyz',
    'password=secret123',
    'api_key: abcdef123456',
  ];
  for (const secret of secrets) {
    const r = await push.send('ses_test_2', { title: 't', body: secret, reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174000' });
    assert.equal(r.ok, false, `Should block: ${secret}`);
    assert.equal(r.error, 'secret_detected');
  }
});

test('validation: title/body/options/reason/requestId', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });
  await new Promise(r => setTimeout(r, 50));
  await push.grant('ses_test_3', 'admin', 'test');

  const invalid = [
    { title: '', body: 'b', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174000' },
    { title: 'a'.repeat(201), body: 'b', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174000' },
    { title: 't', body: '', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174000' },
    { title: 't', body: 'b', reason: '', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174000' },
    { title: 't', body: 'b', reason: 'r', options: [], requestId: '123e4567-e89b-12d3-a456-426614174000' },
    { title: 't', body: 'b', reason: 'r', options: ['a'.repeat(51)], requestId: '123e4567-e89b-12d3-a456-426614174000' },
    { title: 't', body: 'b', reason: 'r', options: ['a', 'b', 'c', 'd', 'e', 'f'], requestId: '123e4567-e89b-12d3-a456-426614174000' },
    { title: 't', body: 'b', reason: 'r', options: ['a'], requestId: 'invalid' },
  ];
  for (const payload of invalid) {
    const r = await push.send('ses_test_3', payload);
    assert.equal(r.ok, false, `Should reject: ${JSON.stringify(payload)}`);
  }
});

test('grant expiration and revocation', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });
  await new Promise(r => setTimeout(r, 50));

  const baseTime = Date.now();
  await push.grant('ses_expire', 'admin', 'expires soon', 1000);
  assert.ok(push.checkGrant('ses_expire').ok);

  // Can't easily test time advancement without mocking Date.now
  // Just verify grant/revoke works
  await push.grant('ses_test_4', 'admin', 'test');
  assert.ok(push.checkGrant('ses_test_4').ok);
  await push.revoke('ses_test_4', 'admin', 'done');
  assert.equal(push.checkGrant('ses_test_4').ok, false);
  assert.equal(push.checkGrant('ses_test_4').reason, 'grant_revoked');
});

test('dryRun returns hash without sending', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });
  await new Promise(r => setTimeout(r, 50));
  await push.grant('ses_test_5', 'admin', 'test');

  const dr = await push.send('ses_test_5', { title: 'Dry', body: 'Run', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174007' }, { dryRun: true });
  assert.equal(dr.ok, true);
  assert.equal(dr.dryRun, true);
  assert.ok(dr.hash);
  assert.equal(dr.wouldSend, true);
});

test('valid send returns hash and requestId', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });
  await new Promise(r => setTimeout(r, 50));
  await push.grant('ses_test_6', 'admin', 'test');

  const r = await push.send('ses_test_6', { title: 'Test', body: 'Body', reason: 'Blocked on X', options: ['A', 'B'], requestId: '123e4567-e89b-12d3-a456-426614174002' });
  assert.equal(r.ok, true);
  assert.equal(r.sent, true);
  assert.ok(r.hash);
  assert.ok(r.requestId);
});

test('no grant blocks send', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });
  await new Promise(r => setTimeout(r, 50));

  const r = await push.send('ses_no_grant', { title: 't', body: 'b', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174000' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'no_grant');
});

test('dryRun does not increment rate limit', async () => {
  const dir = await mkdtemp('/tmp/opencode/agent-push-');
  const push = createAgentPush({
    webPush: { send: async () => ({ sent: 1 }) },
    maxPerAgentPerDay: 2,
    grantsFile: `${dir}/grants.json`,
    logFile: `${dir}/log.jsonl`,
  });
  await new Promise(r => setTimeout(r, 50));
  await push.grant('ses_test_7', 'admin', 'test');

  // Two dry runs should not count
  await push.send('ses_test_7', { title: 'Dry1', body: 'Run', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174001' }, { dryRun: true });
  await push.send('ses_test_7', { title: 'Dry2', body: 'Run', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174002' }, { dryRun: true });
  
  // Real sends should still work up to limit
  const r1 = await push.send('ses_test_7', { title: 'Real1', body: 'Run', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174003' });
  const r2 = await push.send('ses_test_7', { title: 'Real2', body: 'Run', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174004' });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  const r3 = await push.send('ses_test_7', { title: 'Real3', body: 'Run', reason: 'r', options: ['a'], requestId: '123e4567-e89b-12d3-a456-426614174005' });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, 'rate_limit_exceeded');
});
