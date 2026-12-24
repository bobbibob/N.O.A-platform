// Useful links (🔗 Ссылки): a server-side JSON list agents edit through the local API, plus live tunnel addresses.
// Only https, only allowed hosts, no credentials or secret-looking query parameters; never passwords or keys.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { configured, hostsConfigured, networkConfig } from './netconfig.mjs';

const OWN_HOSTS = hostsConfigured('allowedHosts', []);
const EXACT = new Set([...OWN_HOSTS, 'drive.google.com', 'docs.google.com', 'github.com', 'studio.youtube.com', 'www.youtube.com', 'youtube.com',
  'elevenlabs.io', 'ads.google.com', 'rdp-onedash.ru', 'ollama.com', 'console.cloud.google.com', 'myaccount.google.com',
  'developers.mercadolivre.com.br', 'vendedores.mercadolivre.com.br', 'www.mercadolivre.com.br', 'console.runpod.io',
  'app.klingai.com', 'app.pixverse.ai', 'hailuoai.video']);
const SUFFIX = ['.trycloudflare.com', '.lhr.life', '.ngrok-free.app', '.ngrok-free.dev', '.ngrok.app', '.proxy.runpod.net'];
const OWN_PORTS = new Set(['', '8443']);   // our IPs: the web (443) and OmniRoute (8443)
const SECRET_PARAM = /^(key|api[_-]?key|token|access[_-]?token|auth|password|passwd|secret|sig|signature|code)$/i;
export const LINK_GROUPS = ['Серверы', 'Приложение', 'Google Drive', 'Сервисы', 'Видео-сервисы', 'Mercado Livre', 'Резервные туннели'];

export function linkUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\s<>"'`]/.test(value)) return null;
  let url; try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname;
  const own = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) && OWN_HOSTS.includes(host);
  if (!(EXACT.has(host) || SUFFIX.some(suffix => host.endsWith(suffix) && host.length > suffix.length))) return null;
  if (url.port && !(own && OWN_PORTS.has(url.port))) return null;
  for (const key of url.searchParams.keys()) if (SECRET_PARAM.test(key)) return null;
  if (url.hash.length > 200) return null;
  return url.href;
}

const clean = (text, max) => (typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '');
export function validateLink(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['id', 'title', 'note', 'url', 'group'].includes(key))) throw Object.assign(new Error('Поля: title, url, note, group (и id для изменения).'), { status: 400 });
  const title = clean(input.title), note = clean(input.note ?? ''), url = linkUrl(input.url), group = clean(input.group ?? 'Сервисы');
  if (!title || title.length > 80) throw Object.assign(new Error('Название: 1–80 символов.'), { status: 400 });
  if (note.length > 240) throw Object.assign(new Error('Пояснение: до 240 символов.'), { status: 400 });
  if (!url) throw Object.assign(new Error('Ссылка: только https на разрешённые хосты, без логина/пароля и ключей в адресе.'), { status: 400 });
  if (!LINK_GROUPS.includes(group) || group === 'Резервные туннели') throw Object.assign(new Error(`Группа: ${LINK_GROUPS.slice(0, -1).join(', ')}.`), { status: 400 });
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(input.id))) throw Object.assign(new Error('Некорректный id.'), { status: 400 });
  return { title, note, url, group };
}

const SERVER_CARDS = [];   // карточки серверов — в hosts.json (serverCards), см. hosts.example.json
export const DEFAULT_LINKS = [
  ...hostsConfigured('serverCards', SERVER_CARDS),
  ['youtube-studio', 'Сервисы', 'YouTube Studio', 'Канал: видео, аудиодорожки, статистика.', 'https://studio.youtube.com/'],
  ['elevenlabs', 'Сервисы', 'ElevenLabs · подписка', 'Тариф и остаток символов озвучки.', 'https://elevenlabs.io/app/subscription'],
  ['google-ads', 'Сервисы', 'Google Ads', 'Рекламный кабинет (участник 3).', 'https://ads.google.com/'],
  ['hosting-panel', 'Сервисы', 'Панель хостинга', 'Управление VPS у провайдера.', 'https://rdp-onedash.ru/'],
  ['ollama-keys', 'Сервисы', 'Ollama · ключи', 'Страница ключей Ollama (сами ключи здесь не хранятся).', 'https://ollama.com/settings/keys'],
].map(([id, group, title, note, url]) => ({ id, group, title, note, url }));

