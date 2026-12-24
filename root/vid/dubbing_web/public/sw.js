// Service worker of the installed site (PWA). Caches ONLY the shell (HTML/CSS/JS/icons, versioned); never the API,
// the event stream, chat files, APKs or any private data. Offline navigation shows offline.html.
// A new version activates at once (skipWaiting) and tells the open pages «обновлено».
const VERSION = 'noa-shell-v116';   // v116 (Ада 10.12): ml.js?v=128, ml.css?v=68 — «Удалить» на карточке и в просмотре студии (с подтверждением); оверлей до первого опроса — «подбор модели». v115 (Ада 10.12): ml.js?v=127 — сохранённые настройки студии не перетирают ручной выбор режима/формата (гонка при быстром клике). v114 (Ада 10.12): ml.js?v=126, ml.css?v=67 — i2v: выбор формата (как у фото / 9:16 / 1:1 / 4:5 / 3:4 / 16:9) и рамка кропа в превью. v113 (Ада 10.12): ml.js?v=125 — оверлей показывает реальный прогресс движка (i2v: «генерация… 66% · 1:03», до запроса — «подбор модели»; картинки — этап + таймер). v112 (Ада 10.12): ml.js?v=124 — оверлей «генерация…» только для своих задач, таймер/«в очереди», снятие по done/error, предохранители (потолок времени, потеря связи). v111 (Ада 10.12): ml.css?v=66 — окно просмотра студии по ширине видео (без асимметричных полей). v109 (Ада 10.12): ml.js?v=123, ml.css?v=64, restart-overlay.css?v=4 — оверлей «генерация…» (печать рестарта) над формой студии. v108 (Ада 10.12): ml.js?v=122 — «В форму» кладёт карточку в открытую форму, не меняя режим (картинка → исходник для Правки/Оживления). v107 (Ада 10.12): ml.css?v=63 — ошибка в узкой карточке «Контента» не режется. v106 (Ада 10.12): ml.js?v=121 — честная подсказка i2i. v105 (Ада 09.12): ml.js?v=120 — убран остаток «Загрузка…» под галереей. v104 (Ада 09.12): студия «Контент» — ml.js?v=119, ml.css?v=62 (галерея истории по аккаунту, просмотр, скачать/повторить).
// v103 (Ада 09.12): ml.js?v=118 — вкладка Контент не открывалась из-за stale cache-first ml.js; bump версии + SW для сброса у PWA-клиентов (владелец).
// v102 (Роман 01.12): chat.js?v=141 — честный процент загрузки вложения (не «всегда 99%»), «Сохраняю на сервере…».
// v101: // v101 (Роман 29.11): audio-mode-chat.js?v=1141 — кнопка «🔊 Включить звук», если WebView заблокировал звук. v100 (Роман 29.11): audio-mode-chat.js?v=1140 — голос не шлёт фразу с пустым session_id. v99 (Роман 29.11): одна шапка в окне голоса APK — access.js?v=11 (класс noa-in-app), chat-layout.css?v=94
// v98 (Роман 29.11): audio-mode-chat.js?v=1139 — реплики voice_speak: повтор вместо тишины, не больше 2 TTS-запросов сразу
// v96 (Роман 24.11): chat.js?v=140 — видео/фото без подписи видны в чате (P1)
// v95:   // v95 (Роман 21.11): chat.js?v=139, chat-layout.css?v=92 — вкладка «📁 Проекты» (панель модуля «Отделы»)
// v94:   // v94 (Роман 21.11): chat.js?v=138, agents.js?v=39, chat-layout.css?v=91 — режим сна 🌙 (T-SLEEP-1)
// v93:   // v93 (Роман 21.11): chat.js?v=137 — файл читается до загрузки, ошибка чтения отдельно от «нет связи» (P0 загрузка APK);   // v92 (Роман 13.11): chat.js?v=136 — группа default подписана «Без отдела»; v91: chat.js?v=135 — мастер «＋ Новый агент»: пункт «Без отдела» по умолчанию
// v90: // v90 (Роман 12.11): audio-mode-chat.js?v=1137 — склейка: продолжение фразы ≤6 с после отправки дописывается в тот же ход
// v89: // v89 (Роман 12.11): chat.js?v=134 — ложный статус «Сейчас не работает» → «Свободен»/«Не занят»
// v88:   // v88 (Роман 12.11): audio-mode-chat.js?v=1136 — «не дослушала»: пауза конца фразы от audiostart нового сеанса Web Speech
// v87:   // v84→v85 (Роман 12.11): audio-mode-chat.js?v=1133 ws-main-10 — think-timeout 20 с: «Обрабатываю…» без звука снимается, микрофон возвращается
// v60 (Роман 12.11): bump audio-mode-chat.js?v=1122 — tts-iv: интервалы звучания TTS в evlog (для сопоставления эха, Ада). v58 (Роман 12.11): bump audio-mode-chat.js?v=1121 — reask «[неразборчиво]» без эха озвучки. v57 (Роман 12.11): bump audio-mode-chat.js?v=1120 — очередь реплик и barge-in реплик агентов + заголовок «Разговор» (№1706–1707). v56 (Ада 12.11): чистый bump — клиент владельца держал старый audio-mode-chat.js (?v=1119, №1683). v55 (Роман 09.11, по координатору): при обновлении открытые вкладки /ml перезагружаются сами (client.navigate) — ml.js?v=30. v53 (Роман 09.11, P1 «Доступ»): единый «🔐 Доступ» + вход по ПИН — access.js?v=9, access.css?v=1, bio-lock убран. v52 (Роман 07.11): «Инструменты» агента — галочки выданных платформой инструментов показывают фактическую выдачу и заблокированы — chat.js?v=125. v51 (Роман 06.11, P1 #109): вложения на Android не выкидывают на главную — pwa.js?v=6, chat.js?v=124. v50 (Макс MK-1 06.11): audio-mode-chat.js?v=1107 — вариант A, renew WS. v49 (Макс MK-1 06.11): audio-mode-chat.js?v=1106 — WebView владельца держал старый JS, diag молчал; чистый bump. v48 (Роман 05.11, #108): кнопка «Ответить» внутри модального чата — chat.js?v=122. v47 (Роман 05.11, #108): ответ на выделенный фрагмент — chat.js?v=121, chat-layout.css?v=81. v46 v46 (Роман 04.11, обезличивание интерфейса по решению 04.11): нейтральные строки и картинка ока. v45 (Ада 04.11, этап 1 аудита): адреса серверов из /api/hosts вместо зашитых IP. v44 (Роман 29.10, #469/#96 по координатору): фикс шторки (комнаты/агенты — снова раздельные вкладки, отделы свёрнуты по умолчанию) требует сброса кэша у PWA-клиентов, которые успели закэшировать chat.js?v=99 ДО фикса — чистый version bump, логика не менялась.
const PREV_1 = 'noa-shell-v43';   // v43 (Роман 27.10, срочно по координатору/владельцу): принудительная активация нового SW для застрявших PWA-клиентов (владелец видел старый /teach/ после фикса темы Макса, rollq 258-260) — чистый version bump, логика не менялась.
// v42 (Роман 26.10, #118 «Моделей нет»): модульные ассеты (web.scripts/web.styles модулей, инжектятся без ?v= через modules-open.js) ловились тем же cache-first что и ядровый shell — после обновления модуля юзер держал старый JS. Теперь cache-first только для файлов с ?v=, все безверсионные — network-first (кэш лишь как offline-фоллбек).
// v40 (координатор 22.10): РЕАЛЬНЫЙ сброс stale-кэша мобильной шапки — в v39 бампнула только sw VERSION, но НЕ сам query chat.js?v=85, поэтому cache-first SW продолжал отдавать старый chat.js без логики сворачивания. Теперь chat.js?v=85→86 (новый URL = гарантированный промах кэша) + VERSION v40. Телефон всегда стартует со свёрнутой шапкой (chat.js игнорит noa-chat-header=open на ≤600px)
const PRECACHE = ['/offline.html', '/offline.css', '/offline.js', '/icon-192.png', '/icon-512.png', '/icon-180.png', '/manifest.webmanifest'];
const SHELL = /\.(?:css|js|png|jpg|webp|webmanifest|svg|woff2?)$/;
const PRIVATE = /^\/(?:api\/|alina-latest\.apk|artur-latest\.apk|agent-debug\.apk|chat_uploads|sw\.js)/;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter(key => key !== VERSION);
    await Promise.all(old.map(key => caches.delete(key)));
    await self.clients.claim();
    if (old.length) for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'noa-updated', version: VERSION });
    // /ml без кнопок «обновить»: открытые вкладки панели ML сами переходят на свежую версию.
    if (old.length) for (const client of await self.clients.matchAll({ type: 'window' })) { try { if (new URL(client.url).pathname.startsWith('/ml')) await client.navigate(client.url); } catch {} }
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || PRIVATE.test(url.pathname) || request.headers.get('accept')?.includes('text/event-stream')) return;
  if (request.mode === 'navigate') {
    // The page itself: always from the network (fresh, may contain private state); offline → the offline screen.
    event.respondWith(fetch(request).catch(async () => (await caches.match('/offline.html')) || Response.error()));
    return;
  }
  if (!SHELL.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(VERSION), cached = await cache.match(request);
    if (url.searchParams.has('v')) {
      // Versioned shell files (?v=N): cache first, refresh in the background — a VERSION bump already busts this.
      const network = fetch(request).then(response => { if (response.ok && response.type === 'basic') cache.put(request, response.clone()); return response; }).catch(() => cached);
      return cached || network;
    }
    // Unversioned (module scripts/styles, icons, manifest): network first — avoids serving stale module JS after an update.
    try {
      const response = await fetch(request);
      if (response.ok && response.type === 'basic') cache.put(request, response.clone());
      return response;
    } catch {
      return cached || Response.error();
    }
  })());
});

