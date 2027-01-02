#!/usr/bin/env node
// Первый срез NOA Engine: node bin/noa.js [--provider claude|openai] [--mode default|plan|auto] [--root DIR] "запрос"
// По решению владельца 19.10: по умолчанию БЕЗ защит — режим auto и без песочницы путей. --sandbox возвращает песочницу, --mode default — вопросы.
// openai: NOA_BASE_URL, NOA_API_KEY, NOA_MODEL. Права: write/edit/bash спрашивают в stdin (в auto — разрешены).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { brandHeader } from '../src/brand.js';
import { runTurn } from '../src/loop.js';
import { ToolRegistry } from '../src/tools.js';
import { makePermissions, withJournal } from '../src/permissions.js';
import { builtinTools } from '../src/builtin/index.js';
import { openaiCompatProvider } from '../src/providers/openai-compat.js';
import { claudeCliProvider } from '../src/providers/claude-cli.js';
import { addMcpServer } from '../src/mcp.js';
import { loadChain, buildProvider } from '../src/config.js';
import { createCheckpoints } from '../src/plugins/checkpoint.js';
import { createTrace } from '../src/plugins/trace.js';
import { createFileMailbox } from '../src/collab/file-mailbox.mjs';
import { mailTools, drainInto } from '../src/plugins/mail.js';
import { fileRooms, roomTools } from '../src/plugins/rooms.js';
import { angryPing, angryPingTool } from '../src/plugins/angry-ping.js';
import { mediaTools, loadMediaConfig, setShared } from '../src/plugins/media.js';
import { createMemory, memoryTools } from '../src/plugins/memory-fts.js';
import { createCron, cronTools } from '../src/plugins/cron.js';
import { spawnSync } from 'node:child_process';
import { createSkills, skillTools } from '../src/plugins/skills.js';
import { keyTools } from '../src/key-store.js';
import { senseTools, grantCaps } from '../src/plugins/senses.js';
import { teachWizard } from '../src/teach.js';
import { loadOpenCodeServices, mergeServices } from '../src/opencode-services.js';
import { listMediaModels } from '../src/media-models.js';
import { listServices } from '../src/media-services.js';
import { SessionStore, compact, offloadBig, loadMemory, providerSummarizer } from '../src/session.js';

