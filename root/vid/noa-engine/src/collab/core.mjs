// Ядро движка: агенты, последовательные ходы, память + предохранитель контекста + почтовый ящик, компактизация через сводку.
import { randomUUID } from 'node:crypto';
import { createContextGuard } from './context-guard.mjs';
import { createMailbox } from './mailbox.mjs';
import { createMemory, buildSummary, assembleContext } from './memory.mjs';

export function createEngine({ dir, backends, guard = createContextGuard(), now } = {}) {
  const agents = new Map();   // id -> {id, backend, cwd, system, sessionId, resume, history[], goal, lastOrder, busy, chain, halted}
  const memories = new Map();
  const memoryOf = id => memories.get(id) || (memories.set(id, createMemory({ dir: `${dir}/${id}/memory`, now })), memories.get(id));
  const events = [];
  const emit = (type, data) => { const e = { at: Date.now(), type, ...data }; events.push(e); if (events.length > 2000) events.shift(); };

  const mailbox = createMailbox({
    dir: `${dir}/mail`,
    isBusy: id => !!agents.get(id)?.busy,
    wake: (to, { text }) => turn(to, text, { from: 'mailbox', quiet: true }).then(() => {}),
  });

  function addAgent({ id, backend, cwd = dir, system = '', goal = '' }) {
    if (!backends[backend]) throw new Error(`unknown backend ${backend}`);
    const a = { id, backend, cwd, system, goal, sessionId: randomUUID(), resume: false, history: [], lastOrder: '', busy: false, chain: Promise.resolve(), halted: false, summary: '' };
    agents.set(id, a); return a;
  }

  // Новая сессия со сводкой вместо длинной истории. Поручение пользователя сохраняется дословно.
  async function compact(a) {
    const mem = memoryOf(a.id);
    const decisions = (await mem.byType('decision')).map(n => n.body);
    const summary = buildSummary({ goal: a.goal, lastOrder: a.lastOrder || '—', decisions, done: a.history.filter(h => h.role === 'agent').slice(-5).map(h => h.text.slice(0, 200)) });
    await mem.save?.({ type: 'fact', title: 'summary', body: summary });
    a.summary = summary; a.sessionId = randomUUID(); a.resume = false;
    a.tail = assembleContext({ prefix: a.system, summary, tail: a.history }).tail;
    emit('compacted', { agent: a.id });
    return summary;
  }

  function turn(id, text, { from = 'user', quiet = false } = {}) {
    const a = agents.get(id); if (!a) return Promise.reject(new Error('no agent'));
    const run = a.chain.then(async () => {
      if (a.halted) return { error: 'halted', text: '' };
      a.busy = true;
      try {
        if (from !== 'mailbox') a.lastOrder = text;
        const mail = mailbox.drain(id);
        let prompt = (mail ? mail + '\n\n' : '') + text;
        if (!a.resume && a.summary) prompt = a.summary + '\n\n' + (a.tail?.length ? 'Последние реплики:\n' + a.tail.map(h => `${h.role}: ${h.text}`).join('\n') + '\n\n' : '') + prompt;
        a.history.push({ role: 'user', text });
        const r = await backends[a.backend].run({ sessionId: a.sessionId, resume: a.resume, text: prompt, cwd: a.cwd, system: a.system });
        if (!r.error) { a.resume = true; if (r.sessionId) a.sessionId = r.sessionId; a.history.push({ role: 'agent', text: r.text }); }
        emit('turn', { agent: id, error: r.error || null, from });
        if (r.usage) {
          const d = guard.decide(id, r.usage);
          if (d.action === 'halt') { a.halted = true; emit('halt', { agent: id }); }
          else if (d.action !== 'ok') { await compact(a); guard.compacted(id, { input_tokens: 0 }); }
        }
        return r;
      } finally { a.busy = false; }
    });
    a.chain = run.catch(() => {});
    return run;
  }

  return { addAgent, turn, mailbox, memoryOf, compact: id => compact(agents.get(id)), agent: id => agents.get(id), events: () => events.slice(), guard };
}
