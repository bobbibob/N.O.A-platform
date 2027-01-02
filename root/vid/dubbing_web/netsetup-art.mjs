// Welcome pictures for the first-run page: generated in the background while Start is being filled in, shown as an intro after "Готово".
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const clean=(v,n)=>String(v||'').replace(/[\u0000-\u001f\u007f"<>`]+/g,' ').replace(/\s+/g,' ').trim().slice(0,n);
export function createArt({dir,url='http://127.0.0.1:3082/gen',maxRuns=1000000}){
 const root=path.join(dir,'welcome'),stateFile=path.join(root,'state.json');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 let st={state:'idle',key:'',runs:0,count:0,seen:false,error:''},running=false;
 try{st={...st,...JSON.parse(fs.readFileSync(stateFile,'utf8'))};if(st.state==='running')st.state='idle';}catch{}
 const save=()=>{try{fs.writeFileSync(stateFile,JSON.stringify(st),{mode:0o600})}catch{}};
 const prompts=p=>[
  ['square',`Эмблема-образ команды ИИ-помощников сети «${p.networkName}» для задач: ${p.purpose}. Стильная реалистичная композиция: главные предметы и инструменты именно этой сферы, объединённые светящейся сетью связей между узлами, в центре главный помощник «${p.mainName}» как символ. Насыщенные цвета, глубина. Строго без текста, букв и цифр`],
  ['landscape',`Широкая реалистичная сцена рабочего дня в сфере «${p.purpose}»: люди и узнаваемые для этой сферы места и вещи, поверх них тонкая светящаяся сеть линий и узлов как образ сети агентов «${p.networkName}». Естественные цвета, детализация, профессиональная фотография. Строго без текста и букв`],
  ['portrait',`Реалистичный портрет дружелюбного ИИ-помощника по имени ${p.mainName}, главного в сети «${p.networkName}», специалиста по теме «${p.purpose}»: приветливый взгляд, нормальные пропорции лица и рук, одежда и предметы вокруг соответствуют теме, за спиной мягко светящаяся сеть связей. Строго без текста и букв`]]
 async function job(p,key){
  running=true;st={...st,state:'running',key,count:0,error:''};save();
  for(const f of fs.readdirSync(root))if(/^\d\.(png|jpg)$/.test(f))fs.rmSync(path.join(root,f));
  let i=0;
  try{for(const [size,prompt] of prompts(p)){
   const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt,size}),signal:AbortSignal.timeout(150000)});
   if(!r.ok){let m='';try{m=(await r.json()).error}catch{}throw new Error(m||'код '+r.status)}
   const buf=Buffer.from(await r.arrayBuffer());fs.writeFileSync(path.join(root,(++i)+(buf[0]===0x89?'.png':'.jpg')),buf,{mode:0o600});st.count=i;save();
  }st.state='done';}catch(e){st.state=i?'done':'failed';st.error=String(e.message||e).slice(0,200);}
  running=false;save();
 }
 return {
  start(profile){const p={networkName:clean(profile.networkName,45),mainName:clean(profile.mainName,40),purpose:clean(profile.purpose,200)};
   if(!p.networkName||!p.mainName||!p.purpose||running||st.runs>=maxRuns)return;
   const key=crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex').slice(0,16);if(key===st.key&&st.state!=='failed')return;
   st.runs++;job(p,key);},
  status(){return {state:st.state,count:st.count,seen:st.seen,error:st.state==='failed'?st.error:''};},
  markSeen(){st.seen=true;save();},
  file(n){n=Number(n);if(!(n>=1&&n<=3))return null;for(const e of ['png','jpg']){const f=path.join(root,n+'.'+e);if(fs.existsSync(f))return {data:fs.readFileSync(f),type:e==='png'?'image/png':'image/jpeg'}}return null;}
 };
}
