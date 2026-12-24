// Упаковщик «на лету» (Техник): npm-пакет / GitHub-репозиторий / tar.gz-ссылка → .age (zip с module.json).
// Не запускает код пакета (скрипты install не выполняются): пакет кладётся в модуль как данные (kind:'package', без entry).
// Защита: размеры, число файлов, пути (.., абсолютные, \), симлинки/хардлинки пропускаются, npm-integrity (sha512) сверяется.
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { zipPack } from '/opt/noa/noa-engine/src/modules.js';

export const LIMITS = { tarball: 60e6, unpacked: 150e6, files: 1800, registry: 5e6 };
const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const GH = /^(?:https?:\/\/github\.com\/|github:)([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/\s]+)[^\s]*)?(?:#(\S+))?\/?$/;

// Разбор источника: 'npm:имя[@версия]' | 'github:o/r[#ref]' | https://github.com/o/r[/tree/ref] | https://….tgz | голое имя npm
export function parseSource(s) {
  s = String(s || '').trim(); if (!s) throw new Error('Не указан источник.');
  let m;
  if ((m = /^npm:(.+)$/.exec(s))) return npmSpec(m[1]);
  if ((m = GH.exec(s))) return { type: 'github', owner: m[1], repo: m[2], ref: m[4] || m[3] || 'HEAD' };
  if (/^https?:\/\//.test(s)) return { type: 'url', url: s };
  return npmSpec(s);
}
function npmSpec(t) {
  const at = t.lastIndexOf('@'); const name = at > 0 ? t.slice(0, at) : t, version = at > 0 ? t.slice(at + 1) : 'latest';
  if (!NPM_NAME.test(name) || name.length > 214) throw new Error('Некорректное имя npm-пакета: ' + t);
  if (!/^[\w.+-]+$/.test(version)) throw new Error('Некорректная версия: ' + version);
  return { type: 'npm', name, version };
}

// Минимальный tar-парсер (ustar + pax path + GNU longname), безопасный: только обычные файлы.
export function untar(buf, { maxFiles = LIMITS.files, maxBytes = LIMITS.unpacked } = {}) {
  const out = {}; let total = 0, n = 0, longName = null, pax = null, skipped = 0;
  const str = (o, l) => { const b = buf.subarray(o, o + l); const z = b.indexOf(0); return b.toString('utf8', 0, z < 0 ? b.length : z); };
  for (let p = 0; p + 512 <= buf.length;) {
    const hp = p, h = buf.subarray(p, p + 512);
    if (h.every(b => b === 0)) break;
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== parseInt(str(p + 148, 8).trim() || '-1', 8)) throw new Error('Повреждён tar (контрольная сумма).');
    const size = parseInt(str(p + 124, 12).trim() || '0', 8); const type = String.fromCharCode(h[156] || 48);
    if (!Number.isFinite(size) || size < 0 || p + 512 + size > buf.length) throw new Error('Повреждён tar (размер).');
    const body = buf.subarray(p + 512, p + 512 + size); p += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = body.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if (type === 'x') { const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8')); pax = m ? m[1] : null; continue; }
    if (type === 'g') continue;
    const prefix = str(hp + 345, 155); let name = longName ?? pax ?? ((prefix ? prefix + '/' : '') + str(hp, 100)); longName = pax = null;
    if (type !== '0' && type !== '\0') { skipped++; continue; }           // каталоги, симлинки, хардлинки, устройства
    name = name.replace(/^\.\//, '');
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) throw new Error('Недопустимый путь в архиве: ' + name.slice(0, 80));
    if (++n > maxFiles) throw new Error('В пакете больше ' + maxFiles + ' файлов.');
    total += size; if (total > maxBytes) throw new Error('Пакет после распаковки больше ' + Math.round(maxBytes / 1e6) + ' МБ.');
    out[name] = Buffer.from(body);
  }
  if (!n) throw new Error('В архиве нет файлов.');
  return { files: out, skipped };
}
export function gunzipLimited(buf) {
  try { return zlib.gunzipSync(buf, { maxOutputLength: LIMITS.unpacked + 1e6 }); }
  catch (e) { throw new Error(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'Архив слишком большой после распаковки.' : 'Битый gzip: ' + e.message); }
}

const slug = s => s.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export function moduleId(prefix, key) {
  let id = prefix + '-' + slug(key);
  if (id.length > 41) id = id.slice(0, 32) + '-' + createHash('sha256').update(key).digest('hex').slice(0, 8);
  return id.replace(/-+/g, '-');
}
const semver = v => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v || '')); return m ? `${m[1]}.${m[2]}.${m[3]}` : '0.0.0'; };

