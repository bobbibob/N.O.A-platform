(() => {
  const $ = id => document.getElementById(id), box = $('box'), dlg = $('dlg');
  const id = new URLSearchParams(location.search).get('id') || '';
  const say = (t, cls = '') => { box.replaceChildren(el('p', { id: 'msg', role: 'status', className: cls, textContent: t })); };
  const api = async (url, opt = {}) => { const r = await fetch(url, opt); let j = {}; try { j = await r.json(); } catch {} if (!r.ok) throw new Error(j.error || ('Ошибка ' + r.status)); return j; };
  const json = (method, data) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data ?? {}) });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); kids.forEach(k => e.append(k)); return e; };
  const ask = (build, okText = 'Готово') => new Promise(res => { const b = $('dbody'); b.replaceChildren(); const get = build(b); $('dok').textContent = okText; $('dok').onclick = () => { dlg.close(); res(get ? get() : true); }; $('dno').onclick = () => { dlg.close(); res(null); }; dlg.showModal(); });
  const btn = (text, fn, cls = '') => el('button', { type: 'button', textContent: text, className: cls, onclick: fn });
  const hasSet = m => !m.builtin && m.settings && typeof m.settings === 'object' && Object.keys(m.settings).length > 0;
  const setBtn = m => { const b = btn('Настроить', () => guard(() => settings(m)), 'alt'); if (!hasSet(m)) { b.disabled = true; b.title = 'Нет настроек'; b.setAttribute('aria-disabled', 'true'); b.style.opacity = '.45'; b.style.cursor = 'not-allowed'; } return b; };
  // Сообщение рядом с карточкой: say() тут затирает box целиком, а нам карточку сохранить.
  const note = (t, cls = 'err') => {
    let p = box.querySelector('.note');
    if (!p) {
      p = el('p', { className: 'note' });
      const hero = box.querySelector('.vhero');
      if (hero) hero.append(p); else box.append(p);
    }
    p.className = 'note ' + cls;
    p.textContent = t;
  };
  // Экспорт модуля (финальный контракт владельца 21.10): одноразовость = только блок ПОВТОРНОГО export
  // на источнике, если one-time был включён. Выданный .age автономен и не «сгорает» при install.
  // Политика выбирается здесь: «Одноразовый» не отмечен → reusable, отмечен → one-time.
  // Повтор one-time → 409: показываем поле error как текст, сырой JSON не открываем, карточку перерисовываем.
  async function exportModule(m, once) {
    const policy = once ? 'one-time' : 'reusable';
    let r;
    try { r = await fetch(`/api/modules/${encodeURIComponent(m.id)}/export?policy=${policy}`, { credentials: 'same-origin' }); }
    catch (e) { note('Ошибка: ' + e.message, 'err'); return; }
    if (r.status === 409) {
      let j = {}; try { j = await r.json(); } catch {}
      await render();
      note(j.error || 'Экспорт уже был выполнен как одноразовый', 'err');
      return;
    }
    if (!r.ok) {
      let j = {}; try { j = await r.json(); } catch {}
      note(j.error || ('Ошибка ' + r.status), 'err');
      return;
    }
    const blob = await r.blob(), url = URL.createObjectURL(blob), a = el('a', { href: url, download: `${m.id}.age` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
    await render();
    note('Файл сохранён', 'ok');
  }
  // Режим выдачи по контракту: one-time → «одноразовая», reusable → «повторяемая».
  function policyLabel(p) { return p === 'one-time' ? 'одноразовая' : 'повторяемая'; }
  // Режим доставки (криптографический профиль контейнера) по контракту: universal — ставится в любую
  // доверенную сеть, содержимое не скрыто; target-bound — зашифровано под цель, встаёт только там.
  // Обычно reusable→universal, one-time→target-bound, но чувствительный модуль может быть принудительно
  // target-bound даже при reusable-выдаче — поэтому профиль всегда берётся от сервера.
  function deliveryLabel(d) { return d === 'target-bound' ? 'T · привязан к цели (только эта цель)' : 'U · универсальный (любая доверенная сеть)'; }
  // Время последней выдачи (export.exportedAt) — unix-ms либо null.
  function issuedLabel(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts));
    return Number.isFinite(d.getTime()) ? 'последняя выдача: ' + d.toLocaleString('ru-RU', { timeZone: globalThis.NOA_TZ }) : '';
  }
  function exportControl(m) {
    const e = m.export || {};
    if (e.status === 'exported') return el('span', { className: 'tag', textContent: 'Передан (одноразовый экспорт)' });
    if (m.canExport === false) return '';
    // Всегда через exportModule (fetch + blob): переход по ссылке отдал бы пользователю сырой JSON при 409.
    const onceBox = el('input', { type: 'checkbox', title: 'Одноразовый экспорт: повторно выдать этот модуль будет нельзя' });
    const exportBtn = btn('⬇ Экспорт', () => guard(() => exportModule(m, onceBox.checked)), 'alt');
    const label = el('label', { className: 'export-policy' }, onceBox, ' Одноразовый');
    // Подпись режима: показывает, что выдаст текущий выбор (по умолчанию — режим сервера).
    const modeText = (policy, delivery) => 'выдача: ' + policyLabel(policy) + ' · доставка: ' + deliveryLabel(delivery);
    const mode = el('span', { className: 'export-mode', textContent: modeText(e.policy || 'reusable', e.deliveryMode) });
    const issued = el('span', { className: 'export-issued', textContent: issuedLabel(e.exportedAt) });
    onceBox.addEventListener('change', () => {
      // one-time → target-bound; reusable → профиль сервера (обычно universal, у чувствительных модулей target-bound).
      const policy = onceBox.checked ? 'one-time' : (e.policy || 'reusable');
      mode.textContent = modeText(policy, onceBox.checked ? 'target-bound' : (e.deliveryMode || 'universal'));
    });
    return el('span', { className: 'export-wrap' }, exportBtn, label, mode, issued);
  }
  async function guard(fn) { try { await fn(); } catch (e) { const p = box.querySelector('.err'); if (p) p.textContent = e.message; else box.append(el('p', { className: 'err', textContent: e.message })); } }

  async function perms(m) {
    const p = m.permissions || [];
    await ask(b => { b.append(el('h3', { textContent: 'Права: ' + m.name }), el('p', { textContent: 'Информация о правах модуля.' }), p.length ? el('ul', { className: 'perms' }, ...p.map(x => el('li', { textContent: x }))) : el('p', { textContent: 'Не заявлено.' })); }, 'Закрыть');
  }
  async function settings(m) {
    const schema = !m.builtin && m.settings && typeof m.settings === 'object' ? m.settings : {}, keys = Object.keys(schema), cur = m.values || m.settings_values || {};
    if (!keys.length) return void (await ask(b => b.append(el('h3', { textContent: m.name }), el('p', { textContent: 'У модуля нет настроек.' })), 'Закрыть'));
    const inputs = {};
    const r = await ask(b => { b.append(el('h3', { textContent: 'Настройки: ' + m.name })); for (const k of keys) { const d = schema[k] || {}, v = cur[k] ?? d.default ?? '';
      const i = el('input', { type: d.type === 'boolean' ? 'checkbox' : d.type === 'number' ? 'number' : 'text' }); if (d.type === 'boolean') i.checked = !!v; else i.value = v; inputs[k] = i;
      b.append(el('label', { textContent: d.label || k }), i); } return () => Object.fromEntries(keys.map(k => [k, inputs[k].type === 'checkbox' ? inputs[k].checked : inputs[k].type === 'number' ? Number(inputs[k].value) : inputs[k].value])); }, 'Сохранить');
    if (r) { await api(`/api/modules/${m.id}/settings`, json('PUT', { values: r })); await render(); }
  }
  async function remove(m) {
    const ok = await ask(b => b.append(el('h3', { textContent: 'Удалить «' + m.name + '»?' }), el('p', { textContent: 'Перед удалением будет сделана резервная копия.' })), 'Удалить');
    if (!ok) return;
    await api(`/api/modules/${m.id}`, { method: 'DELETE' });
    try { new BroadcastChannel('noa-modules').postMessage({ id: m.id, enabled: false }); } catch {}
    location.href = '/modules/';
  }
  async function toggle(m) {
    await api(`/api/modules/${m.id}/${m.enabled ? 'disable' : 'enable'}`, json('POST'));
    try { new BroadcastChannel('noa-modules').postMessage({ id: m.id, enabled: !m.enabled }); } catch {}
    await render();
  }

  // Безопасный markdown -> DOM: общий рендерер NoaMd (modules/md.js), без innerHTML.
  async function readmeSection(m) {
    let md = null;
    try { const r = await fetch(`/api/modules/${m.id}/readme`, { credentials: 'same-origin' }); if (r.ok) md = await r.text(); } catch {}
    if (!md) return null;
    const root = NoaMd.renderMd(md.replace(/^---\n[\s\S]*?\n---\n/, ''));
    root.addEventListener('click', e => { const a = e.target.closest('a[href^="#"]'); if (a) { const t = root.querySelector('[id="' + decodeURIComponent(a.getAttribute('href').slice(1)).replace(/"/g, '') + '"]'); if (t) { e.preventDefault(); t.scrollIntoView({ block: 'start' }); } } });
    return el('section', { className: 'readme' }, el('h2', { textContent: 'Описание (README)' }), root);
  }
  const isLib = m => m.kind === 'package' || m.kind === 'package-library' || (m.ui?.button?.auto && !m.entry && !(m.web?.scripts?.length || m.web?.fragments?.length));
  const openHref = m => { const h = m.ui?.button?.href; if (h && !/^\/modules\/view\.html/.test(h)) return h; return m.ui?.button?.auto && (m.web?.scripts?.length || m.web?.fragments?.length) ? '/?noa-open=' + encodeURIComponent(m.id) : null; };

  async function render() {
    if (!id) return say('Не указан id модуля.', 'err');
    let modules; try { ({ modules } = await api('/api/modules')); } catch (e) { return say(e.message, 'err'); }
    const m = modules.find(x => x.id === id);
    if (!m) return say('Модуль «' + id + '» не найден. Возможно, он был удалён.', 'err');
    const sw = el('button', { type: 'button', className: 'sw', title: m.enabled ? 'Отключить' : 'Включить' });
    sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', String(m.enabled)); sw.setAttribute('aria-label', 'Включён: ' + m.name);
    sw.onclick = () => guard(() => toggle(m));
    const img = el("img", { alt: "" }); if (m.icon) img.src = m.icon; else img.hidden = true;
    const tag = (t, cls = '') => el('span', { className: 'tag ' + cls, textContent: t });
    const top = el('div', { className: 'vtop' }, img, el('div', { className: 'vname' }, el('h1', {}, m.name), el('div', { className: 'ver', textContent: 'v' + m.version + (m.author ? ' · ' + m.author : '') }), el('div', { className: 'tags' }, tag(m.enabled ? 'Включён' : 'Отключён', m.enabled ? 'on' : 'off'), tag(m.builtin ? 'Встроенный' : 'Установленный'), tag(isLib(m) ? 'Библиотека' : 'Модуль'))), el('div', { className: 'vsw' }, sw));
    const acts = el('div', { className: 'acts' }, setBtn(m), btn('Права', () => guard(() => perms(m)), 'alt'));
    if (!m.builtin) acts.append(exportControl(m), btn('Удалить', () => guard(() => remove(m)), 'del'));
    const oh = openHref(m); if (oh) acts.prepend(btn('Открыть', () => { if (window.top !== window && window.top.NOAModuleWindow) window.top.NOAModuleWindow.open(m.id, oh, m.name); else location.href = oh; }));
    const sec = (title, ...kids) => el('section', { className: 'card vsec' }, el('h2', { textContent: title }), ...kids);
    const hero = el('section', { className: 'card vhero' }, top, el('p', { className: 'desc', textContent: m.description || 'Описание не указано.' }), acts);
    const row = (k, v) => el('div', { className: 'kv' }, el('span', { textContent: k }), el('b', { textContent: v }));
    const date = m.installedAt ? new Date(m.installedAt).toLocaleDateString('ru-RU', { timeZone: globalThis.NOA_TZ }) : '—';
    const perm = m.permissions || [];
    const files = Object.keys(m.web?.static || {}).length, routes = (m.routes || []).length;
    const info = sec('Сведения', row('Идентификатор', m.id), row('Версия', 'v' + m.version), row('Автор', m.author || '—'), row('Тип', m.kind || 'module'), row('Установлен', date), ...(m.license ? [row('Лицензия', m.license)] : []));
    const caps = sec('Что входит', row('Кнопка в меню', m.ui?.button?.label || '—'), row('Страниц и файлов', String(files)), row('API-маршрутов', String(routes)), row('Серверная часть', m.entry ? 'есть' : 'нет'), row('Настройки', Object.keys(m.settings || {}).length ? String(Object.keys(m.settings).length) + ' парам.' : 'нет'));
    const pbox = sec('Права доступа', perm.length ? el('div', { className: 'chips' }, ...perm.map(p => el('span', { className: 'chip', textContent: p }))) : el('p', { className: 'desc', textContent: 'Особых прав не требуется.' }), el('p', { className: 'hint', textContent: 'Информация о правах модуля.' }));
    const parts = [hero, el('div', { className: 'vgrid' }, info, caps, pbox)];
    if (isLib(m) && !oh) parts.push(el('div', { className: 'libnote' }, el('strong', { textContent: 'Это библиотека (пакет) — отдельного экрана у неё нет.' }), el('p', { textContent: 'Модуль устанавливает код-зависимость для других модулей и приложений платформы: сам по себе интерфейса и кнопок не создаёт. Что именно он даёт — описано ниже.' })));
    const rd = await readmeSection(m); if (rd) { rd.classList.add('card'); parts.push(rd); }
    box.replaceChildren(...parts);
  }

  guard(render);
})();
