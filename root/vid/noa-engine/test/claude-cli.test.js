import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLine } from '../src/providers/claude-cli.js';

test('text_delta → text', () => {
  const l = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'привет' } } });
  assert.deepEqual(parseLine(l), [{ type: 'text', text: 'привет' }]);
});
test('assistant tool_use → tool_call(external)', () => {
  const l = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { p: 1 } }] } });
  assert.deepEqual(parseLine(l), [{ type: 'tool_call', id: 't1', name: 'Read', input: { p: 1 }, external: true }]);
});
test('result → usage + stop; ошибка → stop error', () => {
  const ok = parseLine(JSON.stringify({ type: 'result', usage: { input_tokens: 5, output_tokens: 7 }, total_cost_usd: 0.01 }));
  assert.equal(ok[0].outputTokens, 7); assert.equal(ok[1].reason, 'end_turn');
  const bad = parseLine(JSON.stringify({ type: 'result', is_error: true, result: 'boom' }));
  assert.equal(bad[1].reason, 'error'); assert.equal(bad[1].error, 'boom');
});
test('мусор игнорируется', () => assert.deepEqual(parseLine('not json'), []));
