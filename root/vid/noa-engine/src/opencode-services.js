// Подключённые в OpenCode API-сервисы (provider из opencode.json) → записи в формате цепочки NOA.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
export const OPENCODE_CONFIGS = [path.join(os.homedir(), '.config/opencode/opencode.json'), '/opt/noa/opencode.json'];
export function loadOpenCodeServices(files = OPENCODE_CONFIGS) {
  const seen = new Map();
  for (const f of files) {
    let d; try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    for (const [name, p] of Object.entries(d.provider ?? {})) {
      const baseUrl = p.options?.baseURL; if (!baseUrl) continue;
      seen.set(name, { type: 'openai', name, baseUrl, apiKey: p.options?.apiKey, models: Object.keys(p.models ?? {}), source: 'opencode' });
    }
  }
  return [...seen.values()];
}
// Общий список: цепочка NOA + сервисы OpenCode (имена из цепочки приоритетнее)
export const mergeServices = (chain, oc) => [...(chain ?? []), ...oc.filter(s => !(chain ?? []).some(e => e.name === s.name))];
