# Безопасность

**Русский** · [English](#security-policy-english)

## Поддерживаемые версии

| Версия | Исправления безопасности |
| :--- | :--- |
| последний релиз и ветка `main` | да |
| более старые | нет — обновитесь: `sudo sh install.sh --update` |

## Как сообщить об уязвимости

Не открывайте публичный issue. Отправьте закрытое сообщение: [Security → Report a vulnerability](https://github.com/bobbibob/N.O.A-platform/security/advisories/new).

Опишите:

- что уязвимо (файл, адрес панели, модуль) и в какой версии или коммите;
- шаги воспроизведения и что получает атакующий;
- нужна ли для атаки учётная запись в панели.

Не прикладывайте настоящие пароли, токены и данные чужих установок. Проверяйте только на своей установке.

Мы подтверждаем получение в течение 7 дней, сообщаем оценку и срок исправления, а после выпуска исправления публикуем бюллетень. Если хотите, укажем вас в нём.

## Что уже сделано в пакете

- В пакете нет ключей, паролей и данных установок: их задаёт владелец в мастере первичной настройки.
- Копия не обращается к серверам авторов и не передаёт телеметрию.
- Автообновление выключено, пока не задан отпечаток ключа подписи (`--fp`); обновления проверяются по подписи, сначала идёт смоук-проверка, при сбое — автооткат.
- Каждая выгрузка кода в репозиторий проверяется на секреты (gitleaks).

---

## Security policy (English)

**Supported versions:** the latest release and the `main` branch. Older versions do not get fixes — update with `sudo sh install.sh --update`.

**Reporting:** do not open a public issue. Send a private report via [Security → Report a vulnerability](https://github.com/bobbibob/N.O.A-platform/security/advisories/new). Describe what is affected (file, panel URL, module) and in which version or commit, reproduction steps, impact, and whether an account in the panel is required. Do not attach real passwords, tokens or data of other installations; test only on your own installation.

We acknowledge reports within 7 days, share an assessment and a fix timeline, and publish an advisory once the fix is released (with credit, if you wish).
