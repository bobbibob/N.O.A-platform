import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(`<!doctype html><html><body><ul id="chat-agent-list"></ul></body></html>`, { url: 'https://test.example' });
global.document = dom.window.document;
global.window = dom.window;
global.localStorage = { _store: {}, getItem(k){ return this._store[k] || null; }, setItem(k,v){ this._store[k] = String(v); }, removeItem(k){ delete this._store[k]; } };
global.navigator = { userAgent: 'test' };
global.HTMLElement = dom.window.HTMLElement;
global.customElements = dom.window.customElements;

// Minimal sessionButton mock
function sessionButton(session){
  const item = document.createElement('li');
  const btn = document.createElement('button'); btn.dataset.id = session.id; btn.textContent = session.title;
  item.append(btn); return item;
}

// Copied zone logic from chat.js
const zones = [
  {key:'coordination',label:'Координация и контроль',icon:'🎯',avatarFileId:'ZONE_COORDINATION_AVATAR'},
  {key:'dubbing',label:'Озвучка и медиа',icon:'🎙',avatarFileId:'ZONE_DUBBING_AVATAR'},
  {key:'social',label:'Социальные сети',icon:'📱',avatarFileId:'ZONE_SOCIAL_AVATAR'},
  {key:'infra',label:'Веб/Android и инфраструктура',icon:'🌐',avatarFileId:'ZONE_INFRA_AVATAR'},
  {key:'tools',label:'Инструменты/исследования',icon:'🔬',avatarFileId:'ZONE_TOOLS_AVATAR'},
  {key:'other',label:'Прочие',icon:'📦',avatarFileId:'ZONE_OTHER_AVATAR'}
];
function assignZone(s){
  const id = s.id; const title = (s.title||'').toLowerCase(); const kind = s.kind;
  const isMain = s.isAgentMain || (kind==='agent' && !s.parent_id);
  if(!isMain) return 'other';
  if(title.includes('алина')||title.includes('alina')) return 'coordination';
  if(title.includes('озвуч')||title.includes('дубл')||title.includes('dub')||title.includes('studio')||title.includes('mediа')) return 'dubbing';
  if(title.includes('инстагр')||title.includes('instagram')||title.includes('соцсет')||title.includes('social')||title.includes('meta')) return 'social';
  if(title.includes('веб')||title.includes('web')||title.includes('android')||title.includes('инфrastr')||title.includes('vps')||title.includes('cpu')||title.includes('bridge')) return 'infra';
  if(title.includes('исслед')||title.includes('research')||title.includes('tool')||title.includes('инструмент')||title.includes('learn')||title.includes('watch')) return 'tools';
  let hash = 0; for(let i=0;i<id.length;i++) hash = (hash*31 + id.charCodeAt(i)) >>> 0;
  const zoneKeys = ['coordination','dubbing','social','infra','tools'];
  return zoneKeys[hash % zoneKeys.length];
}

test('each registered agent exactly in one zone', () => {
  const agents = [
    {id:'s1',title:'координатор',kind:'agent',isAgentMain:true},
    {id:'s2',title:'EO-4 QC',kind:'agent',isAgentMain:true},
    {id:'s3',title:'Instagram Publisher',kind:'agent',isAgentMain:true},
    {id:'s4',title:'Web Builder',kind:'agent',isAgentMain:true},
    {id:'s5',title:'Research Assistant',kind:'agent',isAgentMain:true},
    {id:'s6',title:'Unknown Agent',kind:'agent',isAgentMain:true},
    {id:'s7',title:'Subagent of s1',kind:'subagent',parent_id:'s1'},
  ];
  const agentsByZone = new Map(); zones.forEach(z=>agentsByZone.set(z.key,[]));
  for (const agent of agents) agentsByZone.get(assignZone(agent)).push(agent);
  let total = 0;
  for (const [key, list] of agentsByZone) total += list.length;
  assert.equal(total, agents.filter(a=>assignZone(a)!=='other' || a.id==='s7').length + 1); // s7 is subagent -> other
  assert.ok(agentsByZone.get('coordination').some(a=>a.id==='s1'));
  assert.ok(agentsByZone.get('dubbing').some(a=>a.id==='s2'));
  assert.ok(agentsByZone.get('social').some(a=>a.id==='s3'));
  assert.ok(agentsByZone.get('infra').some(a=>a.id==='s4'));
  assert.ok(agentsByZone.get('tools').some(a=>a.id==='s5'));
  assert.ok(agentsByZone.get('other').some(a=>a.id==='s6'));
  assert.equal(assignZone(agents[6]), 'other'); // subagent -> other
});

