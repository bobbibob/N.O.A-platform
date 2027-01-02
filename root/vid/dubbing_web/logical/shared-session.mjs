// One logical conversation per agent over two native sessions (OpenCode `ses…` + Claude UUID).
// Both native IDs stay; an append-only journal per agent records every visible user/assistant
// message once (event_id oc_<id> / cl_<id>) and which native session has already seen it
// (seen_by + ack events). Before a turn the target engine receives exactly the journal messages
// it has not seen yet, rendered as <shared-history> (budgeted, redacted, text only — no reasoning,
// tools or files). Nothing leaves the server except to the agent's own two engines.
import { createHash } from 'node:crypto';
import { createStore } from './store.mjs';
import { computeDelta } from './delta.mjs';

export const ocKey = sessionId => `opencode:${sessionId}`;
// A lost Claude session recreated under the same UUID is a new native session: new generation.
export const clKey = (claudeSessionId, generation = 0) => `claude:${claudeSessionId}${generation ? '#' + generation : ''}`;
// Cheap content fingerprint of a native message list: equal prints = nothing new to journal or render.
const itemPrint = m => m ? `${m.id}|${m.status}|${m.created}|${m.text?.length ?? 0}|${String(m.text ?? '').slice(-16)}|${m.files?.length ?? 0}|${m.batch ?? 0}` : '';
// The Claude view array is reused while its transcript is unchanged (≈9k items): its print is kept per array
// and recomputed when the array grows or its last (streaming) item changes.
const prints = new WeakMap();
export const listPrint = list => {
  const tail = itemPrint(list.at(-1)), hit = prints.get(list);
  if (hit?.length === list.length && hit.tail === tail) return hit.print;
  const print = list.map(itemPrint).join('\n');
  prints.set(list, { length: list.length, tail, print });
  return print;
};
export const contextMessageId = (sessionId, seqs, text) =>
  'msg_ctx' + createHash('sha256').update(`${sessionId}:${seqs.join(',')}:${text}`).digest('hex').slice(0, 24);

