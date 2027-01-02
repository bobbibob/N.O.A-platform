// НЕ ЖИВОЙ — живая копия в .noa/modules/studio/src
import { readFile } from 'node:fs/promises';

export function createQuota({ keyFile = '/root/.config/noa/elevenlabs-api-key', fetchImpl = fetch, cacheMs = 300_000 } = {}) {
  let cached, inflight;
  return async () => {
    if (cached && Date.now() - cached.at < cacheMs) return cached.value;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const key = (process.env.ELEVENLABS_API_KEY || (await readFile(process.env.ELEVENLABS_KEY_FILE || keyFile, 'utf8'))).trim();
        if (!key) throw new Error('no key');
        const response = await fetchImpl('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const limit = Number(data.character_limit), used = Number(data.character_count);
        if (!Number.isFinite(limit) || !Number.isFinite(used)) throw new Error('bad payload');
        const value = { known: true, exhausted: limit - used <= 0, remaining_chars: Math.max(0, limit - used), limit_chars: limit, used_chars: used, tier: typeof data.tier === 'string' ? data.tier : null, checked_at: new Date().toISOString() };
        cached = { at: Date.now(), value }; return value;
      } catch {
        // Never report "exhausted" on a failed check; only surface the last known state if fresh.
        if (cached) return { ...cached.value, stale: true };
        return { known: false, exhausted: false, checked_at: new Date().toISOString() };
      }
    })().finally(() => { inflight = undefined; });
    return inflight;
  };
}