// Live tunnels: each service writes its current public address to a file; read at most every 10 minutes.
export const TUNNEL_SOURCES = [
  { id: 'tunnel-cloudflare', title: 'Резервный туннель · Cloudflare', note: 'Временный адрес Quick Tunnel; меняется при перезапуске службы.', file: '/run/alina-tunnel/origin' },
  { id: 'tunnel-lhr', title: 'Резервный туннель · localhost.run', note: 'Временный адрес lhr.life; меняется при перезапуске службы.', file: '/run/alina-lhr/origin' },
  { id: 'tunnel-ngrok', title: 'Резервный туннель · ngrok', note: 'Постоянный домен ngrok.', file: '/root/.config/noa/ngrok-domain', domain: true },
];

// Is the tunnel alive? One light request (8 s); ngrok's own error page (e.g. ERR_NGROK_725, monthly limit) counts as down.
export async function probeTunnel(url) {
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'manual', headers: { 'ngrok-skip-browser-warning': '1' }, signal: AbortSignal.timeout(8000) });
    const code = response.status >= 400 ? (/ERR_NGROK_\d+/.exec(await response.text().catch(() => ''))?.[0] || '') : '';
    return response.status < 400 ? { ok: true } : { ok: false, detail: code === 'ERR_NGROK_725' ? 'не отвечает: исчерпан месячный лимит трафика ngrok' : `не отвечает (HTTP ${response.status}${code ? ', ' + code : ''})` };
  } catch { return { ok: false, detail: 'не отвечает (нет соединения)' }; }
}

// Regular links: 'ok' (answers), 'auth' (login wall / private page: 401, 403, 404 on an external site — alive, not dead), 'down' (no answer, 5xx; on our own servers any 4xx).
export async function probeLinkHealth(url) {
  const host = new URL(url).hostname, own = OWN_HOSTS.includes(host);
  try {
    // 29.11 (Роман): свой сервер под нагрузкой отвечает 1–8 с — даём 25 с; Range — не тянуть APK/zip целиком ради проверки
    const response = await fetch(url, { method: 'GET', redirect: 'manual', headers: { 'ngrok-skip-browser-warning': '1', ...(own ? { Range: 'bytes=0-0' } : {}) }, signal: AbortSignal.timeout(own ? 25000 : 8000) });
    await response.body?.cancel().catch(() => {});
    const code = response.status;
    if (code < 400) return { state: 'ok' };
    if (code >= 500 || (own && code !== 401)) return { state: 'down', detail: `не отвечает (HTTP ${code})` };
    return { state: 'auth', detail: `нужен вход или закрытая страница (HTTP ${code})` };
  } catch { return { state: 'down', detail: 'не отвечает (нет соединения)' }; }
}
export const HIDE_AFTER = 3;   // consecutive 'down' checks before a link is marked unavailable (and collapsed in the UI)

