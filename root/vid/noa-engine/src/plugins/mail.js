import { randomUUID } from 'node:crypto';
// Почтовый ящик агентов на уровне движка (вместо MCP): mail_send кладёт письмо адресату; получатель забирает drainInto() перед ходом.
export function mailTools(mailbox, selfId) {
  return [{
    name: 'mail_send', description: 'Отправить письмо другому агенту (task|question|reply|notice)',
    schema: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' }, type: { type: 'string', enum: ['task', 'question', 'reply', 'notice'] }, reply_to: { type: 'string' } }, required: ['to', 'text'] },
    async run({ to, text, type = 'notice', reply_to }) { return JSON.stringify(await mailbox.send({ id: randomUUID(), from: selfId, to, type, text, reply_to })); },
  }];
}
// Добавляет накопленную почту к сообщению пользователя перед ходом.
export function drainInto(mailbox, selfId, messages) {
  const mail = mailbox.drain(selfId); if (!mail) return messages;
  const out = [...messages]; const last = out.length - 1;
  out[last] = { ...out[last], content: `${mail}\n\n${out[last].content}` };
  return out;
}
