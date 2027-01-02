import {igSite,COOKIE_NAMES,encryptCookies,descriptorContext} from './session-transfer.mjs';
const button=document.getElementById('transfer'),status=document.getElementById('transfer-status');
let sourceTab=null;button.disabled=true;
chrome.tabs.query({active:true,currentWindow:true}).then(([tab])=>{
 if(tab&&!tab.incognito&&igSite(tab.url)&&new URL(tab.url).hostname==='www.instagram.com'&&new URL(tab.url).pathname==='/brazilpassport.emirates/'){
  sourceTab=tab;button.disabled=false;
 }else status.textContent='Откройте авторизованную IG вкладку brazilpassport.emirates, затем снова popup.';
});
button.onclick=async()=>{
 // Called only from this explicit user-gesture button, never from bridge commands.
 const file=document.getElementById('handoff').files[0];
 if(!file||file.size>4096){status.textContent='Выберите локальный SSH handoff descriptor';return;}
 const tab=sourceTab;
 if(!tab||tab.incognito||!igSite(tab.url)||new URL(tab.url).hostname!=='www.instagram.com'||new URL(tab.url).pathname!=='/brazilpassport.emirates/'){
  status.textContent='Откройте свою авторизованную вкладку https://www.instagram.com/brazilpassport.emirates/';return;
 }
 // Permission request before file awaits to preserve user gesture; no reads on denial.
 const granted=await chrome.permissions.request({permissions:['cookies']});
 if(!granted){status.textContent='Доступ cookies не разрешён, передачи нет';return;}
 button.disabled=true;let cookies=[];
 try{
  const d=JSON.parse(await file.text());
  if(!/^[a-f0-9]{64}$/.test(d.capability||''))throw Error('Descriptor rejected');
  descriptorContext(d); // Reject expiry/wrong destination before any cookie API read.
  const stores=await chrome.cookies.getAllCookieStores();const matches=stores.filter(s=>s.tabIds.includes(tab.id));if(matches.length!==1)throw Error('Cookie store ambiguous');
  const still=await chrome.tabs.get(tab.id);if(still.url!==tab.url||still.incognito)throw Error('Source tab changed');
  const storeId=matches[0].id;
  if(typeof chrome.cookies.getPartitionKey!=='function')throw Error('Chrome partition API unsupported');
  const frame=await chrome.cookies.getPartitionKey({tabId:tab.id,frameId:0});
  if(frame.partitionKey?.topLevelSite&&!igSite(frame.partitionKey.topLevelSite))throw Error('Non-IG source partition');
  // Read auth allowlist names only; never enumerate unrelated cookie names/sites.
  const seen=new Map();for(const name of COOKIE_NAMES){
   const regular=await chrome.cookies.getAll({domain:'instagram.com',storeId,name});
   const partitioned=await chrome.cookies.getAll({domain:'instagram.com',storeId,name,partitionKey:{}});
   for(const c of [...regular,...partitioned]){
    const key=JSON.stringify([c.name,c.domain,c.path,c.partitionKey||null]);seen.set(key,c);
   }
  }
  cookies=[...seen.values()];
  const envelope=await encryptCookies(d,cookies);
  const response=await fetch('http://127.0.0.1:6092/import',{method:'POST',headers:{'Content-Type':'application/json','x-handoff-capability':d.capability},body:JSON.stringify(envelope),redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error('Transfer refused');
  const result=await response.json();if(result.imported!==true)throw Error('Import incomplete');
  status.textContent='Импорт выполнен. Вход ещё не подтверждён: ревизор проверит VPS; при checkpoint подтвердите устройство. Публикации нет.';
 }catch{status.textContent='Передача не подтверждена/отклонена. Не отправляйте cookies в чат; нужен новый одноразовый handoff.';}
 finally{for(const c of cookies)c.value='';document.getElementById('handoff').value='';await chrome.permissions.remove({permissions:['cookies']}).catch(()=>{});button.disabled=false;}
};
