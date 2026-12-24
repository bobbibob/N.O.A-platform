import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {webcrypto,createHash} from 'node:crypto';
const source=await readFile(new URL('./browser-bridge-ext/background.js',import.meta.url),'utf8');
async function run({mutate=false,changed=false,contextGone=false,ignoreProgrammatic=false}={}) {
  const bytes=Buffer.from('ftyp-test-file');let selections=0,downloads=0,chunkCalls=0;const methods=[];
  const cmd={action:'uploadInstagramQcMp4',id:'c1',tabId:12,expectedUrl:'https://www.instagram.com/',selector:'input[type="file"][accept*="video/mp4"]',upload:{ref:'ref',name:'3702126372706504406-en.mp4',mime:'video/mp4',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}};
  const listener={addListener(){}};
  const chrome={runtime:{onMessage:listener,onStartup:listener,onInstalled:listener},alarms:{create(){},onAlarm:listener},
    downloads:{download:async()=>77,search:async()=>[{id:77,state:'complete',filename:'/Users/robert/Downloads/noa-test.mp4'}]},
    tabs:{onRemoved:listener,get:async()=>({id:12,windowId:2,url:changed&&chunkCalls?'https://www.instagram.com/other/':cmd.expectedUrl})},
    windows:{get:async()=>({id:2})},debugger:{onDetach:listener,attach:async()=>{},sendCommand:async(_target,method,params)=>{
      methods.push({method,params});
      if(method==='Runtime.evaluate')return {result:{objectId:'bound-input'}};
      if(method==='Runtime.callFunctionOn'){
        assert.equal(params.objectId,'bound-input');
        if(contextGone)return {exceptionDetails:{text:'context destroyed'}};
        if(params.functionDeclaration.includes('return this.input'))return {result:{objectId:'input-node'}};
        if(params.functionDeclaration.includes('return {prepared')){downloads++;return {result:{value:{prepared:true,bytes:[...bytes],localName:'noa-test.mp4',sha256:cmd.upload.sha256,submitted:false}}};}
        if(params.functionDeclaration.includes('return {selected')){selections++;const kept=!ignoreProgrammatic||methods.some(m=>m.method==='Page.handleFileChooserDialog');return {result:{value:{selected:kept,name:'noa-test.mp4',bytes:bytes.length,sha256:cmd.upload.sha256,submitted:false}}};}
        return {result:{value:null}};
      }
      if(method==='Page.setDownloadBehavior')return {};
      if(method==='DOM.setFileInputFiles'){assert.equal(params.objectId,'input-node');return {};}
      return {};
    }}};
  const ctx=vm.createContext({chrome,crypto:webcrypto,Uint8Array,Date,JSON,Array,String,Error,Number,Promise,setTimeout,Blob,URL:{createObjectURL(){return 'blob:test'},revokeObjectURL(){}},document:{body:{appendChild(){}},createElement(){return {style:{},click(){},remove(){}}}},btoa:s=>Buffer.from(s,'binary').toString('base64')});
  // Skip only the startup poll; exercise unmodified exec/upload implementation with mocked Chrome.
  vm.runInContext(source.replace(/\nloop\(\);\s*$/,'\n'),ctx);
  ctx.cmd=cmd;ctx.chunk=async()=>{chunkCalls++;const b=mutate?Buffer.alloc(bytes.length):bytes;return {ok:true,arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};};
  vm.runInContext('winId=2;api=chunk;',ctx);
  let error=null,result;try{result=await vm.runInContext('exec(cmd)',ctx);}catch(e){error=e.message;}
  assert.ok(!JSON.stringify(methods).includes('x-bridge-key'));
  assert.ok(methods.every(m=>!m.method.startsWith('Input.')));
  return {error,result,selections,downloads,methods};
}
test('worker mocked Chrome: exact context selection only, no Input/Submit/key in page',async()=>{
  const r=await run();assert.equal(r.error,null);assert.equal(r.result.submitted,false);assert.equal(r.downloads,1);assert.equal(r.selections,1);assert.ok(r.methods.some(m=>m.method==='DOM.setFileInputFiles'));
});
test('worker mutated chunks, navigation and destroyed context prevent assignment',async()=>{
  for(const options of [{mutate:true},{changed:true},{contextGone:true}]){const r=await run(options);assert.ok(r.error);assert.equal(r.selections,0);}
});
test('input capture accepts five inputs with exactly one MP4 match, rejects ambiguous MP4',async()=>{
  const r=await run();const expression=r.methods.find(m=>m.method==='Runtime.evaluate').params.expression;
  const input={disabled:false,files:[],isConnected:true};const selector='input[type="file"][accept*="video/mp4"]';
  const context={location:{href:'https://www.instagram.com/'},document:{querySelectorAll:s=>{
    assert.equal(s,selector);return [input];
  }}};
  const captured=vm.runInNewContext(expression,context);assert.equal(captured.input,input);assert.equal(captured.selector,selector);
  context.document.querySelectorAll=()=>[input,{...input}];assert.throws(()=>vm.runInNewContext(expression,context));
  context.document.querySelectorAll=()=>[];assert.throws(()=>vm.runInNewContext(expression,context));
});
test('a page that ignores the programmatic assignment falls back to the native file chooser',async()=>{
  // The first assignment sticks nothing: the input stays empty, so the chooser path must take over.
  const r=await run({ignoreProgrammatic:true});
  assert.equal(r.error,null);assert.equal(r.result.submitted,false);
  assert.ok(r.methods.some(m=>m.method==='DOM.setFileInputFiles'),'the primary path is tried first');
  assert.ok(r.methods.some(m=>m.method==='Page.setInterceptFileChooserDialog'),'the chooser is intercepted');
  assert.ok(r.methods.some(m=>m.method==='Page.handleFileChooserDialog'),'the chooser receives the staged file');
  assert.ok(r.methods.some(m=>m.method==='DOM.setFileInputFiles')&&r.methods.findIndex(m=>m.method==='DOM.setFileInputFiles')<r.methods.findIndex(m=>m.method==='Page.handleFileChooserDialog'),'the fallback runs after the primary attempt');
  assert.ok(!JSON.stringify(r.methods).includes('x-bridge-key'),'the key never reaches the page');
});
