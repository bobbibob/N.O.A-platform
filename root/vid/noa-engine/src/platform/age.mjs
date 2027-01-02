// .age — контейнер модулей и экспортов агентов платформы: обычный ZIP (store/deflate, без zip64) с module.json
// в корне и подписью (module.sig + signer.pub, ed25519, как в updates.mjs). Без зависимостей: только node:zlib/crypto.
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { createHash, createPublicKey, sign, verify } from 'node:crypto';

export const AGE_FORMAT = 1;
export const LIMITS = { entries: 20000, file: 512 * 1024 * 1024, total: 2 * 1024 * 1024 * 1024, ratio: 1000 };

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export const crc32 = buf => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const fail = (code, message) => Object.assign(new Error(message), { code });
export const sha256 = buf => createHash('sha256').update(buf).digest('hex');

export function safeName(name) {
  if (typeof name !== 'string' || !name || name.length > 300 || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  const parts = name.split('/'); if (parts.at(-1) === '') parts.pop();
  return parts.length > 0 && parts.every(p => p && p !== '.' && p !== '..');
}

// files: [{ name, data: Buffer|string }] -> Buffer
export function packAge(files) {
  const locals = [], central = []; let offset = 0;
  const seen = new Set();
  for (const f of files) {
    if (!safeName(f.name)) throw fail('BAD_NAME', `Недопустимое имя в архиве: ${f.name}`);
    if (seen.has(f.name)) throw fail('DUP', `Повтор имени: ${f.name}`); seen.add(f.name);
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    const name = Buffer.from(f.name);
    const deflated = data.length > 64 ? deflateRawSync(data, { level: 6 }) : data;
    const method = deflated === data ? 0 : (deflated.length < data.length ? 8 : 0);
    const body = method === 8 ? deflated : data;
    const crc = crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, body);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x031e, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(0o100644 << 16 >>> 0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(seen.size, 8); end.writeUInt16LE(seen.size, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// Buffer -> Map<name, Buffer>; отвергает zip-slip, zip64, шифрование, бомбы, повреждённый CRC.
export function unpackAge(buf, limits = LIMITS) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw fail('BAD_ZIP', 'Не архив .age.');
  let e = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw fail('BAD_ZIP', 'Не архив .age (нет оглавления).');
  const count = buf.readUInt16LE(e + 10), cdSize = buf.readUInt32LE(e + 12), cdOff = buf.readUInt32LE(e + 16);
  if (count === 0xFFFF || cdOff === 0xFFFFFFFF) throw fail('ZIP64', 'zip64 не поддерживается.');
  if (count > limits.entries) throw fail('LIMIT', 'Слишком много файлов в архиве.');
  if (cdOff + cdSize > e) throw fail('BAD_ZIP', 'Повреждённое оглавление.');
  const out = new Map(); let p = cdOff, total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw fail('BAD_ZIP', 'Повреждённое оглавление.');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), attr = buf.readUInt32LE(p + 38) >>> 16, lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString('utf8'); p += 46 + nl + xl + cl;
    if (flags & 1) throw fail('ENCRYPTED', 'Шифрованные архивы не поддерживаются.');
    if ((attr & 0o170000) === 0o120000) throw fail('SYMLINK', `Ссылки в архиве запрещены: ${name}`);
    if (!safeName(name)) throw fail('BAD_NAME', `Недопустимое имя в архиве: ${name}`);
    if (name.endsWith('/')) continue;
    if (out.has(name)) throw fail('DUP', `Повтор имени: ${name}`);
    if (usize > limits.file || (total += usize) > limits.total) throw fail('LIMIT', 'Архив слишком большой после распаковки.');
    if (csize > 0 && usize / csize > limits.ratio && usize > 1024 * 1024) throw fail('LIMIT', 'Подозрительная степень сжатия.');
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw fail('BAD_ZIP', 'Повреждённый файл в архиве.');
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    if (start + csize > buf.length) throw fail('BAD_ZIP', 'Архив обрезан.');
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = Buffer.from(raw); else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) }); else throw fail('METHOD', 'Неподдерживаемое сжатие.');
    if (data.length !== usize || crc32(data) !== crc) throw fail('CRC', `Файл повреждён: ${name}`);
    out.set(name, data);
  }
  return out;
}

const fp = pem => createHash('sha256').update(String(pem).trim()).digest('hex').slice(0, 16);
export const keyFingerprint = fp;
const canon = value => JSON.stringify(value, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v));

// Собирает архив: считает sha256 всех файлов в module.json.files, подписывает манифест ed25519.
export function buildAge({ manifest, files, key }) {
  const list = Object.fromEntries(files.map(f => [f.name, sha256(Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data))]));
  const full = { ...manifest, format: AGE_FORMAT, files: list, ...(key ? { signer: fp(key.publicKey) } : {}) };
  const out = [{ name: 'module.json', data: JSON.stringify(full, null, 2) }, ...files];
  if (key) { out.push({ name: 'module.sig', data: sign(null, Buffer.from(canon(full)), key.privateKey).toString('base64') }, { name: 'signer.pub', data: key.publicKey }); }
  return packAge(out);
}

// Разбор без исполнения: манифест, проверка хешей и подписи. trusted — Set отпечатков доверенных ключей.
export function inspectAge(buf, { trusted = new Set(), limits = LIMITS } = {}) {
  const entries = unpackAge(buf, limits);
  const raw = entries.get('module.json'); if (!raw) throw fail('NO_MANIFEST', 'В архиве нет module.json.');
  let manifest; try { manifest = JSON.parse(raw.toString('utf8')); } catch { throw fail('BAD_MANIFEST', 'module.json не читается.'); }
  if (manifest.format !== AGE_FORMAT) throw fail('FORMAT', `Неподдерживаемая версия формата: ${manifest.format}`);
  if (!['module', 'agent'].includes(manifest.kind)) throw fail('BAD_MANIFEST', 'kind: module или agent.');
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(manifest.id || '')) throw fail('BAD_MANIFEST', 'Некорректный id.');
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version || '')) throw fail('BAD_MANIFEST', 'Версия должна быть вида 1.2.3.');
  const declared = manifest.files || {};
  for (const [name, hash] of Object.entries(declared)) { const d = entries.get(name); if (!d) throw fail('MISSING', `Нет файла ${name}`); if (sha256(d) !== hash) throw fail('HASH', `Хеш не сходится: ${name}`); }
  for (const name of entries.keys()) if (!['module.json', 'module.sig', 'signer.pub'].includes(name) && !(name in declared)) throw fail('EXTRA', `Лишний файл вне манифеста: ${name}`);
  let signature = { signed: false, trusted: false, signer: null };
  const pub = entries.get('signer.pub')?.toString('utf8').trim(), sig = entries.get('module.sig');
  if (pub && sig) {
    let ok = false; try { ok = verify(null, Buffer.from(canon(manifest)), createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig.toString('utf8'), 'base64')); } catch {}
    if (!ok || manifest.signer !== fp(pub)) throw fail('SIGNATURE', 'Подпись не сходится.');
    signature = { signed: true, trusted: trusted.has(fp(pub)), signer: fp(pub) };
  }
  return { manifest, entries, signature };
}
