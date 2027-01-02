(() => {
  // 🔗 Ссылки: cards from /api/links (server list + live tunnels). Open in a new tab or copy; text only via textContent.
  const list = document.querySelector('#links-list'), summary = document.querySelector('#links-summary'), status = document.querySelector('#links-status');
  if (!list) return;
  let loaded = 0;
  const safe = url => { try { const parsed = new URL(url); return parsed.protocol === 'https:' ? parsed.href : null; } catch { return null; } };
  async function copy(text, button) {
    try { await navigator.clipboard.writeText(text); }
    catch { const area = document.createElement('textarea'); area.value = text; document.body.append(area); area.select(); try { document.execCommand('copy'); } finally { area.remove(); } }
    const label = button.textContent; button.textContent = '✓ Скопировано'; setTimeout(() => { button.textContent = label; }, 1500);
  }
  function render(data) {
    const groups = data.groups || [];
    const all = (data.links || []).filter(link => safe(link.url));
    const links = all.filter(link => !link.unavailable), dead = all.filter(link => link.unavailable);
    list.replaceChildren();
    for (const group of [...groups, ...new Set(links.map(link => link.group).filter(g => !groups.includes(g)))]) {
      const items = links.filter(link => link.group === group);
      if (!items.length) continue;
      const section = document.createElement('section'); section.className = 'links-group';
      const heading = document.createElement('h3'); heading.textContent = group; section.append(heading);
      for (const link of items) {
        const card = document.createElement('article'); card.className = 'link-card' + (link.auto ? ' auto' : ''); card.dataset.id = link.id;
        const title = document.createElement('strong'); title.textContent = link.title;
        const note = document.createElement('p'); note.textContent = link.note || '';
        const address = document.createElement('code'); address.textContent = link.url.replace(/^https:\/\//, '').replace(/\/$/, '');
        const actions = document.createElement('div'); actions.className = 'link-actions';
        const open = document.createElement('a'); open.href = safe(link.url); open.target = '_blank'; open.rel = 'noopener noreferrer'; open.textContent = 'Открыть ↗';
        const copyButton = document.createElement('button'); copyButton.type = 'button'; copyButton.textContent = 'Копировать';
        copyButton.addEventListener('click', () => copy(link.url, copyButton));
        actions.append(open, copyButton);
        card.append(title, note, address);
        if (link.auto && link.checked_at) { const when = document.createElement('small'); when.textContent = `${link.ok === false ? '⚠ ' + (link.detail || 'не отвечает') : '● работает'} · проверено ${new Date(link.checked_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ })}`; if (link.ok === false) card.classList.add('down'); card.append(when); }
        if (!link.auto && link.state === 'auth') { const hint = document.createElement('small'); hint.textContent = '🔒 ' + (link.detail || 'нужен вход'); card.append(hint); }
        card.append(actions); section.append(card);
      }
      list.append(section);
    }
    if (dead.length) {
      const box = document.createElement('details'); box.className = 'links-group links-dead';
      const head = document.createElement('summary'); head.textContent = `Не отвечают (${dead.length})`; box.append(head);
      for (const link of dead) {
        const card = document.createElement('article'); card.className = 'link-card'; card.dataset.id = link.id;
        const title = document.createElement('strong'); title.textContent = link.title;
        const note = document.createElement('small'); note.textContent = '⚠ ' + (link.detail || 'не отвечает') + ' · запись сохранена, вернётся сама, когда сервис оживёт';
        const address = document.createElement('code'); address.textContent = link.url.replace(/^https:\/\//, '').replace(/\/$/, '');
        card.append(title, note, address); box.append(card);
      }
      list.append(box);
    }
    summary.textContent = `${links.length} ссылок` + (dead.length ? ` · не отвечают: ${dead.length}` : '');
  }
  async function load(force = false) {
    if (!force && Date.now() - loaded < 60_000) return;
    try {
      const response = await fetch('/api/links'); const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      loaded = Date.now(); status.textContent = ''; render(data);
    } catch (error) { status.textContent = error.message || 'Ссылки недоступны.'; }
  }
  document.addEventListener('noa-links-open', () => load(true));
})();
