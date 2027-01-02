#!/bin/sh
# Novus Ordo Agentum — установка платформы на чистый Debian/Ubuntu одной командой.
#
#   sh install.sh <имя-сети> --host <домен-или-IP> [--host ...] [--admin <ses_id>] [--port 3080] [--tz Europe/Moscow]
#   sh install.sh --update    [<имя-сети>]       обновить код, сохранив настройки и данные
#   sh install.sh --uninstall [--purge --yes]    удалить службу и код (с --purge — и данные)
#
# Нужны: root, Debian/Ubuntu (apt), доступ в интернет. Node.js >= 20 и OpenCode установщик ставит сам.
# Дополнительно: --no-deps (ничего не ставить, только проверить), --no-systemd (без службы, для контейнера),
#   --fp <fingerprint> и --url <адрес> (включить автообновление), --node-version 22.11.0,
#   --local-model[=<модель>] (бесплатная модель на этом сервере: Ollama + qwen2.5:1.5b, без регистрации и ключей).
# Секретов в пакете нет: ключи, провайдеров и агентов задаёт мастер первого запуска.
set -eu

NET=""; PORT=3080; FP=""; UPD_URL="https://updates.example.invalid/"; TZ_NAME="UTC"; HOSTS=""; ADMINS=""
TARGET=""; SSHT=""; SSH_PORT="22"; SSH_KEY=""; SSH_HOST=""; SSH_USER=""; DRY=0; MODE=install; PURGE=0; YES=0; DEPS=1; SYSTEMD=1; NODE_VER="22.11.0"; LOCAL_MODEL=""; POS=0
while [ $# -gt 0 ]; do case "$1" in
  --host) HOSTS="$HOSTS $2"; shift 2;;
  --admin) ADMINS="$ADMINS $2"; shift 2;;
  --port) PORT="$2"; shift 2;;
  --fp) FP="$2"; shift 2;;
  --url) UPD_URL="$2"; shift 2;;
  --tz) TZ_NAME="$2"; shift 2;;
  --target) TARGET="$2"; shift 2;;
  --ssh) SSHT="$2"; shift 2;;
  --ssh-port) SSH_PORT="$2"; shift 2;;
  --ssh-key) SSH_KEY="$2"; shift 2;;
  --dry-run) DRY=1; shift;;
  --node-version) NODE_VER="$2"; shift 2;;
  --update) MODE=update; shift;;
  --uninstall) MODE=uninstall; shift;;
  --purge) PURGE=1; shift;;
  --yes) YES=1; shift;;
  --no-deps) DEPS=0; shift;;
  --no-systemd) SYSTEMD=0; shift;;
  --local-model) LOCAL_MODEL=qwen2.5:1.5b; shift;;
  --local-model=*) LOCAL_MODEL="${1#*=}"; shift;;
  -h|--help) sed -n '2,13p' "$0"; exit 0;;
  *) POS=$((POS+1)); case $POS in 1) NET="$1";; 2) PORT="$1";; 3) FP="$1";; esac; shift;;
esac; done

# ---------- первый выбор: локально или на VPS (SSH) ----------
HERE="$(cd "$(dirname "$0")" && pwd)"
# вопросы читаем с терминала, даже если скрипт запущен через конвейер (curl ... | bash)
TTY=""; if [ -t 0 ]; then TTY=/dev/stdin; elif [ -r /dev/tty ] && ( : </dev/tty ) 2>/dev/null; then TTY=/dev/tty; fi
ask() { printf '%s' "$1" >&2; read -r REPLY <"$TTY" || REPLY=""; }
if [ "$MODE" = install ] && [ -z "$TARGET" ]; then
  if [ -n "$TTY" ]; then
    ask 'Установить локально или на VPS-сервер?
  1) На VPS-сервер (по SSH)
  2) Локально, на этом компьютере
Выбор [1/2]: '
    case "$REPLY" in 1) TARGET=vps;; 2) TARGET=local;; *) echo "Нужно 1 или 2"; exit 1;; esac
  else TARGET=local; fi
