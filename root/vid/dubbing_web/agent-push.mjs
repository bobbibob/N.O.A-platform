// Separate push tool for agents to send blocking questions to owner.
// Built on top of existing FCM/webpush; access only for agents with explicit grant.

import { readFile, writeFile, rename } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { configured, publicOrigin } from './netconfig.mjs';

const GRANT_FILE = '/root/.config/noa/agent-push-grants.json';
const LOG_FILE = '/root/.config/noa/agent-push-log.jsonl';

function containsSecret(text) {
  const lower = String(text || '').toLowerCase();
  for (const pattern of [
    /sk-[a-zA-Z0-9_-]{20,}/g,
    /gh[pousr]_[a-zA-Z0-9]{20,}/g,
    /glpat-[a-zA-Z0-9_-]{20,}/g,
    /xox[baprs]-[a-zA-Z0-9-]{10,}/g,
    /ya29\.[a-zA-Z0-9_-]{20,}/g,
    /[a-f0-9]{32,}/g,
  ]) {
    if (pattern.test(lower)) return true;
  }
  for (const key of ['password', 'secret', 'token', 'key', 'auth', 'credential', 'api_key', 'apikey']) {
    if (new RegExp(`\\b${key}\\s*[:=]\\s*[\\w\\-._~+/]{8,}`, 'i').test(text.toLowerCase())) return true;
  }
  return false;
}

function checkGrant(grantsCache, agentId) {
  if (grantsCache.revoked[agentId]) return { ok: false, reason: 'grant_revoked' };
  const grant = grantsCache.grants[agentId];
  if (!grant) return { ok: false, reason: 'no_grant' };
  if (grant.expiresAt && grant.expiresAt < Date.now()) return { ok: false, reason: 'grant_expired' };
  return { ok: true, grant };
}

export function createAgentPush({
  webPush,
  maxPerAgentPerDay = 10,
  grantsFile = GRANT_FILE,
  logFile = LOG_FILE,
} = {}) {
  let grantsCache = { grants: {}, revoked: {} };

  (async () => {
    try {
      const data = JSON.parse(await readFile(grantsFile, 'utf8'));
      if (data.grants) grantsCache.grants = data.grants;
      if (data.revoked) grantsCache.revoked = data.revoked;
    } catch {}
  })();

  async function send(agentId, payload, { dryRun = false } = {}) {
    const grantCheck = checkGrant(grantsCache, agentId);
    if (!grantCheck.ok) return { ok: false, error: grantCheck.reason };

    const { title, body, reason, options, requestId } = payload || {};
    if (!title || typeof title !== 'string' || !title.trim() || title.length > 200) {
      return { ok: false, error: 'title_required_1_200' };
    }
    if (!body || typeof body !== 'string' || !body.trim() || body.length > 1000) {
      return { ok: false, error: 'body_required_1_1000' };
    }
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      return { ok: false, error: 'reason_required' };
    }
    const opts = options || [];
    if (!Array.isArray(opts) || opts.length < 1 || opts.length > 5) {
      return { ok: false, error: 'options_1_to_5' };
    }
    for (const opt of opts) {
      if (typeof opt !== 'string' || !opt.trim() || opt.length > 50) {
        return { ok: false, error: 'option_invalid' };
      }
    }
    if (!requestId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)) {
      return { ok: false, error: 'request_id_invalid' };
    }

    const fullText = `${title} ${body} ${JSON.stringify(options || [])}`;
    if (containsSecret(fullText)) {
      return { ok: false, error: 'secret_detected' };
    }

    let logContent = '';
    try { logContent = await readFile(logFile, 'utf8'); } catch {}
    const lines = logContent.trim().split('\n').filter(Boolean);

    let agentCount = 0;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.agentId === agentId && entry.at > Date.now() - 24 * 3600 * 1000) agentCount++;
      } catch {}
    }
    if (!dryRun && agentCount >= maxPerAgentPerDay) {
      return { ok: false, error: 'rate_limit_exceeded' };
    }

    const hash = createHash('sha256').update(`${agentId}|${title}|${body}`).digest('hex').slice(0, 32);
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.hash === hash && entry.at > Date.now() - 60 * 60 * 1000) {
          return { ok: false, error: 'duplicate' };
        }
      } catch {}
    }

    if (dryRun) {
      return { ok: true, dryRun: true, hash, wouldSend: true };
    }

    let webSent = 0;
    if (webPush) {
      const webResult = await webPush.send(`agent-push-${agentId}`, {
        title: `[Agent ${agentId}] ${title}`,
        body,
        data: { reason, options: options || [], agentId, requestId, url: publicOrigin() ? `${publicOrigin()}/agent-push/${randomUUID()}` : undefined },
      });
      webSent = webResult.sent;
    }

    const logEntry = { agentId, title, body, options: options || [], reason, requestId, hash, webSent, at: Date.now() };
    await writeFile(logFile, JSON.stringify(logEntry) + '\n', { flag: 'a', mode: 0o600 }).catch(() => {});

    return { ok: true, sent: true, webSent, hash, requestId };
  }

  return {
    send,

    grant: async (agentId, grantedBy, reason, expiresInMs = 30 * 24 * 3600 * 1000) => {
      if (!/^ses_[a-zA-Z0-9_-]{1,200}$/.test(agentId)) throw new Error('invalid_agent_id');
      if (!reason || typeof reason !== 'string') throw new Error('reason_required');
      const expiresAt = Date.now() + expiresInMs;
      grantsCache.grants[agentId] = { grantedBy, reason, grantedAt: Date.now(), expiresAt };
      delete grantsCache.revoked[agentId];
      await writeFile(`${grantsFile}.tmp`, JSON.stringify({ grants: grantsCache.grants, revoked: grantsCache.revoked, updated: Date.now() }, null, 2), { mode: 0o600 });
      await rename(`${grantsFile}.tmp`, grantsFile);
      return { ok: true, agentId, expiresAt };
    },

    revoke: async (agentId, revokedBy, reason) => {
      if (!/^ses_[a-zA-Z0-9_-]{1,200}$/.test(agentId)) throw new Error('invalid_agent_id');
      delete grantsCache.grants[agentId];
      grantsCache.revoked[agentId] = { revokedBy, reason, revokedAt: Date.now() };
      await writeFile(`${grantsFile}.tmp`, JSON.stringify({ grants: grantsCache.grants, revoked: grantsCache.revoked, updated: Date.now() }, null, 2), { mode: 0o600 });
      await rename(`${grantsFile}.tmp`, grantsFile);
      return { ok: true };
    },

    listGrants: async () => ({ grants: grantsCache.grants, revoked: grantsCache.revoked }),

    checkGrant: (agentId) => checkGrant(grantsCache, agentId),

    dryRun: async (agentId, payload) => send(agentId, payload, { dryRun: true }),
  };
}
