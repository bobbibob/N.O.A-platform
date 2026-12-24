import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';
import zlib from 'node:zlib';

// Working name: NOAM2 (Novus Ordo Agentum Module v2).
// The bytes are deliberately not compatible with ZIP/TAR.
export const MAGIC = Buffer.from([0x4e, 0x4f, 0x41, 0x4d, 0x0d, 0x0a, 0x1a, 0x0a]);
export const INNER_MAGIC = Buffer.from([0x4e, 0x4f, 0x41, 0x46, 0x53, 0x32, 0x00, 0x00]);
export const VERSION = 2;
export const CODE_PREFIX = 'AGE2.';
const PREFIX_SIZE = 24;
const TAG_SIZE = 16;
const SIGNATURE_SIZE = 64;
const KEY_ID_SIZE = 16;
const FLAG_ENCRYPTED = 1;
const FLAG_SIGNED = 2;
const KNOWN_FLAGS = FLAG_ENCRYPTED | FLAG_SIGNED;
const MAX_HEADER = 4096;
export const EXPORT_PATH = '.noa/export.json';

export const DEFAULT_LIMITS = Object.freeze({
  containerBytes: 120_000_000,
  files: 2000,
  unpackedBytes: 200_000_000,
  pathBytes: 1024,
  singleFileBytes: 100_000_000,
});

const fail = message => { throw new Error(`NOAM2: ${message}`); };
const u64 = n => {
  if (!Number.isSafeInteger(n) || n < 0) fail('размер вне безопасного диапазона');
  const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b;
};
const readU64 = (buf, at) => {
  if (at < 0 || at + 8 > buf.length) fail('обрезанное 64-битное поле');
  const n = buf.readBigUInt64BE(at);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) fail('слишком большое 64-битное поле');
  return Number(n);
};
const sha256 = data => createHash('sha256').update(data).digest();

export function moduleDigest(files) {
  const hash = createHash('sha256').update('NOAM2/MODULE-DIGEST\0');
  for (const name of Object.keys(files).filter(x => x !== EXPORT_PATH).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const pathBytes = Buffer.from(name, 'utf8'), body = Buffer.from(files[name]);
    hash.update(u64(pathBytes.length)).update(pathBytes).update(u64(body.length)).update(sha256(body));
  }
  return hash.digest('hex');
}

function validateExportMetadata(metadata, files) {
  if (!metadata || metadata.format !== 'noa-export/1') fail('неверный export metadata format');
  if (typeof metadata.id !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(metadata.id)) fail('неверный export id');
  if (!['one-time', 'reusable'].includes(metadata.policy)) fail('неверная export policy');
  const deliveryMode = metadata.deliveryMode ?? 'target-bound';
  if (!['universal', 'target-bound'].includes(deliveryMode)) fail('неверный delivery mode');
  if (metadata.policy === 'one-time' && deliveryMode !== 'target-bound') fail('one-time требует target-bound delivery mode');
  if (!Number.isSafeInteger(metadata.exportedAt) || metadata.exportedAt <= 0) fail('неверное время экспорта');
  if (typeof metadata.sourceInstanceId !== 'string' || !/^[A-Za-z0-9._-]{3,100}$/.test(metadata.sourceInstanceId)) fail('неверный source instance id');
  let manifest;
  try { manifest = JSON.parse(files['module.json'].toString('utf8')); } catch { fail('module.json не является JSON'); }
  if (!manifest || typeof manifest !== 'object' || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(manifest.id ?? '')) fail('module.json содержит неверный id');
  if (typeof manifest.name !== 'string' || !manifest.name) fail('module.json не содержит name');
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.version ?? '')) fail('module.json содержит неверную version');
  if (typeof (manifest.kind ?? 'module') !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(manifest.kind ?? 'module')) fail('module.json содержит неверный kind');
  if (metadata.moduleId !== manifest.id || metadata.moduleVersion !== manifest.version) fail('export metadata не совпадает с module.json');
  if (metadata.artifactKind !== (manifest.kind ?? 'module')) fail('export artifact kind не совпадает с module.json');
  if (metadata.moduleDigest !== moduleDigest(files)) fail('export module digest не совпадает');
  return Object.freeze({ ...metadata, deliveryMode });
}

