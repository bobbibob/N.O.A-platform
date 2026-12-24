import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.mjs';
import { createMainTerminal } from './main-terminal.mjs';
import { MemoryQueueStore } from './drive-store.mjs';

function stubTmux(seen) {
  const windows = new Map();
  return async args => {
    seen.push(args);
    const command = args[2];
    if (command === 'has-session') return { error: null, stdout: '', stderr: '' };
    if (command === 'list-windows') return { error: null, stdout: `\t0\n${[...windows].map(([id, index]) => `${id}\t${index}`).join('\n')}`, stderr: '' };
    if (command === 'new-window') return { error: null, stdout: '', stderr: '' };
    if (command === 'kill-window') { const index = args.at(-1).split(':').at(-1); for (const [id, value] of windows) if (value === index) windows.delete(id); return { error: null, stdout: '', stderr: '' }; }
    if (command === 'set-window-option') { if (args.includes('@noa-terminal-id')) { const id = args.at(-1); windows.set(id, String(windows.size + 1)); } return { error: null, stdout: '', stderr: '' }; }
    if (command === 'capture-pane') return { error: null, stdout: args.includes('main:0') ? 'OpenCode · existing session\n' : 'persistent shell\n', stderr: '' };
    if (command === 'send-keys') return { error: null, stdout: '', stderr: '' };
    return { error: new Error('unexpected'), stdout: '', stderr: '' };
  };
}

test('terminal tabs are persistent, explicitly addressed, bounded and keep OpenCode unclosable', async t => {
  const seen = [];
  const terminal = createMainTerminal({ sessionId: 'ses_existing123', session: 'main', runTmux: stubTmux(seen), maxShells: 2 });
  const server = createApp({ store: new MemoryQueueStore(), terminal });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, data, token, origin = base) => {
    const r = await fetch(base + '/api/terminal/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(data) });
    return { status: r.status, data: await r.json() };
  };
  assert.equal((await call('unlock', {}, null, 'https://other.example')).status, 403);
  assert.equal((await call('unlock', { extra: 'no' })).status, 400);
  const unlocked = await call('unlock', {}); const token = unlocked.data.token;
  const initial = await call('tabs', {}, token);
  assert.deepEqual(initial.data.tabs, [{ id: 'opencode', title: 'OpenCode · координатор', closable: false }]);
  assert.match((await call('screen', { terminal_id: 'opencode' }, token)).data.screen, /OpenCode/);
  const first = await call('create', {}, token); const shell = first.data.tab.id;
  assert.match(shell, /^term_[a-f0-9]{12}$/);
  assert.equal((await call('input', { terminal_id: shell, text: 'pwd' }, token)).status, 200);
  assert.ok(seen.some(args => args.includes('send-keys') && args.includes('main:1') && args.includes('pwd')));
  assert.equal((await call('screen', { terminal_id: 'term_000000000000' }, token)).status, 404);
  assert.equal((await call('close', { terminal_id: 'opencode' }, token)).status, 400);
  assert.equal((await call('create', {}, token)).status, 201);
  assert.equal((await call('create', {}, token)).status, 429);
  const closed = await call('close', { terminal_id: shell }, token);
  assert.equal(closed.status, 200); assert.ok(!closed.data.tabs.some(tab => tab.id === shell));
  assert.equal((await call('input', { terminal_id: 'opencode', text: 'x'.repeat(4001) }, token)).status, 400);
  assert.equal((await call('input', { terminal_id: 'opencode', text: 'bad\u0001' }, token)).status, 400);
  assert.equal((await call('screen', { terminal_id: 'opencode', extra: 1 }, token)).status, 400);
  assert.equal((await call('screen', { terminal_id: 7 }, token)).status, 400);
  assert.equal((await call('lock', {}, token)).status, 200);
  assert.equal((await call('tabs', {}, token)).status, 403);
});

test('legacy Android screen/input without terminal_id reach only the fixed OpenCode tab', async t => {
  const seen = [];
  const terminal = createMainTerminal({ sessionId: 'ses_existing123', session: 'main', runTmux: stubTmux(seen), maxShells: 2 });
  const server = createApp({ store: new MemoryQueueStore(), terminal });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, data, token, headers = {}) => {
    const all = Object.entries({ 'Content-Type': 'application/json', Origin: base, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }).filter(([, value]) => value !== undefined);
    const r = await fetch(base + '/api/terminal/' + route, { method: 'POST', headers: Object.fromEntries(all), body: JSON.stringify(data) });
    return { status: r.status, data: await r.json() };
  };
  const token = (await call('unlock', {})).data.token;
  const shell = (await call('create', {}, token)).data.tab.id;
  seen.length = 0;
  // Old Android contract: {} for screen, {text} for input.
  const screen = await call('screen', {}, token);
  assert.equal(screen.status, 200); assert.equal(screen.data.terminal_id, 'opencode'); assert.match(screen.data.screen, /OpenCode/);
  const sent = await call('input', { text: 'status' }, token);
  assert.equal(sent.status, 200); assert.equal(sent.data.terminal_id, 'opencode');
  const keys = seen.filter(args => args.includes('send-keys'));
  assert.ok(keys.length > 0 && keys.every(args => args.includes('main:0') && !args.includes('main:1')));
  assert.ok(seen.filter(args => args.includes('capture-pane')).every(args => args.includes('main:0')));
  // New contract for the extra shell keeps working alongside.
  assert.equal((await call('input', { terminal_id: shell, text: 'pwd' }, token)).status, 200);
  // Guards stay strict for the legacy form.
  assert.equal((await call('screen', {}, null)).status, 403);
  assert.equal((await call('input', { text: 'x' }, 'f'.repeat(64))).status, 403);
  assert.equal((await call('input', { text: 'x' }, token, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await call('screen', {}, token, { Origin: undefined })).status, 403);
  assert.equal((await call('input', { text: 'x' }, token, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('input', { text: 'bad\u0001' }, token)).status, 400);
  assert.equal((await call('input', { text: 'x'.repeat(4001) }, token)).status, 400);
  assert.equal((await call('input', { text: 5 }, token)).status, 400);
  assert.equal((await call('input', { text: 'x', extra: 1 }, token)).status, 400);
  assert.equal((await call('input', {}, token)).status, 400);
  assert.equal((await call('input', { terminal_id: 'term_zz', text: 'x' }, token)).status, 400);
  assert.equal((await call('screen', { extra: 1 }, token)).status, 400);
  assert.equal((await call('lock', {}, token)).status, 200);
  assert.equal((await call('screen', {}, token)).status, 403);
});

test('terminal refuses to expose a shell when no existing OpenCode session is configured', () => {
  assert.equal(createMainTerminal().enabled, false);
});
