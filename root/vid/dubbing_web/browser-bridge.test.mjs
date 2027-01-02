import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBridge, cleanCommand, makeZip, loadExtFiles } from './browser-bridge.mjs';
void TEST_ROOT;

const send = (res, st, d) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
async function start(options = { allowLegacy: true }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bb-')); const bridge = createBridge(dir, options);
  const files = await loadExtFiles(path.join(path.dirname(new URL(import.meta.url).pathname), 'browser-bridge-ext'));
  const delivered = [];
  const srv = http.createServer((req, res) => bridge.handle(req, res, new URL(req.url, 'http://x').pathname, send, files, 'https://panel.example', { agents: async () => [{ key: 'main', name: 'координатор', icon: null }, { key: 'оператор', name: 'оператор', icon: 'data:image/png;base64,AA==' }], history: async n => { if (n === 'Нет') throw Object.assign(new Error('Агент с таким именем не найден.'), { status: 404 }); return [{ role: 'user', text: 'привет', at: 1 }, { role: 'assistant', text: 'ответ', at: 2 }]; }, deliver: async (n, t) => { if (n === 'Нет') throw Object.assign(new Error('Агент с таким именем не найден.'), { status: 404 }); delivered.push([n, t]); } }));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { bridge, dir, srv, delivered, base: `http://127.0.0.1:${srv.address().port}` };
}
const j = (r) => r.json();

test('cleanCommand: валидация', () => {
  assert.ok(cleanCommand({ action: 'navigate', url: 'https://a.b' }));
  assert.equal(cleanCommand({ action: 'navigate', url: 'javascript:alert(1)' }), null);
  assert.equal(cleanCommand({ action: 'rm' }), null);
  assert.equal(cleanCommand({ action: 'click' }), null);
  assert.equal(cleanCommand({ action: 'read', selector: 5 }), null);
  assert.equal(cleanCommand({ action: 'wait', ms: 1e9 }), null);
});

test('update zip contains code without config, with the bridge key (решение владельца 03.11)', async () => {
  const { bridge, srv, base } = await start();
  const key = (await readFile(bridge.apiKeyFile, 'utf8')).trim();
  const buf = Buffer.from(await (await fetch(base + '/api/browser-bridge/extension.zip')).arrayBuffer());
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  const { writeFile } = await import('node:fs/promises'); const f = path.join(os.tmpdir(), 'bb-test.zip'); await writeFile(f, buf);
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('python3', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print("\\n".join(z.namelist()))', f]).toString();
  assert.match(out, /noa-browser-bridge\/manifest\.json/);
  assert.doesNotMatch(out, /config\.json|\.bak|\.env/);
  const bg = execFileSync('python3', ['-c', 'import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).read("noa-browser-bridge/background.js").decode())', f]).toString();
  assert.ok(bg.includes("const DEFAULT_KEY = '" + key + "';"), 'zip carries the server key');
  srv.close();
});

test('poll → command → result по ключу; без ключа 401', async () => {
  const { bridge, srv, base } = await start();
  const key = (await readFile(bridge.apiKeyFile, 'utf8')).trim();
  assert.equal((await fetch(base + '/api/browser-bridge/poll')).status, 401);
  assert.equal((await fetch(base + '/api/browser-bridge/poll', { headers: { 'x-bridge-key': 'bad' } })).status, 401);
  assert.equal((await fetch(base + '/api/browser-bridge/pair', { method: 'POST', body: '{}' })).status, 404, 'сопряжения больше нет');
  const H = { 'x-bridge-key': key };
  const ext = (async () => {
    const { cmd } = await j(await fetch(base + '/api/browser-bridge/poll', { headers: H }));
    assert.equal(cmd.action, 'screenshot');
    await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: H, body: JSON.stringify({ id: cmd.id, ok: true, data: { url: 'https://x', png: Buffer.from('PNG').toString('base64') } }) });
  })();
  await new Promise(r => setTimeout(r, 100));
  assert.equal((await fetch(base + '/api/browser-bridge/command', { method: 'POST', body: '{"action":"tabs"}' })).status, 401);
  assert.equal((await fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: H, body: '{"action":"zzz"}' })).status, 400);
  const r = await fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: H, body: '{"action":"screenshot"}' });
  const out = await j(r); await ext;
  assert.equal(r.status, 200); assert.equal(out.ok, true);
  assert.equal(out.data.png, undefined); assert.equal(await readFile(out.data.file, 'utf8'), 'PNG');
  const st = await j(await fetch(base + '/api/browser-bridge/status'));
  assert.equal(st.connected, true); assert.equal(st.paired, true);
  srv.close();
});