export function createExportMetadata(files, { policy = 'reusable', deliveryMode = policy === 'reusable' ? 'universal' : 'target-bound', sourceInstanceId, exportedAt = Date.now() } = {}) {
  let manifest;
  try { manifest = JSON.parse(Buffer.from(files?.['module.json'] ?? '').toString('utf8')); } catch { fail('module.json не является JSON'); }
  return validateExportMetadata({ format: 'noa-export/1', id: randomBytes(16).toString('base64url'), policy, deliveryMode, exportedAt, sourceInstanceId, artifactKind: manifest.kind ?? 'module', moduleId: manifest.id, moduleVersion: manifest.version, moduleDigest: moduleDigest(files) }, files);
}

function asPublicKey(key, type) {
  const out = key?.type === 'public' ? key : createPublicKey(key);
  if (out.asymmetricKeyType !== type) fail(`ожидался публичный ключ ${type}`);
  return out;
}

function asPrivateKey(key, type) {
  const out = key?.type === 'private' ? key : createPrivateKey(key);
  if (out.asymmetricKeyType !== type) fail(`ожидался приватный ключ ${type}`);
  return out;
}

export function keyId(publicKey) {
  const key = publicKey?.type === 'public' ? publicKey : createPublicKey(publicKey);
  return sha256(key.export({ type: 'spki', format: 'der' })).subarray(0, KEY_ID_SIZE);
}

function safePath(name, limits) {
  if (typeof name !== 'string' || !name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || name.endsWith('/')) fail(`недопустимый путь: ${String(name).slice(0, 80)}`);
  const parts = name.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) fail(`недопустимый путь: ${name.slice(0, 80)}`);
  const bytes = Buffer.byteLength(name);
  if (bytes > limits.pathBytes || bytes > 0xffff) fail(`слишком длинный путь: ${name.slice(0, 80)}`);
  return Buffer.from(name, 'utf8');
}

function makeInner(files, limits) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) fail('files должен быть объектом');
  const names = Object.keys(files).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (!names.length || names.length > limits.files) fail(`число файлов должно быть 1..${limits.files}`);
  if (!names.includes('module.json')) fail('нет module.json');
  const parts = [INNER_MAGIC, Buffer.alloc(4)];
  parts[1].writeUInt32BE(names.length);
  let total = 0;
  for (const name of names) {
    const path = safePath(name, limits);
    const raw = Buffer.from(files[name]);
    if (raw.length > limits.singleFileBytes) fail(`файл слишком большой: ${name}`);
    total += raw.length;
    if (total > limits.unpackedBytes) fail('суммарный размер файлов превышает лимит');
    const br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
    const compressed = br.length + 16 < raw.length;
    const body = compressed ? br : raw;
    const head = Buffer.alloc(52);
    head.writeUInt16BE(path.length, 0);
    head.writeUInt8(compressed ? 1 : 0, 2);
    head.writeUInt8(0, 3);
    u64(raw.length).copy(head, 4);
    u64(body.length).copy(head, 12);
    sha256(raw).copy(head, 20);
    parts.push(head, path, body);
  }
  return Buffer.concat(parts);
}