fi
if [ "$MODE" = install ] && [ -z "$NET" ] && [ -n "$TTY" ]; then ask 'Имя вашей сети (латиница, например mynet): '; NET="$REPLY"; fi
# без терминала имя сети спросить нельзя — останавливаемся до установки зависимостей, с подсказкой для curl | bash
if [ "$MODE" = install ] && [ "$TARGET" = local ] && [ -z "$NET" ] && [ "$DRY" -ne 1 ]; then
  echo "ОШИБКА: укажите имя сети: curl -fsSL https://raw.githubusercontent.com/bobbibob/N.O.A-platform/main/get.sh | bash -s -- <имя-сети> (или sh install.sh <имя-сети> --host <домен>)" >&2; exit 1
fi
if [ "$TARGET" = vps ]; then
  [ -n "$NET" ] || { echo "Укажите имя сети: sh install.sh <имя-сети> --target vps --ssh user@host --host <домен>"; exit 1; }
  if [ -z "$SSHT" ] && [ -n "$TTY" ]; then
    ask 'SSH: адрес сервера (хост или IP): '; SSH_HOST="$REPLY"
    ask 'SSH: порт [22]: '; SSH_PORT="${REPLY:-22}"
    ask 'SSH: пользователь [root]: '; SSH_USER="${REPLY:-root}"
    ask 'SSH: вход по 1) ключу или 2) паролю [1/2]: '
    if [ "$REPLY" = 2 ]; then printf 'SSH: пароль (не показывается и не сохраняется): ' >&2; stty -echo <"$TTY" 2>/dev/null || true; read -r NOA_SSH_PASSWORD <"$TTY" || true; stty echo <"$TTY" 2>/dev/null || true; echo >&2; export NOA_SSH_PASSWORD
    else ask 'SSH: путь к файлу ключа (Enter — ключ по умолчанию из ~/.ssh): '; SSH_KEY="$REPLY"; fi
    SSHT="$SSH_USER@$SSH_HOST"
  fi
  [ -n "$SSHT" ] || { echo "Для VPS нужен --ssh user@host"; exit 1; }
  case "$SSHT" in *[!A-Za-z0-9_.@:-]*) echo "Недопустимый SSH-адрес"; exit 1;; esac
  case "$SSH_PORT" in ""|*[!0-9]*) echo "Недопустимый порт SSH"; exit 1;; esac
  case "$SSH_KEY" in *[!A-Za-z0-9_./~-]*) echo "Недопустимый путь к ключу"; exit 1;; esac
  RARGS="$NET --target local --port $PORT --tz $TZ_NAME"
  for h in $HOSTS; do RARGS="$RARGS --host $h"; done
  for a in $ADMINS; do RARGS="$RARGS --admin $a"; done
  [ -n "$FP" ] && RARGS="$RARGS --fp $FP --url $UPD_URL"
  [ -n "$LOCAL_MODEL" ] && RARGS="$RARGS --local-model=$LOCAL_MODEL"
  if [ "$DRY" -eq 1 ]; then echo "DRY: ssh -p $SSH_PORT $SSHT -> sh install.sh $RARGS"; exit 0; fi
  if ! command -v ssh >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1 && [ "$(id -u)" -eq 0 ]; then DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq openssh-client; fi
  command -v ssh >/dev/null 2>&1 || { echo "Не найден ssh"; exit 1; }
  SSHOPT="-p $SSH_PORT -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30"
  [ -z "$SSH_KEY" ] || SSHOPT="$SSHOPT -i $SSH_KEY"
  SSHRUN="ssh"
  if [ -n "${NOA_SSH_PASSWORD:-}" ]; then
    if ! command -v sshpass >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1 && [ "$(id -u)" -eq 0 ]; then DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sshpass; fi
    command -v sshpass >/dev/null 2>&1 || { echo "Для входа по паролю нужен sshpass (apt install sshpass) или используйте ключ"; exit 1; }
    SSHPASS="$NOA_SSH_PASSWORD"; export SSHPASS; SSHRUN="sshpass -e ssh"
  fi
  # на сервере: от root — напрямую, от обычного пользователя — через sudo без пароля
  REMOTE="rm -rf /tmp/noa-pkg && mkdir -p /tmp/noa-pkg && tar -C /tmp/noa-pkg -xzf - && cd /tmp/noa-pkg && if [ \"\$(id -u)\" -eq 0 ]; then sh install.sh $RARGS; else sudo -n sh install.sh $RARGS; fi"
  tar -C "$HERE" -czf - . | $SSHRUN $SSHOPT "$SSHT" "$REMOTE"
  exit $?
