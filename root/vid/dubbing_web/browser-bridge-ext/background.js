// Мост к панели: long-poll команд, выполнение в ОТДЕЛЬНОМ окне Chrome через chrome.debugger. Токены/куки не логируются.
// Самодостаточность (стабильность по требованию владельца 14.10.2026): base и key зашиты в сборку как запасные значения.
// config.json НЕ обязателен — публичный ZIP работает «из коробки» после переустановки или обновления Chrome, без правки локальных файлов.
const DEFAULT_BASE = 'https://192.0.2.10';
const DEFAULT_KEY = ''; // подставляется при сборке из серверного ключа; не редактировать вручную
let cfg = null, status = 'запуск…', running = false, winId = null, lastTab = null;
const attached = new Set();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function loadCfg() {
  if (!cfg) {
    try { cfg = await (await fetch(chrome.runtime.getURL('config.json'))).json(); } catch { cfg = {}; }
    if (!cfg || typeof cfg !== 'object') cfg = {};
    if (!cfg.base) cfg.base = DEFAULT_BASE;
    if (!cfg.key) cfg.key = DEFAULT_KEY;
    try { const k = (await chrome.storage.local.get('key')).key; if (k) cfg.key = k; } catch {}
  }
  return cfg;
}
// техник 12.11 (P0 окна): у владельца расширение стоит в нескольких профилях Chrome — каждый экземпляр представляется серверу
// своим id (X-Bridge-Instance), сервер шлёт команды только выбранному. Окон расширение не создаёт: агент работает в подключённой вкладке.
let instanceP = null;
function getInstance() { // одно обещание на все параллельные вызовы, иначе гонка сгенерирует два разных id
  return instanceP ||= (async () => {
    let id = ''; try { id = (await chrome.storage.local.get('instanceId')).instanceId || ''; } catch {}
    if (!id) { id = crypto.randomUUID(); try { await chrome.storage.local.set({ instanceId: id }); } catch {} }
    return id;
  })();
}
async function getBase() { const o = (await chrome.storage.local.get('base')).base; return (o || (await loadCfg()).base).replace(/\/+$/, ''); }
async function api(path, opts = {}) {
  const c = await loadCfg();
  const ms = path === 'poll' ? 40000 : 60000;
  return fetch((await getBase()) + '/api/browser-bridge/' + path, { signal: AbortSignal.timeout(ms), ...opts, headers: { ...(opts.headers || {}), 'x-bridge-key': c.key, 'x-bridge-upload-version':'1', 'x-bridge-instance': await getInstance(), 'x-bridge-ext-version': chrome.runtime.getManifest().version, 'content-type': 'application/json' } });
}

// 1.5.4: один сорванный long-poll (короткий hang сайта, сон Mac, смена сети) больше не красит мост в «нет связи».
// До FAIL_RED неудач подряд — жёлтое «переподключение…», повтор с backoff 1→2→4→8→10 с; первый успешный ответ сбрасывает счётчик.
const FAIL_RED = 3;
let fails = 0;
function markOk() { fails = 0; status = 'подключено к панели'; chrome.action.setBadgeText({ text: 'ON' }); chrome.action.setBadgeBackgroundColor({ color: '#2a7' }); }
function markFail() {
  fails++;
  if (fails >= FAIL_RED) { status = 'нет связи с панелью'; chrome.action.setBadgeText({ text: '!' }); chrome.action.setBadgeBackgroundColor({ color: '#c0392b' }); }
  else { status = 'переподключение…'; chrome.action.setBadgeText({ text: '…' }); chrome.action.setBadgeBackgroundColor({ color: '#d4a017' }); }
}
const backoff = () => sleep(Math.min(10000, 1000 * 2 ** Math.max(0, fails - 1)));
async function loop() {
  if (running) return; running = true;
  let inputObjectId;
  try {
    for (;;) {
      let r;
      try { r = await api('poll'); } catch { markFail(); await backoff(); try { await api('ping').then(x => { if (x.ok) markOk(); }); } catch {} continue; }
      if (r.status === 401) { status = 'ключ отозван или неверен — обновите локальный config.json через защищённый SSH/SCP и Reload; публичный ZIP ключа не содержит'; chrome.action.setBadgeText({ text: '!' }); await sleep(10000); continue; }
      if (!r.ok) { if (r.status >= 500) markFail(); await backoff(); continue; } // 502/504 — сайт завис, это тоже сбой связи
      markOk();
      let cmd; try { ({ cmd } = await r.json()); } catch { await sleep(2000); continue; }
      if (cmd) run(cmd);
    }
  } catch (e) { status = String(e.message || e); chrome.action.setBadgeText({ text: '!' }); }
  finally { running = false; setTimeout(loop, 1000); }
}
// Журнал действий: только имя действия, хост и результат — без значений полей, ключей и паролей.
async function logAction(cmd, ok, err) {
  try {
    let host = ''; try { host = cmd.url ? new URL(cmd.url).hostname : ''; } catch {}
    const rec = { t: Date.now(), a: String(cmd.action || '?').slice(0, 30), h: host, ok, e: ok ? '' : String(err || '').slice(0, 80) };
    const l = ((await chrome.storage.local.get('log')).log || []).concat(rec).slice(-20);
    await chrome.storage.local.set({ log: l });
  } catch {}
}
async function run(cmd) {
  let body;
  try {
    if ((await chrome.storage.local.get('paused')).paused) throw new Error('Агент поставлен на паузу владельцем расширения');
    body = { id: cmd.id, ok: true, data: await exec(cmd) };
  } catch (e) { body = { id: cmd.id, ok: false, error: String(e.message || e) }; }
  try { const t = cmd._used != null ? await chrome.tabs.get(cmd._used).catch(() => null) : null; body.bound = t ? { tabId: t.id, host: new URL(t.url || 'about:blank').hostname } : null; } catch { body.bound = null; } // где выполнено: сервер отдаёт агенту и пишет rebind
  logAction(cmd, body.ok, body.error);
  try { await api('result', { method: 'POST', body: JSON.stringify(body) }); } catch {}
}

