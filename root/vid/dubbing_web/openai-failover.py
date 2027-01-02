#!/usr/bin/env python3
"""Переключает активный OpenAI-credential на резервный, если активный упёрся в квоту/429.
Без --apply только печатает решение. Токены не выводит."""
import json, os, sqlite3, subprocess, sys, time
DB = os.path.expanduser('~/.local/share/opencode/opencode.db')
HERE = os.path.dirname(os.path.abspath(__file__))
ALERT = '/opt/noa/status/openai-failover-alert.txt'
out = subprocess.run([sys.executable, os.path.join(HERE, 'openai-usage.py')], capture_output=True, text=True, timeout=90).stdout
acc = json.loads(out).get('accounts') or json.loads(out)
acc = acc if isinstance(acc, list) else []
act = next((a for a in acc if a.get('active')), None)
alt = [a for a in acc if not a.get('active') and a.get('status') == 'ok']
if not act or act.get('status') != 'quota' or not alt:
    print('no switch:', [(a['name'], a['status'], a['active']) for a in acc]); sys.exit(0)
target = alt[0]
print('switch', act['name'], '->', target['name'])
if '--apply' not in sys.argv: sys.exit(0)
c = sqlite3.connect(DB, timeout=10)
rows = c.execute("select id from credential where integration_id='openai' order by time_created").fetchall()
idx = int(target['name'][-1] == 'B')
c.execute("update credential set active=0 where integration_id='openai'")
c.execute("update credential set active=1, time_updated=? where id=?", (int(time.time() * 1000), rows[idx][0]))
c.commit(); c.close()
open(ALERT, 'a').write(f"{time.strftime('%F %T')} OpenAI: {act['name']} в квоте, активным сделан {target['name']}\n")
