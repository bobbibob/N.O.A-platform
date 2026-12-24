// Почтовый ящик агентов на уровне движка. Не зависит от MCP/OpenCode: доставка — через колбэк wake/inject.
// Типы: task|question|reply — будят получателя; notice — копится и уходит пачкой к следующему ходу.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const WAKING = new Set(['task', 'question', 'reply']);
export const TYPES = ['task', 'question', 'reply', 'notice'];

export function createMailbox({ dir, wake, isBusy = () => false, inlineLimit = 1500, maxPending = 50, pairWindowMs = 600_000, pairLimit = 6, now = Date.now } = {}) {
  const pending = new Map();   // to -> [msg]
  const seen = new Set();      // идемпотентность по id
  const pairs = new Map();     // "from>to" -> [timestamps]
  const stats = { sent: 0, woke: 0, batched: 0, byRef: 0, dropped: 0 };

  function body(msg) {
    if (msg.text.length <= inlineLimit) return msg.text;
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${msg.id}.md`);
    writeFileSync(file, msg.text);
    stats.byRef++;
    return `${msg.text.slice(0, 300)}…\n[полный текст (${msg.text.length} симв.): ${file}]`;
  }
  const render = msg => `[${msg.type} от ${msg.from}${msg.reply_to ? `, в ответ на ${msg.reply_to}` : ''}] ${body(msg)}`;

  function guard(msg) {
    const key = `${msg.from}>${msg.to}`, t = now();
    const list = (pairs.get(key) || []).filter(x => t - x < pairWindowMs);
    if (list.length >= pairLimit) return false;
    list.push(t); pairs.set(key, list);
    // reply на reply/notice не будит: обрывает цепочки «спасибо»-«пожалуйста»
    return true;
  }

  async function flush(to) {
    const list = pending.get(to) || [];
    if (!list.length) return 0;
    pending.delete(to);
    const text = list.length === 1 ? render(list[0]) : `Сообщения от агентов (${list.length}):\n` + list.map(m => '- ' + render(m)).join('\n');
    stats.woke++; if (list.length > 1) stats.batched += list.length - 1;
    await wake(to, { text, ids: list.map(m => m.id) });
    return list.length;
  }

  return {
    stats,
    pendingFor: to => (pending.get(to) || []).length,
    async send({ id, from, to, type = 'notice', text, reply_to }) {
      if (!TYPES.includes(type)) throw new Error('bad type');
      if (!id || !from || !to || from === to || typeof text !== 'string' || !text.trim()) throw new Error('bad message');
      if (seen.has(id)) return { id, status: 'duplicate' };
      if (!guard({ from, to })) { stats.dropped++; return { id, status: 'rate_limited' }; }
      seen.add(id); stats.sent++;
      const list = pending.get(to) || [];
      if (list.length >= maxPending) { stats.dropped++; return { id, status: 'mailbox_full' }; }
      list.push({ id, from, to, type, text, reply_to }); pending.set(to, list);
      if (WAKING.has(type) && !isBusy(to)) { await flush(to); return { id, status: 'delivered' }; }
      return { id, status: 'queued' };   // получатель занят или notice: уйдёт с ближайшим ходом
    },
    // Вызывается движком в начале хода получателя: забирает накопленное без отдельного пробуждения.
    drain(to) {
      const list = pending.get(to) || []; pending.delete(to);
      if (list.length) stats.batched += list.length;
      return list.length ? list.map(render).join('\n') : '';
    },
    flush,
  };
}
