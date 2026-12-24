import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import http from 'node:http';
import { createApp } from './server.mjs';
import { MemoryQueueStore } from './drive-store.mjs';
import { createLinksStore, linkUrl, DEFAULT_LINKS } from './links-store.mjs';

test('link addresses: https only, allowed hosts, our ports, no credentials or key-like parameters', () => {
  for (const ok of ['https://192.0.2.10/', 'https://192.0.2.10:8443/', 'https://192.0.2.20/', 'https://drive.google.com/drive/folders/1zyX', 'https://studio.youtube.com/', 'https://elevenlabs.io/app/subscription', 'https://make-phenomenon-exercise-rows.trycloudflare.com/', 'https://f9e623978b2200.lhr.life/', 'https://ollama.com/settings/keys'])
    assert.ok(linkUrl(ok), ok);
  for (const bad of ['http://192.0.2.10/', 'https://evil.example/', 'https://drive.google.com.evil.example/', 'https://trycloudflare.com.evil.example/', 'https://.lhr.life/', 'https://github.com:8443/', 'https://192.0.2.10:22/', 'https://user:pw@github.com/', 'https://ollama.com/x?key=sk-123', 'https://github.com/?token=abc', 'https://ads.google.com/?Password=1', 'javascript:alert(1)', 'https://github.com/a b', 'https://github.com/"x', 42])
    assert.equal(linkUrl(bad), null, String(bad));
  for (const link of DEFAULT_LINKS) assert.ok(linkUrl(link.url), `default ${link.id} is valid`);
});

test('links store: defaults until first change, add/update/remove persist (0600), live tunnels re-read at most every 10 minutes', async () => {
  const file = join(TEST_ROOT, 'links', 'useful-links.json'), tunnel = join(TEST_ROOT, 'links', 'origin');
  await mkdir(join(TEST_ROOT, 'links'), { recursive: true });
  await writeFile(tunnel, 'https://make-phenomenon-exercise-rows.trycloudflare.com\n');
  let clock = 1_000_000;
  const store = createLinksStore({ file, tunnels: [{ id: 'tunnel-cloudflare', title: 'Резервный туннель · Cloudflare', note: 'x', file: tunnel }, { id: 'tunnel-missing', title: 'нет', note: '', file: join(TEST_ROOT, 'none') }], now: () => clock, ttl: 600_000, probe: async url => (url.includes('builders') ? { ok: false, detail: 'не отвечает (HTTP 403, ERR_NGROK_725)' } : { ok: true }) });
  let links = await store.list();
  assert.equal(links.filter(l => !l.auto).length, DEFAULT_LINKS.length);
  assert.deepEqual(links.filter(l => l.auto).map(l => l.url), ['https://make-phenomenon-exercise-rows.trycloudflare.com/']);
  const added = await store.upsert({ title: 'Документ', note: 'план', url: 'https://docs.google.com/document/d/abc/edit', group: 'Google Drive' });
  assert.match(added.id, /^link-[a-f0-9]{6}$|^[a-z0-9-]+-[a-f0-9]{6}$/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await store.upsert({ id: 'omniroute', title: 'OmniRoute', note: 'новое пояснение', url: 'https://192.0.2.10:8443/', group: 'Серверы' });
  links = await store.list();
  assert.equal(links.find(l => l.id === 'omniroute').note, 'новое пояснение');
  await store.remove(added.id);
  assert.ok(!(await store.list()).some(l => l.id === added.id));
  await assert.rejects(store.remove('nope'), /не найдена/);
  await assert.rejects(store.upsert({ title: 'x', url: 'https://evil.example/' }), /разрешённые хосты/);
  await assert.rejects(store.upsert({ title: 'x', url: 'https://github.com/', group: 'Резервные туннели' }), /Группа/);
  for (const url of ['https://app.klingai.com/', 'https://app.pixverse.ai/', 'https://hailuoai.video/', 'https://console.runpod.io/pods', 'https://www.mercadolivre.com.br/vendas/omni/lista', 'https://vendedores.mercadolivre.com.br/shipping/inbounds', 'https://developers.mercadolivre.com.br/devcenter/edit-app/3949369239597189']) assert.ok((await store.upsert({ title: 'x', url, group: url.includes('mercadolivre') ? 'Mercado Livre' : 'Видео-сервисы' })).url === url, url);
  await assert.rejects(store.upsert({ title: 'x', url: 'https://github.com/', password: '1' }), /Поля/);
  await assert.rejects(store.upsert({ id: 'tunnel-x', title: 'x', url: 'https://github.com/', group: 'Сервисы' }), /автоматически/);
  // Tunnel address changes: the old one is served until 10 minutes pass.
  await writeFile(tunnel, 'https://builders-explicit-remote-baths.trycloudflare.com\n');
  clock += 599_000; assert.equal((await store.list()).find(l => l.auto).url, 'https://make-phenomenon-exercise-rows.trycloudflare.com/');
  // After 10 minutes the old address is still answered at once while one background re-read runs.
  clock += 2_000; assert.equal((await store.list()).find(l => l.auto).url, 'https://make-phenomenon-exercise-rows.trycloudflare.com/');
  await store.refreshTunnels(); const fresh = (await store.list()).find(l => l.auto);
  assert.equal(fresh.url, 'https://builders-explicit-remote-baths.trycloudflare.com/');
  assert.equal(fresh.ok, false); assert.match(fresh.detail, /не отвечает/);
  assert.equal(fresh.unavailable, true, 'a dead tunnel is collapsed with the unavailable links');
  assert.ok(!(await readFile(file, 'utf8')).includes('trycloudflare'), 'tunnels are not stored in the list file');
});

test('/api/links: everyone reads; only a direct local request may add or delete (not via nginx/tunnel headers or another Host)', async t => {
  const linksStore = createLinksStore({ file: join(TEST_ROOT, 'links-api.json'), tunnels: [], probe: null });
  const server = createApp({ store: new MemoryQueueStore(), linksStore });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const request = (method, path, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, res => { let text = ''; res.on('data', d => { text += d; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(text || '{}') })); });
    req.on('error', reject); if (body) req.write(JSON.stringify(body)); req.end();
  });
  const listed = await request('GET', '/api/links', { headers: { 'x-forwarded-for': '203.0.113.5', host: '192.0.2.10' } });
  assert.equal(listed.status, 200); assert.ok(listed.data.links.some(l => l.id === 'omniroute')); assert.ok(listed.data.groups.includes('Серверы')); assert.ok(listed.data.groups.includes('Видео-сервисы') && listed.data.groups.includes('Mercado Livre'));
  const link = { title: 'Документ', url: 'https://docs.google.com/document/d/abc/edit', group: 'Google Drive' };
  for (const headers of [{ 'x-forwarded-for': '203.0.113.5' }, { host: 'f9e623978b2200.lhr.life' }, { 'cf-connecting-ip': '203.0.113.5' }, { forwarded: 'for=203.0.113.5' }])
    assert.equal((await request('POST', '/api/links', { body: link, headers })).status, 403, JSON.stringify(headers));
  const added = await request('POST', '/api/links', { body: link });
  assert.equal(added.status, 200); const id = added.data.link.id;
  assert.equal((await request('POST', '/api/links', { body: { ...link, url: 'https://evil.example/' } })).status, 400);
  assert.equal((await request('DELETE', `/api/links/${id}`, { headers: { 'x-forwarded-for': '1.2.3.4' } })).status, 403);
  assert.equal((await request('DELETE', `/api/links/${id}`)).status, 200);
  assert.equal((await request('DELETE', `/api/links/${id}`)).status, 404);
});

