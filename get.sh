#!/bin/bash
# N.O.A — установка одной командой на Linux (Debian/Ubuntu).
# Репозиторий публичный: токен не нужен. Если задан GH_TOKEN/GITHUB_TOKEN или есть gh — используется
# (меньше ограничений API); токен только для скачивания и нигде не сохраняется.
#
#   curl -fsSL https://raw.githubusercontent.com/bobbibob/N.O.A-platform/main/get.sh | bash
#   с gh:   gh api repos/bobbibob/N.O.A-platform/contents/get.sh -H 'Accept: application/vnd.github.raw' | bash
# Параметры установщика добавляйте после "bash -s --" (например: --target local --yes).
set -eu
REPO="bobbibob/N.O.A-platform"; REF="${NOA_REF:-main}"
T="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
if [ -z "$T" ] && command -v gh >/dev/null 2>&1; then T="$(gh auth token 2>/dev/null || true)"; fi
command -v curl >/dev/null 2>&1 || { echo "Нужен curl" >&2; exit 1; }
D="$(mktemp -d)"; trap 'rm -rf "$D"' EXIT
H=""; [ -n "$T" ] && H="Authorization: Bearer $T"
curl -fsSL ${H:+-H "$H"} -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/tarball/$REF" -o "$D/pkg.tgz" || { echo "Не скачался пакет $REPO@$REF: проверьте сеть (или задайте GH_TOKEN при лимите API)" >&2; exit 1; }
unset T H GH_TOKEN GITHUB_TOKEN
tar xzf "$D/pkg.tgz" -C "$D" && P="$(ls -d "$D"/*/ | head -1)"
[ -f "$P/install.sh" ] || { echo "В пакете нет install.sh" >&2; exit 1; }
SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"
if [ -r /dev/tty ] && ( : </dev/tty ) 2>/dev/null; then $SUDO sh "$P/install.sh" "$@" </dev/tty; else $SUDO sh "$P/install.sh" "$@" </dev/null; fi