export function createLinksStore({ file = '/root/.config/noa/useful-links.json', tunnels = TUNNEL_SOURCES, now = Date.now, ttl = 600_000, probe = probeTunnel, probeLink = probe === probeTunnel ? probeLinkHealth : probe } = {}) {
  const health = new Map();   // id -> { state, detail, down (consecutive), checked_at }; in memory, the file keeps every link
  let checking = null;
  let chain = Promise.resolve(), tunnelCache = null, refreshing = null, timer = null;
  async function load() {
    try { const data = JSON.parse(await readFile(file, 'utf8')); if (Array.isArray(data.links)) return data.links; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    // В новой сети (есть network.json) каталог ссылок VPS1 не подсеивается: ссылки добавляет сама сеть.
    return networkConfig() ? [] : DEFAULT_LINKS.map(link => ({ ...link }));
  }
  async function save(links) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file + '.tmp', JSON.stringify({ links, updated_at: new Date(now()).toISOString() }, null, 2) + '\n', { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  const mutate = fn => { const next = chain.then(async () => { const links = await load(); const result = await fn(links); await save(links); return result; }); chain = next.catch(() => {}); return next; };
  // Stale-while-revalidate: after ttl the previous list is served at once and a single background re-read
  // (tunnels probed in parallel) replaces it; only the very first read waits.
  function readTunnels() {
    return refreshing ||= (async () => {
      const value = (await Promise.all(tunnels.map(async source => {
        let raw = '';
        try { raw = (await readFile(source.file, 'utf8')).trim().split('\n')[0]; } catch { return null; }
        const url = linkUrl(source.domain && !raw.startsWith('https://') ? `https://${raw}/` : raw);
        if (!url) return null;
        const health = probe ? await probe(url).catch(() => ({ ok: false, detail: 'не отвечает' })) : { ok: true };
        return { id: source.id, group: 'Резервные туннели', title: source.title, note: source.note, url, auto: true, ok: health.ok, ...(health.detail ? { detail: health.detail } : {}), ...(health.ok ? {} : { unavailable: true }), checked_at: new Date(now()).toISOString() };
      }))).filter(Boolean);
      tunnelCache = { until: now() + ttl, value };
      return value;
    })().finally(() => { refreshing = null; });
  }
  async function liveTunnels() {
    if (tunnelCache && tunnelCache.until > now()) return tunnelCache.value;
    if (tunnelCache) { readTunnels().catch(() => {}); return tunnelCache.value; }
    return readTunnels();
  }
  function checkLinks() {
    if (!probeLink) return Promise.resolve();
    return checking ||= (async () => {
      const links = await load();
      // 29.11 (Роман): свои адреса — по одному (12 разом к перегруженному вебу падали по таймауту и все ссылки прятались), внешние — параллельно
      let ownChain = Promise.resolve();
      const isOwn = url => { try { return OWN_HOSTS.includes(new URL(url).hostname); } catch { return false; } };
      await Promise.all(links.map(async link => {
        const run = () => Promise.resolve(probeLink(link.url)).catch(() => ({ state: 'down', detail: 'не отвечает' }));
        const result = isOwn(link.url) ? await (ownChain = ownChain.then(run, run)) : await run();
        const state = result.state || (result.ok ? 'ok' : 'down');
        const previous = health.get(link.id);
        health.set(link.id, { state, detail: result.detail, down: state === 'down' ? (previous?.down || 0) + 1 : 0, checked_at: new Date(now()).toISOString() });
      }));
      for (const id of health.keys()) if (!links.some(link => link.id === id)) health.delete(id);
    })().catch(() => {}).finally(() => { checking = null; });
  }
  const withHealth = link => {
    const item = health.get(link.id);
    if (!item) return link;
    return { ...link, state: item.state, checked_at: item.checked_at, ...(item.detail ? { detail: item.detail } : {}), ...(item.down >= HIDE_AFTER ? { unavailable: true } : {}) };
  };
  return {
    async list() {
      // Tunnel addresses are re-read every 10 minutes in the background (and at most that often on reads).
      if (!timer && ttl > 0) { timer = setInterval(() => { readTunnels().catch(() => {}); checkLinks(); }, ttl); timer.unref?.(); checkLinks(); }
      return [...(await load()).map(withHealth), ...(await liveTunnels())];
    },
    async upsert(input) {
      const link = validateLink(input);
      return mutate(links => {
        const id = input.id || (link.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'link') + '-' + randomUUID().slice(0, 6);
        if (id.startsWith('tunnel-')) throw Object.assign(new Error('Туннели обновляются автоматически.'), { status: 400 });
        const index = links.findIndex(item => item.id === id);
        if (index < 0 && links.length >= 100) throw Object.assign(new Error('Не больше 100 ссылок.'), { status: 400 });
        if (index >= 0) links[index] = { id, ...link }; else links.push({ id, ...link });
        return { id, ...link };
      });
    },
    remove(id) {
      return mutate(links => {
        const index = links.findIndex(item => item.id === id);
        if (index < 0) throw Object.assign(new Error('Ссылка не найдена.'), { status: 404 });
        return links.splice(index, 1)[0];
      });
    },
    checkLinks,
    refreshTunnels() { return readTunnels(); },
  };
}
