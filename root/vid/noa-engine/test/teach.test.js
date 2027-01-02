import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createSkills, skillTools } from '../src/plugins/skills.js';
import { teachWizard } from '../src/teach.js';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sk-'));
const scripted = answers => { const log = []; return { log, ask: async (q, { default: d } = {}) => { const a = answers.shift(); return a === undefined || a === '' ? (d ?? '') : a; }, say: t => log.push(t) }; };
test('навыки: сохранить, использовать (счётчик), индекс, обновление, удаление', async () => {
  const s = createSkills(tmp()); s.save({ name: 'Дубляж RU', when: 'озвучка на русский', body: '1. шаг' });
  assert.match(s.index(), /Дубляж RU — озвучка/); assert.equal(s.use('Дубляж RU'), '1. шаг'); assert.equal(s.list()[0].uses, 1);
  assert.equal(s.save({ name: 'Дубляж RU', body: '2' }).updated, true); assert.equal(s.list()[0].uses, 1);
  const [save, use] = skillTools(s); await save.run({ name: 'x', body: 'y' }); assert.equal(await use.run({ name: 'x' }), 'y'); assert.match(await use.run({ name: 'нет' }), /нет навыка/);
  assert.equal(s.remove('x'), true); assert.throws(() => s.save({ name: '!!!', body: 'z' })); assert.throws(() => s.save({ name: 'a', body: ' ' }));
});
test('мастер: описание → правка → имя → пробный прогон → сохранение', async () => {
  const s = createSkills(tmp()), prompts = [];
  const io = scripted(['Делать отчёт по логам', '1', 'без воды', '1,3', 'добавь шаг про даты', '', 'отчёт-логи', '', 'логи за вчера', '']);
  const r = await teachWizard(io, s, { generate: async p => { prompts.push(p); return p.includes('Навык:') ? 'ответ по навыку' : `черновик ${prompts.length}`; } });
  assert.equal(r.saved, true); assert.match(prompts[1], /добавь шаг про даты/); assert.match(prompts[0], /без воды/);
  assert.match(s.get('отчёт-логи').body, /черновик 2/); assert.ok(io.log.some(l => l.includes('ответ по навыку')));
});
test('мастер: из файла, отмена и отказ после пробного прогона', async () => {
  const s = createSkills(tmp()); let seen = '';
  await teachWizard(scripted(['цель', '3', '/f.txt', '', '', '', 'имя', '', '', '']), s, { readFile: () => 'ТЕКСТ_ФАЙЛА', generate: async p => { seen = p; return 'ч'; } });
  assert.match(seen, /ТЕКСТ_ФАЙЛА/);
  assert.equal((await teachWizard(scripted(['']), s, { generate: async () => '' })).cancelled, true);
  assert.equal((await teachWizard(scripted(['ц2', '1', '', '', 'н']), s, { generate: async () => 'ч' })).cancelled, true);
  const r = await teachWizard(scripted(['ц3', '1', '', '', '', 'и3', '', 'тест', 'н']), s, { generate: async () => 'ч' }); assert.equal(r.cancelled, true); assert.equal(s.get('и3'), null);
});
