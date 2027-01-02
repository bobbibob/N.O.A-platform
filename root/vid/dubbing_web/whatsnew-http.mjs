// HTTP-слой «Что нового» (Техник, 18.10.2026; обязательное демо — разработчик, 20.10.2026).
// Подключается одной строкой в server.mjs, как chat-export.
// GET /whatsnew.js (скрипт клиента, CSP-совместимо), GET /api/whats-new?client=<id>, POST /api/whats-new/seen {client,id}.
//
// Два вида показа:
//   • обычная заметка — как раньше: заголовок, текст, крестик;
//   • ПРЕЗЕНТАЦИЯ (steps[] + mandatory) — по решению владельца 19.10: без кнопок «закрыть/пропустить»,
//     проигрывается полностью до конца, отметка «пройдено» — один раз на сеть (серверная, ключ клиента не учитывается).
const CLIENT_JS = String.raw`(() => {
  if (window.__noaWhatsNew) return; window.__noaWhatsNew = true;
  const cid = (() => { try { let v = localStorage.getItem('noa_client'); if (!v) { v = crypto.randomUUID(); localStorage.setItem('noa_client', v); } return v; } catch { return 'anon'; } })();
  let asked = false, shown = false;
  function seen(d) { fetch('/api/whats-new/seen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client: cid, id: d.id }) }).catch(() => {}); }
  function close(d, root) { root.remove(); shown = false; seen(d); }
  const mk = (tag, css, text, parent) => { const e = document.createElement(tag); e.style.cssText = css; if (text != null) e.textContent = text; if (parent) parent.appendChild(e); return e; };

  // Презентация: шаги один за другим, выйти нельзя — только «Далее» до конца.
  function present(d) {
    if (shown) return; shown = true;
    if (d.html) {
      // Вариант Б (решение координатора): самодостаточный html целиком в iframe, музыка и анимация сохраняются.
      // Выход — только сообщение whatsnew-done из самого файла: крестика, Escape и клика по фону нет.
      const root = document.createElement('div');
      root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
      root.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#000';
      const fr = document.createElement('iframe');
      fr.src = d.html; fr.allow = 'autoplay'; fr.style.cssText = 'width:100%;height:100%;border:0';
      root.appendChild(fr);
      const onMsg = ev => { if (ev.source === fr.contentWindow && ev.data && ev.data.type === 'whatsnew-done') { window.removeEventListener('message', onMsg); shown = false; close(d, root); } };
      window.addEventListener('message', onMsg);
      document.body.appendChild(root);
      return;
    }
    const steps = (d.steps || []).filter(s => s && (s.title || s.text || s.image));
    if (!steps.length) { show(d); return; }
    const root = document.createElement('div');
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.78);padding:16px';
    const card = mk('div', 'position:relative;max-width:760px;width:100%;max-height:92dvh;overflow:auto;background:#14161b;color:#eef0f3;border:1px solid #3a3f4b;border-radius:16px;padding:26px 26px 20px;box-shadow:0 12px 48px rgba(0,0,0,.6);font:15px/1.5 system-ui,sans-serif', null, root);
    const stage = mk('div', '', null, card);
    const bar = mk('div', 'display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:18px', null, card);
    const count = mk('span', 'font-size:12px;color:#8fa', '', bar);
    const next = mk('button', 'padding:9px 18px;border:0;border-radius:10px;background:#2a7;color:#fff;font:600 14px system-ui,sans-serif;cursor:pointer', 'Далее', bar);
    next.type = 'button';
    let i = 0;
    function draw() {
      stage.replaceChildren();
      const s = steps[i];
      if (s.image) { const img = mk('img', 'display:block;width:100%;height:auto;max-height:52dvh;object-fit:contain;border-radius:12px;border:1px solid #3a3f4b;margin-bottom:14px;background:#0f1114', null, stage); img.src = s.image; img.alt = s.title || ''; }
      if (s.title) mk('div', 'font-size:20px;font-weight:600;margin-bottom:8px', s.title, stage);
      if (s.text) mk('div', '', s.text, stage);
      count.textContent = 'Шаг ' + (i + 1) + ' из ' + steps.length;
      next.textContent = i + 1 >= steps.length ? 'Готово' : 'Далее';
    }
    next.addEventListener('click', () => { if (i + 1 >= steps.length) { shown = false; close(d, root); } else { i++; draw(); } });
    // Ни Escape, ни клик по фону не закрывают презентацию: она проигрывается до конца.
    draw();
    document.body.appendChild(root);
  }

  function show(d) {
    if (shown) return; shown = true;
    const root = document.createElement('div');
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px';
    const card = mk('div', 'position:relative;max-width:420px;width:100%;background:#14161b;color:#eef0f3;border:1px solid #3a3f4b;border-radius:16px;padding:22px 22px 18px;box-shadow:0 12px 48px rgba(0,0,0,.6);font:15px/1.45 system-ui,sans-serif', null, root);
    const btn = mk('button', 'position:absolute;top:8px;right:10px;width:36px;height:36px;border:0;background:transparent;color:#aab;font-size:26px;line-height:1;cursor:pointer', '\u00d7', card);
    btn.type = 'button'; btn.setAttribute('aria-label', 'Закрыть');
    mk('div', 'font-size:12px;letter-spacing:.08em;color:#8fa;text-transform:uppercase;margin-bottom:6px', 'Новое · v' + d.version, card);
    mk('div', 'font-size:19px;font-weight:600;margin-bottom:8px;padding-right:28px', d.title, card);
    mk('div', '', d.text, card);
    if ((d.steps || []).length) { const ol = mk('ol', 'padding-left:20px;margin:10px 0 0', null, card); d.steps.forEach(t => mk('li', 'margin:6px 0', typeof t === 'string' ? t : (t.title || t.text || ''), ol)); }
    const done = () => { document.removeEventListener('keydown', onKey); close(d, root); };
    const onKey = e => { if (e.key === 'Escape') done(); };
    btn.addEventListener('click', done);
    root.addEventListener('click', e => { if (e.target === root) done(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(root);
  }

  async function ask() {
    if (asked) return; asked = true;
    try {
      const r = await fetch('/api/whats-new?client=' + encodeURIComponent(cid));
      const j = await r.json();
      if (!j || !j.demo) return;
      if (j.demo.html || j.demo.mandatory || (Array.isArray(j.demo.steps) && j.demo.steps.some(s => s && typeof s === 'object'))) present(j.demo);
      else show(j.demo);
    } catch {}
  }
  const orig = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try { const u = typeof input === 'string' ? input : input.url; if ((init && init.method || 'GET').toUpperCase() === 'POST' && /\/api\/chat\/messages(\?|$)/.test(u)) ask(); } catch {}
    return orig(input, init);
  };
  // Автопоказ при первом визите (решение владельца #1052): не ждать отправки сообщения в чат.
  if (document.readyState !== 'loading') ask(); else document.addEventListener('DOMContentLoaded', ask);
})();`;

export async function handleWhatsNew(updater, { req, res, pathname, url, body }) {
  const json = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); return true; };
  if (pathname === '/whatsnew.js' && req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(CLIENT_JS); return true; }
  if (pathname === '/api/whats-new' && req.method === 'GET') {
    const client = (url?.searchParams?.get('client') || '').slice(0, 64);
    return json(200, { version: updater.version(), demo: client ? updater.nextDemo() : null });
  }
  if (pathname === '/api/whats-new/seen' && req.method === 'POST') {
    const b = await body();
    if (typeof b?.client !== 'string' || typeof b?.id !== 'string' || !b.client || b.client.length > 64) return json(400, { error: 'client,id' });
    updater.markSeen(b.client, b.id);
    return json(200, { ok: true });
  }
  return false;
}
export const CLIENT_SCRIPT = CLIENT_JS;
