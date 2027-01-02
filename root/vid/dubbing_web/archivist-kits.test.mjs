import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createArchivistKits, sameDelivery, KIT_MARKER } from './archivist-kits.mjs';
import { createRoomDelivery, roomPromptId } from './room-delivery.mjs';
import { createOpenCodeDispatcher } from '/root/.noa/modules/studio/src/opencode-dispatch.mjs';
import { createChatSessions } from './chat-sessions.mjs';

process.env.ARCHIVIST_KIT_ONCE_FILE = TEST_ROOT + '/archivist-kit-once.json';

const kitOf = text => `${KIT_MARKER} kit=k1 agent=a role=r]]\nзнания\n[[/ARCHIVIST_KIT_V1]]\n\n${text}`;
const fakeKit = calls => async input => { calls.push(input); return { text: kitOf(input.text), status: 'injected', kit_id: 'k1' }; };
const failOpen = async ({ text }) => ({ text, status: 'fail_open', blocker: 'archivist_timeout' });

test('sameDelivery: plain or kitted text of the same original is one delivery, anything else is not', () => {
  assert.ok(sameDelivery('abc', 'abc'));
  assert.ok(sameDelivery(kitOf('abc'), 'abc'));
  assert.ok(!sameDelivery(kitOf('abcd'), 'abc'));
  assert.ok(!sameDelivery('[[OTHER]]\n\nabc', 'abc'));
  assert.ok(!sameDelivery(undefined, 'abc'));
});

test('kits module is fail-open even when the Archivist cannot be imported, logs no task text', async () => {
  const logs = [];
  const withKit = createArchivistKits({ load: async () => { throw new Error('ENOENT'); }, log: m => logs.push(m), enabled: true });
  const r = await withKit({ sessionId: 'ses_x', text: 'СЕКРЕТНАЯ задача', source: 'room', deliveryId: 'd1' });
  assert.deepEqual([r.text, r.status, r.blocker], ['СЕКРЕТНАЯ задача', 'fail_open', 'archivist_module_unavailable']);
  assert.ok(!logs.join('').includes('СЕКРЕТНАЯ'));
  const off = createArchivistKits({ enabled: false, load: async () => { throw new Error('must not load'); } });
  assert.equal((await off({ text: 't' })).status, 'disabled');
});

test('kits module passes the real parent_id of an unregistered subagent', async () => {
  const seen = [];
  const withKit = createArchivistKits({ enabled: true, parentOf: id => (id === 'ses_child' ? 'ses_parent' : undefined),
    load: async () => ({ createKitInjector: () => async input => { seen.push(input); return { text: kitOf(input.text), status: 'injected' }; } }) });
  await withKit({ sessionId: 'ses_child', text: 't', source: 'room', deliveryId: 'd' });
  assert.equal(seen[0].parentSessionId, 'ses_parent');
});

const room = { id: 'room_11111111-1111-4111-8111-111111111111', title: 'Проверка', participants: [{ id: 'ses_alina', name: 'координатор', active: true }, { id: 'ses_daniil', name: 'медиа-агент', active: true }] };
const message = { id: 'rmsg_22222222-2222-4222-8222-222222222222', text: 'Проверь страницу', receipts: { ses_daniil: { status: 'queued' } } };

test('room (OpenCode): kit precedes the verbatim prompt; a fail-open retry still confirms the kitted admission', async () => {
  const calls = []; let admitted; let timeout = false;
  const run = async (_, args) => {
    if (args[1] === 'post') {
      const p = JSON.parse(args[4]);
      if (timeout) throw new Error('timeout');
      admitted = { id: p.id, payload: p }; return { stdout: JSON.stringify({ data: admitted }) };
    }
    if (args[2].endsWith('/inbox')) return { stdout: JSON.stringify({ data: [admitted] }) };
    throw new Error('unexpected');
  };
  const first = await createRoomDelivery({ run, withKit: fakeKit(calls) })({ room, message, recipientId: 'ses_daniil' });
  const id = roomPromptId(room.id, message.id, 'ses_daniil');
  assert.equal(first.prompt_id, id);
  assert.ok(admitted.payload.text.startsWith(KIT_MARKER));
  assert.ok(admitted.payload.text.endsWith(calls[0].text), 'original prompt kept verbatim after the kit');
  assert.deepEqual([calls[0].source, calls[0].deliveryId, calls[0].sessionId], ['room', id, 'ses_daniil']);
  timeout = true;   // the same delivery retried, Archivist now fails open: must not be a false 409
  assert.equal((await createRoomDelivery({ run, withKit: failOpen })({ room, message, recipientId: 'ses_daniil' })).status, 'accepted');
  admitted.payload.text = kitOf('чужой текст');
  await assert.rejects(createRoomDelivery({ run, withKit: failOpen })({ room, message, recipientId: 'ses_daniil' }), e => e.status === 409);
});