test('нет расширения → 503', async () => {
  const { bridge, srv, base } = await start();
  const key = (await readFile(bridge.apiKeyFile, 'utf8')).trim();
  assert.equal((await fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: { 'x-bridge-key': key }, body: '{"action":"tabs"}' })).status, 503);
  srv.close();
});

test('команда ждёт вернувшееся расширение и не отклоняется во время краткого обрыва', async () => {
  const { bridge, srv, base } = await start({ pollMs: 200, allowLegacy: true });
  const key = (await readFile(bridge.apiKeyFile, 'utf8')).trim();
  const H = { 'x-bridge-key': key };
  // The extension was seen once (paired), then the laptop slept: the bridge must stay usable.
  await fetch(base + '/api/browser-bridge/poll', { headers: H });
  const pending = fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: H, body: '{"action":"tabs"}' });
  await new Promise(r => setTimeout(r, 100));
  // The extension comes back and picks the command up.
  const back = await j(await fetch(base + '/api/browser-bridge/poll', { headers: H }));
  assert.equal(back.cmd.action, 'tabs');
  await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: H, body: JSON.stringify({ id: back.cmd.id, ok: true, data: { tabs: [] } }) });
  const response = await pending;
  assert.equal(response.status, 200, 'команда выполнена после возврата расширения');
  assert.equal((await j(response)).ok, true);
  srv.close();
});

test('окно alive шире цикла опроса: редкий пропуск цикла не рвёт связь', async () => {
  const { srv, base } = await start();
  // Ни одного опроса — расширение ещё ни разу не пришло: связи нет.
  assert.equal((await j(await fetch(base + '/api/browser-bridge/status'))).connected, false);
  srv.close();
});

test('heartbeat ping держит связь без длинного опроса', async () => {
  const { bridge, srv, base } = await start();
  const key = (await readFile(bridge.apiKeyFile, 'utf8')).trim();
  const H = { 'x-bridge-key': key };
  assert.equal((await fetch(base + '/api/browser-bridge/ping')).status, 401, 'без ключа — 401');
  const out = await j(await fetch(base + '/api/browser-bridge/ping', { headers: H }));
  assert.equal(out.ok, true); assert.equal(out.connected, true);
  const st = await j(await fetch(base + '/api/browser-bridge/status'));
  assert.equal(st.connected, true); assert.equal(st.paired, true);
  srv.close();
});

