(function () {
  var CS = document.currentScript, P = window.NOA_PREFIX || (CS && CS.src ? new URL(CS.src).pathname.replace(/\/[^\/]*$/, '') : ''), timer, root, last = '', poll = 10000, lastPing = 0, target = null, wasApplying = false;
  var STAGES = { verify: 'Проверка подписи…', backup: 'Копия для отката…', install: 'Установка файлов…', restart: 'Перезапуск сервера…', done: 'Готово', error: 'Ошибка' };
  function api(p, m) { return fetch(P + '/api/updates/' + p, { method: m || 'GET', cache: 'no-store' }).then(function (r) { return r.json(); }); }
  function esc(s) { return String(s || '').replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  function ensure() { if (!root) { root = document.createElement('div'); root.id = 'noa-upd'; root.hidden = true; document.body.appendChild(root); } return root; }
  function ping() { var t = Date.now(); if (t - lastPing < 20000 || document.hidden) return; lastPing = t; api('ping', 'POST').catch(function () {}); }
  ['pointerdown', 'keydown', 'input', 'scroll', 'touchstart'].forEach(function (e) { addEventListener(e, ping, { passive: true, capture: true }); });

  function render(s) {
    var key = JSON.stringify([s.state, s.version, s.stage, s.pct]); if (key === last) return; last = key;
    var el = ensure();
    if (s.state === 'ready') {
      el.innerHTML = '<div class="u-bar"><b>Пришло обновление ' + esc(s.version) + '</b><p>' + esc(s.title) + '</p><div class="u-row" style="margin:0"><button data-a="later">Позже</button><button class="u-main" data-a="apply">Обновить</button></div></div>';
    } else if (s.state === 'applying' || s.state === 'error') {
      wasApplying = true; target = s.version;
      el.innerHTML = '<div class="u-back"><div class="u-win"><h3>Обновление ' + esc(s.version) + '</h3><div class="u-txt">' + esc(s.changed || s.title) + '</div><div class="u-track"><div class="u-fill" style="width:' + (s.pct || 0) + '%"></div></div><p class="u-stage">' + (s.state === 'error' ? 'Не удалось: ' + esc(s.error) : STAGES[s.stage] || '') + '</p>' + (s.state === 'error' ? '<div class="u-row"><button data-a="later">Закрыть</button></div>' : '') + '</div></div>';
    } else if (s.state === 'done') {
      el.innerHTML = '<div class="u-back"><div class="u-win"><h3>Платформа обновилась</h3><div class="u-txt">Версия ' + esc(s.version) + '. ' + esc(s.changed || s.title) + '</div><div class="u-row"><button class="u-main" data-a="ack">ОК</button></div></div></div>';
    } else { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('#noa-upd [data-a]'); if (!a) return;
    var act = a.getAttribute('data-a'); last = '';
    api(act, 'POST').then(function () { if (act === 'apply') poll = 1000; if (act === 'ack' || act === 'later') { root.hidden = true; root.innerHTML = ''; } tick(); });
  });
  function tick() {
    clearTimeout(timer);
    api('status').then(function (s) { poll = (s.state === 'applying') ? 1000 : 10000; render(s); }).catch(function () { poll = 1000; })
      .then(function () { timer = setTimeout(tick, poll); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick); else tick();
})();
