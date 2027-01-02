// Модуль «Перенос агентов»: экспорт агента в .age (контекст, инструменты, скилы, рабочие файлы, память) и импорт в другую сеть.
// Секреты (ключи, токены, .env, push-разрешения) не экспортируются. Импорт создаёт НОВОГО агента через API платформы.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildAge, inspectAge, safeName } from './age.mjs';

const SECRET_RE = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|ed25519|ecdsa)|.*(token|secret|password|passwd|credentials|apikey|api-key|api_key)[^/]*|\.netrc|\.npmrc|\.git-credentials|.*cookies?[^/]*\.txt)$/i;
const SKIP_DIR = new Set(['node_modules', '.git', '__pycache__', '.cache']);
const MAX_FILE = 25 * 1024 * 1024, MAX_TOTAL = 400 * 1024 * 1024;
export const mangle = dir => dir.replace(/[^A-Za-z0-9]/g, '-');
const readJson = async (file, fallback) => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; } };
const rd = async file => { try { return await fs.readFile(file); } catch { return null; } };

async function walk(root, prefix, out, skipped, budget, extraSkip = () => false) {
  let items; try { items = await fs.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    const rel = prefix + it.name, full = path.join(root, it.name);
    if (it.isSymbolicLink()) { skipped.push({ name: rel, reason: 'ссылка' }); continue; }
    if (it.isDirectory()) { if (SKIP_DIR.has(it.name) || extraSkip(rel + '/')) { skipped.push({ name: rel + '/', reason: 'служебная папка' }); continue; } await walk(full, rel + '/', out, skipped, budget, extraSkip); continue; }
    if (!it.isFile()) continue;
    if (SECRET_RE.test(rel)) { skipped.push({ name: rel, reason: 'секрет' }); continue; }
    if (!safeName(rel)) { skipped.push({ name: rel, reason: 'недопустимое имя' }); continue; }
    const st = await fs.stat(full);
    if (st.size > MAX_FILE || budget.used + st.size > MAX_TOTAL) { skipped.push({ name: rel, reason: 'слишком большой' }); continue; }
    budget.used += st.size; out.push({ name: rel, data: await fs.readFile(full) });
  }
}

// paths: { registry, histDir, logicalDir, workspaces, toolsFile, claudeHome }
export async function exportAgent(paths, id, { key, network = '', globalSkills = [], includeWorkspace = true, note = '' } = {}) {
  const registry = await readJson(paths.registry, []);
  const entry = registry.find(a => a.id === id);
  if (!entry) throw Object.assign(new Error('Агент не найден.'), { status: 404 });
  const files = [], skipped = [], budget = { used: 0 };
  const { id: _i, directory, root, claude_session_id: csid, ...settings } = entry;
  files.push({ name: 'agent/settings.json', data: JSON.stringify(settings, null, 2) });
  const hist = await rd(path.join(paths.histDir, id + '.json')); if (hist) files.push({ name: 'agent/history.json', data: hist });
  for (const f of ['meta.json', 'transcript.jsonl']) { const d = await rd(path.join(paths.logicalDir, id, f)); if (d) files.push({ name: 'agent/logical/' + f, data: d }); }
  const tools = (await readJson(paths.toolsFile, {})).agents?.[id]; if (tools) files.push({ name: 'agent/tools.json', data: JSON.stringify(tools, null, 2) });
  // транскрипт Claude и память агента: каталоги projects/<mangled cwd>
  const cwds = [directory, path.join(paths.workspaces, id)].filter(Boolean);
  let transcriptFrom = null;
  for (const cwd of cwds) {
    const proj = path.join(paths.claudeHome, 'projects', mangle(cwd));
    if (csid && !transcriptFrom) { const t = await rd(path.join(proj, csid + '.jsonl')); if (t) { files.push({ name: 'agent/claude/transcript.jsonl', data: t }); transcriptFrom = cwd; } }
    await walk(path.join(proj, 'memory'), 'agent/memory/', files, skipped, budget);
  }
  if (includeWorkspace && directory) {
    await walk(directory, 'workspace/', files, skipped, budget, rel => rel === 'workspace/.claude/skills/' || false);
    const i = files.findIndex(f => f.name === 'workspace/.alina-web-agent.json'); if (i >= 0) files.splice(i, 1);
  }
  const wsSkills = path.join(paths.workspaces, id, '.claude');
  await walk(wsSkills, 'agent/ws-claude/', files, skipped, budget);
  for (const s of globalSkills) {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(s)) throw new Error('Некорректное имя скила: ' + s);
    await walk(path.join(paths.claudeHome, 'skills', s), `skills/${s}/`, files, skipped, budget);
  }
  const manifest = { kind: 'agent', id: 'agent-' + (entry.title || id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/^[^a-z]/, 'x$&').padEnd(2, 'x'),
    version: '1.0.0', title: entry.title, created: new Date().toISOString(), source: { network, directory, agentId: id, claudeSessionId: csid || null, transcriptCwd: transcriptFrom }, engine: entry.engine || 'opencode', note,
    summary: { files: files.length, bytes: budget.used, messages: hist ? (JSON.parse(hist.toString()).messages || []).length : 0, skills: globalSkills, secretsSkipped: skipped.filter(s => s.reason === 'секрет').length } };
  return { age: buildAge({ manifest, files, key }), manifest, skipped };
}

