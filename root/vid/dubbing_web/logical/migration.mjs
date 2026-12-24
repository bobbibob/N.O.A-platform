// Phase 2: move one agent of the first web onto the unified logical session, one agent at a time.
// Adapted from web-agents/roman-unified-phase1/lib/migrate.mjs (FIRST_WEB_SOURCE visibility, 409 on
// queued/running work), written in the live journal format (event_id oc_<id> / cl_<id>, the same IDs
// the live sync produces), so anything that arrives after the import is picked up idempotently.
//
// Flag: <root>/registry.json {enabled, agents: {<ses>: {state}}}. Only state "enabled" (and the global
// switch on) makes an agent read/write its unified journal under <root>/<ses>/; "migrating" freezes the
// web's writes to that agent; anything else is the previous behaviour. Old sources (OpenCode sessions,
// Claude transcripts, the phase-1 journals in logical-sessions/) are never modified or removed:
// rollback = state "disabled" (one agent) or enabled:false (all). LOGICAL_UNIFIED=off overrides the file.
import { readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile, rename, open, rm, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { computeDelta } from './delta.mjs';
import { ocKey, clKey } from './shared-session.mjs';

export const FIRST_WEB_SOURCE = 'alina-dubbing-chat';   // opencode-chat.mjs
export const UNIFIED_ROOT = '/root/.config/noa/logical-unified';
const fail = (status, message) => Object.assign(new Error(message), { status });

export function createMigrationRegistry({ root = UNIFIED_ROOT, env = process.env } = {}) {
  const file = path.join(root, 'registry.json');
  let cached = { key: null, value: { version: 1, enabled: false, agents: {} } };
  // Synchronous on purpose: chat routing (resolve) is synchronous. A stat per call; re-read on change.
  function read() {
    let info = null;
    try { info = statSync(file); } catch (error) { if (error.code !== 'ENOENT') return { version: 1, enabled: false, agents: {}, unreadable: true }; }
    const key = info ? `${info.mtimeMs}:${info.size}:${info.ino}` : 'none';
    if (key !== cached.key) {
      let value = { version: 1, enabled: false, agents: {} };
      if (info) {
        try { const parsed = JSON.parse(readFileSync(file, 'utf8')); if (parsed && typeof parsed === 'object' && parsed.agents && typeof parsed.agents === 'object') value = parsed; }
        catch { value = { version: 1, enabled: false, agents: {}, unreadable: true }; }   // fail closed: previous behaviour
      }
      cached = { key, value };
    }
    return cached.value;
  }
  const globalOn = () => env.LOGICAL_UNIFIED !== 'off' && env.LOGICAL_SESSIONS !== 'off' && read().enabled === true;
  const stateOf = id => read().agents?.[id]?.state || 'off';
  async function update(fn) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const lock = file + '.lock';
    for (let i = 0; ; i++) {
      try { const h = await open(lock, 'wx', 0o600); await h.close(); break; }
      catch (error) { if (error.code !== 'EEXIST' || i > 200) throw error; await new Promise(r => setTimeout(r, 25)); }
    }
    try {
      let current = { version: 1, enabled: false, agents: {} };
      try { current = JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const next = fn(structuredClone(current)) || current;
      const tmp = `${file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, file);
      cached.key = null;
      return next;
    } finally { await rm(lock, { force: true }); }
  }
  return {
    file, root, read, update, stateOf,
    globalOn,
    unified: id => globalOn() && stateOf(id) === 'enabled',
    // The freeze holds while the importer works, independent of the global switch.
    frozen: id => env.LOGICAL_UNIFIED !== 'off' && stateOf(id) === 'migrating',
  };
}

const isWebChat = m => typeof m.id === 'string' && m.id.startsWith('msg_chat_') && m.metadata?.source === FIRST_WEB_SOURCE;
const textOf = m => (m.content || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n');

// opencode: raw OpenCode V2 messages (GET /api/session/{id}/message, all pages, asc);
// claudeTranscript: the first web's transcript file (or null); legacy: phase-1 journal state (or null).
export function planAgentImport({ sessionId, opencode = [], claudeTranscript = null, claudeSessionId = null, legacy = null, now = Date.now() }) {
  if (!/^ses[A-Za-z0-9_-]+$/.test(sessionId)) throw fail(400, 'bad session id');
  const claudeItems = claudeTranscript?.messages ?? [];
  const busy = claudeItems.filter(m => m.status === 'queued' || m.status === 'running').length
    + opencode.filter(m => m.type === 'assistant' && !m.time?.completed).length;
  if (busy) throw fail(409, `agent ${sessionId} has ${busy} queued/running messages; wait until it is idle`);
  const generation = legacy?.meta?.claude_generation || 0;
  const OC = ocKey(sessionId), CL = claudeSessionId ? clKey(claudeSessionId, generation) : null;

  const rows = [], counts = { opencode: {}, claude: {}, excluded_context: 0, skipped_empty_assistant: 0 };
  const expected = [], visibleSource = [];
  for (const m of opencode) {
    counts.opencode[m.type] = (counts.opencode[m.type] || 0) + 1;
    const at = Number(m.time?.created) || 0, base = { event_id: `oc_${m.id}`, at, seen_by: [OC], source_engine: 'opencode', imported: true };
    if (m.type === 'user') {
      // The first web shows only its own chat prompts (msg_chat_* + source) with metadata.user_text;
      // other inputs (TUI, parent-agent tasks) stay hidden but remain context for the other engine.
      const web = isWebChat(m);
      const files = Array.isArray(web && m.metadata?.files) ? m.metadata.files : [];   // as the first web shows them
      rows.push({ ...base, type: 'user_message', origin: 'user', text: web ? (m.metadata.user_text ?? m.text ?? '') : (m.text ?? ''), visible: web, ...(files.length ? { files } : {}) });
      expected.push(base.event_id); if (web) visibleSource.push(base.event_id);
    } else if (m.type === 'assistant') {
      const text = textOf(m);
      if (!text.trim()) { counts.skipped_empty_assistant++; continue; }
      rows.push({ ...base, type: 'assistant_message', origin: 'opencode', text, visible: true, status: 'completed' });
      expected.push(base.event_id); visibleSource.push(base.event_id);
    } else if (m.type === 'synthetic') {
      // Our own <shared-history> deliveries are renderings of journal events: never re-imported.
      if (m.metadata?.source === 'logical-session' || String(m.id).startsWith('msg_ctx')) { counts.excluded_context++; continue; }
      // Room/agent/kit inputs were hidden in the first web; archived, hidden, not re-sent.
      rows.push({ ...base, type: 'internal_input', origin: 'opencode', text: m.text ?? '', visible: false });
      expected.push(base.event_id);
    }
  }
  for (const m of claudeItems) {
    counts.claude[m.role] = (counts.claude[m.role] || 0) + 1;
    if (!CL) throw fail(409, 'Claude transcript without a Claude session binding');
    const base = { event_id: `cl_${m.id}`, at: Number(m.created) || 0, seen_by: [CL], source_engine: 'claude', imported: true };
    if (m.role === 'user' && m.kind === 'chat') { rows.push({ ...base, type: 'user_message', origin: 'user', text: m.text ?? '', visible: true }); visibleSource.push(base.event_id); }
    else if (m.role === 'user') rows.push({ ...base, type: 'room_message', origin: 'room', room_id: m.meta?.room_id || null, author: m.meta?.from || 'участник', text: m.text ?? '', visible: false });
    else if (m.role === 'assistant') { rows.push({ ...base, type: 'assistant_message', origin: 'claude', text: m.text ?? '', visible: true, status: 'completed' }); visibleSource.push(base.event_id); }
    // The first web shows Claude notices as assistant bubbles; failures are not re-sent as context.
    else { rows.push({ ...base, type: 'assistant_message', origin: 'claude', text: m.text ?? '', visible: true, status: m.status === 'failed' ? 'failed' : 'notice' }); visibleSource.push(base.event_id); }
    expected.push(base.event_id);
  }

  // Phase-1 journal (main agent): keep what each native session already saw; keep events that the
  // sources no longer return. Pre-journal history counts as seen by both bound sessions, as before.
  const legacyEvents = (legacy?.events || []).filter(e => e.type !== 'ack');
  const legacyById = new Map(legacyEvents.map(e => [e.event_id, e]));
  const fromSources = new Set(rows.map(r => r.event_id));
  let legacyOnly = 0;
  for (const e of legacyEvents) if (!fromSources.has(e.event_id)) { const { seq, ...rest } = e; rows.push({ ...rest, seen_by: [...e.seen_by], legacy_only: true }); legacyOnly++; expected.push(e.event_id); if (e.type === 'user_message' || e.type === 'assistant_message') visibleSource.push(e.event_id); }
  for (const r of rows) {
    const old = legacyById.get(r.event_id);
    if (old) { r.seen_by = [...new Set([...r.seen_by, ...old.seen_by])]; continue; }
    // Not in the phase-1 journal (synced just before, under the freeze): older than its window, hidden,
    // or never journaled (e.g. files-only). The live layer would never have sent it: known to both.
    if (CL && legacy) for (const key of [OC, CL]) if (!r.seen_by.includes(key)) r.seen_by.push(key);
  }

  // Same order as the first web's view: created, then the native message ID.
  const nativeId = r => r.event_id.slice(3);
  rows.sort((a, b) => a.at - b.at || nativeId(a).localeCompare(nativeId(b)));
  const events = rows.map((r, i) => ({ ...r, seq: i + 1 }));

  const ids = new Set(events.map(e => e.event_id));
  const visibleJournal = events.filter(e => (e.type === 'user_message' || e.type === 'assistant_message') && e.visible !== false).map(e => e.event_id);
  const keys = [OC, ...(CL ? [CL] : [])];
  const pending = evs => Object.fromEntries(keys.map(k => [k, computeDelta(evs, k).seqs.length]));
  const meta = { version: 1, logical_session_id: sessionId, created: events[0]?.at ?? now, bootstrapped: true, migrated_from: 'first-web', migrated_at: now,
    claude_generation: generation, bindings: { opencode: { session_id: sessionId }, claude: claudeSessionId ? { session_id: claudeSessionId } : null } };
  const report = {
    session_id: sessionId, events: events.length, source_counts: counts, legacy_events: legacyEvents.length, legacy_only: legacyOnly,
    expected: expected.length, missing: expected.filter(id => !ids.has(id)), duplicates: events.length - ids.size,
    visible_source: visibleSource.length, visible_journal: visibleJournal.length,
    visible_equal: visibleSource.length === visibleJournal.length && new Set(visibleSource).size === visibleSource.length && visibleSource.every(id => visibleJournal.includes(id)),
    pending_delta: { legacy: legacy ? pending(legacy.events) : null, unified: pending(events) },
    checksum: createHash('sha256').update(events.map(e => `${e.event_id}:${e.text ?? ''}`).join('\n')).digest('hex'),
  };
  return { meta, events, report };
}

// Writes a plan into a fresh unified journal (refuses an existing one) and re-reads it from disk.
export async function applyAgentImport(store, plan) {
  const id = plan.meta.logical_session_id;
  return store.withLock(id, async () => {
    const state = await store.load(id);
    if (state.meta || state.events.length) throw fail(409, 'unified journal already exists');
    for (const e of plan.events) { const { seq, ...rest } = e; await store.append(id, rest); }
    await store.saveMeta(id, plan.meta);
    store.invalidate(id);
    const reread = await store.load(id);
    const ids = new Set(reread.events.map(e => e.event_id));
    const checksum = createHash('sha256').update(reread.events.map(e => `${e.event_id}:${e.text ?? ''}`).join('\n')).digest('hex');
    return { events: reread.events.length, duplicates: reread.events.length - ids.size, missing: plan.events.filter(e => !ids.has(e.event_id)).map(e => e.event_id), checksum_equal: checksum === plan.report.checksum };
  });
}