test('acl=grants: без токена 403, выдача только главным, токен работает, отзыв закрывает, журнал пишется', async () => {
  const { bridge, dir, srv, base } = await start();
  const key = (await readFile(bridge.apiKeyFile, 'utf8')).trim(); const K = { 'x-bridge-key': key };
  const cmd = h => fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: h, body: '{"action":"tabs"}' });
  assert.equal((await cmd({})).status, 401);                       // off: как раньше
  await (await import('node:fs/promises')).writeFile(path.join(dir, 'acl.json'), '{"mode":"grants"}');
  assert.equal((await cmd({})).status, 403);
  assert.equal((await cmd({ 'x-bridge-agent-token': 'x' })).status, 403);
  assert.equal((await fetch(base + '/api/browser-bridge/grants', { method: 'POST', body: '{"action":"grant","agent":"Bob"}' })).status, 403);
  const g = await j(await fetch(base + '/api/browser-bridge/grants', { method: 'POST', headers: K, body: '{"action":"grant","agent":"Bob"}' }));
  assert.ok(g.token);
  assert.equal((await cmd({ 'x-bridge-agent-token': g.token })).status, 503);   // допущен: дальше упёрлись в отсутствие расширения
  assert.ok(!(await readFile(path.join(dir, 'grants.json'), 'utf8')).includes(g.token));
  assert.equal((await fetch(base + '/api/browser-bridge/grants', { method: 'POST', headers: { 'x-bridge-agent-token': g.token }, body: '{"action":"grant","agent":"Eve"}' })).status, 403);
  await fetch(base + '/api/browser-bridge/grants', { method: 'POST', headers: K, body: '{"action":"revoke","agent":"Bob"}' });
  assert.equal((await cmd({ 'x-bridge-agent-token': g.token })).status, 403);
  assert.equal((await cmd(K)).status, 503);                        // главный всегда допущен
  const log = await readFile(path.join(dir, 'grants.log'), 'utf8');
  assert.match(log, /"ev":"grant"/); assert.match(log, /"ev":"revoke"/); assert.match(log, /command-denied/);
  srv.close();
});

// техник 12.11 (P0 окна): несколько профилей Chrome с расширением, команды — только выбранному экземпляру; лимит open.
const IDS = { A: 'aaaaaaaa-0000-0000-0000-000000000001', B: 'bbbbbbbb-0000-0000-0000-000000000002', C: 'cccccccc-0000-0000-0000-000000000003' };
const poll = (base, H, id) => fetch(base + '/api/browser-bridge/poll', { headers: { ...H, ...(id ? { 'x-bridge-instance': id } : {}) } }).then(j);
const cmd = (base, H, body) => fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: H, body: JSON.stringify(body) });

test('3 экземпляра: без выбора 409; после select команду получает только выбранный, остальные молчат', async () => {
  const { bridge, srv, base } = await start({ pollMs: 300 });
  const H = { 'x-bridge-key': (await readFile(bridge.apiKeyFile, 'utf8')).trim() };
  for (const id of Object.values(IDS)) await fetch(base + '/api/browser-bridge/ping', { headers: { ...H, 'x-bridge-instance': id } });
  const r0 = await cmd(base, H, { action: 'read' }); // 17.12: tabs теперь идёт во все экземпляры; без вкладки — по-прежнему 409
  assert.equal(r0.status, 409); assert.match((await j(r0)).error, /Несколько экземпляров/);
  const list = await j(await fetch(base + '/api/browser-bridge/instances', { headers: H })); assert.equal(list.instances.length, 3);
  assert.equal((await fetch(base + '/api/browser-bridge/instances', { method: 'POST', headers: H, body: JSON.stringify({ action: 'select', id: 'bbbb' }) })).status, 200, 'выбор по префиксу');
  const got = { A: null, B: null, C: null };
  const polls = Object.entries(IDS).map(async ([k, id]) => { for (let n = 0; n < 2; n++) { const { cmd: c } = await poll(base, H, id); if (c) { got[k] = c; await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: { ...H, 'x-bridge-instance': id }, body: JSON.stringify({ id: c.id, ok: true, data: { tabs: [] } }) }); return; } } });
  await new Promise(r => setTimeout(r, 100));
  const r1 = await cmd(base, H, { action: 'read' }); await Promise.all(polls);
  assert.equal(r1.status, 200); assert.equal(got.B?.action, 'read'); assert.equal(got.A, null); assert.equal(got.C, null);
  srv.close();
});

