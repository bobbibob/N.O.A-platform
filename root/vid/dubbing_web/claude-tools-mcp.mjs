#!/usr/bin/env node
// Local stdio MCP server for one Claude Code turn of a web agent (started by the Claude CLI via
// --mcp-config). Node built-ins only; it talks only to the web server on loopback with the per-turn
// token from its environment. Tools:
//   approve      — the --permission-prompt-tool: asks the user in the web panel and waits for the answer
//   list_agents  — registered web agents (id, name, engine)
//   send_message — a task/message to another registered web agent (same route as web_agents.send_message)
//   room_post    — a reply into a shared room (sender = this turn's agent, server-side)
//   push_robert  — push to the owner's device, ONLY for important/urgent things (throttled server-side)
//   generate_image — a picture for the user in this chat (only in a turn started by the user's message)
//   ask_options  — question with answer options (checkboxes in the panel); the answer comes back as a user message
//   pinned_banner — top-of-chat pinned banner (list/get/set/clear); every agent owns its own session_id
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const WEB = process.env.CLAUDE_TOOLS_WEB || 'http://127.0.0.1:3000';
const AGENT = process.env.CLAUDE_TOOLS_AGENT || '';
// Решение владельца 07.11: push на телефон — только у координатора (основная сессия сети); остальным инструмент не выдаётся.
const PUSH_OWNER = process.env.CLAUDE_TOOLS_PUSH_OWNER || 'ses_noa05xit6qvs2lsiri0sjyky03';
const canPush = AGENT === PUSH_OWNER;
const TOKEN = process.env.CLAUDE_TOOLS_TOKEN || '';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(WEB)) { process.stderr.write('loopback only\n'); process.exit(2); }

