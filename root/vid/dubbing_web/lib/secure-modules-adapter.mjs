import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey, createPublicKey } from 'node:crypto';
const { decodeCode, isAge2, keyId, pack, unpack } = await import(process.env.NOA_AGE2_MODULE || '/opt/noa/noa-engine/src/age2.js');

const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

function privateFile(file) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error(`AGE2: ключ не является файлом: ${file}`);
  if ((st.mode & 0o077) !== 0) throw new Error(`AGE2: приватный ключ должен иметь режим 0600: ${file}`);
  return fs.readFileSync(file);
}

function publicFile(file) { return fs.readFileSync(file); }

function trustedSignerMap(publicKeys) {
  const out = new Map();
  for (const source of publicKeys) {
    const key = createPublicKey(source);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('AGE2: trusted signer должен быть Ed25519');
    out.set(keyId(key).toString('hex'), key);
  }
  return out;
}

export function loadKeyring(keyDir) {
  const file = name => path.join(keyDir, name);
  const signerPrivateKey = privateFile(file('export-signer-private.pem'));
  const ownSignerPublic = publicFile(file('export-signer-public.pem'));
  const recipientPrivateKey = privateFile(file('platform-recipient-private.pem'));
  const platformPublic = publicFile(file('platform-recipient-public.pem'));
  const recoveryPublic = publicFile(file('robert-recovery-public.pem'));
  const signerPrivate = createPrivateKey(signerPrivateKey), recipientPrivate = createPrivateKey(recipientPrivateKey);
  if (signerPrivate.asymmetricKeyType !== 'ed25519') throw new Error('AGE2: export signer private key должен быть Ed25519');
  if (recipientPrivate.asymmetricKeyType !== 'x25519') throw new Error('AGE2: platform recipient private key должен быть X25519');
  if (!keyId(createPublicKey(signerPrivate)).equals(keyId(ownSignerPublic))) throw new Error('AGE2: export signer public/private key не образуют пару');
  if (!keyId(createPublicKey(recipientPrivate)).equals(keyId(platformPublic))) throw new Error('AGE2: platform recipient public/private key не образуют пару');
  const recoveryKey = createPublicKey(recoveryPublic);
  if (recoveryKey.asymmetricKeyType !== 'x25519') throw new Error('AGE2: owner recovery public key должен быть X25519');
  if (keyId(platformPublic).equals(keyId(recoveryKey))) throw new Error('AGE2: recovery key должен отличаться от platform key');
  const exportRecipientPublicKeys = [
    platformPublic,
    recoveryPublic,
  ];
  // Дополнительные получатели (публичные X25519 других инстансов платформы, напр. VPS2) — только добавление.
  const extraRecipDir = file('extra-recipients');
  if (fs.existsSync(extraRecipDir)) {
    const seen = new Set(exportRecipientPublicKeys.map(k => keyId(createPublicKey(k)).toString('hex')));
    for (const x of fs.readdirSync(extraRecipDir).filter(n => n.endsWith('.pem')).sort()) {
      const pub = publicFile(path.join(extraRecipDir, x));
      const k = createPublicKey(pub);
      if (k.asymmetricKeyType !== 'x25519') throw new Error('AGE2: extra recipient должен быть X25519');
      const id = keyId(k).toString('hex');
      if (seen.has(id)) continue;
      seen.add(id);
      exportRecipientPublicKeys.push(pub);
    }
  }
  const trustDir = file('trusted-signers');
  const extra = fs.existsSync(trustDir)
    ? fs.readdirSync(trustDir).filter(x => x.endsWith('.pem')).sort().map(x => publicFile(path.join(trustDir, x)))
    : [];
  return { signerPrivateKey, recipientPrivateKey, exportRecipientPublicKeys, trustedSigners: trustedSignerMap([ownSignerPublic, ...extra]), ownSignerKeyId: keyId(ownSignerPublic).toString('hex') };
}

function readInstalled(root) {
  const files = Object.create(null);
  const visit = rel => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`AGE2: симлинк в установленном модуле запрещён: ${name}`);
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files[name] = fs.readFileSync(path.join(root, name));
      else throw new Error(`AGE2: специальный файл запрещён: ${name}`);
    }
  };
  visit(''); return files;
}

