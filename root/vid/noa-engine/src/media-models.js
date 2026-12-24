// Модели для генерации из общего списка подключённых провайдеров (~/.noa/providers.json).
// Вид модели: явный (entry.models: [{id,kind}]) или по имени; живой список — GET <baseUrl>/models.
const IMAGE = /(dall-?e|gpt-image|imagen|flux|sdxl|stable-?diffusion|sd3|midjourney|seedream|recraft|ideogram|qwen-image|nano-?banana|image)/i;
const VIDEO = /(sora|veo|ltx|runway|(?<![a-z])kling|wan\d?|hunyuan-?video|cogvideo|(?<![a-z])luma|(?<![a-z])pika|seedance|hailuo|video)/i;
export function classify(id) { if (VIDEO.test(id)) return 'video'; if (IMAGE.test(id)) return 'image'; return 'chat'; }
export const providerName = (e, i) => e.name ?? `${e.type}${i}`;

export async function listMediaModels(chain, { fetchImpl = fetch, live = true } = {}) {
  const out = [];
  for (const [i, e] of (chain ?? []).entries()) {
    if (e.type === 'claude') continue;
    const name = providerName(e, i), base = e.type === 'opencode-free' ? (e.baseUrl ?? 'https://opencode.ai/zen/v1') : e.baseUrl;
    let ids = (e.models ?? []).map(m => typeof m === 'string' ? { id: m, kind: classify(m) } : { id: m.id, kind: m.kind ?? classify(m.id) });
    if (live && base) {
      try {
        const r = await fetchImpl(base.replace(/\/$/, '') + '/models', { headers: e.apiKey ? { authorization: 'Bearer ' + e.apiKey } : {} });
        if (r.ok) for (const m of (await r.json()).data ?? []) if (!ids.some(x => x.id === m.id)) ids.push({ id: m.id, kind: classify(m.id) });
      } catch {}
    }
    if (e.model && !ids.some(x => x.id === e.model)) ids.push({ id: e.model, kind: classify(e.model) });
    for (const m of ids) if (m.kind !== 'chat') out.push({ provider: name, kind: m.kind, model: m.id });
  }
  return out;
}
// Бэкенд {ref:"имя провайдера", model} → готовый backend для media.js
export function resolveRef(backend, chain, kind) {
  if (!backend?.ref) return backend;
  const i = (chain ?? []).findIndex((e, idx) => providerName(e, idx) === backend.ref);
  if (i < 0) throw new Error(`провайдер «${backend.ref}» не найден в providers.json`);
  const e = chain[i], baseUrl = e.type === 'opencode-free' ? (e.baseUrl ?? 'https://opencode.ai/zen/v1') : e.baseUrl;
  return { type: kind === 'video' ? 'openai-videos' : 'openai-images', baseUrl, apiKey: e.apiKey ?? (e.type === 'opencode-free' ? 'public' : undefined), model: backend.model };
}