export function createSharedSessions({ root = '/root/.config/noa/logical-sessions', budgetChars = 24_000, enabled = process.env.LOGICAL_SESSIONS !== 'off', now = Date.now } = {}) {
  const store = createStore({ root });

  // Import new messages of both native histories. `opencode`/`claude`: [{id, role, text, created}].
  // Idempotent by event_id; a message is seen by the native session that produced/received it.
  async function sync(id, { opencode = [], claude = [], claudeSessionId = null, claudeStartedAt = null }) {
    return store.withLock(id, async () => {
      const state = await store.load(id);
      if (!state.meta) {
        await store.saveMeta(id, { version: 1, logical_session_id: id, created: now(), bindings: { opencode: { session_id: id }, claude: claudeSessionId ? { session_id: claudeSessionId } : null } });
      }
      const fresh = [];
      const claudeNow = claudeSessionId ? clKey(claudeSessionId, state.meta?.claude_generation || 0) : null;
      for (const [origin, list, key] of [['opencode', opencode, ocKey(id)], ['claude', claude, claudeNow]]) {
        if (!key) continue;
        for (const m of list) {
          // A still-streaming answer would be frozen half-written in the append-only journal: wait for it.
          if (!m?.id || !['user', 'assistant'].includes(m.role) || typeof m.text !== 'string' || !m.text.trim() || m.status === 'streaming') continue;
          const eventId = `${origin === 'opencode' ? 'oc' : 'cl'}_${m.id}`;
          if (state.byEventId.has(eventId)) continue;
          fresh.push({ event_id: eventId, type: m.role === 'user' ? 'user_message' : 'assistant_message', origin: m.role === 'user' ? 'user' : origin,
            text: m.text, at: Number(m.created) || now(), visible: true, seen_by: [key], source_engine: origin });
        }
      }
      fresh.sort((a, b) => a.at - b.at);
      // First import of an agent whose Claude session already started in the old web: that first
      // Claude turn received the earlier OpenCode history as context, so it is not sent again.
      // Exactly once per journal (flag in meta; journals that already have events count as bootstrapped):
      // otherwise every sync of a still-empty journal would mark new OpenCode messages as seen by Claude.
      const bootstrap = !(state.meta?.bootstrapped || state.events.length) && claudeSessionId && claudeStartedAt;
      for (const event of fresh) {
        if (bootstrap && event.source_engine === 'opencode' && event.at < claudeStartedAt) event.seen_by.push(claudeNow);
        await store.append(id, event);
      }
      if (!state.meta?.bootstrapped) await store.saveMeta(id, { ...state.meta, bootstrapped: true });
      return { imported: fresh.length };
    });
  }

  // Missing context for one native session; `ack()` marks it seen (call after delivery).
  async function deltaFor(id, key) {
    if (!enabled) return { text: '', seqs: [], ack: async () => {} };
    const { events } = await store.load(id);
    const delta = computeDelta(events, key, { budgetChars });
    return { text: delta.text, seqs: delta.seqs, omitted: delta.omitted, chars: delta.chars,
      ack: async () => { if (delta.seqs.length) await store.withLock(id, () => store.markSeen(id, delta.seqs, key)); } };
  }

  async function claudeKey(id, claudeSessionId) {
    const { meta } = await store.load(id);
    return clKey(claudeSessionId, meta?.claude_generation || 0);
  }
  async function claudeLost(id) {
    return store.withLock(id, async () => {
      const { meta } = await store.load(id);
      if (meta) await store.saveMeta(id, { ...meta, claude_generation: (meta.claude_generation || 0) + 1 });
    });
  }

  // One UI history (G3): order and membership from the journal; each entry rendered from its native
  // message when present (files, status, msg_chat_ id for pending replacement); entries not journaled
  // yet (streaming answer, queued prompt) follow in time order. Nothing is dropped or rewritten.
  // Phase 2: imported hidden inputs (visible:false) stay out of the view; `limit` keeps the newest.
  // V: the view is recomputed only when the journal or the native lists change (polling every 4 s
  // mostly finds neither); journal-only entries are rendered once per event object.
  const historyCache = new Map();
  const rendered = new WeakMap();
  async function history(id, { opencode = [], claude = [], limit = Infinity }) {
    const { events, byEventId } = await store.load(id);
    const key = { events, length: events.length, oc: listPrint(opencode), cl: listPrint(claude), limit };
    const hit = historyCache.get(id);
    if (hit && hit.key.events === key.events && hit.key.length === key.length && hit.key.oc === key.oc && hit.key.cl === key.cl && hit.key.limit === key.limit) return hit.value;
    const native = new Map([...opencode.map(m => ['oc_' + m.id, m]), ...claude.map(m => ['cl_' + m.id, m])]);
    const journaled = key => { const e = byEventId.get(key); return e?.type === 'user_message' || e?.type === 'assistant_message'; };
    const rest = [...native].filter(([key]) => !journaled(key)).map(([, m]) => m).sort((a, b) => (a.created || 0) - (b.created || 0) || String(a.id).localeCompare(String(b.id)));
    // P0 11.12: messages sync never journals (attachment-only, empty text) would stay in `rest` forever
    // and pile up after the newest entries: merge those by time; the live tail still follows.
    const never = m => m.status !== 'streaming' && (typeof m.text !== 'string' || !m.text.trim());
    const old = rest.filter(never), tail = rest.filter(m => !never(m));
    // Walk the journal from the end: only the newest `limit` entries can be shown. 13.12 (техник): old `never`
    // messages are merged by time, not counted here — otherwise ancient ones ate the window (limit 300).
    const out = [];
    for (let i = events.length - 1; i >= 0 && out.length + tail.length < limit; i--) {
      const e = events[i];
      if ((e.type !== 'user_message' && e.type !== 'assistant_message') || e.visible === false) continue;
      let view = native.get(e.event_id);
      if (!view) { view = rendered.get(e); if (!view) rendered.set(e, view = { id: e.event_id.slice(3), role: e.type === 'user_message' ? 'user' : 'assistant', text: e.text, files: e.files || [], created: e.at, status: 'completed' }); }
      out.push(view);
    }
    out.reverse();
    const all = [];
    for (let i = 0, j = 0; i < out.length || j < old.length;) {
      if (j >= old.length || (i < out.length && (Number(out[i].created) || 0) <= (Number(old[j].created) || 0))) all.push(out[i++]);
      else all.push(old[j++]);
    }
    all.push(...tail);
    const value = all.length > limit ? all.slice(-limit) : all;
    historyCache.set(id, { key, value });
    return value;
  }

  async function stats(id) {
    const { events } = await store.load(id);
    return { events: events.filter(e => e.type !== 'ack').length };
  }
  return { enabled, sync, deltaFor, history, claudeKey, claudeLost, stats, store };
}