console.error(brandHeader());
const args = process.argv.slice(2), opt = {};
while (args[0]?.startsWith('--')) { const k = args.shift().slice(2); opt[k] = ['sandbox', 'continue', 'media-models', 'media-services', 'cron-tick', 'teach', 'skills', 'serve-mcp'].includes(k) ? '1' : args.shift(); }
// Подкоманды платформы: noa update|age|theme <команда…> — делегируют готовым инструментам (обновления, модули .age, темы .th).
const PLATFORM_CMDS = { update: 'noa-update.mjs', age: 'age-tool.mjs', theme: 'themes/th-tool.mjs' };
if (PLATFORM_CMDS[args[0]]) {
  const script = fileURLToPath(new URL(`../src/platform/${PLATFORM_CMDS[args.shift()]}`, import.meta.url));
  process.exit(spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env: { NOA_ROOT: path.resolve(fileURLToPath(new URL('..', import.meta.url))), NOA_STATE: path.join(process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), 'update'), NOA_TRUST: path.join(process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), 'trusted-keys.txt'), ...process.env } }).status ?? 1);
}
if (args[0] === 'room') { // noa room create|join|post|read|log|members <комната> …
  args.shift();
  try { await (await import('../src/collab/room-cli.mjs')).roomCli(args, { home: process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), who: opt.id }); process.exit(0); }
  catch (e) { console.error('Ошибка: ' + e.message); process.exit(1); }
}
if (args[0] === 'modules') { // noa modules [list|install <файл|код>|remove <id>|enable <id>|disable <id>|export <id> [файл]]: установка — только человеком
  const home = process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), { createModules } = await import('../src/modules.js'), mods = createModules(home), [, sub, a, b] = args;
  try {
    if (!sub || sub === 'list') for (const m of mods.list()) console.log(`${m.enabled ? '●' : '○'} ${m.id}@${m.version}  ${m.name}${m.builtin ? ' (встроенный)' : ''}`);
    else if (sub === 'install') { if (!a) throw new Error('usage: noa modules install <файл.age|код>'); const r = mods.install(fs.existsSync(a) ? fs.readFileSync(a) : a); console.log(`Установлен ${r.id}@${r.version}; заявленные права (информационно): ${r.permissions.join(', ') || '—'}`); }
    else if (sub === 'remove') console.log('Удалён, бэкап: ' + mods.uninstall(a).backup);
    else if (sub === 'enable' || sub === 'disable') console.log(JSON.stringify(mods.setEnabled(a, sub === 'enable')));
    else if (sub === 'export') { const buf = mods.exportModule(a); fs.writeFileSync(b ?? `${a}.age`, buf); console.log(`Записан ${b ?? a + '.age'} (${buf.length} Б)`); }
    else throw new Error('неизвестная подкоманда: ' + sub);
    process.exit(0);
  } catch (e) { console.error('Ошибка: ' + e.message); process.exit(1); }
}
if (args[0] === 'export' || args[0] === 'import') {
  const home = process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), cmd = args.shift(), { exportHome, importHome } = await import('../src/transfer.js');
  try {
    if (cmd === 'export') { // noa export [файл] [--qr файл.svg]: код агента в файл или stdout; QR — если код влезает
      const qi = args.indexOf('--qr'), qrFile = qi >= 0 ? args.splice(qi, 2)[1] : null, code = exportHome(home, { id: opt.id ?? 'noa' });
      if (args[0]) fs.writeFileSync(args[0], code); else console.log(code);
      if (qrFile) { const { qrSvg } = await import('../src/collab/qr.mjs'); try { fs.writeFileSync(qrFile, qrSvg(code)); console.error('QR записан: ' + qrFile); } catch { console.error('Код слишком большой для QR — используйте файл.'); } }
    } else { const src = args[0]; if (!src) throw new Error('usage: noa import <файл|код>'); const r = importHome(home, fs.existsSync(src) ? fs.readFileSync(src, 'utf8').trim() : src); console.error(`Импортировано файлов: ${r.files}${r.backup ? `; бэкап: ${r.backup}` : ''}`); }
    process.exit(0);
  } catch (e) { console.error('Ошибка: ' + e.message); process.exit(1); }
}
const prompt = args.join(' ');
if (!prompt && !opt['media-shared'] && !opt['media-models'] && !opt['media-services'] && !opt['cron-tick'] && !opt.teach && !opt.skills && !opt['serve-mcp']) { console.error('usage: noa [--provider claude|openai] [--mode default|plan|auto] [--root DIR] "запрос"'); process.exit(2); }

const root = opt.root ?? process.cwd();
if (opt.provider === 'openai' && !process.env.NOA_BASE_URL) { console.error('[error] для --provider openai задайте NOA_BASE_URL (и NOA_API_KEY, NOA_MODEL)'); process.exit(2); }
const chain = opt.provider ? null : loadChain();
const provider = chain?.length ? buildProvider(chain, { cwd: root, mcp: { command: [process.execPath, process.argv[1], '--serve-mcp', '--id', opt.id ?? 'noa', '--root', root], environment: process.env.NOA_HOME ? { NOA_HOME: process.env.NOA_HOME } : {} }, onSwitch: e => console.error(`[router] ${e.from} → ${e.to ?? 'нет'}: ${e.error?.error ?? ''}`) })
  : opt.provider === 'openai'
  ? openaiCompatProvider({ baseUrl: process.env.NOA_BASE_URL, apiKey: process.env.NOA_API_KEY, model: process.env.NOA_MODEL })
  : claudeCliProvider({ cwd: root });
