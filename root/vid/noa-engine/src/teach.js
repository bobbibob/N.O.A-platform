// Мастер «Обучить агента»: цель → источник знаний → черновик навыка от модели → правки → имя/триггер → пробный прогон → сохранение.
// io = { ask(вопрос, {default}) → строка, say(текст) }; deps = { generate(prompt) → строка, readFile, sessionText(id|'last') }.
import fs from 'node:fs';
import { slug } from './plugins/skills.js';
import { parseCaps, CAPS, ALL_CAPS } from './plugins/senses.js';
const DRAFT = (goal, material, notes) => `Составь навык для ИИ-агента: короткую пошаговую инструкцию на русском (5–12 пунктов, markdown), как выполнять задачу. Без вступлений.\nЗадача: ${goal}\n${material ? `Материал-источник:\n${material.slice(0, 12000)}\n` : ''}${notes.length ? `Замечания к предыдущим черновикам:\n- ${notes.join('\n- ')}\n` : ''}`;
export async function teachWizard(io, skills, { generate, readFile = f => fs.readFileSync(f, 'utf8'), sessionText = () => '' } = {}) {
  io.say('— Мастер обучения агента —');
  const goal = (await io.ask('1/5. Чему научить агента? (опиши задачу одной-двумя фразами)')).trim();
  if (!goal) { io.say('Отменено: цель не указана.'); return { cancelled: true }; }
  const src = (await io.ask('2/5. Откуда брать знания? [1] только моё описание  [2] прошлая сессия  [3] файл/документ', { default: '1' })).trim();
  let material = '';
  if (src === '2') { const id = (await io.ask('ID сессии (Enter — последняя)', { default: 'last' })).trim() || 'last'; material = sessionText(id); if (!material) io.say('Сессия пуста или не найдена — продолжаю без неё.'); }
  else if (src === '3') { const f = (await io.ask('Путь к файлу')).trim(); try { material = readFile(f); } catch (e) { io.say(`Файл не прочитан (${e.message}) — продолжаю без него.`); } }
  else if (src !== '1') io.say('Не понял выбор, беру вариант 1.');
  const hint = (await io.ask('3/5. Что важно учесть? (особые правила, ошибки, которых избегать; Enter — пропустить)', { default: '' })).trim();
  io.say('Возможности агента для этой задачи: ' + ALL_CAPS.map((c, i) => `[${i + 1}] ${CAPS[c].label}`).join('  '));
  const caps = parseCaps(await io.ask('Какие выдать? (номера или слова через запятую; Enter — все выбраны)', { default: '' }));
  const notes = hint ? [hint] : []; let draft = '';
  for (let round = 0; round < 5; round++) {
    draft = (await generate(DRAFT(goal, material, notes))).trim();
    io.say('\nЧерновик навыка:\n' + draft + '\n');
    const a = (await io.ask('4/5. [Enter] принять  [текст] что исправить  [н] отмена', { default: '' })).trim();
    if (!a) break; if (/^(н|n|нет|отмена)$/i.test(a)) { io.say('Отменено.'); return { cancelled: true }; }
    notes.push(a); if (round === 4) io.say('Достигнут лимит правок, сохраняю последний вариант.');
  }
  const name = (await io.ask('5/5. Имя навыка', { default: slug(goal).slice(0, 40) })).trim();
  const when = (await io.ask('Когда применять? (Enter — по цели)', { default: goal })).trim();
  const test = (await io.ask('Пробный прогон на тестовой задаче? (текст задачи или Enter — пропустить)', { default: '' })).trim();
  if (test) { io.say('\nПробный ответ агента с навыком:\n' + (await generate(`Следуй инструкции-навыку.\n\nНавык:\n${draft}\n\nЗадача: ${test}`)).trim() + '\n'); if (/^(н|n|нет)$/i.test((await io.ask('Сохранить навык? [Enter — да / н]', { default: '' })).trim())) { io.say('Не сохранено.'); return { cancelled: true }; } }
  const r = skills.save({ name, when, body: draft, caps });
  io.say(`Готово: навык «${name}» ${r.updated ? 'обновлён' : 'сохранён'} (${r.file}). Возможности: ${caps.map(c => CAPS[c].label).join(', ')}. Агент увидит его в индексе и загрузит при необходимости.`);
  return { saved: true, ...r };
}
