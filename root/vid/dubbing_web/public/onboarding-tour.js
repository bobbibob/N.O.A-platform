(() => {
  'use strict';

  const STORAGE_KEY = 'noa-onboarding-tour-v1';

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    return !el.hidden;
  }

  async function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function ensureDrawerView(view) {
    const drawer = document.querySelector('#chat-drawer');
    if (drawer && drawer.hidden) {
      document.querySelector('#noa-block')?.click();
      await wait(120);
    }
    if (view) {
      const tab = document.querySelector(`.chat-drawer-tabs button[data-view="${view}"]`);
      if (tab && tab.getAttribute('aria-selected') !== 'true') {
        tab.click();
        await wait(80);
      }
    }
  }

  async function closeDrawer() {
    const drawer = document.querySelector('#chat-drawer');
    if (drawer && !drawer.hidden) {
      document.querySelector('#chat-drawer-close')?.click();
      await wait(80);
    }
  }

  async function ensureChatOpen() {
    document.querySelector('#chat-menu')?.click();
    await wait(80);
  }

  const steps = [
    {
      key: 'tabs',
      title: 'Вкладки чатов и агентов',
      text: 'Здесь переключаются открытые чаты — твой с главным агентом и другими агентами.',
      target: () => document.querySelector('#chat-top-tabs'),
      before: async () => {},
    },
    {
      key: 'appearance',
      title: 'Темы оформления',
      text: 'В разделе «Студия» боковой панели можно выбрать тему и цвета интерфейса.',
      target: () => document.querySelector('#appearance-settings'),
      before: async () => { await ensureDrawerView('studio'); },
    },
    {
      key: 'push',
      title: 'Уведомления',
      text: 'Включи push-уведомления, чтобы не пропустить важные сообщения от агентов.',
      target: () => document.querySelector('#push-enable'),
      before: async () => { await closeDrawer(); },
    },
    {
      key: 'pinned',
      title: 'Закреплённые задания',
      text: 'Активные задания закрепляются здесь — с прогрессом выполнения.',
      target: () => document.querySelector('#noa-bn'),
      before: async () => {},
    },
    {
      key: 'providers',
      title: 'Провайдеры и модели',
      text: 'Служебный раздел: подключение провайдеров ИИ и просмотр лимитов.',
      target: () => document.querySelector('#chat-view-providers'),
      before: async () => { await ensureDrawerView('providers'); },
    },
    {
      key: 'profile',
      title: 'Профиль агента',
      text: 'Заголовок чата: имя, иконка и статус текущего агента.',
      target: () => document.querySelector('.chat-header'),
      before: async () => { await closeDrawer(); await ensureChatOpen(); },
    },
    {
      key: 'search',
      title: 'Поиск агента',
      text: 'Быстрый поиск по имени среди всех агентов в разделе «Агенты».',
      target: () => document.querySelector('#chat-agent-search'),
      before: async () => { await ensureDrawerView('agents'); },
    },
  ];

  let overlay, box, tooltip, titleEl, textEl, counterEl, skipBtn, dismissBtn, nextBtn;
  let activeIndex = -1;

  function buildUi() {
    overlay = document.createElement('div');
    overlay.id = 'onboarding-tour-overlay';
    overlay.hidden = true;

    box = document.createElement('div');
    box.id = 'onboarding-tour-box';
    overlay.appendChild(box);

    tooltip = document.createElement('div');
    tooltip.id = 'onboarding-tour-tooltip';
    tooltip.setAttribute('role', 'dialog');
    tooltip.setAttribute('aria-live', 'polite');

    titleEl = document.createElement('h3');
    textEl = document.createElement('p');
    counterEl = document.createElement('span');
    counterEl.className = 'onboarding-tour-counter';

    const controls = document.createElement('div');
    controls.className = 'onboarding-tour-controls';

    dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'onboarding-tour-dismiss';
    dismissBtn.textContent = 'Не показывать больше';

    skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'onboarding-tour-skip';
    skipBtn.textContent = 'Пропустить';
    skipBtn.setAttribute('aria-label', 'Пропустить обзор');

    nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'onboarding-tour-next primary';
    nextBtn.textContent = 'Далее';

    controls.append(dismissBtn, skipBtn, nextBtn);
    tooltip.append(counterEl, titleEl, textEl, controls);
    overlay.appendChild(tooltip);
    document.body.appendChild(overlay);

    skipBtn.addEventListener('click', () => finish('skipped'));
    dismissBtn.addEventListener('click', () => finish('dismissed'));
    nextBtn.addEventListener('click', () => advance());
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') finish('skipped');
    });
  }

  function positionFor(el) {
    const rect = el.getBoundingClientRect();
    const pad = 8;
    box.style.top = `${rect.top - pad}px`;
    box.style.left = `${rect.left - pad}px`;
    box.style.width = `${rect.width + pad * 2}px`;
    box.style.height = `${rect.height + pad * 2}px`;

    const tooltipTop = rect.bottom + 16;
    const fitsBelow = tooltipTop + 160 < window.innerHeight;
    if (fitsBelow) {
      tooltip.style.top = `${tooltipTop}px`;
    } else {
      tooltip.style.top = `${Math.max(16, rect.top - 176)}px`;
    }
    const left = Math.min(Math.max(16, rect.left), window.innerWidth - 340);
    tooltip.style.left = `${left}px`;
  }

  async function showStep(index) {
    const step = steps[index];
    if (!step) return finish('completed');

    await step.before();
    await wait(60);

    const target = step.target();
    if (!target || !isVisible(target)) {
      return showStep(index + 1);
    }

    activeIndex = index;
    titleEl.textContent = step.title;
    textEl.textContent = step.text;
    counterEl.textContent = `${index + 1} / ${steps.length}`;
    nextBtn.textContent = index === steps.length - 1 ? 'Готово' : 'Далее';
    overlay.hidden = false;
    positionFor(target);
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function advance() {
    showStep(activeIndex + 1);
  }

  function finish(reason) {
    overlay.hidden = true;
    localStorage.setItem(STORAGE_KEY, reason);
    markSeen();
  }

  function start() {
    if (!overlay) buildUi();
    activeIndex = -1;
    showStep(0);
  }

  // Источник истины — сервер: один показ на сеть, с любого устройства/браузера/PWA.
  const markSeen = () => fetch('/api/onboarding/seen', { method: 'POST', cache: 'no-store' }).catch(() => {});
  let requested = false;
  document.addEventListener('noa-auth', event => {
    if (!event.detail || event.detail.authenticated !== true) return;
    if (requested) return;
    requested = true;
    if (localStorage.getItem(STORAGE_KEY)) { markSeen(); return; }
    fetch('/api/onboarding/status', { cache: 'no-store', signal: AbortSignal.timeout(8000) })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!data || data.seen !== false) return; // сервер недоступен или уже показывали — не показываем
        try { localStorage.setItem(STORAGE_KEY, 'started'); } catch (_) {}
        markSeen(); // отметка сразу при старте: обновление посреди тура его не повторит
        return wait(400).then(start);
      })
      .catch(() => {});
  });
})();
