(function () {
  'use strict';
  var list = document.getElementById('list'), status = document.getElementById('status'), q = document.getElementById('q'), chips = document.getElementById('chips'), count = document.getElementById('count'), mods = [], cur = '', pkgs = {}, inst = {},  tab = 'modules', sub = document.getElementById('sub');
  var ICON = { 'Агенты и сессии': '🤖', 'Промпты': '💬', 'Токены и стоимость': '🔢', 'Данные для ИИ': '🗂️', 'Качество ИИ': '📝', 'Безопасность': '🛡️', 'Задачи и заметки': '📋', 'Мониторинг': '📈', 'Обучение и студия': '🎓', 'Инструменты разработчика': '🧰', 'Интерфейс': '🎛️' };
  var ORDER = Object.keys(ICON);
  var THEMES = [
    { id: 'matrix', n: 'Матрица', d: 'Встроенная тема платформы: зелёный код на тёмном; в светлом режиме — «Светлая Матрица».', sw: [['#050b07', '#58f09a'], ['#eef7f0', '#0b7a3a']], tag: 'по умолчанию' },
    { id: 'geo', n: 'Гео', d: 'Карта и погода: небо, облака, дождь/снег по реальной погоде (модуль «Погода»).', sw: [['#0b1a2a', '#6ec1ff'], ['#e8f3fb', '#1b6fb0']], tag: '+ погода' },
    { id: 'brazilpasport', n: 'Brasil passport', d: 'Паспортная тема: бразильская палитра, штампы и виз-страницы.', sw: [['#07170f', '#f4d03f'], ['#f6f1de', '#0a6b3a']], tag: 'тема канала' }];
  var AGENTS = [
    { n: 'Редактор переводов', d: 'Шаблон агента: вычитка и правка субтитров/текста по глоссарию. Роль, инструкции, разрешённые инструменты.', c: 'Студия', i: '📝' },
    { n: 'Помощник по заданиям', d: 'Шаблон агента: принимает задания студии, ведёт очередь и отчёты.', c: 'Студия', i: '🎬' },
    { n: 'Ревьюер кода', d: 'Шаблон агента: проверяет изменения, ищет ошибки, пишет короткий отчёт.', c: 'Разработка', i: '🔍' },
    { n: 'Архивариус знаний', d: 'Шаблон агента: консультирует по правилам и истории проекта.', c: 'Знания', i: '🗄️' }];
  // Сети агентов в каталог автоматически не попадают: только опубликованные как .age-пакеты (владелец публикует сам).
  var NETS = [];
  function pick(label, done, fn) {
    var w = el('div', '', 'noa-cat-actions'), b = el('button', label, 'noa-cat-btn'); b.type = 'button';
    b.addEventListener('click', function () { try { fn(); b.textContent = done; b.disabled = true; w.appendChild(Object.assign(el('a', 'На главную', 'noa-cat-btn'), { href: '/' })); } catch (e) { b.textContent = 'Не удалось'; } });
    w.appendChild(b); return w;
  }
  var SUB = 'Модули для работы с ИИ: агенты, промпты, токены, данные и контроль качества. Модули из каталога не экспортируются.';
  function pcard(n, d, tags, ico, extra) {
    var a = el('article', '', 'noa-cat-card'), t = el('div', '', 'noa-cat-card-top'); t.appendChild(el('span', ico, 'noa-cat-ico')); t.appendChild(el('h2', n)); a.appendChild(t); a.appendChild(el('p', d)); if (extra) a.appendChild(extra);
    var g = el('div', '', 'noa-cat-tags'); tags.forEach(function (x) { g.appendChild(el('span', x)); }); a.appendChild(g); return a;
  }
  function renderOther() {
    var s = q.value.trim().toLowerCase(); list.textContent = ''; say(''); chips.textContent = ''; count.textContent = '';
    var pv = el('p', 'Превью: содержимое раздела в наполнении, примерные данные.', 'noa-cat-preview');
    if (tab === 'themes') {
      sub.textContent = 'Тема задаёт оформление всей платформы. У каждой — светлый и тёмный режим.'; list.appendChild(pv);
      THEMES.filter(function (t) { return !s || (t.n + t.d).toLowerCase().indexOf(s) >= 0; }).forEach(function (t) {
        var sw = el('div', '', 'noa-cat-sw'); t.sw.forEach(function (p, i) { var b = el('i', i ? 'светлая' : 'тёмная'); b.style.background = p[0]; b.style.color = p[1]; sw.appendChild(b); });
        sw.appendChild(pick('Применить', '✓ Применена', function () { localStorage.setItem('noa-theme-variant', t.id); }));
      list.appendChild(pcard(t.n, t.d, ['Тема', t.tag], '🎨', sw));
      });
    } else if (tab === 'nets') {
      sub.textContent = 'Сети агентов: готовые группы агентов, работающих вместе.';
      if (!NETS.length) list.appendChild(el('p', 'Пока пусто. Сети появляются здесь, когда их публикуют как .age-пакет.', 'noa-cat-preview'));
      NETS.filter(function (a) { return !s || (a.n + a.d).toLowerCase().indexOf(s) >= 0; }).forEach(function (a) { list.appendChild(pcard(a.n, a.d, ['Сеть', a.c], a.i, pick('Выбрать сеть', '✓ Выбрана', function () { localStorage.setItem('selectedProject', a.id); }))); });
    } else {
      sub.textContent = 'Готовые шаблоны агентов: роль и инструкции.'; list.appendChild(pv);
      AGENTS.filter(function (a) { return !s || (a.n + a.d).toLowerCase().indexOf(s) >= 0; }).forEach(function (a) { list.appendChild(pcard(a.n, a.d, ['Агент', a.c], a.i)); });
    }
  }

  var INST = '/api/modules/install/';
  function ijs(u, o) { return fetch(u, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d; }); }); }
  function ipost(a, b) { return ijs(INST + a, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); }
  function iwait(id, onp) { return new Promise(function (ok, no) { (function tick() { ijs(INST + 'jobs/' + id).then(function (j) { if (onp) onp(j); if (j.state === 'done') ok(j.result || {}); else if (j.state === 'error') no(new Error(j.error || 'Ошибка')); else setTimeout(tick, 700); }, no); })(); }); }
  // ---- обновления: установленная версия (из /api/modules) < версии в каталоге, и есть .age-пакет ----
  function vnum(v) { return String(v || '0').split(/[-+]/)[0].split('.').map(function (x) { return parseInt(x, 10) || 0; }); }
  function vcmp(a, b) { var x = vnum(a), y = vnum(b); for (var i = 0; i < Math.max(x.length, y.length); i++) { var d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0 ? -1 : 1; } return 0; }
  function updList() { return mods.filter(function (m) { return pkgs[m.id] && inst[m.id] && vcmp(inst[m.id], m.version) < 0; }); }
  function setBadge(node, n) { if (!node) return; node.textContent = n ? String(n) : ''; node.hidden = !n; }
  function refreshBadges() { setBadge(document.getElementById('n-u'), updList().length); }
  function loadInstalled() {
    return fetch('/api/modules', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (d) {
      inst = {}; ((d && d.modules) || []).forEach(function (x) { if (x && x.id && !x.builtin) inst[x.id] = x.version; }); refreshBadges();
    });
  }
  var PERM_RU = { storage: ['Хранилище данных модуля', 'low'], network: ['Доступ к сети', 'medium'], files: ['Чтение и запись файлов', 'high'], agents: ['Работа с агентами', 'medium'], system: ['Данные о системе', 'low'], shell: ['Запуск команд', 'high'], 'agent-icon': ['Смена аватарок агентов', 'medium'], 'image-generation': ['Генерация изображений', 'medium'] };
  var RISK_RU = { low: 'низкий', medium: 'средний', high: 'высокий', unknown: 'неизвестный' };
  function permText(x) {
    var id = typeof x === 'string' ? x : String((x && (x.id || x.name)) || ''), known = PERM_RU[id];
    var label = known ? known[0] : (x && x.label && /[а-яё]/i.test(x.label) ? x.label : id || 'Неизвестное право');
    var risk = known ? known[1] : (x && x.risk) || 'unknown';
    return label + ' — риск: ' + (RISK_RU[risk] || RISK_RU.unknown);
  }
  function addInstall(act, m, url, card, upd) {
    var b = el('button', upd ? 'Обновить' : 'Установить', 'noa-cat-btn'); b.type = 'button';
    var msg = el('div', '', 'noa-cat-msg'); msg.style.cssText = 'flex-basis:100%;font-size:13px';
    b.addEventListener('click', function () {
      b.disabled = true; msg.textContent = 'Скачиваю и проверяю пакет…';
      ipost('inspect', { url: url }).then(function (j) { return iwait(j.job); }).then(function (r) {
        var mf = r.manifest || {}, md = mf.module || {}, perms = md.permissions || mf.permissions || [];
        msg.textContent = '';
        msg.appendChild(el('div', 'Права, которые запрашивает модуль:' + (perms.length ? '' : ' не запрашивает.')));
        if (perms.length) { var pl = el('ul', ''); pl.style.cssText = 'margin:4px 0 8px;padding-left:18px'; perms.forEach(function (x) { pl.appendChild(el('li', permText(x))); }); msg.appendChild(pl); }
        var go = el('button', upd ? 'Принять и обновить' : 'Принять и установить', 'noa-cat-btn'), no = el('button', 'Отмена', 'noa-cat-btn');
        go.type = no.type = 'button'; msg.appendChild(go); msg.appendChild(no);
        no.addEventListener('click', function () { msg.textContent = ''; b.disabled = false; });
        go.addEventListener('click', function () {
          go.disabled = true; msg.textContent = ''; msg.appendChild(el('span', '', 'noa-spin')); var pt = el('span', upd ? ' Обновляю…' : ' Устанавливаю…'); msg.appendChild(pt);
          ipost('confirm', { token: r.token }).then(function (j) { return iwait(j.job, function (x) { pt.textContent = (upd ? ' Обновляю… ' : ' Устанавливаю… ') + Math.round(x.progress || 0) + '%'; }); }).then(function () { m.status = 'installed'; inst[m.id] = m.version; refreshBadges(); msg.textContent = upd ? '✓ Обновлено до v' + m.version : '✓ Установлено'; if (md.requiresRestart || mf.requiresRestart) { msg.textContent += ' Требуется перезагрузка платформы.'; var rb = el('button', 'Перезагрузить платформу', 'btn'); rb.onclick = function () { rb.disabled = true; fetch('/api/modules/restart-request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ module: m.id, version: m.version, reason: 'установлен модуль ' + m.id + ' v' + m.version }) }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); }); }).then(function () { rb.textContent = 'Заявка на перезагрузку принята'; }, function (e) { rb.disabled = false; msg.textContent = 'Не удалось поставить заявку: ' + e.message; }); }; act.appendChild(rb); } b.textContent = 'Открыть'; b.disabled = false; b.onclick = function () { location.href = '/modules/view.html?id=' + encodeURIComponent(m.id); }; }, function (e) { msg.textContent = 'Ошибка: ' + e.message; b.disabled = false; });
        });
      }).catch(function (e) { msg.textContent = 'Ошибка: ' + e.message; b.disabled = false; });
    });
    act.appendChild(b); act.appendChild(msg);
  }
  function say(t) { status.textContent = t || ''; }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; }
  function chip(label, val, n) {
    var b = el('button', label + ' ' + n, 'noa-cat-chip'); b.type = 'button'; b.setAttribute('aria-pressed', String(cur === val));
    b.addEventListener('click', function () { cur = val; drawChips(); render(); }); return b;
  }
  function drawChips() {
    chips.textContent = '';
    var by = {}; mods.forEach(function (m) { by[m.category] = (by[m.category] || 0) + 1; });
    chips.appendChild(chip('Все', '', mods.length));
    Object.keys(by).sort(function (a, b) { var x = ORDER.indexOf(a), y = ORDER.indexOf(b); return (x < 0 ? 99 : x) - (y < 0 ? 99 : y); }).forEach(function (c) { chips.appendChild(chip((ICON[c] || '📦') + ' ' + c, c, by[c])); });
  }
  function render() {
    if (tab !== 'modules' && tab !== 'updates' && tab !== 'top') { renderOther(); return; }
    chips.hidden = tab !== 'modules'; count.hidden = tab === 'updates';
    sub.textContent = tab === 'updates' ? 'Модули, для которых в каталоге есть новая версия.' : tab === 'top' ? 'Топовые модули платформы.' : SUB; if (tab === 'modules') drawChips();
    var s = q.value.trim().toLowerCase();
    list.textContent = ''; say('');
    var rows = (tab === 'updates' ? updList() : tab === 'top' ? mods.filter(function (m) { return m.top; }) : mods).filter(function (m) { return (tab !== 'modules' || !cur || m.category === cur) && (!s || (m.name + ' ' + m.description + ' ' + m.category).toLowerCase().indexOf(s) >= 0); });
    if (tab === 'modules') rows.sort(function (a, b) { var x = ORDER.indexOf(a.category), y = ORDER.indexOf(b.category); return (x < 0 ? 99 : x) - (y < 0 ? 99 : y); });
    count.textContent = tab === 'updates' ? '' : tab === 'top' ? 'Наши модули платформы: ' + rows.length : 'Показано: ' + rows.length + ' из ' + mods.length;
    var lastCat = null;
    rows.forEach(function (m) {
      if (tab === 'modules' && m.category !== lastCat) { lastCat = m.category; var gh = el('div', '', 'noa-cat-group'); gh.appendChild(el('h2', (ICON[m.category] || '📦') + ' ' + m.category)); gh.appendChild(el('span', String(rows.filter(function (r) { return r.category === m.category; }).length))); gh.style.gridColumn = '1 / -1'; list.appendChild(gh); }
      var card = el('article', '', 'noa-cat-card'), top = el('div', '', 'noa-cat-card-top');
      var ic = el('span', m.icon ? '' : (ICON[m.category] || '📦'), 'noa-cat-ico'); if (m.icon) { var im = document.createElement('img'); im.src = m.icon; im.alt = ''; im.width = 28; im.height = 28; ic.appendChild(im); } top.appendChild(ic);
      var h = el('h2', m.name); var isUpd = pkgs[m.id] && inst[m.id] && vcmp(inst[m.id], m.version) < 0; h.appendChild(el('small', isUpd ? 'v' + inst[m.id] + ' → v' + m.version : 'v' + m.version)); if (m.isNew) h.appendChild(el('span', 'новый', 'noa-cat-new')); top.appendChild(h);
      card.appendChild(top); card.appendChild(el('p', m.description));
      var t = el('div', '', 'noa-cat-tags'); t.appendChild(el('span', m.category));
      t.appendChild(el('span', inst[m.id] ? '✓ установлен' : 'доступен', inst[m.id] ? 'noa-cat-on' : ''));
      if (m.hasSettings) t.appendChild(el('span', '⚙ есть настройки', 'noa-cat-on'));
      card.appendChild(t);
      var act = el('div', '', 'noa-cat-act');
      if (pkgs[m.id]) {
        var url = new URL('pkg/' + m.id + '.age', location.href).href;
        if (isUpd) addInstall(act, m, url, card, true); else if (!inst[m.id]) addInstall(act, m, url, card);
      }
      var st;
      if (m.hasSettings) { st = el('a', '⚙ Настроить', 'noa-cat-btn'); st.href = '/modules/view.html?id=' + encodeURIComponent(m.id); }
      else { st = el('button', '⚙ Настроить', 'noa-cat-btn noa-cat-off'); st.type = 'button'; st.disabled = true; st.title = 'Нет настроек'; st.setAttribute('aria-disabled', 'true'); }
      act.appendChild(st); card.appendChild(act);
      list.appendChild(card);
    });
    if (!rows.length) say(tab === 'updates' ? 'Все модули обновлены.' : 'Ничего не найдено.');
  }
  try {
    fetch('pkg/index.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (ix) {
      var a = ix && (Array.isArray(ix) ? ix : ix.packages || ix.modules || ix) || []; if (Array.isArray(a)) a.forEach(function (p) { if (p && p.id) pkgs[p.id] = 1; }); else Object.keys(a).forEach(function (k) { pkgs[k] = 1; });
      return fetch('catalog.json');
    }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (d) {
      mods = Array.isArray(d.modules) ? d.modules : []; document.getElementById('n-m').textContent = mods.length; drawChips(); var hh = location.hash.slice(1), hb = hh && document.querySelector('.noa-cat-tab[data-t=' + hh + ']'); if (hb) hb.click(); else render();
      return loadInstalled().then(function () { if (tab === 'modules' || tab === 'updates') render(); });
    }).catch(function () { say('Каталог недоступен.'); });
  } catch (e) { say('Каталог недоступен.'); }
  document.querySelectorAll('.noa-cat-tab').forEach(function (b) { b.addEventListener('click', function () { tab = b.dataset.t; document.querySelectorAll('.noa-cat-tab').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); }); q.value = ''; try { history.replaceState(null, '', '#' + tab); } catch (e) {} chips.hidden = tab !== 'modules'; count.hidden = tab === 'updates' || tab === 'themes' || tab === 'agents' || tab === 'nets'; if (tab === 'updates') loadInstalled().then(render); else render(); }); });
  document.getElementById('n-t').textContent = THEMES.length; document.getElementById('n-a').textContent = AGENTS.length; document.getElementById('n-n').textContent = NETS.length;
  try { var qq = new URLSearchParams(location.search).get('q'); if (qq) q.value = qq; } catch (e) {}
  q.addEventListener('input', render);
})();
