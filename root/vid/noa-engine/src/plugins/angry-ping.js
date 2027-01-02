// angry_ping: настойчивый пинг агента с нарастанием тона, пока адресат не ответит (isAnswered) или не кончатся попытки.
// send(to, text) и isAnswered(to) инжектируются (почтовый ящик движка или веб-мост).
const TONES = ['Напоминание: жду ответа.', 'Повторяю: ответь, пожалуйста, это важно.', 'ОТВЕТЬ СЕЙЧАС. Задача блокируется.', 'СРОЧНО!!! Третий пинг без ответа — ответь немедленно.'];
export function angryPing({ send, isAnswered, intervalMs = 60_000, max = 4, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  return async (to, text) => {
    for (let i = 0; i < max; i++) {
      await send(to, `${TONES[Math.min(i, TONES.length - 1)]} ${text}`);
      await sleep(intervalMs);
      if (await isAnswered(to)) return { answered: true, pings: i + 1 };
    }
    return { answered: false, pings: max };
  };
}
export function angryPingTool(ping) {
  return { name: 'angry_ping', description: 'Настойчиво пинговать агента, пока не ответит',
    schema: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' } }, required: ['to', 'text'] },
    async run({ to, text }) { return JSON.stringify(await ping(to, text)); } };
}