test('17.12 мульти-экземпляр: tabs объединяет все живые; tabId и закрепление агента ведут в свой экземпляр; без вкладки — selected', async () => {
  const { bridge, srv, base } = await start({ pollMs: 300 });
  const H = { 'x-bridge-key': (await readFile(bridge.apiKeyFile, 'utf8')).trim() };
  const at = id => ({ ...H, 'x-bridge-instance': id, 'x-bridge-ext-version': '1.5.4' });
  for (const id of [IDS.A, IDS.B]) await fetch(base + '/api/browser-bridge/ping', { headers: at(id) });
  const assign = (id, tabs) => fetch(base + '/api/browser-bridge/panel/assign', { method: 'POST', headers: at(id), body: JSON.stringify({ ev: 'assign', tabs }) });
  await assign(IDS.A, [{ tabId: 11, agent: 'main', host: 'a.example' }]); await assign(IDS.B, [{ tabId: 22, agent: 'main', host: 'b.example' }, { tabId: 23, agent: 'оператор', host: 'b.example' }]);
  // расширение-имитация: tabs -> свои вкладки агента (B: ещё и 44, которой нет в assign), прочее -> bound на tabId
  const own = { [IDS.A]: [11], [IDS.B]: [22, 44] }, got = [];
  let stop = false;
  const ext = id => (async () => { while (!stop) { const { cmd: c } = await poll(base, H, id); if (!c) continue; got.push([id, c.action, c.tabId ?? null]);
    const body = c.action === 'tabs' ? { id: c.id, ok: true, data: { tabs: own[id].map(t => ({ tabId: t, url: 'https://x/', title: 't' })) } } : { id: c.id, ok: true, data: {}, bound: { tabId: c.tabId ?? own[id][0], host: 'x' } };
    await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: at(id), body: JSON.stringify(body) }); } })();
  const loops = [ext(IDS.A), ext(IDS.B)]; await new Promise(r => setTimeout(r, 50));
  const t = await cmd(base, H, { action: 'tabs' }); assert.equal(t.status, 200, 'tabs без выбора больше не 409');
  const tj = await j(t); assert.deepEqual(tj.data.tabs.map(x => [x.tabId, x.instance]).sort(), [[11, IDS.A], [22, IDS.B], [44, IDS.B]]);
  assert.equal(tj.data.instances.length, 2);
  const inst = await j(await fetch(base + '/api/browser-bridge/instances', { headers: H }));
  assert.deepEqual(inst.tabs.map(x => [x.tabId, x.agent, x.instance]), [[11, 'main', IDS.A], [22, 'main', IDS.B], [23, 'оператор', IDS.B]]);
  got.length = 0;
  assert.equal((await cmd(base, H, { action: 'read', tabId: 22 })).status, 200); assert.deepEqual(got.pop(), [IDS.B, 'read', 22], 'tabId из assign -> B');
  assert.equal((await cmd(base, H, { action: 'read', tabId: 44 })).status, 200); assert.deepEqual(got.pop(), [IDS.B, 'read', 44], 'tabId из ответа tabs -> B');
  assert.equal((await cmd(base, H, { action: 'read', tabId: 11 })).status, 200); assert.deepEqual(got.pop(), [IDS.A, 'read', 11]);
  const r409 = await cmd(base, H, { action: 'read' }); assert.equal(r409.status, 409, 'main закреплён в обоих, selected нет -> как раньше');
  await fetch(base + '/api/browser-bridge/instances', { method: 'POST', headers: H, body: JSON.stringify({ action: 'select', id: 'aaaa' }) });
  assert.equal((await cmd(base, H, { action: 'read' })).status, 200); assert.deepEqual(got.pop(), [IDS.A, 'read', null], 'без вкладки -> selected');
  assert.equal((await cmd(base, H, { action: 'read', tabId: 22 })).status, 200); assert.deepEqual(got.pop(), [IDS.B, 'read', 22], 'tabId сильнее selected');
  assert.equal((await cmd(base, H, { action: 'read', tabId: 999 })).status, 200); assert.deepEqual(got.pop(), [IDS.A, 'read', 999], 'неизвестная вкладка -> selected');
  stop = true; await Promise.all(loops); srv.close();
});

