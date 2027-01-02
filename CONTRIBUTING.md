# Участие в проекте

**Русский** · [English](#contributing-english)

Спасибо, что хотите помочь N.O.A. Код распространяется по собственной лицензии N.O.A ([LICENSE](LICENSE)): изменять его и создавать производные работы нельзя, поэтому основной способ участия — сообщения об ошибках и предложения.

## Как помочь

- **Ошибка.** Откройте issue по шаблону «Ошибка». Укажите ОС и версию, способ установки (`get.sh`, `install.sh`, Docker), версию пакета или коммит, шаги и что вы ожидали. Приложите вывод установщика или `journalctl -u noa-web -n 50`.
- **Предложение.** Шаблон «Предложение»: какую задачу вы решаете и как это должно выглядеть для пользователя.
- **Вопрос.** Сначала посмотрите раздел [«Вопросы и ответы»](README.md#вопросы-и-ответы) в README.
- **Уязвимость.** Не открывайте публичный issue — см. [SECURITY.md](SECURITY.md).

## Pull request

Pull request с исправлением можно открыть, но принимаются они только по согласованию с владельцем репозитория: сначала issue, потом PR со ссылкой на него. Открывая PR, вы соглашаетесь, что изменение переходит в Продукт на условиях [LICENSE](LICENSE), а права на него — к владельцу.

Небольшие правки документации (опечатки, битые ссылки) можно присылать сразу.

## Тесты

Прямо из клона, без установки (нужен Node.js 22): `cd root/vid/dubbing_web && npm test`. Тесты закрытых частей (модуль студии, ключ подписи модулей автора) в открытом пакете помечаются как пропущенные с причиной.

## Чего не присылать

Пароли, токены, ключи API, адреса своих серверов, логи с персональными данными. Перед отправкой логов удалите из них такие строки.

---

## Contributing (English)

Thank you for helping N.O.A. The code is distributed under the custom N.O.A license ([LICENSE](LICENSE)): modifying it and creating derivative works is not allowed, so the main way to contribute is bug reports and suggestions.

- **Bug:** open an issue with the "Bug report" template. Include OS and version, install method (`get.sh`, `install.sh`, Docker), package version or commit, steps and the expected result. Attach installer output or `journalctl -u noa-web -n 50`.
- **Feature request:** use the "Feature request" template: what problem you solve and how it should look for the user.
- **Question:** check the [FAQ](README.en.md#faq) first.
- **Vulnerability:** do not open a public issue — see [SECURITY.md](SECURITY.md).

Pull requests are accepted only by agreement with the repository owner: open an issue first, then a PR that links to it. By opening a PR you agree that the change becomes part of the Product under the terms of [LICENSE](LICENSE) and that its rights pass to the owner. Small documentation fixes (typos, broken links) are welcome directly.

Tests run straight from the clone, no install needed (Node.js 22): `cd root/vid/dubbing_web && npm test`. Tests of closed parts (the studio module, the author's module signing key) are reported as skipped with a reason.

Never send passwords, tokens, API keys, your server addresses or logs with personal data.
