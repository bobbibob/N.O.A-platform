(() => {
  const backdrop = document.querySelector('#side-backdrop');
  function toggle(selector, show) {
    const drawer = document.querySelector(selector);
    const willShow = show ?? drawer.hidden;
    document.querySelectorAll('.side-drawer').forEach(item => { item.hidden = true; });
    drawer.hidden = !willShow;
    backdrop.hidden = !willShow;
    if (willShow) {
      drawer.querySelector('.side-drawer-heading button').focus();
      if (selector === '#vps-drawer') document.dispatchEvent(new CustomEvent('noa-vps-open'));
      else if (selector === '#tasks-drawer') document.dispatchEvent(new CustomEvent('noa-tasks-open'));
      else if (selector === '#links-drawer') document.dispatchEvent(new CustomEvent('noa-links-open'));
    } else {
      const btn = selector === '#vps-drawer' ? '#vps-open' : selector === '#links-drawer' ? '#links-open' : '#tasks-open';
      document.querySelector(btn).focus();
    }
  }
  document.querySelector('#vps-open').addEventListener('click', () => toggle('#vps-drawer'));
  document.querySelector('#tasks-open').addEventListener('click', () => toggle('#tasks-drawer'));
  document.querySelector('#links-open').addEventListener('click', () => toggle('#links-drawer'));
  document.querySelector('#links-close').addEventListener('click', () => toggle('#links-drawer', false));
  document.querySelector('#agents-open').addEventListener('click', () => { if (window.noaOpenDrawer) window.noaOpenDrawer('agents'); });
  // Top bar ☰ and drawer shortcuts (owner, 6 Oct 2026: top bar keeps only координатор, CPU, Задачи, Ссылки, уведомления).
  document.querySelector('#topbar-menu')?.addEventListener('click', () => { if (window.noaOpenDrawer) window.noaOpenDrawer('studio'); });
  // Brand/logo home link: use #platform-logo-home (current DOM), fallback gracefully
  document.querySelector('#platform-logo-home')?.addEventListener('click', event => { event.preventDefault(); if (window.noaOpenDrawer) window.noaOpenDrawer('agents'); });
  document.querySelector('#vps-close').addEventListener('click', () => toggle('#vps-drawer', false));
  document.querySelector('#tasks-close').addEventListener('click', () => toggle('#tasks-drawer', false));
  backdrop.addEventListener('click', () => toggle('.side-drawer:not([hidden])', false));
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || backdrop.hidden) return;
    const open = document.querySelector('.side-drawer:not([hidden])');
    if (open) toggle('#' + open.id, false);
  });
})();

// AI limits: Claude/OpenAI usage only (providers panel removed per the owner's decision 12.10).
(() => {
  const box = document.querySelector('#ai-limits');
  if (!box) return;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const when = iso => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString('ru-RU', { timeZone: globalThis.NOA_TZ }) : '—';
  const part = (label, value) => value?.percent == null ? '' : `<span>${label}: ${escape(value.percent)}% <small>сброс ${when(value.resets_at)}</small></span>`;
  let loading = false;
  async function refresh(force = false) {
    if (loading) return;
    loading = true;
    try {
      const response = await fetch(force ? '/api/ai-limits/refresh' : '/api/ai-limits', force ? { method: 'POST' } : {});
      if (!response.ok) throw new Error('limits unavailable');
      const ai = await response.json();
      const accounts = Array.isArray(ai.openai) ? ai.openai : [];
      box.innerHTML = `<div class="ai-main">${ai.claude ? `<b class="claude">Claude: ${part('5 часов', ai.claude.five_hour)} ${part('неделя', ai.claude.seven_day)}</b>` : '<span>Claude: нет данных</span>'}${accounts.map(a => `<b class="openai">${a.name === 'OpenAI' ? 'OpenAI' : `OpenAI · ${escape(a.name)}`}: ${escape(a.status)} ${part('5 часов', a.five_hour)} ${part('неделя', a.seven_day)}</b>`).join('')}</div>`;
      box.hidden = false;
    } catch {
      if (box.hidden) { box.textContent = 'Лимиты ИИ: нет данных'; box.hidden = false; }
    } finally { loading = false; }
  }
  refresh();
  setInterval(() => refresh(), 120_000);
})();