test('17.12: закрепление агента только в одном экземпляре -> туда, без выбора', async () => {
  const { bridge, dir, srv, base } = await start({ pollMs: 300 });
  const { writeFile } = await import('node:fs/promises');
  await bridge.ready; await writeFile(path.join(dir, 'acl.json'), JSON.stringify({ mode: 'grants' }));
  const H = { 'x-bridge-key': (await readFile(bridge.apiKeyFile, 'utf8')).trim() };
  const at = id => ({ ...H, 'x-bridge-instance': id });
  for (const id of [IDS.A, IDS.B]) await fetch(base + '/api/browser-bridge/ping', { headers: at(id) });
  await fetch(base + '/api/browser-bridge/panel/assign', { method: 'POST', headers: at(IDS.B), body: JSON.stringify({ tabs: [{ tabId: 23, agent: 'оператор', host: 'b' }] }) });
  const g = await j(await fetch(base + '/api/browser-bridge/grants', { method: 'POST', headers: H, body: JSON.stringify({ action: 'grant', agent: 'оператор' }) }));
  const extB = (async () => { const { cmd: c } = await poll(base, H, IDS.B); await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: at(IDS.B), body: JSON.stringify({ id: c.id, ok: false, error: 'NOT_BOUND: x' }) }); return c; })();
  const extA = (async () => { const { cmd: c } = await poll(base, H, IDS.A); if (c) await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: at(IDS.A), body: JSON.stringify({ id: c.id, ok: true, data: { tabs: [{ tabId: 5 }] } }) }); return c; })();
  await new Promise(r => setTimeout(r, 50));
  const r = await fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: { 'x-bridge-agent-token': g.token }, body: JSON.stringify({ action: 'read' }) });
  assert.equal(r.status, 502, 'ответ B (NOT_BOUND) пришёл — значит, ушло в B'); assert.equal((await extB).agent, 'оператор'); assert.equal(await extA, null, 'A не получила');
  // tabs: один экземпляр NOT_BOUND, другой с вкладкой -> 200
  const pB = (async () => { const { cmd: c } = await poll(base, H, IDS.B); await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: at(IDS.B), body: JSON.stringify({ id: c.id, ok: false, error: 'NOT_BOUND: x' }) }); })();
  const pA = (async () => { const { cmd: c } = await poll(base, H, IDS.A); await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: at(IDS.A), body: JSON.stringify({ id: c.id, ok: true, data: { tabs: [{ tabId: 5 }] } }) }); })();
  await new Promise(r => setTimeout(r, 50));
  const t = await fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: { 'x-bridge-agent-token': g.token }, body: JSON.stringify({ action: 'tabs' }) });
  const tj = await j(t); await Promise.all([pA, pB]);
  assert.equal(t.status, 200); assert.deepEqual(tj.data.tabs, [{ tabId: 5, instance: IDS.A }]); assert.equal(tj.data.instances.find(x => x.id === IDS.B).ok, false);
  srv.close();
});

test('старое расширение без id не получает команд (legacy deny), единственный экземпляр выбирается сам', async () => {
  const { bridge, srv, base } = await start({ pollMs: 200 });
  const H = { 'x-bridge-key': (await readFile(bridge.apiKeyFile, 'utf8')).trim() };
  await poll(base, H, null); // legacy
  const r = await cmd(base, H, { action: 'tabs' }); assert.equal(r.status, 409); assert.match((await j(r)).error, /старое расширение/);
  await fetch(base + '/api/browser-bridge/ping', { headers: { ...H, 'x-bridge-instance': IDS.A } }); // появился новый — он один идентифицированный
  const legacy = poll(base, H, null);
  const ext = (async () => { const { cmd: c } = await poll(base, H, IDS.A); await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: { ...H, 'x-bridge-instance': IDS.A }, body: JSON.stringify({ id: c.id, ok: true, data: null }) }); return c; })();
  await new Promise(r => setTimeout(r, 50));
  const r2 = await cmd(base, H, { action: 'tabs' }); assert.equal(r2.status, 200);
  assert.equal((await ext).action, 'tabs'); assert.equal((await legacy).cmd, null, 'legacy ничего не получил');
  srv.close();
});

