# Патч: задачи из баннеров агентов (владелец, 19.10.2026)
Только клиент, сервер не меняется. Накат (через координатора, веб — её зона):
1. cp banner-tasks.js /opt/noa/dubbing_web/public/noa-banner-tasks.js
2. в public/index.html рядом с tasks.js добавить: <script src="/noa-banner-tasks.js?v=1" defer></script>
3. проверка: открыть «🗂 Задачи» — сверху секция «Из баннеров агентов»; клик по карточке открывает чат агента.
Откат: убрать тег script.
