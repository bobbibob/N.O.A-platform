// One-agent migration onto the unified journal (phase 2), fail-closed:
//   idle check -> UI view "before" -> freeze (registry state "migrating") -> idle re-check -> read-only
//   export (all OpenCode pages, Claude transcript, phase-1 journal) -> plan (missing/duplicates/visible)
//   -> write a fresh journal -> re-read -> sources unchanged since the export? -> state "enabled" ->
//   UI view "after" must keep every message of "before" in the same order (else state "disabled").
// Any failure before "enabled" removes only the journal this run created and lifts the freeze.
// Usage (VPS1): node logical/migrate-agent.mjs <ses…> [--evidence <dir>]
import { readFile, rm, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { createMigrationRegistry, planAgentImport, applyAgentImport } from './migration.mjs';
import { runOpenCode } from '../opencode-chat.mjs';
import { readTranscript } from '../claude-transcript-store.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const unwrap = value => value?.data ?? value;

export async function exportOpenCode(run, id) {
  const all = []; const cursors = new Set(); let cursor;
  do {
    // OpenCode 2.0: the cursor carries the order ("Cursor cannot be combined with order").
    const route = `/api/session/${id}/message?limit=200&` + (cursor ? 'cursor=' + encodeURIComponent(cursor) : 'order=asc');
    const { stdout } = await run('opencode', ['api', 'get', route], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
    const page = JSON.parse(stdout);
    if (!Array.isArray(page.data)) throw fail(502, 'invalid OpenCode message page');
    all.push(...page.data);
    cursor = page.cursor?.next;
    if (cursor && cursors.has(cursor)) throw fail(502, 'repeated OpenCode cursor');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return all;
}

async function openCodeBusy(run, id) {
  const call = async route => unwrap(JSON.parse((await run('opencode', ['api', 'get', route], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 })).stdout));
  const [active, inbox] = await Promise.all([call('/api/session/active'), call(`/api/session/${id}/inbox`)]);
  return { active: active?.[id]?.type || null, inbox: Array.isArray(inbox) ? inbox.length : 0 };
}

// The Claude transcript may be split into head + archive (rollq 735-b); readTranscript returns it whole.
const readJson = readTranscript;

const signature = (oc, cl, legacy) => JSON.stringify([oc.map(m => [m.id, m.time?.completed ? 1 : 0]), (cl?.messages || []).map(m => [m.id, m.status]), legacy.events.length]);

export function compareViews(before, after) {
  const afterIds = after.map(m => m.id), position = new Map(afterIds.map((id, i) => [id, i]));
  const lost = before.filter(m => !position.has(m.id)).map(m => m.id);
  let ordered = true, last = -1;
  for (const m of before) { const p = position.get(m.id); if (p === undefined) continue; if (p < last) ordered = false; last = p; }
  const dupAfter = afterIds.length - new Set(afterIds).size;
  return { before: before.length, after: after.length, lost, ordered, duplicates_after: dupAfter, ok: !lost.length && ordered && !dupAfter };
}

// Read-only rehearsal: the same export and plan checks, no freeze, nothing written.
export async function planOnly({ id, run = runOpenCode, legacyRoot, claudeFile, claudeSessionId = null, now = Date.now }) {
  const opencode = await exportOpenCode(run, id);
  const claudeTranscript = await readJson(claudeFile);
  const legacyStore = createStore({ root: legacyRoot });
  const legacy = await stat(path.join(legacyRoot, id)).then(() => true, () => false) ? await legacyStore.load(id) : { meta: null, events: [] };
  return planAgentImport({ sessionId: id, opencode, claudeTranscript, claudeSessionId, legacy: legacy.events.length ? legacy : null, now: now() }).report;
}

export async function migrateAgent({ id, run = runOpenCode, registry, unifiedRoot = registry.root, legacyRoot, claudeFile, claudeSessionId = null, viewBefore, viewAfter, settleMs = 2000, now = Date.now }) {
  const log = []; const step = (name, extra = {}) => log.push({ at: new Date(now()).toISOString(), step: name, ...extra });
  const state = registry.stateOf(id);
  if (!['off', 'aborted'].includes(state)) throw fail(409, `agent state is ${state}; refusing`);
  const dir = path.join(unifiedRoot, id);
  if (await stat(dir).then(() => true, () => false)) throw fail(409, 'unified journal directory already exists');
  const idle = async label => {
    const oc = await openCodeBusy(run, id);
    const cl = await readJson(claudeFile);
    const busyClaude = (cl?.messages || []).filter(m => m.status === 'queued' || m.status === 'running').length;
    step('idle_check', { label, opencode_active: oc.active, opencode_inbox: oc.inbox, claude_busy: busyClaude });
    if (oc.active || oc.inbox || busyClaude) throw fail(409, `agent busy (${label}): opencode=${oc.active || 'idle'} inbox=${oc.inbox} claude=${busyClaude}`);
  };
  await idle('before');
  const started = now();
  await registry.update(r => { r.agents ||= {}; r.agents[id] = { state: 'migrating', since: new Date(started).toISOString() }; return r; });
  step('freeze');
  let created = false;
  const abort = async error => {
    if (created) await rm(dir, { recursive: true, force: true });
    await registry.update(r => { r.agents ||= {}; r.agents[id] = { state: 'aborted', at: new Date(now()).toISOString(), reason: String(error.message).slice(0, 200) }; return r; });
    step('aborted', { reason: String(error.message).slice(0, 200), removed_created_journal: created });
    error.log = log; throw error;
  };
  let plan, applied, report, before = [];
  try {
    await new Promise(r => setTimeout(r, settleMs));     // in-flight web sends finish before the copy
    await idle('frozen');
    // Taken under the freeze: the web serves the previous view and (main agent) syncs its phase-1 journal.
    before = (await viewBefore()).messages || [];
    step('view_before', { messages: before.length });
    const legacyStore = createStore({ root: legacyRoot });
    const exportAll = async () => {
      const oc = await exportOpenCode(run, id);
      const cl = await readJson(claudeFile);
      const legacy = await stat(path.join(legacyRoot, id)).then(() => true, () => false) ? (legacyStore.invalidate(id), await legacyStore.load(id)) : { meta: null, events: [] };
      return { oc, cl, legacy };
    };
    const a = await exportAll();
    step('export', { opencode: a.oc.length, claude: a.cl?.messages?.length || 0, legacy_events: a.legacy.events.length });
    plan = planAgentImport({ sessionId: id, opencode: a.oc, claudeTranscript: a.cl, claudeSessionId, legacy: a.legacy.events.length ? a.legacy : null, now: now() });
    report = plan.report;
    if (report.missing.length || report.duplicates || !report.visible_equal) throw fail(500, `plan check failed: missing=${report.missing.length} duplicates=${report.duplicates} visible_equal=${report.visible_equal}`);
    if (report.pending_delta.legacy && JSON.stringify(report.pending_delta.legacy) !== JSON.stringify(report.pending_delta.unified)) throw fail(500, 'pending delta changed: ' + JSON.stringify(report.pending_delta));
    created = true;
    applied = await applyAgentImport(createStore({ root: unifiedRoot }), plan);
    step('written', applied);
    if (applied.missing.length || applied.duplicates || !applied.checksum_equal || applied.events !== plan.events.length) throw fail(500, 're-read check failed: ' + JSON.stringify(applied));
    const b = await exportAll();
    if (signature(a.oc, a.cl, a.legacy) !== signature(b.oc, b.cl, b.legacy)) throw fail(409, 'sources changed during the freeze');
    await idle('after_copy');
  } catch (error) { await abort(error); }
  await registry.update(r => { r.agents[id] = { state: 'enabled', migrated_at: new Date(now()).toISOString(), freeze_ms: now() - started, events: plan.events.length, checksum: report.checksum }; return r; });
  step('enabled', { freeze_ms: now() - started });
  const after = (await viewAfter()).messages || [];
  const views = compareViews(before, after);
  step('view_after', views);
  if (!views.ok) {
    await registry.update(r => { r.agents[id] = { ...r.agents[id], state: 'disabled', disabled_reason: 'view check failed' }; return r; });
    step('rolled_back');
    const error = fail(500, 'view check failed: ' + JSON.stringify(views)); error.log = log; error.report = report; throw error;
  }
  return { report, applied, views, log };
}

// ---- CLI (VPS1 production paths; reads only, writes only the unified journal and the registry) ----
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const id = process.argv[2];
  const evidenceDir = process.argv.includes('--evidence') ? process.argv[process.argv.indexOf('--evidence') + 1] : null;
  const base = '/root/.config/noa';
  const registry = createMigrationRegistry({ root: path.join(base, 'logical-unified') });
  const mainId = (await readFile(path.join(base, 'web-session-id'), 'utf8')).trim();
  const entries = JSON.parse(await readFile(path.join(base, 'web-chat-sessions.json'), 'utf8'));
  const settings = id === mainId ? JSON.parse(await readFile(path.join(base, 'web-chat-sessions.json.main-settings'), 'utf8')) : entries.find(e => e.id === id && ['agent', 'subagent'].includes(e.kind));
  if (!settings) { console.error('not an agent of the first web: ' + id); process.exit(2); }
  const port = Number(process.env.PORT || 3000);
  const view = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/chat/messages?session_id=${encodeURIComponent(id)}&limit=all`);
    if (!res.ok) throw fail(res.status, 'view HTTP ' + res.status);
    return res.json();
  };
  const t0 = Date.now();
  if (process.argv.includes('--dry-run')) {
    const report = await planOnly({ id, legacyRoot: path.join(base, 'logical-sessions'), claudeFile: path.join(base, 'web-chat-sessions.json.claude', id + '.json'), claudeSessionId: settings.claude_session_id || null });
    if (evidenceDir) { await mkdir(evidenceDir, { recursive: true }); await writeFile(path.join(evidenceDir, id + '.dry-run.json'), JSON.stringify(report, null, 2)); }
    console.log(JSON.stringify({ dry_run: true, session_id: id, events: report.events, missing: report.missing.length, duplicates: report.duplicates, visible: `${report.visible_source}/${report.visible_journal}`, visible_equal: report.visible_equal, legacy_events: report.legacy_events, legacy_only: report.legacy_only, pending_delta: report.pending_delta }));
    process.exit(0);
  }
  try {
    const result = await migrateAgent({ id, registry, legacyRoot: path.join(base, 'logical-sessions'), claudeFile: path.join(base, 'web-chat-sessions.json.claude', id + '.json'), claudeSessionId: settings.claude_session_id || null, viewBefore: view, viewAfter: view });
    const out = { ok: true, session_id: id, engine: settings.engine === 'claude' ? 'claude' : 'opencode', duration_ms: Date.now() - t0, report: result.report, applied: result.applied, views: result.views, log: result.log };
    if (evidenceDir) { await mkdir(evidenceDir, { recursive: true }); await writeFile(path.join(evidenceDir, id + '.json'), JSON.stringify(out, null, 2)); }
    console.log(JSON.stringify({ ok: true, session_id: id, events: result.report.events, missing: result.report.missing.length, duplicates: result.report.duplicates, visible: `${result.report.visible_source}/${result.report.visible_journal}`, view: `${result.views.before}->${result.views.after}`, freeze_ms: result.log.find(l => l.step === 'enabled')?.freeze_ms }));
  } catch (error) {
    const out = { ok: false, session_id: id, status: error.status || 500, error: String(error.message), log: error.log || [], report: error.report || null };
    if (evidenceDir) { await mkdir(evidenceDir, { recursive: true }); await writeFile(path.join(evidenceDir, id + '.failed.json'), JSON.stringify(out, null, 2)); }
    console.log(JSON.stringify({ ok: false, session_id: id, status: out.status, error: out.error }));
    process.exitCode = 1;
  }
}
