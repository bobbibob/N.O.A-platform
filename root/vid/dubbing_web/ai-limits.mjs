// AI usage limits for the top bar and providers panel (owner, 6 Oct 2026).
// Aggregates limits/usage from multiple providers. Keys read from /root/.config/noa/provider-keys.env.
// Values never returned to browser; only derived status (ok/limited/quota_exhausted/error).
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { createProviderLimits } from './provider-limits.mjs';
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const TOKEN_FILE = process.env.CLAUDE_OAUTH_TOKEN_FILE ?? '/root/.config/noa/claude-oauth-token-2';

const OPENAI_SCRIPT = fileURLToPath(new URL('./openai-usage.py', import.meta.url));
const runOpenAi = () => new Promise(resolve => execFile('python3', [OPENAI_SCRIPT], { timeout: 45_000 }, (error, stdout) => {
  try { resolve(JSON.parse(stdout).accounts ?? []); } catch { resolve(null); }
}));

export function createAiLimits({ credentialsFile = path.join(os.homedir(), '.claude', '.credentials.json'), tokenFile = TOKEN_FILE, fetchImpl = fetch, ttlMs = 60_000, headerTtlMs = 5 * 60_000, openAiTtlMs = 5 * 60_000, openAiImpl = runOpenAi } = {}) {
  let cached = null, at = 0, pending = null, openai = null, openaiAt = 0, openaiPending = null;
  const providerLimits = createProviderLimits({ fetchImpl });

  async function fetchWithTimeout(url, options = {}, timeout = 15000) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeout);
    return fetchImpl(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(id));
  }

  const window = value => value && Number.isFinite(value.utilization) ? { percent: Math.round(value.utilization), resets_at: value.resets_at || null } : null;
  const fromHeaders = (headers, key) => {
    const raw = Number(headers.get(`anthropic-ratelimit-unified-${key}-utilization`));
    if (!headers.has(`anthropic-ratelimit-unified-${key}-utilization`) || !Number.isFinite(raw)) return null;
    const reset = Number(headers.get(`anthropic-ratelimit-unified-${key}-reset`));
    return { percent: Math.round(raw <= 1 ? raw * 100 : raw), resets_at: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : null };
  };

  async function loadSetupToken(token) {
    const response = await fetchWithTimeout(MESSAGES_URL, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 1, system: "You are Claude Code, Anthropic's official CLI for Claude.", messages: [{ role: 'user', content: '.' }] }),
    });
    const five_hour = fromHeaders(response.headers, '5h'), seven_day = fromHeaders(response.headers, '7d');
    if (!five_hour && !seven_day) throw new Error(`usage headers ${response.status}`);
    return { claude: { five_hour, seven_day }, checked_at: new Date().toISOString(), headerProbe: true };
  }

  async function load() {
    let setup = '';
    try { setup = tokenFile ? (await readFile(tokenFile, 'utf8')).trim() : ''; } catch {}
    if (setup) return loadSetupToken(setup);
    const token = JSON.parse(await readFile(credentialsFile, 'utf8'))?.claudeAiOauth?.accessToken;
    if (!token) throw new Error('no token');
    const response = await fetchWithTimeout(USAGE_URL, { headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`usage ${response.status}`);
    const data = await response.json();
    return { claude: { five_hour: window(data.five_hour), seven_day: window(data.seven_day) }, checked_at: new Date().toISOString() };
  }

  async function claudeLimits() {
    if (cached && Date.now() - at < (cached.headerProbe ? headerTtlMs : ttlMs)) return cached;
    pending ||= load().then(value => { cached = value; at = Date.now(); return value; }).finally(() => { pending = null; });
    try { return await pending; }
    catch (error) { if (cached) return { ...cached, stale: true }; throw error; }
  }

  async function openAiAccounts() {
    if (openai && Date.now() - openaiAt < openAiTtlMs) return openai;
    openaiPending ||= openAiImpl().then(value => { if (value) { openai = value; openaiAt = Date.now(); } return openai; }).finally(() => { openaiPending = null; });
    return openaiPending;
  }

  return async function aiLimits({ force = false } = {}) {
    const [claude, accounts, providers] = await Promise.allSettled([
      claudeLimits(),
      openAiAccounts(),
      providerLimits({ force }),
    ]);

    const accountList = accounts.status === 'fulfilled' ? accounts.value : null;
    const providersList = providers.status === 'fulfilled' ? providers.value : [];

    if (claude.status === 'rejected') {
      return { ...(accountList?.length ? { openai: accountList } : {}), checked_at: new Date().toISOString(), providers: providersList, claude_error: true };
    }

    const claudeValue = claude.value;
    if (accountList?.length) {
      return { ...claudeValue, openai: accountList, providers: providersList, checked_at: new Date().toISOString() };
    }
    return { ...claudeValue, providers: providersList, checked_at: new Date().toISOString() };
  };
}
