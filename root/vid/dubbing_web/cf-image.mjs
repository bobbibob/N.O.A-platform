// Image generation through Cloudflare Workers AI (free plan, no card). The token never leaves the server.
// Square: @cf/black-forest-labs/flux-1-schnell (fast, 1024²); 16:9 and 9:16: @cf/black-forest-labs/flux-2-klein-4b
// (supports width/height; also the fallback for square). A Russian prompt is translated to English with
// @cf/meta/m2m100-1.2b (FLUX understands English better); the chat keeps the prompt as written.
// Our own counter: 150 images per UTC day (Cloudflare's free 10 000 neurons/day ≈ 170) — stop with a clear message.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { ownerName } from './owner-name.mjs';

export const SIZES = { square: [1024, 1024], landscape: [1024, 576], portrait: [576, 1024] };
const fail = (status, message) => Object.assign(new Error(message), { status });
const utcDay = ms => new Date(ms).toISOString().slice(0, 10);

export function createImageGenerator({ dir = '/root/.config/noa', tokenFile, accountFile, models = {}, fetchImpl = fetch, now = Date.now, limit = 150, neuronBudget = 9000, timeoutMs = 90_000 } = {}) {
  const usageFile = path.join(dir, 'cf-image-usage.json');
  let chain = Promise.resolve(), inflight = 0;
  async function secrets() {
    const [token, account] = await Promise.all([readFile(tokenFile || path.join(dir, 'cloudflare-ai-token'), 'utf8'), readFile(accountFile || path.join(dir, 'cloudflare-account-id'), 'utf8')]).catch(() => { throw fail(503, 'Генерация не настроена: нет токена Cloudflare.'); });
    if (!/^[A-Za-z0-9_-]{20,}$/.test(token.trim()) || !/^[a-f0-9]{32}$/.test(account.trim())) throw fail(503, 'Генерация не настроена: неверный токен или account id.');
    return { token: token.trim(), account: account.trim() };
  }
  async function readUsage() {
    const today = utcDay(now());
    try { const data = JSON.parse(await readFile(usageFile, 'utf8')); if (data.day === today) return data; } catch {}
    return { day: today, images: 0, neurons: 0 };
  }
  async function saveUsage(data) { await mkdir(dir, { recursive: true }); await writeFile(usageFile + '.tmp', JSON.stringify(data), { mode: 0o600 }); await rename(usageFile + '.tmp', usageFile); }
  // Cloudflare resets at 00:00 UTC; shown in the owner's local time (owner-name.mjs, владелец: BRT −3 → 21:00; UTC в тексте не показываем — решение 09.11).
  const resetText = () => { const o = ownerName(), off = o.utc_offset_hours; return `${String((24 + off) % 24).padStart(2, '0')}:00 по времени ${o.genitive}`; };
  const summary = data => ({ day: data.day, images: data.images, limit, remaining: Math.max(0, limit - data.images), neurons_estimate: Math.round(data.neurons), resets: resetText() });
  const lock = fn => { const next = chain.then(fn, fn); chain = next.catch(() => {}); return next; };

  async function run(model, body, { token, account }) {
    const isForm = body instanceof FormData;
    const response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, ...(isForm ? {} : { 'Content-Type': 'application/json' }) },
      body: isForm ? body : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) {
      const message = (data.errors || []).map(e => e.message).join('; ') || `HTTP ${response.status}`;
      throw Object.assign(new Error(message.slice(0, 300)), { status: response.status, upstream: true });
    }
    return data.result || {};
  }
  async function translate(prompt, keys) {
    if (!/[а-яё]/i.test(prompt)) return prompt;
    try { const result = await run(models.translate || '@cf/meta/m2m100-1.2b', { text: prompt, source_lang: 'ru', target_lang: 'en' }, keys); return String(result.translated_text || '').trim() || prompt; }
    catch { return prompt; }   // without a translation FLUX still draws something
  }

  return {
    async usage() { return summary(await readUsage()); },
    async generate({ prompt, size = 'square', model: chosen, image: input } = {}) {
      if (input && (!Buffer.isBuffer(input) || input.length < 100 || input.length > 8_000_000)) throw fail(400, 'Входное фото: файл до 8 МБ.');
      const text = typeof prompt === 'string' ? prompt.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
      if (!text || text.length > 1000) throw fail(400, 'Опишите картинку: от 1 до 1000 символов.');
      if (!SIZES[size]) throw fail(400, 'Размер: квадрат, 16:9 или 9:16.');
      const [width, height] = SIZES[size];
      const keys = await secrets();
      // Reserve the slot first (concurrent requests cannot overshoot the daily limit).
      await lock(async () => {
        const data = await readUsage();
        if (data.images + inflight >= limit || data.neurons >= neuronBudget) throw fail(429, `Лимит генерации на сегодня исчерпан (${limit} картинок в сутки). Обновится в ${resetText()}.`);
        inflight++;
      });
      try {
        const english = await translate(text, keys);
        let model, result, cost;
        // A model chosen by the owner is used as-is; the default path picks by size.
        if (input) {
          // img2img: только FLUX.2 klein принимает входное фото (multipart input_image_0)
          model = models.sized || '@cf/black-forest-labs/flux-2-klein-4b';
          const form = new FormData(); form.append('prompt', english.slice(0, 2048)); form.append('width', String(width)); form.append('height', String(height));
          form.append('input_image_0', new Blob([input], { type: input[0] === 0x89 ? 'image/png' : 'image/jpeg' }), 'input');
          result = await run(model, form, keys); cost = 104 * (width * height) / (1024 * 1024) * 1.5;
        } else if (chosen) {
          model = chosen;
          const form = new FormData(); form.append('prompt', english.slice(0, 2048)); form.append('width', String(width)); form.append('height', String(height));
          try { result = await run(model, form, keys); cost = 104 * (width * height) / (1024 * 1024); }
          catch (error) { if (!error.upstream) throw error; result = null; }   // выбранная модель упала → запасной klein
        }
        if (!input && !chosen && size === 'square') {
          try { model = models.square || '@cf/black-forest-labs/flux-1-schnell'; result = await run(model, { prompt: english.slice(0, 2048), steps: 4 }, keys); cost = 58; }
          catch (error) { if (!error.upstream) throw error; result = null; }
        }
        if (!input && !result?.image) {
          model = models.sized || '@cf/black-forest-labs/flux-2-klein-4b';
          const form = new FormData(); form.append('prompt', english.slice(0, 2048)); form.append('width', String(width)); form.append('height', String(height));
          result = await run(model, form, keys); cost = 104 * (width * height) / (1024 * 1024);
        }
        if (typeof result.image !== 'string' || !result.image) throw fail(502, 'Cloudflare не вернул картинку.');
        const image = Buffer.from(result.image, 'base64');
        if (image.length < 1000 || !(image[0] === 0xff && image[1] === 0xd8) && !(image[0] === 0x89 && image[1] === 0x50)) throw fail(502, 'Cloudflare вернул не картинку.');
        const usage = await lock(async () => { const data = await readUsage(); data.images++; data.neurons += cost; await saveUsage(data); return summary(data); });
        return { image, ext: image[0] === 0x89 ? 'png' : 'jpg', model, width, height, prompt: text, prompt_en: english, usage };
      } catch (error) {
        if (error.status) throw error;
        throw fail(502, `Не удалось сгенерировать: ${String(error.message || error).slice(0, 200)}`);
      } finally { inflight--; }
    },
  };
}