fi
[ "$DRY" -eq 1 ] && { echo "DRY: local install ok, net=$NET port=$PORT"; exit 0; }

say() { printf '\n== %s\n' "$*"; }
die() { printf 'ОШИБКА: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "запустите от root (sudo sh install.sh ...)"
UNIT=/etc/systemd/system/noa-web.service
CODE_DIRS="dubbing_web noa-engine brand task_board social_media noa-autoupd"
HAS_SYSTEMD=0; [ "$SYSTEMD" -eq 1 ] && [ -d /run/systemd/system ] && HAS_SYSTEMD=1

# ---------- удаление ----------
if [ "$MODE" = uninstall ]; then
  say "Удаление N.O.A"
  if [ "$PURGE" -eq 1 ] && [ "$YES" -ne 1 ]; then die "--purge удалит настройки, ключи и данные платформы; добавьте --yes, если это точно нужно"; fi
  if [ -e "$UNIT" ]; then systemctl disable --now noa-web.service 2>/dev/null || true; rm -f "$UNIT"; systemctl daemon-reload 2>/dev/null || true; fi
  if [ -f /opt/noa/noa-run.pid ]; then kill "$(cat /opt/noa/noa-run.pid)" 2>/dev/null || true; rm -f /opt/noa/noa-run.pid; fi
  for d in $CODE_DIRS; do rm -rf "/opt/noa/$d"; done
  rm -f /opt/noa/noa-run.sh
  if [ "$PURGE" -eq 1 ]; then
    rm -rf /root/.noa /root/.config/noa /opt/noa/status /opt/noa/AGENTS.md /srv/noa-catalog
    echo "Код и данные удалены. Node.js и OpenCode не тронуты."
  else
    echo "Код и служба удалены. Данные сохранены: /root/.noa, /root/.config/noa, /opt/noa/status, /srv/noa-catalog."
    echo "Полностью: sh install.sh --uninstall --purge --yes"
  fi
  exit 0
fi

# ---------- зависимости ----------
node_ok() { command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0])>=20?0:1)' 2>/dev/null; }
if [ "$DEPS" -eq 1 ]; then
  say "Зависимости"
  command -v apt-get >/dev/null 2>&1 || die "нужен apt (Debian/Ubuntu). На другой системе поставьте Node.js >= 20 и OpenCode сами и запустите с --no-deps"
  export DEBIAN_FRONTEND=noninteractive
  NEED=""; for p in curl ca-certificates tar gzip; do dpkg -s "$p" >/dev/null 2>&1 || NEED="$NEED $p"; done
  if [ -n "$NEED" ]; then apt-get update -qq && apt-get install -y -qq $NEED; fi
  if ! node_ok; then
    case "$(uname -m)" in x86_64) A=x64;; aarch64|arm64) A=arm64;; *) die "архитектура $(uname -m) не поддерживается установщиком; поставьте Node.js >= 20 сами и добавьте --no-deps";; esac
    T="node-v$NODE_VER-linux-$A"; TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
    echo "Node.js $NODE_VER ($A) -> /opt/node$(echo "$NODE_VER" | cut -d. -f1)"
    curl -fsSL "https://nodejs.org/dist/v$NODE_VER/$T.tar.gz" -o "$TMP/node.tgz" || die "не скачался Node.js (нет интернета?)"
    curl -fsSL "https://nodejs.org/dist/v$NODE_VER/SHASUMS256.txt" -o "$TMP/SUMS" || die "не скачались контрольные суммы Node.js"
    ( cd "$TMP" && grep " $T.tar.gz\$" SUMS | sed "s| $T.tar.gz| node.tgz|" | sha256sum -c - >/dev/null ) || die "контрольная сумма Node.js не совпала"
    DST="/opt/node$(echo "$NODE_VER" | cut -d. -f1)"; mkdir -p "$DST"; tar xzf "$TMP/node.tgz" -C "$DST" --strip-components=1
    for b in node npm npx; do ln -sf "$DST/bin/$b" "/usr/local/bin/$b"; done
    hash -r 2>/dev/null || true
  fi
  node_ok || die "Node.js >= 20 не найден"
  if ! command -v opencode >/dev/null 2>&1; then
    echo "OpenCode: npm install -g opencode-ai"
    npm install -g opencode-ai >/tmp/noa-opencode-install.log 2>&1 || echo "ВНИМАНИЕ: OpenCode не установился (опционально) — чат будет «Нет связи», остальная платформа работает." >&2
    OB="$(npm prefix -g)/bin/opencode"; [ -x "$OB" ] && [ "$OB" != /usr/local/bin/opencode ] && ln -sf "$OB" /usr/local/bin/opencode
    hash -r 2>/dev/null || true
  fi
