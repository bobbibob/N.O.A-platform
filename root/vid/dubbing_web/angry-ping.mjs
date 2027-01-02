// Агрессивный пинг: срочный «злой» сигнал агенту — бросить побочное и выдать результат как можно скорее.
// Работает одинаково для OpenCode и Claude: композиция текста здесь, доставка — обычным каналом сообщений.
// Не меняет права, gate и правила: это только тон/приоритет внимания.
const WINDOW_MS = 30 * 60_000;   // повторные пинги в этом окне повышают уровень
const COOLDOWN_MS = 20_000;      // не чаще одного пинга на цель раз в 20 с
const LEVELS = [
  { name: 'злой', marks: '🔥' },
  { name: 'очень злой', marks: '🔥🔥' },
  { name: 'в ярости', marks: '🔥🔥🔥' },
];

export function createAngryPing({ now = () => Date.now() } = {}) {
  const state = new Map();   // target -> { times: number[] }
  return {
    // Возвращает { text, level } или бросает ошибку 429 при спаме.
    compose({ target, from, note = '' }) {
      if (typeof target !== 'string' || !target) { const e = new Error('Не указана цель пинга.'); e.status = 400; throw e; }
      const t = now();
      const times = (state.get(target)?.times || []).filter(x => t - x < WINDOW_MS);
      if (times.length && t - times[times.length - 1] < COOLDOWN_MS) { const e = new Error('Пинг уже был только что; подождите немного.'); e.status = 429; throw e; }
      times.push(t);
      state.set(target, { times });
      if (state.size > 500) for (const [key, value] of state) if (!value.times.some(x => t - x < WINDOW_MS)) state.delete(key);
      const level = Math.min(times.length, LEVELS.length);
      const { name, marks } = LEVELS[level - 1];
      const cleanNote = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      const text = [
        `${marks} АГРЕССИВНЫЙ ПИНГ — уровень ${level}/${LEVELS.length} («${name}») от ${String(from || 'заказчика').slice(0, 80)}${level > 1 ? ` (${level}-й раз за 30 минут)` : ''}.`,
        'Ждущий очень зол: ответа нет слишком долго. Прямо сейчас:',
        '1) отложи побочные дела и сразу переходи к текущей задаче этого человека;',
        '2) в этом же ответе выдай результат — или то, что уже готово, с честной отметкой «готово / не готово»;',
        '3) если что-то блокирует — назови блокер одной строкой и что именно нужно от кого;',
        '4) без вступлений, извинений и пересказа плана — только результат и факты.',
        'Пинг не отменяет права, подтверждения и правила работы: ускоряйся в рамках разрешённого, ничего не выдумывай и не говори «сделано», если не сделано.',
        ...(cleanNote ? [`Комментарий: ${cleanNote}`] : []),
      ].join('\n');
      return { text, level };
    },
  };
}
