import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const shellId = /^term_[a-f0-9]{12}$/;

// Persistent interactive tmux windows. Window 0 is always the existing coordinator
// OpenCode session; additional validated windows are ordinary interactive shells.
export function createAlinaTerminal({ sessionId, session = 'main', socket = 'alina-web-opencode', workdir = '/opt/noa', now = Date.now, runTmux = null, maxShells = 4 } = {}) {
  const validSession = /^ses_[a-zA-Z0-9]+$/.test(sessionId || '');
  const tokens = new Map();
  let mutation = Promise.resolve();
  const tmux = runTmux || (args => new Promise(resolve => {
    execFile('tmux', args, { timeout: 10_000, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  }));
  const args = value => ['-L', socket, ...value];
  const target = index => `${session}:${index}`;
  async function ensureSession() {
    if (!validSession) return false;
    const found = await tmux(args(['has-session', '-t', session]));
    if (!found.error) return true;
    const created = await tmux(args(['new-session', '-d', '-s', session, '-n', 'opencode', '-c', workdir, '-x', '120', '-y', '30', `exec opencode --session ${sessionId}`]));
    if (created.error) return false;
    await tmux(args(['set-window-option', '-t', `${session}:0`, 'automatic-rename', 'off']));
    return true;
  }
  async function shellWindows() {
    if (!await ensureSession()) throw new Error('Живая сессия не запущена.');
    const result = await tmux(args(['list-windows', '-t', session, '-F', '#{@alina-terminal-id}\t#{window_index}']));
    if (result.error) throw new Error('Не удалось прочитать вкладки терминала.');
    return result.stdout.split('\n').filter(Boolean).map(line => line.split('\t')).filter(([id]) => shellId.test(id)).map(([id, index]) => ({ id, index, title: `Терминал ${id.slice(-4)}`, closable: true }));
  }
  const publicTab = ({ index, ...tab }) => tab;
  const tabs = async () => [{ id: 'opencode', title: 'OpenCode · координатор', closable: false }, ...(await shellWindows()).map(publicTab)];
  function validId(id) { return id === 'opencode' || shellId.test(id || ''); }
  function serialize(fn) { const next = mutation.then(fn); mutation = next.catch(() => {}); return next; }
  return {
    enabled: validSession,
    unlock() {
      const time = now();
      for (const [key, expiry] of tokens) if (expiry <= time) tokens.delete(key);
      while (tokens.size >= 32) tokens.delete(tokens.keys().next().value);
      const token = randomBytes(32).toString('hex');
      tokens.set(token, time + 20 * 60_000);
      return { status: 200, token, expires_in: 1200 };
    },
    allowed(token) { const expiry = tokens.get(token); if (!expiry || expiry <= now()) { tokens.delete(token); return false; } return true; },
    lock(token) { tokens.delete(token); },
    async list(token) {
      if (!this.allowed(token)) return { status: 403, error: 'Откройте отдельный доступ к терминалу.' };
      try { return { status: 200, tabs: await tabs() }; }
      catch (error) { return { status: 503, error: error.message }; }
    },
    async create(token) {
      if (!this.allowed(token)) return { status: 403, error: 'Откройте отдельный доступ к терминалу.' };
      return serialize(async () => {
        let existing;
        try { existing = await shellWindows(); } catch (error) { return { status: 503, error: error.message }; }
        if (existing.length >= maxShells) return { status: 429, error: `Можно открыть не более ${maxShells} дополнительных терминалов.` };
        const id = `term_${randomBytes(6).toString('hex')}`;
        const created = await tmux(args(['new-window', '-d', '-t', session, '-n', id, '-c', workdir]));
        if (created.error) return { status: 503, error: 'Не удалось создать терминальную вкладку.' };
        await tmux(args(['set-window-option', '-t', `${session}:${id}`, 'automatic-rename', 'off']));
        await tmux(args(['set-window-option', '-t', `${session}:${id}`, '@alina-terminal-id', id]));
        return { status: 201, tab: { id, title: `Терминал ${id.slice(-4)}`, closable: true }, tabs: await tabs() };
      });
    },
    async close(token, id) {
      if (!this.allowed(token)) return { status: 403, error: 'Откройте отдельный доступ к терминалу.' };
      if (id === 'opencode') return { status: 400, error: 'Основную вкладку OpenCode закрыть нельзя.' };
      if (!shellId.test(id || '')) return { status: 400, error: 'Некорректная вкладка терминала.' };
      return serialize(async () => {
        let existing;
        try { existing = await shellWindows(); } catch (error) { return { status: 503, error: error.message }; }
        const selected = existing.find(tab => tab.id === id);
        if (!selected) return { status: 404, error: 'Вкладка терминала не найдена.' };
        const result = await tmux(args(['kill-window', '-t', target(selected.index)]));
        if (result.error) return { status: 503, error: 'Не удалось закрыть вкладку терминала.' };
        return { status: 200, removed: id, tabs: await tabs() };
      });
    },
    async screen(token, id = 'opencode') {
      if (!this.allowed(token)) return { status: 403, error: 'Откройте отдельный доступ к терминалу.' };
      if (!validId(id)) return { status: 400, error: 'Некорректная вкладка терминала.' };
      let index = '0';
      if (id !== 'opencode') {
        let existing; try { existing = await shellWindows(); } catch (error) { return { status: 503, error: error.message }; }
        const selected = existing.find(tab => tab.id === id); if (!selected) return { status: 404, error: 'Вкладка терминала не найдена.' }; index = selected.index;
      } else if (!await ensureSession()) return { status: 503, error: 'Живая сессия не запущена.' };
      const result = await tmux(args(['capture-pane', '-t', target(index), '-p', '-S', '-60']));
      if (result.error) return { status: 503, error: 'Не удалось прочитать сессию.' };
      return { status: 200, terminal_id: id, screen: result.stdout.slice(-8000) };
    },
    async input(token, id, text) {
      if (!this.allowed(token)) return { status: 403, error: 'Откройте отдельный доступ к терминалу.' };
      if (!validId(id)) return { status: 400, error: 'Некорректная вкладка терминала.' };
      if (typeof text !== 'string' || text.length > 4000 || /[\0\x01-\x08\x0b-\x1f\x7f]/.test(text)) return { status: 400, error: 'Укажите безопасный ввод до 4000 символов.' };
      let index = '0';
      if (id !== 'opencode') {
        let existing; try { existing = await shellWindows(); } catch (error) { return { status: 503, error: error.message }; }
        const selected = existing.find(tab => tab.id === id); if (!selected) return { status: 404, error: 'Вкладка терминала не найдена.' }; index = selected.index;
      } else if (!await ensureSession()) return { status: 503, error: 'Живая сессия не запущена.' };
      if (text) {
        const typed = await tmux(args(['send-keys', '-t', target(index), '-l', '--', text]));
        if (typed.error) return { status: 503, error: 'Не удалось отправить ввод.' };
      }
      const enter = await tmux(args(['send-keys', '-t', target(index), 'Enter']));
      return enter.error ? { status: 503, error: 'Не удалось отправить ввод.' } : { status: 200, sent: true, terminal_id: id };
    },
  };
}
