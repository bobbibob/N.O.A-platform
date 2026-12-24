// Fail-closed per-file admission; coordinator owns QC evidence, not the upload caller.
import { constants } from 'node:fs';
import { open, lstat, realpath, readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
export const UPLOAD_ROOT = '/opt/noa/social_media/brazil_pasport/library';
export const QC_REGISTRY = '/opt/noa/social_media/brazil_pasport/upload-qc-pass.json';
export const UPLOAD_SELECTOR = 'input[type="file"][accept*="video/mp4"]';
export const CHUNK_BYTES = 1024 * 1024, MAX_BYTES = 256 * 1024 * 1024;
export function uploadCommand(b) {
  if (!b || Object.keys(b).some(k => !['action','reelId','tabId','expectedUrl','selector'].includes(k))) return null;
  try {
    const u = new URL(b.expectedUrl);
    if (b.action !== 'uploadInstagramQcMp4' || !/^\d{15,25}(?:_\d{15,25})?$/.test(b.reelId || '') || !Number.isSafeInteger(b.tabId) || b.tabId <= 0 ||
        u.protocol !== 'https:' || u.hostname !== 'www.instagram.com' || u.port || u.username || u.password || b.selector !== UPLOAD_SELECTOR) return null;
    return { action:b.action, reelId:b.reelId,tabId:b.tabId,expectedUrl:b.expectedUrl,selector:b.selector };
  } catch { return null; }
}
export function createInstagramUploads({root=UPLOAD_ROOT, lookupQc=async id => {
  const registry=JSON.parse(await readFile(QC_REGISTRY,'utf8'));
  return registry.files?.[id];
}, clock=Date.now, ttl=180000}={}) {
  const tickets=new Map();
  let preparing=false;
  async function revoke(ref) {
    const t=tickets.get(ref); if (!t) return;
    tickets.delete(ref);clearTimeout(t.timer);await t.fd.close().catch(()=>{});
  }
  async function prepare(cmd) {
    if(preparing || tickets.size)throw new Error('Another upload is active');
    preparing=true;
    try{return await prepareFile(cmd);}finally{preparing=false;}
  }
  async function prepareFile(cmd) {
    const {id,...input}=cmd;
    if (!uploadCommand(input) || typeof id !== 'string') throw new Error('Invalid upload command');
    if (tickets.size) throw new Error('Another upload is active');
    const proof=await lookupQc(cmd.reelId);
    const file=path.join(root,cmd.reelId,'en.mp4');
    if (!proof || proof.qc !== 'PASS' || proof.status !== 'PASS' || proof.targetAccount !== 'brazilpassport.emirates' || proof.language !== 'en' || proof.reelId !== cmd.reelId || proof.publicationAllowed !== true ||
        proof.path !== file || !/^[a-f0-9]{64}$/.test(proof.sha256 || '') || !Number.isSafeInteger(proof.bytes)) throw new Error('Authoritative per-file QC-PASS/hash/bytes missing');
    for (const p of [root,path.dirname(file),file]) if ((await lstat(p)).isSymbolicLink() || await realpath(p) !== p) throw new Error('Noncanonical/symlink path');
    const fd=await open(file,constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat=await fd.stat();
      if (!stat.isFile() || stat.size < 12 || stat.size > MAX_BYTES || stat.size !== proof.bytes) throw new Error('Invalid MP4 size/type');
      const head=Buffer.alloc(12);await fd.read(head,0,12,0);
      if (head.toString('ascii',4,8) !== 'ftyp') throw new Error('Invalid MP4 header');
      const hash=createHash('sha256');for await (const block of fd.createReadStream({start:0,autoClose:false})) hash.update(block);
      const after=await fd.stat();
      if (hash.digest('hex') !== proof.sha256 || after.mtimeMs !== stat.mtimeMs || after.size !== stat.size) throw new Error('QC hash mismatch');
      const ref=randomBytes(24).toString('hex');const expires=clock()+ttl;
      const t={fd,cmd:{...cmd},offset:0,busy:false,expires,stat};
      t.timer=setTimeout(()=>revoke(ref),ttl);t.timer.unref();tickets.set(ref,t);
      return {ref,expires,bytes:stat.size,sha256:proof.sha256,name:`${cmd.reelId}-en.mp4`,mime:'video/mp4',chunkBytes:CHUNK_BYTES};
    } catch(e) {await fd.close();throw e;}
  }
  async function chunk(ref, binding, offset) {
    const t=tickets.get(ref);
    if (!t || clock() >= t.expires) {await revoke(ref);throw new Error('Expired/unknown upload');}
    if (t.busy || binding.id !== t.cmd.id || binding.tabId !== t.cmd.tabId || binding.expectedUrl !== t.cmd.expectedUrl || !Number.isSafeInteger(offset) || offset !== t.offset || offset >= t.stat.size) throw new Error('Upload binding/range/replay rejected');
    t.busy=true;
    try {
      const stat=await t.fd.stat();if (stat.size!==t.stat.size || stat.mtimeMs!==t.stat.mtimeMs) throw new Error('File changed');
      const bytes=Buffer.alloc(Math.min(CHUNK_BYTES,t.stat.size-offset));const r=await t.fd.read(bytes,0,bytes.length,offset);
      if (r.bytesRead!==bytes.length) throw new Error('File truncated');
      t.offset+=bytes.length;return bytes;
    } catch(e) {await revoke(ref);throw e;} finally {t.busy=false;}
  }
  return {prepare,chunk,revoke};
}
