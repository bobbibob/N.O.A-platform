#!/usr/bin/env python3
"""Лимиты OpenAI-авторизаций OpenCode (ChatGPT OAuth). Токены не печатаются: на выходе только JSON со статусами."""
import json, sqlite3, time, urllib.request, datetime, os
DB = os.environ.get('OPENCODE_DB', '/root/.local/share/opencode/opencode.db')
def iso(ts): return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ') if ts else None
def win(w): return {'percent': round(w.get('used_percent', 0)), 'resets_at': iso(w.get('reset_at'))} if isinstance(w, dict) else None
out = []
try:
    c = sqlite3.connect('file:%s?mode=ro' % DB, uri=True, timeout=5)
    rows = c.execute("select label,value,active from credential where integration_id='openai' order by time_created").fetchall()
except Exception as e:
    print(json.dumps({'accounts': [], 'error': 'db'})); raise SystemExit
# Несколько OAuth-входов могут вести в один ChatGPT-аккаунт: одна строка на accountID (приоритет active, затем свежий токен).
def _meta(value):
    try:
        d = json.loads(value); return (d.get('metadata') or {}).get('accountID'), d.get('expires') or 0
    except Exception:
        return None, 0
best = {}
for n, (label, value, active) in enumerate(rows):
    acc, exp = _meta(value)
    key = acc or ('row%d' % n)
    rank = (bool(active), exp)
    if key not in best or rank > best[key][0]: best[key] = (rank, n)
rows = [rows[n] for n in sorted(n for _, n in best.values())]
for i, (label, value, active) in enumerate(rows):
    a = {'name': 'OpenAI' if len(rows) == 1 else ('Аккаунт %s' % 'AB'[i] if i < 2 else 'Аккаунт %d' % (i + 1)), 'active': bool(active)}
    try:
        d = json.loads(value)
        a['token_expires'] = iso(d.get('expires', 0) / 1000)
        req = urllib.request.Request('https://chatgpt.com/backend-api/wham/usage', headers={'Authorization': 'Bearer ' + d['access'], 'ChatGPT-Account-Id': d['metadata']['accountID'], 'User-Agent': 'codex_cli_rs/0.1'})
        j = json.load(urllib.request.urlopen(req, timeout=20))
        rl = j.get('rate_limit') or {}
        a.update(plan=j.get('plan_type'), five_hour=win(rl.get('primary_window')), seven_day=win(rl.get('secondary_window')))
        a['status'] = 'quota' if (rl.get('limit_reached') or rl.get('allowed') is False) else 'ok'
    except urllib.error.HTTPError as e:
        a['status'] = 'auth' if e.code in (401, 403) else 'error'; a['http'] = e.code
    except Exception:
        a['status'] = 'error'
    out.append(a)
print(json.dumps({'accounts': out, 'checked_at': iso(time.time())}))
