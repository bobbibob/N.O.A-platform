import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,readFile,stat,rm,symlink,mkdir} from 'node:fs/promises';
import {rotateBridgeKey} from './rotate-browser-bridge-key.mjs';
test('rotation changes key, writes matching private config and never returns secret',async()=>{
 const directory=await mkdtemp('/tmp/opencode/bridge-key-test-');
 try{
  const a=await rotateBridgeKey({directory});const key1=(await readFile(directory+'/browser-bridge-key','utf8')).trim();
  const b=await rotateBridgeKey({directory});const key2=(await readFile(directory+'/browser-bridge-key','utf8')).trim();assert.notEqual(key1,key2);assert.equal(key2.length,64);
  assert.equal(JSON.parse(await readFile(b.configFile,'utf8')).key,key2);assert.ok(!JSON.stringify([a,b]).includes(key1));assert.ok(!JSON.stringify(b).includes(key2));
  for(const p of [b.configFile,directory+'/browser-bridge-key'])assert.equal((await stat(p)).mode&0o777,0o600);
  assert.equal((await stat(directory+'/browser-bridge-private')).mode&0o777,0o700);
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('no non-HTTPS credential URL or symlink private export',async()=>{
 const directory=await mkdtemp('/tmp/opencode/bridge-key-test-');
 try{await assert.rejects(rotateBridgeKey({directory,base:'http://example.test'}));await mkdir(directory+'/other');await symlink(directory+'/other',directory+'/browser-bridge-private');await assert.rejects(rotateBridgeKey({directory}));}
 finally{await rm(directory,{recursive:true,force:true});}
});
