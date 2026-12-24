import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const socket = 'alina-web-opencode';
const name = 'main';

// A second TUI client for the existing session, not a new agent or session.
// tmux keeps this client alive across browser reconnects and web restarts.
export function createOpenCodeTerminal({ sessionId, call = exec } = {}) {
  if (!/^ses_[a-zA-Z0-9]+$/.test(sessionId || '')) throw new Error('Existing OpenCode session ID required');
  const tmux = (...args) => call('/usr/bin/tmux', ['-L', socket, ...args], { timeout: 8000, maxBuffer: 256_000 });
  async function ready() {
    try { await tmux('has-session', '-t', name); return; } catch {}
    // Fixed executable, fixed project, validated ID; never interpolate a browser-supplied command.
    await tmux('new-session', '-d', '-s', name, '-x', '100', '-y', '32', '-c', '/opt/noa', `exec opencode --session ${sessionId}`);
  }
  return {
    async screen() {
      await ready();
      const { stdout } = await tmux('capture-pane', '-p', '-t', name, '-S', '-40');
      return stdout.slice(-20_000);
    },
    async input(value, key) {
      await ready();
      if (value !== undefined) {
        if (typeof value !== 'string' || !value || value.length > 2000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) throw new Error('Некорректный текст терминала.');
        await tmux('send-keys', '-t', name, '-l', '--', value);
      }
      if (key !== undefined) {
        const keys = { enter: 'Enter', escape: 'Escape', tab: 'Tab', up: 'Up', down: 'Down', left: 'Left', right: 'Right', backspace: 'BSpace', ctrl_c: 'C-c' };
        if (!Object.hasOwn(keys, key)) throw new Error('Некорректная клавиша терминала.');
        await tmux('send-keys', '-t', name, keys[key]);
      }
      if (value === undefined && key === undefined) throw new Error('Введите текст или клавишу.');
    },
  };
}