test('links health: 3 consecutive down mark a link unavailable, auth stays alive, recovery clears it, the file keeps every link', async () => {
  const file = join(TEST_ROOT, 'links-health.json');
  const answers = { 'https://elevenlabs.io/app/subscription': { state: 'auth' }, 'https://ollama.com/settings/keys': { state: 'down', detail: 'не отвечает (HTTP 502)' } };
  const store = createLinksStore({ file, tunnels: [], ttl: 0, probe: null, probeLink: async url => answers[url] || { state: 'ok' } });
  const get = async id => (await store.list()).find(l => l.id === id);
  assert.equal((await get('ollama-keys')).state, undefined, 'unknown before the first check');
  for (let i = 1; i <= 2; i++) { await store.checkLinks(); const l = await get('ollama-keys'); assert.equal(l.state, 'down'); assert.ok(!l.unavailable, `after ${i} down`); }
  await store.checkLinks();
  const dead = await get('ollama-keys'); assert.equal(dead.unavailable, true); assert.match(dead.detail, /502/);
  assert.equal((await get('elevenlabs')).state, 'auth'); assert.ok(!(await get('elevenlabs')).unavailable);
  assert.equal((await get('youtube-studio')).state, 'ok');
  delete answers['https://ollama.com/settings/keys']; await store.checkLinks();
  const back = await get('ollama-keys'); assert.equal(back.state, 'ok'); assert.ok(!back.unavailable);
  assert.equal(linkUrl('https://abc123-8080.proxy.runpod.net/'), 'https://abc123-8080.proxy.runpod.net/');
  assert.equal(linkUrl('https://proxy.runpod.net/'), null); assert.equal(linkUrl('http://abc.proxy.runpod.net/'), null);
});
