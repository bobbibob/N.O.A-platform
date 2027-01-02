import { randomUUID } from 'node:crypto';
import { readFile, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { AGENT_PERSONAL_RULE_LINE } from './channel-rule.mjs';
import { ownerName } from './owner-name.mjs';

// Load explicitly as an OpenCode V2 plugin. Never expose a web cookie or worker token to the model.
export function createAgentMessagingPlugin({ registryFile = '/root/.config/noa/web-chat-sessions.json', mainSessionFile = '/root/.config/noa/web-session-id', root = '/opt/noa', now = Date.now, generationKeyFile = '/root/.config/noa/gen-key-agents', web = 'http://127.0.0.1:3000', fetchImpl = fetch } = {}) {
  const idPattern = /^ses[a-zA-Z0-9_-]+$/;
  // Scanning back from "now": a real 'user' message anywhere in the still-open turn counts, even if a
  // later 'synthetic' entry (inter-agent relay, archivist) landed after it in the same turn — only the
  // previous turn's own 'assistant' reply (a real boundary) stops the scan. Pure background/agent turns
  // (synthetic only, no 'user' before the boundary) stay blocked.
  function turnStartedByUser(history) {
    for (let i = history.length - 1; i >= 0; i--) {
      const type = history[i]?.type;
      if (type === 'user') return true;
      if (type === 'assistant') return false;
    }
    return false;
  }
  async function managed(entry) {
    if (!entry || entry.app_managed !== true || !['agent', 'subagent'].includes(entry.kind) || !idPattern.test(entry.id) || entry.root !== root) return false;
    const base = path.join(root, 'web-agents');
    if (typeof entry.directory !== 'string' || path.dirname(entry.directory) !== base || !/^agent-[a-z0-9-]+$/.test(path.basename(entry.directory))) return false;
    try {
      if ((await lstat(entry.directory)).isSymbolicLink() || await realpath(base) !== base || await realpath(entry.directory) !== entry.directory) return false;
      const marker = JSON.parse(await readFile(path.join(entry.directory, '.alina-web-agent.json'), 'utf8'));
      return marker.id === entry.id;
    } catch { return false; }
  }
  const plugin = {
    id: 'alina.web-agent-messaging',
    async setup(ctx) {
      const owner = ownerName();
      await ctx.tool.transform(editor => {
        editor.namespace({ name: 'web_agents', description: 'Обмен короткими сообщениями между зарегистрированными web-агентами.' });
        // A picture for the user in this chat — ONLY in a turn started by the user's own message (not synthetic agent messages).
        editor.add({
          name: 'generate_image',
          description: 'Сгенерировать картинку для пользователя и показать её в этом чате (когда так нагляднее). Только в ответ на сообщение человека — не для переписки агентов, своих проверок и фоновых задач.',
          input: { type: 'object', properties: { prompt: { type: 'string', minLength: 1, maxLength: 1000 }, format: { type: 'string', enum: ['square', 'landscape', 'portrait'] } }, required: ['prompt'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            const history = await ctx.session.context({ sessionID: session });
            if (!turnStartedByUser(history)) throw new Error('Картинки генерируются только для человека — в ответ на его сообщение (не для сообщений агентов и фоновой работы).');
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const response = await fetchImpl(`${web}/api/internal/agent-tools/generate-image`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, user_turn: true, prompt: String(input?.prompt || ''), format: input?.format || 'square' }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: 'Картинка уже показана пользователю в этом чате.' };
          },
        });
        editor.add({
          name: 'send_file',
          description: 'Отправить пользователю в этот чат готовый файл с диска (абсолютный путь в /opt/noa, /tmp или /root/work, до 200 МБ; не ключи и не конфиги). Только в ответ на сообщение человека.',
          input: { type: 'object', properties: { path: { type: 'string', minLength: 1 }, name: { type: 'string' }, text: { type: 'string', maxLength: 2000 } }, required: ['path'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            const history = await ctx.session.context({ sessionID: session });
            if (!turnStartedByUser(history)) throw new Error('Файлы отправляются только человеку — в ответ на его сообщение (не для сообщений агентов и фоновой работы).');
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const response = await fetchImpl(`${web}/api/internal/agent-tools/send-file`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, user_turn: true, path: String(input?.path || ''), name: input?.name, text: input?.text || '' }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: 'Файл уже отправлен пользователю в этот чат.' };
          },
        });
        // Push to the owner's device: ONLY the main session (coordinator) — decision 07.11.2026 (15.10 rule revoked); server re-checks with 403.
        editor.add({
          name: 'push_robert',
          description: `Push ${owner.dative} на устройство — для координатора (основная сессия) и агентов с выданным push-доступом (Вулкан: только важное — сбой, блокер, готовый результат). Остальным отказ: всё нужное ${owner.dative} пиши координатору через send_message.`,
          input: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 500 }, title: { type: 'string', maxLength: 100 }, urgent: { type: 'boolean' } }, required: ['text'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            // координатор (main) и агенты с push_access='important' (решение владельца 20.11.2026, Вулкан); остальным — 403 на сервере.
            if (session !== (await readFile(mainSessionFile, 'utf8').catch(() => '')).trim()) { /* не main: окончательное решение по push_access принимает сервер (403 при отказе) */ }
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const response = await fetchImpl(`${web}/api/internal/agent-tools/push`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, text: String(input?.text || ''), ...(input?.title ? { title: String(input.title) } : {}), urgent: input?.urgent === true }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: data.urgent ? `Срочный push отправлен ${owner.dative}.` : `Push (тихий) отправлен ${owner.dative}.` };
          },
        });
        // Rooms core: reply into a shared room feed. The sender is the invocation session (server re-checks participation).
        editor.add({
          name: 'room_post',
          description: 'Ответить в общую комнату (room_id — из сообщения комнаты, на которое отвечаешь): ответ появится в ленте комнаты, а не в личном чате. to: "all" (по умолчанию, все остальные участники), "user" (только человек) или id участника. Не пиши ради подтверждения; каждое сообщение агентам тратит общий лимит шагов.',
          input: { type: 'object', properties: { room_id: { type: 'string' }, text: { type: 'string', minLength: 1, maxLength: 8000 }, to: { type: 'string' } }, required: ['room_id', 'text'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const response = await fetchImpl(`${web}/api/internal/agent-tools/room-post`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, room_id: input.room_id, text: input.text, ...(input.to ? { to: input.to } : {}), request_id: randomUUID() }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: 'Сообщение опубликовано в комнате.' };
          },
        });
        // Question with options for the user (checkboxes in the panel); the answer arrives as the next user message.
        editor.add({
          name: 'ask_options',
          description: `Задать пользователю (${owner.dative}) вопрос с вариантами: в панели появятся чекбоксы/кнопки выбора и «Отправить»; ответ придёт следующим сообщением в ваш чат. НЕ блокирует: задайте вопрос, завершите ответ и ждите. 2–10 вариантов.`,
          input: { type: 'object', properties: { question: { type: 'string', maxLength: 500 }, options: { type: 'array', items: { type: 'string', maxLength: 200 }, minItems: 2, maxItems: 10 }, multiple: { type: 'boolean' }, allow_custom: { type: 'boolean' }, title: { type: 'string', maxLength: 100 } }, required: ['question', 'options'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const response = await fetchImpl(`${web}/api/internal/agent-tools/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, ...input }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: 'Вопрос показан пользователю. Завершите ответ — выбор придёт следующим сообщением.' };
          },
        });
        // T-DEEPSLEEP-1: deep sleep switch (main agent only; server answers 403 to others).
        editor.add({
          name: 'deep_sleep',
          description: 'ГЛУБОКИЙ СОН агента (id из list_agents): пока включён, ему не доставляется ни одно сообщение от моделей (агенты, комнаты, баннеры, напоминания, Архивариус, таймеры, рассылка «продолжайте»); отправитель сразу получает «агент в глубоком сне». Сообщения владельца проходят. ТОЛЬКО ГЛАВНЫЙ АГЕНТ (у других 403).',
          input: { type: 'object', properties: { agent_id: { type: 'string' }, on: { type: 'boolean' } }, required: ['agent_id', 'on'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const response = await fetchImpl(`${web}/api/internal/agent-tools/deep-sleep`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, agent_id: input.agent_id, on: input.on === true }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: `Глубокий сон агента ${input.agent_id}: ${data.deep_sleep ? 'включён' : 'выключен'}.` };
          },
        });
        // Aggressive ping: urgent "very angry" signal to another agent — drop side work, deliver the result ASAP.
        editor.add({
          name: 'angry_ping',
          description: 'АГРЕССИВНЫЙ ПИНГ другому веб-агенту (id из list_agents): сообщает, что отправитель очень зол и получателю нужно бросить побочное и как можно скорее выдать результат. Только если получатель просрочил согласованную задачу. Повторы за 30 минут повышают уровень (1–3); не чаще раза в 20 с на получателя.',
          input: { type: 'object', properties: { to_id: { type: 'string' }, note: { type: 'string', maxLength: 500 } }, required: ['to_id'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const response = await fetchImpl(`${web}/api/internal/agent-tools/angry-ping`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, to_id: input.to_id, note: input.note || '' }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: `Агрессивный пинг (уровень ${data.level}) доставлен агенту ${input.to_id}.` };
          },
        });
        // Pinned status banner at the top of YOUR OWN chat in the web panel. Manages only your session.
        editor.add({
          name: 'pinned_banner',
          description: 'Закреплённый статус-баннер вверху ВАШЕГО чата в веб-панели (только ваша сессия). action=set — показать/обновить (нужен text, до 4000 символов); action=clear — снять; action=get — прочитать текущий. Пример: {"action":"set","text":"VPS2: идёт восстановление, 3/8 заданий"}.',
          input: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'set', 'clear'] }, text: { type: 'string', maxLength: 4000 } }, required: ['action'], additionalProperties: false },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const session = invocation.sessionID;
            if (!idPattern.test(session || '')) throw new Error('Неизвестная сессия.');
            const key = (await readFile(generationKeyFile, 'utf8')).trim();
            const action = input?.action;
            if (action === 'get') {
              const response = await fetchImpl(`${web}/api/internal/agent-tools/pinned-banner?session_id=${encodeURIComponent(session)}`, { headers: { 'X-Generation-Key': key } });
              const data = await response.json().catch(() => ({}));
              if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
              return { content: data.pinned ? `Текущий баннер: ${data.pinned}` : 'Баннер сейчас не задан.' };
            }
            if (action === 'set' && (typeof input?.text !== 'string' || !input.text.trim())) throw new Error('Для action=set укажите непустой text баннера.');
            const response = await fetchImpl(`${web}/api/internal/agent-tools/pinned-banner`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: session, text: action === 'clear' ? null : String(input?.text || '') }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return { content: action === 'clear' ? 'Баннер снят.' : 'Баннер обновлён и показан вверху вашего чата.' };
          },
        });
        editor.add({
          name: 'send_message',
          description: 'Передать короткое сообщение другому управляемому web-агенту по ID. Не пересылай полученное сообщение дальше автоматически.',
          input: {
            type: 'object',
            properties: { to_id: { type: 'string' }, text: { type: 'string', minLength: 1, maxLength: 2000 } },
            required: ['to_id', 'text'], additionalProperties: false,
          },
          options: { namespace: 'web_agents', codemode: true },
          execute: async (input, invocation) => {
            const from = invocation.sessionID; // V2 server-owned Tool.Context, never a model argument.
            const to = input?.to_id;
            const text = input?.text;
            if (!idPattern.test(from || '') || !idPattern.test(to || '') || from === to || typeof text !== 'string' || !text.trim() || text.length > 2000) throw new Error('Некорректный адресат или текст.');
            const registry = JSON.parse(await readFile(registryFile, 'utf8'));
            if (!Array.isArray(registry)) throw new Error('Реестр web-агентов недоступен.');
            const mainID = (await readFile(mainSessionFile, 'utf8')).trim();
            const main = idPattern.test(mainID) ? { id: mainID, title: 'Главный агент', directory: root } : null;
            const sender = from === mainID ? main : registry.find(entry => entry.id === from);
            const recipient = to === mainID ? main : registry.find(entry => entry.id === to);
            if (!sender || !recipient || from !== mainID && !(await managed(sender)) || to !== mainID && !(await managed(recipient))) throw new Error('Доступны только зарегистрированные управляемые web-агенты.');
            // Confirm both persisted IDs still map to live OpenCode sessions (catches stale/deleted registry
            // entries). Do not compare the session's current working directory to the registry's home folder:
            // an agent legitimately cd's around while doing its job (e.g. into vps2_project to manage VPS2), so
            // that directory drifts away from its home and is not a security signal — sessionID itself is
            // server-owned (see `from` above) and already unforgeable; `managed()` already checked the registry.
            await Promise.all([ctx.session.get({ sessionID: from }), ctx.session.get({ sessionID: to })]);
            const history = await ctx.session.context({ sessionID: from });
            const latest = [...history].reverse().find(item => ['user', 'synthetic'].includes(item.type));
            // Anti-loop relay-depth counter. ONLY a synthetic produced by THIS tool (trusted source) with a
            // valid integer hop continues an existing relay chain. A user turn, a foreign/legacy synthetic
            // (e.g. a status-hook injection or a message delivered before `hop` existed), or a malformed
            // hop all reset to a fresh chain (hop 0) instead of throwing — a stray injected synthetic must
            // never permanently brick a legitimate reply. This does not widen who may message whom: the
            // sender/recipient are already validated above.
            //
            // The counter resets to 0 on every new user (human) turn and otherwise climbs by 1 per relay,
            // so it measures how many agent→agent messages have fired since a human last spoke — regardless
            // of the loop topology (A↔B ping-pong, A→B→C→A cycles, fan-out, all counted the same). The cap
            // is deliberately generous (MAX_RELAY_HOPS): real liaison coordination (e.g. координатор↔связной running
            // a task across several turns) never approaches it, so it no longer dies after a single reply —
            // owner 18.10.2026: "дай ей инструмент и проверяй сколько хочешь". A genuine runaway loop fires
            // messages back-to-back with no human in the chain and so trips the cap quickly; the rejection
            // then fails safe (one message refused, the agent continues other work) and a human sees the
            // burst. The reset-on-user-turn means owner speaking anywhere always re-opens the chain.
            const MAX_RELAY_HOPS = 60;
            const trusted = latest?.type === 'synthetic' && latest.metadata?.source === 'alina-dubbing-web-agent' && Number.isInteger(latest.metadata?.hop);
            const previousHop = trusted ? latest.metadata.hop : -1;
            const hop = previousHop + 1;
            if (hop > MAX_RELAY_HOPS) throw new Error('Слишком длинная цепочка сообщений без участия человека; дождитесь нового задания пользователя.');
            // P1 (техник, 13.12): получатель на Claude Code — НЕ слать синтетик в его OpenCode-сессию
            // (resume:true стартует OpenCode-ход с устаревшей моделью сессии, напр. gpt-6-sol → model_not_found).
            // Доставляем через серверный agent-tools/message → deliverAgentMessage (ветка по engineOf).
            const recipientEngine = to === mainID
              ? await readFile(registryFile + '.main-settings', 'utf8').then(t => JSON.parse(t)?.engine).catch(() => null)
              : recipient?.engine;
            if (recipientEngine === 'claude') {
              const key = (await readFile(generationKeyFile, 'utf8')).trim();
              const response = await fetchImpl(`${web}/api/internal/agent-tools/message`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Key': key }, body: JSON.stringify({ session_id: from, to_id: to, text: text.trim(), request_id: randomUUID() }) });
              const data = await response.json().catch(() => ({}));
              if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
              return { content: `Сообщение доставлено веб-агенту ${to}.` };
            }
            // owner explicitly removed the inter-agent hourly message cap.
            const admitted = await ctx.session.synthetic({ sessionID: to, text: `[Сообщение от веб-агента ${sender.title} (${from})]\n${AGENT_PERSONAL_RULE_LINE}\n${text.trim()}`, description: 'Сообщение от веб-агента', metadata: { source: 'alina-dubbing-web-agent', from_id: from, hop }, delivery: 'queue', resume: true });
            if (admitted?.sessionID !== to || admitted?.type !== 'synthetic') throw new Error('OpenCode не подтвердил доставку сообщения.');
            return { content: `Сообщение доставлено веб-агенту ${to}.` };
          },
        });
      });
    },
  };
  return plugin;
}

export default createAgentMessagingPlugin();
