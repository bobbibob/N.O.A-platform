#!/bin/bash
# Novus Ordo Agentum — доступ агентов к этому Mac (Claude Code)
# Запускается один раз в Терминале. Идемпотентно: можно запускать повторно.
# Что делает: ставит Homebrew (если нет) → Node (если нет) → Claude Code → платформенные скиллы → вход в твой аккаунт Claude.
set -euo pipefail

say() { printf '\n\033[1;36m» %s\033[0m\n' "$1"; }
ok()  { printf '  \033[1;32m✓\033[0m %s\n' "$1"; }

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Этот установщик для macOS. Текущая система: $(uname -s)"; exit 1
fi

# 1) Homebrew
if ! command -v brew >/dev/null 2>&1; then
  say "Устанавливаю Homebrew"
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
fi
# Подключаю brew к текущей сессии (Apple Silicon и Intel)
if [ -x /opt/homebrew/bin/brew ]; then eval "$(/opt/homebrew/bin/brew shellenv)"
elif [ -x /usr/local/bin/brew ]; then eval "$(/usr/local/bin/brew shellenv)"; fi
ok "Homebrew готов"

# 2) Node
if ! command -v node >/dev/null 2>&1; then
  say "Устанавливаю Node"
  brew install node
fi
ok "Node $(node -v)"

# 3) Claude Code
say "Устанавливаю Claude Code"
npm install -g @anthropic-ai/claude-code
ok "Claude Code $(claude --version 2>/dev/null || echo установлен)"

# 4) Платформенные скиллы с панели (без секретов; при ошибке тихо пропускаю)
SKILLS_DIR="$HOME/.claude/skills"
mkdir -p "$SKILLS_DIR"
if [ -n "${NOA_BASE:-}" ]; then
  for s in watch learn; do
    if [ ! -d "$SKILLS_DIR/$s" ]; then
      curl -fsSL "$NOA_BASE/api/pc-access/skills/$s.tgz" | tar -xz -C "$SKILLS_DIR" 2>/dev/null \
        && ok "скилл $s" || true
    fi
  done
fi
# Статус для панели: только платформа, архитектура, версия и время
if [ -n "${NOA_BASE:-}" ]; then
  curl -fsS -X POST -H 'Content-Type: application/json' \
    -d "{\"os\":\"mac\",\"arch\":\"$(uname -m)\",\"version\":\"1\"}" \
    "$NOA_BASE/api/pc-access/ping" >/dev/null 2>&1 || true
fi

say "Готово. Вхожу в твой аккаунт Claude"
echo "  В окне браузера подтверди вход — после этого агенты смогут работать на этом Mac."
echo "  Каждое действие Claude Code запрашивает подтверждение (как обычно)."
echo
claude
