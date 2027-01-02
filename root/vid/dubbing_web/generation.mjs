// Generation service (pictures, video): a server-side registry of providers that the technician edits (no app release
// needed to switch or add a service), shared daily quotas split by caller, background jobs with progress, and the
// result delivered into the chat as an attachment. Portable: every path comes from the config (VPS2 / other servers).
//
// Config (JSON, 0600): GENERATION_CONFIG or <configDir>/generation-providers.json — see DEFAULT_CONFIG and
// status/GEN-CLOUDFLARE.md «Как добавить сервис». Keys/tokens live in separate 0600 files referenced by path.
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ownerName, DEFAULT_OWNER } from './owner-name.mjs';
import path from 'node:path';
import { createImageGenerator, SIZES } from './cf-image.mjs';

export const FORMATS = { square: { label: 'Квадрат', size: [1024, 1024] }, landscape: { label: '16:9', size: [1024, 576] }, portrait: { label: '9:16', size: [576, 1024] } };
const fail = (status, message) => Object.assign(new Error(message), { status });
const utcDay = ms => new Date(ms).toISOString().slice(0, 10);

// A provider may serve one kind (photo/video) or both — the «общий» backend of the engine
// (one common backend for everything). `kinds` wins over `kind`; a missing entry means photo only.
const kindsOf = provider => Array.isArray(provider?.kinds) && provider.kinds.length ? provider.kinds : [provider?.kind || 'image'];
// Models the owner can pick for this provider: an explicit list, or `models` given as a list.
// A `models` MAP (square/sized/translate) is the internal per-role choice and is not offered.
const modelList = provider => {
  const raw = provider?.models_list ?? (Array.isArray(provider?.models) ? provider.models : null);
  if (!Array.isArray(raw)) return [];
  return raw.map(item => (typeof item === 'string' ? { id: item, title: item } : { id: String(item?.id || ''), title: String(item?.title || item?.name || item?.id || '') }))
    .filter(model => model.id);
};

export function defaultConfig(configDir) {
  const o = ownerName();
  return {
    version: 1,
    owner: { name: o.name, name_genitive: o.genitive, utc_offset_hours: o.utc_offset_hours },
    // Shared daily total (Cloudflare free: 10 000 neurons ≈ 170 pictures); buckets split it by caller.
    quota: { per_day: 150, reset: 'utc_midnight', buckets: { covers: { share: 0.75, title: 'Обложки медиа-агента' }, chats: { share: 0.25, title: 'Чаты и агенты' } } },
    // Callers with their own bucket: a local request with X-Generation-Key = the content of key_file.
    callers: { daniil: { key_file: path.join(configDir, 'gen-key-daniil'), bucket: 'covers', title: 'медиа-агент (обложки)' }, agents: { key_file: path.join(configDir, 'gen-key-agents'), bucket: 'chats', title: 'Инструмент OpenCode-агентов' } },
    providers: [
      { id: 'cloudflare-flux', kind: 'image', title: 'Cloudflare Workers AI · FLUX', adapter: 'cloudflare-workers-ai', enabled: true, default: true,
        models: { square: '@cf/black-forest-labs/flux-1-schnell', sized: '@cf/black-forest-labs/flux-2-klein-4b', translate: '@cf/meta/m2m100-1.2b' },
        auth: { type: 'api_key', key_file: path.join(configDir, 'cloudflare-ai-token'), account_file: path.join(configDir, 'cloudflare-account-id') }, formats: ['square', 'landscape', 'portrait'] },
      // Video: prepared adapters, switched off and without keys until the owner chooses a service.
      { id: 'hf-space-video', kind: 'video', title: 'Hugging Face Space (видео)', adapter: 'hf-space', enabled: false,
        space: '', endpoint: '/predict', auth: { type: 'api_key', key_file: path.join(configDir, 'hf-token') }, formats: ['landscape', 'portrait', 'square'], durations: [4, 6, 8],
        note: 'Нужны: имя Space и токен Hugging Face владельца.' },
      { id: 'openai-compatible-video', kind: 'video', title: 'OpenAI-совместимый сервис (видео)', adapter: 'openai-compatible', enabled: false,
        base_url: '', model: '', auth: { type: 'api_key', key_file: path.join(configDir, 'video-api-key') }, formats: ['landscape', 'portrait'], durations: [4, 8],
        note: 'Нужны: адрес API, модель и API-ключ владельца.' },
      { id: 'rest-video', kind: 'video', title: 'Свой REST-сервис (видео)', adapter: 'generic-rest', enabled: false,
        submit_url: '', status_url: '', auth: { type: 'oauth', token_file: path.join(configDir, 'video-oauth-token'), authorize_url: '' }, formats: ['landscape'], durations: [5],
        note: 'Нужна авторизация владельца (OAuth) — техник настраивает вход.' },
    ],
    storage: { prefs_file: path.join(configDir, 'generation-prefs.json'), usage_file: path.join(configDir, 'generation-usage.json') },
  };
}

