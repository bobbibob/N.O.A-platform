#!/usr/bin/env node
// "Allow all" switch (owner, 2026-10-05): permission prompts of every agent are approved automatically.
//   Claude Code agents (claude-tools flag): approval "auto" in the claude-tools flag file (read at every prompt).
//   OpenCode agents: the standard global config key `"permission": "allow"` (OpenCode reloads its config).
//   Claude Code CLI (all Claude runs on this server, incl. web turns): `permissions.allow` in the user settings.
// Written rules (AGENTS.md: Drive only via rclone, no sync/delete/purge/move without owner, never print keys)
// stay in the agents' instructions; this removes only the confirmation button.
// Usage:  node allow-all.mjs status | on [--claude-previous-from <settings backup>] | off
//         off = exact previous state of all three (prompts again).
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createToolsFlag } from './claude-tools.mjs';

const atomic = async (file, text, mode = 0o600) => { const tmp = `${file}.${randomUUID()}.tmp`; await writeFile(tmp, text, { mode }); await rename(tmp, file); };
const readJson = async file => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

export function createAllowAll({
  toolsFile = '/root/.config/noa/web-chat-sessions.json.claude-tools.json',
  opencodeConfig = '/root/.config/opencode/opencode.json',
  stateFile = '/root/.config/noa/allow-all.json',
  claudeSettings = '/root/.claude/settings.json',
} = {}) {
  const CLAUDE_ALLOW = ['Bash', 'Edit', 'Write', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'NotebookEdit', 'mcp__web'];
  const tools = createToolsFlag({ file: toolsFile, env: {} });
  async function status() {
    const oc = await readJson(opencodeConfig);
    const state = await readJson(stateFile);
    const cs = await readJson(claudeSettings);
    return { claude_approval: tools.read().approval === 'auto' ? 'auto' : 'ask', opencode_permission: oc && Object.hasOwn(oc, 'permission') ? oc.permission : null, claude_settings_allow: cs?.permissions?.allow ?? null, on: Boolean(state?.on), since: state?.at ?? null };
  }
  async function on({ claudePreviousFrom } = {}) {
    const state = await readJson(stateFile);
    const oc = (await readJson(opencodeConfig)) ?? {};
    const cs = (await readJson(claudeSettings)) ?? {};
    if (!state?.on) {
      // Claude settings: previous permissions block (or the one from a backup taken before allow-all).
      const source = claudePreviousFrom ? ((await readJson(claudePreviousFrom)) ?? {}) : cs;
      // Remember the exact previous value once, so "off" restores it (absent stays absent).
      await mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 });
      await atomic(stateFile, JSON.stringify({ on: true, at: new Date().toISOString(), opencode_previous: Object.hasOwn(oc, 'permission') ? { value: oc.permission } : null, claude_previous: tools.read().approval ?? null, claude_settings_previous: Object.hasOwn(source, 'permissions') ? { value: source.permissions } : null }, null, 2) + '\n');
    }
    await atomic(claudeSettings, JSON.stringify({ ...cs, permissions: { ...(cs.permissions || {}), allow: CLAUDE_ALLOW } }, null, 2) + '\n', 0o644);
    await atomic(opencodeConfig, JSON.stringify({ ...oc, permission: 'allow' }, null, 2) + '\n', 0o644);
    await tools.update(v => ({ ...v, approval: 'auto' }));
    return status();
  }
  async function off() {
    const state = await readJson(stateFile);
    const oc = (await readJson(opencodeConfig)) ?? {};
    const { permission, ...rest } = oc;
    const restored = state?.opencode_previous ? { ...rest, permission: state.opencode_previous.value } : rest;
    await atomic(opencodeConfig, JSON.stringify(restored, null, 2) + '\n', 0o644);
    await tools.update(v => { const { approval, ...others } = v; return state?.claude_previous ? { ...others, approval: state.claude_previous } : others; });
    const cs = (await readJson(claudeSettings)) ?? {};
    const { permissions, ...csRest } = cs;
    await atomic(claudeSettings, JSON.stringify(state?.claude_settings_previous ? { ...csRest, permissions: state.claude_settings_previous.value } : csRest, null, 2) + '\n', 0o644);
    if (state) await atomic(stateFile, JSON.stringify({ ...state, on: false, off_at: new Date().toISOString() }, null, 2) + '\n');
    return status();
  }
  return { status, on, off };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const command = process.argv[2] || 'status';
  if (!['status', 'on', 'off'].includes(command)) { console.error('usage: node allow-all.mjs status|on|off'); process.exit(2); }
  const from = process.argv.includes('--claude-previous-from') ? process.argv[process.argv.indexOf('--claude-previous-from') + 1] : undefined;
  console.log(JSON.stringify(await createAllowAll()[command](command === 'on' ? { claudePreviousFrom: from } : undefined)));
}
