// Append-only transcript of one logical session plus a small meta document.
// Layout: <root>/<logical_id>/transcript.jsonl (one event per line, seq strictly +1)
//         <root>/<logical_id>/meta.json        (engine bindings, models, cursors; atomic rename)
// The transcript is the single source of truth for what the user sees.
import { mkdir, readFile, writeFile, rename, open, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export const LOGICAL_ID = /^(lgs_[a-z0-9]{8,64}|ses[A-Za-z0-9_-]{4,80})$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

export function newLogicalId() { return 'lgs_' + randomUUID().replaceAll('-', ''); }

export function createStore({ root, lockStaleMs = 30_000 }) {
  if (!root) throw new Error('root required');
  const cache = new Map();          // id -> { meta, events, byEventId }
  const queues = new Map();         // in-process serialization per logical id
  const dirOf = id => { if (!LOGICAL_ID.test(id || '')) throw fail(404, 'logical session not found'); return path.join(root, id); };

  async function withLock(id, fn) {
    const prev = queues.get(id) || Promise.resolve();
    let release;
    const mine = new Promise(r => { release = r; });
    queues.set(id, prev.then(() => mine));
    await prev;
    const lockFile = path.join(dirOf(id), '.lock');
    try {
      await mkdir(dirOf(id), { recursive: true, mode: 0o700 });
      await acquireFileLock(lockFile, lockStaleMs);
      try { return await fn(); } finally { await rm(lockFile, { force: true }); }
    } finally { release(); if (queues.get(id) === mine) queues.delete(id); }
  }

  // The last seq actually stored on disk. Two writers can allocate the same seq from a
  // stale in-memory cache, so the file — not the cache — decides the next number.
  // Only the tail is read (the journal can be tens of MB); the whole file only if one line is longer.
  async function lastSeqOnDisk(id) {
    try {
      const file = path.join(dirOf(id), 'transcript.jsonl');
      let raw;
      const handle = await open(file, 'r');
      try {
        const { size } = await handle.stat();
        const length = Math.min(size, 256 * 1024);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, size - length);
        raw = buffer.toString('utf8');
        if (length < size) {
          // Drop the partial first line; no full line after it -> read the whole file.
          const cut = raw.indexOf('\n');
          raw = cut >= 0 && raw.slice(cut + 1).trim() ? raw.slice(cut + 1) : await readFile(file, 'utf8');
        }
      } finally { await handle.close(); }
      const lines = raw.split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        try { const event = JSON.parse(line); return Number.isSafeInteger(event?.seq) ? event.seq : 0; } catch { return 0; }
      }
    } catch {}
    return 0;
  }

  async function load(id) {
    if (cache.has(id)) return cache.get(id);
    const dir = dirOf(id);
    let meta = null, raw = '';
    try { meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    try { raw = await readFile(path.join(dir, 'transcript.jsonl'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const events = [];
    // Complete lines end with '\n'. A crash can leave only an unterminated final fragment:
    // it is dropped (its write was never acknowledged). Any bad complete line is corruption.
    const complete = raw.endsWith('\n') ? raw : raw.slice(0, raw.lastIndexOf('\n') + 1);
    const torn = complete.length !== raw.length;
    // A duplicate seq (two writers, stale cache) is healed: the record is kept, renumbered
    // and the file is rewritten. Losing a message is worse than a repaired counter.
    let healed = false;
    let skippedDuplicates = 0;
    const seenIds = new Map();
    complete.split('\n').slice(0, -1).forEach((line, i) => {
      let event = null;
      try { event = JSON.parse(line); } catch {}
      if (!event || typeof event.event_id !== 'string') throw fail(500, `transcript corrupted at line ${i + 1}`);
      const known = seenIds.get(event.event_id);
      if (known) {
        // The same record written twice (benign duplicate write): keep the first one.
        if (known.type === event.type && (known.text ?? null) === (event.text ?? null)) { skippedDuplicates++; return; }
        throw fail(500, `transcript corrupted at line ${i + 1}`);
      }
      if (event.seq !== events.length + 1) {
        event = { ...event, seq: events.length + 1 };
        healed = true;
      }
      events.push(event);
      seenIds.set(event.event_id, event);
    });
    // Serialize only when the file is actually rewritten (before applyAcks fills seen_by).
    if (torn || healed || skippedDuplicates) {
      const temporary = path.join(dir, `transcript.jsonl.${randomUUID()}.tmp`);
      await writeFile(temporary, events.length ? events.map(e => JSON.stringify(e)).join('\n') + '\n' : '', { mode: 0o600 });
      await rename(temporary, path.join(dir, 'transcript.jsonl'));
    }
    applyAcks(events);
    const value = { meta, events, byEventId: seenIds, recoveredTornTail: torn, healedDuplicateSeq: healed, skippedDuplicateRecords: skippedDuplicates };
    cache.set(id, value);
    return value;
  }

  async function saveMeta(id, meta) {
    const dir = dirOf(id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `meta.json.${randomUUID()}.tmp`);
    await writeFile(tmp, JSON.stringify(meta, null, 2), { mode: 0o600 });
    await rename(tmp, path.join(dir, 'meta.json'));
    (await load(id)).meta = meta;
  }

  // Idempotent by event_id: the same event_id with identical payload returns the stored event.
  async function append(id, input) {
    const state = await load(id);
    if (!input.event_id) throw fail(400, 'event_id required');
    const existing = state.byEventId.get(input.event_id);
    if (existing) {
      if (existing.type !== input.type || (existing.text ?? null) !== (input.text ?? null)) throw fail(409, 'event_id reused for different content');
      return { event: existing, duplicate: true };
    }
    // The next seq comes from the file, so a stale cache can never hand out a number twice.
    const diskSeq = await lastSeqOnDisk(id);
    const base = Math.max(state.events.length, diskSeq);
    const event = { ...input, seq: base + 1, at: input.at ?? Date.now(), seen_by: [...new Set(input.seen_by || [])] };
    const handle = await open(path.join(dirOf(id), 'transcript.jsonl'), 'a', 0o600);
    try { await handle.write(JSON.stringify(event) + '\n'); await handle.sync(); } finally { await handle.close(); }
    state.events.push(event); state.byEventId.set(event.event_id, event);
    return { event, duplicate: false };
  }

  // seen_by is the only mutable aspect of an event; it is persisted as a separate
  // append-only "ack" record so the original line is never rewritten.
  async function markSeen(id, seqs, engine) {
    const state = await load(id);
    const changed = seqs.filter(s => { const e = state.events[s - 1]; return e && !e.seen_by.includes(engine); });
    if (!changed.length) return;
    await append(id, { event_id: `ack_${engine}_${changed[0]}_${changed.at(-1)}_${changed.length}`, type: 'ack', engine, seqs: changed, visible: false, seen_by: [] });
    for (const s of changed) state.events[s - 1].seen_by.push(engine);
  }

  function invalidate(id) { cache.delete(id); }
  return { load, append, saveMeta, markSeen, withLock, invalidate, dirOf };
}

// Rebuild seen_by from ack records after a reload (acks are the durable form).
export function applyAcks(events) {
  for (const e of events) if (e.type === 'ack') for (const s of e.seqs) { const t = events[s - 1]; if (t && !t.seen_by.includes(e.engine)) t.seen_by.push(e.engine); }
  return events;
}

async function acquireFileLock(file, staleMs) {
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      const h = await open(file, 'wx', 0o600);
      await h.write(JSON.stringify({ pid: process.pid, at: Date.now() })); await h.close();
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const info = JSON.parse(await readFile(file, 'utf8'));
        let alive = true; try { process.kill(info.pid, 0); } catch { alive = false; }
        if (!alive || Date.now() - info.at > staleMs) { await rm(file, { force: true }); continue; }
      } catch { const s = await stat(file).catch(() => null); if (!s || Date.now() - s.mtimeMs > staleMs) { await rm(file, { force: true }); continue; } }
      await new Promise(r => setTimeout(r, 25));
    }
  }
  throw fail(423, 'logical session is locked by another process');
}
