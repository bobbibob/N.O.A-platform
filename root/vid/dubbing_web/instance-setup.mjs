// First-run gate for a brand-new/empty instance (platform feature, not VPS1-specific):
// until the required manually-provisioned files exist, the client must show only a Start screen.
// Once satisfied, sticky `completed` is written to instance-setup.json and never re-checked again.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_REQUIRED_FILES = [
  'elevenlabs-api-key',
  'web-worker-token',
  'studio-session-id',
];

export function createInstanceSetup({ dir = '/root/.config/noa', requiredFiles = DEFAULT_REQUIRED_FILES, now = Date.now } = {}) {
  const stateFile = path.join(dir, 'instance-setup.json');
  let cached;

  async function readState() {
    if (cached) return cached;
    try { cached = JSON.parse(await readFile(stateFile, 'utf8')); } catch { cached = {}; }
    return cached;
  }
  async function writeState(state) {
    cached = state;
    await mkdir(dir, { recursive: true });
    await writeFile(stateFile + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(stateFile + '.tmp', stateFile);
  }
  return {
    async status() {
      const state = await readState();
      if (state.completed) return { completed: true };
      const missing = [];
      for (const name of requiredFiles) {
        try { const data = await readFile(path.join(dir, name), 'utf8'); if (!data.trim()) missing.push(name); }
        catch { missing.push(name); }
      }
      if (!missing.length) { await writeState({ completed: true, completed_at: new Date(now()).toISOString() }); return { completed: true }; }
      return { completed: false, missing };
    },
    async complete() {
      await writeState({ completed: true, completed_at: new Date(now()).toISOString() });
      return { completed: true };
    },
  };
}