fi
node_ok || die "нужен Node.js >= 20 (или уберите --no-deps)"
command -v opencode >/dev/null 2>&1 || echo "OpenCode не найден (опционально): чат будет «Нет связи», платформа работает. Установка: npm install -g opencode-ai." >&2
if command -v opencode >/dev/null 2>&1; then echo "Node.js $(node -v), OpenCode $(opencode --version 2>/dev/null | head -1)"; else echo "Node.js $(node -v); OpenCode не установлен (опционально)"; fi

# ---------- локальная модель (--local-model): бесплатно, без регистрации ----------
ollama_up() { curl -fsS -m 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; }
if [ -n "$LOCAL_MODEL" ]; then
  say "Локальная модель: Ollama + $LOCAL_MODEL"
  case "$LOCAL_MODEL" in *[!A-Za-z0-9_.:/-]*) die "имя модели: латиница, цифры и . : / - _";; esac
  if ! command -v ollama >/dev/null 2>&1; then
    command -v zstd >/dev/null 2>&1 || { apt-get update -qq && apt-get install -y -qq zstd; } >/dev/null 2>&1 || true
    curl -fsSL https://ollama.com/install.sh | sh >/tmp/noa-ollama-install.log 2>&1 || { tail -5 /tmp/noa-ollama-install.log >&2; die "не установилась Ollama (журнал: /tmp/noa-ollama-install.log)"; }
    hash -r 2>/dev/null || true
    # без видеокарты NVIDIA/AMD библиотеки CUDA/ROCm (~2.5 ГБ) не нужны
    if ! command -v nvidia-smi >/dev/null 2>&1 && [ ! -e /dev/kfd ]; then rm -rf /usr/local/lib/ollama/cuda_v* /usr/local/lib/ollama/rocm 2>/dev/null || true; fi
  fi
  # системный промпт агентов OpenCode длинный: окно 16K вместо стандартного 4K, иначе маленькая модель теряет инструкции
  if [ "$HAS_SYSTEMD" -eq 1 ] && [ -f /etc/systemd/system/ollama.service ]; then
    # Nice=10: модель на процессоре занимает все ядра — панель и служба OpenCode должны отвечать раньше неё
    mkdir -p /etc/systemd/system/ollama.service.d
    printf '[Service]\nEnvironment=OLLAMA_CONTEXT_LENGTH=16384\nNice=10\n' > /etc/systemd/system/ollama.service.d/noa.conf
    systemctl daemon-reload; systemctl enable ollama.service >/dev/null 2>&1 || true; systemctl restart ollama.service
  elif ! ollama_up; then
    OLLAMA_CONTEXT_LENGTH=16384 nohup nice -n 10 ollama serve </dev/null >>/var/log/ollama.log 2>&1 &
  fi
  i=0; while ! ollama_up && [ $i -lt 30 ]; do i=$((i+1)); sleep 1; done
  ollama_up || die "Ollama не запустилась (журнал: journalctl -u ollama или /var/log/ollama.log)"
  echo "Скачиваю $LOCAL_MODEL (около 1 ГБ для qwen2.5:1.5b)…"
  ollama pull "$LOCAL_MODEL" >/tmp/noa-ollama-pull.log 2>&1 || { tail -3 /tmp/noa-ollama-pull.log >&2; die "Ollama не скачала $LOCAL_MODEL"; }
  echo "Готово: в мастере на шаге «Модель» выберите «Ollama на этом сервере» и нажмите «Проверить и подключить»."
fi

