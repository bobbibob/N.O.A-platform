import assert from 'node:assert/strict';
import { createOneShotTask } from './one-shot-task.mjs';

const models = [{ id: 'm1', title: 'Модель 1' }];
const agents = [{ id: 'a1', title: 'Агент 1' }, { id: 'a2', title: 'Агент 2' }];
const good = { model: 'm1', report_to: 'a1', subordinate_to: ['a1', 'a2'], description: ' Сделать X ', notes: 'срочно' };

const sent = [];
let t = 0;
const make = (dispatch = async x => sent.push(x)) => createOneShotTask({ models, agents: () => agents, dispatch, now: () => t });
const rejects = (p, status) => assert.rejects(p, e => e.status === status);

// успешная отправка и сборка текста
let svc = make();
const r = await svc.submit(good);
assert.equal(r.status, 'dispatched');
assert.equal(sent.length, 1);
assert.match(sent[0].text, /ЗАДАНИЕ:\nСделать X/);
assert.match(sent[0].text, /Подчиняется: Агент 1, Агент 2/);
assert.match(sent[0].text, /ОСОБЫЕ УТОЧНЕНИЯ:\nсрочно/);

// одна активная задача, потом освобождение
await rejects(svc.submit(good), 409);
svc.finish(r.id);
await svc.submit(good);
// TTL
t += 7 * 3600 * 1000;
await svc.submit(good);

// валидация
svc = make();
for (const bad of [
  null, [], { ...good, extra: 1 }, { ...good, model: 'zz' },
  { ...good, report_to: 'zz' }, { ...good, report_to: ['a1'] }, { ...good, subordinate_to: [] },
  { ...good, subordinate_to: 'a1' }, { ...good, subordinate_to: ['zz'] },
  { ...good, description: '  ' }, { ...good, description: 'x'.repeat(4001) }, { ...good, notes: 5 },
]) await rejects(svc.submit(bad), 400);

// сбой диспетча освобождает слот
let fail = true;
svc = make(async () => { if (fail) throw new Error('boom'); });
await rejects(svc.submit(good), 503);
fail = false;
await svc.submit(good);

