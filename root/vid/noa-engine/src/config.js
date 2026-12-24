// Цепочка провайдеров из ~/.noa/providers.json: [{"type":"claude"},{"type":"openai","baseUrl":…,"apiKey":…,"model":…,"price":{"inPerM":0,"outPerM":0}},{"type":"opencode-free","model":"…"}]
// opencode-free: бесплатные модели OpenCode (Zen), по умолчанию https://opencode.ai/zen/v1, ключ "public" — модель задаётся пользователем (список меняется).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { openaiCompatProvider } from './providers/openai-compat.js';
import { claudeCliProvider } from './providers/claude-cli.js';
import { opencodeCliProvider } from './providers/opencode-cli.js';
import { resilient } from './resilient.js';
import { routerProvider } from './router.js';

export function buildProvider(entries, { cwd, onSwitch, mcp } = {}) {
  const list = entries.map(e => {
    if (e.type === 'claude') return { provider: resilient(claudeCliProvider({ cwd }), { firstEventMs: e.timeoutMs ?? 120_000, retries: e.retries ?? 1 }), model: e.model };
    if (e.type === 'opencode-cli') return { provider: resilient(opencodeCliProvider({ cwd, mcp }), { firstEventMs: e.timeoutMs ?? 180_000, retries: e.retries ?? 1 }), model: e.model, price: { inPerM: 0, outPerM: 0 } };
    const base = e.type === 'opencode-free' ? (e.baseUrl ?? 'https://opencode.ai/zen/v1') : e.baseUrl;
    return { provider: openaiCompatProvider({ baseUrl: base, apiKey: e.apiKey ?? (e.type === 'opencode-free' ? 'public' : undefined), model: e.model }), model: e.model, price: e.price ?? (e.type === 'opencode-free' ? { inPerM: 0, outPerM: 0 } : undefined) };
  });
  return list.length === 1 ? list[0].provider : routerProvider(list, { onSwitch });
}
export function loadChain(file = path.join(process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), 'providers.json')) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