// fetchBuf(url, {max, stage}) → Buffer (с SSRF-проверкой в вызывающем); log(stage, pct)
export async function pack(source, { fetchBuf, setStage = () => {} }) {
  const src = typeof source === 'string' ? parseSource(source) : source; let tar, meta;
  setStage('download', 5);
  if (src.type === 'npm') {
    const reg = JSON.parse((await fetchBuf(`https://registry.npmjs.org/${src.name.replace('/', '%2f')}/${encodeURIComponent(src.version)}`, { max: LIMITS.registry, stage: [5, 15] })).toString('utf8'));
    if (!reg?.dist?.tarball) throw new Error('npm: у пакета нет tarball (версия не найдена?).');
    const gz = await fetchBuf(reg.dist.tarball, { max: LIMITS.tarball, stage: [15, 45] });
    const integ = reg.dist.integrity;
    if (integ) { const [alg, want] = integ.split('-'); if (createHash(alg).update(gz).digest('base64') !== want) throw new Error('npm: контрольная сумма пакета не совпала (integrity).'); }
    else if (reg.dist.shasum && createHash('sha1').update(gz).digest('hex') !== reg.dist.shasum) throw new Error('npm: shasum не совпал.');
    tar = gz; meta = { id: moduleId('npm', src.name), name: reg.name, version: semver(reg.version), description: reg.description || '', license: typeof reg.license === 'string' ? reg.license : reg.license?.type || '', origin: { type: 'npm', name: reg.name, version: reg.version, integrity: integ || null, tarball: reg.dist.tarball }, strip: true };
  } else if (src.type === 'github') {
    const url = `https://codeload.github.com/${src.owner}/${src.repo}/tar.gz/${src.ref === 'HEAD' ? 'HEAD' : encodeURIComponent(src.ref)}`;
    tar = await fetchBuf(url, { max: LIMITS.tarball, stage: [5, 45] });
    meta = { id: moduleId('gh', `${src.owner}-${src.repo}`), name: `${src.owner}/${src.repo}`, version: '0.0.0', description: '', license: '', origin: { type: 'github', repo: `${src.owner}/${src.repo}`, ref: src.ref, url }, strip: true };
  } else {
    tar = await fetchBuf(src.url, { max: LIMITS.tarball, stage: [5, 45] });
    meta = { id: moduleId('url', new URL(src.url).host + new URL(src.url).pathname), name: new URL(src.url).pathname.split('/').pop() || 'package', version: '0.0.0', description: '', license: '', origin: { type: 'url', url: src.url }, strip: true };
  }
  setStage('package', 50);
  const sha = createHash('sha256').update(tar).digest('hex');
  let raw; try { raw = tar[0] === 0x1f && tar[1] === 0x8b ? gunzipLimited(tar) : tar; } catch (e) { throw e; }
  const { files, skipped } = untar(raw); setStage('package', 65);
  // npm-tarball лежит в package/…, github — в <repo>-<sha>/…: снимаем единый верхний каталог
  const tops = new Set(Object.keys(files).map(k => k.split('/')[0]));
  const strip = meta.strip && tops.size === 1 && Object.keys(files).every(k => k.includes('/'));
  const payload = {}; for (const [k, v] of Object.entries(files)) payload['package/' + (strip ? k.slice(k.indexOf('/') + 1) : k)] = v;
  const pj = payload['package/package.json']; if (pj) { try { const j = JSON.parse(pj.toString('utf8')); if (src.type !== 'npm') { meta.version = semver(j.version); meta.description = j.description || meta.description; meta.license = typeof j.license === 'string' ? j.license : meta.license; if (j.name) meta.name = j.name; } meta.bin = j.bin ? Object.keys(typeof j.bin === 'string' ? { [j.name]: 1 } : j.bin).slice(0, 8) : []; meta.hasInstallScripts = !!(j.scripts && (j.scripts.install || j.scripts.postinstall || j.scripts.preinstall)); } catch { /* package.json битый — не критично */ } }
  const manifest = { id: meta.id, name: String(meta.name).slice(0, 80), version: meta.version, description: String(meta.description).slice(0, 300), author: meta.origin.type === 'npm' ? 'npm' : meta.origin.type, kind: 'package', permissions: [],
    source: { ...meta.origin, sha256: sha, packedAt: new Date().toISOString() }, license: meta.license, notes: { bin: meta.bin || [], installScriptsNotRun: !!meta.hasInstallScripts, skippedLinks: skipped, runnable: false } };
  const age = zipPack({ 'module.json': JSON.stringify(manifest, null, 2), ...payload });
  setStage('package', 78);
  return { age, manifest, files: Object.keys(payload).length };
}
