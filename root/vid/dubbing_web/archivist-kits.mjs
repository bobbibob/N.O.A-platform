// Automatic Archivist kits at the task-delivery points (studio, rooms, agent messages).
// Fail-open end to end: if the Archivist module cannot even be imported, or kits.py is slow
// or broken, the ORIGINAL text is delivered and only a blocker is logged (never the text).
// Switch off without a deploy: ARCHIVIST_KITS=off in the service environment.
import { readFile, writeFile, rename } from 'node:fs/promises';

export const KIT_MARKER = '[[ARCHIVIST_KIT_V1';
// VPS1: /opt/noa/archivist/active; VPS2: ARCHIVIST_ROOT=/opt/noa-archivist/active (read-only for the web sandbox).
const ROOT = process.env.ARCHIVIST_ROOT || '/opt/noa/archivist/active';
// #1 (координатор 07.12): kits.py spawned on every delivery (~94% cache misses, up to 3 python x 25 s)
// starved the 4 cores and hung the web. Now a recipient gets a kit at most ONCE per ONCE_MS;
// a failed attempt is not retried for FAIL_BACKOFF_MS. Stamps survive a restart (file, no text kept).
const ONCE_MS = 12 * 60 * 60 * 1000, FAIL_BACKOFF_MS = 30 * 60 * 1000;
const STAMP_FILE = '/opt/noa/dubbing_web/data/archivist-kit-once.json';
// Agent-to-agent messages carry no kit: the recipient got its own kit with its studio/room task.
const isAgentMessage = source => typeof source === 'string' && source.startsWith('agent-message:');

// A stable delivery ID may be retried after a timeout. The text admitted by the first attempt
// may carry a kit while the retry fell back to the plain text (or the other way round): both
// are the same delivery as long as the original text is intact after our own kit block.
export function sameDelivery(admitted, original) {
  if (admitted === original) return true;
  return typeof admitted === 'string' && typeof original === 'string'
    && admitted.startsWith(KIT_MARKER) && admitted.endsWith('\n\n' + original);
}

export function createArchivistKits({ node = 'vps1', parentOf = () => undefined, root = ROOT, modulePath = `${root}/kit-inject.mjs`, script = `${root}/kits.py`, load = path => import(path), log = message => console.warn(message), enabled = process.env.ARCHIVIST_KITS !== 'off', stampFile = process.env.ARCHIVIST_KIT_ONCE_FILE || STAMP_FILE, onceMs = ONCE_MS, failBackoffMs = FAIL_BACKOFF_MS, now = Date.now } = {}) {
  let injector, stampsReady, saving = Promise.resolve();
  const stamps = new Map();          // sessionId -> { at, deliveryId, failed? }
  const inFlight = new Set();        // sessionId with a kits.py call running right now
  const ready = () => injector ??= load(modulePath)
    .then(module => module.createKitInjector({ node, script }))
    .catch(() => null);
  const loadStamps = () => stampsReady ??= (stampFile ? readFile(stampFile, 'utf8') : Promise.reject())
    .then(raw => { for (const [id, s] of Object.entries(JSON.parse(raw) || {})) if (s && Number.isFinite(s.at)) stamps.set(id, s); })
    .catch(() => {});
  const fresh = s => s && now() - s.at < (s.failed ? failBackoffMs : onceMs);
  // Async write, never blocks a delivery; a failed write only loses persistence (memory still works).
  const save = () => { if (!stampFile) return; saving = saving.then(async () => {
    for (const [id, s] of stamps) if (!fresh(s)) stamps.delete(id);
    const tmp = `${stampFile}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(Object.fromEntries(stamps)), { mode: 0o600 });
    await rename(tmp, stampFile);
  }).catch(() => {}); };
  return async function withKit({ sessionId, parentSessionId: explicitParent, text, source, deliveryId }) {
    if (!enabled) return { text, status: 'disabled' };
    if (isAgentMessage(source)) return { text, status: 'skipped_agent_message' };
    await loadStamps();
    const stamp = stamps.get(sessionId);
    // A retry of the same delivery ID still goes to kits.py (it records reused_for_retry).
    if ((fresh(stamp) && stamp.deliveryId !== deliveryId) || inFlight.has(sessionId)) return { text, status: 'once_done' };
    const inject = await ready();
    if (!inject) {
      log(JSON.stringify({ event: 'archivist_kit', source, status: 'fail_open', blocker: 'archivist_module_unavailable' }));
      return { text, status: 'fail_open', blocker: 'archivist_module_unavailable' };
    }
    let parentSessionId = explicitParent;
    if (!parentSessionId) { try { parentSessionId = parentOf(sessionId) || undefined; } catch { parentSessionId = undefined; } }
    inFlight.add(sessionId);
    let result;
    try { result = await inject({ sessionId, parentSessionId, text, source, deliveryId }); } finally { inFlight.delete(sessionId); }
    const kitted = (result.status === 'injected' || result.status === 'reused_for_retry') && typeof text === 'string' && sameDelivery(result.text, text) && result.text !== text;
    if (kitted || result.status === 'fail_open') { stamps.set(sessionId, { at: now(), deliveryId, ...(kitted ? {} : { failed: true }) }); save(); }
    if (result.status === 'fail_open') log(JSON.stringify({ event: 'archivist_kit', source, status: 'fail_open', blocker: result.blocker }));
    return result;
  };
}
