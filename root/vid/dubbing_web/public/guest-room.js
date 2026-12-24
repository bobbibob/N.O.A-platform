// Guest page for one room: polls /api/guest/<token> and posts into that room only.
(() => {
  const token = location.pathname.split('/')[2] || '';
  const api = `/api/guest/${encodeURIComponent(token)}`;
  const $ = id => document.getElementById(id);
  const log = $('g-log'), form = $('g-form'), text = $('g-text'), to = $('g-to'), err = $('g-error');
  let lastKey = '', membersKey = '';
  const time = iso => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ });
  const showError = msg => { err.textContent = msg || ''; err.hidden = !msg; };
  // Last hour (or the last hour of activity); older messages appear while scrolling up.
  const HOUR = 3600000, MORE = 20;
  let start = null, hidden = 0, lastData = null, loading = false;
  const stamp = m => Date.parse(m.created_at) || 0;
  function loadOlder() {
    if (loading || !hidden || !log.clientHeight || !lastData) return;
    loading = true;
    const older = lastData.messages.map(stamp).filter(v => v < start).sort((a, b) => b - a);
    start = Math.min(start - HOUR, older[Math.min(MORE, older.length) - 1]);
    const fromBottom = log.scrollHeight - log.scrollTop;
    lastKey = ''; render(lastData);
    log.scrollTop = log.scrollHeight - fromBottom;
    loading = false;
  }
  log.addEventListener('scroll', () => { if (log.scrollTop < 150) loadOlder(); }, { passive: true });

  function render(data) {
    $('g-title').textContent = data.title;
    document.title = data.title;
    const mk = data.participants.map(p => p.id).join();
    if (mk !== membersKey) {
      membersKey = mk;
      $('g-members').textContent = data.participants.map(p => p.name).join(' · ');
      const keep = to.value;
      to.replaceChildren(new Option('Всем', 'all'), ...data.participants.map(p => new Option(p.name.split(' — ')[0], p.id)));
      to.value = [...to.options].some(o => o.value === keep) ? keep : 'all';
    }
    lastData = data;
    if (data.messages.length && start === null) { const newest = Math.max(...data.messages.map(stamp)); start = (newest >= Date.now() - HOUR ? Date.now() : newest) - HOUR; }
    const shown = data.messages.filter(m => stamp(m) >= start);
    hidden = data.messages.length - shown.length;
    const key = shown.map(m => m.id).join();
    if (key === lastKey) return;
    lastKey = key;
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.replaceChildren(...shown.map(m => {
      const box = document.createElement('article');
      box.className = `g-msg ${m.from.kind === 'agent' ? 'agent' : 'me'}`;
      const head = document.createElement('div'); head.className = 'g-meta';
      head.textContent = `${m.from.kind === 'agent' ? m.from.name : 'Вы'} · ${time(m.created_at)}`;
      const body = document.createElement('div'); body.className = 'g-text';
      body.textContent = m.from.kind === 'agent' ? m.text : m.text.replace(/^Гость по ссылке: /, '');
      box.append(head, body); return box;
    }));
    if (!data.messages.length) { const w = document.createElement('p'); w.className = 'g-wait'; w.textContent = data.waiting; log.replaceChildren(w); }
    if (atBottom) log.scrollTop = log.scrollHeight;
    if (hidden && !loading && log.scrollHeight <= log.clientHeight + 150) requestAnimationFrame(loadOlder);
  }

  async function load() {
    try {
      const r = await fetch(api, { cache: 'no-store' });
      const data = await r.json();
      if (!r.ok) return showError(data.error || 'Комната недоступна.');
      showError(''); render(data);
    } catch { showError('Нет связи с сервером. Повторяю…'); }
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const value = text.value.trim();
    if (!value) return;
    const button = form.querySelector('button'); button.disabled = true;
    try {
      const r = await fetch(`${api}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: value, to: to.value, request_id: crypto.randomUUID() }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) showError(data.error || 'Не удалось отправить.');
      else { text.value = ''; showError(''); await load(); log.scrollTop = log.scrollHeight; }
    } catch { showError('Не удалось отправить. Проверьте связь.'); }
    button.disabled = false; text.focus();
  });
  text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });

  load().then(() => { log.scrollTop = log.scrollHeight; });
  setInterval(load, 4000);
})();
