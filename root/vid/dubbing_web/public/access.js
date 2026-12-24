// Access (#16 + #26, owner 09.11): one «🔐 Доступ» mechanism — sign-in screen (fingerprint where supported, else the
// 4-digit PIN) and the owner panel: on/off switch, devices, PIN. Closing is only possible with a fingerprint or a PIN.
(() => {
  const ipHost = /^\d{1,3}(\.\d{1,3}){3}$/.test(location.hostname);
  const webview = /; wv\)|NoaApp|AlinaApp/i.test(navigator.userAgent);
  // Inside the APK window (voice / agent) the app bar is the only header — chat-layout.css hides the site ones.
  // The APK's own injected <style> is blocked by CSP style-src 'self', so the class is set here (#47, 29.11).
  if (webview) document.documentElement.classList.add('noa-in-app');
  // Browser/PWA opened by bare IP: go to the domain from /api/hosts (fingerprint is bound to the domain). The Android
  // WebView stays on the IP (another host would open outside the app) and signs in by PIN. One try per tab, no loops.
  if (ipHost && !webview && !sessionStorage.getItem('access-redirected')) {
    fetch('/api/hosts').then(r => r.json()).then(d => {
      const target = String(d.canonicalOrigin || '');
      if (!/^https:\/\/[a-z0-9.-]+$/i.test(target) || new URL(target).host === location.host) return;
      sessionStorage.setItem('access-redirected', '1');
      location.replace(target + location.pathname + location.search + location.hash);
    }).catch(() => {});
  }
  const b64u = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64u = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
  const json = (url, method = 'POST', body = {}) => fetch(url, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) })
    .then(async response => { const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || 'Ошибка.'); return data; });
  const supported = Boolean(window.PublicKeyCredential && navigator.credentials);
  // Fingerprint works only on https with a domain name (not IP/localhost) and not inside the app WebView.
  const hostProblem = () => {
    const host = location.hostname;
    if (!window.isSecureContext || location.protocol !== 'https:' || ipHost || host.includes(':') || host === 'localhost' || !host.includes('.')) return 'по IP-адресу отпечаток недоступен';
    return '';
  };
  let platformAvailable = null;
  async function fingerprintHere() {
    if (platformAvailable === null) {
      try { platformAvailable = supported && !webview && !hostProblem() && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { platformAvailable = false; }
    }
    return platformAvailable;
  }
  const friendly = (error, fallback = 'Отпечаток не подтверждён.') => {
    if (error.name === 'NotAllowedError') return fallback;
    if (error.name === 'SecurityError' || /invalid domain/i.test(error.message)) return 'Отпечаток недоступен на этом адресе — используйте ПИН.';
    if (error.name === 'InvalidStateError') return 'Это устройство уже добавлено.';
    if (error.name === 'NotSupportedError') return 'Это устройство не поддерживает отпечаток — используйте ПИН.';
    if (error.name === 'UnknownError' || /credential manager/i.test(error.message)) return 'Телефон не смог сохранить или найти отпечаток для этого сайта (ошибка Android Credential Manager). Войдите по ПИН; если нужно, проверьте блокировку экрана и Google Password Manager.';
    if (error.name === 'AbortError') return 'Отменено.';
    return error.message;
  };
  window.noaWebauthn = { friendly, hostProblem };
  const assertion = async (optionsUrl, finishUrl) => {
    const o = await json(optionsUrl);
    const credential = await navigator.credentials.get({ publicKey: { challenge: fromB64u(o.challenge), rpId: o.rpId, userVerification: 'required', timeout: o.timeout, ...(o.allowCredentials?.length ? { allowCredentials: o.allowCredentials.map(item => ({ type: 'public-key', id: fromB64u(item.id) })) } : {}) } });
    const r = credential.response;
    const data = { id: credential.id, clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.authenticatorData), signature: b64u(r.signature) };
    return finishUrl ? json(finishUrl, 'POST', data) : data;
  };
  const pinField = (id, label) => `<label class="access-pin"><span>${label}</span><input id="${id}" type="password" inputmode="numeric" autocomplete="off" maxlength="4" pattern="\\d{4}" placeholder="••••"></label>`;
  const pinValue = input => { const v = String(input?.value || '').trim(); if (!/^\d{4}$/.test(v)) throw new Error('ПИН — ровно 4 цифры.'); return v; };

  // ── Sign-in screen: logo, fingerprint button only where it can work, the PIN field always. No dead ends.
  const login = document.querySelector('#login-panel');
  async function showLogin(session) {
    if (!login) return;
    login.innerHTML = '<form id="login-form" class="access-login" novalidate><span class="nolg-wrap"><!-- Platform logo (owner, 6 Oct 2026): mandatory, do not change or hide (/opt/noa/brand). --><img class="platform-logo nolg-fallback" src="/logo-seal.svg?v=2" width="48" height="48" alt="Novus Ordo Agentum"><span class="nolg hdr" data-nolg aria-hidden="true" hidden></span></span>'
      + '<div class="eyebrow">ОКО СЕТИ</div><h1>Добро пожаловать.</h1><p id="login-hint"></p>'
      + '<button id="passkey-login" class="primary" type="button" hidden>🫆 Войти по отпечатку</button>'
      + `<div id="login-pin" hidden>${pinField('login-pin-input', 'ПИН (4 цифры)')}<button id="login-pin-go" class="primary" type="submit">Войти</button></div>`
      + '<p id="login-error" class="message error" role="alert"></p></form>';
    const $l = s => login.querySelector(s);
    const finger = session.passkeys > 0 && await fingerprintHere();
    $l('#passkey-login').hidden = !finger;
    $l('#login-pin').hidden = !session.pin;
    $l('#login-hint').textContent = session.pin ? (finger ? 'Доступ закрыт. Войдите по отпечатку или ПИН.' : 'Доступ закрыт. Введите ПИН.') : (finger ? 'Доступ закрыт. Войдите по отпечатку.' : 'Доступ закрыт. На этом устройстве вход по отпечатку недоступен, а ПИН не задан — откройте доступ с устройства владельца.');
    login.hidden = false;
    document.documentElement.classList.add('access-locked');
    if (!finger && session.pin) $l('#login-pin-input').focus();
    $l('#passkey-login').addEventListener('click', async event => {
      const button = event.currentTarget; button.disabled = true; $l('#login-error').textContent = '';
      try { await assertion('/api/passkey/login/options', '/api/passkey/login'); location.reload(); }
      catch (error) { $l('#login-error').textContent = friendly(error); if (session.pin) $l('#login-pin-input').focus(); }
      finally { button.disabled = false; }
    });
    $l('#login-form').addEventListener('submit', async event => {
      event.preventDefault(); $l('#login-error').textContent = '';
      const go = $l('#login-pin-go'); go.disabled = true;
      try { await json('/api/pin/login', 'POST', { pin: pinValue($l('#login-pin-input')) }); location.reload(); }
      catch (error) { $l('#login-error').textContent = error.message; $l('#login-pin-input').select(); }
      finally { go.disabled = false; }
    });
  }

  // ── Owner panel «🔐 Доступ».
  const panel = document.createElement('details');
  panel.id = 'access-panel'; panel.className = 'access-panel'; panel.hidden = true;
  panel.innerHTML = '<summary>🔐 Доступ</summary>'
    + '<div class="access-row"><span>Вход:</span><button id="access-toggle" type="button" role="switch"></button></div>'
    + '<p id="access-state" role="status"></p><p id="access-why" class="access-note"></p>'
    + '<p id="access-finger" class="access-note"></p>'
    + '<button id="access-add" class="access-wide" type="button">＋ Добавить это устройство (отпечаток)</button>'
    + '<div class="access-sub">Устройства с отпечатком</div><ul id="access-keys"></ul>'
    + `<div class="access-sub">ПИН</div><div id="access-pin-box">${pinField('access-pin-current', 'Текущий ПИН')}${pinField('access-pin-new', 'ПИН (4 цифры)')}<button id="access-pin-set" class="access-wide" type="button"></button></div>`
    + `<div id="access-confirm" hidden>${pinField('access-confirm-pin', 'Подтвердите ПИН')}</div>`
    + '<p id="access-msg" role="alert"></p>';
  document.body.append(panel);
  const $ = selector => panel.querySelector(selector);
  let state = { open: true, passkeys: 0, pin: false }, finger = false;
  const say = text => { $('#access-msg').textContent = text; };
  // Owner confirmation: fingerprint where it works on this device, otherwise the PIN typed into the panel.
  // preferPin: adding a new device — the existing passkeys usually live on another device, so the PIN goes first (#26).
  async function confirmation(preferPin = false) {
    if (state.passkeys > 0 && finger && !(preferPin && state.pin)) return { assertion: await assertion('/api/access/confirm/options') };
    if (state.pin) {
      const input = $('#access-confirm-pin');
      if (!/^\d{4}$/.test(String(input.value || ''))) { $('#access-confirm').hidden = false; input.focus(); throw new Error('Введите ПИН для подтверждения и повторите.'); }
      const pin = input.value; input.value = ''; $('#access-confirm').hidden = true; return { pin };
    }
    return {};
  }
  async function enroll() {
    const o = await json('/api/passkey/register/options');
    const credential = await navigator.credentials.create({ publicKey: { challenge: fromB64u(o.challenge), rp: o.rp, user: { id: fromB64u(o.user.id), name: o.user.name, displayName: o.user.displayName }, pubKeyCredParams: o.pubKeyCredParams, authenticatorSelection: o.authenticatorSelection, excludeCredentials: o.excludeCredentials.map(item => ({ type: 'public-key', id: fromB64u(item.id) })), attestation: 'none', timeout: o.timeout } });
    return { id: credential.id, name: (navigator.userAgentData?.platform || navigator.platform || 'Устройство').slice(0, 40), clientDataJSON: b64u(credential.response.clientDataJSON), attestationObject: b64u(credential.response.attestationObject) };
  }
  async function refresh() {
    const info = await json('/api/access', 'GET');
    state = info; finger = await fingerprintHere();
    panel.hidden = false;
    const canClose = info.pin || finger; // never lock yourself out: this device must be able to sign back in
    const toggle = $('#access-toggle');
    toggle.textContent = info.open ? 'Выкл' : 'Вкл'; toggle.dataset.on = String(!info.open); toggle.setAttribute('aria-checked', String(!info.open));
    toggle.disabled = info.open && !canClose;
    $('#access-state').textContent = info.open ? 'Сейчас вход выключен: сайт открыт всем, кто знает адрес.' : `Сейчас вход включён: нужен ${[info.passkeys ? 'отпечаток' : '', info.pin ? 'ПИН' : ''].filter(Boolean).join(' или ')}.`;
    $('#access-why').textContent = toggle.disabled ? 'Включить вход нельзя: на этом устройстве нет отпечатка и не задан ПИН — задайте ПИН ниже, иначе отсюда будет не войти.' : '';
    $('#access-finger').textContent = `Отпечаток на этом устройстве: ${finger ? 'поддерживается' : `не поддерживается${hostProblem() ? ` (${hostProblem()})` : ''} — вход по ПИН`}.`;
    $('#access-add').hidden = !finger;
    $('#access-keys').replaceChildren(...(info.credentials.length ? info.credentials.map(key => {
      const li = document.createElement('li'); li.textContent = `${key.name} · ${String(key.created || '').slice(0, 10)} `;
      const del = document.createElement('button'); del.type = 'button'; del.textContent = 'Убрать';
      del.addEventListener('click', async () => {
        say('');
        if (!confirm('Убрать этот отпечаток?')) return;
        if (!info.open && info.passkeys === 1 && !info.pin) return say('Это последний способ входа: сначала задайте ПИН.');
        try { await json(`/api/passkey/${encodeURIComponent(key.id)}`, 'DELETE', await confirmation()); await refresh(); say('Отпечаток убран.'); } catch (error) { say(friendly(error)); }
      });
      li.append(del); return li;
    }) : [Object.assign(document.createElement('li'), { className: 'access-empty', textContent: 'нет' })]));
    $('#access-pin-current').closest('label').hidden = !info.pin;
    $('#access-pin-set').textContent = info.pin ? 'Сменить ПИН' : 'Задать ПИН';
  }
  $('#access-toggle').addEventListener('click', async () => {
    say('');
    try {
      if (state.open) {
        if (!confirm(`Включить вход? Войти можно будет только по ${state.pin ? 'ПИН' : 'отпечатку'}${state.pin && (state.passkeys || finger) ? ' или отпечатку' : ''}.`)) return;
        if (!state.passkeys && !state.pin && finger) {
          // Bootstrap: the first close enrolls this device's fingerprint, then closes.
          const register = await enroll();
          await json('/api/access/close', 'POST', { confirm: true, register, name: register.name });
        } else await json('/api/access/close', 'POST', { confirm: true, ...(await confirmation()) });
      } else await json('/api/access/open', 'POST', await confirmation());
      await refresh();
    } catch (error) { say(friendly(error)); }
  });
  $('#access-add').addEventListener('click', async () => {
    say('');
    try {
      let confirmed = {};
      if (state.passkeys) {
        try { confirmed = await confirmation(true); }
        catch (error) { throw new Error(`Шаг 1 из 2 (подтвердить владельца уже добавленным отпечатком): ${friendly(error)}${state.pin ? '' : ' Если отпечаток остался на другом устройстве — сначала задайте ПИН ниже, он подтвердит добавление.'}`); }
      }
      const register = await enroll();
      await json('/api/passkey/register', 'POST', { ...confirmed, register, name: register.name });
      await refresh(); say('Отпечаток добавлен.');
    } catch (error) { say(friendly(error)); }
  });
  $('#access-pin-set').addEventListener('click', async () => {
    say('');
    try {
      const pin = pinValue($('#access-pin-new'));
      const extra = state.pin ? { current_pin: pinValue($('#access-pin-current')) } : (!state.open || state.passkeys ? await confirmation() : {});
      await json('/api/access/pin', 'POST', { pin, ...extra });
      $('#access-pin-new').value = ''; $('#access-pin-current').value = '';
      await refresh(); say('ПИН сохранён.');
    } catch (error) { say(friendly(error)); }
  });

  // Session check on load: closed access + not signed in → sign-in screen; otherwise the owner panel.
  const check = () => json('/api/session', 'GET').then(session => {
    if (!session.authenticated && session.login_required) { panel.hidden = true; return showLogin(session); }
    if (session.authenticated) return refresh();
  }).catch(() => {});
  check();
  document.addEventListener('noa-login-required', check);
})();
// Collapse the owner panel when tapping outside (accordion behaviour, 16 Oct 2026).
document.addEventListener('click', event => {
  document.querySelectorAll('details.access-panel[open]').forEach(d => { if (!d.contains(event.target)) d.open = false; });
});
