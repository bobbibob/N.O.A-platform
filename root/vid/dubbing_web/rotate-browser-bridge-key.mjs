// Run on VPS via an authorized local shell only. Never print the key or expose config via HTTP.
import {randomBytes} from 'node:crypto';
import {mkdir,open,rename,chmod,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {publicOrigin} from './netconfig.mjs';
export async function rotateBridgeKey({directory='/root/.config/noa',base=publicOrigin()}={}) {
  if(!base)throw new Error('Адрес сети не задан (origin/DUBBING_PUBLIC_URL): адрес центра подставлять нельзя');
  // Решение владельца 14.10.2026: ключ моста ПОСТОЯНЕН, не менять, чтобы на Mac ничего не переустанавливать.
  // Пока существует файл-замок browser-bridge-key.PINNED — ротация запрещена. Снять замок может только владелец.
  try{await lstat(path.join(directory,'browser-bridge-key.PINNED'));throw new Error('Ключ моста закреплён (PINNED) решением владельца 14.10.2026 — ротация запрещена. Снять замок может только владелец, удалив browser-bridge-key.PINNED.');}
  catch(e){if(e&&e.code!=='ENOENT')throw e;}
  const u=new URL(base);if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Error('HTTPS origin required');
  await mkdir(directory,{recursive:true,mode:0o700});
  if((await lstat(directory)).isSymbolicLink())throw new Error('Symlink directory rejected');
  const privateDir=path.join(directory,'browser-bridge-private');await mkdir(privateDir,{recursive:true,mode:0o700});
  if((await lstat(privateDir)).isSymbolicLink())throw new Error('Symlink private directory rejected');
  await chmod(privateDir,0o700);
  const key=randomBytes(32).toString('hex');
  async function atomic(file,value) {
    const tmp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
    const fd=await open(tmp,'wx',0o600);try{await fd.writeFile(value);await fd.sync();}finally{await fd.close();}
    await rename(tmp,file);await chmod(file,0o600);
    const dir=await open(path.dirname(file),'r');try{await dir.sync();}finally{await dir.close();}
  }
  // Secret export outside web/public; if the subsequent rotation fails, this export is not active.
  const config=path.join(privateDir,'config.json');
  await atomic(config,JSON.stringify({base:u.origin,key})+'\n');
  await atomic(path.join(directory,'browser-bridge-key'),key+'\n');
  return {rotated:true,configFile:config,delivery:'Authenticated SSH/SCP only; not HTTP/chat'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{console.log(JSON.stringify(await rotateBridgeKey()));}catch{console.error('Key rotation failed; inspect protected files locally, never print their content.');process.exitCode=1;}
}