export function previewImport(buf, trusted) {
  const r = inspectAge(buf, { trusted });
  if (r.manifest.kind !== 'agent') throw Object.assign(new Error('Это не экспорт агента.'), { status: 400 });
  return { manifest: r.manifest, signature: r.signature, files: [...r.entries.keys()].filter(n => !['module.json', 'module.sig', 'signer.pub'].includes(n)).length };
}

// platform: { createAgent(title)->{session:{id,directory}}, updateSettings(id,input), getEntry(id)->registry entry }
export async function importAgent(paths, buf, platform, { trusted, title, requireTrusted = false } = {}) {
  const { manifest, entries, signature } = inspectAge(buf, { trusted });
  if (manifest.kind !== 'agent') throw Object.assign(new Error('Это не экспорт агента.'), { status: 400 });
  if (requireTrusted && !signature.trusted) throw Object.assign(new Error('Подпись архива не из доверенных.'), { status: 403 });
  const settings = JSON.parse(entries.get('agent/settings.json')?.toString() || '{}');
  const created = await platform.createAgent((title || manifest.title || 'Импортированный агент').slice(0, 100));
  const id = created.session.id, dir = created.session.directory;
  try {
    const input = { instructions: settings.instructions || '' };
    if (manifest.engine === 'claude') input.engine = 'claude';
    await platform.updateSettings(id, input);
    const entry = platform.getEntry(id) || {};
    const newCsid = entry.claude_session_id || null;
    const oldCsid = manifest.source?.claudeSessionId, oldDir = manifest.source?.directory, oldId = manifest.source?.agentId;
    const put = async (base, rel, data) => { const dest = path.join(base, rel); if (!dest.startsWith(base + path.sep)) throw new Error('путь вне папки'); await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 }); await fs.writeFile(dest, data, { mode: 0o600 }); };
    const sub = txt => { let s = txt; if (oldCsid && newCsid) s = s.split(oldCsid).join(newCsid); if (oldDir) s = s.split(oldDir).join(dir); return s; };
    for (const [name, data] of entries) {
      if (name.startsWith('workspace/')) { const rel = name.slice(10); if (rel !== '.alina-web-agent.json') await put(dir, rel, data); }
      else if (name.startsWith('skills/')) await put(path.join(dir, '.claude', 'skills'), name.slice(7), data);
      else if (name.startsWith('agent/ws-claude/')) await put(path.join(paths.workspaces, id, '.claude'), name.slice(16), data);
    }
    const hist = entries.get('agent/history.json');
    if (hist) { const h = JSON.parse(hist.toString()); h.session_id = id; if (newCsid) h.started_session = newCsid; await put(paths.histDir, id + '.json', JSON.stringify(h)); }
    const meta = entries.get('agent/logical/meta.json');
    if (meta) { const m = JSON.parse(meta.toString()); m.logical_session_id = id; if (m.bindings?.opencode) m.bindings.opencode.session_id = id; if (m.bindings?.claude && newCsid) m.bindings.claude.session_id = newCsid; await put(paths.logicalDir, id + '/meta.json', JSON.stringify(m, null, 2)); }
    const tr = entries.get('agent/logical/transcript.jsonl');
    if (tr) await put(paths.logicalDir, id + '/transcript.jsonl', oldId ? tr.toString().split(oldId).join(id) : tr);
    const ct = entries.get('agent/claude/transcript.jsonl');
    if (ct && newCsid) for (const cwd of [dir, path.join(paths.workspaces, id)]) await put(path.join(paths.claudeHome, 'projects', mangle(cwd)), newCsid + '.jsonl', sub(ct.toString()));
    for (const [name, data] of entries) if (name.startsWith('agent/memory/')) await put(path.join(paths.claudeHome, 'projects', mangle(dir), 'memory'), name.slice(13), data);
    return { id, directory: dir, title: created.session.title, signature, manifest };
  } catch (error) {
    error.partialAgentId = id; throw error;
  }
}
