// Anti-spam for the agent push tool: «only important» pushes to owner. Per agent: urgent ≤3/h, quiet ≤6/h;
// the same text within 30 min is collapsed (reported as duplicate, not sent); all agents together ≤20/h.
export const LIMITS = { urgent: 3, quiet: 6, global: 20, windowMs: 3600_000, dedupeMs: 30 * 60_000 };
export function createPushThrottle({ now = Date.now } = {}) {
  const sent = []; // { at, agent, urgent, key }
  const prune = () => { const cutoff = now() - LIMITS.windowMs; while (sent.length && sent[0].at < cutoff) sent.shift(); };
  const norm = text => String(text).toLowerCase().replace(/\s+/g, ' ').trim();
  return {
    /** Returns { ok: true } and records, or { ok: false, reason: 'duplicate'|'agent-limit'|'global-limit', retry_after_min }. */
    admit(agent, text, urgent) {
      prune();
      const key = norm(text), t = now();
      if (sent.some(item => item.agent === agent && item.key === key && t - item.at < LIMITS.dedupeMs)) return { ok: false, reason: 'duplicate', retry_after_min: 30 };
      const mine = sent.filter(item => item.agent === agent && item.urgent === !!urgent);
      if (mine.length >= (urgent ? LIMITS.urgent : LIMITS.quiet)) return { ok: false, reason: 'agent-limit', retry_after_min: Math.max(1, Math.ceil((mine[0].at + LIMITS.windowMs - t) / 60_000)) };
      if (sent.length >= LIMITS.global) return { ok: false, reason: 'global-limit', retry_after_min: Math.max(1, Math.ceil((sent[0].at + LIMITS.windowMs - t) / 60_000)) };
      sent.push({ at: t, agent, urgent: !!urgent, key });
      return { ok: true };
    },
  };
}
