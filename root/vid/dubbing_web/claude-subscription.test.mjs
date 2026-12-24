import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createClaudeSubscription, subscriptionToken, subscriptionUrl } from './claude-subscription.mjs';

test('parsers accept only official URLs and extract only long-lived OAuth tokens', () => {
  assert.equal(subscriptionUrl('https://evil.example/login'), '');
  assert.match(subscriptionUrl('open https://claude.com/cai/oauth/authorize?state=test'), /^https:\/\/claude\.com\//);
  assert.equal(subscriptionToken('sk-ant-api03-secret'), '');
  assert.match(subscriptionToken(`token sk-ant-oat01-${'a'.repeat(90)}`), /^sk-ant-oat01-/);
});

test('tmux-backed OAuth survives a bridge restart, validates state and saves the Claude-created token 0600', async () => {
  const dir = path.join(TEST_ROOT, 'claude-subscription-tmux'); await mkdir(dir, { recursive: true });
  const attemptFile = path.join(dir, 'attempt.json'), tokenFile = path.join(dir, 'token'), logFile = path.join(dir, 'session.log');
  const state = 'state-123456789', token = `sk-ant-oat01-${'b'.repeat(90)}`;
  const url = `https://claude.com/cai/oauth/authorize?code=true&state=${state}`;
  let alive = false, buffered = '';
  const runImpl = async (_file, args) => {
    const command = args[0];
    if (command === 'has-session') { if (!alive) throw Object.assign(new Error('missing'), { code: 1 }); return { stdout: '' }; }
    if (command === 'new-session') { alive = true; await writeFile(logFile, `${url}\n`, { mode: 0o600 }); return { stdout: '' }; }
    if (command === 'load-buffer') { buffered = await readFile(args.at(-1), 'utf8'); return { stdout: '' }; }
    if (command === 'paste-buffer') return { stdout: '' };
    if (command === 'send-keys') { assert.equal(buffered, `AUTHCODE#${state}`); await writeFile(logFile, `${url}\n${token}\n`, { mode: 0o600 }); alive = false; return { stdout: '' }; }
    if (command === 'kill-session') { alive = false; return { stdout: '' }; }
    throw new Error(`unexpected ${command}`);
  };
  const first = createClaudeSubscription({ attemptFile, tokenFile, logFile, runImpl });
  const begun = await first.begin();
  assert.equal(begun.attempt.status, 'pending');
  assert.equal(begun.attempt.url, url);

  // A new bridge instance represents a web service restart; tmux and state remain alive.
  const second = createClaudeSubscription({ attemptFile, tokenFile, logFile, runImpl });
  assert.equal((await second.status()).attempt.url, url);
  await assert.rejects(second.complete('AUTHCODE#wrong'), error => error.status === 409);
  const result = await second.complete(`AUTHCODE#${state}`);
  assert.equal(result.verified, true);
  assert.equal((await readFile(tokenFile, 'utf8')).trim(), token);
  assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.equal((await second.status()).configured, true);
});

test('failed CLI output is sanitized and never leaks a pasted code', async () => {
  const dir = path.join(TEST_ROOT, 'claude-subscription-fail'); await mkdir(dir, { recursive: true });
  const attemptFile = path.join(dir, 'attempt.json'), tokenFile = path.join(dir, 'token'), logFile = path.join(dir, 'session.log');
  const secret = `${'x'.repeat(40)}#${'y'.repeat(40)}`;
  await writeFile(attemptFile, JSON.stringify({ status: 'verifying', url: 'https://claude.com/cai/oauth/authorize?state=y', createdAt: Date.now() }), { mode: 0o600 });
  await writeFile(logFile, `Invalid code ${secret}`, { mode: 0o600 });
  const bridge = createClaudeSubscription({ attemptFile, tokenFile, logFile, runImpl: async () => { throw Object.assign(new Error('missing'), { code: 1 }); } });
  const status = await bridge.status();
  assert.equal(status.attempt.status, 'failed');
  assert.ok(!JSON.stringify(status).includes(secret));
});
