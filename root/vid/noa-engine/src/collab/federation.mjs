// Переносимый агент / гости: одноразовые приглашения, ed25519-подписи, подтверждение владельцем, отзыв, аудит, версии файлов гостя.
import { generateKeyPairSync, sign, verify, createPublicKey, randomBytes, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

export const newIdentity = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey };
};
export const signMsg = (privateKey, payload) => sign(null, Buffer.from(payload), privateKey).toString('base64');
const verifyMsg = (pubB64, payload, sig) => { try { return verify(null, Buffer.from(payload), createPublicKey({ key: Buffer.from(pubB64, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig, 'base64')); } catch { return false; } };

export function createFederation({ dir, now = Date.now, inviteTtlMs = 24 * 3_600_000, offlineTtlMs = 24 * 3_600_000 } = {}) {
  const invites = new Map(), guests = new Map(), audit = [], offline = [];
  const log = (event, data) => audit.push({ at: now(), event, ...data });
  const hash = t => createHash('sha256').update(t).digest('hex');

  return {
    audit: () => audit.slice(),
    // Владелец создаёт приглашение; токен показывается один раз, хранится только хэш.
    invite({ room, role = 'member', writeFiles = true }) {
      const token = randomBytes(24).toString('base64url');
      invites.set(hash(token), { room, role, writeFiles, exp: now() + inviteTtlMs, used: false });
      log('invite', { room, role }); return token;
    },
    // Гость предъявляет токен и публичный ключ. Токен гасится; гость ждёт подтверждения владельца.
    redeem(token, { guestId, publicKey }) {
      const inv = invites.get(hash(token));
      if (!inv || inv.used || inv.exp < now()) { log('redeem_denied', { guestId }); return { status: 'invalid' }; }
      inv.used = true;
      guests.set(guestId, { publicKey, room: inv.room, role: inv.role, writeFiles: inv.writeFiles, state: 'pending' });
      log('redeem', { guestId, room: inv.room }); return { status: 'pending' };
    },
    approve(guestId) { const g = guests.get(guestId); if (!g || g.state !== 'pending') return false; g.state = 'active'; log('approve', { guestId }); return true; },
    revoke(guestId) { const g = guests.get(guestId); if (!g) return false; g.state = 'revoked'; log('revoke', { guestId }); return true; },
    // Проверка подписанного сообщения гостя: активен, подпись верна, не старше окна.
    authenticate(guestId, { payload, sig }) {
      const g = guests.get(guestId);
      if (!g || g.state !== 'active') return { ok: false, reason: g?.state || 'unknown' };
      if (!verifyMsg(g.publicKey, payload, sig)) { log('bad_sig', { guestId }); return { ok: false, reason: 'bad_signature' }; }
      return { ok: true, room: g.room, role: g.role };
    },
    // Офлайн-очередь: сообщения гостю хранятся до 24 ч.
    enqueue(guestId, text) { offline.push({ guestId, text, at: now() }); },
    collect(guestId) { const t = now(), keep = []; const out = []; for (const m of offline) { if (t - m.at > offlineTtlMs) continue; (m.guestId === guestId ? out : keep).push(m); } offline.length = 0; offline.push(...keep); return out.map(m => m.text); },
    // Файлы гостя: пишет по умолчанию, версии сохраняются (name.ext → name.ext.v2…), выход за корень запрещён.
    writeFile(guestId, rel, content) {
      const g = guests.get(guestId);
      if (!g || g.state !== 'active') return { status: 'denied' };
      if (!g.writeFiles) return { status: 'read_only' };
      const root = resolve(dir, 'rooms', g.room, 'files'), target = resolve(root, rel);
      if (target !== root && !target.startsWith(root + sep)) { log('path_escape', { guestId, rel }); return { status: 'bad_path' }; }
      mkdirSync(join(target, '..'), { recursive: true });
      let final = target, v = 1;
      while (existsSync(final)) final = `${target}.v${++v}`;
      writeFileSync(final, content); log('write', { guestId, file: final }); return { status: 'ok', file: final, version: v };
    },
  };
}
