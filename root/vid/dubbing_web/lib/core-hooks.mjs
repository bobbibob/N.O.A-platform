// Малые точки расширения ядра для модулей (T-AGMSG-1). Ни один сбой обработчика не влияет на ядро.
const TIMEOUT = Symbol('timeout');
export function createCoreHooks() {
  const lists = { agentMessage: [], transcript: [], agentAction: [] };
  const add = (name, fn) => { if (typeof fn !== 'function') return () => {}; lists[name].push(fn); return () => { const i = lists[name].indexOf(fn); if (i >= 0) lists[name].splice(i, 1); }; };
  return {
    // Модуль: ctx.hooks.onAgentMessage(({ id, from_id, to_id, text, at }) => {...}); возврат — функция снятия.
    onAgentMessage: fn => add('agentMessage', fn),
    // Модуль: ctx.hooks.onTranscript((history, { sessionId }) => history | undefined).
    onTranscript: fn => add('transcript', fn),
    // Модуль: ctx.hooks.onAgentAction(async (agentId, action) => строка-причина отказа | null). action: message|push|send-file|generate-image.
    onAgentAction: fn => add('agentAction', fn),
    // Вызывает ядро перед исходящим действием агента. Сбой/таймаут обработчика — действие разрешено (fail-open).
    async checkAgentAction(agentId, action) {
      for (const fn of [...lists.agentAction]) {
        let timer;
        try {
          const why = await Promise.race([Promise.resolve(fn(agentId, action)), new Promise(r => { timer = setTimeout(r, 1500, TIMEOUT); })]);
          if (why === TIMEOUT) { console.warn(`[hooks] onAgentAction timeout, fail-open agent=${agentId} action=${action}`); continue; }
          if (typeof why === 'string' && why) return why;
        }
        catch (e) { console.warn(`[hooks] onAgentAction error, fail-open agent=${agentId} action=${action}:`, e?.message); }
        finally { clearTimeout(timer); }
      }
      return null;
    },
    // Вызывает ядро. Неблокирующе: обработчики запускаются асинхронно, ошибки глотаются.
    emitAgentMessage(info) {
      for (const fn of [...lists.agentMessage]) queueMicrotask(() => { try { Promise.resolve(fn(info)).catch(e => console.warn('[hooks] onAgentMessage:', e?.message)); } catch (e) { console.warn('[hooks] onAgentMessage:', e?.message); } });
    },
    // Применяется к истории чата; сбой обработчика — история остаётся прежней.
    filterTranscript(history, meta) {
      let h = history;
      for (const fn of [...lists.transcript]) { try { const r = fn(h, meta); if (r && typeof r === 'object') h = r; } catch (e) { console.warn('[hooks] onTranscript:', e?.message); } }
      return h;
    },
  };
}
