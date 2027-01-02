import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const sessionPattern = /^ses[a-zA-Z0-9_-]{3,200}$/;
const requestPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function createFcmTokensStore({ file = '/root/.config/noa/fcm-targets.json' } = {}) {
  let mutation = Promise.resolve();
  async function load() {
    try {
      const value = JSON.parse(await readFile(file, 'utf8'));
      return { targets: value.targets && typeof value.targets === 'object' ? value.targets : {}, sent: value.sent && typeof value.sent === 'object' ? value.sent : {} };
    } catch (error) { if (error.code === 'ENOENT') return { targets: {}, sent: {} }; throw error; }
  }
  async function save(value) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  }
  function serialize(fn) { const next = mutation.then(async () => { const value = await load(); const result = await fn(value); await save(value); return result; }); mutation = next.catch(() => {}); return next; }
  return {
    validateSession(id) { return sessionPattern.test(id || ''); },
    validateRequest(id) { return requestPattern.test(id || ''); },
    async upsert(sessionId, token) {
      if (!sessionPattern.test(sessionId || '') || typeof token !== 'string' || !token.trim() || token.length > 4096) throw Object.assign(new Error('Некорректная регистрация push.'), { status: 400 });
      return serialize(value => { value.targets[sessionId] = { token: token.trim(), updated_at: new Date().toISOString() }; return { registered: true, session_id: sessionId }; });
    },
    async target(sessionId) { if (!sessionPattern.test(sessionId || '')) return null; return (await load()).targets[sessionId]?.token || null; },
    // Drop a token Google reports as NotRegistered/invalid (404), so a dead device stops masking the real reason sends fail.
    async clear(sessionId) {
      if (!sessionPattern.test(sessionId || '')) return false;
      return serialize(value => { const had = Boolean(value.targets[sessionId]); delete value.targets[sessionId]; return had; });
    },
    async sent(requestId) { return (await load()).sent[requestId] || null; },
    async record(requestId, sessionId, result) {
      return serialize(value => {
        if (value.sent[requestId]) return value.sent[requestId];
        value.sent[requestId] = { session_id: sessionId, name: result.name, sent_at: new Date().toISOString() };
        const entries = Object.entries(value.sent).slice(-200); value.sent = Object.fromEntries(entries);
        return value.sent[requestId];
      });
    },
    async mode() { try { return (await stat(file)).mode & 0o777; } catch { return null; } },
  };
}
