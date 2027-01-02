// Маршрутизатор: пробует провайдеров по порядку; при stop:error (или исключении) ДО первого text/tool_call — переключается на следующий.
// После начала вывода переключение невозможно (дубли), ошибка отдаётся как есть. price: {inPerM,outPerM} в USD → costUsd в usage.
export function routerProvider(providers, { onSwitch } = {}) {
  return {
    name: 'router(' + providers.map(p => p.provider?.name ?? p.name).join('>') + ')',
    async *stream(req) {
      let last;
      for (let i = 0; i < providers.length; i++) {
        const entry = providers[i], p = entry.provider ?? entry, price = entry.price;
        const buffered = []; let started = false, failed = false;
        try {
          for await (const ev of p.stream({ ...req, model: entry.model ?? req.model })) {
            if (ev.type === 'usage' && price && ev.costUsd == null) ev.costUsd = (ev.inputTokens * price.inPerM + ev.outputTokens * price.outPerM) / 1e6;
            if (ev.type === 'stop' && ev.reason === 'error' && !started) { failed = true; last = ev; break; }
            if (ev.type === 'text' || ev.type === 'tool_call') {
              if (!started) { started = true; yield* buffered; buffered.length = 0; }
              yield ev;
            } else if (started) yield ev; else buffered.push(ev);
          }
        } catch (e) {
          if (started || req.signal?.aborted) throw e;
          failed = true; last = { type: 'stop', reason: 'error', error: String(e?.message ?? e) };
        }
        if (!failed) { yield* buffered; return; }
        onSwitch?.({ from: p.name, to: providers[i + 1] ? (providers[i + 1].provider ?? providers[i + 1]).name : null, error: last });
      }
      yield last ?? { type: 'stop', reason: 'error', error: 'no providers' };
    },
  };
}
