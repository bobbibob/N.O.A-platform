(() => {
  // ✨ → «Картинка / Видео»: everything the panel shows (services, formats, durations, availability, quota) comes from the
  // server registry (GET /api/chat/generate/capabilities). A new service or video is turned on by the technician in the
  // server config — no change here. The job runs on the server; the result arrives in the chat as an attachment.
  const panel = document.querySelector('#chat-gen-panel'); if (!panel) return;
  const $ = selector => panel.querySelector(selector);
  const prompt = $('#chat-gen-prompt'), run = $('#chat-gen-run'), usage = $('#chat-gen-usage'), status = $('#chat-gen-status');
  const progress = $('.gen-progress'), formats = $('#chat-gen-formats'), durations = $('#chat-gen-durations');
  const gear = $('#chat-gen-gear'), services = $('#chat-gen-services'), unavailable = $('#chat-gen-unavailable');
  const LOCAL = 'noa-gen-provider', SHARED_KEY = 'noa-gen-shared';
  let busy = false, timer = null, caps = null, kind = 'image', model = '';
  const session = () => window.noaActiveSession?.() || '';
  const query = () => session() ? `?session_id=${encodeURIComponent(session())}` : '';
  const STATUS = { ready: 'подключён', unavailable: 'недоступен' };

  async function load() {
    try {
      const response = await fetch(`/api/chat/generate/capabilities${query()}`); const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      caps = data;
      // The server remembers the chosen model; keep the local one in sync with it.
      model = caps.kinds?.[kind]?.model || '';
      render(); return data;
    } catch (error) { caps = null; unavailable.hidden = false; unavailable.textContent = error.message || 'Не удалось узнать, что доступно.'; run.disabled = true; return null; }
  }
  function chips(target, name, items, checked) {
    target.replaceChildren(...items.map(item => {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'radio'; input.name = name; input.value = String(item.id); input.checked = String(item.id) === String(checked);
      label.append(input, ` ${item.label}`); return label;
    }));
  }
  function render() {
    if (!caps) return;
    const info = caps.kinds[kind];
    for (const input of panel.querySelectorAll('input[name=gen-kind]')) {
      input.checked = input.value === kind;
      input.parentElement.classList.toggle('off', !caps.kinds[input.value]?.available);
      input.parentElement.title = caps.kinds[input.value]?.available ? '' : caps.kinds[input.value]?.reason || 'Недоступно';
    }
    const current = formats.querySelector('input:checked')?.value;
    chips(formats, 'gen-size', info.formats, info.formats.some(f => f.id === current) ? current : info.formats[0]?.id);
    durations.hidden = !info.durations.length;
    chips(durations, 'gen-duration', info.durations.map(d => ({ id: d, label: `${d} с` })), info.durations[0]);
    unavailable.hidden = info.available; unavailable.textContent = info.available ? '' : `${info.reason} Нажмите ⚙, чтобы посмотреть сервисы.`;
    prompt.placeholder = kind === 'video' ? 'Что снять? Например: волны у маяка на закате, медленный пролёт камеры' : 'Что нарисовать? Например: рыжий кот в очках читает книгу, тёплый свет';
    run.disabled = busy || !info.available;
    const bucket = caps.quota.buckets?.chats;
    usage.textContent = bucket ? `Сегодня: ${bucket.used} из ${bucket.limit}` : '';
    usage.title = `Сброс в ${caps.quota.resets}`;
    renderServices();
  }
  function renderServices() {
    const info = caps.kinds[kind]; services.replaceChildren();
    // «Общий сервис»: один бэкенд обслуживает и фото, и видео (как в движке).
    const shared = readShared();
    const both = info.providers.filter(p => p.shared);
    const head = document.createElement('p'); head.className = 'gen-services-head'; head.textContent = `Сервис · ${kind === 'video' ? 'Видео' : 'Картинка'}`; services.append(head);
    const toggle = document.createElement('label'); toggle.className = 'gen-shared';
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = shared;
    box.disabled = !both.length; box.title = both.length ? 'Один сервис и для картинки, и для видео' : 'Нет сервиса, который умеет и картинку, и видео';
    toggle.append(box, ' Общий сервис (фото и видео)'); services.append(toggle);
    box.addEventListener('change', () => { writeShared(box.checked); render(); });
    if (!info.providers.length) { const empty = document.createElement('p'); empty.className = 'gen-service-reason'; empty.textContent = 'Техник ещё не добавил ни одного сервиса.'; services.append(empty); }
    for (const p of info.providers) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'gen-service';
      button.disabled = p.status !== 'ready'; button.setAttribute('aria-pressed', String(p.id === info.selected));
      const name = document.createElement('strong'); name.textContent = `${p.id === info.selected ? '✓ ' : ''}${p.title}`;
      const meta = document.createElement('span'); meta.textContent = [p.model, STATUS[p.status] || p.status, p.shared ? 'общий' : '', p.status === 'ready' && caps.quota.buckets?.chats ? `осталось ${caps.quota.buckets.chats.remaining}` : ''].filter(Boolean).join(' · ');
      button.append(name, meta);
      if (p.reason) { const why = document.createElement('span'); why.className = 'gen-service-reason'; why.textContent = p.reason; button.append(why); }
      button.addEventListener('click', () => choose(p.id));
      services.append(button);
    }
    // Model choice inside the selected service (only where the owner may pick one).
    const selected = info.providers.find(p => p.id === info.selected);
    if (selected && (selected.models || []).length > 1) {
      const wrap = document.createElement('label'); wrap.className = 'gen-model';
      const name = document.createElement('span'); name.textContent = 'Модель';
      const select = document.createElement('select');
      for (const m of selected.models) { const option = document.createElement('option'); option.value = m.id; option.textContent = m.title || m.id; if (m.id === (model || info.model)) option.selected = true; select.append(option); }
      wrap.append(name, select); services.append(wrap);
      select.addEventListener('change', () => choose(selected.id, select.value));
    }
  }
  function readShared() { try { return localStorage.getItem(SHARED_KEY) === '1'; } catch { return false; } }
  function writeShared(value) { try { localStorage.setItem(SHARED_KEY, value ? '1' : '0'); } catch {} }
  async function choose(provider, chosenModel) {
    try {
      const body = { kind, provider, ...(chosenModel ? { model: chosenModel } : {}) };
      const response = await fetch(`/api/chat/generate/preferences${query()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      try { const saved = JSON.parse(localStorage.getItem(LOCAL) || '{}'); saved[kind] = provider; if (chosenModel) saved[`${kind}_model`] = chosenModel; localStorage.setItem(LOCAL, JSON.stringify(saved)); } catch {}
      model = chosenModel || '';
      status.textContent = 'Сервис выбран.'; await load();
    } catch (error) { status.textContent = error.message || 'Не удалось выбрать сервис.'; }
  }
  async function open(text = '', which = 'image') {
    kind = which; panel.hidden = false; status.textContent = ''; panel.classList.remove('failed');
    if (text && !prompt.value) prompt.value = text;
    prompt.focus(); await load(); panel.scrollIntoView({ block: 'nearest' });
  }
  function close() { if (!busy) { panel.hidden = true; services.hidden = true; gear.setAttribute('aria-expanded', 'false'); } }
  $('#chat-gen-close').addEventListener('click', close);
  gear.addEventListener('click', () => { services.hidden = !services.hidden; gear.setAttribute('aria-expanded', String(!services.hidden)); });
  for (const input of panel.querySelectorAll('input[name=gen-kind]')) input.addEventListener('change', () => { kind = input.value; render(); });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  run.addEventListener('click', async () => {
    const text = prompt.value.trim(); if (!text || busy) { if (!text) status.textContent = kind === 'video' ? 'Опишите, что снять.' : 'Опишите, что нарисовать.'; return; }
    const format = formats.querySelector('input:checked')?.value || 'square', duration = durations.hidden ? undefined : Number(durations.querySelector('input:checked')?.value);
    const chosen = services.querySelector('.gen-model select')?.value || model || '';
    busy = true; run.disabled = true; progress.hidden = false; panel.classList.remove('failed');
    const started = Date.now(); const tick = () => { status.textContent = `Генерирую… ${Math.round((Date.now() - started) / 1000)} с${kind === 'image' && format !== 'square' ? ' (16:9 и 9:16 — около 20 с)' : ''}`; };
    tick(); timer = setInterval(tick, 1000);
    try {
      const response = await fetch(`/api/chat/generate${query()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, prompt: text, format, ...(duration ? { duration } : {}), ...(chosen ? { model: chosen } : {}) }) });
      let data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      let job = data.job;
      while (job.status === 'running') { await sleep(1500); const next = await fetch(`/api/chat/generate/jobs/${job.id}`); data = await next.json().catch(() => ({})); if (!next.ok) throw new Error(data.error || `HTTP ${next.status}`); job = data.job; }
      if (job.status !== 'done') throw new Error(job.error || 'Не удалось сгенерировать.');
      status.textContent = `Готово за ${job.elapsed_s} с — ${kind === 'video' ? 'видео' : 'картинка'} в чате.`;
      prompt.value = ''; window.noaRefreshChat?.(); await load();
      setTimeout(() => { if (!busy) close(); }, 1500);
    } catch (error) { panel.classList.add('failed'); status.textContent = error.message || 'Не удалось сгенерировать.'; }
    finally { busy = false; progress.hidden = true; clearInterval(timer); render(); }
  });
  prompt.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) run.click(); if (event.key === 'Escape') close(); });
  window.noaGenImage = { open, close, capabilities: load };
})();
