// Сценарный провайдер для тестов: script = массив ходов, каждый — массив ProviderEvent.
export function mockProvider(script) {
  let i = 0;
  return {
    name: 'mock',
    calls: [],
    async *stream(req) {
      this.calls.push(req.messages.length);
      for (const ev of script[i++] ?? [{ type: 'stop', reason: 'end_turn' }]) {
        if (req.signal?.aborted) return;
        yield ev;
      }
    },
  };
}
