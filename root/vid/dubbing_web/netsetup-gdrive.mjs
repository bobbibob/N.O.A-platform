import fs from 'node:fs';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
// Google Диск новой сети: rclone-конфиг только внутри каталога сети (secrets/rclone.conf), remote `gdrive:`.
export function createGdrive({dir}){
 const conf=path.join(dir,'secrets','rclone.conf');
 const rc=(args,timeout=25000)=>run('rclone',['--config',conf,...args],{timeout,env:{...process.env,RCLONE_CONFIG_PASS:''}});
 const parse=raw=>{let t=String(raw||'').trim();const m=t.match(/\{[\s\S]*\}/);if(m)t=m[0];let o;try{o=JSON.parse(t)}catch{throw Object.assign(new Error('Вставьте токен целиком — JSON, который показал rclone authorize'),{status:400})}
  if(!o||typeof o.access_token!=='string'||!o.access_token||typeof o.refresh_token!=='string')throw Object.assign(new Error('В токене нет access_token / refresh_token'),{status:400});return JSON.stringify(o)};
 let auth=null;
 const stopAuth=()=>{if(auth){clearTimeout(auth.timer);try{auth.child.kill()}catch{}auth=null}};
 return {
  // Вход через Google: rclone authorize слушает 127.0.0.1:53682; отдаём пользователю ссылку Google.
  async start(){stopAuth();
   const child=spawn('rclone',['authorize','drive','--auth-no-open-browser','--config','/dev/null'],{stdio:['ignore','pipe','pipe']});
   const a=auth={child,out:'',err:'',timer:setTimeout(stopAuth,10*60*1000)};
   child.stdout.on('data',d=>{a.out+=d;if(a.out.length>20000)a.out=a.out.slice(-20000)});child.stderr.on('data',d=>{a.err+=d;if(a.err.length>20000)a.err=a.err.slice(-20000)});
   a.done=new Promise(r=>child.on('close',r));child.on('error',()=>{});
   let local;for(let i=0;i<50&&!local;i++){const m=a.err.match(/http:\/\/127\.0\.0\.1:53682\/auth\?state=[\w-]+/);if(m)local=m[0];else await new Promise(r=>setTimeout(r,100))}
   if(!local){stopAuth();throw Object.assign(new Error('Не удалось начать вход через Google (rclone недоступен или порт занят)'),{status:502})}
   const r=await fetch(local,{redirect:'manual',signal:AbortSignal.timeout(5000)});const loc=r.headers.get('location')||'';
   let u;try{u=new URL(loc)}catch{}
   if(!u||u.protocol!=='https:'||u.hostname!=='accounts.google.com'){stopAuth();throw Object.assign(new Error('Google вернул неожиданную ссылку'),{status:502})}
   return {url:u.href}},
  async finish(cb){const a=auth;if(!a)throw Object.assign(new Error('Сначала нажмите «Подключить через Google»'),{status:409});
   let t;try{t=new URL(String(cb||'').trim())}catch{throw Object.assign(new Error('Вставьте адрес целиком, как он показан в браузере'),{status:400})}
   if(t.protocol!=='http:'||!['127.0.0.1','localhost'].includes(t.hostname)||t.port!=='53682'||!t.searchParams.get('state')||!(t.searchParams.get('code')||t.searchParams.get('error')))throw Object.assign(new Error('Это не тот адрес: он должен начинаться с http://127.0.0.1:53682/?state=…'),{status:400});
   try{await fetch('http://127.0.0.1:53682/'+t.search,{redirect:'manual',signal:AbortSignal.timeout(8000)})}catch{stopAuth();throw Object.assign(new Error('Время входа вышло — начните заново'),{status:410})}
   await Promise.race([a.done,new Promise(r=>setTimeout(r,15000))]);
   const m=a.out.match(/\{[\s\S]*\}/);stopAuth();
   if(!m)throw Object.assign(new Error('Google не выдал доступ — начните заново'),{status:400});
   return this.connect(m[0])},
  async status(){if(!fs.existsSync(conf))return {connected:false};
   try{await rc(['lsd','gdrive:','--max-depth','1']);return {connected:true}}catch(e){return {connected:false,error:e.code==='ENOENT'?'rclone не установлен':'Токен не работает — подключите заново'}}},
  async connect(raw){const token=parse(raw);
   fs.mkdirSync(path.dirname(conf),{recursive:true,mode:0o700});
   const tmp=conf+'.new';fs.writeFileSync(tmp,`[gdrive]\ntype = drive\nscope = drive\ntoken = ${token}\n`,{mode:0o600});
   const old=fs.existsSync(conf)?fs.readFileSync(conf):null;fs.renameSync(tmp,conf);
   const s=await this.status();
   if(!s.connected){if(old)fs.writeFileSync(conf,old,{mode:0o600});else fs.rmSync(conf,{force:true});throw Object.assign(new Error(s.error||'Google не принял токен'),{status:400})}
   return s},
  disconnect(){stopAuth();fs.rmSync(conf,{force:true});return {connected:false}},
 };
}
