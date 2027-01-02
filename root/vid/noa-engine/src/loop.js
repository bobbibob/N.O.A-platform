import { assertProvider } from './provider.js';
import { assertBrand } from './brand.js';
import { LoopDetector, FailStreak, Budget } from './guards.js';

// runTurn: агентный цикл. Возвращает async-генератор событий для трассы/UI:
//  text, tool_call, tool_result, usage, done{reason}, error.
// Параллельные tool_call одного хода выполняются через Promise.all; порядок результатов = порядку вызовов.
export async function* runTurn({
  provider, tools, messages, system = '', model, permissions, signal,
  maxSteps = 60, budget = new Budget(), loop = new LoopDetector(), fails = new FailStreak(), ctx = {},
}) {
  assertBrand();
  assertProvider(provider);
  const history = [...messages];
  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) { yield { type: 'done', reason: 'aborted' }; return; }
    const text = []; const calls = []; let stop = 'end_turn';
    try {
      for await (const ev of provider.stream({ system, messages: history, tools: tools.list(), signal, model })) {
        if (ev.type === 'text') { text.push(ev.text); yield ev; }
        else if (ev.type === 'tool_call') { if (!ev.external) calls.push(ev); yield ev; }  // external: инструмент выполнил внешний цикл, только трасса
        else if (ev.type === 'usage') { budget.add(ev); yield ev; }
        else if (ev.type === 'stop') { stop = ev.reason; if (ev.error) { yield { type: 'error', error: ev.error }; } }
      }
    } catch (e) {
      if (signal?.aborted) { yield { type: 'done', reason: 'aborted' }; return; }
      yield { type: 'error', error: String(e?.message ?? e) }; yield { type: 'done', reason: 'error' }; return;
    }
    const blocks = [];
    if (text.length) blocks.push({ type: 'text', text: text.join('') });
    blocks.push(...calls.map(c => ({ type: 'tool_call', id: c.id, name: c.name, input: c.input })));
    if (blocks.length) history.push({ role: 'assistant', content: blocks });
    if (!calls.length) { yield { type: 'done', reason: stop === 'error' ? 'error' : 'end_turn', messages: history }; return; }
    if (budget.exceeded) { yield { type: 'done', reason: 'budget', messages: history }; return; }

    const results = await Promise.all(calls.map(async c => {
      const tool = tools.get(c.name);
      if (!tool) return { type: 'tool_result', id: c.id, output: `unknown tool ${c.name}`, isError: true };
      if (loop.hit(c)) return { type: 'tool_result', id: c.id, output: 'loop detected: identical call repeated', isError: true, loop: true };
      const perm = await permissions({ ...c }, tool);
      if (!perm.allow) return { type: 'tool_result', id: c.id, output: perm.reason, isError: true, denied: true };
      try {
        const out = await tool.run(c.input, { ...ctx, signal });
        return { type: 'tool_result', id: c.id, output: typeof out === 'string' ? out : JSON.stringify(out) };
      } catch (e) { return { type: 'tool_result', id: c.id, output: String(e?.message ?? e), isError: true }; }
    }));
    for (let i = 0; i < results.length; i++) if (!results[i].loop && !results[i].denied && fails.note(calls[i].name, results[i].isError)) { results[i].loop = true; results[i].output += '\nloop detected: tool keeps failing'; }
    for (const r of results) yield r;
    history.push({ role: 'user', content: results.map(({ loop: _l, denied: _d, ...r }) => r) });
    if (results.some(r => r.loop)) { yield { type: 'done', reason: 'loop', messages: history }; return; }
  }
  yield { type: 'done', reason: 'max_steps', messages: history };
}