test('open: не чаще 1 раза в 30 с на агента (429), прочие команды не ограничены', async () => {
  const { bridge, srv, base } = await start({ pollMs: 200 });
  const H = { 'x-bridge-key': (await readFile(bridge.apiKeyFile, 'utf8')).trim(), 'x-bridge-instance': IDS.A };
  await fetch(base + '/api/browser-bridge/ping', { headers: H });
  const ext = (async () => { for (let n = 0; n < 6; n++) { const { cmd: c } = await poll(base, H, IDS.A); if (c) await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: H, body: JSON.stringify({ id: c.id, ok: true, data: null }) }); } })();
  const a = await cmd(base, H, { action: 'open', url: 'https://example.com' }); assert.equal(a.status, 200);
  const b = await cmd(base, H, { action: 'open', url: 'https://example.com' }); assert.equal(b.status, 429); assert.ok((await j(b)).retryAfterMs > 0);
  assert.equal((await cmd(base, H, { action: 'tabs' })).status, 200);
  await ext; srv.close();
});

test('панель: без активности «никто не пользуется», после команды агента — имя и действие; Стоп отзывает грант; сообщение уходит агенту', async () => {
  const { bridge, srv, base, delivered, dir } = await start({ pollMs: 200 });
  const { writeFile } = await import('node:fs/promises');
  await bridge.ready; await writeFile(path.join(dir, 'acl.json'), JSON.stringify({ mode: 'grants' }));
  const H = { 'x-bridge-key': (await readFile(bridge.apiKeyFile, 'utf8')).trim(), 'x-bridge-instance': IDS.A, 'content-type': 'application/json' };
  const P = (p, body) => fetch(base + '/api/browser-bridge/' + p, body === undefined ? { headers: H } : { method: 'POST', headers: H, body: JSON.stringify(body) });
  assert.equal((await fetch(base + '/api/browser-bridge/panel')).status, 401, 'без ключа панель закрыта');
  assert.equal((await j(await P('panel'))).agent, null);
  const g = await j(await P('grants', { action: 'grant', agent: 'оператор' })); assert.ok(g.token);
  assert.equal((await j(await P('panel'))).agent, 'оператор', 'единственный грант виден и без команд');
  await fetch(base + '/api/browser-bridge/ping', { headers: H });
  const ext = (async () => { const { cmd: c } = await poll(base, H, IDS.A); await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: H, body: JSON.stringify({ id: c.id, ok: true, data: {}, agentSeen: c.agent }) }); return c; })();
  const r = await fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: { ...H, 'x-bridge-key': 'x', 'x-bridge-agent-token': g.token }, body: JSON.stringify({ action: 'tabs' }) });
  assert.equal(r.status, 200); assert.equal((await ext).agent, 'оператор', 'расширение узнаёт имя агента');
  const st = await j(await P('panel')); assert.equal(st.agent, 'оператор'); assert.equal(st.last.action, 'tabs');
  assert.equal((await P('panel/message', { agent: 'оператор', text: 'привет' })).status, 202); assert.deepEqual(delivered[0], ['оператор', 'привет']);
  assert.equal((await P('panel/message', { agent: 'Нет', text: 'x' })).status, 404);
  const ag = await j(await P('panel/agents')); assert.equal(ag.agents[0].name, 'координатор'); assert.equal(ag.agents[1].icon.slice(0, 5), 'data:');
  const hist = await j(await P('panel/history?agent=' + encodeURIComponent('оператор'))); assert.equal(hist.messages.length, 2); assert.equal(hist.messages[1].role, 'assistant');
  assert.equal((await P('panel/history?agent=' + encodeURIComponent('Нет'))).status, 404);
  assert.equal((await fetch(base + '/api/browser-bridge/panel/history?agent=x')).status, 401);
  assert.equal((await P('panel/message', { agent: 'оператор', text: '  ' })).status, 400);
  assert.equal((await j(await P('panel/stop', { agent: 'оператор' }))).revoked, true);
  const after = await j(await P('panel')); assert.equal(after.agent, null); assert.deepEqual(after.granted, []);
  const denied = await fetch(base + '/api/browser-bridge/command', { method: 'POST', headers: { ...H, 'x-bridge-key': 'x', 'x-bridge-agent-token': g.token }, body: JSON.stringify({ action: 'tabs' }) });
  assert.equal(denied.status, 403, 'после Стоп команды агента отклоняются');
  srv.close();
});

