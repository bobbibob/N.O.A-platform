import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createOpenCodeEvents } from './opencode-events.mjs';

test('chat stream forwards only text and safe action labels from the requested session', async t => {
  const upstream = http.createServer((req, res) => {
    assert.equal(req.url, '/api/event');
    assert.equal(req.headers.authorization, `Basic ${Buffer.from('opencode:test-password').toString('base64')}`);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type, data) => res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
    event('session.text.delta', { sessionID: 'ses_other', assistantMessageID: 'msg_other', delta: 'private' });
    event('session.reasoning.delta', { sessionID: 'ses_allowed', delta: 'secret reasoning' });
    event('session.tool.input.started', { sessionID: 'ses_allowed', name: 'write' });
    event('session.tool.called', { sessionID: 'ses_allowed', input: { path: '/private/folder/app.js', content: 'secret file contents' } });
    event('session.tool.success', { sessionID: 'ses_allowed', content: [{ text: 'secret result' }] });
    event('session.text.delta', { sessionID: 'ses_allowed', assistantMessageID: 'msg_answer', delta: 'Привет' });
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const relay = createOpenCodeEvents({ serviceUrl: `http://127.0.0.1:${upstream.address().port}`, servicePassword: 'test-password' });
  const received = [];
  let done;
  const finished = new Promise(resolve => { done = resolve; });
  const unsubscribe = relay.subscribe('ses_allowed', (event, data) => {
    received.push({ event, data });
    if (received.some(item => item.event === 'text')) done();
  });
  t.after(unsubscribe);
  await Promise.race([finished, new Promise((_, reject) => setTimeout(() => reject(new Error('No SSE events')), 3000))]);
  assert.deepEqual(received.find(item => item.event === 'text').data, { message: 'msg_answer', delta: 'Привет' });
  assert.ok(received.some(item => item.data.label === 'Пишет код' && item.data.detail === 'app.js'));
  assert.ok(!JSON.stringify(received).includes('secret'));
  assert.ok(!JSON.stringify(received).includes('private'));
});

test('upstream interruption reconnects without replaying an already delivered text chunk', async t => {
  let connections = 0;
  const upstream = http.createServer((req, res) => {
    connections++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'session.text.delta', data: { sessionID: 'ses_allowed', assistantMessageID: 'msg_answer', delta: String(connections) } })}\n\n`);
    res.end();
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const relay = createOpenCodeEvents({ serviceUrl: `http://127.0.0.1:${upstream.address().port}`, servicePassword: 'test-password' });
  const chunks = [];
  let resolveSecond;
  const second = new Promise(resolve => { resolveSecond = resolve; });
  const unsubscribe = relay.subscribe('ses_allowed', (event, data) => {
    if (event === 'text') { chunks.push(data.delta); if (chunks.length === 2) resolveSecond(); }
  });
  t.after(unsubscribe);
  await Promise.race([second, new Promise((_, reject) => setTimeout(() => reject(new Error('No reconnect')), 4000))]);
  assert.deepEqual(chunks.slice(0, 2), ['1', '2']);
});

import { classifyFailure } from './opencode-events.mjs';

function failureRelay(t, events, options) {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [type, data] of events) res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
  });
  return new Promise(resolve => upstream.listen(0, '127.0.0.1', () => {
    t.after(() => { upstream.closeAllConnections(); upstream.close(); });
    resolve(createOpenCodeEvents({ serviceUrl: `http://127.0.0.1:${upstream.address().port}`, servicePassword: 'p', log: () => {}, ...options }));
  }));
}

test('classifyFailure separates transient provider errors from fatal ones', () => {
  assert.equal(classifyFailure({ type: 'AI.Error', message: 'Rate limit exceeded. Please try again later.' }).transient, true);
  assert.equal(classifyFailure({ type: 'x', message: 'boom', status: 503 }).transient, true);
  assert.equal(classifyFailure({ type: 'AI.Error', message: 'Rate limit exceeded: free-models-per-day. Add 10 credits' }).transient, false);
  assert.equal(classifyFailure({ type: 'Session.StepFailedError', message: 'No active credentials for provider: kiro.' }).transient, false);
  assert.equal(classifyFailure({ type: 'SessionRunnerModel.ModelUnavailableError', message: 'Model unavailable: x' }).transient, false);
  assert.equal(classifyFailure(undefined).transient, false);
});

test('transient failure resumes the turn with backoff, shows status, never leaks error text; gives up with a reason', async t => {
  const resumes = [];
  const secret = 'Rate limit exceeded SECRET-BODY';
  const relay = await failureRelay(t, [
    ['session.execution.failed', { sessionID: 'ses_a', error: { type: 'AI.Error', message: secret, status: 429, response: { body: 'SECRET-BODY' } } }],
    ['session.execution.failed', { sessionID: 'ses_a', error: { type: 'AI.Error', message: secret, status: 429 } }],
  ], { retryDelays: [10, 10], resume: async (session, attempt) => { resumes.push([session, attempt]); } });
  const got = [];
  t.after(relay.subscribe('ses_a', (event, data) => { got.push({ event, data }); }));
  for (let i = 0; i < 60 && !resumes.length; i++) await new Promise(r => setTimeout(r, 50));
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(resumes, [['ses_a', 2]]);   // second failure replaced the pending timer: exactly one resume
  assert.ok(got.some(x => x.data.label === 'Сбой провайдера — повтор'));
  assert.ok(!JSON.stringify(got).includes('SECRET'));
});

