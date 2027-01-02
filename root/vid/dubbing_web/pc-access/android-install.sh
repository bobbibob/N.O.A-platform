#!/data/data/com.termux/files/usr/bin/bash
# Novus Ordo Agentum — доступ агентов к этому Android-устройству через Termux (Claude Code).
# Секретов здесь нет. Каждый шаг спрашивает подтверждение. Идемпотентно.
# ОГРАНИЧЕНИЯ: Termux — это терминал, а не полный рабочий стол; Claude Code работает здесь в текстовом режиме
# и видит только файлы Termux (и общую память после termux-setup-storage). Управлять другими приложениями он не может.
set -euo pipefail
say() { printf '\n\033[1;36m» %s\033[0m\n' "$1"; }
ok()  { printf '  \033[1;32m✓\033[0m %s\n' "$1"; }
ask() { local a; read -r -p "$1 [Enter/y = да, n = нет] " a </dev/tty; [[ -z "$a" || "$a" =~ ^[yYдД] ]]; }
[ -n "${TERMUX_VERSION:-}" ] || [ -d /data/data/com.termux ] || { echo "Это установщик для Termux на Android (Termux из F-Droid)."; exit 1; }
NOA_BASE="${NOA_BASE:-}"
echo "Будет сделано (каждый шаг — с подтверждения): pkg install nodejs, Claude Code (npm), скиллы watch/learn, отметка «подключён» на панели, вход в Claude."
ask "Продолжить?" || { echo "Отменено."; exit 1; }
say "Node.js"; command -v node >/dev/null || { ask "pkg install nodejs?" && pkg install -y nodejs || exit 1; }; ok "Node $(node -v)"
say "Claude Code"; if ask "Установить/обновить Claude Code (npm install -g)?"; then npm install -g @anthropic-ai/claude-code && ok "готово"; fi
say "Скиллы с панели"
if [ -n "$NOA_BASE" ] && ask "Скачать скиллы watch и learn?"; then
  mkdir -p "$HOME/.claude/skills"
  for s in watch learn; do [ -d "$HOME/.claude/skills/$s" ] || { curl -fsSL "$NOA_BASE/api/pc-access/skills/$s.tgz" | tar -xz -C "$HOME/.claude/skills" 2>/dev/null && ok "скилл $s" || echo "  скилл $s пропущен"; }; done
fi
say "Отметка на панели"
if [ -n "$NOA_BASE" ] && ask "Отправить на панель отметку «подключён» (ОС, архитектура, версия)?"; then
  curl -fsS -X POST -H 'Content-Type: application/json' -d "{\"os\":\"android\",\"arch\":\"$(uname -m)\",\"version\":\"1\"}" "$NOA_BASE/api/pc-access/ping" >/dev/null 2>&1 && ok "готово" || echo "  не удалось"
fi
say "Вход в аккаунт Claude"; if ask "Запустить claude сейчас?"; then claude; fi
