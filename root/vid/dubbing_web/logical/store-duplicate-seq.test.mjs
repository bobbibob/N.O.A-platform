import { TEST_ROOT } from '../test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createStore } from './store.mjs';

const dir = async name => { const p = path.join(TEST_ROOT, name); await mkdir(p, { recursive: true }); return p; };

test('a duplicate seq from two writers is healed: records are kept, renumbered and the file is rewritten', async () => {
  const root = await dir('store-duplicate-seq');
  const id = 'ses_duplicate_seq_case';
  const transcript = path.join(root, id, 'transcript.jsonl');
  await mkdir(path.dirname(transcript), { recursive: true, mode: 0o700 });
  // Two different messages received the same seq=2 (stale in-memory cache in two processes).
  await writeFile(transcript, [
    JSON.stringify({ event_id: 'e1', seq: 1, type: 'assistant_message', text: 'один', seen_by: [] }),
    JSON.stringify({ event_id: 'e2', seq: 2, type: 'assistant_message', text: 'два', seen_by: [] }),
    JSON.stringify({ event_id: 'e3', seq: 2, type: 'assistant_message', text: 'три', seen_by: [] }),
    JSON.stringify({ event_id: 'e4', seq: 3, type: 'assistant_message', text: 'четыре', seen_by: [] }),
  ].join('\n') + '\n', { mode: 0o600 });

  const store = createStore({ root });
  const state = await store.load(id);
  assert.equal(state.events.length, 4, 'ни одно сообщение не потеряно');
  assert.deepEqual(state.events.map(e => e.seq), [1, 2, 3, 4], 'seq строго +1 после починки');
  assert.deepEqual(state.events.map(e => e.text), ['один', 'два', 'три', 'четыре']);
  assert.equal(state.healedDuplicateSeq, true);
  const onDisk = (await readFile(transcript, 'utf8')).trim().split('\n').map(line => JSON.parse(line).seq);
  assert.deepEqual(onDisk, [1, 2, 3, 4], 'файл перезаписан с исправленными номерами');
  // The healed file loads without any repair on the second pass.
  const again = await createStore({ root }).load(id);
  assert.equal(again.healedDuplicateSeq, false);
  assert.equal(again.events.length, 4);
});

test('a repeated record (same event_id, same content) is skipped, a different payload under the same id is corruption', async () => {
  const root = await dir('store-real-duplicate');
  const id = 'ses_real_duplicate_case';
  const transcript = path.join(root, id, 'transcript.jsonl');
  await mkdir(path.dirname(transcript), { recursive: true, mode: 0o700 });
  await writeFile(transcript, [
    JSON.stringify({ event_id: 'e1', seq: 1, type: 'assistant_message', text: 'один', seen_by: [] }),
    JSON.stringify({ event_id: 'e1', seq: 2, type: 'assistant_message', text: 'один', seen_by: [] }),
  ].join('\n') + '\n', { mode: 0o600 });
  const state = await createStore({ root }).load(id);
  assert.equal(state.events.length, 1, 'безобидный дубль записи пропущен, сообщение не потеряно');
  assert.equal(state.skippedDuplicateRecords, 1);

  const other = path.join(root, 'ses_conflicting_id');
  await mkdir(other, { recursive: true, mode: 0o700 });
  await writeFile(path.join(other, 'transcript.jsonl'), [
    JSON.stringify({ event_id: 'e1', seq: 1, type: 'assistant_message', text: 'один', seen_by: [] }),
    JSON.stringify({ event_id: 'e1', seq: 2, type: 'assistant_message', text: 'совсем другой текст', seen_by: [] }),
  ].join('\n') + '\n', { mode: 0o600 });
  await assert.rejects(createStore({ root }).load('ses_conflicting_id'), error => /corrupted/.test(error.message));
});

test('append never reuses a seq that is already stored on disk (stale cache case)', async () => {
  const root = await dir('store-stale-cache');
  const id = 'ses_stale_cache_case';
  const store = createStore({ root });
  const first = await store.withLock(id, () => store.append(id, { event_id: 'x1', type: 'assistant_message', text: 'один', seen_by: [] }));
  assert.equal(first.event.seq, 1);
  // Another process appends behind our back: our cache still thinks there is one event.
  const transcript = path.join(root, id, 'transcript.jsonl');
  await writeFile(transcript, [
    JSON.stringify({ event_id: 'x1', seq: 1, type: 'assistant_message', text: 'один', seen_by: [] }),
    JSON.stringify({ event_id: 'x2', seq: 2, type: 'assistant_message', text: 'два', seen_by: [] }),
  ].join('\n') + '\n', { mode: 0o600 });
  const second = await store.append(id, { event_id: 'x3', type: 'assistant_message', text: 'три', seen_by: [] });
  assert.equal(second.event.seq, 3, 'номер взят с диска, дубликата нет');
  const seqs = (await readFile(transcript, 'utf8')).trim().split('\n').map(line => JSON.parse(line).seq);
  assert.deepEqual(seqs, [1, 2, 3]);
});