// Модель 1.5.0: владелец подключает любое число вкладок кликом по значку; каждая вкладка закреплена за одним агентом (по умолчанию «main» = координатор).
// Команда агента идёт только во вкладки, закреплённые за ним; если их несколько — нужен tabId. Окон и вкладок расширение не создаёт.
let boundList = []; // [{ tabId, windowId, agent }]
const MAX_TABS = 20;
const NOT_BOUND = 'NOT_BOUND: владелец не подключил вкладку для этого агента: нажмите значок расширения на нужной вкладке и выберите агента.';
const lc = x => String(x == null ? '' : x).toLowerCase();
const saveBound = () => { try { chrome.storage.local.set({ boundTabs: boundList }); } catch {} };
function badge(tabId, on) { try { chrome.action.setBadgeText({ tabId, text: on ? 'NOA' : '' }); if (on) chrome.action.setBadgeBackgroundColor({ tabId, color: '#2f6fe4' }); } catch {} }
const boundReady = (async () => {
  try {
    const st = await chrome.storage.local.get(['boundTabs', 'boundTab']); let list = Array.isArray(st.boundTabs) ? st.boundTabs : [];
    if (!list.length && st.boundTab && st.boundTab.tabId != null) list = [{ tabId: st.boundTab.tabId, windowId: st.boundTab.windowId, agent: 'main' }]; // миграция 1.4.x: одиночная привязка -> одна вкладка
    const keep = [];
    for (const e of list) { if (e && e.tabId != null && await chrome.tabs.get(e.tabId).catch(() => null)) { keep.push({ tabId: e.tabId, windowId: e.windowId, agent: String(e.agent || 'main') }); badge(e.tabId, true); } }
    boundList = keep; saveBound(); if (st.boundTab !== undefined) chrome.storage.local.remove('boundTab');
  } catch {}
})();
const byTab = id => boundList.find(e => e.tabId === id);
async function reportTabs(ev, e) { // сервер пишет assign/bind/unbind в grants.log (id вкладки и хост, без query)
  try { const tabs = []; for (const x of boundList) { const t = await chrome.tabs.get(x.tabId).catch(() => null); tabs.push({ tabId: x.tabId, agent: x.agent, host: t ? hostOf(t.url) : '' }); }
    await api('panel/assign', { method: 'POST', body: JSON.stringify({ ev, tabId: e ? e.tabId : null, agent: e ? e.agent : null, tabs }) }); } catch {}
}
const hostOf = u => { try { return new URL(u || 'about:blank').hostname; } catch { return ''; } };
async function bindTab(tab) { // -> { ok } | { error }; прежние вкладки не отвязываются
  if (!tab || tab.id == null || !/^https?:/.test(tab.url || tab.pendingUrl || '')) return { error: 'Эта вкладка не подходит (нужна обычная страница http/https).' };
  await boundReady; let e = byTab(tab.id);
  if (!e) { if (boundList.length >= MAX_TABS) return { error: 'Не больше ' + MAX_TABS + ' вкладок.' }; e = { tabId: tab.id, windowId: tab.windowId, agent: 'main' }; boundList.push(e); saveBound(); badge(tab.id, true); reportTabs('bind', e); }
  return { ok: true };
}
async function unbindTab(tabId) { // tabId не задан — отключить все
  await boundReady; const gone = tabId == null ? boundList.slice() : boundList.filter(e => e.tabId === tabId);
  for (const e of gone) { badge(e.tabId, false); try { await chrome.debugger.detach({ tabId: e.tabId }); } catch {} attached.delete(e.tabId); }
  boundList = tabId == null ? [] : boundList.filter(e => e.tabId !== tabId); saveBound(); for (const e of gone) reportTabs('unbind', e);
}
async function assignTab(tabId, agent) {
  await boundReady; const e = byTab(tabId); agent = String(agent || '').trim().slice(0, 80); if (!e || !/^[\p{L}\p{N}_ .@-]{1,80}$/u.test(agent)) return { error: 'bad' };
  e.agent = agent; saveBound(); reportTabs('assign', e); return { ok: true };
}
chrome.tabs.onRemoved.addListener(id => { const e = byTab(id); if (e) { boundList = boundList.filter(x => x !== e); saveBound(); reportTabs('unbind', e); } });
chrome.action.onClicked.addListener(tab => { try { chrome.sidePanel.open({ tabId: tab.id }).catch(() => {}); } catch {} bindTab(tab).catch(() => {}); }); // open — синхронно, пока действует жест
async function myTabs(cmd) { // живые вкладки, закреплённые за агентом команды
  await boundReady; const ag = lc(cmd.agent || 'main'), out = [];
  for (const e of boundList.filter(x => lc(x.agent) === ag)) { const t = await chrome.tabs.get(e.tabId).catch(() => null); if (t) out.push(t); }
  return out;
}
async function requireBound(cmd = {}) {
  const ts = await myTabs(cmd); if (!ts.length) throw new Error(NOT_BOUND);
  if (cmd.tabId != null) { const t = ts.find(x => x.id === cmd.tabId); if (!t) throw new Error('NOT_BOUND: вкладка ' + cmd.tabId + ' не закреплена за вами. Ваши вкладки: ' + ts.map(x => x.id).join(', ') + '.'); return t; }
  if (ts.length > 1) throw new Error('AMBIGUOUS: за вами закреплено несколько вкладок (' + ts.map(x => x.id).join(', ') + ') — передайте tabId (список даёт команда tabs).');
  return ts[0];
}
async function tabFor(cmd) { const t = await requireBound(cmd); cmd._used = t.id; return t; }
async function dbg(tabId, method, params) {
  if (!attached.has(tabId)) { await chrome.debugger.attach({ tabId }, '1.3'); attached.add(tabId); }
  return chrome.debugger.sendCommand({ tabId }, method, params || {});
}
chrome.debugger.onDetach.addListener(src => attached.delete(src.tabId));
chrome.tabs.onRemoved.addListener(id => attached.delete(id));