test('room (Claude): kitted text goes to the recipient runner under the stable ID', async () => {
  const calls = []; const queued = [];
  const claude = { owns: () => true, enqueue: async (rid, item) => { queued.push([rid, item]); return { id: item.messageId }; } };
  await createRoomDelivery({ claude, withKit: fakeKit(calls) })({ room, message, recipientId: 'ses_daniil' });
  assert.equal(queued[0][1].messageId, roomPromptId(room.id, message.id, 'ses_daniil'));
  assert.ok(queued[0][1].text.startsWith(KIT_MARKER) && queued[0][1].text.endsWith(calls[0].text));
});

test('studio dispatch to media agent: one kit per stable video delivery ID, text kept verbatim', async () => {
  const calls = [];
  const dispatcher = createOpenCodeDispatcher({ sessionId: 'ses_daniil', executable: '/bin/false', withKit: fakeKit(calls) });
  // /bin/false fails both the prompt and the inbox check: we only inspect what was prepared.
  await assert.rejects(dispatcher({ id: '33333333-3333-4333-8333-333333333333' }));
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].source, calls[0].deliveryId, calls[0].sessionId], ['studio', 'msg_web_33333333333343338333333333333333', 'ses_daniil']);
  assert.ok(calls[0].text.includes('медиа-агент'));
});

test('agent message: 8000-char limit applies to the sender text only; kitted admission confirmed on a plain retry', async () => {
  const directory = await mkdtemp('/tmp/opencode/kit-agent-message-');
  const file = directory + '/sessions.json';
  await writeFile(file, JSON.stringify([
    { id: 'ses_web_a', title: 'Агент A', kind: 'agent', app_managed: true },
    { id: 'ses_web_b', title: 'Агент B', kind: 'agent', app_managed: true },
  ]));
  let admission; let fail = false; let kit = fakeKit([]);
  const run = async (_, args) => {
    if (args[1] === 'post') {
      const p = JSON.parse(args[4]);
      if (fail) throw new Error('timeout after admission');
      admission = { id: p.id, sessionID: 'ses_web_b', type: 'synthetic', payload: { text: p.text, metadata: p.metadata } };
      return { stdout: JSON.stringify({ data: admission }) };
    }
    if (args[2].endsWith('/inbox')) return { stdout: JSON.stringify({ data: [admission] }) };
    throw new Error('unexpected');
  };
  const registry = await createChatSessions({ sessionId: 'ses_main', file, run, since: 100, withKit: input => kit(input) });
  const input = { from_id: 'ses_web_a', to_id: 'ses_web_b', text: 'я'.repeat(8000), request_id: '44444444-4444-4444-8444-444444444444' };
  const accepted = await registry.sendAgentMessage(input);
  assert.equal(accepted.status, 'accepted');
  assert.ok(admission.payload.text.startsWith(KIT_MARKER) && admission.payload.text.length > 8000);
  assert.ok(admission.payload.text.endsWith('я'.repeat(8000)));
  fail = true; kit = failOpen;
  assert.deepEqual(await registry.sendAgentMessage(input), accepted);
  await rm(directory, { recursive: true, force: true });
});

test('end to end with the real kits.py: media agent gets a kit, audit keeps no task text (temp audit dir)', async () => {
  const out = await mkdtemp('/tmp/opencode/kit-audit-');
  const before = process.env.ARCHIVIST_DATA;
  process.env.ARCHIVIST_DATA = out;
  try {
    const withKit = createArchivistKits({ node: 'vps1', enabled: true });
    const task = 'Озвучка видео на испанский UNIQUE-E2E-TEXT';
    const r = await withKit({ sessionId: 'ses_agent_main_noa0722905d97dd992a53b136ca85180', text: task, source: 'studio', deliveryId: 'msg_web_e2e' });
    assert.equal(r.status, 'injected', JSON.stringify(r.blockers || r.blocker));
    assert.ok(r.text.startsWith(KIT_MARKER) && r.text.endsWith(task));
    const again = await withKit({ sessionId: 'ses_agent_main_noa0722905d97dd992a53b136ca85180', text: task, source: 'studio', deliveryId: 'msg_web_e2e' });
    assert.deepEqual([again.status, again.kit_id], ['reused_for_retry', r.kit_id]);
    const audit = await readFile(out + '/audit/audit.jsonl', 'utf8');
    assert.ok(!audit.includes('UNIQUE-E2E-TEXT'));
    assert.match(audit, /"agent": ?"daniil"/);
  } finally {
    if (before === undefined) delete process.env.ARCHIVIST_DATA; else process.env.ARCHIVIST_DATA = before;
    await rm(out, { recursive: true, force: true });
  }
});