// ---- adapters: one function per API type; new type = new adapter here + a config record ----
export const ADAPTERS = {
  'cloudflare-workers-ai': provider => {
    const generator = createImageGenerator({ tokenFile: provider.auth?.key_file, accountFile: provider.auth?.account_file, models: provider.models || {}, limit: Infinity, neuronBudget: Infinity, dir: path.dirname(provider.auth?.key_file || '/tmp/x') });
    return {
      async ready() { try { await stat(provider.auth.key_file); await stat(provider.auth.account_file); return { ok: true }; } catch { return { ok: false, reason: 'нет ключа' }; } },
      async run({ prompt, format, model, image }) { const made = await generator.generate({ prompt, size: format, model, image }); return { buffer: made.image, ext: made.ext, mime: made.ext === 'png' ? 'image/png' : 'image/jpeg', model: made.model, width: made.width, height: made.height, prompt_en: made.prompt_en }; },
    };
  },
  // Prepared (not yet tried with a real service): they report what is missing and refuse to run until configured.
  'hf-space': provider => ({ async ready() { return missing(provider, ['space']); }, async run() { throw fail(501, 'Адаптер Hugging Face Space ещё не проверен на реальном сервисе — включите после настройки техником.'); } }),
  'openai-compatible': provider => ({ async ready() { return missing(provider, ['base_url', 'model']); }, async run() { throw fail(501, 'Адаптер OpenAI-совместимого видео ещё не проверен — включите после настройки техником.'); } }),
  'generic-rest': provider => ({ async ready() { return missing(provider, ['submit_url', 'status_url']); }, async run() { throw fail(501, 'Адаптер REST-видео ещё не проверен — включите после настройки техником.'); } }),
};
async function missing(provider, fields) {
  const empty = fields.filter(f => !provider[f]);
  if (empty.length) return { ok: false, reason: `не настроено: ${empty.join(', ')}` };
  const auth = provider.auth || {};
  const file = auth.type === 'oauth' ? auth.token_file : auth.key_file;
  try { await stat(file); return { ok: true }; } catch { return { ok: false, reason: auth.type === 'oauth' ? 'нужна авторизация владельца' : 'нет ключа' }; }
}

