// Экспорт чата агента: подписанный пакет (история + сводка) и ссылка-приглашение с QR.
// QR несёт только короткую ссылку (<=213 байт); сам пакет скачивается/передаётся отдельно.
import { createHash } from 'node:crypto';
import { signMsg } from './federation.mjs';
import { qrSvg } from './qr.mjs';
import { createPublicKey, verify } from 'node:crypto';

const fp = pubB64 => createHash('sha256').update(pubB64).digest('hex').slice(0, 16);

export function exportChat({ engine, agentId, identity, federation, room, baseUrl, role = 'member', now = Date.now }) {
  const a = engine.agent(agentId);
  if (!a) throw new Error('unknown agent');
  const body = {
    v: 1, agentId, exportedAt: now(), owner: fp(identity.publicKey),
    goal: a.goal, lastOrder: a.lastOrder || '—',
    history: a.history.map(h => ({ role: h.role, text: h.text })),
    notes: engine.memoryOf(agentId).list ? engine.memoryOf(agentId).list() : [],
  };
  const payload = JSON.stringify(body);
  const pkg = { payload, sig: signMsg(identity.privateKey, payload), publicKey: identity.publicKey };
  const token = federation.invite({ room, role });
  const link = `${baseUrl.replace(/\/$/, '')}/join#t=${token}&k=${fp(identity.publicKey)}`;
  return { pkg, link, svg: qrSvg(link) };
}

// Импорт: проверка подписи и отпечатка владельца (если ожидается конкретный).
export function verifyPackage(pkg, { expectOwner } = {}) {
  let ok = false;
  try { ok = verify(null, Buffer.from(pkg.payload), createPublicKey({ key: Buffer.from(pkg.publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(pkg.sig, 'base64')); } catch {}
  if (!ok) return { ok: false, reason: 'bad_signature' };
  const body = JSON.parse(pkg.payload);
  if (body.owner !== fp(pkg.publicKey)) return { ok: false, reason: 'owner_mismatch' };
  if (expectOwner && expectOwner !== body.owner) return { ok: false, reason: 'unexpected_owner' };
  return { ok: true, body };
}