const TOOLS = [
  { name: 'approve', description: 'Permission prompt: asks the user in the web panel whether this tool call may run.',
    inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } },
  { name: 'content_studio', description: 'Студия контента (витрина готовых роликов) — только для ОТК с допуском. Действия: list_accepted; describe (sku, rid, title?, description); ready; publish; unpublish; accept; reject (reason). Публикуется только принятый ролик с описанием: accept → describe → ready → publish. Удаление недоступно.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['describe', 'ready', 'publish', 'unpublish', 'list_accepted', 'accept', 'reject'] }, sku: { type: 'string' }, rid: { type: 'string' }, title: { type: 'string', maxLength: 120 }, description: { type: 'string', maxLength: 2000 }, reason: { type: 'string', maxLength: 400 } }, required: ['action'] } },
  { name: 'ml_auto_story', description: '«Авто видео» студии /ml — только для агента-режиссёра с допуском. list: заказы, ждущие раскадровку (id, описание, длительность, n сцен по 4 с, формат, путь к фото товара). scenes (id, scenes): ровно n строк-промптов, по одной на 4-секундный клип; товар с фото сохраняется во всех сценах, каждая сцена продолжает предыдущую.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'scenes'] }, id: { type: 'string' }, scenes: { type: 'array', items: { type: 'string', maxLength: 1000 }, maxItems: 14 } }, required: ['action'] } },
  { name: 'list_agents', description: 'List the registered agents of the web panel (id, name, kind, engine). Use the id with send_message.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'generate_image', description: 'Generate a picture for the user (owner) and show it in this chat right with your answer. Use it when a picture explains better. ONLY in a turn started by the user\'s own message — not for agent-to-agent messages, rooms, your own checks or background work (the server refuses those). Quota: shared «chats/agents» part of the daily limit.',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string', maxLength: 1000, description: 'What to draw (Russian or English).' }, format: { type: 'string', enum: ['square', 'landscape', 'portrait'] } }, required: ['prompt'] } },
  { name: 'send_file', description: 'Send a ready file from disk to the user in this chat (absolute path under /opt/noa, /tmp or /root/work, up to 200 MB; no keys/configs). ONLY in a turn started by the user\'s own message.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' }, text: { type: 'string', maxLength: 2000, description: 'Caption.' } }, required: ['path'] } },
  { name: 'push_robert', description: 'Push notification to owner\'s phone under your avatar (tap opens your chat). ONLY for important things: a failure/blocker, a finished result, a needed decision — never routine. urgent=true shows a banner with sound (only if attention is needed immediately); default is quiet in the tray. Limits per agent: 3 urgent/h, 6 quiet/h; the same text within 30 min is collapsed. Questions and decisions for owner go through coordinator (send_message), not here.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 500 }, title: { type: 'string', maxLength: 100 }, urgent: { type: 'boolean' } }, required: ['text'] } },
  { name: 'voice_invite', description: 'Voice mode: invite another agent (by id from list_agents) into the current voice conversation. Only a participant of the conversation can invite; errors: not_participant, unknown_agent, already_in, no_session.',
    inputSchema: { type: 'object', properties: { agent: { type: 'string', minLength: 1, maxLength: 120 } }, required: ['agent'] } },
  { name: 'voice_speak', description: 'Voice mode: say text aloud in the current voice conversation (your own voice). Only participants can speak; up to 1000 characters; errors: not_participant, too_long, no_session.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 1000 } }, required: ['text'] } },
  { name: 'send_message', description: 'Send a task or message to another registered web agent (by id from list_agents). The recipient answers in its own session.',
    inputSchema: { type: 'object', properties: { to_id: { type: 'string' }, text: { type: 'string', maxLength: 8000 } }, required: ['to_id', 'text'] } },
  { name: 'room_post', description: 'Post into a shared room (room_id from the room message you are answering). Use it to REPLY in a room: your answer then appears in the room feed, not in your personal chat. to: "all" (default; every other active participant), "user" (only the human) or a participant id. Do not post just to acknowledge; every post to agents spends a shared hop budget.',
    inputSchema: { type: 'object', properties: { room_id: { type: 'string' }, text: { type: 'string', minLength: 1, maxLength: 8000 }, to: { type: 'string', description: 'all | user | <participant id>' } }, required: ['room_id', 'text'] } },
  { name: 'ask_options', description: 'Ask the user (owner) a question with answer options: the panel shows checkboxes/radio and a Send button; the chosen answer arrives as the next user message in your chat. Does NOT block: ask, then finish your reply and wait. 2-10 options.',
    inputSchema: { type: 'object', properties: { question: { type: 'string', maxLength: 500 }, options: { type: 'array', items: { type: 'string', maxLength: 200 }, minItems: 2, maxItems: 10 }, multiple: { type: 'boolean', description: 'Allow several options (checkboxes).' }, allow_custom: { type: 'boolean', description: 'Allow a free-text answer.' }, title: { type: 'string', maxLength: 100 } }, required: ['question', 'options'] } },
  { name: 'deep_sleep', description: 'DEEP SLEEP switch for an agent: while on, NO model-originated message (agents, rooms, banners, reminders, Archivist, timers, restart resume) reaches it; senders get "agent in deep sleep, not delivered". Messages from owner (human) still pass. MAIN AGENT ONLY (others get 403).',
    inputSchema: { type: 'object', properties: { agent_id: { type: 'string' }, on: { type: 'boolean' } }, required: ['agent_id', 'on'] } },
  { name: 'angry_ping', description: 'AGGRESSIVE PING to another registered web agent (id from list_agents): tells it the sender is very angry and it must drop side work and deliver the result as soon as possible. MAIN AGENT ONLY (others get 403). Use ONLY when the recipient is overdue on an agreed task; repeated pings within 30 min escalate (levels 1-3), at most one per 20 s per recipient.',
    inputSchema: { type: 'object', properties: { to_id: { type: 'string' }, note: { type: 'string', maxLength: 500, description: 'Короткий комментарий: чего именно ждём.' } }, required: ['to_id'] } },
  { name: 'create_agent', description: 'Create a new agent in YOUR department. ONLY department heads (others and technical agents get 403). The department (project) is set by the server; the network head may pass project (any existing department id) or omit it for an agent outside departments; at most 10 agents per department; the new agent reports to you, push access none. Train it afterwards per /opt/noa/rules/new-agents.md.',
    inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1, maxLength: 60 }, zone: { type: 'string', maxLength: 60 }, engine: { type: 'string', enum: ['claude', 'opencode'], description: 'Default claude.' }, instructions: { type: 'string', maxLength: 8000 }, project: { type: 'string', maxLength: 40, description: 'Department id (network head only; ignored for department heads).' } }, required: ['title'] } },
  { name: 'pinned_banner', description: 'Pinned banner shown at the top of a chat session in the web panel (list / get / set / clear). Every agent may get/set/clear its OWN session_id (yours, from list_agents); the unfiltered "list" (no session_id) and reading/writing another agent\'s session stay restricted to a server-side admin allow-list — other callers get a 403.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'get', 'set', 'clear'] }, session_id: { type: 'string', description: 'Required for get/set/clear.' }, text: { type: 'string', maxLength: 4000, description: 'Required for set.' } }, required: ['action'] } },
];

