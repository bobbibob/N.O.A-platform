/* Network resilience (Техник, 20.10.2026): one fetch wrapper for the whole site.
   Tunnels (ngrok/cloudflare/localhost.run) blink, so a short drop must not show a raw «Failed to fetch».
   - GET/HEAD: up to 3 retries with exponential backoff, per-attempt timeout.
   - POST/PUT/PATCH/DELETE: retried ONLY when the browser is offline (the request was certainly not sent),
     so a message is never delivered twice.
   - While offline the request waits for the «online» event (up to 20 s).
   - Final failure throws a friendly error instead of the raw browser text; a small status pill is shown
     while the link is recovering and disappears on the first success. */
(() => {
  if (window.__netResilience) return;
  const nativeFetch = window.fetch.bind(window);
  const RETRY_DELAYS = [600, 1500, 3500];
  const ATTEMPT_TIMEOUT = 30000;
  const OFFLINE_WAIT = 20000;
  const FRIENDLY = 'Связь восстанавливается… Повторим автоматически.';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  let pill = null, hideTimer = null, trouble = 0, offlineShown = false;
  function showPill() {
    clearTimeout(hideTimer);
    if (!document.body) return;
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'net-status-pill'; pill.setAttribute('role', 'status'); pill.setAttribute('aria-live', 'polite');
      pill.textContent = '⟳ связь восстанавливается…';
      pill.style.cssText = 'position:fixed;left:50%;top:max(6px,env(safe-area-inset-top));transform:translateX(-50%);z-index:2147483000;'
        + 'padding:4px 12px;border-radius:999px;font:12px/1.4 system-ui,sans-serif;background:rgba(30,30,30,.82);color:#e8e8e8;'
        + 'pointer-events:none;box-shadow:0 1px 6px rgba(0,0,0,.3)';
    }
    if (!pill.isConnected) document.body.appendChild(pill);
  }
  function hidePill() { clearTimeout(hideTimer); hideTimer = setTimeout(() => { if (!trouble) pill?.remove(); }, 800); }
  // разработчик 05.11.2026: плашка только если сбой длится дольше SHOW_DELAY (короткие обрывы/рестарт не мигают),
  // и гаснет на первом же успешном ответе — иначе при частом опросе она «висела» постоянно.
  const SHOW_DELAY = 3000;
  let showTimer = null;
  const begin = () => {
    trouble++;
    if (!showTimer && !(pill && pill.isConnected)) showTimer = setTimeout(() => { showTimer = null; if (trouble) showPill(); }, SHOW_DELAY);
  };
  const end = () => { trouble = Math.max(0, trouble - 1); if (!trouble) { clearTimeout(showTimer); showTimer = null; hidePill(); } };
  function linkOk() {
    if (offlineShown) { offlineShown = false; trouble = Math.max(0, trouble - 1); }
    clearTimeout(showTimer); showTimer = null;
    if (pill && pill.isConnected) { clearTimeout(hideTimer); pill.remove(); }
  }

  function waitOnline() {
    if (navigator.onLine !== false) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = value => { clearTimeout(timer); window.removeEventListener('online', onOnline); resolve(value); };
      const onOnline = () => done(true);
      const timer = setTimeout(() => done(navigator.onLine !== false), OFFLINE_WAIT);
      window.addEventListener('online', onOnline);
    });
  }

  function isApiRequest(input) {
    try { return new URL(typeof input === 'string' ? input : input.url, location.href).origin === location.origin; }
    catch { return false; }
  }

  function friendlyError(original) {
    const error = new TypeError(FRIENDLY);
    error.cause = original; error.network = true;
    return error;
  }

  async function attempt(input, init) {
    // Own timeout only when the caller did not pass its own signal.
    if (init && init.signal || input instanceof Request && input.signal && input.signal.aborted) return nativeFetch(input, init);
    // Uploads (any body-carrying request) must not be cut at 30 s: a photo on a slow mobile link takes longer.
    const m = String((init && init.method) || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (m !== 'GET' && m !== 'HEAD') return nativeFetch(input, init);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT);
    try { return await nativeFetch(input, { ...(init || {}), signal: controller.signal }); }
    finally { clearTimeout(timer); }
  }

  window.fetch = async function resilientFetch(input, init) {
    if (!isApiRequest(input)) return nativeFetch(input, init);
    const method = String((init && init.method) || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const idempotent = method === 'GET' || method === 'HEAD';
    const callerSignal = init && init.signal;
    let tracking = false, lastError;
    try {
      for (let i = 0; i <= RETRY_DELAYS.length; i++) {
        if (callerSignal && callerSignal.aborted) throw new DOMException('Aborted', 'AbortError');
        const offlineNow = navigator.onLine === false;
        if (offlineNow) { if (!tracking) { tracking = true; begin(); } await waitOnline(); }
        try {
          // A Request object is consumed by fetch; clone it for a possible retry.
          const response = await attempt(input instanceof Request ? input.clone() : input, init);
          if (response.status < 500) linkOk();
          return response;
        } catch (error) {
          if (error && error.name === 'AbortError' && callerSignal && callerSignal.aborted) throw error;
          lastError = error;
          const sentCertainlyNot = offlineNow || navigator.onLine === false;
          if (!(idempotent || sentCertainlyNot) || i === RETRY_DELAYS.length) break;
          if (!tracking) { tracking = true; begin(); }
          await sleep(RETRY_DELAYS[i] + Math.random() * 300);
        }
      }
      throw friendlyError(lastError);
    } finally { if (tracking) end(); }
  };

  window.addEventListener('offline', () => { if (!offlineShown) { offlineShown = true; begin(); } });
  window.addEventListener('online', () => { if (offlineShown) { offlineShown = false; end(); } });
  // Телефон после сна мог пропустить «online» — не держим плашку вечно.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false && offlineShown) { offlineShown = false; end(); }
  });
  window.__netResilience = { FRIENDLY };
})();
