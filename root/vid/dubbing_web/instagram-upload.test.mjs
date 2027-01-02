import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createInstagramUploads,uploadCommand} from './instagram-upload.mjs';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {createBridge} from './browser-bridge.mjs';
const reelId='3702126372706504406';
const input={action:'uploadInstagramQcMp4',reelId,tabId:12,expectedUrl:'https://www.instagram.com/',selector:'input[type="file"][accept*="video/mp4"]'};
const cmd={...input,id:'test1'};
async function fixture(fn){
  const root=await mkdtemp('/tmp/opencode/ig-prod-test-');await mkdir(`${root}/${reelId}`);
  const file=`${root}/${reelId}/en.mp4`,bytes=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(1024)]);
  await writeFile(file,bytes);let proof={reelId,path:file,qc:'PASS',status:'PASS',targetAccount:'brazilpassport.emirates',language:'en',publicationAllowed:true,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  let time=100;const store=createInstagramUploads({root,lookupQc:async()=>proof,clock:()=>time,ttl:5000});
  try{await fn({store,bytes,file,setProof:p=>proof={...proof,...p},expire:()=>time+=6000});}finally{await rm(root,{recursive:true,force:true});}
}
test('strict scope no arbitrary path/pass/submit or fallback tab',()=>{
  assert.ok(uploadCommand(input));
  for(const extra of [{path:'/etc/passwd'},{qc:'PASS'},{submit:false},{tabId:null},{expectedUrl:'https://evil.test'},{reelId:'../x'},{selector:'input[type="file"]'}])assert.equal(uploadCommand({...input,...extra}),null);
});
test('per-file QC mandatory, hash/bytes/type/symlink enforced',()=>fixture(async({store,setProof,file})=>{
  setProof({qc:'FAIL'});await assert.rejects(store.prepare(cmd));setProof({qc:'PASS',sha256:'0'.repeat(64)});await assert.rejects(store.prepare(cmd));
  await rm(file);await symlink('/etc/hosts',file);await assert.rejects(store.prepare(cmd));
}));
test('exact binding sequential bounded single-use chunks, concurrent admission rejected',()=>fixture(async({store,bytes})=>{
  const [a,b]=await Promise.allSettled([store.prepare(cmd),store.prepare(cmd)]);assert.equal(a.status,'fulfilled');assert.equal(b.status,'rejected');const u=a.value;
  await assert.rejects(store.chunk(u.ref,{...cmd,tabId:13},0));
  assert.deepEqual(await store.chunk(u.ref,cmd,0),bytes);
  await assert.rejects(store.chunk(u.ref,cmd,0));await store.revoke(u.ref);await assert.rejects(store.chunk(u.ref,cmd,0));
}));
test('TTL expires; mutated file fails closed',()=>fixture(async({store,expire,file,bytes})=>{
  let u=await store.prepare(cmd);expire();await assert.rejects(store.chunk(u.ref,cmd,0));
  u=await store.prepare(cmd);await writeFile(file,Buffer.concat([bytes,Buffer.from('x')]));await assert.rejects(store.chunk(u.ref,cmd,0));await store.revoke(u.ref);
}));
test('TEST_WITH_FLAGS and wrong/unverified target account never admitted as PASS',()=>fixture(async({store,setProof})=>{
 setProof({status:'TEST_WITH_FLAGS'});await assert.rejects(store.prepare(cmd));
 setProof({status:'PASS',targetAccount:'another.account'});await assert.rejects(store.prepare(cmd));
 setProof({targetAccount:undefined});await assert.rejects(store.prepare(cmd));
}));
test('HTTP upload chunks require existing key and pending command/ref; result revokes ticket',async()=>{
  const dir=await mkdtemp('/tmp/opencode/ig-bridge-test-');let revoked=false;
  const uploads={prepare:async()=>({ref:'test-ref',bytes:3,name:'en.mp4',sha256:'a'.repeat(64),mime:'video/mp4'}),
    chunk:async(ref,b,offset)=>{assert.equal(ref,'test-ref');assert.equal(b.tabId,12);assert.equal(offset,0);return Buffer.from('mp4');},revoke:async()=>{revoked=true;}};
  const bridge=createBridge(dir,{uploads});await bridge.ready;
  const send=(res,s,d)=>{res.writeHead(s,{'Content-Type':'application/json'});res.end(JSON.stringify(d));};
  const srv=http.createServer((req,res)=>bridge.handle(req,res,new URL(req.url,'http://x').pathname,send,[],null));
  await new Promise(r=>srv.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${srv.address().port}/api/browser-bridge/`;
  const key=(await readFile(bridge.apiKeyFile,'utf8')).trim(),H={'x-bridge-key':key,'x-bridge-upload-version':'1'};
  const post=(p,b,h=H)=>fetch(base+p,{method:'POST',headers:h,body:JSON.stringify(b)});
  try {
    const poll=fetch(base+'poll',{headers:H});
    // Wait for actual request handling, not a sleep/poll loop.
    await new Promise(resolve=>srv.once('request',resolve));
    const command=post('command',input);const {cmd:queued}=await (await poll).json();assert.equal(queued.upload.ref,'test-ref');
    const chunk={ref:'test-ref',id:queued.id,tabId:12,expectedUrl:input.expectedUrl,offset:0};
    assert.equal((await post('upload-chunk',chunk,{})).status,401);
    assert.equal((await post('upload-chunk',{...chunk,ref:'wrong'})).status,404);
    assert.equal(await (await post('upload-chunk',chunk)).text(),'mp4');
    await post('result',{id:queued.id,ok:true,data:{selected:true,submitted:false}});
    assert.equal((await command).status,200);assert.equal(revoked,true);
    assert.equal((await post('upload-chunk',chunk)).status,404);
  } finally {await new Promise(r=>srv.close(r));await rm(dir,{recursive:true,force:true});}
});
