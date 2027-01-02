// Шаг мастера «Подключить модель» (28.12.2026): бесплатная локальная Ollama, OpenRouter (:free), Groq или свой OpenAI-совместимый адрес.
// Мастер сам проверяет, что модель ответила, и только после этого записывает провайдера в конфиг OpenCode и делает модель основной.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const fail = (status, message) => Object.assign(new Error(message), { status });

export const MODEL_PRESETS = {
  ollama: { label: 'Ollama (на этом сервере)', baseURL: 'http://127.0.0.1:11434/v1', key: false, suggest: 'qwen2.5:1.5b' },
  openrouter: { label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', key: true, freeOnly: true },
  groq: { label: 'Groq', baseURL: 'https://api.groq.com/openai/v1', key: true },
  custom: { label: 'Свой адрес', baseURL: '', key: null },
};
const PING = 'Ответь одним словом: готово';

const cleanURL = v => {
  let u; try { u = new URL(String(v || '').trim()); } catch { throw fail(400, 'Укажите адрес API, например https://api.example.com/v1'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw fail(400, 'Адрес API должен начинаться с http:// или https:// и быть без логина в адресе');
  return u.href.replace(/\/+$/, '');
};
const cleanModel = v => { const m = String(v || '').trim(); if (!/^[\w.\-:/@]{1,160}$/.test(m)) throw fail(400, 'Укажите модель, например qwen2.5:1.5b'); return m; };
const cleanKey = v => { const k = String(v || '').trim(); if (k.length > 400 || /\s/.test(k)) throw fail(400, 'Ключ выглядит неверно'); return k; };
const errText = async r => { let t = ''; try { const j = await r.json(); t = j.error?.message || j.error || j.message || ''; } catch {} return String(t || r.statusText).slice(0, 200); };

export function createModelConnect({
  opencodeConfig = '/root/.config/opencode/opencode.json',
  chosenFile,
  fetchImpl = fetch,
  // без systemd (Docker, ручной запуск noa-run.sh) `service restart` падает: тогда завершаем процесс службы,
  // сторож noa-run.sh поднимает её заново уже с новым конфигом
  restartOpenCode = () => run('opencode', ['service', 'restart'], { timeout: 60_000 }).catch(() => run('pkill', ['-f', 'opencode.* serve --service'], { timeout: 10_000 })),
} = {}) {
  const target = input => {
    const preset = MODEL_PRESETS[input.preset] ? input.preset : 'custom';
    const p = MODEL_PRESETS[preset];
    const baseURL = cleanURL(input.baseURL || p.baseURL);
    const apiKey = cleanKey(input.apiKey);
    if (p.key && !apiKey) throw fail(400, `Для ${p.label} нужен ключ API (бесплатный, из личного кабинета ${p.label})`);
    return { preset, baseURL, apiKey };
  };
  const headers = apiKey => ({ 'Content-Type': 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) });

  async function models(input = {}) {
    const t = target(input);
    let r; try { r = await fetchImpl(t.baseURL + '/models', { headers: headers(t.apiKey), signal: AbortSignal.timeout(15_000) }); }
    catch { throw fail(502, t.preset === 'ollama' ? 'Ollama не отвечает на 127.0.0.1:11434. Установите её: curl -fsSL https://ollama.com/install.sh | sh — или переустановите платформу с --local-model' : 'Адрес API не отвечает'); }
    if (!r.ok) throw fail(502, 'Список моделей недоступен: ' + await errText(r));
    const j = await r.json().catch(() => ({}));
    let ids = (Array.isArray(j.data) ? j.data : []).map(m => String(m.id)).filter(Boolean);
    if (MODEL_PRESETS[t.preset].freeOnly) ids = ids.filter(id => id.endsWith(':free'));
    return { ids: ids.slice(0, 300), suggest: MODEL_PRESETS[t.preset].suggest || '' };
  }

  // Есть ли локальная Ollama и какие модели в ней уже скачаны.
  async function local() {
    try {
      const r = await fetchImpl('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(3000) });
      const j = await r.json();
      return { running: r.ok, models: (j.models || []).map(m => String(m.name)), suggest: MODEL_PRESETS.ollama.suggest };
    } catch { return { running: false, models: [], suggest: MODEL_PRESETS.ollama.suggest }; }
  }

  // Скачать модель в локальную Ollama её же HTTP-API (без shell). Возвращает, когда модель скачана.
  async function pull(input = {}) {
    const model = cleanModel(input.model || MODEL_PRESETS.ollama.suggest);
    let r; try { r = await fetchImpl('http://127.0.0.1:11434/api/pull', { method: 'POST', headers: headers(''), body: JSON.stringify({ model, stream: false }), signal: AbortSignal.timeout(30 * 60_000) }); }
    catch { throw fail(502, 'Ollama не отвечает на 127.0.0.1:11434'); }
    if (!r.ok) throw fail(502, 'Ollama не скачала модель: ' + await errText(r));
    return { model };
  }

  async function readJson(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } }
  async function writeJson(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(tmp, file);
  }

  // Проверка: короткий запрос к модели. Модель ответила — провайдер записывается в OpenCode, модель становится первой в списке выбранных.
  async function test(input = {}) {
    const t = target(input); const model = cleanModel(input.model);
    const started = Date.now();
    // локальная модель при первом запросе загружается в память: на слабом процессоре и медленном диске это несколько минут
    const limit = t.preset === 'ollama' ? 10 * 60_000 : 3 * 60_000;
    let r; try {
      r = await fetchImpl(t.baseURL + '/chat/completions', { method: 'POST', headers: headers(t.apiKey), body: JSON.stringify({ model, messages: [{ role: 'user', content: PING }], max_tokens: 40, stream: false }), signal: AbortSignal.timeout(limit) });
    } catch (e) { throw fail(502, e.name === 'TimeoutError' ? `Модель не ответила за ${limit / 60_000} минут${t.preset === 'ollama' ? ' — компьютеру не хватает памяти или процессора, попробуйте модель меньше' : 'ы'}` : 'Адрес API не отвечает'); }
    if (!r.ok) throw fail(502, 'Модель не ответила: ' + await errText(r));
    const j = await r.json().catch(() => ({}));
    const reply = String(j.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (!reply) throw fail(502, 'Модель вернула пустой ответ — выберите другую модель');
    const providerID = 'noa-' + t.preset;
    const cfg = await readJson(opencodeConfig, {});
    const prev = cfg.provider?.[providerID] || {};
    cfg.provider = { ...(cfg.provider || {}), [providerID]: {
      npm: '@ai-sdk/openai-compatible', name: MODEL_PRESETS[t.preset].label,
      options: { ...(prev.options || {}), baseURL: t.baseURL, timeout: 600_000, ...(t.apiKey ? { apiKey: t.apiKey } : {}) },
      models: { ...(prev.models || {}), [model]: { name: model } },
    } };
    const id = providerID + '/' + model;
    cfg.model = id;  // модель по умолчанию для новых сессий OpenCode (Техник и новые агенты)
    await writeJson(opencodeConfig, cfg);
    const chosen = await readJson(chosenFile, []);
    await writeJson(chosenFile, [id, ...(Array.isArray(chosen) ? chosen : []).filter(x => x !== id)].slice(0, 60));
    let opencode = 'ok'; try { await restartOpenCode(); } catch { opencode = 'restart-failed'; }
    return { ok: true, id, reply: reply.slice(0, 200), ms: Date.now() - started, opencode };
  }

  return { presets: () => MODEL_PRESETS, local, models, pull, test };
}