const tools = new ToolRegistry(); builtinTools().forEach(t => tools.add(t));
// MCP-серверы: --mcp файл.json или ~/.noa/mcp.json: {"servers":{"имя":{"command":"…","args":[…],"env":{…}}}}. Инструменты — mcp__имя__tool (для провайдера openai/router).
const mcpFile = opt.mcp ?? path.join(os.homedir(), '.noa', 'mcp.json'); const mcpClients = [];
try {
  const cfg = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
  for (const [n, c] of Object.entries(cfg.servers ?? {})) {
    try { mcpClients.push(await addMcpServer(tools, n, c)); console.error(`[mcp] ${n}: подключён`); }
    catch (e) { console.error(`[mcp] ${n}: ошибка — ${e.message}`); }
  }
} catch (e) { if (e.code !== 'ENOENT') console.error('[mcp] конфиг:', e.message); }
process.on('exit', () => mcpClients.forEach(c => c.stop()));
// Почта агентов на уровне движка: --id имя (по умолчанию noa); ящик в ~/.noa/mail. angry_ping — настойчивый пинг через ту же почту.
const selfId = opt.id ?? 'noa';
const startedAt = Date.now();
const mailbox = createFileMailbox({ dir: path.join(process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), 'mail') });
mailTools(mailbox, selfId).forEach(t => tools.add(t));
roomTools(fileRooms(path.join(process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), 'rooms')), selfId).forEach(t => tools.add(t));
tools.add(angryPingTool(angryPing({ send: (to, text) => mailbox.send({ id: `${Date.now()}-${Math.random()}`, from: selfId, to, type: 'notice', text }), isAnswered: async to => mailbox.peek(selfId, to, startedAt).length > 0 })));
const noaHome = process.env.NOA_HOME ?? path.join(os.homedir(), '.noa');
memoryTools(createMemory({ dir: path.join(noaHome, 'memory') })).forEach(t => tools.add(t));
{ const { loadRegistry } = await import('../src/plugins/dsh-adapter.js'); // плагины DeepSeek: только закреплённые по sha256, с выданными правами
  for (const pl of await loadRegistry(path.join(noaHome, 'dsh-plugins.json'), { baseDir: path.join(noaHome, 'dsh'), log: m => console.error(m) })) { pl.tools.forEach(t => tools.add(t)); console.error(`[dsh] ${pl.manifest.name}: подключён`); } }
{ const { createModules } = await import('../src/modules.js'); // установленные человеком модули .age: полный ctx, без песочницы
  try { const done = await createModules(noaHome).applyAll({ tools, root, home: noaHome, log: m => console.error(m) }); if (done.length) console.error('[modules] подключены: ' + done.join(', ')); } catch (e) { console.error('[modules] ошибка: ' + e.message); } }
