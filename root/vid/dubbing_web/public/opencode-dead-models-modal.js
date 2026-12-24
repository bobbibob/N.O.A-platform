// #59: если модель текущей сессии значится «мёртвой» в status/opencode-dead-models.json,
// показать диалог «Модель недоступна — выберите другую» со ссылкой на уже существующий
// выбор модели в чате (#chat-model-form / modelSelect, см. chat.js), а не отдельный UI выбора.
(() => {
  const POLL_MS = 60000;
  let dialog, shownForSession = null;

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'dead-model-dialog';
    dialog.innerHTML = `
      <form method="dialog">
        <p class="dead-model-text"></p>
        <menu>
          <button type="button" class="dead-model-pick" value="pick">Выбрать модель</button>
          <button value="close">Закрыть</button>
        </menu>
      </form>`;
    dialog.querySelector('.dead-model-pick').addEventListener('click', () => {
      dialog.close();
      document.querySelector('#chat-model-form')?.scrollIntoView({ block: 'center' });
      document.querySelector('#chat-model-search')?.focus();
    });
    document.body.appendChild(dialog);
    return dialog;
  }

  async function check() {
    const sessionId = typeof window.noaActiveSession === 'function' ? window.noaActiveSession() : null;
    if (!sessionId || sessionId === shownForSession) return;
    if (sessionId.startsWith('ses_agent_main_')) return; // Claude Code-агенты: модель opencode к ним не относится
    try {
      const res = await fetch('/api/opencode-dead-models');
      if (!res.ok) return;
      const data = await res.json();
      const dead = Array.isArray(data?.dead) ? data.dead.find(d => d.session === sessionId) : null;
      if (!dead) return;
      const key = `deadModelSeen:${sessionId}:${dead.model}`;
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, '1');
      shownForSession = sessionId;
      const d = ensureDialog();
      d.querySelector('.dead-model-text').textContent =
        `Модель «${dead.model}» сейчас недоступна у провайдера. Выберите другую модель для этого чата.`;
      if (!d.open) d.showModal();
    } catch {}
  }

  check();
  setInterval(check, POLL_MS);
})();
