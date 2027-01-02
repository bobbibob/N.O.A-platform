// Per-agent flag for Claude Code tools in the web panel.
// File {enabled, agents: {<ses>: {state: "enabled"|"disabled"}}}; only enabled+enabled gives tools.
// Missing/unreadable file or CLAUDE_TOOLS=off -> the previous tool-less Claude engine (rollback = flag off).
import { readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile, rename, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export function createToolsFlag({ file = '/root/.config/noa/claude-tools.json', env = process.env } = {}) {
  let cached = { key: null, value: { enabled: false, agents: {} } };
  function read() {
    let info;
    try { info = statSync(file); } catch { return { enabled: false, agents: {} }; }
    const key = `${info.mtimeMs}:${info.size}:${info.ino}`;
    if (key !== cached.key) {
      let value = { enabled: false, agents: {} };
      try { const parsed = JSON.parse(readFileSync(file, 'utf8')); if (parsed?.agents && typeof parsed.agents === 'object') value = parsed; } catch {}
      cached = { key, value };
    }
    return cached.value;
  }
  return {
    file, read,
    enabled: id => env.CLAUDE_TOOLS !== 'off' && read().enabled === true && read().agents?.[id]?.state === 'enabled',
    // "allow all" (owner, 2026-10-05): prompts are approved automatically; anything else -> ask in the panel.
    autoApprove: () => env.CLAUDE_TOOLS_APPROVAL !== 'ask' && read().approval === 'auto',
    async update(fn) {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      let current = { enabled: false, agents: {} };
      try { current = JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const next = fn(structuredClone(current)) || current;
      const tmp = `${file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 }); await rename(tmp, file);
      cached.key = null;
      return next;
    },
  };
}

// AGENTS.md of the working folder and its parents up to the allowed root, nearest last; capped.
export async function folderRules(directory, root = '/opt/noa', limit = 30_000) {
  const files = [];
  for (let dir = directory; dir === root || dir.startsWith(root + '/'); dir = path.dirname(dir)) {
    try { files.unshift({ dir, text: (await readFile(path.join(dir, 'AGENTS.md'), 'utf8')).trim() }); } catch {}
    if (dir === root) break;
  }
  const text = files.map(f => `### ${path.join(f.dir, 'AGENTS.md')}\n${f.text}`).join('\n\n');
  return text.length > limit ? text.slice(0, limit) + '\n…[сокращено]' : text;
}
