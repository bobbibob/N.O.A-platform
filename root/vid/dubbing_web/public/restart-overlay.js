(function () {
  var overlay = document.getElementById('restart-overlay');
  if (!overlay) return;
  // #90/#51 (владелец 21.10): сервер ждёт 2с между сигналом и реальным рестартом (pause-restart-resume.sh) —
  // опрос должен быть заметно быстрее этого окна, иначе вкладка увидит «голый» обрыв раньше оверлея.
  // 05.11 (разработчик): 400 мс давали ~2,5 запроса/с с каждой вкладки и грузили сервер; 1 с всё ещё укладывается в окно 2 с,
  // а обрыв (fetch упал) и так сразу показывает оверлей. На скрытой вкладке не опрашиваем совсем.
  var SLOW_MS = 1000;
  var FAST_MS = 300;
  var showing = false;

  function closeOpenDialogs() {
    // #121: native <dialog> (chat, terminal, комнаты, визард) рендерится браузером
    // в top layer — выше ЛЮБОГО z-index, включая этот оверлей. Закрываем их принудительно,
    // иначе открытый чат перекроет сигнал рестарта на экране.
    var dialogs = document.querySelectorAll('dialog[open]');
    for (var i = 0; i < dialogs.length; i++) {
      try { dialogs[i].close(); } catch (e) {}
    }
  }

  function show() {
    closeOpenDialogs();
    if (showing) return;
    showing = true;
    overlay.hidden = false;
    overlay.setAttribute('aria-hidden', 'false');
  }

  function hide() {
    if (!showing) return;
    showing = false;
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
  }

  // Префикс сети (если страница отдаётся под /<сеть>/): берём из адреса самого скрипта.
  var B = (function () {
    try {
      var u = new URL(document.currentScript && document.currentScript.src || '', location.href);
      return u.pathname.replace(/\/[^\/]*$/, '').replace(/\/$/, '');
    } catch (e) { return ''; }
  })();

  // Джиттер, чтобы N вкладок флота не били «/» синхронно каждые FAST_MS (12.12 P0, разработчик).
  function fastRetry() { return FAST_MS + Math.floor(Math.random() * FAST_MS); }
  function waitForBackUp() {
    if (document.hidden) { parked = true; return; } // скрытая вкладка не опрашивает «/»; резюм — через visibilitychange→slowPoll
    fetch(B + '/', { cache: 'no-store' })
      .then(function (r) {
        if (r.status === 200) {
          hide();
          scheduleSlowPoll();
        } else {
          setTimeout(waitForBackUp, fastRetry());
        }
      })
      .catch(function () {
        setTimeout(waitForBackUp, fastRetry());
      });
  }

  function slowPoll() {
    fetch(B + '/api/internal/restart-signal', { cache: 'no-store' })
      .then(function (r) { return r.status === 404 ? { restarting: false } : r.json(); })
      .then(function (data) {
        if (data && data.restarting) {
          show();
          waitForBackUp();
        } else {
          scheduleSlowPoll();
        }
      })
      .catch(function () {
        show();
        waitForBackUp();
      });
  }

  var timer = null, parked = false;
  function scheduleSlowPoll() {
    clearTimeout(timer);
    if (document.hidden) { parked = true; return; }
    timer = setTimeout(slowPoll, SLOW_MS);
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && parked) { parked = false; slowPoll(); }
  });

  // Демо-показ оверлея (владелец, 21 Oct 2026): ?demo-restart=1 или #demo-restart — ровно 3с,
  // без реального restarting и без обращений к /api/internal/restart-signal или /. Чисто клиентский показ.
  var demo = /(^|[?&])demo-restart(=1)?(&|$)/.test(location.search) || location.hash === '#demo-restart';
  if (demo) {
    show();
    setTimeout(hide, 3000);
  } else {
    scheduleSlowPoll();
  }
})();