// Web Push: the same notifications as the Android app; a link opens the link (allowed https only, as in 0.7.4),
// otherwise the chat of the session opens.
const LINK_HOSTS = [self.location.hostname, 'drive.google.com', 'docs.google.com', 'github.com'];
// Свои серверы приходят с /api/hosts (hosts.json), без адресов в коде.
const ownHosts = fetch('/api/hosts').then(r => r.ok ? r.json() : {}).then(d => Array.isArray(d.allowedHosts) ? d.allowedHosts : []).catch(() => []);
const safeLink = (value, extra = []) => { try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.port && (LINK_HOSTS.includes(u.hostname) || extra.includes(u.hostname)) ? u.href : null; } catch { return null; } };
self.addEventListener('push', event => {
  let message = {}; try { message = event.data ? event.data.json() : {}; } catch { message = { body: event.data?.text() || '' }; }
  const data = message.data || {};
  event.waitUntil(ownHosts.then(hosts => self.registration.showNotification(String(message.title || 'Око сети').slice(0, 120), {
    body: String(message.body || 'Есть обновление').slice(0, 500), icon: /^[a-f0-9-]{36}$/.test(String(data.icon_id)) ? `/api/chat/files/${data.icon_id}` : '/icon-192.png', badge: '/icon-192.png',
    data: { url: safeLink(data.url, hosts), session_id: typeof data.session_id === 'string' ? data.session_id : '', room_id: typeof data.room_id === 'string' ? data.room_id : '' },
    ...(String(data.urgent) === '1' ? { requireInteraction: true, vibrate: [300, 150, 300, 150, 300], tag: 'urgent-' + String(data.session_id || ''), renotify: true } : { silent: true }),
    ...(safeLink(data.url, hosts) ? { actions: [{ action: 'chat', title: 'Открыть чат' }] } : {}),
  })));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const { url, session_id, room_id } = event.notification.data || {};
  const chat = '/' + (room_id ? `#room=${encodeURIComponent(room_id)}` : session_id ? `#chat=${encodeURIComponent(session_id)}` : '');
  const target = url && event.action !== 'chat' ? url : chat;
  event.waitUntil((async () => {
    if (target === url) return self.clients.openWindow(url);
    for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      if (new URL(client.url).origin === self.location.origin) { await client.focus(); client.postMessage({ type: 'noa-open', session_id, room_id }); return; }
    }
    return self.clients.openWindow(chat);
  })());
});
