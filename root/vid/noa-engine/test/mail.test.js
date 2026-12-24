import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailbox } from '../src/collab/mailbox.mjs';
import { mailTools, drainInto } from '../src/plugins/mail.js';
test('письмо от A к B: queued при занятом, доставляется в начале хода', async () => {
  const mb = createMailbox({ isBusy: () => true, wake: async () => {} });
  const [send] = mailTools(mb, 'A');
  assert.match(await send.run({ to: 'B', text: 'привет', type: 'task' }), /queued/);
  const out = drainInto(mb, 'B', [{ role: 'user', content: 'работай' }]);
  assert.match(out[0].content, /привет/); assert.match(out[0].content, /работай/);
  assert.equal(drainInto(mb, 'B', [{ role: 'user', content: 'x' }])[0].content, 'x');
});
