// Единое хранилище ключей: окружение → общий env-файл → key_file из generation-providers.json. Значения наружу не отдаются, только имена и наличие.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { loadKeys, KEY_FILES } from './stt.js';

export const PROVIDERS_FILE = () => process.env.NOA_GEN_PROVIDERS ?? '/root/.config/noa/generation-providers.json';
const readFile = f => { try { return fs.readFileSync(f, 'utf8').trim() || null; } catch { return null; } };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// Файл с ключом одной строкой (или KEY=значение — берём значение).
export function readKeyFile(f) { const t = readFile(f); if (!t) return null; const m = t.match(/^\s*(?:export\s+)?[A-Z0-9_]+\s*=\s*['"]?([^'"\n]*)['"]?\s*$/m); return (m && t.split('\n').length === 1 ? m[1] : t.split('\n')[0]).trim() || null; }

// Ключ по имени переменной: env и общие env-файлы.
export const envKey = (name, env = process.env, files) => loadKeys(env, files)[name] || null;

// Ключ сервиса из каталога студии: provider.auth.key_file.
export function providerKey(id, file = PROVIDERS_FILE()) {
  const p = readJson(file)?.providers?.find(x => x.id === id); const kf = p?.auth?.key_file; return kf ? readKeyFile(kf) : null;
}

// Опись: имена и наличие, без значений.
export function inventory({ env = process.env, files = KEY_FILES(), providersFile = PROVIDERS_FILE() } = {}) {
  const out = [];
  for (const f of files) { const t = readFile(f); if (!t) continue; for (const l of t.split('\n')) { const m = l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*['"]?([^'"\n]*)/); if (m) out.push({ name: m[1], source: f, present: !!m[2] }); } }
  for (const p of readJson(providersFile)?.providers ?? []) if (p.auth?.key_file) out.push({ name: p.id, source: p.auth.key_file, present: !!readKeyFile(p.auth.key_file), enabled: p.enabled !== false });
  return out;
}

export const keyTools = (opts = {}) => [{
  name: 'keys_list', readOnly: true,
  description: 'Список доступных ключей/сервисов: имя, где лежит, есть ли значение. Значения ключей не показываются.',
  schema: { type: 'object', properties: {} },
  run: () => JSON.stringify(inventory(opts)),
}];
