import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRooms } from '../../src/collab/rooms.mjs';
import { createFederation, newIdentity, signMsg } from '../../src/collab/federation.mjs';

test('комната: роли, курсор, лимит ходов агентов подряд', async () => {
  const woke = []; const r = createRooms({ agentTurn: async (w, t) => woke.push(w), maxAgentRun: 2 });
  r.create({ id: 'r', owner: 'robert' }); r.join('r', 'bot', { kind: 'agent' }); r.join('r', 'bot2', { kind: 'agent' }); r.join('r', 'obs', { role: 'observer' });
  assert.equal((await r.post('r', 'obs', 'x')).status, 'read_only');
  assert.equal((await r.post('r', 'zzz', 'x')).status, 'not_member');
  await r.post('r', 'robert', 'привет'); assert.deepEqual(woke.sort(), ['bot', 'bot2']);
  assert.equal(r.read('r', 'obs').length, 1); assert.equal(r.read('r', 'obs').length, 0);
  assert.equal((await r.post('r', 'bot', 'a')).status, 'ok'); assert.equal((await r.post('r', 'bot2', 'b')).status, 'ok');
  assert.equal((await r.post('r', 'bot', 'c')).status, 'agent_run_limit');
  assert.equal((await r.post('r', 'robert', 'сброс')).status, 'ok'); assert.equal((await r.post('r', 'bot', 'd')).status, 'ok');
});
test('федерация: токен одноразовый, подтверждение, подпись, отзыв', () => {
  let t = 1000; const f = createFederation({ dir: mkdtempSync(join(tmpdir(), 'fed-')), now: () => t });
  const id = newIdentity(), tok = f.invite({ room: 'r' });
  assert.equal(f.redeem('wrong', { guestId: 'g', publicKey: id.publicKey }).status, 'invalid');
  assert.equal(f.redeem(tok, { guestId: 'g', publicKey: id.publicKey }).status, 'pending');
  assert.equal(f.redeem(tok, { guestId: 'g2', publicKey: id.publicKey }).status, 'invalid');
  const msg = { payload: 'hello', sig: signMsg(id.privateKey, 'hello') };
  assert.equal(f.authenticate('g', msg).reason, 'pending');
  f.approve('g'); assert.equal(f.authenticate('g', msg).ok, true);
  assert.equal(f.authenticate('g', { payload: 'hello!', sig: msg.sig }).reason, 'bad_signature');
  f.revoke('g'); assert.equal(f.authenticate('g', msg).ok, false);
  assert.ok(f.audit().some(e => e.event === 'revoke'));
});
test('федерация: срок приглашения, офлайн 24 ч, файлы с версиями и защита пути', () => {
  let t = 0; const dir = mkdtempSync(join(tmpdir(), 'fed-')), f = createFederation({ dir, now: () => t });
  const old = f.invite({ room: 'r' }); t = 25 * 3_600_000;
  assert.equal(f.redeem(old, { guestId: 'x', publicKey: 'k' }).status, 'invalid');
  const id = newIdentity(), tok = f.invite({ room: 'r' }); f.redeem(tok, { guestId: 'g', publicKey: id.publicKey }); f.approve('g');
  const a = f.writeFile('g', 'a.txt', '1'), b = f.writeFile('g', 'a.txt', '2');
  assert.equal(a.version, 1); assert.equal(b.version, 2); assert.equal(readFileSync(a.file, 'utf8'), '1');
  assert.equal(f.writeFile('g', '../../evil', 'x').status, 'bad_path');
  f.enqueue('g', 'm1'); t += 25 * 3_600_000; f.enqueue('g', 'm2');
  assert.deepEqual(f.collect('g'), ['m2']);
});
