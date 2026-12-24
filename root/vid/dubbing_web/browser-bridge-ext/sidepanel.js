// Боковая панель моста (1.4.2): подключённая вкладка, агент (шапка следует за тем, кто сейчас работает), лента диалога, Стоп/Отключить.
// Всё идёт через service worker (ключ и адрес сервера хранит он); панель сама ничего не знает о ключе.
const $ = id => document.getElementById(id);
const call = (path, method = 'GET', body) => chrome.runtime.sendMessage({ type: 'panelApi', path, method, body });
const bg = m => chrome.runtime.sendMessage(m);
let active = null, picked = null, agents = [], granted = [], agentsAt = 0, lastActive = '~';
const cur = () => picked || active || 'main';
const find = k => agents.find(a => String(a.key).toLowerCase() === String(k).toLowerCase());
function note(t) { $('note').textContent = t || ''; }
function head() {
  const k = cur(), a = find(k), name = a ? a.name : (k === 'main' ? 'координатор' : k);
  $('agent').textContent = name;
  const ava = $('ava'); if (a && a.icon) { ava.src = a.icon; ava.hidden = false; } else { ava.removeAttribute('src'); ava.hidden = true; }
  const keys = ['main', ...granted.filter(g => g !== 'main')], pk = $('pick');
  if (pk.dataset.keys !== keys.join('|')) { pk.dataset.keys = keys.join('|'); pk.replaceChildren(...keys.map(x => { const o = document.createElement('option'); o.value = x; o.textContent = (find(x) || {}).name || (x === 'main' ? 'координатор' : x); return o; })); }
  pk.value = k;
}
// Только заголовок вкладки; без заголовка — hostname (без query/hash, чтобы не светить коды и токены); до 60 символов.
function tabLabel(b) {
  let t = String(b.title || '').trim();
  if (!t || /:\/\//.test(t) || /[?#]/.test(t) || /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(t) && !/\s/.test(t) || t === b.url) { // title похож на адрес — только hostname
    try { t = new URL(b.url).hostname; } catch { t = t.replace(/^\w+:\/\//, '').split(/[\/?#]/)[0] || 'вкладка ' + b.tabId; }
    if (!t) t = 'вкладка ' + b.tabId;
  }
  return t.length > 60 ? t.slice(0, 59) + '…' : t;
}
const agentKeys = () => ['main', ...granted.filter(g => g !== 'main')];
const agentName = x => (find(x) || {}).name || (x === 'main' ? 'координатор' : x);
let tabsSig = '';
async function tabState() {
  const r = await bg({ type: 'boundState' }).catch(() => null); if (!r) return;
  $('ver').textContent = 'v' + (r.version || ''); $('on').checked = !r.paused;
  const tabs = r.tabs || [], keys = agentKeys(), sig = JSON.stringify([tabs.map(t => [t.tabId, t.agent, tabLabel(t)]), keys]);
  $('tabinfo').textContent = tabs.length ? 'Подключено вкладок: ' + tabs.length : 'Вкладок нет: агенты ничего не могут делать в браузере. Нажмите значок расширения на нужной вкладке.';
  if (sig !== tabsSig) { // не пересоздаём список, пока он не изменился (иначе закроется открытый выпадающий список)
    tabsSig = sig;
    $('tabs').replaceChildren(...tabs.map(t => {
      const row = document.createElement('div'); row.className = 'trow';
      const nm = document.createElement('div'); nm.className = 'tname'; nm.textContent = tabLabel(t); nm.title = 'вкладка ' + t.tabId;
      const sel = document.createElement('select'); sel.className = 'tsel'; sel.title = 'Какому агенту доступна эта вкладка';
      const ks = keys.some(k => String(k).toLowerCase() === String(t.agent).toLowerCase()) ? keys : [...keys, t.agent];
      for (const k of ks) { const o = document.createElement('option'); o.value = k; o.textContent = agentName(k); sel.append(o); }
      sel.value = ks.find(k => String(k).toLowerCase() === String(t.agent).toLowerCase()) || t.agent;
      sel.onchange = async () => { const x = await bg({ type: 'assignTab', tabId: t.tabId, agent: sel.value }).catch(() => null); note(x && x.ok ? 'Вкладка закреплена за: ' + agentName(sel.value) : 'Не удалось закрепить.'); tabsSig = ''; tabState(); };
      const bt = document.createElement('button'); bt.className = 'btn ghost tdisc'; bt.textContent = 'Отключить';
      bt.onclick = async () => { await bg({ type: 'disconnectTab', tabId: t.tabId }); note('Вкладка отключена.'); tabsSig = ''; tabState(); };
      row.append(nm, sel, bt); return row;
    }));
  }
  $('connect').hidden = false; $('disc').hidden = !tabs.length;
  $('dot').className = 'dot ' + (/подключено/.test(r.status || '') ? 'ok' : /переподключение/.test(r.status || '') ? 'warn' : 'bad'); $('st').textContent = 'Мост: ' + (r.status || '—');
}
async function refresh() {
  tabState();
  if (Date.now() - agentsAt > 60000) { agentsAt = Date.now(); const ar = await call('panel/agents').catch(() => null); if (ar && ar.status === 200 && ar.data && Array.isArray(ar.data.agents)) agents = ar.data.agents; }
  const r = await call('panel').catch(e => ({ error: String(e) }));
  if (!r || r.error || r.status >= 400) { note('Нет связи с мостом.'); return; }
  const d = r.data || {}; active = d.agent || null; granted = Array.isArray(d.granted) ? d.granted : [];
  if ((active || '') !== lastActive) { lastActive = active || ''; picked = null; feedSig = ''; } // сменился работающий агент — шапка переключается сама
  head();
  const l = active && d.last && String(d.agent).toLowerCase() === cur().toLowerCase() ? d.last : null;
  $('cmd').textContent = l ? `Последняя команда: ${l.action} · ${new Date(l.at).toLocaleTimeString('ru-RU')}` : 'Мостом сейчас никто не пользуется.';
  $('stop').disabled = false;
  feed();
}
// Лента диалога: сообщения владельца из панели и ответы агента на них (обновляется по опросу).
// 1.5.3: «Очистить чат» прячет всё до момента нажатия (метка на агента в chrome.storage.local, у агента ничего не удаляется);
// без очистки показываются только последние FEED_MAX сообщений, чтобы лента не копилась бесконечно.
const FEED_MAX = 60;
let feedSig = '', cleared = {}, lastTs = 0; // lastTs — серверное время последнего сообщения (часы Mac могут расходиться с сервером)
chrome.storage.local.get('feedCleared').then(x => { cleared = x.feedCleared || {}; feedSig = ''; }).catch(() => {});
const ts = m => { const t = typeof m.at === 'number' ? m.at : Date.parse(m.at); return Number.isFinite(t) ? t : 0; };
async function feed() {
  const key = cur();
  const r = await call('panel/history?agent=' + encodeURIComponent(key)).catch(() => null);
  const all = r && r.status === 200 && r.data && r.data.messages; if (!Array.isArray(all) || key !== cur()) return;
  lastTs = all.reduce((a, m) => Math.max(a, ts(m)), 0);
  const since = cleared[String(key).toLowerCase()] || 0, ms = all.filter(m => ts(m) > since).slice(-FEED_MAX);
  $('logn').textContent = since ? (ms.length ? '' : 'Чат очищен.') : all.length > ms.length ? `Показаны последние ${ms.length}` : '';
  const sig = key + '|' + since + '|' + ms.length + '|' + (ms.length ? ms[ms.length - 1].text.length + ':' + ms[ms.length - 1].at : '');
  if (sig === feedSig) return; feedSig = sig;
  const log = $('log'), atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
  log.replaceChildren(...ms.map(m => { const d = document.createElement('div'); d.className = m.role === 'user' ? 'me' : 'ag'; d.textContent = m.text; return d; }));
  if (atEnd) log.scrollTop = log.scrollHeight;
}
$('clear').onclick = async () => {
  cleared[String(cur()).toLowerCase()] = lastTs || Date.now();
  await chrome.storage.local.set({ feedCleared: cleared }).catch(() => {});
  $('log').replaceChildren(); feedSig = ''; note('Чат в панели очищен (у агента переписка сохранена).'); feed();
};
$('pick').onchange = e => { picked = e.target.value; feedSig = ''; head(); feed(); };
$('on').onchange = e => bg({ type: 'setPaused', paused: !e.target.checked }).then(tabState);
$('connect').onclick = async () => { const r = await bg({ type: 'connectTab' }).catch(() => null); note(r && r.ok ? 'Вкладка подключена (по умолчанию — координатор).' : (r && r.error) || 'Не удалось подключить.'); tabState(); };
$('disc').onclick = async () => { await bg({ type: 'disconnectTab' }); note('Все вкладки отключены.'); tabState(); };
$('stop').onclick = async () => { // общий для всех: отозвать доступ у всех агентов, у которых есть вкладки, и отключить все вкладки
  $('stop').disabled = true;
  const r0 = await bg({ type: 'boundState' }).catch(() => null), ags = new Set([...(r0 && r0.tabs || []).map(t => t.agent), ...(active ? [active] : [])]); let ok = true;
  for (const k of ags) { const r = await call('panel/stop', 'POST', { agent: k }); if (r?.status !== 200) ok = false; }
  await bg({ type: 'disconnectTab' });
  note(ok ? 'Доступ отозван, все вкладки отключены.' : 'Вкладки отключены; отозвать доступ не у всех удалось.'); refresh();
};
$('f').onsubmit = async e => {
  e.preventDefault(); const text = $('t').value.trim(); if (!text) return;
  $('go').disabled = true;
  const r = await call('panel/message', 'POST', { agent: cur(), text });
  if (r?.status === 202) { const m = document.createElement('div'); m.className = 'me'; m.textContent = text; $('log').append(m); $('log').scrollTop = $('log').scrollHeight; $('t').value = ''; note('Отправлено агенту.'); feedSig = ''; }
  else note((r?.data && r.data.error) || 'Не доставлено.');
  $('go').disabled = false;
};
refresh(); setInterval(refresh, 2500);
chrome.tabs.onActivated?.addListener(tabState);
