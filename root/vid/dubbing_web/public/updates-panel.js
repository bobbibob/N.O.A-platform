/* Встроенный модуль «Обновление»: версия сети, дата обновления, статус канала, проверка, что нового. Только чтение. */
(() => {
  'use strict';
  try {
    const host = document.querySelector('#chat-view-agents section');
    if (!host || document.querySelector('.noa-upd-open')) return;
    const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    const fmt = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: globalThis.NOA_TZ }) : '—'; };
    const STATUS = { ok: ['Канал открыт', '#2c8a4b'], hold: ['HOLD — обновления приостановлены', '#b5651d'], 'pending-restart': ['Ждёт перезапуска', '#b59a1d'], unknown: ['Канал недоступен', '#8a2c2c'] };
    const dlg = document.createElement('dialog'); dlg.className = 'noa-upd-dialog'; dlg.setAttribute('aria-label', 'Обновление');
    dlg.style.cssText = 'max-width:min(560px,94vw);width:100%;border:1px solid #8886;border-radius:14px;padding:14px;background:var(--panel,#1c1f26);color:var(--text,#e8e8e8)';
    const head = el('div'); head.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:10px';
    const title = el('b', '', 'Обновление'); title.style.flex = '1';
    const close = el('button', '', 'Закрыть'); close.type = 'button'; close.addEventListener('click', () => dlg.close());
    head.append(title, close);
    const body = el('div'), res = el('p', '', ''); res.setAttribute('role', 'status');
    const chk = el('button', '', 'Проверить обновление'); chk.type = 'button';
    const open = el('button', 'noa-upd-open', '🔄 Обновление'); open.type = 'button';
    dlg.append(head, body, chk, res); host.append(open); document.body.append(dlg);
    const row = (k, v, color) => { const r = el('p', '', ''); r.style.margin = '4px 0'; const b = el('b', '', k + ': '); const s = el('span', '', v); if (color) s.style.color = color; r.append(b, s); return r; };
    async function get(u, o) { const r = await fetch(u, { credentials: 'same-origin', headers: { accept: 'application/json' }, ...o }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
    async function load() {
      body.replaceChildren(el('p', '', 'Загрузка…'));
      try {
        const i = await get('/api/updates/info'); const st = STATUS[i.status] || STATUS.unknown;
        const nodes = [row('Версия этой сети', i.version || '—'), row('Последнее обновление', fmt(i.lastUpdateAt)), row('Последняя проверка', fmt(i.lastCheckAt)), row('Статус канала', st[0], st[1])];
        if (i.channel?.latest) nodes.push(row('В канале', i.channel.latest + (i.available ? ' — доступно обновление' : '')));
        nodes.push(el('h4', '', 'Что нового'));
        if (!i.whatsNew?.length) nodes.push(el('p', '', 'Пока нет записей.'));
        for (const w of i.whatsNew || []) { const d = el('div'); d.style.cssText = 'margin:6px 0;padding:6px 8px;border:1px solid #8884;border-radius:8px'; d.append(el('b', '', (w.version ? w.version + ' · ' : '') + (w.title || '')), el('div', '', w.text || ''), el('small', '', fmt(w.at))); nodes.push(d); }
        body.replaceChildren(...nodes);
      } catch (e) { body.replaceChildren(el('p', '', 'Не удалось получить данные: ' + e.message)); }
    }
    chk.addEventListener('click', async () => {
      chk.disabled = true; res.textContent = 'Проверяю…';
      try { const r = await get('/api/updates/check', { method: 'POST' });
        res.textContent = r.result === 'available' ? 'Есть обновление' + (r.latest ? ' ' + r.latest : '') : r.result === 'none' ? 'Обновлений нет' : 'Ошибка: ' + (r.error || 'неизвестно');
        await load(); } catch (e) { res.textContent = 'Ошибка: ' + e.message; } finally { chk.disabled = false; }
    });
    open.addEventListener('click', () => { res.textContent = ''; dlg.showModal(); load(); });
  } catch {}
})();
