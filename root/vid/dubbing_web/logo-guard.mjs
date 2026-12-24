// Runtime guard for the platform logo «Novus Ordo Agentum» (Robert, 6 Oct 2026).
// Only Robert may change the seal, and only on this server (/opt/noa/brand). If a served copy differs or is missing, it is restored
// from the reference (brand dir, else the shipped brand-ref copy). Never alters the reference itself.
import { readFile, writeFile, rename, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const LOGO_FILES = ['logo-seal.svg', 'logo-seal-small.svg'];
const sha = buf => createHash('sha256').update(buf).digest('hex');

export function createLogoGuard({ publicDir = path.join(here, 'public'), refDirs = [process.env.LOGO_BRAND_DIR, '/opt/noa/brand', path.join(here, 'brand-ref')].filter(Boolean), log = console } = {}) {
  let last = { at: 0, files: {}, restored: [] };
  async function reference(name) {
    for (const dir of refDirs) { try { const buf = await readFile(path.join(dir, name)); if (buf.length) return buf; } catch { /* next */ } }
    return null;
  }
  async function check() {
    const files = {}, restored = [];
    for (const name of LOGO_FILES) {
      const ref = await reference(name); if (!ref) { files[name] = null; continue; }
      const target = path.join(publicDir, name);
      let cur = null; try { cur = await readFile(target); } catch { /* missing */ }
      if (!cur || !cur.equals(ref)) {
        const tmp = `${target}.restore-${process.pid}`;
        try { await writeFile(tmp, ref); await rename(tmp, target); restored.push(name); log.warn?.(`[logo-guard] restored ${name} from reference`); }
        catch (error) { log.warn?.(`[logo-guard] cannot restore ${name}: ${error.message}`); }
      }
      files[name] = sha(ref);
    }
    last = { at: Date.now(), files, restored: [...last.restored, ...restored].slice(-20) };
    return last;
  }
  let pending = null;
  const checkOnce = () => (pending ||= check().finally(() => { pending = null; }));
  return { check: checkOnce, status: () => last, start(ms = 30_000) { checkOnce().catch(() => {}); const t = setInterval(() => checkOnce().catch(() => {}), ms); t.unref?.(); return t; } };
}
