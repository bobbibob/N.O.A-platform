#!/bin/bash
# NOA: окно рестарта веба для ЛЮБОЙ сети. Запускает ТОЛЬКО главный агент сети (по заявкам из restart-requests.jsonl).
# Условия: пауза активных агентов → ожидание простоя до WAIT (деф. 90 с) → рестарт → проверка http → resume → push.
# ENV (обязательно NOA_MAIN_ID — id главного агента-отправителя):
#   NOA_MAIN_ID  NOA_SERVICE (деф. alina-dubbing-web)  NOA_URL (деф. http://127.0.0.1:3000)  NOA_AGENTS (id через пробел — кого ставить на паузу/продолжать)
#   NOA_REQ (деф. /root/.noa/restart-requests.jsonl)  NOA_LOG (деф. /root/.noa/pause-restart.log)  WAIT (деф. 90)  NOA_UNIT (деф. noa-pause-restart)  NOA_FORCE=1 (без заявок)  NOA_OPENCODE_RELOAD=0 (отключить opencode reload; по умолчанию делается, если opencode установлен)
# Запуск: bash pause-restart-resume.sh   (сам перезапускается как systemd-run --unit=$NOA_UNIT --collect)
# Конфиг сети (необязательный): NOA_CONF (деф. /root/.noa/restart.conf) — строки KEY=VALUE (NOA_MAIN_ID, NOA_AGENTS, NOA_SERVICE, NOA_URL, NOA_REQ, NOA_LOG, WAIT). ENV имеет приоритет.
# NOA_DRY=1 — сухой прогон: пишет шаги в лог, НИЧЕГО не рестартует и не шлёт.
set -u
CONF="${NOA_CONF:-/root/.noa/restart.conf}"
if [ -r "$CONF" ]; then while IFS='=' read -r k v; do case "$k" in NOA_MAIN_ID|NOA_AGENTS|NOA_SERVICE|NOA_URL|NOA_REQ|NOA_LOG|NOA_UNIT|WAIT) [ -z "${!k:-}" ] && export "$k"="${v%\"}" ;; esac; done < <(sed -e 's/^ *//' -e 's/=\"/=/' "$CONF" | grep -E '^[A-Z_]+='); fi
SERVICE="${NOA_SERVICE:-alina-dubbing-web}"; URL="${NOA_URL:-http://127.0.0.1:3000}"; MAIN="${NOA_MAIN_ID:?нужен NOA_MAIN_ID}"
REQ="${NOA_REQ:-/root/.noa/restart-requests.jsonl}"; LOG="${NOA_LOG:-/root/.noa/pause-restart.log}"; UNIT="${NOA_UNIT:-noa-pause-restart}"; WAIT="${WAIT:-90}"
mkdir -p "$(dirname "$LOG")"
if [ -z "${INVOCATION_ID:-}" ] && command -v systemd-run >/dev/null; then
  exec systemd-run --unit="$UNIT" --collect --setenv=NOA_MAIN_ID="$MAIN" --setenv=NOA_SERVICE="$SERVICE" --setenv=NOA_URL="$URL" --setenv=NOA_AGENTS="${NOA_AGENTS:-}" \
    --setenv=NOA_REQ="$REQ" --setenv=NOA_LOG="$LOG" --setenv=WAIT="$WAIT" --setenv=NOA_FORCE="${NOA_FORCE:-}" --setenv=NOA_UNIT="$UNIT" --setenv=NOA_DRY="${NOA_DRY:-}" "$(readlink -f "$0")"
fi
PEND=$(python3 - "$REQ" <<'P'
import json,sys
n=0
try:
    for l in open(sys.argv[1]):
        try: r=json.loads(l)
        except Exception: continue
        if r.get("status")=="pending": n+=1
except FileNotFoundError: pass
print(n)
P
)
[ "$PEND" -gt 0 ] || [ "${NOA_FORCE:-}" = 1 ] || { echo "$(date -u +%T) нет заявок на рестарт" >> "$LOG"; exit 0; }
send() { [ "${NOA_DRY:-}" = 1 ] && { echo dry; return; }; python3 - "$URL" "$MAIN" "$1" "$2" <<'P'
import json,sys,urllib.request,uuid
url,frm,to,text=sys.argv[1:5]
d=json.dumps({"from_id":frm,"to_id":to,"request_id":str(uuid.uuid4()),"text":text},ensure_ascii=False).encode()
rq=urllib.request.Request(url+"/api/chat/agents/message",d,{"Content-Type":"application/json","Origin":url})
try: print(urllib.request.urlopen(rq,timeout=10).status)
except Exception as e: print("err",e)
P
}
echo "$(date -u +%T) старт: заявок $PEND" >> "$LOG"
for a in ${NOA_AGENTS:-}; do echo "$(date -u +%T) pause $a: $(send "$a" "Окно рестарта веба: поставьте работу на паузу в безопасной точке и ничего не запускайте. Продолжите после сообщения «продолжайте».")" >> "$LOG"; done
how="по таймауту ${WAIT} с"
for i in $(seq 1 $((WAIT/5))); do
  MP=$(systemctl show "$SERVICE" -p MainPID --value)
  if [ -z "$(ps --ppid "$MP" --no-headers -o pid 2>/dev/null)" ]; then sleep 10; [ -z "$(ps --ppid "$MP" --no-headers -o pid 2>/dev/null)" ] && { how="простой"; break; }; fi
  sleep 5