function parseInner(buf, limits) {
  if (buf.length < 12 || !buf.subarray(0, 8).equals(INNER_MAGIC)) fail('неверная внутренняя сигнатура');
  const count = buf.readUInt32BE(8);
  if (!count || count > limits.files) fail('недопустимое число файлов');
  const files = Object.create(null);
  let at = 12, total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 52 > buf.length) fail('обрезанная запись файла');
    const pathLen = buf.readUInt16BE(at);
    const method = buf.readUInt8(at + 2);
    if (buf.readUInt8(at + 3) !== 0 || (method !== 0 && method !== 1)) fail('неподдерживаемый метод хранения');
    const rawSize = readU64(buf, at + 4);
    const storedSize = readU64(buf, at + 12);
    const expectedHash = buf.subarray(at + 20, at + 52);
    at += 52;
    if (!pathLen || pathLen > limits.pathBytes || at + pathLen > buf.length) fail('недопустимая длина пути');
    const pathBytes = buf.subarray(at, at + pathLen); at += pathLen;
    const name = pathBytes.toString('utf8');
    if (!Buffer.from(name, 'utf8').equals(pathBytes)) fail('путь не является каноническим UTF-8');
    safePath(name, limits);
    if (Object.hasOwn(files, name)) fail(`повтор пути: ${name}`);
    if (rawSize > limits.singleFileBytes || storedSize > limits.containerBytes || at + storedSize > buf.length) fail(`недопустимый размер файла: ${name}`);
    total += rawSize;
    if (total > limits.unpackedBytes) fail('суммарный размер файлов превышает лимит');
    const stored = buf.subarray(at, at + storedSize); at += storedSize;
    let raw;
    try {
      raw = method === 1 ? zlib.brotliDecompressSync(stored, { maxOutputLength: rawSize }) : Buffer.from(stored);
    } catch { fail(`не удалось распаковать ${name}`); }
    if (raw.length !== rawSize || !sha256(raw).equals(expectedHash)) fail(`контрольная сумма не совпала: ${name}`);
    files[name] = raw;
  }
  if (at !== buf.length) fail('лишние данные во внутреннем контейнере');
  if (!files['module.json']) fail('нет module.json');
  return files;
}

function makePrefix(flags, headerLength, payloadLength) {
  const prefix = Buffer.alloc(PREFIX_SIZE);
  MAGIC.copy(prefix, 0);
  prefix.writeUInt16BE(VERSION, 8);
  prefix.writeUInt16BE(flags, 10);
  prefix.writeUInt32BE(headerLength, 12);
  u64(payloadLength).copy(prefix, 16);
  return prefix;
}

function deriveWrapKey(privateKey, publicKey, salt, recipientId, signerId) {
  const secret = diffieHellman({ privateKey, publicKey });
  const info = Buffer.concat([Buffer.from('NOAM2/X25519/HKDF-SHA256/KEY-WRAP\0'), recipientId, signerId]);
  return Buffer.from(hkdfSync('sha256', secret, salt, info, 32));
}

function slotAad(recipientId, signerId, createdAt, ephemeralDer) {
  return Buffer.concat([Buffer.from('NOAM2/KEYSLOT\0'), recipientId, signerId, u64(createdAt), ephemeralDer]);
}

export function generateKeys() {
  const recipient = generateKeyPairSync('x25519');
  const signer = generateKeyPairSync('ed25519');
  return { recipient, signer };
}

