#!/usr/bin/env python3
"""DEPUTY-LEDGER.md -> доска задач (идемпотентно). Ключ = ID леджера (T0xx), соответствие T0xx -> tsk_… в
data/ledger-sync-state.json. Новая строка -> create (заголовок «T0xx · …»); изменилась (хэш строки) -> update
статуса/исполнителя/итога. Карточки без записи в state не трогает. Писатель — только tasks-cli.mjs.
Использование: ledger-sync.py [--dry-run] [--file tasks.json] [--ledger LEDGER.md] [--state state.json]"""
import fcntl, hashlib, json, os, re, subprocess, sys

# один прогон за раз: параллельный вызов ждёт (а не пропускается), чтобы поздняя правка не терялась
_LOCK = open('/tmp/ledger-sync.lock', 'w')
fcntl.flock(_LOCK, fcntl.LOCK_EX)

D = os.path.dirname(os.path.abspath(__file__))
a = sys.argv[1:]
def opt(n, d):
    return a[a.index(n) + 1] if n in a else d
DRY = '--dry-run' in a
LEDGER = opt('--ledger', '/opt/noa/status/DEPUTY-LEDGER.md')
STATE = opt('--state', f'{D}/data/ledger-sync-state.json')
FILE = opt('--file', None)
CLI = ['node', f'{D}/tasks-cli.mjs']
MAP = {'open': 'preparing', 'in_progress': 'running', 'blocked': 'blocked', 'done': 'completed',
       'stale': 'running', 'stopped': 'blocked'}

def cli(*args):
    cmd = CLI + [args[0]] + (['--file', FILE] if FILE else []) + list(args[1:])
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode: raise RuntimeError((r.stderr or r.stdout).strip()[:300])
    return json.loads(r.stdout)

def rows():
    for line in open(LEDGER, encoding='utf-8'):
        if not re.match(r'\|\s*T\d+\s*\|', line): continue
        c = [x.strip() for x in line.strip().strip('|').split('|')]
        if len(c) < 8: continue
        tid, who, proof, status = c[0], c[1], c[-1], c[-3]
        what = ' | '.join(c[2:-5])
        crit, frm = c[-4], c[-5]
        word = re.match(r'[a-z_]+', status.lower())
        st = MAP.get((word.group(0) if word else ''), 'running')
        yield tid, {'who': who, 'what': what, 'from': frm, 'crit': crit, 'raw': status, 'st': st, 'proof': proof,
                    'hash': hashlib.sha1(line.encode()).hexdigest()[:12]}

state = json.load(open(STATE)) if os.path.exists(STATE) else {}
done = {'created': [], 'updated': [], 'same': 0, 'errors': []}
for tid, r in rows():
    who = r['who'][:60]
    ent = state.get(tid)
    if ent and ent.get('skip'):  # baseline: историческая строка без карточки — не создаём
        if ent['hash'] != r['hash']: ent['hash'] = r['hash']; done['skipped_changed'] = done.get('skipped_changed', 0) + 1
        done['same'] += 1; continue
    if ent and ent['hash'] == r['hash']:
        done['same'] += 1; continue
    scope = 'second' if re.search(r'VPS2|второй VPS', r['who'] + r['what']) else 'first'
    result = (r['proof'] if r['proof'] not in ('', '—') else r['crit'])[:1900]
    blocker = (r['raw'] + ': ' + r['proof'])[:900]
    try:
        if DRY:
            done['updated' if ent else 'created'].append(f"{tid} -> {r['st']}"); continue
        extra = []
        if r['st'] == 'completed': extra += ['--result', result]
        if r['st'] == 'blocked': extra += ['--blocker', blocker]
        if ent:
            c = cli('update', '--id', ent['id'], '--status', r['st'], '--executor', who, '--as', 'ledger-sync', *extra,
                    *(['--clear-blocker'] if r['st'] != 'blocked' else []))['updated']
            done['updated'].append(tid)
        else:
            c = cli('create', '--title', f"{tid} · {r['what']}"[:120], '--description',
                    f"{r['what']}\nОт: {r['from']}\nКритерий: {r['crit']}"[:1900],
                    '--status', r['st'], '--executor', who, '--scope', scope, '--as', 'ledger-sync', *extra)['created']
            done['created'].append(tid)
        state[tid] = {'id': c['id'], 'hash': r['hash']}
    except Exception as e:
        done['errors'].append(f'{tid}: {e}')
if not DRY and (done['created'] or done['updated'] or done.get('skipped_changed')):
    json.dump(state, open(STATE + '.tmp', 'w'), ensure_ascii=False, indent=1); os.replace(STATE + '.tmp', STATE)
print(json.dumps(done, ensure_ascii=False))