// T-IDLE-45: no request may hang forever (it froze the whole Claude turn for 45 min). 60 s by default; routes that legitimately wait
// (permission long-poll, ask, image, voice) get 5 min. A timed-out GET is retried once; a POST fails with a clear error the agent can act on.
const LONG_ROUTES = /\/(permission|ask|generate-image|voice-invite|voice-speak|send-file|create-agent|module\/[a-z0-9-]+)(\?|$)/;
async function web(method, route, body, attempt = 0) {
  const ms = Number(process.env.CLAUDE_TOOLS_WEB_TIMEOUT_MS) || (LONG_ROUTES.test(route) ? 300_000 : 60_000);
  let res;
  try { res = await fetch(WEB + route, { method, signal: AbortSignal.timeout(ms), headers: { 'Content-Type': 'application/json', 'X-Claude-Tools-Token': TOKEN, 'X-Claude-Tools-Agent': AGENT }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      if (method === 'GET' && attempt < 1) return web(method, route, body, attempt + 1);
      throw Object.assign(new Error(`Сервер веб-панели не ответил за ${Math.round(ms / 1000)} с (${route.split('?')[0]}). Повтори вызов позже.`), { status: 504 });
    }
    throw error;
  }
  const value = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(value.error || `HTTP ${res.status}`), { status: res.status });
  return value;
}
const text = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });

