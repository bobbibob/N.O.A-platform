#!/usr/bin/env python3
"""Mirror status/studio-publish.json into the «Публикация на YouTube» task (owner, 6–7 Oct 2026):
group = video («＋» opens its languages), item = language with bar and %. Safe to run often."""
import json, os, subprocess, sys, tempfile, urllib.request

TASK = 'tsk_863d498d-6d9c-4f5d-9cfd-73a26a89e123'
SRC = '/opt/noa/status/studio-publish.json'
CLI = ['node', '/opt/noa/task_board/tasks-cli.mjs']
STATE = {'published': 'опубликовано', 'uploading': 'загружается', 'running': 'загружается', 'queued': 'в очереди'}
STAGE = {'published': 'опубликовано', 'none': 'ожидает', 'uploading': 'загрузка', 'queued': 'в очереди'}

STATUS = '/opt/noa/status'

def main_cover(vid):
    # The video's own cover from YouTube, cached in status/covers/<id>/main.jpg (refreshed daily; queued videos may have none).
    dst = f'{STATUS}/covers/{vid}/main.jpg'
    try:
        import time
        if os.path.getsize(dst) > 2000 and time.time() - os.path.getmtime(dst) < 86400: return True
    except OSError: pass
    for name in ('maxresdefault', 'sddefault', 'hqdefault'):
        try:
            body = urllib.request.urlopen(f'https://i.ytimg.com/vi/{vid}/{name}.jpg', timeout=15).read()
        except Exception: continue
        if len(body) > 2000:
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst + '.tmp', 'wb') as f: f.write(body)
            os.replace(dst + '.tmp', dst); return True
    return os.path.exists(dst)

def lang_cover(vid, code):
    return any(os.path.isfile(f'{STATUS}/{d}/{vid}/{code}.jpg') for d in ('covers', 'yt-audit'))

# Источник не менялся с прошлой синхронизации — не трогаем карточку (иначе остановленная задача снова «running» каждые 5 мин).
MARK = '/opt/noa/status/.publish-sync-mtime'
src_mtime = str(os.path.getmtime(SRC))
try:
    if open(MARK).read().strip() == src_mtime: sys.exit(0)
except OSError: pass
data = json.load(open(SRC))
groups, total = [], []
for v in data['videos']:
    langs = v.get('langs') or []
    pct = round(sum(l.get('percent', 0) for l in langs) / len(langs)) if langs else 0
    total.append(pct)
    state = 'опубликовано' if pct >= 100 else STATE.get(v.get('state'), v.get('state') or '')
    if v.get('state') == 'published' and pct < 100: state = 'видео опубликовано, языки идут'
    vid = v['id']
    items = []
    for l in langs[:60]:
        item = {'name': f"{l.get('name') or l['code']} ({l['code']})"[:120], 'progress': int(l.get('percent', 0)),
                'status': STAGE.get(l.get('stage'), l.get('stage') or '')[:40], 'note': (l.get('note') or '')[:300]}
        if lang_cover(vid, l['code']): item['cover'] = f'/api/covers/{vid}/{l["code"]}.jpg'
        items.append(item)
    group = {'id': vid[:60], 'title': f"{v['title']} ({vid})"[:120], 'state': state[:40], 'progress': pct, 'items': items}
    if main_cover(vid): group['cover'] = f'/api/covers/{vid}/main.jpg'
    groups.append(group)
overall = round(sum(total) / len(total)) if total else 0
with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
    json.dump(groups, f, ensure_ascii=False)
r = subprocess.run(CLI + ['update', '--id', TASK, '--progress', str(overall), '--groups-file', f.name, '--as', 'координатор'],
                   capture_output=True, text=True)
if r.returncode: sys.exit(r.stderr or r.stdout)
print(f'ok: {len(groups)} видео, общий прогресс {overall}%, источник от {data.get("updated")}')
open(MARK, 'w').write(src_mtime)