// Человеческие тексты вместо криптических ошибок NOAM2 (P1 22.10.2026).
function humanizeAge2Error(e) {
  const m = String(e?.message ?? e);
  let text = null;
  if (m.includes('зашифрован для другого получателя')) text = 'Этот код выпущен другой сетью и зашифрован под её ключи, поэтому эта сеть не может его открыть. Выпустите код в режиме «универсальный» или установите модуль в сети-источнике.';
  else if (m.includes('неизвестный ключ издателя')) text = 'Код подписан издателем, которого эта сеть не знает. Добавьте публичный ключ подписи издателя в доверенные.';
  else if (m.includes('цифровая подпись не прошла')) text = 'Подпись кода не прошла проверку: код повреждён или изменён. Скопируйте код заново целиком.';
  else if (m.includes('расшифрование или проверка целостности') || m.includes('длина контейнера')) text = 'Код повреждён или обрезан. Скопируйте код заново целиком.';
  if (!text) return e;
  const err = new Error(text); err.cause = e; err.code = 'AGE2_USER'; return err;
}

const trustedKnown = (ts, id) => ts instanceof Map ? ts.has(id) : !!ts?.[id];

// Temporary integration seam: AGE2 is the only exported format. AGE1 remains
// import-only. The legacy ZIP conversion exists solely in memory so the current
// engine can install files without a production core edit in the first rollout.
export function secureModulesAdapter(base, { home, keyring, zipPack, exportIssuer, allowLegacyImport = true } = {}) {
  if (!base?.install || !base?.exportModule) throw new Error('AGE2: нужен экземпляр createModules');
  if (!home || !keyring || typeof zipPack !== 'function') throw new Error('AGE2: неполная конфигурация адаптера');
  return Object.assign(Object.create(base), base, {
    inspectArtifact(input) {
      let source = input;
      if (typeof source === 'string' && source.startsWith('AGE2.')) source = decodeCode(source);
      if (!Buffer.isBuffer(source) || !isAge2(source)) return null;
      let opened;
      try { opened = unpack(source, { recipientPrivateKey: keyring.recipientPrivateKey, trustedSigners: keyring.trustedSigners }); }
      catch (e) { throw humanizeAge2Error(e); }
      if (!opened.exportMetadata) throw new Error('AGE2: контейнер не содержит export metadata');
      const own = opened.signerKeyId === keyring.ownSignerKeyId;
      return { files: opened.files, transport: 'AGE2', exportPolicy: opened.exportMetadata.policy, deliveryMode: opened.exportMetadata.deliveryMode, signerKeyId: opened.signerKeyId, own, trusted: own || trustedKnown(keyring.trustedSigners, opened.signerKeyId) };
    },
    async install(input, options) {
      let source = input;
      if (typeof source === 'string' && source.startsWith('AGE2.')) source = decodeCode(source);
      if (Buffer.isBuffer(source) && isAge2(source)) {
        const opened = this.inspectArtifact(source);
        const result = await base.install(zipPack(opened.files), options);
        return { ...result, transport: opened.transport, exportPolicy: opened.exportPolicy, deliveryMode: opened.deliveryMode, signerKeyId: opened.signerKeyId };
      }
      if (!allowLegacyImport) throw new Error('AGE2: импорт AGE1 отключён');
      return { ...await base.install(source, options), transport: 'AGE1-legacy' };
    },
    async exportModule(id, { policy = 'reusable' } = {}) {
      if (!ID.test(id)) throw new Error('AGE2: недопустимый id модуля');
      await exportIssuer?.assertCanExport?.(id);
      const root = path.join(home, 'modules', id);
      if (!fs.existsSync(root)) throw new Error(`Модуль не найден: ${id}`);
      if (!exportIssuer?.prepare || !exportIssuer?.record) throw new Error('AGE2: export registry не настроен');
      const files = readInstalled(root), exportMetadata = await exportIssuer.prepare(files, { policy });
      const container = pack(files, { ...(exportMetadata.deliveryMode === 'target-bound' ? { recipientPublicKeys: keyring.exportRecipientPublicKeys } : {}), signerPrivateKey: keyring.signerPrivateKey, exportMetadata });
      await exportIssuer.record(exportMetadata); // one-time lock only after successful container construction
      return container;
    },
  });
}
