import { createHash } from 'node:crypto';

// G: message objects are mostly reused between polls (cached histories), so each is serialized once;
// a cheap check guards against in-place updates (streaming text, status, attachments).
const strings = new WeakMap();
const quick = m => `${m.status}|${m.text?.length ?? 0}|${String(m.text ?? '').slice(-16)}|${m.files?.length ?? 0}|${Object.keys(m).length}`;
function stringified(message) {
  if (!message || typeof message !== 'object') return JSON.stringify(message);
  const check = quick(message);
  const hit = strings.get(message);
  if (hit && hit.check === check) return hit.str;
  const str = JSON.stringify(message);
  strings.set(message, { check, str });
  return str;
}

export function createHistorySync() {
  const sessions = new WeakMap();
  return (chat, history, requestedRevision) => {
    let snapshots = sessions.get(chat); if (!snapshots) { snapshots = new Map(); sessions.set(chat, snapshots); }
    const messages = history.messages || [];
    const strs = messages.map(stringified);
    const hash = createHash('sha256'); for (const s of strs) hash.update(s).update('\n');
    const revision = hash.digest('hex');
    const current = new Map(messages.map((message, i) => [message.id, strs[i]]));
    const previous = snapshots.get(requestedRevision);
    snapshots.set(revision, current); while (snapshots.size > 8) snapshots.delete(snapshots.keys().next().value);
    if (!previous) return { ...history, revision, incremental: false };
    return { ...history, revision, incremental: true,
      messages: messages.filter(message => previous.get(message.id) !== current.get(message.id)),
      removed: [...previous.keys()].filter(id => !current.has(id)), order: messages.map(message => message.id),
    };
  };
}

// History window: the last `limit` messages (default 300, at most 1000, `all` = everything) ending
// before message `before` (an older page). `has_more`/`total` let the client page further back.
export const HISTORY_LIMIT = 300, HISTORY_MAX = 1000;
export function historyWindowParams(params) {
  const raw = params.get('limit'), before = params.get('before');
  let limit = HISTORY_LIMIT;
  if (raw !== null) {
    if (raw === 'all') limit = Infinity;
    else if (/^[1-9]\d{0,3}$/.test(raw) && Number(raw) <= HISTORY_MAX) limit = Number(raw);
    else return { error: `limit: число 1–${HISTORY_MAX} или all.` };
  }
  if (before !== null && (!before || before.length > 200)) return { error: 'before: id сообщения.' };
  return { limit, before };
}
export function windowHistory(history, { limit, before }) {
  const all = history.messages || [];
  const end = before == null ? all.length : all.findIndex(message => message.id === before);
  if (end < 0) return null;
  const start = limit === Infinity ? 0 : Math.max(0, end - limit);
  return { ...history, messages: all.slice(start, end), has_more: start > 0, total: all.length };
}

// fromAgent prompts are up to 4000 chars each; the live window ships a short preview
// (cut: true) and the full text is fetched on demand when the fold is opened.
export const FROM_AGENT_PREVIEW = 600;
export function trimFromAgent(history, max = FROM_AGENT_PREVIEW) {
  return { ...history, messages: (history.messages || []).map(message => {
    if (!Array.isArray(message.fromAgent) || !message.fromAgent.some(item => String(item?.text || '').length > max)) return message;
    return { ...message, fromAgent: message.fromAgent.map(item => String(item?.text || '').length > max ? { ...item, text: String(item.text).slice(0, max), cut: true } : item) };
  }) };
}
export function fromAgentText(history, id, index) {
  const item = (history.messages || []).find(message => message.id === id)?.fromAgent?.[index];
  return typeof item?.text === 'string' ? item.text : null;
}
