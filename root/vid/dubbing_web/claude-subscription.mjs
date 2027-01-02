import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
const allowedHosts = ['claude.com', 'anthropic.com'];
const ATTEMPT_TTL = 30 * 60_000;

export function subscriptionUrl(output) {
  return String(output || '').match(/https:\/\/[^\s\u0007\u001b]+/g)?.find(value => {
    try { const url = new URL(value); return allowedHosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`)); }
    catch { return false; }
  }) || '';
}

export function subscriptionToken(output) {
  const plain = String(output || '').replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
  return plain.match(/sk-ant-oat01-[A-Za-z0-9_-]{64,200}/)?.[0] || '';
}

const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const defaultRun = (file, args, options = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: options.timeout ?? 15_000, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
    if (error) { error.stdout = stdout; error.stderr = stderr; reject(error); }
    else resolve({ stdout, stderr });
  });
});

export function createClaudeSubscription({
  binary = process.env.CLAUDE_BIN || '/root/.local/bin/claude',
  tokenFile = process.env.CLAUDE_OAUTH_TOKEN_FILE || '/root/.config/noa/claude-oauth-token-2',
  attemptFile = process.env.CLAUDE_OAUTH_ATTEMPT_FILE || '/root/.config/noa/claude-oauth-attempt.json',
  logFile = process.env.CLAUDE_OAUTH_LOG_FILE || '/root/.config/noa/claude-oauth-session.log',
  tmux = process.env.TMUX_BIN || '/usr/bin/tmux', session = process.env.CLAUDE_OAUTH_TMUX_SESSION || 'claude-oauth-web',
  home = '/root', configDir = process.env.CLAUDE_CONFIG_DIR || '/root/.claude', runImpl = defaultRun,
} = {}) {
  let attempt = null;
  const mask = text => String(text || '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-***')
    .replace(/[A-Za-z0-9_-]{30,}#[A-Za-z0-9_-]+/g, '<код скрыт>');
  const publicAttempt = () => attempt ? {
    status: attempt.status,
    ...(attempt.url ? { url: attempt.url } : {}),
    ...(attempt.message ? { message: attempt.message } : {}),
  } : null;
  const configured = async () => { try { return (await readFile(tokenFile, 'utf8')).trim().length > 40; } catch { return false; } };
  const sessionExists = async () => { try { await runImpl(tmux, ['has-session', '-t', session]); return true; } catch { return false; } };
  async function saveToken(token) {
    await mkdir(path.dirname(tokenFile), { recursive: true, mode: 0o700 });
    const temporary = `${tokenFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${token}\n`, { mode: 0o600 });
    await rename(temporary, tokenFile);
  }
  async function persist() {
    if (!attempt) return;
    await mkdir(path.dirname(attemptFile), { recursive: true, mode: 0o700 });
    const temporary = `${attemptFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(attempt), { mode: 0o600 });
    await rename(temporary, attemptFile);
  }
  async function restore() {
    if (attempt) return;
    try {
      const saved = JSON.parse(await readFile(attemptFile, 'utf8'));
      if (saved?.url && saved?.createdAt && Date.now() - saved.createdAt < ATTEMPT_TTL) attempt = saved;
    } catch {}
  }
  async function output() { try { return await readFile(logFile, 'utf8'); } catch { return ''; } }
  async function cleanupSession() {
    if (await sessionExists()) await runImpl(tmux, ['kill-session', '-t', session]).catch(() => {});
    await Promise.all([rm(logFile, { force: true }), rm(attemptFile, { force: true })]);
  }
  async function inspect() {
    await restore();
    if (!attempt) return;
    const text = await output();
    const token = subscriptionToken(text);
    if (token) {
      await saveToken(token);
      await cleanupSession();
      attempt = { status: 'complete', message: 'Подписка Claude Code подключена. Токен создан самим Claude Code и сохранён.', createdAt: Date.now() };
      return;
    }
    const url = subscriptionUrl(text);
    if (url && !attempt.url) { attempt.url = url; attempt.status = 'pending'; await persist(); }
    if (!(await sessionExists()) && ['starting', 'pending', 'verifying'].includes(attempt.status)) {
      const tail = mask(text).trim().split('\n').slice(-5).join(' ').slice(-300);
      attempt.status = 'failed';
      attempt.message = `Claude Code не завершил подключение.${tail ? ` Последний вывод: ${tail}` : ''}`;
      await persist();
    }
  }
  async function begin() {
    await inspect();
    if (attempt?.url && ['pending', 'verifying'].includes(attempt.status) && await sessionExists()) return { attempt: publicAttempt() };
    await cleanupSession();
    await mkdir(path.dirname(logFile), { recursive: true, mode: 0o700 });
    await writeFile(logFile, '', { mode: 0o600 });
    const command = `umask 077; exec env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN HOME=${quote(home)} CLAUDE_CONFIG_DIR=${quote(configDir)} ${quote(binary)} setup-token 2>&1 | tee ${quote(logFile)}`;
    await runImpl(tmux, ['new-session', '-d', '-s', session, command]);
    attempt = { status: 'starting', createdAt: Date.now(), message: 'Создаю ссылку Claude.ai…' };
    await persist();
    for (let i = 0; i < 20; i++) {
      await inspect();
      if (attempt?.url || attempt?.status === 'failed') break;
      await wait(250);
    }
    if (!attempt?.url) fail(503, attempt?.message || 'Claude Code не выдал ссылку входа.');
    return { attempt: publicAttempt() };
  }
  async function submit(code) {
    const temporary = `${attemptFile}.${randomUUID()}.code`;
    await writeFile(temporary, code, { mode: 0o600 });
    try {
      await runImpl(tmux, ['load-buffer', '-b', 'claude-oauth-code', temporary]);
      await runImpl(tmux, ['paste-buffer', '-d', '-b', 'claude-oauth-code', '-t', session]);
      await runImpl(tmux, ['send-keys', '-t', session, 'Enter']);
    } finally { await rm(temporary, { force: true }); }
  }
  return {
    async status() { await inspect(); return { provider: 'anthropic', kind: 'subscription', configured: await configured(), attempt: publicAttempt() }; },
    begin,
    async complete(code) {
      await inspect();
      if (!attempt?.url || !['pending', 'verifying'].includes(attempt.status) || !(await sessionExists())) fail(409, 'Нет активного подключения Claude Code. Начните заново.');
      if (typeof code !== 'string' || !code.trim() || code.length > 4000 || /[\r\n]/.test(code)) fail(400, 'Введите код со страницы Claude.ai.');
      const expected = new URL(attempt.url).searchParams.get('state');
      const [, supplied] = code.trim().split('#');
      if (!supplied || supplied !== expected) fail(409, 'Код выдан для другой сессии входа. Откройте актуальную ссылку из панели.');
      await submit(code.trim());
      attempt.status = 'verifying'; attempt.message = 'Claude Code проверяет код…'; await persist();
      for (let i = 0; i < 30; i++) { await wait(250); await inspect(); if (attempt.status !== 'verifying') break; }
      return { attempt: publicAttempt(), verified: attempt.status === 'complete' };
    },
    async cancel() { await cleanupSession(); attempt = null; return { cancelled: true }; },
  };
}
