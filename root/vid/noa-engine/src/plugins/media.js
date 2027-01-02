// Генерация фото и видео. Конфиг ~/.noa/media.json:
// { "shared": true, "common": {backend}, "image": {backend}, "video": {backend} }
// shared=true («галочка общий») — один бэкенд common обслуживает и фото, и видео; shared=false — у каждого вида свой.
// backend: {type:"openai-images", baseUrl, apiKey, model, size} | {type:"http-job", submitUrl, statusUrl, apiKey, model, headers, resultPath}
// Файлы результата сохраняются в outDir; инструменты возвращают пути.
import fs from 'node:fs';
import path from 'node:path';
import { resolveRef } from '../media-models.js';
import { resolveService } from '../media-services.js';

export function pickBackend(cfg, kind) {
  const b = cfg?.shared ? cfg.common : cfg?.[kind];
  if (!b) throw new Error(`не настроен бэкенд для ${kind === 'image' ? 'фото' : 'видео'} (${cfg?.shared ? 'common' : kind}) в media.json`);
  return b;
}
const hdr = b => ({ 'content-type': 'application/json', ...(b.apiKey ? { authorization: (b.authScheme ?? 'Bearer') + ' ' + b.apiKey } : {}), ...(b.headers ?? {}) });
const save = async (outDir, name, buf) => { fs.mkdirSync(outDir, { recursive: true }); const f = path.join(outDir, name); fs.writeFileSync(f, buf); return f; };
const dig = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);

async function openaiImages(b, { prompt, size }, { fetchImpl, outDir }) {
  const r = await fetchImpl(b.baseUrl.replace(/\/$/, '') + '/images/generations', { method: 'POST', headers: hdr(b), body: JSON.stringify({ model: b.model, prompt, size: size ?? b.size ?? '1024x1024', n: 1, response_format: 'b64_json' }) });
  if (!r.ok) throw new Error(`images HTTP ${r.status}`);
  const d = (await r.json()).data?.[0]; if (!d) throw new Error('пустой ответ images');
  const buf = d.b64_json ? Buffer.from(d.b64_json, 'base64') : Buffer.from(await (await fetchImpl(d.url)).arrayBuffer());
  return save(outDir, `img-${Date.now()}.png`, buf);
}
// Универсальный асинхронный job: POST submitUrl → id; GET statusUrl (с {id}) до status done/succeeded; результат — URL по resultPath.
async function httpJob(b, { prompt, kind, ...rest }, env) {
  const { fetchImpl, outDir, sleep, pollMs, maxPolls } = env;
  const r = await fetchImpl(b.submitUrl, { method: 'POST', headers: hdr(b), body: JSON.stringify(b.bodyWrap ? { [b.bodyWrap]: { prompt, ...rest, ...(b.extra ?? {}) } } : { ...(b.noModel ? {} : { model: b.model }), prompt, ...rest, ...(b.extra ?? {}) }) });
  if (!r.ok) throw new Error(`job submit HTTP ${r.status}`);
  const sub = await r.json(); const id = dig(sub, b.idPath ?? 'id'); if (!id) throw new Error('нет id задачи');
  for (let i = 0; i < maxPolls; i++) {
    const s = await (await fetchImpl(b.statusUrl.replace('{id}', encodeURIComponent(id)), { headers: hdr(b) })).json();
    let st = String(dig(s, b.statusPath ?? 'status')); st = String(b.statusMap?.[st] ?? st).toLowerCase();
    if (['done', 'succeeded', 'completed', 'success'].includes(st)) {
      let src = s; if (b.resultUrl) src = await (await fetchImpl(b.resultUrl.replace('{id}', encodeURIComponent(id)), { headers: hdr(b) })).json();
      const pick = p => { const v = dig(src, p); return Array.isArray(v) ? v[0] : v; };
      const url = b.resultPath === '__content' ? env.contentUrl(id) : (b.resultPath ?? 'output.0').split('|').map(pick).find(Boolean); if (!url) throw new Error('нет результата');
      return save(outDir, `${kind}-${Date.now()}${path.extname(new URL(url).pathname) || (kind === 'video' ? '.mp4' : '.png')}`, Buffer.from(await (await fetchImpl(url)).arrayBuffer()));
    }
    if (['failed', 'error', 'canceled'].includes(st)) throw new Error('задача не удалась: ' + (dig(s, b.errorPath ?? 'error') ?? st));
    await sleep(pollMs);
  }
  throw new Error('таймаут ожидания результата');
}
// OpenAI-совместимое видео (Sora-стиль): POST /videos → GET /videos/{id} до completed → GET /videos/{id}/content
async function openaiVideos(b, input, env) {
  const base = b.baseUrl.replace(/\/$/, '');
  return httpJob({ ...b, submitUrl: base + '/videos', statusUrl: base + '/videos/{id}', resultPath: '__content', extra: { seconds: input.duration ? String(input.duration) : undefined } }, { ...input, kind: 'video' }, { ...env, contentUrl: id => `${base}/videos/${encodeURIComponent(id)}/content` });
}
export function mediaTools(cfg, { chain, outDir, fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), pollMs = 5000, maxPolls = 240 } = {}) {
  const env = { fetchImpl, outDir, sleep, pollMs, maxPolls };
  const run = kind => async input => {
    const b = resolveService(resolveRef(pickBackend(cfg, kind), chain, kind), kind);
    const f = b.type === 'openai-images' && kind === 'image' ? await openaiImages(b, input, env)
      : b.type === 'openai-videos' && kind === 'video' ? await openaiVideos(b, input, env)
      : b.type === 'http-job' ? await httpJob(b, { ...input, kind }, env)
      : (() => { throw new Error(`бэкенд ${b.type} не подходит для ${kind}`); })();
    return JSON.stringify({ file: f });
  };
  return [
    { name: 'generate_image', description: 'Сгенерировать фото/изображение по описанию, вернуть путь к файлу', schema: { type: 'object', properties: { prompt: { type: 'string' }, size: { type: 'string' } }, required: ['prompt'] }, run: run('image') },
    { name: 'generate_video', description: 'Сгенерировать видео по описанию (опц. image — стартовый кадр), вернуть путь к файлу', schema: { type: 'object', properties: { prompt: { type: 'string' }, image: { type: 'string' }, duration: { type: 'number' } }, required: ['prompt'] }, run: run('video') },
  ];
}
export function loadMediaConfig(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
export function setShared(file, shared) { const c = loadMediaConfig(file) ?? {}; c.shared = !!shared; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(c, null, 2)); return c; }