# ---------- обновление ----------
if [ "$MODE" = update ]; then
  say "Обновление N.O.A"
  [ -d /opt/noa/dubbing_web ] || die "платформа не установлена (нет /opt/noa/dubbing_web)"
  BK=/root/noa-backups; mkdir -p "$BK"; STAMP="$(date -u +%Y%m%d-%H%M%S)"
  ( cd /opt/noa && tar czf "$BK/code-$STAMP.tar.gz" $(for d in $CODE_DIRS; do [ -e "$d" ] && echo "$d"; done) )
  echo "Копия прежнего кода: $BK/code-$STAMP.tar.gz"
  cp -a "$HERE/root/vid/." /opt/noa/
  cp -a "$HERE/srv/noa-catalog/." /srv/noa-catalog/ 2>/dev/null || true
  # настройки (/root/.config/noa), модули и данные (/root/.noa, /opt/noa/status) не трогаем
  if [ -e "$UNIT" ]; then systemctl restart noa-web.service; elif [ -x /opt/noa/noa-run.sh ]; then
    [ -f /opt/noa/noa-run.pid ] && kill "$(cat /opt/noa/noa-run.pid)" 2>/dev/null || true; sleep 1; /opt/noa/noa-run.sh
  fi
  MODE=check
fi

# ---------- установка ----------
if [ "$MODE" = install ]; then
  [ -n "$NET" ] || die "укажите имя сети: sh install.sh <имя-сети> --host <домен>"
  case "$NET" in *[!A-Za-z0-9_-]*) die "имя сети: только латиница, цифры, - и _";; esac
  [ ! -e /opt/noa/dubbing_web ] || die "/opt/noa/dubbing_web уже есть. Для обновления: sh install.sh --update; для чистой установки сначала: sh install.sh --uninstall"
  say "Установка сети «$NET»"
  mkdir -p /opt/noa /root/.config/noa /root/.noa /srv/noa-catalog /opt/noa/status
  cp -a "$HERE/root/vid/." /opt/noa/
  cp -a "$HERE/srv/noa-catalog/." /srv/noa-catalog/
  [ -e /root/.noa/modules ] || cp -a "$HERE/noa-home/." /root/.noa/
  chmod 700 /root/.config/noa
  # network.json: мастер включается, пока completed != true. Файл создаётся один раз.
  if [ ! -e /root/.config/noa/network.json ]; then
    NET="$NET" HOSTS="$HOSTS" ADMINS="$ADMINS" TZ_NAME="$TZ_NAME" PORT="$PORT" node -e '
      const e=process.env, list=v=>String(v||"").split(/\s+/).filter(Boolean);
      let hosts=[...new Set(list(e.HOSTS))];
      const isIp=h=>/^\d{1,3}(\.\d{1,3}){3}$/.test(h)||h.includes(":");
      // NAT/приватные адреса (10.x, 172.16-31.x, 192.168.x, 100.64-127.x CGNAT, 169.254.x) не публикуем:
      // снаружи они недостижимы, а их запись в allowedHosts не даёт зайти по реальному внешнему IP.
      const isPrivate=ip=>{
        const o=ip.split(".").map(Number);
        if (o.length!==4||o.some(n=>Number.isNaN(n))) return true;
        return o[0]===10||(o[0]===172&&o[1]>=16&&o[1]<=31)||(o[0]===192&&o[1]===168)||(o[0]===100&&o[1]>=64&&o[1]<=127)||(o[0]===169&&o[1]===254);
      };
      if (!hosts.length) {
        const os=require("os");
        const nic=Object.values(os.networkInterfaces()).flat().find(x=>x&&x.family==="IPv4"&&!x.internal&&!isPrivate(x.address));
        if (nic) hosts=[nic.address];
      }
      const origin=hosts.length?(isIp(hosts[0])?"http://"+hosts[0]+":"+e.PORT:"https://"+hosts[0]):"http://127.0.0.1:"+e.PORT;
      const cfg={networkId:e.NET,origin,allowedHosts:hosts,adminAgentIds:list(e.ADMINS),timezone:e.TZ_NAME,completed:false,revision:0};
      require("fs").writeFileSync("/root/.config/noa/network.json",JSON.stringify(cfg,null,2)+"\n",{mode:0o600});'
  fi
  ENVL="NODE_ENV=production PORT=$PORT HOST=0.0.0.0 NOA_NETWORK=$NET NOA_MODULES_HOME=/root/.noa DUBBING_STATUS_DIR=/opt/noa/status"
  NODE_BIN="$(command -v node)"
  # скрипт ручного запуска (контейнер без systemd)
  cat > /opt/noa/noa-run.sh <<EOF