async function call(name, args = {}) {
  if (name === 'approve') {
    try {
      const created = await web('POST', '/api/internal/claude-tools/permission', { tool_name: String(args.tool_name || ''), input: args.input && typeof args.input === 'object' ? args.input : {}, tool_use_id: args.tool_use_id });
      let decision = created.decision || { pending: true };
      // Short polls: each request stays well below HTTP timeouts; the user may take minutes.
      while (decision.pending && created.id) decision = await web('GET', `/api/internal/claude-tools/permission?id=${encodeURIComponent(created.id)}`);
      return text(decision.behavior === 'allow' ? { behavior: 'allow', updatedInput: args.input || {} } : { behavior: 'deny', message: decision.message || 'Пользователь отклонил действие.' });
    } catch (error) { return text({ behavior: 'deny', message: 'Разрешение не получено: ' + String(error.message).slice(0, 200) }); }   // fail closed
  }
  if (name === 'list_agents') return text(await web('GET', '/api/internal/claude-tools/agents'));
  if (name === 'generate_image') return text(await web('POST', '/api/internal/claude-tools/generate-image', { prompt: String(args.prompt || ''), format: ['square', 'landscape', 'portrait'].includes(args.format) ? args.format : 'square' }));
  if (name === 'send_file') { await web('POST', '/api/internal/claude-tools/send-file', { path: String(args.path || ''), name: args.name ? String(args.name) : undefined, text: args.text ? String(args.text) : '' }); return text('Файл отправлен пользователю в этот чат.'); }
  if (name === 'voice_invite') return text(await web('POST', '/api/internal/claude-tools/voice-invite', { agent: String(args.agent || '') }));
  if (name === 'voice_speak') return text(await web('POST', '/api/internal/claude-tools/voice-speak', { text: String(args.text || '') }));
  if (name === 'push_robert' && !canPush) throw new Error('Push только у координатора. Напиши координатору send_message.');
  if (name === 'push_robert') return text(await web('POST', '/api/internal/claude-tools/push', { text: String(args.text || ''), ...(args.title ? { title: String(args.title) } : {}), urgent: args.urgent === true }));
  if (name === 'room_post') return text(await web('POST', '/api/internal/claude-tools/room-post', { room_id: String(args.room_id || ''), text: String(args.text || ''), ...(typeof args.to === 'string' && args.to ? { to: args.to } : {}), request_id: randomUUID() }));
  if (name === 'send_message') return text(await web('POST', '/api/internal/claude-tools/message', { to_id: String(args.to_id || ''), text: String(args.text || ''), request_id: randomUUID() }));
  if (name === 'ask_options') return text(await web('POST', '/api/internal/claude-tools/ask', { question: String(args.question || ''), options: Array.isArray(args.options) ? args.options.map(String) : [], multiple: args.multiple === true, allow_custom: args.allow_custom === true, ...(args.title ? { title: String(args.title) } : {}) }));
  if (name === 'deep_sleep') return text(await web('POST', '/api/internal/claude-tools/deep-sleep', { agent_id: String(args.agent_id || ''), on: args.on === true }));
  if (name === 'angry_ping') return text(await web('POST', '/api/internal/claude-tools/angry-ping', { to_id: String(args.to_id || ''), note: args.note ? String(args.note) : '' }));
  if (name === 'ml_auto_story') return text(await web('POST', '/api/internal/claude-tools/module/ml-auto', { action: String(args.action || ''), ...(typeof args.id === 'string' ? { id: args.id } : {}), ...(Array.isArray(args.scenes) ? { scenes: args.scenes.map(String) } : {}) }));
  if (name === 'content_studio') return text(await web('POST', '/api/internal/claude-tools/module/content-studio', Object.fromEntries(['action', 'sku', 'rid', 'title', 'description', 'reason'].filter(k => typeof args[k] === 'string').map(k => [k, args[k]]))));
  if (name === 'create_agent') return text(await web('POST', '/api/internal/claude-tools/create-agent', { title: String(args.title || ''), ...(args.zone ? { zone: String(args.zone) } : {}), ...(args.engine ? { engine: String(args.engine) } : {}), ...(args.project ? { project: String(args.project) } : {}), ...(args.instructions ? { instructions: String(args.instructions) } : {}) }));
  if (name === 'pinned_banner') {
    const action = args.action;
    if (action === 'list') return text(await web('GET', '/api/internal/claude-tools/pinned-banner'));
    if (action === 'get') return text(await web('GET', `/api/internal/claude-tools/pinned-banner?session_id=${encodeURIComponent(String(args.session_id || ''))}`));
    if (action === 'set') return text(await web('POST', '/api/internal/claude-tools/pinned-banner', { session_id: String(args.session_id || ''), text: String(args.text || '') }));
    if (action === 'clear') return text(await web('POST', '/api/internal/claude-tools/pinned-banner', { session_id: String(args.session_id || ''), text: null }));
    throw Object.assign(new Error('action: list, get, set или clear'), { code: -32602 });
  }
  throw Object.assign(new Error('unknown tool'), { code: -32601 });
}

const out = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
createInterface({ input: process.stdin }).on('line', async line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;                       // notifications (initialized, cancelled)
  try {
    if (msg.method === 'initialize') return out({ id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'web', version: '1.0.0' } } });
    if (msg.method === 'ping') return out({ id: msg.id, result: {} });
    if (msg.method === 'tools/list') return out({ id: msg.id, result: { tools: canPush ? TOOLS : TOOLS.filter(tool => tool.name !== 'push_robert') } });
    if (msg.method === 'tools/call') {
      try { return out({ id: msg.id, result: await call(msg.params?.name, msg.params?.arguments) }); }
      catch (error) { if (error.code === -32601) throw error; return out({ id: msg.id, result: { ...text('Ошибка: ' + String(error.message).slice(0, 300)), isError: true } }); }
    }
    out({ id: msg.id, error: { code: -32601, message: 'method not found' } });
  } catch (error) { out({ id: msg.id, error: { code: error.code || -32603, message: String(error.message) } }); }
});
