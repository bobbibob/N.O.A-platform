import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';

// Only the separately authenticated terminal route may call this root shell.
// Executable, account and environment are fixed; the command text is intentionally a shell program.
export function createIsolatedTerminal({ secretFile = '/root/.config/noa/terminal-access-key', runner = spawn, now = Date.now } = {}) {
  let secret;
  try { secret = readFileSync(secretFile, 'utf8').trim(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (secret && !/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invalid terminal secret');
  const tokens = new Map(), attempts = new Map();
  let running = false;
  const equal = (a, b) => { const x = Buffer.from(a || ''), y = Buffer.from(b || ''); return x.length === y.length && timingSafeEqual(x, y); };
  return {
    enabled: Boolean(secret),
    unlock(key, ip) {
      if (!secret) return { status: 503, error: 'Терминал не настроен.' };
      const rate = attempts.get(ip) || { count: 0, until: now() + 15 * 60_000 };
      if (rate.until < now()) { rate.count = 0; rate.until = now() + 15 * 60_000; }
      if (rate.count >= 5) return { status: 429, error: 'Слишком много попыток. Повторите позже.' };
      if (!equal(key, secret)) { rate.count++; attempts.set(ip, rate); return { status: 403, error: 'Неверный секрет терминала.' }; }
      attempts.delete(ip);
      const token = randomBytes(32).toString('hex');
      tokens.set(token, now() + 20 * 60_000);
      return { status: 200, token, expires_in: 1200 };
    },
    allowed(token) { const expiry = tokens.get(token); if (!expiry || expiry <= now()) { tokens.delete(token); return false; } return true; },
    lock(token) { tokens.delete(token); },
    async run(token, command) {
      if (!this.allowed(token)) return { status: 403, error: 'Откройте отдельный доступ к терминалу.' };
      if (typeof command !== 'string' || !command.trim() || command.length > 4000 || command.includes('\0')) return { status: 400, error: 'Укажите команду до 4000 символов.' };
      if (running) return { status: 409, error: 'Другая команда ещё выполняется.' };
      running = true;
      try {
      const output = await new Promise(resolve => {
        const child = runner('/bin/bash', ['--noprofile', '--norc', '-lc', command], { cwd: '/root', env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/root', USER: 'root', LOGNAME: 'root', LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        let stdout = '', stderr = '', size = 0, truncated = false, timedOut = false, done = false;
        const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, 20_000);
        const append = (type, chunk) => {
          const room = Math.max(0, 65_536 - size), text = chunk.toString('utf8');
          if (text.length > room) truncated = true;
          const next = text.slice(0, room); size += next.length;
          if (type === 'stdout') stdout += next; else stderr += next;
        };
        child.stdout?.on('data', chunk => append('stdout', chunk));
        child.stderr?.on('data', chunk => append('stderr', chunk));
        const finish = (code, error) => { if (done) return; done = true; clearTimeout(timer); resolve({ status: error ? 503 : 200, stdout, stderr, code, truncated, timed_out: timedOut, ...(error ? { error: 'Команда не запущена.' } : {}) }); };
        child.on('error', error => finish(null, error)); child.on('close', code => finish(code));
      });
      // Audit metadata only: commands may contain secrets and must not be copied to logs.
      await appendFile('/root/.config/noa/terminal-audit.jsonl', JSON.stringify({ at: new Date(now()).toISOString(), command_sha256: createHash('sha256').update(command).digest('hex'), exit: output.code, timeout: output.timed_out }) + '\n', { mode: 0o600 }).catch(() => {});
      return output;
      } finally { running = false; }
    },
  };
}