done
# T-172: не рестартовать, пока есть недоставленные/свежие человеческие chat-сообщения (queued или running моложе 5 мин) — иначе они уходят в redelivery (rr=1) и ждут минуты. Не больше CHATWAIT (деф. 60) с сверх WAIT; NOA_CHATDIR — каталог транскриптов.
CHATDIR="${NOA_CHATDIR:-/root/.config/noa/web-chat-sessions.json.claude}"
pend_chat(){ python3 - "$CHATDIR" <<'PY' 2>/dev/null || echo 0
import sys,json,glob,time
n=0; now=time.time()*1000
for f in glob.glob(sys.argv[1]+'/ses_*.json'):
    try: t=json.load(open(f))
    except Exception: continue
    for m in t.get('messages',[])[-40:]:
        if m.get('role')=='user' and m.get('kind')=='chat' and (m.get('status')=='queued' or (m.get('status')=='running' and now-(m.get('created') or 0)<300000)): n+=1
print(n)
PY
}
for i in $(seq 1 $((${CHATWAIT:-60}/5))); do [ "$(pend_chat)" = 0 ] && break; [ "$i" = 1 ] && echo "$(date -u +%T) жду доставки chat-сообщений: $(pend_chat)" >> "$LOG"; sleep 5; done
echo "$(date -u +%T) рестарт ($how)" >> "$LOG"
if [ "${NOA_DRY:-}" = 1 ]; then echo "$(date -u +%T) DRY: restart $SERVICE пропущен" >> "$LOG"; else curl -s -o /dev/null -X POST "$URL/api/internal/restart-signal"; sleep 2; systemctl restart "$SERVICE"; fi
c=000; for j in $(seq 1 100); do c=$(curl -s -o /dev/null -w "%{http_code}" "$URL/"); [ "$c" = 200 ] && break; sleep 0.3; done
echo "$(date -u +%T) http $c" >> "$LOG"
[ "${NOA_DRY:-}" != 1 ] && [ "${NOA_OPENCODE_RELOAD:-auto}" != 0 ] && command -v opencode >/dev/null && echo "$(date -u +%T) opencode reload: $(timeout 30 opencode reload 2>&1 | tail -1)" >> "$LOG"
for a in ${NOA_AGENTS:-}; do echo "$(date -u +%T) resume $a: $(send "$a" "Веб перезапущен ($how, http $c). Пауза окончена — продолжайте работу. Ответа не требуется — не отвечайте «принято».")" >> "$LOG"; done
python3 - "$REQ" <<'P'
import json,sys,time
f=sys.argv[1]; out=[]
try:
    for l in open(f):
        try: r=json.loads(l)
        except Exception: continue
        if r.get("status")=="pending": r["status"]="done"; r["doneAt"]=time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime())
        out.append(json.dumps(r,ensure_ascii=False))
except FileNotFoundError: pass
open(f,"w").write("\n".join(out)+("\n" if out else ""))
P
body="Веб перезапущен ($how), http $c"
[ "${NOA_DRY:-}" = 1 ] && { echo "$(date -u +%T) DRY: готово" >> "$LOG"; exit 0; }
# push не отправляем (решение владельца 07.11 «только если нужен я»): только $LOG и push-audit.log.
python3 - "Веб перезапущен" "$body" "" "noa-pause-restart" <<'PY' >> "$LOG" 2>&1 || true
import json,os,sys,time
t,b,u,src=(sys.argv[1:]+["","","",""])[:4]
text="[SUPPRESSED] "+src+": "+t+": "+b+((" "+u) if u else "")
open(os.environ.get("NOA_PUSH_AUDIT_LOG","/opt/noa/status/push-audit.log"),"a").write(json.dumps({"time":time.strftime("%Y-%m-%dT%H:%M:%S.000Z",time.gmtime()),"agent_id":"script:"+src,"urgent":False,"text":text[:200]},ensure_ascii=False)+"\n")
print(time.strftime("%H:%M:%S",time.gmtime())+" push SUPPRESSED (только координатор шлёт push): "+t)
PY
echo "$(date -u +%T) готово" >> "$LOG"
