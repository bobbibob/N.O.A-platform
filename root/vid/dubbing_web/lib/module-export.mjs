// #81: экспорт установленного модуля — зеркало inspect/confirm. Результат ставится на другой сети тем же окном согласия.
import { createHash } from 'node:crypto';
import { encodeCode } from '/opt/noa/noa-engine/src/age2.js';
import { zipPack, zipUnpack } from '/opt/noa/noa-engine/src/modules.js';

const SKIP = /(^|\/)(node_modules|\.git|\.DS_Store)(\/|$)/;

// format: 'age' → {filename, bytes:Buffer, sha256, size}; 'age1' → то же + code:'AGE1.<base64url>'
// policy: 'one-time' | 'reusable' → прокидывается в адаптер AGE2 (secure-modules-adapter); готовый контейнер AGE2 отдаётся как есть.
// AGE2_EXPORT_LOCKED (повторный one-time) приходит с status 409 и projection.
const isZip = b => b?.[0] === 0x50 && b?.[1] === 0x4b;
export async function exportPackage(mods, id, { format = 'age', policy } = {}) {
  if (!['age', 'age1'].includes(format)) throw new Error('format: age | age1');
  if (policy && !['one-time', 'reusable'].includes(policy)) throw new Error('policy: one-time | reusable');
  let raw;
  try { raw = await mods.exportModule(id, policy ? { policy } : undefined); }
  catch (e) { if (e?.code === 'AGE2_EXPORT_LOCKED') e.status = 409; if (e?.code === 'AGE2_EXPORT_FORBIDDEN') e.status = 403; throw e; }
  if (!isZip(raw)) {
    const v = mods.list?.().find(m => m.id === id)?.version ?? '0';
    const r = { filename: `${id}-${v}.age`, bytes: raw, size: raw.length, sha256: createHash('sha256').update(raw).digest('hex'), transport: 'AGE2', policy: policy || 'reusable' };
    if (format === 'age1') r.code = encodeCode(raw);
    return r;
  }
  const files = zipUnpack(raw), out = {};
  for (const [name, data] of Object.entries(files)) if (!SKIP.test(name)) out[name] = data;
  const man = JSON.parse(out['module.json'].toString('utf8'));
  // зависимости npm: если модуль ставился с пакетами, но requires их не объявляет — взять из package.json
  if (out['package.json']) {
    try {
      const deps = JSON.parse(out['package.json'].toString('utf8')).dependencies || {};
      const have = new Set((man.requires?.packages || []).map(p => p.name));
      const add = Object.entries(deps).filter(([n]) => !have.has(n)).map(([name, version]) => ({ manager: 'npm', name, version }));
      if (add.length) { man.requires = { ...man.requires, packages: [...(man.requires?.packages || []), ...add] }; out['module.json'] = Buffer.from(JSON.stringify(man, null, 2)); }
    } catch {}
  }
  const bytes = zipPack(out), r = { filename: `${id}-${man.version}.age`, bytes, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), files: Object.keys(out).length };
  if (format === 'age1') r.code = 'AGE1.' + bytes.toString('base64url');
  return r;
}
