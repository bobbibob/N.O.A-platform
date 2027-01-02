#!/bin/bash
# Novus Ordo Agentum — доступ агентов к этому Linux-компьютеру (Claude Code).
# Секретов здесь нет. Без sudo по умолчанию. Каждый шаг спрашивает подтверждение. Идемпотентно.
set -euo pipefail
say() { printf '\n\033[1;36m» %s\033[0m\n' "$1"; }
ok()  { printf '  \033[1;32m✓\033[0m %s\n' "$1"; }
ask() { local a; read -r -p "$1 [Enter/y = да, n = нет] " a </dev/tty; [[ -z "$a" || "$a" =~ ^[yYдД] ]]; }

if [ "$(uname -s)" != "Linux" ] || [ -n "${TERMUX_VERSION:-}" ]; then echo "Этот установщик для Linux (не Termux). Система: $(uname -s)"; exit 1; fi
echo "Будет сделано (каждый шаг — с подтверждения):"
echo "  1) Node.js (если нет): через менеджер пакетов (потребуется sudo) или nvm в вашей домашней папке"
echo "  2) Claude Code в ~/.local (без sudo)"
echo "  3) Скиллы watch/learn в ~/.claude/skills"
echo "  4) Отметка «подключён» на панели (ОС, архитектура, версия)"
echo "  5) Вход в аккаунт Claude"
ask "Продолжить?" || { echo "Отменено."; exit 1; }

say "Node.js"
if ! command -v node >/dev/null 2>&1; then
  if ask "Node.js нет. Поставить через nvm в домашнюю папку (без sudo)? (n = через менеджер пакетов с sudo)"; then
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
    # nvm.sh несовместим с set -eu — отключаем на время, статус проверяем сами
    export NVM_DIR="$HOME/.nvm"; set +eu; . "$NVM_DIR/nvm.sh" && nvm install --lts; rc=$?; set -eu
    [ "$rc" -eq 0 ] || { echo "Не удалось поставить Node.js через nvm."; exit 1; }
  elif command -v apt-get >/dev/null; then ask "sudo apt-get install nodejs npm ?" && sudo apt-get install -y nodejs npm
  elif command -v dnf >/dev/null; then ask "sudo dnf install nodejs npm ?" && sudo dnf install -y nodejs npm
  elif command -v pacman >/dev/null; then ask "sudo pacman -S nodejs npm ?" && sudo pacman -S --noconfirm nodejs npm
  else echo "Менеджер пакетов не распознан. Поставьте Node.js вручную и запустите снова."; exit 1; fi
fi
command -v node >/dev/null 2>&1 || { echo "Node.js недоступен."; exit 1; }
ok "Node $(node -v)"

say "Claude Code"
if ask "Установить/обновить Claude Code в ~/.local?"; then
  npm install -g --prefix "$HOME/.local" @anthropic-ai/claude-code && ok "Claude Code установлен"
  case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH"; echo "  Добавьте ~/.local/bin в PATH (например, в ~/.profile), если команды claude ещё нет.";; esac
fi

say "Скиллы с панели"
if [ -n "${NOA_BASE:-}" ] && ask "Скачать скиллы watch и learn?"; then
  mkdir -p "$HOME/.claude/skills"
  for s in watch learn; do
    [ -d "$HOME/.claude/skills/$s" ] || { curl -fsSL "$NOA_BASE/api/pc-access/skills/$s.tgz" | tar -xz -C "$HOME/.claude/skills" 2>/dev/null && ok "скилл $s" || echo "  скилл $s пропущен"; }
  done
fi

say "Отметка на панели"
if [ -n "${NOA_BASE:-}" ] && ask "Отправить на панель отметку «подключён» (ОС, архитектура, версия)?"; then
  curl -fsS -X POST -H 'Content-Type: application/json' -d "{\"os\":\"linux\",\"arch\":\"$(uname -m)\",\"version\":\"1\"}" "$NOA_BASE/api/pc-access/ping" >/dev/null 2>&1 && ok "готово" || echo "  не удалось"
fi

say "Вход в аккаунт Claude"
echo "  Подтвердите вход в браузере. Каждое действие Claude Code запрашивает подтверждение."
if ask "Запустить claude сейчас?"; then claude; fi
