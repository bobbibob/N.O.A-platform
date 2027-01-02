(() => {
  const claudeStatus = document.querySelector('#claude-subscription-status'), claudeConnect = document.querySelector('#claude-subscription-connect');
  const claudeOauth = document.querySelector('#claude-subscription-oauth'), claudeLink = document.querySelector('#claude-subscription-link');
  const claudeCodeForm = document.querySelector('#claude-subscription-code-form'), claudeCode = document.querySelector('#claude-subscription-code');
  let claudeBusy = false;
  async function claudeRequest(route, data) { const response = await fetch(route, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Не удалось подключить Claude Code'); return result; }
  function renderClaude(data) {
    const attempt = data.attempt;
    claudeStatus.textContent = attempt?.message || (attempt?.status === 'verifying' ? 'Проверяю код…' : data.configured ? 'Подписка сохранена. При ошибке 401 нажмите «переподключить».' : 'Подписка не подключена. API-ключ не нужен.');
    claudeOauth.hidden = !attempt?.url || !['pending', 'verifying'].includes(attempt.status);
    if (attempt?.url) claudeLink.href = attempt.url;
    claudeConnect.disabled = claudeBusy;
  }
  async function refreshClaude() { try { const data = await claudeRequest('/api/claude-subscription/status'); renderClaude(data); if (data.attempt?.status === 'verifying') setTimeout(refreshClaude, 1500); } catch (error) { claudeStatus.textContent = error.message; } }
  claudeConnect.addEventListener('click', async () => { if (claudeBusy) return; claudeBusy = true; claudeConnect.disabled = true; claudeStatus.textContent = 'Создаю безопасную ссылку Claude.ai…'; try {
    // Idempotent connect: if an attempt is already pending/verifying, keep its URL —
    // a re-click must never invalidate codes the user already received for it.
    const current = await claudeRequest('/api/claude-subscription/status');
    if (current.attempt?.url && ['pending', 'verifying'].includes(current.attempt.status)) { renderClaude(current); claudeStatus.textContent = 'Активная ссылка уже ждёт код — используйте её.'; }
    else { renderClaude({ configured: current.configured, ...(await claudeRequest('/api/claude-subscription/connect', {})) }); }
  } catch (error) { claudeStatus.textContent = error.message; } finally { claudeBusy = false; claudeConnect.disabled = false; } });
  document.querySelector('#claude-subscription-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(claudeLink.href); claudeStatus.textContent = 'Ссылка скопирована. Откройте её в другом браузере.'; } catch { window.prompt('Скопируйте ссылку:', claudeLink.href); } });
  claudeCodeForm.addEventListener('submit', async event => { event.preventDefault(); if (claudeBusy) return; claudeBusy = true; const code = claudeCode.value; claudeCode.value = ''; try { renderClaude(await claudeRequest('/api/claude-subscription/complete', { code })); claudeStatus.textContent = 'Код принят. Завершаю подключение…'; setTimeout(refreshClaude, 1500); } catch (error) { claudeStatus.textContent = error.message; } finally { claudeBusy = false; } });
  document.querySelector('#claude-subscription-cancel').addEventListener('click', async () => { try { await claudeRequest('/api/claude-subscription/cancel', {}); await refreshClaude(); } catch (error) { claudeStatus.textContent = error.message; } });
  refreshClaude();
  const panel = document.querySelector('#provider-connect-panel'), form = document.querySelector('#provider-connect-form');
  const provider = document.querySelector('#provider-connect-id'), method = document.querySelector('#provider-connect-method'), key = document.querySelector('#provider-connect-key');
  const fields = document.querySelector('#provider-connect-fields'), status = document.querySelector('#provider-connect-status'), submit = document.querySelector('#provider-connect-submit');
  const oauth = document.querySelector('#provider-oauth'), codeForm = document.querySelector('#provider-code-form'), code = document.querySelector('#provider-oauth-code');
  let providers = [], loaded = false, busy = false, attempt, selectedFields = [];
  const selected = () => providers.find(item => item.id === provider.value)?.methods.find(item => item.id === method.value);
  async function request(route, data) { const response = await fetch(route, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}); const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Не удалось подключиться'); return result; }
  function answer() { return Object.fromEntries(selectedFields.filter(item => !item.label.hidden).map(item => [item.field.key, item.input.value])); }
  function conditions() {
    const values = Object.fromEntries(selectedFields.map(item => [item.field.key, item.input.value]));
    for (const item of selectedFields) { item.label.hidden = (item.field.when || []).some(test => test.op === 'eq' ? values[test.key] !== test.value : values[test.key] === test.value); item.input.required = !item.label.hidden && Boolean(item.field.required); }
  }
  function renderFields() {
    const choice = selected(); fields.replaceChildren(); selectedFields = []; key.value = ''; attempt = undefined; oauth.hidden = true;
    document.querySelector('#provider-key-label').hidden = choice?.type !== 'key'; key.required = choice?.type === 'key';
    for (const field of choice?.fields || []) {
      const label = document.createElement('label'); label.append(document.createTextNode(field.title || field.key));
      const input = document.createElement(field.options?.length ? 'select' : 'input');
      if (field.options?.length) for (const value of field.options) { const option = document.createElement('option'); option.value = value.value; option.textContent = value.label; input.append(option); }
      else { input.type = field.hidden ? 'password' : 'text'; input.placeholder = field.placeholder || ''; }
      input.autocomplete = 'off'; if (field.default !== undefined) input.value = field.default; label.append(input); fields.append(label); selectedFields.push({ field, label, input }); input.addEventListener('change', conditions);
    }
    conditions(); submit.disabled = !choice?.supported; status.textContent = choice?.supported ? 'Подключение действует на OpenCode. Текущую модель сессии автоматически не меняю.' : 'Этот способ требует настройки через OpenCode.';
  }
  function renderMethods() { method.replaceChildren(); for (const item of providers.find(item => item.id === provider.value)?.methods || []) { const option = document.createElement('option'); option.value = item.id; option.textContent = item.label; method.append(option); } renderFields(); loadAccounts(); }
  const accountsList = document.querySelector('#provider-accounts-list'), accountsStatus = document.querySelector('#provider-accounts-status');
  let accountsLoading = false;
  async function loadAccounts() {
    if (accountsLoading || !provider.value) return; accountsLoading = true;
    accountsStatus.textContent = 'Загружаю аккаунты…';
    try {
      const data = await request('/api/providers/accounts?provider_id=' + encodeURIComponent(provider.value));
      const list = data.accounts || [];
      // Group by real login: several credentials can share one account_id (duplicate OAuth entries).
      const groups = [...new Set(list.map(a => a.account_id).filter(Boolean))].sort();
      const tagOf = a => { const i = groups.indexOf(a.account_id); return a.account_id ? `вход ${String.fromCharCode(1040 + i)} · …${a.account_id.slice(-4)}` : 'вход?'; };
      accountsList.replaceChildren(...list.map(account => {
        const li = document.createElement('li');
        if (account.active) li.classList.add('active');
        const name = document.createElement('span');
        name.textContent = `${account.label || 'Без названия'} (${tagOf(account)})${account.active ? ' · активен' : ''}`;
        name.title = account.account_id ? `credential ${account.id}\nlogin ${account.account_id}` : `credential ${account.id}`;
        li.append(name);
        if (!account.active) {
          const use = document.createElement('button'); use.type = 'button'; use.textContent = 'Выбрать';
          use.addEventListener('click', async () => {
            use.disabled = true; accountsStatus.textContent = `Переключаю на «${account.label}»…`;
            try {
              await request('/api/providers/accounts/switch', { credential_id: account.id });
              document.dispatchEvent(new CustomEvent('noa-providers-updated', { detail: { providerID: provider.value } }));
              await loadAccounts();
              accountsStatus.textContent = `Активен: ${account.label} (${tagOf(account)}). Модель сессии не меняю — выберите её вручную.`;
            }
            catch (error) { accountsStatus.textContent = `Не переключилось: ${error.message}`; use.disabled = false; }
          });
          li.append(use);
        }
        const rename = document.createElement('button'); rename.type = 'button'; rename.textContent = '✎'; rename.title = 'Переименовать';
        rename.addEventListener('click', async () => {
          const label = window.prompt('Название аккаунта:', account.label || '');
          if (!label || !label.trim() || label.trim() === account.label) return;
          try { await request('/api/providers/accounts/rename', { credential_id: account.id, label }); await loadAccounts(); accountsStatus.textContent = `Переименовано в «${label.trim()}».`; }
          catch (error) { accountsStatus.textContent = error.message; }
        });
        li.append(rename);
        const del = document.createElement('button'); del.type = 'button'; del.textContent = '🗑'; del.title = 'Удалить аккаунт';
        del.addEventListener('click', async () => {
          if (!window.confirm(`Удалить аккаунт «${account.label}» из OpenCode?`)) return;
          try { await request('/api/providers/accounts/remove', { credential_id: account.id }); await loadAccounts(); accountsStatus.textContent = `«${account.label}» удалён.`; }
          catch (error) { accountsStatus.textContent = error.message; }
        });
        li.append(del);
        return li;
      }));
      const active = list.find(a => a.active);
      accountsStatus.textContent = list.length
        ? (active ? `Активен: ${active.label} (${tagOf(active)}). Дубликаты с тем же входом — один логин ChatGPT.` : 'Активный не отмечен — выберите нужный.')
        : 'У провайдера пока нет аккаунтов.';
    } catch (error) { accountsStatus.textContent = error.message; }
    finally { accountsLoading = false; }
  }
  let loading;
  async function loadProviders() {
    if (loaded) return;
    if (loading) return loading;
    loading = (async () => {
      const data = await request('/api/providers'); providers = data.providers;
      provider.replaceChildren();
      for (const item of providers) { const option = document.createElement('option'); option.value = item.id; option.textContent = `${item.name}${item.connected ? ' · подключён' : ''}`; provider.append(option); }
      provider.value = providers.some(item => item.id === 'openai') ? 'openai' : provider.value;
      provider.disabled = false; loaded = true; renderMethods();
    })();
    try { await loading; } finally { loading = undefined; }
  }
  panel.addEventListener('toggle', () => {
    if (panel.open) loadProviders().catch(error => { status.textContent = error.message; });
  });
  document.addEventListener('noa-add-openai-account', async () => {
    panel.open = true;
    panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (busy || attempt) { status.textContent = 'Завершите текущий вход или выберите способ заново.'; return; }
    try {
      await loadProviders();
      const openai = providers.find(item => item.id === 'openai');
      if (!openai) throw new Error('OpenAI отсутствует в каталоге подключений.');
      provider.value = 'openai'; renderMethods();
      const oauthMethod = openai.methods.find(item => item.type === 'oauth' && item.supported);
      if (!oauthMethod) throw new Error('OAuth OpenAI сейчас недоступен в каталоге сервера.');
      method.value = oauthMethod.id; renderFields();
      status.textContent = 'Добавление аккаунта OpenAI: нажмите «Подключить», затем войдите в нужный аккаунт.';
      submit.focus();
    } catch (error) { status.textContent = error.message; }
  });
  provider.addEventListener('change', renderMethods); method.addEventListener('change', renderFields);
  function connected() { oauth.hidden = true; key.value = ''; code.value = ''; status.textContent = 'Подключение сохранено в OpenCode. Модели обновляю; их доступность зависит от аккаунта провайдера.'; document.dispatchEvent(new CustomEvent('noa-providers-updated', { detail: { providerID: provider.value } })); loadAccounts(); }
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return; busy = true; submit.disabled = true; status.textContent = 'Подключаю…';
    const secret = key.value; key.value = '';
    try { const data = await request('/api/providers/connect', { provider_id: provider.value, method_id: method.value, ...(selected()?.type === 'key' ? { key: secret } : {}), answer: answer() });
      if (data.connected) connected(); else { attempt = data.attempt; oauth.hidden = false; document.querySelector('#provider-oauth-link').href = attempt.url; document.querySelector('#provider-oauth-instructions').textContent = attempt.instructions; codeForm.hidden = attempt.mode !== 'code'; status.textContent = 'Откройте ссылку, завершите вход и проверьте подключение.'; }
    } catch (error) { status.textContent = error.message; } finally { busy = false; submit.disabled = !selected()?.supported; }
  });
  document.querySelector('#provider-check-status').addEventListener('click', async () => { if (!attempt || busy) return; busy = true; try { const data = await request('/api/providers/status?attempt_id=' + encodeURIComponent(attempt.id)); if (data.status === 'complete') connected(); else status.textContent = ({ pending: 'Вход ещё не завершён.', failed: data.message, expired: 'Время входа истекло. Начните заново.' })[data.status] || 'Статус неизвестен.'; } catch (error) { status.textContent = error.message; } finally { busy = false; } });
  codeForm.addEventListener('submit', async event => { event.preventDefault(); if (!attempt || busy) return; busy = true; const secret = code.value; code.value = ''; try { await request('/api/providers/complete', { attempt_id: attempt.id, code: secret }); connected(); } catch (error) { status.textContent = error.message; } finally { busy = false; } });
})();
