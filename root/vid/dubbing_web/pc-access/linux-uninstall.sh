#!/bin/bash
# Novus Ordo Agentum — отключение доступа агентов к этому Linux-компьютеру. Секретов нет.
ask() { local a; read -r -p "$1 [Enter/y = да, n = нет] " a </dev/tty; [[ -z "$a" || "$a" =~ ^[yYдД] ]]; }
echo "Будет сделано (каждый шаг — с подтверждения): удаление Claude Code из ~/.local, скиллов watch/learn и отметки на панели. Node.js не удаляется."
ask "Удалить Claude Code?" && npm rm -g --prefix "$HOME/.local" @anthropic-ai/claude-code
ask "Удалить скиллы watch и learn?" && rm -rf "$HOME/.claude/skills/watch" "$HOME/.claude/skills/learn"
if [ -n "${NOA_BASE:-}" ] && ask "Снять отметку «подключён» на панели?"; then
  curl -fsS -X POST -H 'Content-Type: application/json' -d '{"os":"linux"}' "$NOA_BASE/api/pc-access/revoke" >/dev/null 2>&1 && echo "  ✓ отметка снята" || echo "  не удалось"
fi
echo "Готово."
