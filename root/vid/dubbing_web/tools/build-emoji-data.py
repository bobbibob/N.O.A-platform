#!/usr/bin/env python3
"""Build public/emoji-data.json from official Unicode data (Unicode License V3, see public/emoji-data.LICENSE.txt):
emoji-test.txt (Emoji 15.1: order, groups, skin tones) + CLDR 44 annotations ru/en (names and keywords for search).
Usage: build-emoji-data.py <dir with emoji-test.txt, ru.xml, ru-derived.xml, en.xml, en-derived.xml> <out.json>"""
import json, sys, xml.etree.ElementTree as ET
src, out = sys.argv[1], sys.argv[2]
GROUPS = [('smileys', 'Смайлы и люди', ['Smileys & Emotion', 'People & Body']), ('animals', 'Животные и природа', ['Animals & Nature']),
          ('food', 'Еда и напитки', ['Food & Drink']), ('travel', 'Путешествия и места', ['Travel & Places']), ('activities', 'Занятия', ['Activities']),
          ('objects', 'Предметы', ['Objects']), ('symbols', 'Символы', ['Symbols']), ('flags', 'Флаги', ['Flags'])]
TONES = ['\U0001F3FB', '\U0001F3FC', '\U0001F3FD', '\U0001F3FE', '\U0001F3FF']
items, group = [], None
for line in open(f'{src}/emoji-test.txt', encoding='utf-8'):
    if line.startswith('# group:'): group = line.split(':', 1)[1].strip(); continue
    if not line.strip() or line.startswith('#'): continue
    codes, rest = line.split(';', 1)
    if 'fully-qualified' not in rest.split('#')[0]: continue
    emoji = ''.join(chr(int(c, 16)) for c in codes.split())
    items.append((group, emoji))
qualified = {e for _, e in items}
def annotations(*files):
    names = {}
    for f in files:
        for a in ET.parse(f'{src}/{f}').getroot().iter('annotation'):
            cp = a.get('cp'); key = 'name' if a.get('type') == 'tts' else 'kw'
            names.setdefault(cp, {})[key] = a.text or ''
    return names
ru, en = annotations('ru.xml', 'ru-derived.xml'), annotations('en.xml', 'en-derived.xml')
def label(names, emoji):
    entry = names.get(emoji) or names.get(emoji.replace('️', '')) or {}
    return ' | '.join(x for x in [entry.get('name', ''), entry.get('kw', '').replace(' | ', ' ')] if x)
def with_tone(emoji, tone):
    first = emoji[0]; rest = emoji[1:]
    if rest.startswith('️'): rest = rest[1:]
    return first + tone + rest
data = {'version': 'Emoji 15.1 / CLDR 44', 'license': 'Unicode License V3 (emoji-data.LICENSE.txt)', 'tones': TONES, 'groups': []}
for gid, title, sources in GROUPS:
    rows = []
    for g, emoji in items:
        if g not in sources or any(t in emoji for t in TONES): continue   # tone variants are produced on the client
        rows.append([emoji, 1 if with_tone(emoji, TONES[0]) in qualified else 0, label(ru, emoji), label(en, emoji)])
    data['groups'].append({'id': gid, 'title': title, 'emoji': rows})
json.dump(data, open(out, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(out, sum(len(g['emoji']) for g in data['groups']), 'emoji;', sum(r[1] for g in data['groups'] for r in g['emoji']), 'with skin tones')