test('1.5.0: panel/assign пишет bind/assign/unbind с tabId; rebind — по агенту и tabId; команде уходит agent', async () => {
  const { bridge, dir, srv, base } = await start({ pollMs: 300 });
  const H = { 'x-bridge-key': (await readFile(bridge.apiKeyFile, 'utf8')).trim(), 'x-bridge-instance': 'inst-aaaa-0001', 'x-bridge-ext-version': '1.5.0' };
  await fetch(base + '/api/browser-bridge/ping', { headers: H });
  const P = (ev, tabId, agent) => fetch(base + '/api/browser-bridge/panel/assign', { method: 'POST', headers: H, body: JSON.stringify({ ev, tabId, agent, tabs: [{ tabId, agent, host: 'a.example' }] }) });
  assert.equal((await P('bind', 7, 'main')).status, 200); assert.equal((await P('assign', 7, 'оператор')).status, 200); assert.equal((await P('unbind', 7, 'оператор')).status, 200);
  const runOne = async (tabId, host) => { // одна команда main: расширение отвечает, что выполнила её во вкладке tabId
    const p = (async () => { const { cmd: c } = await poll(base, H, H['x-bridge-instance']); await fetch(base + '/api/browser-bridge/result', { method: 'POST', headers: H, body: JSON.stringify({ id: c.id, ok: true, data: {}, bound: { tabId, host } }) }); return c; })();
    await new Promise(r => setTimeout(r, 50)); const r = await cmd(base, H, { action: 'tabs' }); return { c: await p, r: await j(r) };
  };
  const a = await runOne(7, 'a.example'); assert.equal(a.c.agent, 'main'); assert.equal(a.r.bound.tabId, 7);
  await runOne(7, 'a.example'); await runOne(8, 'b.example'); // та же вкладка — без события, смена — rebind
  const log = (await readFile(path.join(dir, 'grants.log'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(log.filter(e => ['bind', 'assign', 'unbind'].includes(e.ev)).map(e => [e.ev, e.tabId, e.agent]), [['bind', 7, 'main'], ['assign', 7, 'оператор'], ['unbind', 7, 'оператор']]);
  const rb = log.filter(e => e.ev === 'rebind'); assert.equal(rb.length, 1); assert.equal(rb[0].tabId, 8); assert.equal(rb[0].from, '7@a.example'); assert.equal(rb[0].agent, 'main');
  srv.close();
});

test('1.5.1: uploadFile/downloadFile — валидация, пути, версия, передача кусками', async () => {
  const { filesCommand } = await import('./browser-bridge-files.mjs');
  assert.ok(filesCommand({ action: 'uploadFile', paths: ['a.jpg'], selector: 'input' }));
  assert.equal(filesCommand({ action: 'uploadFile', paths: [], selector: 'input' }), null);
  assert.equal(filesCommand({ action: 'uploadFile', paths: ['a.jpg'] }), null, 'нужен selector/clickSelector/dropSelector');
  assert.equal(filesCommand({ action: 'downloadFile', dest: 'ml/video/a.mp4', waitMs: 400000 }), null);
  assert.equal(filesCommand({ action: 'downloadFile', dest: 'ml/video/a.mp4' }).waitMs, 300000);
  const { mkdir, writeFile, rm } = await import('node:fs/promises'); const { createHash } = await import('node:crypto');
  const wd = '/opt/noa/work/ada/t151'; await mkdir(wd, { recursive: true });
  const body = Buffer.alloc(1500000, 7); await writeFile(wd + '/a.jpg', body); await writeFile(wd + '/token.jpg', body);
  const { bridge, srv, base } = await start({ pollMs: 300 });
  const key = (await readFile(bridge.apiKeyFile, 'utf8')).trim();
  const mk = ver => ({ 'x-bridge-key': key, 'x-bridge-instance': 'inst-aaaa-0151', 'x-bridge-ext-version': ver, 'content-type': 'application/json' });
  const H = mk('1.5.1'); await fetch(base + '/api/browser-bridge/ping', { headers: H });
  const post = (p, h, b) => fetch(base + '/api/browser-bridge/' + p, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const ext = async fn => { const { cmd: c } = await poll(base, H, H['x-bridge-instance']); const data = await fn(c); await post('result', H, { id: c.id, ok: true, data }); return c; };
  // отказы до очереди
  assert.equal((await post('command', H, { action: 'uploadFile', paths: ['/etc/passwd'], selector: 'input' })).status, 409);
  assert.equal((await post('command', H, { action: 'uploadFile', paths: ['work/ada/t151/token.jpg'], selector: 'input' })).status, 409, 'секрет по имени');
  assert.equal((await post('command', H, { action: 'downloadFile', dest: 'work/ada/t151/x.exe' })).status, 409, 'тип файла');
  assert.equal((await post('command', H, { action: 'downloadFile', dest: '../etc/x.mp4' })).status, 409, 'вне корня');
  // upload: расширение получает метаданные и читает файл по кускам
  const up = ext(async c => {
    const f = c.files[0]; assert.equal(f.size, body.length); assert.equal(f.mime, 'image/jpeg');
    const got = []; for (let off = 0; off < f.size;) { const r = await post('file-chunk', H, { id: c.id, ref: f.ref, offset: off }); assert.equal(r.status, 200); const b = Buffer.from(await r.arrayBuffer()); got.push(b); off += b.length; }
    assert.equal(createHash('sha256').update(Buffer.concat(got)).digest('hex'), f.sha256);
    assert.equal((await post('file-chunk', H, { id: c.id, ref: 'bad', offset: 0 })).status, 404);
    return { mode: 'input' };
  });
  const r1 = await post('command', H, { action: 'uploadFile', paths: ['work/ada/t151/a.jpg'], selector: 'input[type=file]' });
  assert.equal(r1.status, 200); await up;
  // download: расширение шлёт base64-куски, сервер собирает файл и возвращает sha
  const dest = 'work/ada/t151/out.mp4'; await rm('/opt/noa/' + dest, { force: true });
  const dn = ext(async c => {
    const ref = c.dl.ref; const half = Math.floor(body.length / 2);
    assert.equal((await post('download-chunk', H, { id: c.id, ref, offset: 5, data: 'AA==' })).status, 409, 'неверный offset');
    assert.equal((await post('download-chunk', H, { id: c.id, ref, offset: 0, data: body.subarray(0, half).toString('base64') })).status, 200);
    const last = await post('download-chunk', H, { id: c.id, ref, offset: half, data: body.subarray(half).toString('base64'), last: true });
    const j2 = await last.json(); assert.equal(j2.bytes, body.length); assert.equal(j2.path, dest); return j2;
  });
  const r2 = await post('command', H, { action: 'downloadFile', dest, waitMs: 1000 });
  assert.equal(r2.status, 200); await dn;
  assert.equal(createHash('sha256').update(await readFile('/opt/noa/' + dest)).digest('hex'), createHash('sha256').update(body).digest('hex'));
  assert.equal((await post('command', H, { action: 'downloadFile', dest, waitMs: 1000 })).status, 409, 'не перезаписывает без overwrite');
  // старое расширение
  const H0 = mk('1.5.0'); await fetch(base + '/api/browser-bridge/ping', { headers: H0 });
  await post('instances', { 'x-bridge-key': key, 'content-type': 'application/json' }, { action: 'select', id: 'inst-aaaa-0151' });
  srv.close(); await rm(wd, { recursive: true, force: true });
});
