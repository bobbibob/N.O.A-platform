#!/usr/bin/env bash
# Идемпотентный патч модуля «Обновление» (0.0.7): 3 строки server.mjs, 1 строка index.html,
# 1 проверка в noa-engine/src/modules.js. Повторный запуск безопасен ("уже применено").
# Использование: updates-module-4lines.sh [ROOT_DUBBING_WEB] [ENGINE_MODULES_JS]
set -u
ROOT="${1:-/opt/noa/dubbing_web}"
ENG="${2:-$ROOT/../noa-engine/src/modules.js}"
python3 - "$ROOT" "$ENG" <<'PY'
import sys, os, shutil, subprocess
root, eng = sys.argv[1], sys.argv[2]
def patch(path, steps, check=None):
    if not os.path.isfile(path): print("ПРОПУСК (нет файла):", path); return
    s = open(path, encoding="utf8").read(); o = s
    for marker, anchor, add, before in steps:
        if marker in s: print("уже применено:", os.path.basename(path), "-", marker[:50]); continue
        i = s.find(anchor)
        if i < 0: print("ЯКОРЬ НЕ НАЙДЕН (пропуск):", os.path.basename(path), "-", anchor[:50]); continue
        if before:
            k = s.rfind("\n", 0, i) + 1
            s = s[:k] + add + s[k:]
        else:
            j = s.find("\n", i); j = len(s) if j < 0 else j + 1
            s = s[:j] + add + s[j:]
    if s == o: return
    shutil.copy2(path, path + ".bak-updates-patch")
    open(path, "w", encoding="utf8").write(s)
    if path.endswith(".mjs") or path.endswith(".js"):
        import tempfile
        tf = tempfile.mktemp(suffix=".mjs"); shutil.copy2(path, tf)
        rc = subprocess.call(["node", "--check", tf]); os.remove(tf)
        if rc != 0:
            shutil.copy2(path + ".bak-updates-patch", path); print("ОТКАТ (синтаксис):", path); return
    print("применено:", path)
patch(os.path.join(root, "server.mjs"), [
 ("createUpdateInfo } from", "import ", "import { createUpdateInfo } from './lib/update-info.mjs';\n", True),
 ("const updateInfo = createUpdateInfo", "const updateUx", "const updateInfo = createUpdateInfo({ currentVersion: () => updater.version() });\n", False),
 ("updateInfo.handle", "updateUx.handle", "      if (pathname.startsWith('/api/updates/') && await updateInfo.handle({ req, res, pathname })) return;\n", True),
])
patch(os.path.join(root, "public", "index.html"), [
 ("updates-panel.js", "dept-map.js", '  <script src="/updates-panel.js?v=1" defer></script>\n', False),
])
patch(eng, [
 ("id === 'updates' && !on", "function setEnabled(id, on) {", "    if (id === 'updates' && !on) throw new Error('Модуль «Обновление» нельзя отключить');\n", False),
])
PY