export function pack(files, { recipientPublicKey, recipientPublicKeys, signerPrivateKey, exportMetadata = null, deliveryMode = exportMetadata?.deliveryMode ?? 'target-bound', createdAt = Date.now(), limits = {} } = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (Object.keys(files ?? {}).some(name => name === '.noa' || name.startsWith('.noa/'))) fail('путь .noa зарезервирован форматом');
  const payloadFiles = { ...files };
  if (exportMetadata) {
    const checked = validateExportMetadata(exportMetadata, files);
    payloadFiles[EXPORT_PATH] = Buffer.from(JSON.stringify(checked));
  }
  const signer = asPrivateKey(signerPrivateKey, 'ed25519');
  if (!['universal', 'target-bound'].includes(deliveryMode)) fail('неверный delivery mode');
  if (exportMetadata && exportMetadata.deliveryMode !== deliveryMode) fail('delivery mode не совпадает с export metadata');
  const recipients = (recipientPublicKeys ?? (recipientPublicKey ? [recipientPublicKey] : [])).map(k => asPublicKey(k, 'x25519'));
  if ((deliveryMode === 'target-bound' && !recipients.length) || recipients.length > 16) fail('нужно от 1 до 16 ключей получателей');
  if (deliveryMode === 'universal' && recipients.length) fail('универсальный контейнер не должен иметь ключей получателей');
  const signerId = keyId(signer), contentKey = randomBytes(32), payloadNonce = randomBytes(12);
  const seen = new Set(), slots = [];
  for (const recipient of recipients) {
    const recipientId = keyId(recipient), idHex = recipientId.toString('hex');
    if (seen.has(idHex)) fail(`повтор ключа получателя ${idHex}`);
    seen.add(idHex);
    const ephemeral = generateKeyPairSync('x25519');
    const ephemeralDer = ephemeral.publicKey.export({ type: 'spki', format: 'der' });
    const salt = randomBytes(32), nonce = randomBytes(12);
    const wrapKey = deriveWrapKey(ephemeral.privateKey, recipient, salt, recipientId, signerId);
    const wrap = createCipheriv('aes-256-gcm', wrapKey, nonce, { authTagLength: TAG_SIZE });
    wrap.setAAD(slotAad(recipientId, signerId, createdAt, ephemeralDer), { plaintextLength: contentKey.length });
    const wrapped = Buffer.concat([wrap.update(contentKey), wrap.final(), wrap.getAuthTag()]);
    const slotHead = Buffer.alloc(24);
    recipientId.copy(slotHead, 0); slotHead.writeUInt16BE(ephemeralDer.length, 16);
    slotHead.writeUInt8(salt.length, 18); slotHead.writeUInt8(nonce.length, 19);
    slotHead.writeUInt16BE(wrapped.length, 20); slotHead.writeUInt16BE(0, 22);
    slots.push(Buffer.concat([slotHead, ephemeralDer, salt, nonce, wrapped]));
  }
  const headerBase = Buffer.alloc(40);
  signerId.copy(headerBase, 0); u64(createdAt).copy(headerBase, 16); payloadNonce.copy(headerBase, 24);
  headerBase.writeUInt16BE(slots.length, 36); headerBase.writeUInt16BE(0, 38);
  const header = Buffer.concat([headerBase, ...slots]);
  if (header.length > MAX_HEADER) fail('слишком большой заголовок');
  const inner = makeInner(payloadFiles, lim);
  const flags = deliveryMode === 'target-bound' ? KNOWN_FLAGS : FLAG_SIGNED;
  const prefix = makePrefix(flags, header.length, inner.length);
  const aad = Buffer.concat([prefix, header]);
  if (deliveryMode === 'universal') {
    payloadNonce.fill(0); // header already contains the same backing bytes
    const universalHeader = Buffer.from(header); universalHeader.fill(0, 24, 36);
    const universalPrefix = makePrefix(flags, universalHeader.length, inner.length);
    const signed = Buffer.concat([universalPrefix, universalHeader, inner]);
    const signature = sign(null, signed, signer);
    if (signature.length !== SIGNATURE_SIZE) fail('неожиданная длина подписи');
    const out = Buffer.concat([signed, signature]);
    if (out.length > lim.containerBytes) fail('контейнер превышает лимит');
    return out;
  }
  const cipher = createCipheriv('aes-256-gcm', contentKey, payloadNonce, { authTagLength: TAG_SIZE });
  cipher.setAAD(aad, { plaintextLength: inner.length });
  const ciphertext = Buffer.concat([cipher.update(inner), cipher.final()]);
  const tag = cipher.getAuthTag();
  const signed = Buffer.concat([aad, ciphertext, tag]);
  const signature = sign(null, signed, signer);
  if (signature.length !== SIGNATURE_SIZE) fail('неожиданная длина подписи');
  const out = Buffer.concat([signed, signature]);
  if (out.length > lim.containerBytes) fail('контейнер превышает лимит');
  return out;
}

function resolveSigner(trustedSigners, id) {
  const hex = id.toString('hex');
  let key = trustedSigners instanceof Map ? trustedSigners.get(hex) : trustedSigners?.[hex];
  if (!key && trustedSigners && !Array.isArray(trustedSigners)) {
    try { if (keyId(trustedSigners).equals(id)) key = trustedSigners; } catch { /* map/object path */ }
  }
  if (!key) fail(`неизвестный ключ издателя ${hex}`);
  key = asPublicKey(key, 'ed25519');
  if (!keyId(key).equals(id)) fail('идентификатор ключа издателя не совпадает');
  return key;
}

