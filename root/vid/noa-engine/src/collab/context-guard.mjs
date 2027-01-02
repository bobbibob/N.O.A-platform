// Предохранитель контекста: решает по usage последнего хода, что делать перед следующим.
// Чистая функция + журнал решений; к боевой системе не подключён.
export function createContextGuard({
  softLimit = 100_000,   // с этого размера просим компактизацию
  hardLimit = 200_000,   // выше — компактизация обязательна, обычный ход не запускается
  maxCompactFails = 2,   // подряд неудачных компактизаций до остановки агента
  now = () => Date.now(),
} = {}) {
  if (!(softLimit > 0 && hardLimit > softLimit)) throw new Error('hardLimit must exceed softLimit');
  const state = new Map(); // agentId -> { fails, last }
  const log = [];

  const size = (u = {}) =>
    (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);

  function decide(agentId, usage) {
    const s = state.get(agentId) || { fails: 0, last: 0 };
    const ctx = size(usage);
    let action = 'ok';
    if (s.fails >= maxCompactFails && ctx >= softLimit) action = 'halt';
    else if (ctx >= hardLimit) action = 'compact-required';
    else if (ctx >= softLimit) action = 'compact';
    s.last = ctx;
    state.set(agentId, s);
    if (action !== 'ok') log.push({ at: now(), agentId, ctx, action });
    return { action, ctx };
  }

  // Результат компактизации: usage после неё; не уменьшила ниже softLimit — считаем неудачей.
  function compacted(agentId, usageAfter) {
    const s = state.get(agentId) || { fails: 0, last: 0 };
    const ctx = size(usageAfter);
    s.fails = ctx < softLimit ? 0 : s.fails + 1;
    s.last = ctx;
    state.set(agentId, s);
    log.push({ at: now(), agentId, ctx, action: ctx < softLimit ? 'compact-ok' : 'compact-failed' });
    return { ok: ctx < softLimit, ctx, fails: s.fails };
  }

  return { decide, compacted, log: () => log.slice(), size };
}
