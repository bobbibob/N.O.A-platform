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
draw(x,t,go){x.clearRect(0,0,W,H);const sky=x.createLinearGradient(0,0,0,H);sky.addColorStop(0,'#8fc9ee');sky.addColorStop(.75,'#cfe9f7');sky.addColorStop(1,'#e6f4f3');x.fillStyle=sky;x.fillRect(0,0,W,H);const sx=W*.8,sy=-H*.25,br=.9+.1*Math.sin(t*.012);
let g=x.createRadialGradient(sx,sy,0,sx,sy,Math.max(W,H)*.9);g.addColorStop(0,'rgba(255,246,220,'+.5*br+')');g.addColorStop(.35,'rgba(255,242,208,.16)');g.addColorStop(1,'rgba(255,242,208,0)');x.fillStyle=g;x.fillRect(0,0,W,H);
x.save();x.translate(sx,sy);x.globalCompositeOperation='lighter';const len=Math.hypot(W,H)*1.2;
for(let i=0;i<9;i++){const a=1.05+i*.16+Math.sin(t*.0025+i*1.9)*.03,wd=.06+.045*((i*5)%4)/3,al=(.2+.12*((i*7)%3)/2)*(.8+.2*Math.sin(t*.01+i*2.3));
const gx=Math.cos(a)*len,gy=Math.sin(a)*len,rg=x.createLinearGradient(0,0,gx,gy);rg.addColorStop(0,'rgba(255,248,225,'+al+')');rg.addColorStop(.55,'rgba(255,244,214,'+al*.5+')');rg.addColorStop(1,'rgba(255,244,214,0)');
x.fillStyle=rg;x.filter='blur(6px)';x.beginPath();x.moveTo(0,0);x.lineTo(Math.cos(a-wd)*len,Math.sin(a-wd)*len);x.lineTo(Math.cos(a+wd)*len,Math.sin(a+wd)*len);x.fill()}x.filter='none';x.restore();
for(const k of L){if(go){k.x+=k.v;if(k.x>W+20)k.x=-k.w}x.globalAlpha=k.a;x.drawImage(k.s,k.x,k.y,k.w,k.h)}x.globalAlpha=1}}};
const S=makeSun();
function mk(x0,y0,y1){const p=[[x0,y0]];let a=x0,b=y0;while(b<y1){b+=10+Math.random()*18;a+=(Math.random()-.5)*34;p.push([a,b])}return p}
function strike(){if(mode!=='storm')return;const p=mk(W*(.15+Math.random()*.7),0,H*.95);bolt={p,t:1,br:Math.random()<.6?mk(p[3][0],p[3][1],H*.8):null};root.classList.add('storm-flash');setTimeout(()=>root.classList.remove('storm-flash'),260);fl.style.opacity=.35;setTimeout(()=>fl.style.opacity=0,90);setTimeout(()=>{fl.style.opacity=.2;setTimeout(()=>fl.style.opacity=0,70)},170);timer=setTimeout(strike,3500+Math.random()*6000)}
function line(p,w){x.beginPath();p.forEach((q,i)=>i?x.lineTo(q[0],q[1]):x.moveTo(q[0],q[1]));x.lineWidth=w;x.stroke()}
function puff(k){x.beginPath();for(const [dx,dy,m] of [[0,0,1],[-.9,.25,.7],[.9,.2,.75],[.4,-.35,.7],[-.4,-.3,.6]])x.arc(k.x+dx*k.r,k.y+dy*k.r*.6,k.r*m*.7,0,7);x.fill()}
function drawStorm(){const sky=x.createLinearGradient(0,0,0,H);sky.addColorStop(0,'#0f1a1a');sky.addColorStop(.7,'#1c2f2a');sky.addColorStop(1,'#27443a');x.fillStyle=sky;x.fillRect(0,0,W,H);
for(const k of clouds){if(!rm){k.x+=k.s;if(k.x>W+100)k.x=-100}const g=x.createRadialGradient(k.x,12,0,k.x,12,k.r*1.6);g.addColorStop(0,'rgba(8,14,14,.85)');g.addColorStop(1,'rgba(8,14,14,0)');x.fillStyle=g;x.fillRect(k.x-k.r*2,-40,k.r*4,k.r*2.2)}
x.strokeStyle='rgba(190,215,235,.35)';x.lineWidth=1;x.beginPath();for(const d of drops){x.moveTo(d.x,d.y);x.lineTo(d.x-2,d.y+d.l);if(!rm){d.y+=d.v;d.x-=1;if(d.y>H){d.y=-10;d.x=Math.random()*(W+40)}}}x.stroke();
if(bolt){x.globalAlpha=bolt.t;x.shadowColor='#9fd3ff';x.shadowBlur=18;x.strokeStyle='#eaf5ff';line(bolt.p,2.5);if(bolt.br)line(bolt.br,1.4);x.shadowBlur=0;x.globalAlpha=1;bolt.t-=.045;if(bolt.t<=0)bolt=null}}
function drawSun(){S.draw(x,t,!rm)}
function frame(){t++;mode==='storm'?drawStorm():drawSun();raf=requestAnimationFrame(frame)}
function apply(){const m=stormy()?'storm':'sun';if(m===mode)return;mode=m;clearTimeout(timer);cancelAnimationFrame(raf);bolt=null;fl.style.opacity=0;fl.style.display=m==='storm'?'':'none';
if(m==='storm'){drawStorm();if(!rm){timer=setTimeout(strike,1200);frame()}}else{drawSun();if(!rm)frame()}}
size();addEventListener('resize',()=>{size();mode==='storm'?drawStorm():drawSun()});apply();new MutationObserver(apply).observe(root,{attributes:true,attributeFilter:['data-page-theme']})})();
const $=id=>document.getElementById(id);let notes=[],pend=null;
const api=(u,b)=>fetch(u,{method:b?'POST':'GET',headers:{'content-type':'application/json'},body:b&&JSON.stringify(b)}).then(async r=>{const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);return j});
const say=t=>$('msg').textContent=t||'';
const caps=()=>[...document.querySelectorAll('.caps input:checked')].map(i=>i.value);
const esc=t=>String(t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const pct=(sec,cls)=>cls==='done'?100:Math.min(95,Math.round(100*(1-Math.exp(-sec/35))));
const bar=(i,p,cls)=>{i.style.width=cls==='fail'?'100%':p+'%'};
const pendHtml=()=>pend?'<div class="pend"><b>'+esc(pend.name)+'</b> <small>новый навык · черновик</small><div class="bar"><i></i></div><div class="pl"><em class="pt"></em><em class="ptm"></em></div><button class="alt pgo" type="button">К черновику</button></div>':'';
const pendUp=()=>{$('tabS').textContent=pend?'Навыки •':'Навыки';const c=$('list').querySelector('.pend');if(!c||!pend)return;c.className='pend '+pend.cls;c.querySelector('.pt').textContent=pend.txt;c.querySelector('.ptm').textContent=pend.tm;bar(c.querySelector('.bar i'),pend.p,pend.cls);};
const refresh=()=>api('/api/teach/skills').then(j=>{$('list').innerHTML=pendHtml()+(j.skills.length?j.skills.map(s=>{const n=encodeURIComponent(s.name);return '<div><b>'+esc(s.name)+'</b> <small>'+esc((s.created||'').slice(0,10))+' · исп. '+(s.uses||0)+(s.caps&&s.caps.length?' · '+esc(s.caps.join(', ')):'')+'</small><br>'+esc(s.when||'')+'<br><span data-v="'+n+'">Показать</span><a href="/api/teach/skill?download=1&name='+n+'">Скачать .md</a></div>'}).join(''):pend?'':'пока нет');pendUp();
document.querySelectorAll('#list span[data-v]').forEach(e=>e.onclick=()=>api('/api/teach/skill?name='+e.dataset.v).then(j=>{$('view').hidden=false;$('view').textContent=j.text}).catch(x=>say(x.message)))}).catch(e=>$('list').textContent=e.message);
const tab=t=>{$('progw').hidden=t==='S';$('pT').hidden=t!=='T';$('pS').hidden=t!=='S';$('tabT').className=t==='T'?'':'alt';$('tabS').className=t==='S'?'':'alt'};
$('tabT').onclick=()=>tab('T');$('tabS').onclick=()=>{tab('S');refresh()};
$('sync').onclick=()=>{say('Копирую на Drive…');api('/api/teach/sync',{}).then(j=>say('Drive: '+j.results.map(r=>r.name+' — '+r.drive).join('; '))).catch(e=>say(e.message))};
function fill(d){$('draft').value=d;$('s1').hidden=true;$('s2').hidden=false;if(!$('name').value)$('name').value=$('goal').value.slice(0,40);if(!$('when').value)$('when').value=$('goal').value.slice(0,200)}
let busy=false;
async function draft(){if(busy)return;busy=true;say('');const P=$('prog'),T=$('ptxt'),M=$('ptime'),btns=[$('mk'),$('redo')];
const ac=new AbortController(),t0=Date.now(),ph=(txt,cls)=>{T.textContent=txt;P.className=cls||'';if(pend){pend.txt=txt;pend.cls=cls||'';pendUp()}};let last=Date.now(),sec=0,fin=false;
const fmt=s=>Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
const stage=s=>s<4?'Отправляю задачу модели…':s<25?'Модель пишет черновик…':s<60?'Модель всё ещё работает — это нормально, обычно 20–90 секунд…':'Дольше обычного, но модель отвечает. Жду (лимит 2 минуты)…';
pend={name:$('name').value||$('goal').value.slice(0,40)||'Новый навык',txt:'',cls:'',tm:'0:00',p:0};refresh();P.hidden=false;ph('Отправляю запрос на сервер…');M.textContent='0:00';btns.forEach(b=>b.disabled=true);
$('pcancel').onclick=()=>{ac.abort()};
const timer=setInterval(()=>{sec=Math.round((Date.now()-t0)/1000);const pp=pct(sec,fin?'done':'');M.textContent=(fin?'':'≈'+pp+'% · ')+fmt(sec);bar(P.querySelector('.bar i'),pp,P.className);if(pend){pend.tm=M.textContent;pend.p=pp;pendUp()}if(fin)return;
if(Date.now()-last>6000)ph('Нет сигнала от сервера '+Math.round((Date.now()-last)/1000)+' с — проверяю связь…','fail');else if(sec>=1)ph(stage(sec),'')},500);
try{const r=await fetch('/api/teach/draft',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({goal:$('goal').value,material:$('material').value,hint:$('hint').value,notes,stream:true}),signal:ac.signal});
if((r.headers.get('content-type')||'').includes('ndjson')){const rd=r.body.getReader(),dec=new TextDecoder();let buf='',res=null;
for(;;){const {done,value}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;let o;try{o=JSON.parse(line)}catch{continue}last=Date.now();if(o.t==='start')ph('Модель запущена, жду ответ…');else if(o.t==='done'||o.t==='error')res=o}}
if(!res)throw new Error('Соединение оборвалось до ответа модели. Нажми ещё раз.');
if(res.t==='error')throw new Error(res.error);fin=true;ph('Готово за '+res.sec+' с — черновик получен, открой и сохрани','done');fill(res.draft)}
else{const j=await r.json();if(!r.ok)throw new Error(j.error||'Ошибка '+r.status);fin=true;ph('Готово — черновик получен','done');fill(j.draft)}
}catch(e){fin=true;ph(e.name==='AbortError'?'Отменено вами. Черновик не создан.':'Ошибка: '+e.message,'fail');if(e.name==='AbortError'){pend=null;refresh()}}
finally{clearInterval(timer);const ok=P.className==='done';M.textContent=(ok?'100% · ':'')+fmt(Math.round((Date.now()-t0)/1000));bar(P.querySelector('.bar i'),ok?100:0,P.className);if(pend){pend.tm=M.textContent;pend.p=ok?100:pend.p;pendUp()};btns.forEach(b=>b.disabled=false);busy=false;if(P.className==='done')setTimeout(()=>{if(P.className==='done')P.hidden=true},2500)}}
$('mk').onclick=()=>{notes=[];draft()};
$('redo').onclick=()=>{if($('note').value.trim())notes.push($('note').value.trim());$('note').value='';draft()};
$('back').onclick=()=>{$('s2').hidden=true;$('s1').hidden=false};
$('save').onclick=async()=>{try{const j=await api('/api/teach/save',{name:$('name').value,when:$('when').value,goal:$('goal').value,body:$('draft').value,caps:caps()});pend=null;say('Навык «'+j.name+'» '+(j.updated?'обновлён':'сохранён')+' на сервере'+({ok:', копия на Google Drive сделана',off:' (Google Drive не подключён)',error:', но копия на Drive не удалась: '+(j.error||'')}[j.drive]||'')+'.');refresh()}catch(e){say(e.message)}};
refresh();

$('list').addEventListener('click',e=>{if(e.target.closest('.pgo')){tab('T');window.scrollTo(0,0);const d=$('draft');if(d&&!$('s2').hidden)d.focus({preventScroll:true})}});
