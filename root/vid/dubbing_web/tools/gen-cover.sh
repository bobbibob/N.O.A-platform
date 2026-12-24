#!/bin/bash
# the media agent's cover pipeline (quota «Обложки медиа-агента», 75 % of the daily limit): a picture for a cover, saved to a file.
# Usage: tools/gen-cover.sh <out.jpg> <landscape|square|portrait> "<prompt, Russian or English>"
# The call key is read from a protected file and never printed; the answer (without the picture) goes to stderr.
set -eu
out="$1"; format="${2:-landscape}"; prompt="$3"
key_file="${GEN_KEY_FILE:-/root/.config/noa/gen-key-daniil}"
python3 - "$out" "$format" "$prompt" "$key_file" <<'PY'
import json, sys, base64, urllib.request, urllib.error
out, fmt, prompt, key_file = sys.argv[1:5]
key = open(key_file).read().strip()
req = urllib.request.Request('http://127.0.0.1:3000/api/generate/cover', data=json.dumps({'prompt': prompt, 'format': fmt}).encode(),
                             headers={'Content-Type': 'application/json', 'X-Generation-Key': key}, method='POST')
try:
    data = json.load(urllib.request.urlopen(req, timeout=150))
except urllib.error.HTTPError as e:
    print(json.load(e).get('error', f'HTTP {e.code}'), file=sys.stderr); sys.exit(1)
open(out, 'wb').write(base64.b64decode(data.pop('image_base64')))
q = data['quota']['buckets']['covers']
print(json.dumps({'file': out, 'model': data['model'], 'size': f"{data['width']}x{data['height']}", 'prompt_en': data.get('prompt_en'), 'covers_today': f"{q['used']} из {q['limit']}"}, ensure_ascii=False), file=sys.stderr)
PY
