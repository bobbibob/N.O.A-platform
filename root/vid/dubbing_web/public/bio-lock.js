// App lock (#26): unlock the app with the device fingerprint / Face ID (WebAuthn platform authenticator).
// Not a login: the server keeps only public keys; no support -> the app opens as before. The topbar logo is never covered.
(() => {
  const b64u = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64u = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
  const json = (url, method = 'POST', body = {}) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) })
    .then(async response => { const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || 'Ошибка.'); return data; });
  const KEY = 'noa-bio-lock', RELOCK_MS = 60_000;
  const store = { get: () => { try { return localStorage.getItem(KEY); } catch { return null; } }, set: v => { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch {} } };
  const platformReady = async () => { try { return Boolean(window.PublicKeyCredential && navigator.credentials && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; } };

  const overlay = document.createElement('div');
  overlay.id = 'bio-lock'; overlay.hidden = true; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-label', 'Приложение заблокировано');
  overlay.innerHTML = '<div class="bio-icon" aria-hidden="true">🔒</div><p>Приложение заблокировано. Подтвердите отпечатком или Face ID.</p><button id="bio-unlock" type="button">Разблокировать</button><p id="bio-lock-msg" role="alert"></p>';
  document.body.append(overlay);
  const msg = overlay.querySelector('#bio-lock-msg');
  let unlocking = false, hiddenAt = 0;

  async function assertion() {
    const o = await json('/api/lock/unlock/options');
    const credential = await navigator.credentials.get({ publicKey: { challenge: fromB64u(o.challenge), rpId: o.rpId, userVerification: 'required', timeout: o.timeout, allowCredentials: o.allowCredentials.map(item => ({ type: 'public-key', id: fromB64u(item.id) })) } });
    const r = credential.response;
    return { id: credential.id, clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.authenticatorData), signature: b64u(r.signature) };
  }
  async function unlock() {
    if (unlocking) return; unlocking = true; msg.textContent = '';
    try { await json('/api/lock/unlock', 'POST', await assertion()); overlay.hidden = true; }
    catch (error) { msg.textContent = error.name === 'NotAllowedError' ? 'Не подтверждено. Нажмите «Разблокировать».' : error.message; }
    finally { unlocking = false; }
  }
  async function lockNow() {
    if (!store.get() || !(await platformReady())) return;
    try { const info = await json('/api/lock', 'GET'); if (!info.keys.length) { store.set(null); return; } } catch { return; }
    // Сообщение 12: окно выбора ключа только по нажатию «Разблокировать», не само при загрузке.
    overlay.hidden = false;
  }
  overlay.querySelector('#bio-unlock').addEventListener('click', unlock);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > RELOCK_MS) { hiddenAt = 0; lockNow(); }
  });

  const panel = document.createElement('details');
  panel.id = 'bio-panel'; panel.hidden = true;
  panel.innerHTML = '<summary>🔒 Замок</summary><p id="bio-state" role="status"></p><div><button id="bio-toggle" type="button"></button></div><p id="bio-msg" role="alert"></p>';
  document.body.append(panel);
  const $ = selector => panel.querySelector(selector);
  async function render() {
    const on = Boolean(store.get());
    $('#bio-state').textContent = on ? 'Включён на этом устройстве: открытие по отпечатку / Face ID.' : 'Выключен. Можно включить защиту отпечатком на этом устройстве.';
    $('#bio-toggle').textContent = on ? 'Выключить замок' : 'Включить замок отпечатком';
  }
  async function enable() {
    const problem = window.noaWebauthn?.hostProblem(); if (problem) throw new Error(problem);
    const o = await json('/api/lock/register/options');
    const credential = await navigator.credentials.create({ publicKey: { challenge: fromB64u(o.challenge), rp: o.rp, user: { id: fromB64u(o.user.id), name: o.user.name, displayName: o.user.displayName }, pubKeyCredParams: o.pubKeyCredParams, authenticatorSelection: o.authenticatorSelection, excludeCredentials: o.excludeCredentials.map(item => ({ type: 'public-key', id: fromB64u(item.id) })), attestation: 'none', timeout: o.timeout } });
    const saved = await json('/api/lock/register', 'POST', { id: credential.id, name: (navigator.userAgentData?.platform || navigator.platform || 'Устройство').slice(0, 40), clientDataJSON: b64u(credential.response.clientDataJSON), attestationObject: b64u(credential.response.attestationObject) });
    store.set(saved.id);
  }
  $('#bio-toggle').addEventListener('click', async () => {
    const msgBox = $('#bio-msg'); msgBox.textContent = '';
    try {
      const id = store.get();
      if (id) { await assertion(); await json(`/api/lock/${encodeURIComponent(id)}`, 'DELETE', {}); store.set(null); }
      else await enable();
      await render();
    } catch (error) { msgBox.textContent = (window.noaWebauthn ? window.noaWebauthn.friendly(error) : error.message); }
  });
  document.addEventListener('noa-auth', async event => {
    if (!event.detail.authenticated) { panel.hidden = true; return; }
    if (!(await platformReady())) { panel.hidden = true; return; }
    panel.hidden = false; render(); lockNow();
  });
})();