export function unpack(container, { recipientPrivateKey, trustedSigners, limits = {} } = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const buf = Buffer.from(container);
  if (buf.length > lim.containerBytes) fail('контейнер превышает лимит');
  if (buf.length < PREFIX_SIZE + 40 + SIGNATURE_SIZE || !buf.subarray(0, 8).equals(MAGIC)) fail('неверная сигнатура контейнера');
  if (buf.readUInt16BE(8) !== VERSION) fail('неподдерживаемая версия');
  const flags = buf.readUInt16BE(10);
  if (flags !== KNOWN_FLAGS && flags !== FLAG_SIGNED) fail('неподдерживаемые или отсутствующие флаги защиты');
  const encrypted = (flags & FLAG_ENCRYPTED) !== 0;
  const headerLength = buf.readUInt32BE(12), ciphertextLength = readU64(buf, 16);
  if (headerLength < 40 || headerLength > MAX_HEADER) fail('недопустимая длина заголовка');
  const tagLength = encrypted ? TAG_SIZE : 0;
  const expectedLength = PREFIX_SIZE + headerLength + ciphertextLength + tagLength + SIGNATURE_SIZE;
  if (expectedLength !== buf.length) fail('длина контейнера не совпадает с заголовком');
  const headerAt = PREFIX_SIZE, cipherAt = headerAt + headerLength, tagAt = cipherAt + ciphertextLength, sigAt = tagAt + tagLength;
  const header = buf.subarray(headerAt, cipherAt);
  const signerId = header.subarray(0, 16), createdAt = readU64(header, 16), payloadNonce = header.subarray(24, 36);
  const slotCount = header.readUInt16BE(36);
  if ((encrypted && !slotCount) || (!encrypted && slotCount) || slotCount > 16 || header.readUInt16BE(38) !== 0) fail('некорректное число получателей');
  const slots = []; let slotAt = 40;
  for (let i = 0; i < slotCount; i++) {
    if (slotAt + 24 > header.length) fail('обрезанный слот получателя');
    const recipientId = header.subarray(slotAt, slotAt + 16);
    const ephemeralLength = header.readUInt16BE(slotAt + 16), saltLength = header.readUInt8(slotAt + 18), nonceLength = header.readUInt8(slotAt + 19), wrappedLength = header.readUInt16BE(slotAt + 20);
    if (header.readUInt16BE(slotAt + 22) !== 0 || ephemeralLength < 32 || saltLength !== 32 || nonceLength !== 12 || wrappedLength !== 48) fail('некорректный слот получателя');
    slotAt += 24;
    const end = slotAt + ephemeralLength + saltLength + nonceLength + wrappedLength;
    if (end > header.length) fail('обрезанный слот получателя');
    const ephemeralDer = header.subarray(slotAt, slotAt + ephemeralLength); slotAt += ephemeralLength;
    const salt = header.subarray(slotAt, slotAt + saltLength); slotAt += saltLength;
    const nonce = header.subarray(slotAt, slotAt + nonceLength); slotAt += nonceLength;
    const wrapped = header.subarray(slotAt, slotAt + wrappedLength); slotAt += wrappedLength;
    slots.push({ recipientId, ephemeralDer, salt, nonce, wrapped });
  }
  if (slotAt !== header.length) fail('лишние данные в криптографическом заголовке');
  const signer = resolveSigner(trustedSigners, signerId);
  if (!verify(null, buf.subarray(0, sigAt), signer, buf.subarray(sigAt))) fail('цифровая подпись не прошла проверку');
  if (!encrypted) {
    if (!payloadNonce.equals(Buffer.alloc(12))) fail('универсальный контейнер содержит недопустимый nonce');
    const files = parseInner(buf.subarray(cipherAt, tagAt), lim);
    let exportMetadata = null;
    if (files[EXPORT_PATH]) {
      let raw;
      try { raw = JSON.parse(files[EXPORT_PATH].toString('utf8')); } catch { fail('export metadata не является JSON'); }
      delete files[EXPORT_PATH];
      exportMetadata = validateExportMetadata(raw, files);
      if (exportMetadata.deliveryMode !== 'universal') fail('delivery mode metadata не совпадает с контейнером');
    }
    return { files, exportMetadata, deliveryMode: 'universal', signerKeyId: signerId.toString('hex'), recipientKeyId: null, recipientKeyIds: [], createdAt };
  }
  const recipient = asPrivateKey(recipientPrivateKey, 'x25519');
  const ownId = keyId(recipient), slot = slots.find(x => x.recipientId.equals(ownId));
  if (!slot) fail('контейнер зашифрован для другого получателя');
  let ephemeral;
  try { ephemeral = createPublicKey({ key: slot.ephemeralDer, type: 'spki', format: 'der' }); } catch { fail('повреждён эфемерный ключ'); }
  if (ephemeral.asymmetricKeyType !== 'x25519') fail('эфемерный ключ имеет неверный тип');
  const wrapKey = deriveWrapKey(recipient, ephemeral, slot.salt, slot.recipientId, signerId);
  const unwrap = createDecipheriv('aes-256-gcm', wrapKey, slot.nonce, { authTagLength: TAG_SIZE });
  unwrap.setAAD(slotAad(slot.recipientId, signerId, createdAt, slot.ephemeralDer), { plaintextLength: 32 });
  unwrap.setAuthTag(slot.wrapped.subarray(32));
  let contentKey;
  try { contentKey = Buffer.concat([unwrap.update(slot.wrapped.subarray(0, 32)), unwrap.final()]); } catch { fail('не удалось раскрыть ключ содержимого'); }
  const decipher = createDecipheriv('aes-256-gcm', contentKey, payloadNonce, { authTagLength: TAG_SIZE });
  decipher.setAAD(buf.subarray(0, cipherAt), { plaintextLength: ciphertextLength });
  decipher.setAuthTag(buf.subarray(tagAt, sigAt));
  let inner;
  try { inner = Buffer.concat([decipher.update(buf.subarray(cipherAt, tagAt)), decipher.final()]); } catch { fail('расшифрование или проверка целостности не прошли'); }
  const files = parseInner(inner, lim);
  let exportMetadata = null;
  if (files[EXPORT_PATH]) {
    let raw;
    try { raw = JSON.parse(files[EXPORT_PATH].toString('utf8')); } catch { fail('export metadata не является JSON'); }
    delete files[EXPORT_PATH];
    exportMetadata = validateExportMetadata(raw, files);
  }
  if (exportMetadata && exportMetadata.deliveryMode !== 'target-bound') fail('delivery mode metadata не совпадает с контейнером');
  return { files, exportMetadata, deliveryMode: 'target-bound', signerKeyId: signerId.toString('hex'), recipientKeyId: ownId.toString('hex'), recipientKeyIds: slots.map(x => x.recipientId.toString('hex')), createdAt };
}

export function encodeCode(container) { return CODE_PREFIX + Buffer.from(container).toString('base64url'); }
export function decodeCode(code, limits = {}) {
  if (typeof code !== 'string' || !code.startsWith(CODE_PREFIX)) fail(`код должен начинаться с ${CODE_PREFIX}`);
  const encoded = code.slice(CODE_PREFIX.length);
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) fail('некорректный base64url-код');
  const max = ({ ...DEFAULT_LIMITS, ...limits }).containerBytes;
  if (encoded.length > Math.ceil(max * 4 / 3) + 4) fail('код превышает лимит');
  return Buffer.from(encoded, 'base64url');
}

export function isNoam2(data) {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '');
  return b.length >= MAGIC.length && b.subarray(0, MAGIC.length).equals(MAGIC);
}

export const isAge2 = isNoam2;