test('kits module: one kit per recipient per 12 h, a retry of the same delivery still reaches kits.py, survives a restart', async () => {
  const stampFile = TEST_ROOT + '/once-a.json';
  let calls = 0, t = 1000;
  const mk = () => createArchivistKits({ enabled: true, stampFile, now: () => t,
    load: async () => ({ createKitInjector: () => async input => { calls++; return { text: kitOf(input.text), status: 'injected', kit_id: 'k1' }; } }) });
  let withKit = mk();
  const first = await withKit({ sessionId: 'ses_a', text: 'СЕКРЕТ задача', source: 'room', deliveryId: 'd1' });
  assert.ok(first.text.startsWith(KIT_MARKER));
  const retry = await withKit({ sessionId: 'ses_a', text: 'СЕКРЕТ задача', source: 'room', deliveryId: 'd1' });
  assert.equal(calls, 2); assert.ok(retry.text.startsWith(KIT_MARKER));
  const next = await withKit({ sessionId: 'ses_a', text: 'другая', source: 'studio', deliveryId: 'd2' });
  assert.deepEqual([next.text, next.status, calls], ['другая', 'once_done', 2]);
  await withKit({ sessionId: 'ses_b', text: 'x', source: 'room', deliveryId: 'd3' });
  assert.equal(calls, 3);
  let saved = '';   // the stamp file is written asynchronously; poll (slow under load)
  for (let i = 0; i < 100 && !saved.includes('ses_b'); i++) { await new Promise(r => setTimeout(r, 50)); saved = await readFile(stampFile, 'utf8').catch(() => ''); }
  assert.ok(saved.includes('ses_a') && !saved.includes('СЕКРЕТ'));
  withKit = mk();   // restart: the stamp file is read back
  assert.equal((await withKit({ sessionId: 'ses_a', text: 'y', source: 'room', deliveryId: 'd4' })).status, 'once_done');
  t += 12 * 60 * 60 * 1000 + 1;
  assert.ok((await withKit({ sessionId: 'ses_a', text: 'y', source: 'room', deliveryId: 'd5' })).text.startsWith(KIT_MARKER));
  assert.equal(calls, 4);
});

test('kits module: agent messages get no kit; fail-open backs off 30 min; concurrent deliveries spawn one call', async () => {
  let calls = 0, t = 0, mode = 'fail', gate;
  const logs = [];
  const withKit = createArchivistKits({ enabled: true, stampFile: null, now: () => t, log: m => logs.push(m),
    load: async () => ({ createKitInjector: () => async input => { calls++; if (gate) await gate; return mode === 'fail' ? { text: input.text, status: 'fail_open', blocker: 'archivist_timeout' } : { text: kitOf(input.text), status: 'injected' }; } }) });
  const am = await withKit({ sessionId: 'ses_a', text: 'СЕКРЕТ', source: 'agent-message:ses_x', deliveryId: 'm1' });
  assert.deepEqual([am.text, am.status, calls], ['СЕКРЕТ', 'skipped_agent_message', 0]);
  assert.equal((await withKit({ sessionId: 'ses_a', text: 'СЕКРЕТ', source: 'room', deliveryId: 'd1' })).status, 'fail_open');
  mode = 'ok';
  assert.equal((await withKit({ sessionId: 'ses_a', text: 't', source: 'room', deliveryId: 'd2' })).status, 'once_done');
  t += 30 * 60 * 1000 + 1;
  assert.equal((await withKit({ sessionId: 'ses_a', text: 't', source: 'room', deliveryId: 'd3' })).status, 'injected');
  assert.equal(calls, 2);
  let open; gate = new Promise(r => { open = r; });
  const a = withKit({ sessionId: 'ses_c', text: '1', source: 'room', deliveryId: 'c1' });
  await new Promise(r => setImmediate(r));
  const b = await withKit({ sessionId: 'ses_c', text: '2', source: 'room', deliveryId: 'c2' });
  open(); await a;
  assert.deepEqual([b.status, calls], ['once_done', 3]);
  assert.ok(!logs.join('').includes('СЕКРЕТ'));
});
