// Статический preflight модуля (ctx v1, Ф1): только отчёт, старт не блокирует.
// Проверки: пути /opt/noa в коде, импорты за пределы каталога, entry экспортирует start, web.static-файлы существуют.
import fs from 'node:fs';
import path from 'node:path';

const CODE = /\.(mjs|cjs|js)$/i, TEXT = /\.(mjs|cjs|js|json|html|css)$/i;
const MAX_FILES = 300, MAX_BYTES = 512 * 1024;
const IMPORT_RE = /(?:\bimport\s*(?:[^'"()]*?\bfrom\s*)?|\bimport\s*\(\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

function walk(dir) {
  const out = [];
  const rec = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= MAX_FILES) return;
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) rec(p); else if (e.isFile() && TEXT.test(e.name)) out.push(p);
    }
  };
  rec(dir);
  return out;
}

export function preflightModule(dir, { entry, web } = {}) {
  const root = path.resolve(dir), issues = [];
  const add = (kind, file, detail, line) => issues.push({ kind, file: path.relative(root, file) || '.', detail, ...(line ? { line } : {}) });
  if (!fs.existsSync(root)) return { ok: false, issues: [{ kind: 'no_dir', file: '.', detail: 'каталог модуля не найден' }] };
  for (const f of walk(root)) {
    let txt; try { if (fs.statSync(f).size > MAX_BYTES) continue; txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const lines = txt.split('\n');
    lines.forEach((l, i) => { if (/\/root\/vid\b/.test(l) && !/^\s*(\/\/|\*|<!--)/.test(l)) add('root_vid_path', f, l.trim().slice(0, 120), i + 1); });
    if (!CODE.test(f)) continue;
    for (const m of txt.matchAll(IMPORT_RE)) {
      const spec = m[2];
      if (spec.startsWith('node:') || !(spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('file:'))) continue;
      const target = spec.startsWith('file:') ? new URL(spec).pathname : path.resolve(path.dirname(f), spec);
      if (target !== root && !target.startsWith(root + path.sep)) add('import_outside', f, spec, txt.slice(0, m.index).split('\n').length);
    }
  }
  if (entry) {
    const ef = path.join(root, entry);
    let src = null; try { src = fs.readFileSync(ef, 'utf8'); } catch {}
    if (src === null) add('entry_missing', ef, `entry «${entry}» не найден`);
    else if (!/export\s+(async\s+)?function\s+start\b|export\s*\{[^}]*\bstart\b[^}]*\}|export\s+const\s+start\b/.test(src)) add('entry_no_start', ef, 'entry не экспортирует start()');
  }
  for (const [url, rel] of Object.entries(web?.static ?? {})) {
    const f = path.resolve(root, String(rel));
    if (f !== root && !f.startsWith(root + path.sep)) add('static_outside', f, `${url} → вне каталога`);
    else if (!fs.existsSync(f)) add('static_missing', f, `${url}: файл не найден`);
  }
  return { ok: !issues.length, issues: issues.slice(0, 50), truncated: issues.length > 50 || undefined };
}
