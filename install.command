#!/bin/bash
# N.O.A для macOS: двойной щелчок в Finder или `bash install.command`.
# Первый выбор: VPS (SSH) или этот компьютер (через Docker Desktop).
set -eu
cd "$(dirname "$0")"
NET="noa"; PORT=3080; TARGET=""; SSHT=""; CHECK=0; EXTRA=()
while [ $# -gt 0 ]; do case "$1" in
  --target) TARGET="$2"; shift 2;;
  --ssh) SSHT="$2"; shift 2;;
  --net) NET="$2"; shift 2;;
  --port) PORT="$2"; shift 2;;
  --check) CHECK=1; shift;;
  --host|--admin|--tz|--fp|--url) EXTRA+=("$1" "$2"); shift 2;;
  *) echo "Неизвестный параметр: $1"; exit 1;;
esac; done
[ "$(uname -s)" = Darwin ] || echo "Внимание: скрипт рассчитан на macOS (сейчас $(uname -s))."
if [ -z "$TARGET" ]; then
  if [ -t 0 ]; then printf 'Куда ставить N.O.A?\n  1) VPS (SSH)\n  2) Этот компьютер\nВыбор [1/2]: '; read -r A
    case "$A" in 1) TARGET=vps;; 2) TARGET=local;; *) echo "Нужно 1 или 2"; exit 1;; esac
  else echo "Укажите --target vps --ssh user@host или --target local"; exit 1; fi
fi
case "$TARGET" in
  vps)
    [ -n "$SSHT" ] || { printf 'SSH-адрес сервера (user@host): '; read -r SSHT; }
    [ "$CHECK" -eq 1 ] && EXTRA+=(--dry-run)
    exec sh ./install.sh "$NET" --target vps --ssh "$SSHT" --port "$PORT" ${EXTRA[@]+"${EXTRA[@]}"} ;;
  local)
    if ! command -v docker >/dev/null 2>&1; then
      echo "Для режима «этот компьютер» нужен Docker Desktop: https://www.docker.com/products/docker-desktop/"
      [ "$CHECK" -eq 1 ] && { echo "CHECK: docker не найден (это нормально для проверки)"; exit 0; }
      exit 1
    fi
    [ "$CHECK" -eq 1 ] && { echo "CHECK: local ok, docker найден, net=$NET port=$PORT"; exit 0; }
    docker build -t "noa-$NET" --build-arg "NET=$NET" . 
    docker rm -f "noa-$NET" >/dev/null 2>&1 || true
    docker run -d --name "noa-$NET" --restart unless-stopped -p "127.0.0.1:$PORT:3080" -v "noa-$NET-cfg:/root/.config/noa" -v "noa-$NET-home:/root/.noa" -v "noa-$NET-status:/opt/noa/status" "noa-$NET"
    echo "Готово. Откройте http://127.0.0.1:$PORT/ — запустится мастер первичной настройки." ;;
  *) echo "--target: vps или local"; exit 1;;
esac
