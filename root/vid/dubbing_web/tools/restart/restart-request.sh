#!/bin/bash
# NOA: заявка на рестарт веба. Агент ТОЛЬКО подаёт заявку — сам ничего не перезапускает.
# Использование: restart-request.sh "<причина>"   (ENV: NOA_REQ — файл заявок, деф. /root/.noa/restart-requests.jsonl; AGENT_NAME)
set -eu
REQ="${NOA_REQ:-/root/.noa/restart-requests.jsonl}"
REASON="${1:?укажите причину: restart-request.sh \"<причина>\"}"
mkdir -p "$(dirname "$REQ")"
python3 - "$REQ" "${AGENT_NAME:-agent}" "$REASON" <<'P'
import json,sys,time,uuid
f,agent,reason=sys.argv[1:4]
rec={"id":uuid.uuid4().hex[:12],"at":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),"agent":agent,"reason":reason,"status":"pending"}
open(f,"a").write(json.dumps(rec,ensure_ascii=False)+"\n"); print("заявка принята:",rec["id"],"— рестарт запустит главный агент сети")
P
