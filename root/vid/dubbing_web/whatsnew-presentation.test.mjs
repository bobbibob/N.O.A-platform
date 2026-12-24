import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handleWhatsNew, CLIENT_SCRIPT } from './whatsnew-http.mjs';
import { createUpdater } from './updates.mjs';

const json = (res, code, value) => { res.statusCode = code; res.body = value; return true; };
const fakeRes = () => ({ statusCode: 0, body: null, headers: {}, writeHead(code, headers) { this.statusCode = code; Object.assign(this.headers, headers || {}); }, end(text) { this.body = text; } });

async function start(network = '*') {
  const dir = await mkdtemp(path.join(tmpdir(), 'wn-'));
  const updater = createUpdater({ root: dir, stateDir: dir, network });
  return { updater, dir, handle: (req, res, pathname, url) => handleWhatsNew(updater, { req, res, pathname, url: url || new URL('http://x' + pathname), body: async () => JSON.parse(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {})) }) };
}

test('презентация показывается один раз на сеть и не на каждом устройстве', async () => {
  const { updater, handle, dir } = await start('net-a');
  const res = fakeRes();
  await handle({ method: 'GET', headers: {} }, res, '/api/whats-new', new URL('http://x/api/whats-new?client=dev1'));
  assert.equal(JSON.parse(res.body).demo, null, 'пока нет pending — нечего показывать');
  // Кладём демо как это делает apply() после обновления.
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(dir, 'whatsnew.json'), JSON.stringify([{ id: '2.0.0', version: '2.0.0', title: 'Презентация', text: 'Демонстрация', mandatory: true, steps: [{ title: 'Шаг 1', text: 'Первый' }], at: new Date().toISOString() }]));
  const res2 = fakeRes();
  await handle({ method: 'GET', headers: {} }, res2, '/api/whats-new', new URL('http://x/api/whats-new?client=dev1'));
  const demo = JSON.parse(res2.body).demo;
  assert.ok(demo, 'демо показано первому устройству');
  assert.equal(demo.mandatory, true, 'презентация обязательная');
  assert.equal(demo.steps[0].title, 'Шаг 1');
  // Первое устройство отметило: второе устройство в той же сети уже не увидит.
  const res3 = fakeRes();
  await handle({ method: 'POST', headers: {}, body: JSON.stringify({ client: 'dev1', id: demo.id }) }, res3, '/api/whats-new/seen', new URL('http://x/api/whats-new/seen'));
  assert.equal(JSON.parse(res3.body).ok, true);
  const res4 = fakeRes();
  await handle({ method: 'GET', headers: {} }, res4, '/api/whats-new', new URL('http://x/api/whats-new?client=dev2'));
  assert.equal(JSON.parse(res4.body).demo, null, 'второе устройство той же сети не видит демо');
});

test('другая сеть видит то же демо (отметка на уровне сети, а не всей планетки)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wn2-'));
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(dir, 'whatsnew.json'), JSON.stringify([{ id: '3.0.0', version: '3.0.0', title: 'T', text: 'X', at: new Date().toISOString() }]));
  const a = createUpdater({ root: dir, stateDir: dir, network: 'net-a' });
  const b = createUpdater({ root: dir, stateDir: dir, network: 'net-b' });
  assert.ok(a.nextDemo(), 'сеть A видит демо');
  assert.ok(b.nextDemo(), 'сеть B видит то же демо');
  a.markSeen('dev1', '3.0.0');
  assert.equal(a.nextDemo(), null, 'сеть A отметила');
  assert.ok(b.nextDemo(), 'сеть B не затронута отметкой сети A');
});

test('картинки шагов презентации отдаются по /presentation/<file> и путь защищён', async t => {
  const { createApp } = await import('./server.mjs');
  const { MemoryQueueStore } = await import('./drive-store.mjs');
  const server = createApp({ store: new MemoryQueueStore() });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  // Валидное имя: отдаётся файл из public/presentation (200) либо 404, если файла нет — но НЕ 500.
  const ok = await fetch(base + '/presentation/step-1.png');
  assert.ok([200, 404].includes(ok.status), 'штатный ответ, без серверной ошибки: ' + ok.status);
  // Обход каталога — отказ.
  const bad = await fetch(base + '/presentation/..%2f..%2fserver.mjs');
  assert.ok(bad.status === 404 || bad.status === 400, 'обход каталога отклонён: ' + bad.status);
});

test('клиентский скрипт: у презентации нет кнопок закрыть/пропустить', async () => {
  const script = CLIENT_SCRIPT;
  // Презентация идёт шагами до конца: выход только кнопкой «Готово» на последнем шаге.
  assert.match(script, /function present\(d\)/, 'есть отдельный показ презентации');
  assert.match(script, /Шаг ' \+ \(i \+ 1\)/, 'виден счётчик шагов');
  assert.match(script, /next\.textContent = i \+ 1 >= steps\.length \? 'Готово' : 'Далее'/, 'на последнем шаге — «Готово», а не «пропустить»');
  // В презентации нет ни Escape, ни клика по фону, ни крестика (комментарии убираем).
  const present = script.slice(script.indexOf('function present(d)'), script.indexOf('function show(d)')).replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(present, /Escape/, 'Escape не закрывает презентацию');
  assert.doesNotMatch(present, /u00d7|×/, 'крестика у презентации нет');
  assert.doesNotMatch(present, /e\.target === root/, 'клик по фону не закрывает презентацию');
  // Обычная заметка (не презентация) остаётся с крестиком.
  assert.match(script, /aria-label', 'Закрыть'/, 'обычная заметка закрывается крестиком');
});
