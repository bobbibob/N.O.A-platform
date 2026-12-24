(() => {
  const dialog = document.querySelector('#terminal-dialog');
  const session = document.querySelector('#terminal-session');
  const output = document.querySelector('#terminal-output');
  const input = document.querySelector('#terminal-input');
  const label = document.querySelector('#terminal-input-label');
  const status = document.querySelector('#terminal-status');
  const tabsNode = document.querySelector('#terminal-tabs');
  const add = document.querySelector('#terminal-add');
  let token = '', busy = false, poller = null, tabs = [], active = 'opencode';
  const request = async (action, value = {}) => {
    const response = await fetch(`/api/terminal/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(value), cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Терминал недоступен.');
    return data;
  };
  function saveActive() { try { localStorage.setItem('noa-terminal-active-v1', active); } catch {} }
  function renderTabs() {
    tabsNode.replaceChildren(...tabs.map(tab => {
      const item = document.createElement('span'); item.className = 'terminal-tab';
      const select = document.createElement('button'); select.type = 'button'; select.textContent = tab.title; select.className = 'terminal-tab-select';
      select.setAttribute('aria-selected', String(tab.id === active));
      select.addEventListener('click', () => { active = tab.id; saveActive(); renderTabs(); updateLabel(); void refresh(); });
      item.append(select);
      if (tab.closable) {
        const close = document.createElement('button'); close.type = 'button'; close.className = 'terminal-tab-close'; close.textContent = '×'; close.setAttribute('aria-label', `Закрыть ${tab.title}`);
        close.addEventListener('click', () => closeTab(tab.id)); item.append(close);
      }
      return item;
    }));
  }
  function updateLabel() { label.textContent = `Ввод в ${tabs.find(tab => tab.id === active)?.title || 'терминал'}`; }
  async function loadTabs(nextTabs) {
    tabs = nextTabs || (await request('tabs')).tabs;
    if (!tabs.some(tab => tab.id === active)) active = 'opencode';
    renderTabs(); updateLabel(); saveActive();
  }
  async function refresh() {
    if (!token || !tabs.some(tab => tab.id === active)) return;
    const selected = active;
    try {
      const result = await request('screen', { terminal_id: selected });
      if (selected === active) { output.textContent = result.screen; output.scrollTop = output.scrollHeight; }
    } catch (error) { status.textContent = error.message; if (/доступ|Откройте/.test(error.message)) lock(); }
  }
  const lock = () => { if (poller) { clearInterval(poller); poller = null; } if (token) void request('lock').catch(() => {}); token = ''; session.hidden = true; input.value = ''; };
  async function openTerminal() {
    dialog.showModal(); status.textContent = 'Подключаю терминалы…';
    try {
      try { active = localStorage.getItem('noa-terminal-active-v1') || 'opencode'; } catch { active = 'opencode'; }
      const result = await request('unlock'); token = result.token; session.hidden = false;
      await loadTabs(); status.textContent = 'Интерактивные терминалы подключены.'; await refresh(); poller = setInterval(refresh, 2000); input.focus();
    } catch (error) { status.textContent = error.message; }
  }
  async function closeTab(id) {
    if (busy || id === 'opencode') return;
    busy = true; status.textContent = 'Закрываю вкладку…';
    try { const result = await request('close', { terminal_id: id }); if (active === id) active = 'opencode'; await loadTabs(result.tabs); await refresh(); status.textContent = 'Терминальная вкладка закрыта.'; }
    catch (error) { status.textContent = error.message; }
    finally { busy = false; }
  }
  add.addEventListener('click', async () => {
    if (busy || !token) return; busy = true; add.disabled = true; status.textContent = 'Создаю persistent терминал…';
    try { const result = await request('create'); active = result.tab.id; await loadTabs(result.tabs); await refresh(); status.textContent = 'Новая интерактивная вкладка открыта.'; input.focus(); }
    catch (error) { status.textContent = error.message; }
    finally { busy = false; add.disabled = false; }
  });
  document.querySelector('#terminal-open').addEventListener('click', openTerminal);
  document.querySelector('#terminal-close').addEventListener('click', () => { lock(); dialog.close(); });
  dialog.addEventListener('close', lock);
  document.querySelector('#terminal-lock').addEventListener('click', () => { lock(); status.textContent = 'Доступ закрыт; терминальные процессы продолжают работать.'; });
  document.querySelector('#terminal-command').addEventListener('submit', async event => {
    event.preventDefault(); if (busy || !token) return;
    const text = input.value, selected = active; busy = true;
    const button = document.querySelector('#terminal-command button'); button.disabled = true;
    try { await request('input', { terminal_id: selected, text }); input.value = ''; await refresh(); status.textContent = `Ввод отправлен: ${tabs.find(tab => tab.id === selected)?.title || 'терминал'}.`; }
    catch (error) { status.textContent = error.message; if (/доступ|Откройте/.test(error.message)) lock(); }
    finally { busy = false; button.disabled = false; input.focus(); }
  });
})();