async function loaded(tabId, ms = 30000) {
  const t0 = Date.now();
  for (;;) { const t = await chrome.tabs.get(tabId); if (t.status === 'complete') return t; if (Date.now() - t0 > ms) return t; await sleep(200); }
}
async function ev(tabId, expression) {
  const r = await dbg(tabId, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'ошибка JS');
  return r.result.value;
}
const J = JSON.stringify;
async function point(tabId, cmd) {
  if (cmd.selector) {
    const p = await ev(tabId, `(()=>{const e=document.querySelector(${J(cmd.selector)});if(!e)return null;e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    if (!p) throw new Error('Элемент не найден: ' + cmd.selector); return p;
  }
  return { x: cmd.x, y: cmd.y };
}
async function click(tabId, p) {
  await dbg(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await dbg(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await dbg(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
const KEYS = { Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34], ' ': [32, ' '] };
async function key(tabId, k) {
  const [code, text] = KEYS[k] || [k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0, k.length === 1 ? k : undefined];
  const base = { key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
  await dbg(tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
  await dbg(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}
// Одноразовые коды и токены живут в query/hash: агенту и панели отдаём адрес без них; title-«адрес» (Chrome ставит его, пока нет <title>) тоже режем.
const safeUrl = u => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u; } };
const safeTitle = t => { t = String(t == null ? '' : t); return /^\s*(\w+:\/\/)?[\w.-]+\.[a-z]{2,}([\/?#]|$)\S*$/i.test(t) || /:\/\//.test(t) ? t.replace(/[?#].*$/, '') : t; };
const info = async tabId => { const t = await chrome.tabs.get(tabId); return { tabId, url: safeUrl(t.url), title: safeTitle(t.title) }; };

async function stageDownload(name, bytes, mime) {
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  const url=`data:${mime};base64,${btoa(binary)}`;
  const id=await chrome.downloads.download({url,filename:name,saveAs:false,conflictAction:'overwrite'});
  for(let i=0;i<120;i++){
    const [item]=await chrome.downloads.search({id});
    if(item?.state==='complete'&&item.filename)return item.filename;
    if(item?.state==='interrupted')throw new Error('Download staging interrupted: '+(item.error||'unknown'));
    await sleep(250);
  }
  throw new Error('Download staging timeout');
}

async function exec(cmd) {
  switch (cmd.action) {
    case 'uploadInstagramQcMp4': return uploadInstagram(cmd);
    case 'uploadFile': return uploadFile(cmd);
    case 'downloadFile': return downloadFile(cmd);
    case 'tabs': { const ts = await myTabs(cmd); if (!ts.length) throw new Error(NOT_BOUND); return { tabs: ts.map(t => ({ tabId: t.id, url: safeUrl(t.url), title: safeTitle(t.title) })) }; }
    case 'open': { // нового окна/вкладки нет: open ведёт подключённую вкладку на url
      const t = await tabFor(cmd); lastTab = t.id;
      if (cmd.url) { await chrome.tabs.update(t.id, { url: cmd.url }); await sleep(300); await loaded(t.id); }
      return info(t.id);
    }
    case 'navigate': { const t = await tabFor(cmd); await chrome.tabs.update(t.id, { url: cmd.url }); await sleep(300); await loaded(t.id); lastTab = t.id; return info(t.id); }
    case 'click': { const t = await tabFor(cmd); await click(t.id, await point(t.id, cmd)); await sleep(300); return info(t.id); }
    case 'type': {
      const t = await tabFor(cmd);
      if (cmd.selector) await click(t.id, await point(t.id, cmd));
      await dbg(t.id, 'Input.insertText', { text: cmd.text });
      if (cmd.submit) await key(t.id, 'Enter');
      return { typed: cmd.text.length };
    }
    case 'key': { const t = await tabFor(cmd); await key(t.id, cmd.key); return { key: cmd.key }; }
    case 'read': {
      const t = await tabFor(cmd); const sel = cmd.selector ? J(cmd.selector) : 'null'; const mode = cmd.mode || 'text';
      const v = await ev(t.id, `(()=>{const s=${sel};const e=s?document.querySelector(s):document.body;if(!e)return null;const m=${J(mode)};return m==='html'?e.outerHTML:m==='value'?e.value:e.innerText})()`);
      if (v === null) throw new Error('Элемент не найден: ' + cmd.selector);
      return { ...(await info(t.id)), [mode]: String(v ?? '').slice(0, 200000) };
    }
    case 'screenshot': {
      const t = await tabFor(cmd);
      const r = await dbg(t.id, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!cmd.fullPage });
      return { ...(await info(t.id)), png: r.data };
    }
    case 'eval': { const t = await tabFor(cmd); return { value: await ev(t.id, cmd.expression) ?? null }; }
    case 'wait': {
      const t = await tabFor(cmd); const end = Date.now() + Math.min(cmd.timeout ?? cmd.ms ?? 5000, 120000);
      if (!cmd.selector) { await sleep(cmd.ms ?? 1000); return {}; }
      while (Date.now() < end) { if (await ev(t.id, `!!document.querySelector(${J(cmd.selector)})`)) return { found: true }; await sleep(250); }
      throw new Error('Не дождались: ' + cmd.selector);
    }
    case 'back': case 'forward': {
      const t = await tabFor(cmd); await (cmd.action === 'back' ? chrome.tabs.goBack(t.id) : chrome.tabs.goForward(t.id));
      await sleep(300); await loaded(t.id); lastTab = t.id; return info(t.id);
    }
    case 'reload': { const t = await tabFor(cmd); await chrome.tabs.reload(t.id, { bypassCache: !!cmd.hard }); await sleep(300); await loaded(t.id); lastTab = t.id; return info(t.id); }
    case 'scroll': {
      const t = await tabFor(cmd);
      const r = await ev(t.id, `(()=>{const sel=${J(cmd.selector || null)},to=${J(cmd.to || null)};if(sel){const e=document.querySelector(sel);if(!e)return null;e.scrollIntoView({block:'center'});return{y:Math.round(scrollY)}}if(to==='top')scrollTo(0,0);else if(to==='bottom')scrollTo(0,document.documentElement.scrollHeight);else scrollBy(${Number(cmd.dx) || 0},${Number(cmd.dy) || 0});return{y:Math.round(scrollY),h:document.documentElement.scrollHeight}})()`);
      if (r === null) throw new Error('Элемент не найден: ' + cmd.selector);
      return { ...(await info(t.id)), ...r };
    }
    case 'close': { await tabFor(cmd); throw new Error('Подключённую вкладку закрыть нельзя: её отключает владелец.'); }
  }
  throw new Error('Неизвестное действие');
}
// 1.5.1 (техник 13.11): универсальная загрузка файла с сервера во вкладку агента и скачивание результата (видео) на сервер.
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
async function fetchServerFile(cmd, f) {
  const all = new Uint8Array(f.size);
  for (let off = 0; off < f.size;) {
    const r = await api('file-chunk', { method: 'POST', body: J({ id: cmd.id, ref: f.ref, offset: off }) });
    if (!r.ok) throw new Error('Сервер не отдал файл ' + f.name + ' (' + r.status + ')');
    const b = new Uint8Array(await r.arrayBuffer());
    if (!b.length) throw new Error('Пустой кусок файла ' + f.name);
    all.set(b, off); off += b.length;
  }
  if (hex(await crypto.subtle.digest('SHA-256', all)) !== f.sha256) throw new Error('SHA256 не совпал: ' + f.name);
  return all;
}
async function uploadFile(cmd) {
  const t = await tabFor(cmd), fl = cmd.files || [];
  if (!fl.length) throw new Error('Нет файлов');
  const blobs = []; for (const f of fl) blobs.push(await fetchServerFile(cmd, f));
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
  const stage = async () => { const out = []; for (let i = 0; i < fl.length; i++) out.push(await stageDownload(`noa-up-${cmd.id}-${i}-${fl[i].name.replace(/[^\w.-]/g, '_')}`, blobs[i], fl[i].mime)); return out; };
  const report = async mode => ({ ...(await info(t.id)), mode, files: fl.map(f => ({ name: f.name, size: f.size })) });
  const filesIn = async objectId => (await dbg(t.id, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){return this.files?this.files.length:-1}', returnByValue: true })).result.value;
  if (cmd.selector) {
    const r = await dbg(t.id, 'Runtime.evaluate', { expression: `document.querySelector(${J(cmd.selector)})`, returnByValue: false });
    const objectId = r.result?.objectId;
    if (objectId) {
      try {
        const kind = (await dbg(t.id, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){return this.tagName+":"+this.type}', returnByValue: true })).result.value;
        if (kind === 'INPUT:file') {
          await dbg(t.id, 'DOM.setFileInputFiles', { files: await stage(), objectId });
          await sleep(400);
          if (await filesIn(objectId) === fl.length) return report('input');
        }
      } finally { await dbg(t.id, 'Runtime.releaseObject', { objectId }).catch(() => {}); }
    } else if (!cmd.clickSelector && !cmd.dropSelector) throw new Error('Элемент не найден: ' + cmd.selector);
  }
  if (cmd.clickSelector) { // кнопка открывает системный диалог: перехватываем и отдаём файлы
    const paths = await stage();
    await dbg(t.id, 'Page.enable').catch(() => {});
    await dbg(t.id, 'Page.setInterceptFileChooserDialog', { enabled: true });
    try {
      const opened = new Promise((ok, no) => {
        const to = setTimeout(() => { chrome.debugger.onEvent.removeListener(h); no(new Error('Диалог выбора файла не открылся')); }, 8000);
        const h = (src, m, p) => { if (src.tabId === t.id && m === 'Page.fileChooserOpened') { clearTimeout(to); chrome.debugger.onEvent.removeListener(h); ok(p); } };
        chrome.debugger.onEvent.addListener(h);
      });
      await click(t.id, await point(t.id, { selector: cmd.clickSelector }));
      const p = await opened;
      if (p.backendNodeId) await dbg(t.id, 'DOM.setFileInputFiles', { files: paths, backendNodeId: p.backendNodeId });
      else await dbg(t.id, 'Page.handleFileChooserDialog', { action: 'accept', files: paths });
      await sleep(500);
      return report('chooser');
    } finally { await dbg(t.id, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {}); }
  }
  if (cmd.dropSelector) { // перетаскивание: файлы собираются в самой странице (для небольших файлов)
    if (blobs.reduce((a, b) => a + b.length, 0) > 40 * 1024 * 1024) throw new Error('Для drop файлы слишком велики (>40 МБ)');
    await ev(t.id, 'window.__noaUp=[]');
    try {
      for (let i = 0; i < fl.length; i++) {
        await ev(t.id, 'window.__noaUp[' + i + ']=[]');
        for (let o = 0; o < blobs[i].length; o += 384 * 1024) await ev(t.id, `window.__noaUp[${i}].push(${J(b64(blobs[i].subarray(o, o + 384 * 1024)))})`);
      }
      const n = await ev(t.id, `(()=>{const el=document.querySelector(${J(cmd.dropSelector)});if(!el)return -1;const dt=new DataTransfer();const meta=${J(fl)};window.__noaUp.forEach((parts,i)=>{const bin=atob(parts.join(''));const u=new Uint8Array(bin.length);for(let k=0;k<bin.length;k++)u[k]=bin.charCodeAt(k);dt.items.add(new File([u],meta[i].name,{type:meta[i].mime}))});for(const ty of ['dragenter','dragover','drop'])el.dispatchEvent(new DragEvent(ty,{bubbles:true,cancelable:true,dataTransfer:dt}));return dt.files.length})()`);
      if (n < 0) throw new Error('Элемент не найден: ' + cmd.dropSelector);
      return report('drop');
    } finally { await ev(t.id, 'delete window.__noaUp').catch(() => {}); }
  }
  throw new Error('Файл не принят полем: ' + cmd.selector + ' (укажите clickSelector кнопки загрузки или dropSelector)');
}
async function downloadFile(cmd) {
  const t = await tabFor(cmd), end = Date.now() + (cmd.waitMs ?? 300000), dl = cmd.dl;
  if (!dl?.ref) throw new Error('Нет места назначения');
  const sel = cmd.selector || 'video[src], video source[src], a[download][href]';
  let src = cmd.url || null;
  while (!src) {
    src = await ev(t.id, `(()=>{const e=document.querySelector(${J(sel)});if(!e)return null;const u=e.currentSrc||e.src||e.href||(e.parentElement&&e.parentElement.currentSrc)||'';return /^(https?:|blob:)/i.test(u)?u:null})()`);
    if (src) break;
    if (Date.now() > end) throw new Error('Не дождались результата в течение ' + Math.round((cmd.waitMs ?? 300000) / 1000) + ' с: ' + sel);
    await sleep(2000);
  }
  try {
    let local = null, len;
    try {
      len = await ev(t.id, `(async()=>{const r=await fetch(${J(src)},{credentials:'include'});if(!r.ok)throw new Error('HTTP '+r.status);window.__noaDl=new Uint8Array(await r.arrayBuffer());return window.__noaDl.length})()`);
    } catch (e) { // CORS у страницы: для http(s) качаем из расширения (host_permissions + куки), blob: только из страницы
      if (!/^https?:/i.test(src)) throw e;
      const r = await fetch(src, { credentials: 'include', signal: AbortSignal.timeout(240000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      local = new Uint8Array(await r.arrayBuffer()); len = local.length;
    }
    if (!(len > 1024)) throw new Error('Файл слишком мал (' + len + ' байт) — результат, видимо, ещё не готов');
    const STEP = 768 * 1024; let last;
    for (let off = 0; off < len; off += STEP) {
      let data;
      if (local) { let s2 = ''; const part = local.subarray(off, off + STEP); for (let i = 0; i < part.length; i += 8192) s2 += String.fromCharCode.apply(null, part.subarray(i, i + 8192)); data = btoa(s2); }
      else data = await ev(t.id, `(()=>{const b=window.__noaDl.subarray(${off},${off + STEP});let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode.apply(null,b.subarray(i,i+8192));return btoa(s)})()`);
      const r = await api('download-chunk', { method: 'POST', body: J({ id: cmd.id, ref: dl.ref, offset: off, data, last: off + STEP >= len }) });
      if (!r.ok) throw new Error('Сервер отклонил кусок файла (' + r.status + ')');
      last = await r.json();
    }
    return { ...(await info(t.id)), source: safeUrl(src), via: local ? 'extension' : 'page', bytes: last.bytes, path: last.path, sha256: last.sha256 };
  } finally { await ev(t.id, 'delete window.__noaDl').catch(() => {}); }
}
async function uploadInstagram(cmd) {
  const selector='input[type="file"][accept*="video/mp4"]';
  if(cmd.selector!==selector)throw new Error('Upload selector not approved');
  const u=cmd.upload;
  if (!u || u.mime!=='video/mp4' || !Number.isSafeInteger(u.bytes) || u.bytes<12 || u.bytes>256*1024*1024 || !/^[a-f0-9]{64}$/.test(u.sha256)) throw new Error('Invalid upload metadata');
  const exact=async()=>{const t=await tabFor(cmd);if(t.id!==cmd.tabId || t.url!==cmd.expectedUrl)throw new Error('Upload tab changed');return t;};
  const t=await exact();
  let objectId;
  const call=async(functionDeclaration,args=[])=>{
    const r=await dbg(t.id,'Runtime.callFunctionOn',{objectId,functionDeclaration,arguments:args.map(value=>({value})),returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw new Error('Upload input/context validation failed');return r.result.value;
  };
  try {
    // Capture the input INSIDE the page context (the object is bound to the original execution context, so it
    // survives our own awaits and dies with a navigation). Exactly one MP4 input must match; a general
    // input[type=file] is refused — the same input and the same document are verified before the assignment.
    const captured=await dbg(t.id,'Runtime.evaluate',{expression:`(()=>{const s=${J(selector)};const all=[...document.querySelectorAll(s)];if(all.length!==1)throw new Error('Upload input missing or duplicated: '+all.length);const el=all[0];if(el.disabled)throw new Error('Upload input disabled');if(!el.isConnected)throw new Error('Upload input detached');if(el.files&&el.files.length)throw new Error('Upload input already filled');return {input:el,selector:s,url:location.href,parts:[]};})()`,returnByValue:false});
    if(captured.exceptionDetails)throw new Error('Upload input missing, duplicated or disabled');
    objectId=captured.result?.objectId;
    if(!objectId)throw new Error('Upload input not resolved');
    const node=await dbg(t.id,'Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){return this.input;}',returnByValue:false,awaitPromise:true});
    if(node.exceptionDetails)throw new Error('Upload input/context validation failed');
    const nodeObj=node.result?.objectId;
    if(!nodeObj)throw new Error('Upload input not resolved');
    // Download the file in chunks and verify the hash before touching the page
    const parts=[];
    for(let offset=0;offset<u.bytes;) {
      await exact();
      const response=await api('upload-chunk',{method:'POST',body:J({ref:u.ref,id:cmd.id,tabId:cmd.tabId,expectedUrl:cmd.expectedUrl,offset})});
      if(!response.ok)throw new Error('Upload chunk refused');
      const bytes=new Uint8Array(await response.arrayBuffer());
      if(bytes.length!==Math.min(1024*1024,u.bytes-offset))throw new Error('Upload chunk size mismatch');
      parts.push(bytes);offset+=bytes.length;
    }
    const all=new Uint8Array(u.bytes);let pos=0;for(const part of parts){all.set(part,pos);pos+=part.length;}
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',all)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!==u.sha256)throw new Error('Upload SHA256 mismatch');
    await exact();
    const localName=`noa-${Date.now()}-${cmd.id}-${u.sha256.slice(0,12)}.mp4`;
    // The staged copy is what the page receives; the page never sees a path, a key or a ref.
    const localPath=await stageDownload(localName,all,'video/mp4');
    // The browser may adjust the file name on disk: the page must report exactly this one.
    const stagedName=String(localPath).split(/[\\/]/).pop();
    await exact();
    // The same input and the same document must still be there; the hash is re-checked in the page context.
    const prepared=await call(`function(m){if(location.href!==this.url||!this.input.isConnected||document.querySelectorAll(this.selector).length!==1||document.querySelector(this.selector)!==this.input)throw new Error('context/input changed');return {prepared:true,bytes:m.bytes,localName:m.localName,sha256:m.sha256,submitted:false};}`,[{bytes:u.bytes,localName:stagedName,sha256:u.sha256}]);
    if(!prepared||prepared.prepared!==true)throw new Error('Upload input/context validation failed');
    await dbg(t.id,'DOM.setFileInputFiles',{files:[localPath],objectId:nodeObj});
    await new Promise(r=>setTimeout(r,300));
    let v=await call(`function(m){if(location.href!==this.url||!this.input.isConnected||document.querySelectorAll(this.selector).length!==1||document.querySelector(this.selector)!==this.input)throw new Error('context/input changed');this.input.dispatchEvent(new Event('input',{bubbles:true}));this.input.dispatchEvent(new Event('change',{bubbles:true}));const f=this.input.files[0];return {selected:this.input.files.length===1&&f&&f.name===m.localName&&f.size===m.bytes,name:f&&f.name,bytes:f&&f.size,sha256:m.sha256,submitted:false};}`,[{bytes:u.bytes,localName:stagedName,sha256:u.sha256}]);
    let selected=v&&v.selected===true&&v.name===stagedName&&v.bytes===u.bytes;
    if(!selected) {
      // Fallback for the pages that ignore a programmatic file assignment: intercept the native file chooser
      // and hand the staged copy to it. The page still never sees a path, a key or a ref.
      await dbg(t.id,'Page.setInterceptFileChooserDialog',{enabled:true}).catch(()=>{});
      try {
        await call(`function(){if(!this.input.isConnected||document.querySelectorAll(this.selector).length!==1||document.querySelector(this.selector)!==this.input)throw new Error('context/input changed');this.input.click();}`);
        await new Promise(r=>setTimeout(r,150));
        await dbg(t.id,'Page.handleFileChooserDialog',{files:[localPath]});
        await new Promise(r=>setTimeout(r,250));
        v=await call(`function(m){if(location.href!==this.url||!this.input.isConnected||document.querySelectorAll(this.selector).length!==1||document.querySelector(this.selector)!==this.input)throw new Error('context/input changed');this.input.dispatchEvent(new Event('input',{bubbles:true}));this.input.dispatchEvent(new Event('change',{bubbles:true}));const f=this.input.files[0];return {selected:this.input.files.length===1&&f&&f.name===m.localName&&f.size===m.bytes,name:f&&f.name,bytes:f&&f.size,sha256:m.sha256,submitted:false};}`,[{bytes:u.bytes,localName:stagedName,sha256:u.sha256}]);
        selected=v&&v.selected===true&&v.name===stagedName&&v.bytes===u.bytes;
      } finally { await dbg(t.id,'Page.setInterceptFileChooserDialog',{enabled:false}).catch(()=>{}); }
    }
    if(!selected)throw new Error('Input did not retain selected file');
    return {selected,name:v.name,bytes:v.bytes,sha256:u.sha256,localPath,submitted:false};
  } finally {
    if(objectId)await dbg(t.id,'Runtime.releaseObject',{objectId}).catch(()=>{});
  }
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.type === 'status') { Promise.all([getBase(), getInstance()]).then(([base, instance]) => reply({ text: status, base, instance })); return true; }
  if (m.type === 'setKey') { cfg = null; chrome.storage.local.set({ key: String(m.key || '').trim() }).then(() => reply({})); return true; }
  if (m.type === 'setBase') { chrome.storage.local.set({ base: String(m.base || '').trim() }).then(() => reply({})); return true; }
  if (m.type === 'boundState') { (async () => { await boundReady; const tabs = []; for (const e of boundList) { const t = await chrome.tabs.get(e.tabId).catch(() => null); if (t) tabs.push({ tabId: t.id, agent: e.agent, url: safeUrl(t.url), title: safeTitle(t.title) }); } const st = await chrome.storage.local.get('paused'); reply({ tabs, paused: !!st.paused, status, version: chrome.runtime.getManifest().version }); })(); return true; }
  if (m.type === 'connectTab') { (async () => { const t = m.tabId != null ? await chrome.tabs.get(m.tabId).catch(() => null) : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]; reply(await bindTab(t)); })(); return true; }
  if (m.type === 'assignTab') { assignTab(m.tabId, m.agent).then(reply); return true; }
  if (m.type === 'disconnectTab') { unbindTab(m.tabId != null ? m.tabId : undefined).then(() => reply({ ok: true })); return true; }
  if (m.type === 'setPaused') { chrome.storage.local.set({ paused: !!m.paused }).then(() => reply({})); return true; }
  if (m.type === 'panelApi') { // боковая панель → сервер моста (только panel*, ключ остаётся здесь)
    (async () => {
      if (!/^panel(\/(stop|message|agents|assign)|\/history\?agent=[^&#\s]{1,240})?$/.test(m.path || '')) return reply({ error: 'bad path' });
      try { const r = await api(m.path, { method: m.method === 'POST' ? 'POST' : 'GET', ...(m.method === 'POST' ? { body: JSON.stringify(m.body || {}) } : {}) }); reply({ status: r.status, data: await r.json().catch(() => ({})) }); }
      catch (e) { reply({ error: String(e.message || e) }); }
    })(); return true;
  }
});
chrome.alarms.create('tick', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async () => {
  // The heartbeat keeps the panel informed even if the long poll was interrupted
  // (MV3 service worker restart, network blip, laptop wake-up).
  try { await api('ping'); if (!running) loop(); }
  catch { loop(); }
});
chrome.runtime.onStartup.addListener(loop); chrome.runtime.onInstalled.addListener(loop);
loop();
