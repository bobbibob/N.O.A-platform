// Каталог сервисов генерации с собственным API. Пресет превращается в backend типа http-job.
// ВАЖНО: пресеты составлены по публичной документации и НЕ проверены живыми ключами (verified:false) — поля можно переопределить в media.json.
// Использование в media.json: {"service":"replicate","apiKey":"…","model":"black-forest-labs/flux-schnell"} (apiKey можно заменить на env: "apiKeyEnv":"REPLICATE_API_TOKEN").
import { envKey, readKeyFile } from './key-store.js';
export const SERVICES = {
  replicate: { kinds: ['image', 'video'], verified: false, env: 'REPLICATE_API_TOKEN',
    make: b => ({ type: 'http-job', submitUrl: `https://api.replicate.com/v1/models/${b.model}/predictions`, statusUrl: 'https://api.replicate.com/v1/predictions/{id}', apiKey: b.apiKey, bodyWrap: 'input', noModel: true, resultPath: 'output', errorPath: 'error' }) },
  fal: { kinds: ['image', 'video'], verified: false, env: 'FAL_KEY',
    make: b => ({ type: 'http-job', submitUrl: `https://queue.fal.run/${b.model}`, statusUrl: `https://queue.fal.run/${b.model}/requests/{id}/status`, resultUrl: `https://queue.fal.run/${b.model}/requests/{id}`, authScheme: 'Key', apiKey: b.apiKey, idPath: 'request_id', noModel: true, statusMap: { COMPLETED: 'done' }, resultPath: 'images.0.url|video.url' }) },
  openai: { kinds: ['image', 'video'], verified: false, env: 'OPENAI_API_KEY', make: (b, kind) => ({ type: kind === 'video' ? 'openai-videos' : 'openai-images', baseUrl: 'https://api.openai.com/v1', apiKey: b.apiKey, model: b.model }) },
  together: { kinds: ['image'], verified: false, env: 'TOGETHER_API_KEY', make: b => ({ type: 'openai-images', baseUrl: 'https://api.together.xyz/v1', apiKey: b.apiKey, model: b.model }) },
  custom: { kinds: ['image', 'video'], verified: true, make: b => ({ type: 'http-job', ...b }) },
};
export function resolveService(b, kind, env = process.env) {
  if (!b?.service) return b;
  const s = SERVICES[b.service]; if (!s) throw new Error(`неизвестный сервис «${b.service}» (есть: ${Object.keys(SERVICES).join(', ')})`);
  if (!s.kinds.includes(kind)) throw new Error(`сервис ${b.service} не умеет ${kind}`);
  const apiKey = b.apiKey ?? (b.apiKeyFile && readKeyFile(b.apiKeyFile)) ?? env[b.apiKeyEnv ?? s.env] ?? envKey(b.apiKeyEnv ?? s.env, env); if (!apiKey && b.service !== 'custom') throw new Error(`нет ключа для ${b.service} (apiKey или env ${b.apiKeyEnv ?? s.env})`);
  return { ...s.make({ ...b, apiKey }, kind), ...(b.override ?? {}) };
}
export const listServices = () => Object.entries(SERVICES).map(([name, s]) => ({ name, kinds: s.kinds, verified: s.verified, env: s.env }));
