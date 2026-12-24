// Детектор зацикливания и бюджет.
export class LoopDetector {
  constructor(limit = 3) { this.limit = limit; this.seen = new Map(); }
  // true, если один и тот же вызов (имя+вход) повторён limit раз подряд-или-всего
  hit(call) {
    const k = call.name + '\0' + JSON.stringify(call.input ?? null);
    const n = (this.seen.get(k) ?? 0) + 1;
    this.seen.set(k, n);
    return n >= this.limit;
  }
}
// Один инструмент подряд падает failLimit раз (вход меняется, но результат тот же) — тоже зацикливание.
export class FailStreak {
  constructor(limit = 5) { this.limit = limit; this.n = new Map(); }
  note(name, isError) { const v = isError ? (this.n.get(name) ?? 0) + 1 : 0; this.n.set(name, v); return v >= this.limit; }
}
export class Budget {
  constructor({ maxTokens = Infinity, maxCostUsd = Infinity } = {}) { Object.assign(this, { maxTokens, maxCostUsd, tokens: 0, costUsd: 0 }); }
  add(u) { this.tokens += (u.inputTokens || 0) + (u.outputTokens || 0); this.costUsd += u.costUsd || 0; }
  get exceeded() { return this.tokens > this.maxTokens || this.costUsd > this.maxCostUsd; }
}