test('zone header has avatar fallback and correct aria', () => {
  const zone = zones[0];
  const avatarUrl = zone.avatarFileId ? '/api/chat/files/' + encodeURIComponent(zone.avatarFileId) : '';
  const btn = document.createElement('button'); btn.type='button'; btn.className='agent-zone-toggle'; btn.setAttribute('aria-expanded','true');
  btn.innerHTML = avatarUrl ? '<img class="agent-zone-avatar" src="' + avatarUrl + '" width="36" height="36" alt="" aria-hidden="true" loading="lazy">' : '<span class="agent-zone-icon-fallback" aria-hidden="true">' + zone.icon + '</span>' + '<span class="agent-zone-title">' + zone.label + '</span><span class="agent-zone-count">5/2</span><span class="agent-zone-chevron">▾</span>';
  assert.equal(btn.getAttribute('aria-expanded'),'true');
  assert.ok(btn.querySelector('.agent-zone-icon-fallback')); // fallback пока file_id не установлен
  assert.ok(btn.querySelector('.agent-zone-title').textContent.includes('Координация'));
  assert.ok(btn.querySelector('.agent-zone-count'));
  assert.ok(btn.querySelector('.agent-zone-chevron'));
});

test('collapse/restore persists in localStorage', () => {
  localStorage._store = {};
  const zoneKey = 'coordination';
  const btn = document.createElement('button'); btn.type='button'; btn.className='agent-zone-toggle'; btn.setAttribute('aria-expanded','true');
  const list = document.createElement('ul'); list.className='agent-zone-list';
  const collapsed = JSON.parse(localStorage.getItem('noa-agent-zones')||'{}');
  btn.addEventListener('click', ()=>{ list.hidden=!list.hidden; btn.setAttribute('aria-expanded',String(!list.hidden)); btn.classList.toggle('collapsed',list.hidden); const c=JSON.parse(localStorage.getItem('noa-agent-zones')||'{}'); c[zoneKey]=list.hidden; localStorage.setItem('noa-agent-zones',JSON.stringify(c)); });
  btn.click(); // collapse
  assert.equal(list.hidden, true);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.ok(btn.classList.contains('collapsed'));
  assert.equal(JSON.parse(localStorage.getItem('noa-agent-zones'))[zoneKey], true);
  btn.click(); // restore
  assert.equal(list.hidden, false);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.ok(!btn.classList.contains('collapsed'));
  assert.equal(JSON.parse(localStorage.getItem('noa-agent-zones'))[zoneKey], false);
});

test('running count in zone header', () => {
  const agentActivities = { s1: true, s2: false, s3: true };
  const zoneAgents = [{id:'s1'},{id:'s2'},{id:'s3'}];
  const runningInZone = zoneAgents.filter(a=>agentActivities[a.id]).length;
  assert.equal(runningInZone, 2);
});

test('stable zone keys for manifest', () => {
  const keys = zones.map(z => z.key);
  assert.deepEqual(keys, ['coordination','dubbing','social','infra','tools','other']);
  const names = zones.map(z => z.label);
  assert.deepEqual(names, ['Координация и контроль','Озвучка и медиа','Социальные сети','Веб/Android и инфраструктура','Инструменты/исследования','Прочие']);
  const avatarKeys = zones.map(z => z.avatarFileId);
  assert.deepEqual(avatarKeys, ['ZONE_COORDINATION_AVATAR','ZONE_DUBBING_AVATAR','ZONE_SOCIAL_AVATAR','ZONE_INFRA_AVATAR','ZONE_TOOLS_AVATAR','ZONE_OTHER_AVATAR']);
});
