// Pure protocol helpers. No cookie reads, storage, bridge key or network side effects.
export const COOKIE_NAMES=new Set(['sessionid','csrftoken','ds_user_id','mid','ig_did','rur','ig_nrcb','shbid','shbts']);
export const MAX_PAYLOAD=256*1024;
const encoder=new TextEncoder();
export const b64=bytes=>{let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s);};
export const unb64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
export function igSite(value){try{const u=new URL(value);return u.protocol==='https:'&&(u.hostname==='instagram.com'||u.hostname.endsWith('.instagram.com'))&&!u.username&&!u.password&&!u.port;}catch{return false;}}
export function descriptorContext(d){
 if(!d||d.version!==1||d.targetAccount!=='brazilpassport.emirates'||d.profile!=='isolated-ig'||!/^[a-f0-9]{32}$/.test(d.requestId||'')||!/^[a-f0-9]{64}$/.test(d.nonce||'')||!Number.isSafeInteger(d.expires)||d.expires<=Date.now()||d.expires>Date.now()+600000)throw Error('Invalid/expired handoff');
 return JSON.stringify({version:1,requestId:d.requestId,nonce:d.nonce,expires:d.expires,profile:d.profile,targetAccount:d.targetAccount});
}
export function validateCookies(cookies,now=Date.now()/1000){
 if(!Array.isArray(cookies)||cookies.length<1||cookies.length>128)throw Error('Invalid cookie count');
 const seen=new Set();const result=cookies.map(c=>{
  const domain=c.domain?.replace(/^\./,'');
  if(!domain||!(domain==='instagram.com'||domain.endsWith('.instagram.com'))||!COOKIE_NAMES.has(c.name)||typeof c.value!=='string'||c.value.length>16384||typeof c.path!=='string'||!c.path.startsWith('/')||/[\r\n]/.test(c.path)||typeof c.hostOnly!=='boolean'||typeof c.httpOnly!=='boolean'||typeof c.secure!=='boolean'||typeof c.session!=='boolean'||!['strict','lax','no_restriction','unspecified'].includes(c.sameSite))throw Error('Cookie scope/attributes rejected');
  if(c.domain!==domain&&c.domain!=='.'+domain)throw Error('Invalid domain');
  if(!c.session&&(!Number.isFinite(c.expirationDate)||c.expirationDate<=now))throw Error('Expired/invalid persistent cookie');
  if(c.partitionKey&&(!igSite(c.partitionKey.topLevelSite)||typeof c.partitionKey.hasCrossSiteAncestor!=='boolean'))throw Error('Unsupported/non-IG partition');
  const item={name:c.name,value:c.value,domain:c.domain,path:c.path,hostOnly:c.hostOnly,httpOnly:c.httpOnly,secure:c.secure,session:c.session,sameSite:c.sameSite};
  if(!c.session)item.expirationDate=c.expirationDate;
  if(c.partitionKey)item.partitionKey={topLevelSite:c.partitionKey.topLevelSite,hasCrossSiteAncestor:c.partitionKey.hasCrossSiteAncestor};
  const key=JSON.stringify([item.name,item.domain,item.path,item.partitionKey||null]);if(seen.has(key))throw Error('Duplicate cookie');seen.add(key);return item;
 });
 if(!result.some(c=>c.name==='sessionid'&&c.value&&!c.partitionKey)||!result.some(c=>c.name==='csrftoken'&&c.value&&!c.partitionKey))throw Error('Required session/CSRF cookie missing');
 if(encoder.encode(JSON.stringify(result)).length>MAX_PAYLOAD)throw Error('Cookie payload too large');return result;
}
export function cookieParams(cookies){return validateCookies(cookies).map(c=>{
 const p={name:c.name,value:c.value,url:`${c.secure?'https':'http'}://${c.domain.replace(/^\./,'')}${c.path}`,path:c.path,httpOnly:c.httpOnly,secure:c.secure};
 if(!c.hostOnly)p.domain=c.domain;
 if(!c.session)p.expires=c.expirationDate;
 const sites={strict:'Strict',lax:'Lax',no_restriction:'None'};if(sites[c.sameSite])p.sameSite=sites[c.sameSite];
 if(c.partitionKey)p.partitionKey=c.partitionKey;return p;
});}
async function aesKey(privateKey,publicKey,d){
 const shared=await crypto.subtle.deriveBits({name:'ECDH',public:publicKey},privateKey,256);
 const material=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveKey']);
 new Uint8Array(shared).fill(0);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:encoder.encode(d.nonce),info:encoder.encode(descriptorContext(d))},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function encryptCookies(d,cookies){
 const aad=encoder.encode(descriptorContext(d));const normalized=validateCookies(cookies);
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
 const remote=await crypto.subtle.importKey('raw',unb64(d.publicKey),{name:'ECDH',namedCurve:'P-256'},false,[]);
 const key=await aesKey(pair.privateKey,remote,d),iv=crypto.getRandomValues(new Uint8Array(12)),plain=encoder.encode(JSON.stringify(normalized));
 try{const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,plain);
  return {version:1,requestId:d.requestId,clientKey:b64(new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey))),iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))};
 }finally{plain.fill(0);for(const c of normalized)c.value='';}
}
export async function decryptCookies(d,privateKey,envelope){
 const aad=encoder.encode(descriptorContext(d));
 if(envelope?.version!==1||envelope.requestId!==d.requestId||typeof envelope.ciphertext!=='string'||envelope.ciphertext.length>MAX_PAYLOAD*2)throw Error('Envelope rejected');
 const iv=unb64(envelope.iv);if(iv.length!==12)throw Error('Invalid nonce');
 const pub=await crypto.subtle.importKey('raw',unb64(envelope.clientKey),{name:'ECDH',namedCurve:'P-256'},false,[]);
 const key=await aesKey(privateKey,pub,d);const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad},key,unb64(envelope.ciphertext));
 try{return validateCookies(JSON.parse(new TextDecoder().decode(plain)));}finally{new Uint8Array(plain).fill(0);}
}
