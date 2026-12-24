// «Око сети»: start the tree requests while the ~40 deferred scripts are still downloading (P2, 12.11.2026).
// Loaded with `async` in <head>; agents.js load() picks the in-flight promises up from the shared cache.
// Same shared cache as chat.js (window.noaShared ||= …): whichever script runs first creates it.
(() => {
  const shared = window.noaShared ||= (() => {
    const inflight = new Map(), cache = new Map();
    return {
      json(url, maxAgeMs = 0) {
        const hit = cache.get(url);
        if (hit && Date.now() - hit.at <= maxAgeMs) return Promise.resolve(hit.value);
        if (!inflight.has(url)) inflight.set(url, fetch(url).then(async response => {
          const value = { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) };
          if (response.ok) cache.set(url, { at: Date.now(), value });
          return value;
        }).finally(() => inflight.delete(url)));
        return inflight.get(url);
      },
      put(url, data) { cache.set(url, { at: Date.now(), value: { ok: true, status: 200, data } }); },
    };
  })();
  for (const url of ['/api/chat/sessions?project=all&view=map', '/api/tasks']) shared.json(url).catch(() => {});
})();
