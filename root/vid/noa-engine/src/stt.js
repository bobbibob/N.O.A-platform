// Распознавание речи: Groq-first ПО УМОЛЧАНИЮ для любого агента движка (решение владельца 19.10.2026). OpenAI — только запасной.
// Ключи: окружение → общий файл ключей (NOA_KEYS_FILE, ~/.noa/keys.env, /root/.config/noa/provider-keys.env). Нет ключа/сбой Groq — явный лог и запасной, не падение.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
export const STT_PROVIDERS = [
  { name: 'groq', envKey: 'GROQ_API_KEY', url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3' },
  { name: 'openai', envKey: 'OPENAI_API_KEY', url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1' },
];
export const KEY_FILES = () => [process.env.NOA_KEYS_FILE, path.join(os.homedir(), '.noa', 'keys.env'), '/root/.config/noa/provider-keys.env'].filter(Boolean);
export function loadKeys(env = process.env, files = KEY_FILES()) {
  const out = { ...env };
  for (const f of files) { let t; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of t.split('\n')) { const m = l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*['"]?([^'"\n]*)['"]?\s*$/); if (m && m[2] && !out[m[1]]) out[m[1]] = m[2]; } }
  return out;
}
// Цепочка по приоритету: Groq, затем OpenAI; только те, у кого есть ключ. env можно подменить в тестах.
export const sttChain = (env = loadKeys()) => STT_PROVIDERS.filter(p => env[p.envKey]).map(p => ({ ...p, key: env[p.envKey] }));
export async function transcribe(file, { language, env, fetchImpl = fetch, log = m => console.error('[stt] ' + m) } = {}) {
  const chain = sttChain(env ?? loadKeys());
  if (!chain.length) return { error: 'Нет ключа распознавания: нужен GROQ_API_KEY (по умолчанию) или OPENAI_API_KEY (запасной) — в окружении или в общем файле ключей.' };
  if (chain[0].name !== 'groq') log('GROQ_API_KEY не найден — использую запасной ' + chain[0].name);
  const errors = [];
  for (const p of chain) {
    const fd = new FormData(); fd.append('model', p.model); if (language) fd.append('language', language); fd.append('file', new Blob([fs.readFileSync(file)]), 'audio.mp3');
    try {
      const r = await fetchImpl(p.url, { method: 'POST', headers: { authorization: 'Bearer ' + p.key }, body: fd });
      if (r.ok) return { text: (await r.json()).text ?? '', provider: p.name };
      errors.push(`${p.name} ${r.status}: ${(await r.text()).slice(0, 200)}`); log(`${p.name} ошибка ${r.status} — пробую следующий`);
    } catch (e) { errors.push(`${p.name}: ${e.message}`); log(`${p.name} недоступен (${e.message}) — пробую следующий`); }
  }
  return { error: 'Ошибка распознавания: ' + errors.join('; ') };
}
