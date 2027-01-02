// Версия платформы (семвер) для проверки minPlatform у модулей. Источник — поле `platform` в installed.json
// (его пишет autoupd при применении релиза из `platform` в manifest). Нет поля → null («платформа не подтверждена»).
import fs from 'node:fs';
import path from 'node:path';
export function createPlatformVersion({ stateDir = '/root/.config/noa/updates', nativeDir = '/opt/noa/noa-autoupd/state-vps1', fixed = null } = {}) {
  return () => {
    if (fixed) return fixed;
    for (const d of [nativeDir, stateDir]) {
      try { const v = JSON.parse(fs.readFileSync(path.join(d, 'installed.json'), 'utf8')).platform; if (/^\d+\.\d+\.\d+$/.test(String(v ?? ''))) return String(v); } catch {}
    }
    return null;
  };
}