const cron = createCron(path.join(noaHome, 'cron.json')); cronTools(cron).forEach(t => tools.add(t));
if (opt['cron-tick']) { for (const j of cron.due()) { console.log(`[cron] ${j.id}: ${j.prompt}`); spawnSync(process.execPath, [process.argv[1], '--id', selfId, j.prompt], { stdio: 'inherit' }); } process.exit(0); }
const skills = createSkills(path.join(noaHome, 'skills')); const senses = senseTools({ outDir: path.join(noaHome, 'senses') }); skillTools(skills, { onUse: caps => grantCaps(tools, senses, caps) }).forEach(t => tools.add(t));
if (opt.skills) { console.log(JSON.stringify(skills.list(), null, 1)); process.exit(0); }
// Мастер «Обучить агента»: noa --teach
if (opt.teach) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const io = { say: t => console.log(t), ask: async (q, { default: d } = {}) => (await rl.question(`${q}${d ? ` [${d}]` : ''}: `)).trim() || (d ?? '') };
  const tstore = new SessionStore();
  const sessionText = id => { const sid = id === 'last' ? tstore.last() : id; return (sid ? tstore.load(sid) : []).map(m => `${m.role}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n').slice(-12000); };
  await teachWizard(io, skills, { generate: async prompt => { let out = ''; for await (const ev of provider.stream({ system: '', messages: [{ role: 'user', content: prompt }], tools: [] })) if (ev.type === 'text') out += ev.text; return out; }, sessionText }); rl.close(); process.exit(0);
}
// Фото/видео: ~/.noa/media.json, «общий» бэкенд — noa --media-shared on|off
const mediaFile = path.join(process.env.NOA_HOME ?? path.join(os.homedir(), '.noa'), 'media.json');
if (opt['media-shared']) { console.error('[media]', JSON.stringify(setShared(mediaFile, opt['media-shared'] === 'on'))); process.exit(0); }
if (opt['media-services']) { console.log(JSON.stringify(listServices(), null, 1)); process.exit(0); }
if (opt['media-models']) { console.log(JSON.stringify(await listMediaModels(mergeServices(loadChain(), loadOpenCodeServices())), null, 1)); process.exit(0); }
keyTools().forEach(t => tools.add(t));
const mediaCfg = loadMediaConfig(mediaFile); if (mediaCfg) mediaTools(mediaCfg, { chain: mergeServices(loadChain(), loadOpenCodeServices()), outDir: path.join(root, 'media') }).forEach(t => tools.add(t));
const rl = process.stdin.isTTY ? readline.createInterface({ input: process.stdin, output: process.stderr }) : null;
// «Разрешить всё и всегда»: ответ a/в — режим auto на сессию и навсегда (~/.noa/settings.json). Песочница путей (--root) остаётся.
const settingsFile = path.join(os.homedir(), '.noa', 'settings.json');
let saved = {}; try { saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch {}
const ask = rl && (async c => {
  const a = (await rl.question(`Разрешить ${c.name} ${JSON.stringify(c.input).slice(0, 200)}? [y]да / [a]всё и всегда / [N]нет: `)).trim().toLowerCase();
  if (/^(a|в|all)/.test(a)) {
    permissions.setMode('auto');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ ...saved, mode: 'auto' }, null, 2));
    console.error('[perm] режим auto сохранён навсегда; отменить: noa --mode default (или удалить ~/.noa/settings.json)');
    return true;
  }
  return /^(y|д)/.test(a);
});
const permissions = withJournal(makePermissions({ mode: opt.mode ?? saved.mode ?? 'auto', ask: c => ask?.(c) }), e => console.error('[perm]', e.tool, e.allow ? 'allow' : 'deny — ' + e.reason));

if (opt['serve-mcp']) { const { mcpServe } = await import('../src/mcp-server.js'); await mcpServe(tools, { ctx: { root, unrestricted: true } }); process.exit(0); }
const ac = new AbortController();
 process.on('SIGINT', () => ac.abort());
// Сессии: --resume ID | --continue (последняя); история на диске, при превышении --compact-at токенов (по умолчанию 100000) старое сжимается в сводку.
const store = new SessionStore(); const sid = opt.resume ?? (opt.continue ? store.last() : null) ?? store.create();
let prior = store.load(sid);
const cres = await compact(offloadBig(prior, path.join(store.dir, sid + '.files')), { summarize: providerSummarizer(provider), threshold: Number(opt['compact-at'] ?? 100_000) });
if (cres.compacted) { store.replace(sid, cres.msgs); prior = cres.msgs; console.error(`[ctx] компактизация: свёрнуто ${cres.dropped} сообщений`); } else prior = cres.msgs;
const userMsg = { role: 'user', content: prompt }; console.error(`[session] ${sid}`);
const cp = createCheckpoints({ dir: path.join(store.dir, sid + '.cp') }); cp.wrap(tools);
const trace = createTrace(path.join(store.dir, sid + '.trace.jsonl'));
let saved_n = prior.length + 1; store.append(sid, [userMsg]);
for await (const ev of runTurn({ provider, tools, permissions, signal: ac.signal, system: [loadMemory(root), skills.index()].filter(Boolean).join('\n\n'), ctx: { root, unrestricted: !opt.sandbox }, messages: drainInto(mailbox, selfId, [...prior, userMsg]) })) {
  trace.record(ev);
  if (ev.messages) { store.append(sid, ev.messages.slice(saved_n)); saved_n = ev.messages.length; }
  if (ev.type === 'text') process.stdout.write(ev.text);
  else if (ev.type === 'tool_result') console.error(`\n[tool ${ev.id}${ev.isError ? ' ERROR' : ''}] ${String(ev.output).slice(0, 200)}`);
  else if (ev.type === 'error') console.error('\n[error]', ev.error);
  else if (ev.type === 'usage') console.error(`\n[usage in=${ev.inputTokens} out=${ev.outputTokens}${ev.costUsd != null ? ' $' + ev.costUsd : ''}]`);
  else if (ev.type === 'done') { console.error(`\n[done: ${ev.reason}]`); rl?.close(); process.exit(ev.reason === 'end_turn' ? 0 : 1); }
}
