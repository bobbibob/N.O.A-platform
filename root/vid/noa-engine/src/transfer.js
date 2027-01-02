import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
// Перенос агента движка: память, навыки и расписание из NOA_HOME в один код (gzip+base64url). Импорт сначала делает бэкап.
const PARTS = ['memory', 'skills', 'cron.json'];
const SECRET = /(^|\/)(\.env.*|.*\.(pem|key)|.*(token|secret|password|apikey|api-key)[^/]*)$/i;
function walk(root, rel, out) {
  const full = path.join(root, rel); let st; try { st = fs.lstatSync(full); } catch { return; }
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) { for (const n of fs.readdirSync(full)) walk(root, path.posix.join(rel, n), out); return; }
  if (st.isFile() && !SECRET.test(rel) && st.size < 5e6) out[rel] = fs.readFileSync(full).toString('base64');
}
export function exportHome(home, { id = 'noa', now = Date.now } = {}) {
  const files = {}; for (const p of PARTS) walk(home, p, files);
  const pkg = { v: 1, kind: 'noa-agent', id, at: now(), files };
  return 'NOA1.' + zlib.gzipSync(JSON.stringify(pkg)).toString('base64url');
}
export function importHome(home, code, { now = Date.now } = {}) {
  if (!String(code).startsWith('NOA1.')) throw new Error('Это не код NOA-агента');
  const pkg = JSON.parse(zlib.gunzipSync(Buffer.from(String(code).slice(5), 'base64url')).toString());
  if (pkg.kind !== 'noa-agent') throw new Error('Неверный тип пакета');
  const names = Object.keys(pkg.files);
  for (const n of names) if (n.includes('..') || path.isAbsolute(n) || !PARTS.includes(n.split('/')[0]) || SECRET.test(n)) throw new Error('Недопустимый путь: ' + n);
  const backup = path.join(home, 'backups', String(now())), old = {}; for (const p of PARTS) walk(home, p, old);
  if (Object.keys(old).length) { fs.mkdirSync(backup, { recursive: true }); fs.writeFileSync(path.join(backup, 'before.json'), JSON.stringify(old)); }
  for (const n of names) { const d = path.join(home, n); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.writeFileSync(d, Buffer.from(pkg.files[n], 'base64')); }
  return { id: pkg.id, files: names.length, backup: Object.keys(old).length ? backup : null };
}
