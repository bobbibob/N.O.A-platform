(()=>{const c=document.getElementById('storm'),x=c.getContext('2d'),fl=document.getElementById('flash');
const rm=matchMedia('(prefers-reduced-motion: reduce)').matches,root=document.documentElement;let W,H,drops=[],bolt=null,clouds=[],sun=[],t=0,raf=0,timer=0,mode='';
const stormy=()=>root.dataset.pageTheme==='matrix'||!root.dataset.pageTheme;
function size(){W=c.width=c.clientWidth;H=c.height=c.clientHeight;drops=Array.from({length:Math.min(140,W/8|0)},()=>({x:Math.random()*W,y:Math.random()*H,l:8+Math.random()*12,v:9+Math.random()*7}));clouds=Array.from({length:7},(_,i)=>({x:i*W/6,r:70+Math.random()*60,s:.12+Math.random()*.2}));S.resize(W,H);sun=Array.from({length:6},(_,i)=>({x:i*W/5,y:18+Math.random()*(H*.45),r:34+Math.random()*34,s:.15+Math.random()*.2}))}
const makeSun=()=>{let W=0,H=0,L=[];const rnd=(a,b)=>a+Math.random()*(b-a);
function sprite(w,h,seed){const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d');g.filter='blur('+(h*.07)+'px)';
const n=26+(seed%6);for(let i=0;i<n;i++){const u=i/(n-1),e=Math.sin(u*Math.PI),cx=w*(.12+.76*u)+rnd(-.04,.04)*w,cy=h*(.5+rnd(-.12,.12)*e),rx=w*rnd(.07,.14)*(.5+e),ry=h*rnd(.07,.14)*(.4+e);
g.save();g.translate(cx,cy);g.scale(1,ry/rx);const gr=g.createRadialGradient(0,0,0,0,0,rx);const a=rnd(.16,.3)*(.4+e);gr.addColorStop(0,'rgba(255,255,255,'+a+')');gr.addColorStop(.6,'rgba(250,252,255,'+a*.4+')');gr.addColorStop(1,'rgba(250,252,255,0)');g.fillStyle=gr;g.beginPath();g.arc(0,0,rx,0,7);g.fill();g.restore()}
return c}
function build(){L=[];const lay=[{n:2,sc:1.4,sp:.3,a:.8,y:.28},{n:2,sc:1,sp:.18,a:.65,y:.12},{n:2,sc:.7,sp:.1,a:.5,y:.45}];
for(const l of lay)for(let i=0;i<l.n;i++){const w=Math.max(220,W*.34)*l.sc,h=w*.32;L.push({s:sprite(w|0,h|0,i+l.n),w,h,x:i*(W+w)/l.n-w*.3+rnd(-30,30),y:H*l.y+rnd(-8,10),v:l.sp*rnd(.7,1.3),a:l.a})}}
return{resize(w,h){W=w;H=h;build()},
draw(x,t,go){x.clearRect(0,0,W,H);const sx=W*.8,sy=-H*.25,br=.9+.1*Math.sin(t*.012);
let g=x.createRadialGradient(sx,sy,0,sx,sy,Math.max(W,H)*.9);g.addColorStop(0,'rgba(255,246,220,'+.5*br+')');g.addColorStop(.35,'rgba(255,242,208,.16)');g.addColorStop(1,'rgba(255,242,208,0)');x.fillStyle=g;x.fillRect(0,0,W,H);
x.save();x.translate(sx,sy);x.globalCompositeOperation='lighter';const len=Math.hypot(W,H)*1.2;
for(let i=0;i<9;i++){const a=1.05+i*.16+Math.sin(t*.0025+i*1.9)*.03,wd=.06+.045*((i*5)%4)/3,al=(.2+.12*((i*7)%3)/2)*(.8+.2*Math.sin(t*.01+i*2.3));
const gx=Math.cos(a)*len,gy=Math.sin(a)*len,rg=x.createLinearGradient(0,0,gx,gy);rg.addColorStop(0,'rgba(255,248,225,'+al+')');rg.addColorStop(.55,'rgba(255,244,214,'+al*.5+')');rg.addColorStop(1,'rgba(255,244,214,0)');
x.fillStyle=rg;x.filter='blur(6px)';x.beginPath();x.moveTo(0,0);x.lineTo(Math.cos(a-wd)*len,Math.sin(a-wd)*len);x.lineTo(Math.cos(a+wd)*len,Math.sin(a+wd)*len);x.fill()}x.filter='none';x.restore();
for(const k of L){if(go){k.x+=k.v;if(k.x>W+20)k.x=-k.w}x.globalAlpha=k.a;x.drawImage(k.s,k.x,k.y,k.w,k.h)}x.globalAlpha=1}}};
const S=makeSun();
function mk(x0,y0,y1){const p=[[x0,y0]];let a=x0,b=y0;while(b<y1){b+=10+Math.random()*18;a+=(Math.random()-.5)*34;p.push([a,b])}return p}
function strike(){if(mode!=='storm')return;const p=mk(W*(.15+Math.random()*.7),0,H*.95);bolt={p,t:1,br:Math.random()<.6?mk(p[3][0],p[3][1],H*.8):null};fl.style.opacity=.35;setTimeout(()=>fl.style.opacity=0,90);setTimeout(()=>{fl.style.opacity=.2;setTimeout(()=>fl.style.opacity=0,70)},170);timer=setTimeout(strike,3500+Math.random()*6000)}
function line(p,w){x.beginPath();p.forEach((q,i)=>i?x.lineTo(q[0],q[1]):x.moveTo(q[0],q[1]));x.lineWidth=w;x.stroke()}
function puff(k){x.beginPath();for(const [dx,dy,m] of [[0,0,1],[-.9,.25,.7],[.9,.2,.75],[.4,-.35,.7],[-.4,-.3,.6]])x.arc(k.x+dx*k.r,k.y+dy*k.r*.6,k.r*m*.7,0,7);x.fill()}
function drawStorm(){x.clearRect(0,0,W,H);
for(const k of clouds){if(!rm){k.x+=k.s;if(k.x>W+100)k.x=-100}const g=x.createRadialGradient(k.x,12,0,k.x,12,k.r*1.6);g.addColorStop(0,'rgba(8,14,14,.85)');g.addColorStop(1,'rgba(8,14,14,0)');x.fillStyle=g;x.fillRect(k.x-k.r*2,-40,k.r*4,k.r*2.2)}
x.strokeStyle='rgba(190,215,235,.35)';x.lineWidth=1;x.beginPath();for(const d of drops){x.moveTo(d.x,d.y);x.lineTo(d.x-2,d.y+d.l);if(!rm){d.y+=d.v;d.x-=1;if(d.y>H){d.y=-10;d.x=Math.random()*(W+40)}}}x.stroke();
if(bolt){x.globalAlpha=bolt.t;x.shadowColor='#9fd3ff';x.shadowBlur=18;x.strokeStyle='#eaf5ff';line(bolt.p,2.5);if(bolt.br)line(bolt.br,1.4);x.shadowBlur=0;x.globalAlpha=1;bolt.t-=.045;if(bolt.t<=0)bolt=null}}
function drawSun(){S.draw(x,t,!rm)}
function frame(){t++;mode==='storm'?drawStorm():drawSun();raf=requestAnimationFrame(frame)}
function apply(){const m=stormy()?'storm':'sun';if(m===mode)return;mode=m;clearTimeout(timer);cancelAnimationFrame(raf);bolt=null;fl.style.opacity=0;fl.style.display=m==='storm'?'':'none';
if(m==='storm'){drawStorm();if(!rm){timer=setTimeout(strike,1200);frame()}}else{drawSun();if(!rm)frame()}}
size();addEventListener('resize',()=>{size();mode==='storm'?drawStorm():drawSun()});apply();new MutationObserver(apply).observe(root,{attributes:true,attributeFilter:['data-page-theme']})})();
(() => {
  const $ = id => document.getElementById(id), grid = $('grid'), msg = $('msg'), dlg = $('dlg');
  const say = (t, cls = '') => { msg.textContent = t; msg.className = cls; };
  const api = async (url, opt = {}) => { const r = await fetch(url, opt); let j = {}; try { j = await r.json(); } catch {} if (!r.ok) { const e = new Error(j.error || ('Ошибка ' + r.status)); if (typeof j.received === 'number') e.received = j.received; throw e; } return j; };
  const json = (method, data) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data ?? {}) });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); kids.forEach(k => e.append(k)); return e; };
  const ask = (build, okText = 'Готово') => new Promise(res => { const b = $('dbody'); b.replaceChildren(); const get = build(b); $('dok').textContent = okText; $('dok').onclick = () => { dlg.close(); res(get ? get() : true); }; $('dno').onclick = () => { dlg.close(); res(null); }; dlg.showModal(); });
  const btn = (text, fn, cls = '') => el('button', { type: 'button', textContent: text, className: cls, onclick: fn });
  const hasSet = m => !m.builtin && m.settings && typeof m.settings === 'object' && Object.keys(m.settings).length > 0;
  const setBtn = m => { const b = btn('Настроить', () => guard(() => settings(m)), 'alt'); if (!hasSet(m)) { b.disabled = true; b.title = 'Нет настроек'; b.setAttribute('aria-disabled', 'true'); b.style.opacity = '.45'; b.style.cursor = 'not-allowed'; } return b; };

  async function guard(fn) { try { await fn(); } catch (e) { say(e.message, 'err'); } }
  let pins = null;
  const savePins = list => api('/api/modules/pins', json('PUT', { pins: list }));
  async function load() { const { modules } = await api('/api/modules'); try { pins = (await api('/api/modules/pins')).pins; } catch {} grid.replaceChildren(...modules.map(card)); if (!modules.length) grid.append(el('p', { textContent: 'Модулей пока нет.' })); }

  // Экспорт модуля (финальный контракт владельца 21.10): одноразовость = только блок ПОВТОРНОГО export
  // на источнике, если one-time был включён. Выданный .age автономен и не «сгорает» при install.
  // Политика выбирается здесь: «Одноразовый» не отмечен → reusable, отмечен → one-time.
  // Повтор one-time → 409: показываем поле error как текст, сырой JSON не открываем, список обновляем.
  async function exportModule(m, once) {
    const policy = once ? 'one-time' : 'reusable';
    let r;
    try { r = await fetch(`/api/modules/${encodeURIComponent(m.id)}/export?policy=${policy}`, { credentials: 'same-origin' }); }
    catch (e) { say('Ошибка: ' + e.message, 'err'); return; }
    if (r.status === 409) { let j = {}; try { j = await r.json(); } catch {} say(j.error || 'Экспорт уже был выполнен как одноразовый', 'err'); await load(); return; }
    if (!r.ok) { let j = {}; try { j = await r.json(); } catch {} say(j.error || ('Ошибка ' + r.status), 'err'); return; }
    const blob = await r.blob(), url = URL.createObjectURL(blob), a = el('a', { href: url, download: `${m.id}.age` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
    say('Файл сохранён', 'ok');
    await load();
  }
  // Режим выдачи по контракту: one-time → «одноразовая», reusable → «повторяемая».
  function policyLabel(p) { return p === 'one-time' ? 'одноразовая' : 'повторяемая'; }
  // Режим доставки (криптографический профиль контейнера) по контракту: universal — ставится в любую
  // доверенную сеть, содержимое не скрыто; target-bound — зашифровано под цель, встаёт только там.
  // Обычно reusable→universal, one-time→target-bound, но чувствительный модуль может быть принудительно
  // target-bound даже при reusable-выдаче — поэтому профиль всегда берётся от сервера.
  function deliveryLabel(d) { return d === 'target-bound' ? 'T · привязан к цели (только эта цель)' : 'U · универсальный (любая доверенная сеть)'; }
  // Время последней выдачи (export.exportedAt) — unix-ms либо null.
  function issuedLabel(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts));
    return Number.isFinite(d.getTime()) ? 'последняя выдача: ' + d.toLocaleString('ru-RU', { timeZone: globalThis.NOA_TZ }) : '';
  }
  function exportControl(m) {
    const e = m.export || {};
    if (e.status === 'exported') return el('span', { className: 'tag', textContent: 'Передан (одноразовый экспорт)' });
    if (m.canExport === false) return '';
    // Всегда через exportModule (fetch + blob): переход по ссылке отдал бы пользователю сырой JSON при 409.
    const onceBox = el('input', { type: 'checkbox', title: 'Одноразовый экспорт: повторно выдать этот модуль будет нельзя' });
    const exportBtn = btn('⬇ Экспорт', () => guard(() => exportModule(m, onceBox.checked)), 'alt');
    const label = el('label', { className: 'export-policy' }, onceBox, ' Одноразовый');
    // Подпись режима: показывает, что выдаст текущий выбор (по умолчанию — режим сервера).
    const modeText = (policy, delivery) => 'выдача: ' + policyLabel(policy) + ' · доставка: ' + deliveryLabel(delivery);
    const mode = el('span', { className: 'export-mode', textContent: modeText(e.policy || 'reusable', e.deliveryMode) });
    const issued = el('span', { className: 'export-issued', textContent: issuedLabel(e.exportedAt) });
    onceBox.addEventListener('change', () => {
      // one-time → target-bound; reusable → профиль сервера (обычно universal, у чувствительных модулей target-bound).
      const policy = onceBox.checked ? 'one-time' : (e.policy || 'reusable');
      mode.textContent = modeText(policy, onceBox.checked ? 'target-bound' : (e.deliveryMode || 'universal'));
    });
    return el('span', { className: 'export-wrap' }, exportBtn, label, mode, issued);
  }

  // модули с web.scripts/fragments открываются окном NOAModuleWindow (/?noa-open=id), без интерфейса — кнопки «Открыть» нет
  const hasUi = m => !!(m.web?.scripts?.length || m.web?.fragments?.length);
  const openBtn = m => {
    if (!hasUi(m)) return [];
    const url = '/?noa-open=' + encodeURIComponent(m.id), title = m.ui?.button?.label || m.name;
    return [btn('Открыть', () => {
      if (window.NOAModuleWindow) { window.NOAModuleWindow.open(m.id, url, title); return; }
      let sc = document.querySelector('script[data-module-window]');
      if (!sc) { sc = document.createElement('script'); sc.src = '/modules/module-window.js?v=14'; sc.dataset.moduleWindow = '1'; document.head.appendChild(sc); }
      let done = false; const go = () => { if (done) return; done = true; if (window.NOAModuleWindow) window.NOAModuleWindow.open(m.id, url, title); else location.href = url; };
      sc.addEventListener('load', go); sc.addEventListener('error', go); setTimeout(go, 20000);
    })];
  };
  function card(m) {
    const sw = el('button', { type: 'button', className: 'sw', title: m.enabled ? 'Отключить' : 'Включить' });
    sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', String(m.enabled)); sw.setAttribute('aria-label', 'Включён: ' + m.name);
    sw.onclick = () => guard(async () => { const was = m.enabled; await api(`/api/modules/${m.id}/${was ? 'disable' : 'enable'}`, json('POST')); try { new BroadcastChannel('noa-modules').postMessage({ id: m.id, enabled: !was }); } catch {} await load(); });
    const img = el('img', { alt: '' }); if (m.icon) img.src = m.icon;
    const top = el('div', { className: 'top' }, img, el('div', {}, el('h3', { textContent: m.name }, ...(m.builtin ? [el('span', { className: 'tag', textContent: 'встроенный' })] : [])), el('div', { className: 'ver', textContent: 'v' + m.version + (m.author ? ' · ' + m.author : '') })));
    const acts = el('div', { className: 'acts' }, ...openBtn(m), setBtn(m), btn('Права', () => guard(() => perms(m)), 'alt'));
    if (!m.builtin) { acts.append(exportControl(m), btn('Удалить', () => guard(() => remove(m)), 'del')); }
    if (m.ui?.button) {
      const on = pins ? pins.includes(m.id) : true, cb = el('input', { type: 'checkbox', checked: on }), lab = el('label', { className: 'pin', title: 'Показывать кнопку модуля в верхней панели; в шторке модуль есть всегда' }, cb, document.createTextNode(' В верхней панели'));
      cb.onchange = () => guard(async () => { const all = (await api('/api/modules')).modules.filter(x => x.ui?.button).map(x => x.id); const cur = new Set(pins ?? all); cb.checked ? cur.add(m.id) : cur.delete(m.id); pins = [...cur]; await savePins(pins); try { new BroadcastChannel('noa-modules').postMessage({ id: m.id, pins: true }); } catch {} say('Состав верхней панели сохранён.', 'ok'); });
      acts.append(lab);
    }
    return el('div', { className: 'mc' + (m.enabled ? '' : ' off') }, sw, top, el('div', { className: 'desc', textContent: m.description || '' }), acts);
  }

  async function perms(m) {
    const p = m.permissions || [];
    await ask(b => { b.append(el('h3', { textContent: 'Права: ' + m.name }), el('p', { textContent: 'Информация о правах модуля.' }), p.length ? el('ul', {}, ...p.map(x => el('li', { textContent: x }))) : el('p', { textContent: 'Не заявлено.' })); }, 'Закрыть');
  }
  async function settings(m) {
    const schema = !m.builtin && m.settings && typeof m.settings === 'object' ? m.settings : {}, keys = Object.keys(schema), cur = m.values || m.settings_values || {};
    if (!keys.length) return void (await ask(b => b.append(el('h3', { textContent: m.name }), el('p', { textContent: 'У модуля нет настроек.' })), 'Закрыть'));
    const inputs = {};
    const r = await ask(b => { b.append(el('h3', { textContent: 'Настройки: ' + m.name })); for (const k of keys) { const d = schema[k] || {}, v = cur[k] ?? d.default ?? '';
      let i;
      if (d.type === 'select' && Array.isArray(d.options)) {
        i = el('select', {}, ...d.options.map(o => { const ov = typeof o === 'object' ? o.value : o, ol = typeof o === 'object' ? (o.label ?? o.value) : o; return el('option', { value: ov, textContent: ol, selected: ov === v }); }));
      } else {
        i = el('input', { type: d.type === 'boolean' ? 'checkbox' : d.type === 'number' ? 'number' : 'text' }); if (d.type === 'boolean') i.checked = !!v; else i.value = v;
      }
      inputs[k] = i;
      b.append(el('label', { textContent: d.label || k }), i); } return () => Object.fromEntries(keys.map(k => [k, inputs[k].tagName === 'SELECT' ? inputs[k].value : inputs[k].type === 'checkbox' ? inputs[k].checked : inputs[k].type === 'number' ? Number(inputs[k].value) : inputs[k].value])); }, 'Сохранить');
    if (r) { await api(`/api/modules/${m.id}/settings`, json('PUT', { values: r })); say('Настройки сохранены.', 'ok'); await load(); }
  }
  async function remove(m) {
    const ok = await ask(b => b.append(el('h3', { textContent: 'Удалить «' + m.name + '»?' }), el('p', { textContent: 'Перед удалением будет сделана резервная копия.' })), 'Удалить');
    if (!ok) return; const r = await api(`/api/modules/${m.id}`, { method: 'DELETE' }); try { new BroadcastChannel('noa-modules').postMessage({ id: m.id, enabled: false }); } catch {} say('Удалён. Копия: ' + r.backup, 'ok'); await load();
  }
  async function afterInstall(r) { say(`Установлен: ${r.id} v${r.version}` + (r.backup ? ' (прежняя версия сохранена)' : ''), 'ok'); await load(); }

  const instProgress = $('instProgress'), instBar = $('instBar'), instPct = $('instPct');
  const showProgress = (p, stage) => { instProgress.hidden = false; instBar.value = p; instPct.textContent = `${p}% · ${stage}`; };
  const hideProgress = () => { instProgress.hidden = true; };
  const STAGE_RU = { start: 'старт', download: 'загрузка', decode: 'расшифровка', install: 'установка', done: 'готово' };
  async function pollJob(id) {
    for (;;) {
      const job = await api(`/api/modules/install/jobs/${id}`);
      showProgress(job.progress ?? 0, STAGE_RU[job.stage] || job.stage || job.state);
      if (job.state === 'done') return job.result;
      if (job.state === 'error') throw new Error(job.error || 'Ошибка установки.');
      await new Promise(res => setTimeout(res, 500));
    }
  }
  async function uploadFile(f) {
    const { id, chunk } = await api('/api/modules/install/upload/start', json('POST', { size: f.size }));
    let offset = 0;
    while (offset < f.size) {
      const part = f.slice(offset, Math.min(offset + chunk, f.size));
      let r;
      try { r = await api(`/api/modules/install/upload/${id}/chunk?offset=${offset}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: part }); }
      catch (e) { if (typeof e.received === 'number') { offset = e.received; continue; } throw e; }
      offset = r.received; showProgress(r.progress ?? Math.round(offset / f.size * 100), 'загрузка');
    }
    const { job } = await api(`/api/modules/install/upload/${id}/finish`, json('POST'));
    return pollJob(job);
  }

  function fmtFingerprint(fp) { return fp ? String(fp).replace(/(.{4})(?=.)/g, '$1 ').trim() : ''; }
  function inspectCard(manifest) {
    return new Promise(res => {
      const b = $('dbody'); b.replaceChildren();
      const mm = manifest.module, pub = manifest.publisher, mode = manifest.mode, status = manifest.status;
      const parts = [el('h3', { textContent: mm.name + ' v' + mm.version + (manifest.update ? ` (обновление с ${manifest.update.from})` : '') })];
      if (mm.description) parts.push(el('p', { textContent: mm.description }));
      if (mm.author) parts.push(el('p', { className: 'meta', textContent: 'Автор: ' + mm.author }));
      if (pub) parts.push(el('p', { className: 'meta', textContent: 'Издатель: ' + pub.label + (pub.fingerprint ? ' · ' + fmtFingerprint(pub.fingerprint) : '') }));
      if (mode) parts.push(el('p', { className: 'meta', textContent: 'Режим передачи: ' + mode.label }));
      const perms = manifest.permissions || [];
      parts.push(perms.length ? el('ul', {}, ...perms.map(p => el('li', { textContent: p.label }))) : el('p', { className: 'meta', textContent: 'Прав не заявлено.' }));
      if (manifest.blockers?.length) parts.push(el('ul', { className: 'err' }, ...manifest.blockers.map(x => el('li', { textContent: x }))));
      if (status?.text) parts.push(el('p', { className: status.ok ? 'ok' : 'err', textContent: status.text }));
      b.append(...parts);
      let confirmBox = null;
      if (manifest.needsPublisherConfirm) {
        confirmBox = el('input', { type: 'checkbox' });
        b.append(el('label', { className: 'export-policy' }, confirmBox, ' Я проверил издателя и доверяю этому модулю'));
      }
      const blocked = !!(manifest.blockers?.length) || (status && !status.ok);
      const dok = $('dok'), dno = $('dno');
      dok.textContent = 'Установить';
      dok.hidden = blocked;
      dok.disabled = blocked || !!(confirmBox && !confirmBox.checked);
      if (confirmBox) confirmBox.onchange = () => { dok.disabled = !confirmBox.checked; };
      dok.onclick = () => { dlg.close(); res({ publisherConfirmed: !!confirmBox?.checked }); };
      dno.onclick = () => { dlg.close(); res(null); };
      dlg.showModal();
    });
  }

  $('pick').onclick = () => $('file').click();
  $('file').onchange = () => guard(async () => {
    const f = $('file').files[0]; if (!f) return; $('file').value = '';
    say('Устанавливаю…'); showProgress(0, 'старт');
    try { const r = await uploadFile(f); await afterInstall(r); } finally { hideProgress(); }
  });
  $('byCode').onclick = () => guard(async () => {
    const code = $('code').value.trim(); if (!code) throw new Error('Вставь код AGE2.…');
    say('Проверяю…'); showProgress(0, 'старт');
    let token, manifest;
    try { const { job } = await api('/api/modules/install/inspect', json('POST', { code })); ({ token, manifest } = await pollJob(job)); } finally { hideProgress(); }
    const decision = await inspectCard(manifest);
    if (!decision) { say(''); return; }
    $('code').value = '';
    say('Устанавливаю…'); showProgress(0, 'старт');
    try {
      const { job } = await api('/api/modules/install/confirm', json('POST', { token, ...(decision.publisherConfirmed ? { publisherConfirmed: true } : {}) }));
      const r = await pollJob(job);
      await afterInstall(r);
    } finally { hideProgress(); }
  });
  guard(load);
})();

// ☰ на странице «Модули»: боковая шторка поверх страницы, без перехода
(() => {
  const open = document.querySelector('.topbar a.tb[aria-label="Меню и чат"]'); if (!open) return;
  const bg = document.createElement('div'), dr = document.createElement('aside');
  bg.id = 'pdrawer-bg'; dr.id = 'pdrawer'; bg.hidden = dr.hidden = true;
  document.body.append(bg, dr);
  const close = () => { bg.hidden = dr.hidden = true; };
  // fragment-модули (agent-monitor и т.п.) открываются оверлеем NOAModuleWindow, а не переходом по /?noa-open=,
  // т.к. на /modules/ нет шапки с готовым openModule() — без этого клик давал redirect+reload главной (баг владельца).
  const openInWindow = (id, url, title) => {
    if (window.NOAModuleWindow) { window.NOAModuleWindow.open(id, url, title); return; }
    let sc = document.querySelector('script[data-module-window]');
    if (!sc) { sc = document.createElement('script'); sc.src = '/modules/module-window.js?v=14'; sc.dataset.moduleWindow = '1'; document.head.appendChild(sc); }
    let done = false; const go = () => { if (done) return; done = true; if (window.NOAModuleWindow) window.NOAModuleWindow.open(id, url, title); else location.href = url; };
    sc.addEventListener('load', go); sc.addEventListener('error', go); setTimeout(go, 20000);
  };
  const link = (text, href, icon, fragId) => {
    const a = document.createElement('a'); a.href = href;
    if (icon) { const i = document.createElement('img'); i.src = icon; i.alt = ''; i.style.cssText = 'width:20px;height:20px;border-radius:5px;object-fit:cover;vertical-align:-5px;margin-right:6px'; a.append(i); }
    a.append(text);
    if (fragId) a.addEventListener('click', e => { e.preventDefault(); close(); openInWindow(fragId, href, text); });
    return a;
  };
  const show = async () => {
    const items = [link('💬 Чат с главным агентом', '/'), link('🎓 Обучить агента / Навыки', '/teach/'), link('🧩 Модули', '/modules/')];
    try {
      const r = await fetch('/api/modules', { credentials: 'same-origin' });
      if (r.ok) for (const m of (await r.json()).modules || []) if (m.enabled) {
        const isFrag = !(m.ui?.button?.href && !/^\/modules\/view\.html/.test(m.ui.button.href)) && (m.web?.scripts?.length || m.web?.fragments?.length);
        const href = isFrag ? '/?noa-open=' + encodeURIComponent(m.id) : (m.ui?.button?.href || '/modules/view.html?id=' + encodeURIComponent(m.id));
        items.push(link(m.ui?.button?.label || m.name, href, m.icon, isFrag ? m.id : null));
      }
    } catch {}
    const h = document.createElement('h4'); h.textContent = 'Меню';
    const x = document.createElement('button'); x.type = 'button'; x.textContent = '✕ Закрыть'; x.onclick = close;
    dr.replaceChildren(h, ...items, x); bg.hidden = dr.hidden = false;
  };
  open.addEventListener('click', e => { e.preventDefault(); show(); });
  bg.addEventListener('click', close);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
})();

(function () { // каталог: /modules/?install=<id> → код пакета в поле и стандартная проверка прав
  var id = new URLSearchParams(location.search).get('install');
  if (!id || !/^[\w.-]+$/.test(id)) return;
  fetch('/presentation/pkg-' + encodeURIComponent(id) + '.html', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(function (t) {
    t = t.trim(); if (!/^AGE[12]\./.test(t)) throw 0;
    var c = document.getElementById('code'), b = document.getElementById('byCode'); if (!c || !b) return;
    history.replaceState(null, '', '/modules/'); c.value = t; b.click();
  }).catch(function () { var c = document.getElementById('code'); if (c) c.placeholder = 'Пакет «' + id + '» недоступен в каталоге'; });
})();