#!/bin/sh
# Ручной запуск без systemd; остановка: kill \$(cat /opt/noa/noa-run.pid)
trap '' HUP  # до fork: иначе закрытие терминала убивает супервизор раньше его собственного trap
cd /opt/noa/dubbing_web
# цикл-супервизор вместо systemd Restart=always: мастер first-run после complete
# завершает процесс, и без перезапуска сайт остался бы лежать
(
  trap '' HUP
  trap 'kill \$c \$o 2>/dev/null; exit 0' TERM INT
  # Ollama (--local-model) без systemd тоже держим здесь
  ( while :; do if command -v ollama >/dev/null 2>&1 && ! curl -fsS -m 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then OLLAMA_CONTEXT_LENGTH=16384 nohup nice -n 10 ollama serve </dev/null >>/var/log/ollama.log 2>&1 & fi; sleep 30; done ) &
  o=\$!
  while :; do
    env $ENVL $NODE_BIN /opt/noa/dubbing_web/server.mjs >>/var/log/noa-web.log 2>&1 &
    c=\$!
    wait \$c
    sleep 5
  done
) </dev/null >/dev/null 2>&1 &
echo \$! > /opt/noa/noa-run.pid
EOF
  chmod 755 /opt/noa/noa-run.sh
  # OpenCode — опциональная зависимость чата (вариант б). Публичная сборка НЕ поднимает службу
  # OpenCode: в пакете opencode-ai нет интеграции службы платформы, поэтому без запущенной службы
  # чат показывает «Нет связи». Остальная платформа устанавливается и работает полностью.
  if command -v opencode >/dev/null 2>&1; then
    echo "OpenCode найден (опционально). Служба запускается вручную: opencode serve. Без неё чат «Нет связи», платформа работает."
  else
    echo "OpenCode не установлен (опционально). Установка: npm install -g opencode-ai, запуск: opencode serve. Без него чат «Нет связи», платформа работает."
  fi
  if [ "$HAS_SYSTEMD" -eq 1 ]; then
    cat > "$UNIT" <<EOF
[Unit]
Description=Novus Ordo Agentum web ($NET)
After=network-online.target
[Service]
WorkingDirectory=/opt/noa/dubbing_web
ExecStart=$NODE_BIN /opt/noa/dubbing_web/server.mjs
Environment=$ENVL
Restart=always
RestartSec=5
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload; systemctl enable --now noa-web.service
  else
    echo "systemd недоступен — служба не создана, запускаю вручную (/opt/noa/noa-run.sh)."
    /opt/noa/noa-run.sh
  fi
  if [ -n "$FP" ]; then sh /opt/noa/noa-autoupd/vps2-kit/install.sh "$NET" /opt/noa/dubbing_web "$FP" "$UPD_URL"
  else echo "Автообновление не включено: передайте --fp <fingerprint> и --url <адрес> (fingerprint получают у издателя пакета, не из архива)."; fi
fi

# ---------- проверка ----------
say "Проверка"
PORT_NOW="$PORT"; [ -f /root/.config/noa/network.json ] || true
OK=0; i=0
while [ $i -lt 40 ]; do
  CODE="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT_NOW/" 2>/dev/null || true)"
  case "$CODE" in 200|301|302|401|403) OK=1; break;; esac
  i=$((i+1)); sleep 1
done
if [ "$OK" -eq 1 ]; then echo "Платформа отвечает (HTTP $CODE) на 127.0.0.1:$PORT_NOW."
else echo "ВНИМАНИЕ: платформа не ответила за 40 с. Журнал: journalctl -u noa-web -n 50 (или /var/log/noa-web.log)." >&2; exit 1; fi
echo
echo "Готово. Откройте https://<ваш --host> (или http://127.0.0.1:$PORT_NOW/ через ssh-туннель): запустится мастер первичной настройки."
echo "После шага «Готово» платформа сама перезапустится в рабочем режиме. Каталог модулей: /presentation/catalog.html"
echo "Обновление: sh install.sh --update   Удаление: sh install.sh --uninstall"
