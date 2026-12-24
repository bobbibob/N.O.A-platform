// Форма «Разовая задача»: данные и отправка — через ядровой API /api/one-shot-task (options / POST / reset).
(() => {
  const $ = id => document.getElementById(id), st = $('st'); let taskId = '', modelsBy = {}, engines = [], agents = [], timer = 0, since = 0;
  const fill = (sel, items, def) => { sel.replaceChildren(...items.map(i => Object.assign(document.createElement('option'), { value: i.id, textContent: i.title || i.id, selected: def?.includes(i.id) }))); };
  const fillModels = () => { fill($('model'), modelsBy[$('engine').value] || []); buildPicker(); };
  // Выбор модели: поиск + группы по провайдерам (префикс id до «/») со сворачиванием; значение хранится в скрытом select#model.
  const buildPicker = () => {
    const sel = $('model'), box = $('mpick'), q = $('msearch').value.trim().toLowerCase();
    const groups = new Map();
    for (const o of sel.options) { const g = o.value.includes('/') ? o.value.split('/')[0] : 'другие'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(o); }
    box.replaceChildren();
    for (const [g, opts] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
      const shown = opts.filter(o => !q || (o.textContent + ' ' + o.value).toLowerCase().includes(q));
      if (!shown.length) continue;
      const d = document.createElement('details'); d.open = !!q || shown.some(o => o.value === sel.value);
      const sm = document.createElement('summary'); sm.textContent = `${g} (${shown.length})`; d.append(sm);
      for (const o of shown) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'mopt' + (o.value === sel.value ? ' on' : ''); b.textContent = o.textContent;
        b.onclick = () => { sel.value = o.value; $('mcur').textContent = o.textContent; $('msearch').value = ''; buildPicker(); setPanel(false); };
        d.append(b);
      }
      box.append(d);
    }
    if (!box.children.length) box.textContent = 'Ничего не найдено';
    $('mcur').textContent = sel.selectedOptions[0]?.textContent || '—';
  };
  // combobox: кнопка с текущей моделью раскрывает список всех моделей; поле поиска фильтрует список внутри раскрытой панели.
  const setPanel = open => { const p = $('mpanel'); p.hidden = !open; $('mcur').setAttribute('aria-expanded', open); if (open) { buildPicker(); $('msearch').focus(); const on = p.querySelector('.mopt.on'); if (on) on.scrollIntoView({ block: 'nearest' }); } };
  $('mcur').addEventListener('click', () => setPanel($('mpanel').hidden));
  $('msearch').addEventListener('input', buildPicker);
  $('msearch').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); const f = $('mpick').querySelector('.mopt'); if (f) f.click(); } });
  document.addEventListener('click', e => { if (!$('mcombo').contains(e.target)) setPanel(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setPanel(false); });
  const say = t => { st.textContent = t; };
  async function api(path, opt) { const r = await fetch(path, opt); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Ошибка ${r.status}`); return j; }
  const fmt = t => new Date(t).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: globalThis.NOA_TZ });
  const titleOf = (list, id) => list.find(i => i.id === id)?.title || id;
  const agentTitle = id => titleOf(agents, id);
  const STATUS_LABEL = { dispatched: '⏳ выполняется', awaiting_acceptance: '📨 ожидает приёмки отчёта', accepted: '✅ принято' };
  async function loadHistory() {
    try {
      const { history } = await api('/api/one-shot-task/history'), ul = $('hist');
      ul.replaceChildren();
      if (!history.length) { ul.append(Object.assign(document.createElement('li'), { textContent: 'Пока пусто.' })); return; }
      for (const h of history) ul.append(buildHistItem(h));
    } catch { /* история необязательна */ }
  }
  function buildHistItem(h) {
    const li = document.createElement('li'); li.className = 'hitem';
    const det = document.createElement('details'); det.className = 'hdet';
    const sum = document.createElement('summary'); sum.textContent = `${fmt(h.updatedAt || h.at)} · ${h.engine} → ${h.report_to}: ${h.text}`;
    const body = document.createElement('div'); body.className = 'hbody'; body.textContent = 'Загрузка…';
    det.append(sum, body);
    det.addEventListener('toggle', () => { if (det.open && !det.dataset.loaded) { det.dataset.loaded = '1'; loadDetail(h.id, body); } });
    li.append(det);
    return li;
  }
  async function loadDetail(id, body) {
    try {
      const { record } = await api(`/api/one-shot-task/history/${encodeURIComponent(id)}`);
      let activeState = null; try { activeState = (await api('/api/one-shot-task')).active; } catch { /* статус необязателен */ }
      renderDetail(body, record, activeState);
    } catch (e) { body.textContent = e.message; }
  }
  function renderDetail(body, rec, activeState) {
    const t = rec.task || {};
    const engTitle = titleOf(engines, t.engine), modTitle = (modelsBy[t.engine] || []).find(m => m.id === t.model)?.title || t.model;
    const subs = (t.subordinate_to || []).map(agentTitle).join(', ') || '—';
    const status = activeState && activeState.id === rec.id ? (STATUS_LABEL[activeState.status] || activeState.status) : '— слот свободен';
    body.replaceChildren();
    const meta = document.createElement('div'); meta.className = 'hmeta';
    meta.innerHTML = `<div><b>Движок/модель:</b> ${engTitle} · ${modTitle}</div><div><b>Докладывать:</b> ${agentTitle(t.report_to)}</div><div><b>Подчиняется:</b> ${subs}</div><div><b>Статус:</b> ${status}</div>`;
    body.append(meta);
    const desc = document.createElement('div'); desc.className = 'htext'; desc.textContent = t.description || ''; body.append(desc);
    if (t.notes) { const n = document.createElement('div'); n.className = 'htext hnotes'; n.textContent = `Уточнения: ${t.notes}`; body.append(n); }
    const rounds = document.createElement('div'); rounds.className = 'hrounds';
    for (const r of (rec.rounds || [])) {
      const rd = document.createElement('div'); rd.className = 'hround';
      const kind = r.kind === 'clarify' ? 'Уточнение' : 'Задание';
      const modT = (modelsBy[t.engine] || []).find(m => m.id === r.model)?.title || r.model;
      const when = document.createElement('div'); when.className = 'hwhen'; when.textContent = `${fmt(r.at)} · ${kind} · ${modT}`; rd.append(when);
      const tx = document.createElement('div'); tx.className = 'hrtext'; tx.textContent = r.text || ''; rd.append(tx);
      if (r.summary) { const s = document.createElement('div'); s.className = 'hreport'; s.textContent = `Отчёт: ${r.summary}`; rd.append(s); }
      if (r.report) { const rp = document.createElement('details'); rp.className = 'hreportfull'; const sm = document.createElement('summary'); sm.textContent = 'Полный отчёт'; const pre = document.createElement('div'); pre.textContent = r.report; rp.append(sm, pre); rd.append(rp); }
      rounds.append(rd);
    }
    body.append(rounds);
    // D-013: an old-format record (before #132) has no task snapshot — the server refuses to clarify it.
    if (rec.task) body.append(buildClarifyForm(rec, t, body));
    else { const n = document.createElement('div'); n.className = 'htext hnotes'; n.textContent = 'Запись в старом формате — уточнение недоступно, создайте новую задачу.'; body.append(n); }
  }
  function buildClarifyForm(rec, t, body) {
    const wrap = document.createElement('form'); wrap.className = 'hclarify';
    const ta = document.createElement('textarea'); ta.placeholder = 'Что именно уточнить…'; ta.required = true;
    const sel = document.createElement('select'); sel.className = 'hc-model';
    fill(sel, modelsBy[t.engine] || [], [t.model]); sel.value = t.model;
    const btn = document.createElement('button'); btn.type = 'submit'; btn.textContent = 'Уточнить';
    const stLine = document.createElement('span'); stLine.className = 'hc-st';
    wrap.append(ta, sel, btn, stLine);
    wrap.addEventListener('submit', async ev => {
      ev.preventDefault(); btn.disabled = true; stLine.textContent = 'Отправляю…';
      try {
        const r = await api('/api/one-shot-task/clarify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: rec.id, text: ta.value, model: sel.value }) });
        stLine.textContent = `Отправлено (раунд ${r.round}, контекст: ${r.context === 'same' ? 'тот же' : 'восстановлен'}).`;
        const { record } = await api(`/api/one-shot-task/history/${encodeURIComponent(rec.id)}`);
        let activeState = null; try { activeState = (await api('/api/one-shot-task')).active; } catch { /* необязателен */ }
        renderDetail(body, record, activeState);
        loadHistory();
      } catch (e) { stLine.textContent = e.message; } finally { btn.disabled = false; }
    });
    return wrap;
  }
  const mm = ms => { const t = Math.floor(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
  function track(id, from) {
    clearInterval(timer); since = from || Date.now(); taskId = id; $('prog').hidden = false; $('reset').hidden = false;
    const tick = async () => {
      let a = null; try { a = (await api('/api/one-shot-task')).active; } catch { /* повтор на следующем тике */ }
      if (a && a.id === id) { since = a.since || since; say(`⏳ Задача ${id} выполняется исполнителем… ${mm(Date.now() - since)}. Отчёт придёт тому, кому докладывать.`); }
      else { clearInterval(timer); $('prog').hidden = true; say(`✅ Задача ${id}: слот освобождён (исполнитель сдал отчёт или задача сброшена).`); loadHistory(); }
    };
    tick(); timer = setInterval(tick, 3000);
  }
  // Модель по умолчанию: хранится в модуле (/api/one-shot-task/defaults), подставляется в форму при открытии.
  const showDefault = d => { $('dcur').textContent = d?.model ? `Сейчас по умолчанию: ${d.engine} · ${(modelsBy[d.engine] || []).find(m => m.id === d.model)?.title || d.model}` : 'Не задана.'; };
  const applyDefault = d => { if (!d?.model || !(modelsBy[d.engine] || []).some(m => m.id === d.model)) return; $('engine').value = d.engine; fillModels(); $('model').value = d.model; buildPicker(); };
  const saveDefault = async body => { try { const d = await api('/api/one-shot-task/defaults', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); showDefault(d); say(d.model ? 'Модель по умолчанию сохранена.' : 'Модель по умолчанию сброшена.'); } catch (e) { say(e.message); } };
  $('dsave').addEventListener('click', () => saveDefault({ engine: $('engine').value, model: $('model').value }));
  $('dclear').addEventListener('click', () => saveDefault({}));
  async function init() {
    loadHistory();
    try {
      const o = await api('/api/one-shot-task/options');
      modelsBy = o.modelsByEngine || {}; engines = o.engines || []; agents = o.agents || []; fill($('engine'), o.engines || [], ['opencode']); fillModels(); fill($('report_to'), o.agents, ['main']); fill($('subordinate_to'), o.agents, ['main']);
      try { const d = await api('/api/one-shot-task/defaults'); showDefault(d); applyDefault(d); } catch { /* без умолчания */ }
      const a = (await api('/api/one-shot-task')).active; if (a) track(a.id, a.since);
    } catch (e) { say('Не удалось загрузить форму: ' + e.message); }
  }
  $('f').addEventListener('submit', async ev => {
    ev.preventDefault(); $('go').disabled = true; say('Отправляю…');
    try {
      const body = { engine: $('engine').value, model: $('model').value, description: $('description').value, notes: $('notes').value, report_to: $('report_to').value, subordinate_to: [...$('subordinate_to').selectedOptions].map(o => o.value) };
      const r = await api('/api/one-shot-task', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      say(`Задача ${r.id} передана исполнителю.`); track(r.id, Date.now()); loadHistory();
    } catch (e) { say(e.message); } finally { $('go').disabled = false; }
  });
  $('reset').addEventListener('click', async () => {
    if (!taskId || !confirm('Обнулить память исполнителя? Делайте это только после его полного отчёта.')) return;
    try { await api('/api/one-shot-task/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: taskId }) }); clearInterval(timer); $('prog').hidden = true; $('reset').hidden = true; taskId = ''; say('Исполнитель обнулён, слот свободен.'); } catch (e) { say(e.message); }
  });
  $('engine').addEventListener('change', fillModels);
  init();
})();