test('exhausted retries and fatal errors end in error status with a reason', async t => {
  let resumed = 0;
  const relay = await failureRelay(t, [
    ['session.execution.failed', { sessionID: 'ses_f', error: { type: 'Session.StepFailedError', message: 'No active credentials for provider: kiro.' } }],
  ], { retryDelays: [10], resume: async () => { resumed++; } });
  const states = [];
  let done; const finished = new Promise(r => { done = r; });
  t.after(relay.subscribe('ses_f', (event, data) => { if (event === 'status') { states.push(data); if (data.state === 'error') done(); } }));
  await Promise.race([finished, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
  assert.equal(resumed, 0);
  assert.match(states.at(-1).detail, /Нет доступа к провайдеру/);
});

test('a new user message cancels a pending auto-resume; success resets attempts', async t => {
  let resumed = 0;
  const relay = await failureRelay(t, [
    ['session.execution.failed', { sessionID: 'ses_c', error: { type: 'AI.Error', message: 'x', status: 500 } }],
    ['session.inbox.enqueued', { sessionID: 'ses_c' }],
  ], { retryDelays: [80], resume: async () => { resumed++; } });
  let done; const finished = new Promise(r => { done = r; });
  t.after(relay.subscribe('ses_c', (event, data) => { if (data.state === 'queued') done(); }));
  await Promise.race([finished, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
  await new Promise(r => setTimeout(r, 200));
  assert.equal(resumed, 0);
});

test('reconnects reuse the discovered service URL instead of spawning `opencode service status` each time', async t => {
  const { mkdtemp, writeFile, readFile, chmod, rm } = await import('node:fs/promises');
  let connections = 0;
  const upstream = http.createServer((req, res) => {
    connections++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'session.text.delta', data: { sessionID: 'ses_c', assistantMessageID: 'm', delta: String(connections) } })}\n\n`);
    res.end();
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const dir = await mkdtemp(`${TEST_ROOT}/oc-status-`);
  t.after(async () => { upstream.closeAllConnections(); upstream.close(); await rm(dir, { recursive: true, force: true }); });
  const bin = `${dir}/opencode`, calls = `${dir}/calls`;
  await writeFile(bin, `#!/bin/sh\necho x >> '${calls}'\necho http://127.0.0.1:${upstream.address().port}\n`);
  await chmod(bin, 0o700);
  const relay = createOpenCodeEvents({ executable: bin, servicePassword: 'p', log: () => {} });
  let done; const third = new Promise(resolve => { done = resolve; });
  const chunks = [];
  const unsubscribe = relay.subscribe('ses_c', (event, data) => { if (event === 'text') { chunks.push(data.delta); if (chunks.length === 3) done(); } });
  t.after(unsubscribe);
  await Promise.race([third, new Promise((_, reject) => setTimeout(() => reject(new Error('No reconnect')), 10000))]);
  assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 1);
});

test('failed connections do not respawn `opencode service status` within 60 s', async t => {
  const { mkdtemp, writeFile, readFile, chmod, rm } = await import('node:fs/promises');
  const dead = http.createServer();
  await new Promise(resolve => dead.listen(0, '127.0.0.1', resolve));
  const port = dead.address().port;
  await new Promise(resolve => dead.close(resolve)); // nothing listens: every connect fails
  const dir = await mkdtemp(`${TEST_ROOT}/oc-status-fail-`);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = `${dir}/opencode`, calls = `${dir}/calls`;
  await writeFile(bin, `#!/bin/sh\necho x >> '${calls}'\necho http://127.0.0.1:${port}\n`);
  await chmod(bin, 0o700);
  const relay = createOpenCodeEvents({ executable: bin, servicePassword: 'p', log: () => {} });
  const unsubscribe = relay.subscribe('ses_f', () => {});
  t.after(unsubscribe);
  await new Promise(r => setTimeout(r, 3500)); // reconnects at ~1 s and ~3 s
  assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 1);
});

test('guard(): without a browser subscriber a failure is still retried; a fatal one is reported via onGaveUp/setGaveUp once', async t => {
  let resumed = 0; const lost = [];
  const relay = await failureRelay(t, [
    ['session.execution.failed', { sessionID: 'ses_g1', error: { type: 'APIError', status: 503, message: 'overloaded' } }],
    ['session.execution.failed', { sessionID: 'ses_g2', error: { type: 'Session.StepFailedError', message: 'No active credentials for provider: kiro.' } }],
  ], { retryDelays: [10], resume: async () => { resumed++; }, onGaveUp: () => lost.push('old') });
  relay.setGaveUp((session, info) => lost.push([session, info.reason, info.transient]));
  t.after(relay.guard());
  const until = Date.now() + 3000;
  while ((resumed < 1 || lost.length < 1) && Date.now() < until) await new Promise(r => setTimeout(r, 20));
  assert.equal(resumed, 1);
  assert.equal(lost.length, 1);
  assert.equal(lost[0][0], 'ses_g2'); assert.match(lost[0][1], /Нет доступа к провайдеру/); assert.equal(lost[0][2], false);
});
