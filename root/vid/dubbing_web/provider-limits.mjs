import { readFile } from 'node:fs/promises';

const KEY_FILE = '/root/.config/noa/provider-keys.env';
const TTL = 5 * 60_000;
const names = ['OpenRouter', 'Groq', 'Berget', 'Ollama', 'OmniRoute'];

export function createProviderLimits({ fetchImpl = fetch, keysFile = KEY_FILE, now = Date.now } = {}) {
  let cached, at = 0, pending;
  async function keys() {
    try {
      const source = await readFile(keysFile, 'utf8');
      return Object.fromEntries(source.split('\n').map(line => {
        const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
        return match ? [match[1], match[2].replace(/^['"]|['"]$/g, '')] : [];
      }).filter(pair => pair.length));
    } catch { return {}; }
  }
  async function request(url, key, timeout = 8000) {
    const response = await fetchImpl(url, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) return { status: response.status === 401 || response.status === 403 ? 'auth' : 'error', detail: `HTTP ${response.status}` };
    return { status: 'reachable', data: await response.json() };
  }
  async function probe(name, url, key) {
    if (key === '') return { name, status: 'not_configured', detail: 'Ключ не задан' };
    try {
      const result = await request(url, key);
      return { name, status: result.status, ...(result.detail ? { detail: result.detail } : {}), data: result.data };
    } catch { return { name, status: 'unavailable', detail: 'Нет ответа' }; }
  }
  async function load() {
    const configured = await keys();
    const [router, groq, berget, ollama, omni] = await Promise.all([
      probe('OpenRouter', 'https://openrouter.ai/api/v1/key', configured.OPENROUTER_API_KEY || ''),
      probe('Groq', 'https://api.groq.com/openai/v1/models', configured.GROQ_API_KEY || ''),
      probe('Berget', 'https://api.berget.ai/v1/models', configured.BERGET_API_KEY || ''),
      probe('Ollama', 'http://127.0.0.1:11434/api/tags'),
      probe('OmniRoute', 'http://127.0.0.1:20130/api/models'),
    ]);
    const checked_at = new Date(now()).toISOString();
    const budget = router.data?.data;
    const amount = n => typeof n === 'number' && Number.isFinite(n) ? n : null;
    const entries = [
      { name: router.name, status: router.status, detail: router.detail,
        limit_usd: amount(budget?.limit), remaining_usd: amount(budget?.limit_remaining),
        resets_at: budget?.effective_budget?.resets_at || null },
      { name: groq.name, status: groq.status, detail: groq.detail, note: 'Лимит запросов API не сообщает' },
      // Listing models is not a balance or inference check. A previous inference returned insufficient balance.
      { name: berget.name, status: berget.status === 'reachable' ? 'unknown' : berget.status,
        detail: berget.detail, note: 'Баланс и доступность генерации не подтверждены' },
      { name: ollama.name, status: ollama.status, detail: ollama.detail, note: 'Локальный сервис' },
      { name: omni.name, status: omni.status, detail: omni.detail, note: 'Доступность моделей, не генерации' },
    ];
    return entries.map(entry => ({ ...entry, checked_at }));
  }
  return function providerLimits({ force = false } = {}) {
    if (!force && cached && now() - at < TTL) return Promise.resolve(cached);
    pending ||= load().then(value => { cached = value; at = now(); return value; })
      .catch(() => cached?.map(item => ({ ...item, stale: true })) ?? names.map(name => ({ name, status: 'unavailable' })))
      .finally(() => { pending = null; });
    return pending;
  };
}