export function createGeneration({ configDir = '/root/.config/noa', configFile = process.env.GENERATION_CONFIG || path.join(configDir, 'generation-providers.json'), now = Date.now, adapters = ADAPTERS } = {}) {
  let config, configAt = 0, chain = Promise.resolve();
  const jobs = new Map(); const inflight = new Map();
  const lock = fn => { const next = chain.then(fn, fn); chain = next.catch(() => {}); return next; };
  async function load() {
    if (config && now() - configAt < 5000) return config;
    try { config = JSON.parse(await readFile(configFile, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw fail(503, 'Конфиг генерации повреждён — сообщите технику.');
      config = defaultConfig(configDir);
      await mkdir(path.dirname(configFile), { recursive: true });
      await writeFile(configFile, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' }).catch(() => {});
    }
    configAt = now(); return config;
  }
  async function readJson(file, fallback) { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; } }
  async function writeJson(file, value) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file + '.tmp', JSON.stringify(value), { mode: 0o600 }); await rename(file + '.tmp', file); }
  function limits(cfg) {
    const total = cfg.quota.per_day, names = Object.keys(cfg.quota.buckets);
    const out = {}; let used = 0;
    // share >= 1 means the bucket draws from the whole shared pool (only the daily total limits it).
    names.forEach((name, i) => { const share = cfg.quota.buckets[name].share; const n = share >= 1 ? total : i === names.length - 1 ? total - used : Math.floor(total * share); out[name] = n; if (share < 1) used += n; });
    return { total, buckets: out };
  }
  async function usage(cfg) { const u = await readJson(cfg.storage.usage_file, {}); return u.day === utcDay(now()) ? u : { day: utcDay(now()), total: 0, buckets: {} }; }
  // owner.json — единственный источник имени и часового пояса; сохранённый cfg.owner — только запасной вариант, если owner.json нет.
  const ownerOf = cfg => { const o = ownerName(); if (o.name === DEFAULT_OWNER.name && cfg.owner) return cfg.owner; return { name: o.name, name_genitive: o.genitive, utc_offset_hours: o.utc_offset_hours }; };
  const resetText = cfg => { cfg = { ...cfg, owner: ownerOf(cfg) }; const h = (24 + (cfg.owner?.utc_offset_hours ?? 0)) % 24; return `${String(h).padStart(2, '0')}:00 по времени ${cfg.owner?.name_genitive || cfg.owner?.name || 'владельца'}`; };
  async function quotaSummary(cfg) {
    const u = await usage(cfg), l = limits(cfg);
    const buckets = Object.fromEntries(Object.entries(l.buckets).map(([name, limit]) => [name, { title: cfg.quota.buckets[name].title, used: u.buckets[name] || 0, limit, remaining: Math.max(0, limit - (u.buckets[name] || 0)) }]));
    return { day: u.day, used: u.total, limit: l.total, remaining: Math.max(0, l.total - u.total), buckets, resets: resetText(cfg) };
  }
  async function reserve(cfg, bucket) {
    return lock(async () => {
      const u = await usage(cfg), l = limits(cfg);
      if (!(bucket in l.buckets)) throw fail(400, 'Неизвестная квота.');
      const busy = inflight.get(bucket) || 0, total = [...inflight.values()].reduce((a, b) => a + b, 0);
      if ((u.buckets[bucket] || 0) + busy >= l.buckets[bucket]) throw fail(429, `Квота «${cfg.quota.buckets[bucket].title}» на сегодня исчерпана (${l.buckets[bucket]} в сутки). Обновится в ${resetText(cfg)}.`);
      if (u.total + total >= l.total) throw fail(429, `Общий лимит генерации на сегодня исчерпан (${l.total} в сутки). Обновится в ${resetText(cfg)}.`);
      inflight.set(bucket, busy + 1);
    });
  }
  async function commit(cfg, bucket, ok) {
    return lock(async () => {
      inflight.set(bucket, Math.max(0, (inflight.get(bucket) || 1) - 1));
      if (!ok) return;
      const u = await usage(cfg); u.total++; u.buckets[bucket] = (u.buckets[bucket] || 0) + 1; await writeJson(cfg.storage.usage_file, u);
    });
  }
  async function providerStatus(cfg, p) {
    if (!adapters[p.adapter]) return { ok: false, reason: `нет адаптера «${p.adapter}»` };
    if (!p.enabled) return { ok: false, reason: p.note ? `выключено — ${p.note}` : 'выключено техником' };
    return adapters[p.adapter](p).ready();
  }
  async function prefs(cfg) { return readJson(cfg.storage.prefs_file, {}); }
  /** The provider list for a kind: its own ones plus the shared («общий») backends. */
  const providersFor = (cfg, kind) => cfg.providers.filter(p => kindsOf(p).includes(kind));
  async function choose(cfg, kind, session, requested) {
    const list = providersFor(cfg, kind);
    const saved = (await prefs(cfg))[session]?.[kind];
    const order = [requested, saved, ...list.filter(p => p.default).map(p => p.id), ...list.map(p => p.id)].filter(Boolean);
    for (const id of order) { const p = list.find(x => x.id === id); if (p && (await providerStatus(cfg, p)).ok) return p; if (id === requested) { const why = p ? (await providerStatus(cfg, p)).reason : 'нет такого сервиса'; throw fail(409, `Сервис недоступен: ${why}.`); } }
    throw fail(409, kind === 'video' ? 'Генерация видео пока недоступна: сервис не подключён (бесплатного нет). Техник включит его в конфиге сервера, когда владелец выберет сервис.' : 'Нет подключённого сервиса генерации картинок.');
  }

  const api = {
    async capabilities(session = '') {
      const cfg = await load(), quota = await quotaSummary(cfg), saved = (await prefs(cfg))[session] || {};
      const kinds = {};
      for (const kind of ['image', 'video']) {
        const providers = [];
        for (const p of providersFor(cfg, kind)) {
          const st = await providerStatus(cfg, p);
          providers.push({ id: p.id, title: p.title, model: p.models?.square || p.model || p.space || '', status: st.ok ? 'ready' : 'unavailable', reason: st.ok ? '' : st.reason, formats: p.formats || [], durations: p.durations || [], models: modelList(p), shared: kindsOf(p).length > 1 });
        }
        const ready = providers.filter(p => p.status === 'ready');
        const selected = ready.find(p => p.id === saved[kind]) || ready.find(p => cfg.providers.find(x => x.id === p.id)?.default) || ready[0] || null;
        kinds[kind] = { available: Boolean(selected), reason: selected ? '' : (kind === 'video' ? 'Видео пока недоступно: сервис не подключён (бесплатного нет).' : 'Нет подключённого сервиса.'),
          selected: selected?.id || null, model: selected ? (saved[`${kind}_model`] || '') : '', formats: (selected?.formats || ['square', 'landscape', 'portrait']).map(id => ({ id, label: FORMATS[id]?.label || id })), durations: selected?.durations || [], providers };
      }
      return { kinds, quota: { ...quota, chats_remaining: quota.buckets.chats?.remaining ?? quota.remaining } };
    },
    async setPreference(session, kind, provider, model) {
      const cfg = await load();
      if (!['image', 'video'].includes(kind) || !/^[a-zA-Z0-9_-]{1,120}$/.test(session || '')) throw fail(400, 'Некорректный выбор.');
      const p = cfg.providers.find(x => x.id === provider && kindsOf(x).includes(kind)); if (!p) throw fail(404, 'Нет такого сервиса.');
      const st = await providerStatus(cfg, p); if (!st.ok) throw fail(409, `Сервис недоступен: ${st.reason}.`);
      const models = modelList(p);
      if (model !== undefined && model !== null && model !== '') {
        if (!models.length) throw fail(400, 'У этого сервиса нельзя выбрать модель.');
        if (!models.some(m => m.id === model)) throw fail(400, 'Нет такой модели у сервиса.');
      }
      return lock(async () => {
        const all = await prefs(cfg);
        const slot = { ...(all[session] || {}) };
        slot[kind] = provider;
        if (model) slot[`${kind}_model`] = model; else delete slot[`${kind}_model`];
        all[session] = slot;
        await writeJson(cfg.storage.prefs_file, all);
        return { session, kind, provider, model: slot[`${kind}_model`] || '' };
      });
    },
    /** Caller by key: a local request with X-Generation-Key → its bucket; otherwise «chats». */
    async callerBucket(key) {
      const cfg = await load();
      if (!key) return 'chats';
      for (const caller of Object.values(cfg.callers || {})) {
        try { const expected = (await readFile(caller.key_file, 'utf8')).trim(); if (expected.length >= 24 && expected === key) return caller.bucket; } catch {}
      }
      throw fail(403, 'Неверный ключ вызова генерации.');
    },
    /** Runs one generation synchronously (quota first); returns the file for the caller to deliver. */
    async generate({ kind = 'image', prompt, format = 'square', duration, provider, model, image, session = '', bucket = 'chats', onProgress } = {}) {
      const cfg = await load();
      const text = typeof prompt === 'string' ? prompt.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
      if (!text || text.length > 1000) throw fail(400, 'Опишите, что сгенерировать: от 1 до 1000 символов.');
      if (!['image', 'video'].includes(kind)) throw fail(400, 'Тип: картинка или видео.');
      const p = await choose(cfg, kind, session, provider);
      if (!(p.formats || []).includes(format)) throw fail(400, `Формат для «${p.title}»: ${(p.formats || []).map(f => FORMATS[f]?.label || f).join(', ')}.`);
      if (kind === 'video' && duration !== undefined && !(p.durations || []).includes(Number(duration))) throw fail(400, `Длительность: ${(p.durations || []).join(', ')} с.`);
      // The owner may pick a model of the chosen service; it must belong to that service.
      const models = modelList(p);
      let wanted = typeof model === 'string' && model ? model : '';
      if (wanted && !models.some(m => m.id === wanted)) throw fail(400, 'Нет такой модели у сервиса.');
      if (!wanted) wanted = (await prefs(cfg))[session]?.[`${kind}_model`] || '';
      if (wanted && !models.some(m => m.id === wanted)) wanted = '';
      await reserve(cfg, bucket);
      let made;
      try { onProgress?.({ stage: 'running', provider: p.id }); made = await adapters[p.adapter](p).run({ prompt: text, format, duration: Number(duration) || undefined, model: wanted || undefined, image: kind === 'image' && Buffer.isBuffer(image) ? image : undefined }); }
      catch (error) { await commit(cfg, bucket, false); throw error; }
      await commit(cfg, bucket, true);
      return { ...made, kind, provider: p.id, provider_title: p.title, prompt: text, format, model: made.model || wanted, quota: await quotaSummary(cfg) };
    },
    /** Background job for clients: progress by polling; deliver(result) puts the file into the chat. */
    startJob(options, deliver) {
      const id = `gen_${randomUUID().replaceAll('-', '')}`, job = { id, kind: options.kind || 'image', status: 'running', started: now(), session: options.session };
      jobs.set(id, job);
      for (const [key, value] of jobs) if (now() - value.started > 3_600_000) jobs.delete(key);
      (async () => {
        try { const made = await api.generate(options); job.file = await deliver(made); job.quota = made.quota; job.model = made.model; job.prompt_en = made.prompt_en; job.status = 'done'; }
        catch (error) { job.status = 'error'; job.error = error.status ? error.message : 'Не удалось сгенерировать.'; job.code = error.status || 503; }
        finally { job.finished = now(); }
      })();
      return api.job(id);
    },
    job(id) {
      const job = jobs.get(id); if (!job) return null;
      return { id: job.id, kind: job.kind, status: job.status, elapsed_s: Math.round(((job.finished || now()) - job.started) / 1000), ...(job.file ? { file: job.file } : {}), ...(job.error ? { error: job.error } : {}), ...(job.quota ? { quota: job.quota } : {}), ...(job.model ? { model: job.model } : {}) };
    },
    async quota() { return quotaSummary(await load()); },
    config: load,
  };
  return api;
}
void SIZES;
