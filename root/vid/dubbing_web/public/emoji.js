(() => {
  // 😊 Emoji like in WhatsApp. Phone: the panel takes the keyboard's place — 😊 hides the keyboard and the panel docks under
  // the input row with the keyboard's last measured height (else 40% of the screen), the button turns into ⌨️; a tap on the
  // input (or ⌨️) brings the keyboard back and closes the panel. 8 columns of large emoji, categories at the bottom, a compact
  // search row with the skin tone picker; the height is fitted to whole rows so no row is cut in half. Desktop: a popup over
  // the messages above the input; taps on it never take focus from the input; closes on 😊, Esc, a tap outside or sending.
  // Data: /emoji-data.json (local, Unicode License V3), loaded on first open; «Недавние» first, refreshed on each open.
  // Messages: 1–3 emoji alone are shown large (as in WhatsApp).
  const only = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️|⃣|[#*0-9]️?⃣|\s)+$/u;
  const segments = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ru', { granularity: 'grapheme' }) : null;
  window.noaEmojiOnly = text => { const t = String(text || '').trim(); if (!t || t.length > 40 || !only.test(t) || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(t)) return 0; const n = segments ? [...segments.segment(t.replace(/\s+/g, ''))].length : 1; return n <= 3 ? n : 0; };
  const button = document.querySelector('#chat-emoji-button'), panel = document.querySelector('#chat-emoji-panel'), input = document.querySelector('#chat-input');
  if (!button || !panel || !input) return;
  const form = input.closest('form'), compose = input.closest('.chat-compose');
  if (compose) (form || compose).append(panel);   // last in the form, under the input row: docked there on a phone, floated above it by CSS on desktop
  const RECENT = 'noa-emoji-recent-v1', TONE = 'noa-emoji-tone-v1', KBD = 'alina-emoji-kbd-v1';
  const ICONS = { recent: '🕘', smileys: '😀', animals: '🐻', food: '🍔', travel: '✈️', activities: '⚽', objects: '💡', symbols: '🔣', flags: '🏳️' };
  const desktop = () => !matchMedia('(pointer: coarse)').matches;
  const phone = () => !!document.documentElement?.classList?.contains('chat-phone') || (!desktop() && Math.min(window.innerWidth || 0, window.innerHeight || 0) <= 600);
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  let data = null, loading = null, built = false, tone = Number(localStorage.getItem(TONE) || 0) || 0;
  let body = null, search = null, tabs = null, tones = null, recentShown = '', docked = false;
  // Keyboard height = full height − visual viewport while the input has focus; remembered so the panel matches it next time.
  let kbd = Number(localStorage.getItem(KBD) || 0) || 0, full = window.innerHeight || 0;
  const vv = window.visualViewport;
  const keyboard = () => vv ? Math.max(0, Math.round(Math.max(full, window.innerHeight || 0) - vv.height)) : 0;
  vv?.addEventListener('resize', () => {
    const typing = document.activeElement === input || document.activeElement === search;
    if (!typing) full = Math.max(window.innerHeight || 0, Math.round(vv.height));
    const k = keyboard();
    if (document.activeElement === input && k > 150) { kbd = k; store(KBD, String(k)); }
    if (docked && !panel.hidden) fit();
  });
  const recent = () => { try { const list = JSON.parse(localStorage.getItem(RECENT) || '[]'); return Array.isArray(list) ? list.filter(e => typeof e === 'string').slice(0, 32) : []; } catch { return []; } };
  const withTone = (emoji, toneable) => { if (!toneable || !tone || !data) return emoji; const first = [...emoji][0]; let rest = emoji.slice(first.length); if (rest.startsWith('️')) rest = rest.slice(1); return first + data.tones[tone - 1] + rest; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function insert(emoji) {
    const focused = document.activeElement === input;
    const start = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? input.value.length;
    if (input.value.length + emoji.length > (input.maxLength > 0 ? input.maxLength : 8000)) return;
    input.setRangeText(emoji, start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (focused || desktop()) input.focus({ preventScroll: true });   // phone: the panel stands in for the keyboard — don't pop it
    const list = [emoji, ...recent().filter(e => e !== emoji)].slice(0, 32);
    store(RECENT, JSON.stringify(list));
  }
  function cell(emoji, toneable, label) {
    const b = el('button', 'emoji-cell', withTone(emoji, toneable)); b.type = 'button'; b.tabIndex = -1; b.title = label || '';
    b.setAttribute('aria-label', (label || emoji).split(' | ')[0]); b.dataset.emoji = b.textContent; return b;
  }
  function section(id, title, rows) {
    const box = el('section', 'emoji-section'); box.dataset.group = id;
    const grid = el('div', 'emoji-grid');
    for (const row of rows) grid.append(Array.isArray(row) ? cell(row[0], row[1], row[2]) : cell(row, 0, ''));
    box.append(el('h4', '', title), grid); return box;
  }
  function renderRecent() {
    const list = recent(), key = list.join(' ');
    if (key === recentShown && body.querySelector('[data-group="recent"]')) return;
    recentShown = key;
    body.querySelector('[data-group="recent"]')?.remove(); tabs.querySelector('[data-tab="recent"]')?.remove();
    if (!list.length) return;
    body.prepend(section('recent', 'Недавние', list)); tabs.prepend(tab({ id: 'recent', title: 'Недавние' }));
  }
  function render(query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    body.replaceChildren(); recentShown = '';
    if (words.length) {
      const found = [];
      for (const g of data.groups) for (const row of g.emoji) { const text = (row[2] + ' ' + row[3]).toLowerCase(); if (words.every(w => text.includes(w))) found.push(row); }
      body.append(found.length ? section('search', `Найдено: ${found.length}`, found.slice(0, 300)) : el('p', 'emoji-empty', 'Ничего не найдено'));
      return;
    }
    for (const g of data.groups) body.append(section(g.id, g.title, g.emoji));
    renderRecent();
  }
  function tab(g) {
    const t = el('button', '', ICONS[g.id] || '•'); t.type = 'button'; t.tabIndex = -1; t.title = g.title; t.dataset.tab = g.id; t.setAttribute('aria-label', g.title);
    return t;
  }
  // The category of the topmost visible row is highlighted in the tab strip.
  function markTab() {
    if (!body || !tabs) return;
    let id = '';
    for (const s of body.children) { if (s.dataset?.group && s.offsetTop - body.offsetTop <= body.scrollTop + 4) id = s.dataset.group; }
    for (const t of tabs.children) t.classList.toggle('active', t.dataset.tab === id);
  }
  function build() {
    panel.replaceChildren();
    tabs = el('nav', 'emoji-tabs'); tabs.setAttribute('aria-label', 'Категории эмодзи');
    for (const g of data.groups) tabs.append(tab(g));
    search = el('input', 'emoji-search'); search.type = 'search'; search.placeholder = 'Поиск эмодзи'; search.setAttribute('aria-label', 'Поиск эмодзи'); search.enterKeyHint = 'search';
    tones = el('div', 'emoji-tones'); tones.setAttribute('aria-label', 'Тон кожи');
    ['✋', ...data.tones.map(t => '✋' + t)].forEach((label, i) => { const b = el('button', 'emoji-tone' + (i === tone ? ' active' : ''), label); b.type = 'button'; b.tabIndex = -1; b.dataset.tone = i; b.setAttribute('aria-pressed', String(i === tone)); b.title = i ? `Тон кожи ${i}` : 'Без тона'; tones.append(b); });
    const head = el('div', 'emoji-head'); head.append(search, tones);
    body = el('div', 'emoji-body');
    panel.append(head, body, tabs);
    search.addEventListener('input', () => { render(search.value.trim()); body.scrollTop = 0; fit(); });
    // Phone search: the keyboard comes up, so the panel shrinks to the search row + two rows of results (as in WhatsApp).
    search.addEventListener('focus', () => { if (docked) { panel.classList.add('emoji-searching'); fit(); } });
    search.addEventListener('blur', () => { panel.classList.remove('emoji-searching'); if (docked) fit(); });
    body.addEventListener('scroll', markTab, { passive: true });
    render(''); built = true;
  }
  // Docked height: the keyboard's, fitted to whole rows: search row + heading + N rows + category strip.
  function fit() {
    if (!body || panel.hidden) return;
    const cellEl = body.querySelector('.emoji-cell'), h4 = body.querySelector('h4');
    const row = cellEl?.offsetHeight || 48, headH = panel.querySelector('.emoji-head')?.offsetHeight || 40;
    panel.style.setProperty('--emoji-row', `${row}px`);
    panel.style.height = ''; body.style.height = '';
    if (!docked) return;
    // The body shows the heading + exactly N whole rows; the panel = search row + body + category strip.
    const h4H = h4?.offsetHeight || 22, searching = panel.classList.contains('emoji-searching'), tabsH = searching ? 0 : (tabs?.offsetHeight || 44);
    const H = Math.max(full, window.innerHeight || 0) || 800;
    const want = Math.min(Math.max(kbd || Math.round(H * 0.4), 260), Math.round(H * 0.55));
    const rows = searching ? 2 : Math.max(3, Math.floor((want - headH - h4H - tabsH) / row));
    body.style.height = `${h4H + rows * row}px`;
  }
  function setButton(open) {
    button.setAttribute('aria-expanded', String(open)); button.classList.toggle('active', open);
    const kb = open && docked;
    button.textContent = kb ? '⌨️' : '😊';
    button.setAttribute('aria-label', kb ? 'Клавиатура' : 'Эмодзи'); button.title = kb ? 'Клавиатура' : 'Эмодзи';
  }
  // One tap = one action: everything is handled on click; pointerdown/mousedown are cancelled on the panel's buttons so
  // focus stays where it is (no keyboard flicker, no layout jump, the first tap always inserts).
  const keepFocus = event => { if (event.target.closest('button')) event.preventDefault(); };
  panel.addEventListener('pointerdown', keepFocus); panel.addEventListener('mousedown', keepFocus);
  button.addEventListener('pointerdown', e => e.preventDefault()); button.addEventListener('mousedown', e => e.preventDefault());
  panel.addEventListener('click', event => {
    const b = event.target.closest('button'); if (!b || !body) return;
    if (b.classList.contains('emoji-cell')) insert(b.dataset.emoji);
    else if (b.dataset.tab) {
      if (search.value) { search.value = ''; render(''); }
      const s = body.querySelector(`[data-group="${b.dataset.tab}"]`); if (s) body.scrollTop = s.offsetTop - body.offsetTop;
      markTab();
    } else if (b.dataset.tone != null) {
      // The picker shows only the current tone; a tap opens all six, the next tap picks one.
      if (!tones.classList.contains('open')) { tones.classList.add('open'); return; }
      tones.classList.remove('open');
      tone = Number(b.dataset.tone); store(TONE, String(tone));
      panel.querySelectorAll('.emoji-tone').forEach((t, i) => { t.classList.toggle('active', i === tone); t.setAttribute('aria-pressed', String(i === tone)); });
      const top = body.scrollTop; render(search.value.trim()); body.scrollTop = top;
    } else if (b.dataset.retry != null) { loading = null; open(); }
  });
  async function open() {
    if (!panel.hidden && built) return;
    docked = phone();
    if (docked) {
      const k = keyboard();
      if (document.activeElement === input && k > 150) { kbd = k; store(KBD, String(k)); }
      if (document.activeElement === input) input.blur();   // the panel takes the keyboard's place
    }
    panel.classList.toggle('emoji-dock', docked); form?.classList.toggle('emoji-docked', docked);
    panel.hidden = false; setButton(true);
    if (!data) {
      if (!loading) panel.replaceChildren(el('p', 'emoji-empty', 'Загрузка…'));
      if (docked) panel.style.height = `${Math.min(Math.max(kbd || Math.round((window.innerHeight || 800) * 0.4), 260), Math.round((window.innerHeight || 800) * 0.55))}px`;
      loading ||= fetch('/emoji-data.json?v=1').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
      try { data = await loading; } catch {
        loading = null; const retry = el('button', 'emoji-retry', 'Повторить'); retry.type = 'button'; retry.dataset.retry = '';
        panel.replaceChildren(el('p', 'emoji-empty', 'Эмодзи не загрузились'), retry); return;
      }
      if (panel.hidden) return;   // closed while loading
    }
    if (!built) build(); else renderRecent();
    if (search.value) { search.value = ''; render(''); }
    tones.classList.remove('open'); panel.classList.remove('emoji-searching');
    body.scrollTop = 0; fit(); markTab();
  }
  function close(focus) {
    if (panel.hidden) return;
    panel.hidden = true; const wasDocked = docked; docked = false; setButton(false);
    panel.classList.remove('emoji-dock', 'emoji-searching'); form?.classList.remove('emoji-docked'); panel.style.height = '';
    if (focus && (desktop() || wasDocked)) input.focus({ preventScroll: true });   // ⌨️ on a phone brings the keyboard back
  }
  button.addEventListener('click', () => (panel.hidden ? open() : close(true)));
  input.addEventListener('focus', () => { if (docked) close(false); });   // phone: the keyboard replaces the panel
  // Desktop popup closes on a tap outside; the docked phone panel covers nothing, so it stays while the chat scrolls.
  document.addEventListener('pointerdown', event => { if (!panel.hidden && !docked && !panel.contains(event.target) && !button.contains(event.target) && event.target !== input) close(false); }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) { event.stopPropagation(); event.preventDefault(); close(true); } }, true);
  form?.addEventListener('submit', () => { if (!docked) close(false); });
  window.addEventListener('resize', () => { if (!panel.hidden) fit(); });
  window.noaEmoji = { open, close, insert };

})();
