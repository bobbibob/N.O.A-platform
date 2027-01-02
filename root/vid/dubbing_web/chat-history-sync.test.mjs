import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistorySync, historyWindowParams, windowHistory } from './chat-history-sync.mjs';

test('history delta sends only new/changed messages and removes obsolete ones', () => {
  const sync = createHistorySync(), chat = {};
  const first = sync(chat, { messages: [{ id: '1', text: 'old' }, { id: '2', text: 'partial' }], activity: 'running' });
  assert.equal(first.incremental, false);
  const same = sync(chat, { messages: first.messages, activity: 'idle' }, first.revision);
  assert.equal(same.incremental, true); assert.deepEqual(same.messages, []); assert.equal(same.activity, 'idle');
  const changed = sync(chat, { messages: [{ id: '2', text: 'done' }, { id: '3', text: 'new' }] }, first.revision);
  assert.deepEqual(changed.removed, ['1']); assert.deepEqual(changed.order, ['2', '3']); assert.equal(changed.messages.length, 2);
  assert.equal(sync({}, { messages: [] }, first.revision).incremental, false);
  assert.equal(sync(chat, { messages: [] }, 'unknown').incremental, false);
});

test('history window: last 300 by default, limit/all, older pages by before, bad parameters rejected', () => {
  const history = { messages: Array.from({ length: 350 }, (_, i) => ({ id: `m${i}` })), activity: 'idle' };
  const params = query => historyWindowParams(new URLSearchParams(query));
  const last = windowHistory(history, params(''));
  assert.equal(last.messages.length, 300); assert.equal(last.messages[0].id, 'm50'); assert.equal(last.has_more, true); assert.equal(last.total, 350); assert.equal(last.activity, 'idle');
  const older = windowHistory(history, params('limit=40&before=m50'));
  assert.deepEqual([older.messages[0].id, older.messages.at(-1).id, older.has_more], ['m10', 'm49', true]);
  assert.equal(windowHistory(history, params('before=m10')).has_more, false);
  assert.equal(windowHistory(history, params('limit=all')).messages.length, 350);
  assert.equal(windowHistory(history, params('before=nope')), null);
  for (const bad of ['limit=0', 'limit=1001', 'limit=-1', 'limit=abc', 'limit=', 'before=']) assert.ok(params(bad).error, bad);
});
