// Прослойка ctx v1 (SPEC work/ada/SPEC-module-ctx-F0.md): единый контракт ядра для модулей.
// Аддитивно: все старые поля moduleCtx остаются, добавляются hooks.on, caps, platform.agents.main, tools.register/invoke, preflight.
export const HOOK_EVENTS = { agentMessage: 'onAgentMessage', transcript: 'onTranscript', agentAction: 'onAgentAction' };
const TOOL_ID = /^[a-z0-9][a-z0-9-]{1,60}$/;
const bad = (message, status = 400, code) => Object.assign(new Error(message), { status, code });

export function createCtxV1({ timeoutMs = 15000 } = {}) {
  const registry = new Map();            // toolId -> { spec, owner }
  const enabledOverride = { get: () => undefined };   // подмена: (agentId, toolId) -> boolean|undefined (agent-tools.json)

  function buildCtx(base, { enabledFor } = {}) {
    const agents = base.platform?.agents;
    const mainId = () => agents?.mainId ?? null;
    // ВАЖНО: мутируем сам base.hooks (coreHooks), а не прототипную копию — иначе модуль,
    // который делает ctx.hooks.<имя> = api (конвенция модулей, напр. banners/entry.mjs),
    // пишет на объект-потомок, и код, держащий прямую ссылку на coreHooks (server.mjs),
    // этого никогда не увидит (баг rollq №358/359/362, найден 2026-10-28).
    const hooks = Object.assign(base.hooks ?? Object.create(null), {
      on(event, fn) {
        const method = HOOK_EVENTS[event];
        if (!method) throw bad(`Неизвестное событие «${event}».`, 400, 'bad_event');
        if (typeof fn !== 'function') throw bad('Обработчик должен быть функцией.', 400, 'bad_handler');
        const off = base.hooks?.[method]?.(fn);
        return typeof off === 'function' ? off : () => {};
      },
    });
    const caps = Object.freeze({
      version: 1,
      hooks: Object.freeze(Object.keys(HOOK_EVENTS).filter(e => typeof base.hooks?.[HOOK_EVENTS[e]] === 'function')),
      agents: Object.freeze(['list', 'activity', 'send', 'main'].filter(k => k === 'main' ? !!agents : typeof agents?.[k] === 'function')),
      tools: true,
      has(name) { const [group, item] = String(name).split('.'); const v = this[group]; return Array.isArray(v) ? v.includes(item) : item === undefined && !!v; },
    });
    const isEnabled = (agentId, toolId, spec) => {
      const explicit = enabledFor?.(agentId, toolId);
      if (typeof explicit === 'boolean') return explicit;
      const def = Array.isArray(spec.defaultAgents) ? spec.defaultAgents : ['main'];
      return def.includes('*') || def.includes(agentId) || (def.includes('main') && agentId === mainId());
    };
    const tools = {
      register(spec, owner = null) {
        if (!spec || typeof spec !== 'object' || !TOOL_ID.test(String(spec.id)) || typeof spec.handler !== 'function') throw bad('Инструмент: нужны id (a-z0-9-) и handler.', 400, 'bad_tool');
        if (registry.has(spec.id)) throw bad(`Инструмент «${spec.id}» уже зарегистрирован.`, 409, 'tool_exists');
        const entry = { spec: { defaultAgents: ['main'], ...spec }, owner };
        registry.set(spec.id, entry);
        return () => { if (registry.get(spec.id) === entry) registry.delete(spec.id); };
      },
      list: () => [...registry.values()].map(({ spec }) => ({ id: spec.id, title: spec.title ?? spec.id, description: spec.description ?? '', defaultAgents: spec.defaultAgents })),
      async invoke(agentId, toolId, args = {}) {
        const entry = registry.get(toolId);
        if (!entry) throw bad(`Инструмент «${toolId}» не найден.`, 404, 'tool_not_found');
        if (!isEnabled(agentId, toolId, entry.spec)) throw bad(`Инструмент «${toolId}» не включён для агента.`, 403, 'tool_disabled');
        let timer;
        try { return await Promise.race([Promise.resolve(entry.spec.handler(args, { agentId })), new Promise((_, rej) => { timer = setTimeout(() => rej(bad(`Инструмент «${toolId}» не ответил за ${timeoutMs} мс.`, 504, 'tool_timeout')), timeoutMs); })]); }
        finally { clearTimeout(timer); }
      },
    };
    // platform.agents: прежний объект с геттерами, плюс main = { id }
    const platformAgents = agents ? Object.create(agents, { main: { get: () => ({ id: mainId() }), enumerable: true } }) : agents;
    // собственные свойства (не прототип): модули делают {...ctx}, спред берёт только own
    const out = Object.defineProperties({}, Object.getOwnPropertyDescriptors(base));
    return Object.assign(out, { hooks, caps, tools, platform: { ...base.platform, agents: platformAgents } });
  }

  // Мягкий preflight: модуль (module.requires = ['hooks.agentMessage','agents.send',…]) vs caps. Не блокирует старт.
  function preflight(module, ctx) {
    const requires = Array.isArray(module?.requires) ? module.requires : [];
    const missing = requires.filter(name => !ctx.caps.has(name));
    return { ok: !missing.length, missing };
  }
  return { buildCtx, preflight, registry };
}
