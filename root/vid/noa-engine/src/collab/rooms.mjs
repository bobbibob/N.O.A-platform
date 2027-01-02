// Комнаты: общий чат людей и агентов. Роли owner/member/observer; курсоры чтения; лимит ходов агентов подряд.
export function createRooms({ agentTurn, maxAgentRun = 6 } = {}) {
  const rooms = new Map();
  const get = id => { const r = rooms.get(id); if (!r) throw new Error('no room'); return r; };
  const canWrite = role => role === 'owner' || role === 'member';
  return {
    create({ id, owner }) { rooms.set(id, { id, members: new Map([[owner, { role: 'owner', kind: 'human' }]]), log: [], cursors: new Map(), agentRun: 0 }); return id; },
    join(roomId, who, { role = 'member', kind = 'human' } = {}) { get(roomId).members.set(who, { role, kind }); },
    leave(roomId, who) { get(roomId).members.delete(who); },
    async post(roomId, from, text) {
      const r = get(roomId), m = r.members.get(from);
      if (!m) return { status: 'not_member' };
      if (!canWrite(m.role)) return { status: 'read_only' };
      if (m.kind === 'agent') { if (r.agentRun >= maxAgentRun) return { status: 'agent_run_limit' }; r.agentRun++; } else r.agentRun = 0;
      const msg = { n: r.log.length + 1, from, text, at: Date.now() };
      r.log.push(msg);
      // Агентов-участников будят людские сообщения и сообщения других агентов (кроме себя).
      const wakes = [...r.members].filter(([w, x]) => x.kind === 'agent' && w !== from && x.role !== 'observer');
      for (const [w] of wakes) agentTurn?.(w, `[комната ${roomId}] ${from}: ${text}`).catch(() => {});
      return { status: 'ok', n: msg.n };
    },
    read(roomId, who) { const r = get(roomId), c = r.cursors.get(who) || 0; r.cursors.set(who, r.log.length); return r.log.slice(c); },
    members: roomId => [...get(roomId).members].map(([id, x]) => ({ id, ...x })),
    log: roomId => get(roomId).log.slice(),
    // Сохранение/восстановление (для CLI и перезапуска): курсоры и счётчик агентских ходов тоже.
    snapshot: () => Object.fromEntries([...rooms].map(([id, r]) => [id, { members: [...r.members], log: r.log, cursors: [...r.cursors], agentRun: r.agentRun }])),
    restore(s) { for (const [id, r] of Object.entries(s || {})) rooms.set(id, { id, members: new Map(r.members), log: r.log, cursors: new Map(r.cursors), agentRun: r.agentRun || 0 }); },
  };
}
