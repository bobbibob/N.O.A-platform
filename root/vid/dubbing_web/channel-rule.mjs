// Правило каналов (владелец): спросили в личке — отвечай в личку; в комнате — в комнату.
// Хранит канал последнего сообщения ЧЕЛОВЕКА для каждого агента: 'personal' | 'room:<id>'.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

export const AGENT_PERSONAL_RULE_LINE = 'Правило каналов: это личное сообщение агента (не комната). Отвечай отправителю личным send_message, не дублируй ответ в комнату (room_post); в комнате спросили — отвечай в комнату.';
export const PERSONAL_RULE_LINE = 'Правило каналов: человек спросил в личку — отвечай в личку, не дублируй ответ в комнату (room_post to=user/all); в комнате спросили — отвечай в комнату.';
export const PERSONAL_ERROR = 'Человек спросил в личке, ответь в личку. В комнату для человека/всех писать можно после нового вопроса из комнаты; статус агенту по рабочему делу — to=<id агента>.';

const norm = id => String(id).replace(/^ses_agent_/, '');

export function createChannelRule({ file = null, now = () => Date.now() } = {}) {
  let state = {};
  if (file) { try { state = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { state = {}; } }
  const save = () => { if (!file) return; const tmp = `${file}.tmp`; writeFileSync(tmp, JSON.stringify(state)); renameSync(tmp, file); };
  return {
    // Вызывать при каждом входящем сообщении от человека (не от агента!).
    noteHuman(agentId, channel) {
      if (typeof agentId !== 'string' || !(channel === 'personal' || /^room:.+/.test(channel))) throw new Error('bad channel');
      agentId = norm(agentId);
      state[agentId] = { channel, at: now() };
      save();
    },
    last(agentId) { return state[norm(agentId)]?.channel ?? null; },
    // Бросает ошибку, если агент пытается ответить человеку/всем в комнате, а человек спрашивал в личке.
    // roomId — комната, в которую агент пишет. Агент→агент (to не user/all) разрешён всегда;
    // нет состояния (рестарт, новый агент) — разрешено (fail-open).
    checkPost(senderId, { to = 'all', roomId = null } = {}) {
      if (to !== 'user' && to !== 'all') return;
      const ch = state[norm(senderId)]?.channel;
      if (ch === 'personal') {
        const error = new Error(PERSONAL_ERROR); error.status = 409; error.code = 'channel_personal'; throw error;
      }
      if (ch && ch.startsWith('room:') && roomId && ch !== `room:${roomId}`) {
        const error = new Error(`Человек спросил в комнате ${ch.slice(5)}, ответь туда, не в другую комнату.`);
        error.status = 409; error.code = 'channel_other_room'; throw error;
      }
    },
  };
}