// handle
const out = [];
const send = (res, status, obj) => out.push([status, obj]);
svc = make();
assert.equal(await svc.handle({ method: 'GET' }, {}, '/api/other', { send }), false);
await svc.handle({ method: 'POST' }, {}, '/api/one-shot-task', { send, readJson: async () => good });
await svc.handle({ method: 'POST' }, {}, '/api/one-shot-task', { send, readJson: async () => good });
assert.deepEqual(out.map(o => o[0]), [202, 409]);
// reset: только явно, finish() память не трогает
let resets = [];
svc = createOneShotTask({ models, agents: () => agents, dispatch: async () => {}, resetExecutor: async x => resets.push(x), now: () => t });
await rejects(svc.reset('x'), 409);
const q = await svc.submit(good);
svc.finish(q.id);
assert.equal(resets.length, 0);
const q2 = await svc.submit(good);
await rejects(svc.reset('wrong'), 409);
await rejects(svc.reset(q2.id), 409); // без приёмки обнуление запрещено
assert.equal(resets.length, 0);
await rejects(svc.report(q2.id), 501); // notify не настроен
// гейт приёмки: dispatched → reported → accepted → reset
const notes = [];
svc = createOneShotTask({ models, agents: () => agents, dispatch: async () => {}, notify: async x => notes.push(x), resetExecutor: async x => resets.push(x), now: () => t });
const g = await svc.submit(good);
assert.equal(svc.state().status, 'dispatched');
await rejects(svc.accept(g.id, 'x'), 409); // ещё нет отчёта
await rejects(svc.report('other'), 409);
const rp = await svc.report(g.id, 'готово');
assert.deepEqual(rp, { id: g.id, status: 'awaiting_acceptance' });
assert.ok(!JSON.stringify(rp).includes('token'));
assert.equal(svc.state().status, 'awaiting_acceptance');
assert.equal(notes.length, 1);
assert.equal(notes[0].to, 'a1');
const tok = /"token":"([^"]+)"/.exec(notes[0].text)[1];
await rejects(svc.report(g.id), 409); // повторный отчёт
await rejects(svc.reset(g.id), 409); // reported ≠ accepted
await rejects(svc.accept(g.id, 'bad'), 403);
await rejects(svc.accept(g.id), 403);
assert.equal(resets.length, 0);
assert.equal((await svc.accept(g.id, tok)).status, 'accepted');
await rejects(svc.accept(g.id, tok), 409); // токен одноразовый
assert.equal((await svc.reset(g.id)).status, 'reset');
assert.equal(resets.length, 1);
assert.equal(svc.state(), null);
// notify упал → статус остаётся dispatched
const bad2 = createOneShotTask({ models, agents: () => agents, dispatch: async () => {}, notify: async () => { throw new Error('x'); }, resetExecutor: async () => {}, now: () => t });
const bq = await bad2.submit(good);
await rejects(bad2.report(bq.id), 503);
assert.equal(bad2.state().status, 'dispatched');
await rejects(make().reset('x'), 501);
// движок + модель
const engines = [{ id: 'opencode', title: 'OpenCode' }, { id: 'claude', title: 'Claude' }];
const modelsByEngine = { opencode: [{ id: 'm1', title: 'Модель 1' }], claude: [{ id: 'c1', title: 'Клод 1' }] };
const rs = [], sent2 = [];
const es = createOneShotTask({ engines, modelsByEngine, agents: () => agents, dispatch: async x => sent2.push(x), resetExecutor: async x => rs.push(x), now: () => t });
const eg = { ...good, engine: 'claude', model: 'c1' };
await rejects(es.submit({ ...good, model: 'c1' }), 400); // нет engine
await rejects(es.submit({ ...eg, engine: 'zz' }), 400);
await rejects(es.submit({ ...eg, model: 'm1' }), 400); // модель чужого движка
const er = await es.submit(eg);
assert.deepEqual(rs, [{ taskId: er.id, engine: 'claude', model: 'c1' }]);
assert.match(sent2[0].text, /Движок: Claude \(claude\)\nМодель: Клод 1 \(c1\)/);
await rejects(es.submit(eg), 409);
// сбой пересоздания освобождает слот
es.finish(er.id);
const bad = createOneShotTask({ engines, modelsByEngine, agents: () => agents, dispatch: async () => {}, resetExecutor: async () => { throw new Error('x'); }, now: () => t });
await rejects(bad.submit(eg), 503);
await rejects(bad.submit(eg), 503);
// история и «Уточнить» (#132)
{
  const store = new Map(), hist = { get: async id => store.get(id) || null, save: async r => { store.set(r.id, JSON.parse(JSON.stringify(r))); } };
  const sd = [], rr = [], nn = [];
  const m2 = [{ id: 'm1', title: 'Модель 1' }, { id: 'm2', title: 'Модель 2' }];
  const hs = createOneShotTask({ models: m2, agents: () => agents, dispatch: async x => sd.push(x), notify: async x => nn.push(x), resetExecutor: async x => rr.push(x), history: hist, now: () => t });
  const h = await hs.submit(good);
  let rec = store.get(h.id);
  assert.equal(rec.rounds.length, 1);
  assert.equal(rec.rounds[0].kind, 'task');
  assert.equal(rec.task.description, 'Сделать X');
  assert.deepEqual(rec.task.subordinate_to, ['a1', 'a2']);
  await rejects(hs.clarify({ id: 'nope', text: 'x' }), 404);
  store.set('old', { id: 'old', rounds: [] }); // D-013: запись до #132 без task
  await rejects(hs.clarify({ id: 'old', text: 'x' }), 409);
  store.delete('old');
  await rejects(hs.clarify({ id: h.id, text: '   ' }), 400);
  await rejects(hs.clarify({ id: h.id, text: 'x'.repeat(4001) }), 400);
  await rejects(hs.clarify({ id: h.id, text: 'x', model: 'zz' }), 400);
  // активная, та же модель → тот же контекст, без пересоздания
  const c1 = await hs.clarify({ id: h.id, text: 'добавь Y' });
  assert.deepEqual(c1, { id: h.id, round: 2, status: 'dispatched', context: 'same' });
  assert.equal(rr.length, 0);
  assert.match(sd.at(-1).text, /УТОЧНЕНИЕ \(раунд 2\)[\s\S]*добавь Y/);
  assert.equal(store.get(h.id).rounds.length, 2);
  // отчёт сохраняет полный текст в последний раунд
  await hs.report(h.id, 'кратко', 'ПОЛНЫЙ ОТЧЁТ');
  rec = store.get(h.id);
  assert.equal(rec.rounds[1].summary, 'кратко');
  assert.equal(rec.rounds[1].report, 'ПОЛНЫЙ ОТЧЁТ');
  // уточнение после отчёта инвалидирует токен приёмки
  const tk = /"token":"([^"]+)"/.exec(nn.at(-1).text)[1];
  await hs.clarify({ id: h.id, text: 'ещё Z', model: 'm2' });
  assert.equal(hs.state().status, 'dispatched');
  await rejects(hs.accept(h.id, tk), 409);
  assert.deepEqual(rr.at(-1), { taskId: h.id, engine: '', model: 'm2' });
  assert.match(sd.at(-1).text, /ПОЛНЫЙ ОТЧЁТ[\s\S]*НОВОЕ УТОЧНЕНИЕ:\nещё Z/);
  rec = store.get(h.id);
  assert.equal(rec.rounds.length, 3);
  assert.equal(rec.rounds[2].model, 'm2');
  assert.equal(rec.task.model, 'm2');
  // чужая активная → 409; после finish — восстановление контекста
  hs.finish(h.id);
  const other = await hs.submit(good);
  await rejects(hs.clarify({ id: h.id, text: 'q' }), 409);
  hs.finish(other.id);
  const c3 = await hs.clarify({ id: h.id, text: 'после сброса' });
  assert.equal(c3.context, 'restored');
  assert.equal(c3.round, 4);
  assert.equal(store.size, 2); // новой записи не создано
  // сбой dispatch откатывает active и не пишет раунд
  hs.finish(h.id);
  const hb = createOneShotTask({ models: m2, agents: () => agents, dispatch: async () => {}, resetExecutor: async () => {}, history: hist, now: () => t });
  const hbr = await hb.submit(good);
  hb.finish(hbr.id);
  const hf = createOneShotTask({ models: m2, agents: () => agents, dispatch: async () => { throw new Error('x'); }, resetExecutor: async () => {}, history: hist, now: () => t });
  await rejects(hf.clarify({ id: hbr.id, text: 'q' }), 503);
  assert.equal(hf.state(), null);
  assert.equal(store.get(hbr.id).rounds.length, 1);
}
console.log('one-shot-task: ok');
