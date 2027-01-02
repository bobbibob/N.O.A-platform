(() => {
  // «Большой файл» (≤ 2 GB): chunked upload with resume (network break, page reload), a progress bar in the site palette,
  // «Убрать в фон» (a small indicator stays in the chat header and the top bar) and «Отмена». When the file is on the
  // server, a message with its card (name, size) and absolute path goes to the chat where the upload was started.
  const MAX = 2 * 1024 * 1024 * 1024, KEY = 'noa-large-upload-v1';
  const panel = document.querySelector('#large-upload'); if (!panel) return;
  const fill = panel.querySelector('.large-fill'), title = panel.querySelector('.large-title'), info = panel.querySelector('.large-info'), state = panel.querySelector('.large-state');
  const bg = panel.querySelector('#large-background'), cancel = panel.querySelector('#large-cancel'), resumeBox = panel.querySelector('.large-resume');
  const minis = [...document.querySelectorAll('.large-mini')], input = document.querySelector('#chat-large-file');
  let job = null, xhr = null, stopped = false;
  const mb = bytes => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} ГБ` : `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} МБ`;
  const time = sec => !isFinite(sec) || sec <= 0 ? '' : sec < 60 ? `${Math.ceil(sec)} с` : sec < 3600 ? `${Math.floor(sec / 60)} мин ${Math.ceil(sec % 60)} с` : `${Math.floor(sec / 3600)} ч ${Math.floor((sec % 3600) / 60)} мин`;
  const save = () => { try { if (job) localStorage.setItem(KEY, JSON.stringify({ id: job.id, name: job.name, size: job.size, lastModified: job.lastModified, session: job.session })); else localStorage.removeItem(KEY); } catch {} };
  const json = async response => { const data = await response.json().catch(() => ({})); if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { status: response.status }); return data; };

  function show(open) { panel.hidden = !open; for (const mini of minis) mini.hidden = !job; }
  function paint(sent, note = '') {
    const pct = job.size ? Math.min(100, Math.floor((sent / job.size) * 100)) : 0;
    fill.style.width = pct + '%';
    panel.querySelector('.large-bar').setAttribute('aria-valuenow', String(pct));
    title.textContent = job.name;
    const now = performance.now(); job.samples.push([now, sent]); while (job.samples.length > 2 && now - job.samples[0][0] > 8000) job.samples.shift();
    const [t0, s0] = job.samples[0], speed = now > t0 ? ((sent - s0) / (now - t0)) * 1000 : 0;
    info.textContent = `${pct}% · ${mb(sent)} из ${mb(job.size)}${speed > 0 ? ` · ${mb(speed)}/с` : ''}${speed > 0 ? ` · осталось ${time((job.size - sent) / speed)}` : ''}`;
    state.textContent = note;
    for (const mini of minis) { mini.textContent = `📦 ${pct}%`; mini.title = `Загрузка «${job.name}»: ${pct}% — нажмите, чтобы развернуть`; mini.style.setProperty('--p', pct + '%'); }
  }
  function putChunk(offset, blob) {
    return new Promise((resolve, reject) => {
      xhr = new XMLHttpRequest();
      xhr.open('PUT', `/api/chat/large/${job.id}?offset=${offset}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = event => paint(offset + event.loaded);
      xhr.onload = () => { let data = {}; try { data = JSON.parse(xhr.responseText); } catch {} xhr.status === 200 ? resolve(data.upload) : reject(Object.assign(new Error(data.error || `HTTP ${xhr.status}`), { status: xhr.status })); };
      xhr.onerror = () => reject(Object.assign(new Error('Нет связи'), { network: true }));
      xhr.onabort = () => reject(Object.assign(new Error('Отменено'), { aborted: true }));
      xhr.send(blob);
    });
  }
  async function run() {
    stopped = false; resumeBox.hidden = true; cancel.disabled = false; bg.disabled = false;
    let delay = 2000;
    while (!stopped) {
      try {
        const { upload } = await json(await fetch(`/api/chat/large/${job.id}`));
        paint(upload.received, 'Загружаю…');
        if (upload.received >= job.size) break;
        const end = Math.min(job.size, upload.received + upload.chunk_size);
        await putChunk(upload.received, job.file.slice(upload.received, end));
        delay = 2000;
      } catch (error) {
        if (stopped || error.aborted) return;
        if (error.status === 404) { finish('Загрузка не найдена на сервере (истекла?). Выберите файл заново.'); return; }
        if (!error.network && error.status && error.status < 500 && error.status !== 409) { finish(`Ошибка: ${error.message}`); return; }
        state.textContent = navigator.onLine ? `Связь прервалась — продолжу через ${Math.round(delay / 1000)} с…` : 'Нет сети — продолжу, когда связь вернётся…';
        await new Promise(resolve => { const timer = setTimeout(resolve, delay); window.addEventListener('online', () => { clearTimeout(timer); resolve(); }, { once: true }); });
        delay = Math.min(delay * 2, 30_000);
      }
    }
    if (stopped) return;
    state.textContent = 'Проверяю контрольную сумму на сервере…'; cancel.disabled = true;
    try {
      const { upload } = await json(await fetch(`/api/chat/large/${job.id}/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
      paint(job.size, '');
      const text = `📦 Большой файл: ${upload.name} · ${mb(upload.size)}\nПуть на сервере: ${upload.path}\nSHA-256: ${upload.sha256}`;
      const sent = window.noaChatSend ? await window.noaChatSend(job.session, text).then(() => true, () => false) : false;
      finish(sent ? `Файл загружен и отправлен в чат: ${upload.name}` : `Файл загружен (${upload.path}), но сообщение не отправлено — вставьте путь вручную.`, true);
    } catch (error) { finish(`Не удалось завершить: ${error.message}`); }
  }
  function finish(message, ok = false) {
    state.textContent = message; cancel.disabled = true; bg.disabled = true; xhr = null;
    const done = job; job = null; save();
    for (const mini of minis) mini.hidden = true;
    panel.hidden = false; panel.classList.toggle('done', ok); panel.classList.toggle('failed', !ok);
    setTimeout(() => { if (!job) { panel.hidden = true; panel.classList.remove('done', 'failed'); } }, ok ? 6000 : 15000);
    return done;
  }
  async function start(file, session) {
    if (job) { show(true); return; }
    if (!file) return;
    if (file.size > MAX) { alert('Большой файл — не больше 2 ГБ.'); return; }
    if (!file.size) { alert('Файл пустой.'); return; }
    try {
      const { upload } = await json(await fetch('/api/chat/large', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: file.name, size: file.size, mime: file.type || '', session_id: session || '' }) }));
      job = { id: upload.id, name: upload.name, size: file.size, lastModified: file.lastModified, session, file, samples: [] };
      save(); panel.classList.remove('done', 'failed'); show(true); run();
    } catch (error) { alert(error.message || 'Не удалось начать загрузку.'); }
  }
  bg.addEventListener('click', () => show(false));
  for (const mini of minis) mini.addEventListener('click', () => show(true));
  cancel.addEventListener('click', async () => {
    if (!job || !confirm(`Отменить загрузку «${job.name}»?`)) return;
    stopped = true; xhr?.abort(); const id = job.id;
    finish('Загрузка отменена.'); fetch(`/api/chat/large/${id}`, { method: 'DELETE' }).catch(() => {});
  });
  window.addEventListener('beforeunload', event => { if (job && !stopped) { event.preventDefault(); event.returnValue = ''; } });
  input?.addEventListener('change', () => { const file = input.files?.[0]; input.value = ''; start(file, input.dataset.session || ''); });
  window.noaLargeUpload = { pick(session) { if (job) { show(true); return; } input.dataset.session = session || ''; input.click(); }, get active() { return Boolean(job); } };

  // After a reload: offer to continue the saved upload (the browser needs the same file chosen again).
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved?.id) fetch(`/api/chat/large/${saved.id}`).then(json).then(({ upload }) => {
      if (upload.complete) { localStorage.removeItem(KEY); return; }
      resumeBox.hidden = false; panel.hidden = false;
      title.textContent = saved.name; info.textContent = `${Math.floor((upload.received / upload.size) * 100)}% · ${mb(upload.received)} из ${mb(upload.size)}`;
      fill.style.width = `${(upload.received / upload.size) * 100}%`; state.textContent = 'Загрузка прервалась (страница перезагружена). Выберите тот же файл, чтобы продолжить.';
      cancel.disabled = false; bg.disabled = true;
      const again = resumeBox.querySelector('input');
      again.onchange = () => {
        const file = again.files?.[0]; again.value = '';
        if (!file || file.name !== saved.name || file.size !== saved.size) { state.textContent = 'Это другой файл: нужен тот же (имя и размер).'; return; }
        job = { id: saved.id, name: saved.name, size: saved.size, lastModified: file.lastModified, session: saved.session, file, samples: [] };
        bg.disabled = false; show(true); run();
      };
      job = null;
      cancel.onclick = () => { fetch(`/api/chat/large/${saved.id}`, { method: 'DELETE' }).catch(() => {}); localStorage.removeItem(KEY); panel.hidden = true; resumeBox.hidden = true; };
    }).catch(() => localStorage.removeItem(KEY));
  } catch {}
})();
