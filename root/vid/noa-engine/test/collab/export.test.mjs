import { test } from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createEngine } from '../../src/collab/core.mjs'; import { newIdentity, createFederation } from '../../src/collab/federation.mjs';
import { exportChat, verifyPackage } from '../../src/collab/export.mjs'; import { qrMatrix } from '../../src/collab/qr.mjs';
test('экспорт чата: подпись, ссылка влезает в QR, подделка отклоняется', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-'));
  const backend = { run: async () => ({ text: 'ответ', usage: { input_tokens: 10 }, sessionId: 'ses1' }) };
  const engine = createEngine({ dir, backends: { fake: backend } });
  engine.addAgent({ id: 'a1', backend: 'fake', cwd: dir, goal: 'цель' });
  await engine.turn('a1', 'привет', { from: 'robert' });
  const identity = newIdentity(), federation = createFederation({ dir });
  const r = exportChat({ engine, agentId: 'a1', identity, federation, room: 'r1', baseUrl: 'https://example.org' });
  assert.ok(r.link.length <= 213); qrMatrix(r.link);
  assert.match(r.svg, /^<svg/);
  const v = verifyPackage(r.pkg); assert.equal(v.ok, true); assert.equal(v.body.history[0].text, 'привет');
  assert.equal(verifyPackage({ ...r.pkg, payload: r.pkg.payload.replace('привет', 'хак') }).ok, false);
  assert.equal(verifyPackage(r.pkg, { expectOwner: 'deadbeef' }).ok, false);
});
