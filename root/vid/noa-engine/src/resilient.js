// Устойчивость провайдера: если до первого события нет ответа за firstEventMs (или ошибка до вывода) — повтор с паузой; после retries — stop:error (его подхватит router).
// Агента это не останавливает: «Claude Code не ответил вовремя» превращается в повтор, затем в переключение на следующий провайдер.
export function resilient(provider, { firstEventMs = 120_000, retries = 2, backoffMs = 1000, onRetry } = {}) {
  return {
    name: provider.name,
    async *stream(req) {
      let lastErr;
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (req.signal?.aborted) return;
        const ac = new AbortController(); const onAbort = () => ac.abort(); req.signal?.addEventListener('abort', onAbort);
        let timer, timedOut = false, started = false, failed = false;
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ac.abort(); }, firstEventMs); };
        arm();
        try {
          const buffered = [];
          for await (const ev of provider.stream({ ...req, signal: ac.signal })) {
            if (!started) { clearTimeout(timer); }
            if (ev.type === 'stop' && ev.reason === 'error' && !started) { failed = true; lastErr = ev.error; break; }
            if (ev.type === 'text' || ev.type === 'tool_call') { started = true; yield* buffered.splice(0); yield ev; }
            else if (started) yield ev; else buffered.push(ev);
          }
          if (timedOut) { failed = true; lastErr = `нет ответа за ${firstEventMs} мс`; }
          if (!failed) { yield* buffered; return; }
        } catch (e) {
          if (started || req.signal?.aborted) throw e;
          failed = true; lastErr = timedOut ? `нет ответа за ${firstEventMs} мс` : String(e?.message ?? e);
        } finally { clearTimeout(timer); req.signal?.removeEventListener('abort', onAbort); }
        if (started) return;
        if (attempt < retries) { onRetry?.({ attempt: attempt + 1, error: lastErr }); await new Promise(r => setTimeout(r, backoffMs * (attempt + 1))); }
      }
      yield { type: 'stop', reason: 'error', error: lastErr };
    },
  };
}
