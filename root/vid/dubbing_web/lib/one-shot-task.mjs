// #76 «Разовая задача»: POST /api/one-shot-task принимает 6 полей формы, собирает текст задания
// и отправляет его исполнителю (Вжик) через dispatch(). Модуль независим от server.mjs: все
// зависимости (список моделей/проектов/агентов, отправка) приходят параметрами; wiring — в server.mjs.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const FIELDS = ['engine', 'model', 'report_to', 'subordinate_to', 'description', 'notes'];
const MAIN = 'main';
const MAX_DESCRIPTION = 4000;
const MAX_NOTES = 2000;
const MAX_REPORT = 20000;
const MAX_CLARIFY = 4000;
const ACTIVE_TTL_MS = 6 * 60 * 60 * 1000; // одна активная задача; зависшая освобождается через 6 ч

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Управляющие символы (кроме \n, \t) вырезаются, чтобы поля не ломали разметку сообщения.
const clean = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

// models: [{id, title}] или функции, возвращающие такой массив; agents: () => [{id, title}].
export function createOneShotTask({ models, agents, engines, modelsByEngine, dispatch, notify, resetExecutor, history, now = Date.now, newId = randomUUID } = {}) {
  if (typeof dispatch !== 'function') throw new Error('dispatch required');
  const resolve = source => (typeof source === 'function' ? source() : source) || [];
  let active = null; // { id, since, status, report_to, tokenHash }
  // Гейт приёмки (#131): dispatched → reported → accepted → reset. Прыжков нет; обнуляет только принявший.
  const hashOf = token => createHash('sha256').update(String(token)).digest();

  // engines: [{id, title}] (напр. opencode, claude); modelsByEngine: {engineId: [{id, title}]} или функция.
  // Без engines работает прежний режим «одна плоская модель» (engine в форме не нужен).
  const options = async () => ({
    engines: await resolve(engines),
    modelsByEngine: (await resolve(modelsByEngine)) || {},
    models: await resolve(models),
    agents: [{ id: MAIN, title: 'Главный' }, ...(await resolve(agents))],
    fields: FIELDS,
  });

  async function validate(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Ожидается объект с полями формы.');
    const extra = Object.keys(body).filter(key => key !== 'project' && !FIELDS.includes(key)); // project: устар. поле старых страниц — игнорируется
    if (extra.length) throw new HttpError(400, `Неизвестные поля: ${extra.join(', ')}.`);
    const opts = await options();
    const ids = list => new Set(list.map(item => item.id));
    const agentIds = ids(opts.agents);

    let engine = '', modelList = opts.models;
    if (opts.engines.length) {
      engine = typeof body.engine === 'string' ? body.engine.trim() : '';
      if (!ids(opts.engines).has(engine)) throw new HttpError(400, 'Выберите движок из списка.');
      modelList = opts.modelsByEngine[engine] || [];
    } else if (body.engine !== undefined) throw new HttpError(400, 'Неизвестные поля: engine.');
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!ids(modelList).has(model)) throw new HttpError(400, 'Выберите модель из списка.');

    const reportTo = body.report_to === undefined || body.report_to === '' ? MAIN : body.report_to;
    if (typeof reportTo !== 'string' || !agentIds.has(reportTo)) throw new HttpError(400, 'Укажите одного агента, кому докладывать.');

    const subordinate = body.subordinate_to === undefined ? [MAIN] : body.subordinate_to;
    if (!Array.isArray(subordinate) || !subordinate.length || subordinate.length > 50 || subordinate.some(id => typeof id !== 'string' || !agentIds.has(id))) {
      throw new HttpError(400, 'Укажите, кому подчиняется задача (один или несколько агентов из списка).');
    }

    if (typeof body.description !== 'string' || !clean(body.description)) throw new HttpError(400, 'Опишите задание.');
    const description = clean(body.description);
    if (description.length > MAX_DESCRIPTION) throw new HttpError(400, `Описание длиннее ${MAX_DESCRIPTION} символов.`);
    if (body.notes !== undefined && typeof body.notes !== 'string') throw new HttpError(400, 'Особые уточнения должны быть текстом.');
    const notes = clean(body.notes || '');
    if (notes.length > MAX_NOTES) throw new HttpError(400, `Уточнения длиннее ${MAX_NOTES} символов.`);

    const title = list => id => list.find(item => item.id === id)?.title || id;
    return {
      engine, model, description, notes, report_to: reportTo, subordinate_to: [...new Set(subordinate)],
      labels: { engine: title(opts.engines)(engine), model: title(modelList)(model), report_to: title(opts.agents)(reportTo), subordinate_to: [...new Set(subordinate)].map(title(opts.agents)) },
    };
  }

  function compose(task, taskId) {
    const { labels } = task;
    return [
      `РАЗОВАЯ ЗАДАЧА ${taskId}`,
      ...(task.engine ? [`Движок: ${labels.engine} (${task.engine})`] : []),
      `Модель: ${labels.model} (${task.model})`,
      `Доклад по готовности: ${labels.report_to} (${task.report_to})`,
      `Подчиняется: ${labels.subordinate_to.join(', ')}`,
      '',
      'ЗАДАНИЕ:',
      task.description,
      ...(task.notes ? ['', 'ОСОБЫЕ УТОЧНЕНИЯ:', task.notes] : []),
      '',
      'После выполнения: 1) пришли полный отчёт тому, кому докладываешь (send_message); 2) вызови POST http://127.0.0.1:3000/api/one-shot-task/report с телом {"id":"' + taskId + '","summary":"кратко, что сделано","report":"тот же полный отчёт текстом"}.',
      'Сам память не обнуляй: после отчёта принимающий проверит результаты, примет их и только потом обнулит исполнителя.',
    ].join('\n');
  }

  async function submit(body) {
    const task = await validate(body);
    if (active && now() - active.since < ACTIVE_TTL_MS) throw new HttpError(409, 'Уже выполняется другая разовая задача.');
    const id = `ost_${newId().replaceAll('-', '').slice(0, 12)}`;
    active = { id, since: now(), status: 'dispatched', report_to: task.report_to, tokenHash: null }; // занимаем слот до отправки: параллельные POST не пройдут
    try {
      // Исполнитель пересоздаётся под выбранные движок/модель ДО отправки; слот уже занят (active), гонок нет.
      if (task.engine) {
        if (typeof resetExecutor !== 'function') throw new HttpError(501, 'Смена движка не настроена.');
        await resetExecutor({ taskId: id, engine: task.engine, model: task.model });
      }
      await dispatch({ taskId: id, text: compose(task, id), task });
      await saveRecord({ id, at: now(), updatedAt: now(), engine: [task.labels.engine, task.labels.model].filter(Boolean).join(' · '), report_to: task.labels.report_to, text: task.description.slice(0, 300),
        task: { engine: task.engine, model: task.model, description: task.description, notes: task.notes, report_to: task.report_to, subordinate_to: task.subordinate_to, labels: task.labels },
        rounds: [{ n: 1, at: now(), kind: 'task', model: task.model, text: task.description + (task.notes ? '\n\nОсобые уточнения: ' + task.notes : '') }] });
    } catch (error) {
      active = null;
      throw error instanceof HttpError ? error : new HttpError(503, 'Не удалось подготовить исполнителя или передать задачу исполнителю. Повторите позже.');
    }
    return { id, status: 'dispatched' };
  }

  // История (#132): запись хранит детали задания и раунды (задание, уточнения, отчёты исполнителя). Хранилище — history ({get,save}); без него не ведётся.
  const saveRecord = async rec => { if (history && typeof history.save === 'function') { try { await history.save(rec); } catch { /* история не критична для выполнения */ } } };
  const getRecord = async id => (history && typeof history.get === 'function' ? history.get(id) : null);
  const lastRound = rec => rec.rounds[rec.rounds.length - 1];

  const finish = id => { if (active && (!id || active.id === id)) active = null; };
  const state = () => {
    if (!active || now() - active.since >= ACTIVE_TTL_MS) return null;
    const { id, since, status, report_to } = active;
    return { id, since, status: status === 'reported' ? 'awaiting_acceptance' : status, report_to };
  };
  const checkActive = id => {
    if (!active) throw new HttpError(409, 'Нет активной разовой задачи.');
    if (id !== active.id) throw new HttpError(409, 'Идентификатор не совпадает с активной задачей.');
  };

  // Исполнитель сообщает о готовности. Одноразовый токен приёмки уходит ТОЛЬКО назначенному report_to (через notify),
  // исполнителю в ответе не возвращается; в состоянии хранится его хеш.
  async function report(id, summary, fullReport) {
    if (typeof notify !== 'function') throw new HttpError(501, 'Приёмка не настроена.');
    checkActive(id);
    if (active.status !== 'dispatched') throw new HttpError(409, 'Отчёт уже подан, ожидается приёмка.');
    if (summary !== undefined && typeof summary !== 'string') throw new HttpError(400, 'Краткий отчёт должен быть текстом.');
    if (fullReport !== undefined && typeof fullReport !== 'string') throw new HttpError(400, 'Полный отчёт должен быть текстом.');
    const token = randomBytes(18).toString('base64url');
    const note = [
      `РАЗОВАЯ ЗАДАЧА ${id}: исполнитель сообщил о готовности. Проверь результаты.`,
      ...(summary && clean(summary) ? ['Кратко от исполнителя: ' + clean(summary).slice(0, 1000)] : []),
      `Если результат принят: POST /api/one-shot-task/accept {"id":"${id}","token":"${token}"}`,
      `Затем обнуление исполнителя отдельным вызовом: POST /api/one-shot-task/reset {"id":"${id}"}`,
    ].join('\n');
    try { await notify({ taskId: id, to: active.report_to, text: note }); } catch { throw new HttpError(503, 'Не удалось передать отчёт принимающему. Повторите позже.'); }
    active.tokenHash = hashOf(token);
    active.status = 'reported';
    const rec = await getRecord(id);
    if (rec && Array.isArray(rec.rounds) && rec.rounds.length) {
      const r = lastRound(rec);
      r.reportedAt = now(); r.summary = clean(summary || '').slice(0, 1000);
      if (fullReport && clean(fullReport)) r.report = clean(fullReport).slice(0, MAX_REPORT);
      rec.updatedAt = now(); await saveRecord(rec);
    }
    return { id, status: 'awaiting_acceptance' };
  }

  // Приёмка: только держатель токена (назначенный report_to).
  async function accept(id, token) {
    checkActive(id);
    if (active.status !== 'reported') throw new HttpError(409, active.status === 'accepted' ? 'Результаты уже приняты.' : 'Исполнитель ещё не сообщил о готовности.');
    const given = hashOf(typeof token === 'string' ? token : '');
    if (!active.tokenHash || !timingSafeEqual(given, active.tokenHash)) throw new HttpError(403, 'Неверный токен приёмки.');
    active.status = 'accepted';
    active.tokenHash = null;
    return { id, status: 'accepted' };
  }

  // Уточнение (#132): расширяет СУЩЕСТВУЮЩУЮ запись истории новым раундом; новой задачи не создаёт.
  // Исполнитель ещё не обнулён и модель та же — дополнение уходит в тот же контекст; иначе исполнитель пересоздаётся,
  // и ему уходит заново исходное задание, прошлые раунды и уточнение.
  async function clarify(body) {
    const id = body && body.id, text = body && body.text, model = body && body.model;
    const rec = typeof id === 'string' ? await getRecord(id) : null;
    if (!rec) throw new HttpError(404, 'Запись истории не найдена.');
    // D-013: records made before #132 have no task snapshot, so there is nothing to clarify.
    if (!rec.task) throw new HttpError(409, 'Запись создана в старом формате — уточнение недоступно, создайте новую задачу.');
    if (typeof text !== 'string' || !clean(text)) throw new HttpError(400, 'Напишите, что именно уточнить.');
    const add = clean(text);
    if (add.length > MAX_CLARIFY) throw new HttpError(400, `Уточнение длиннее ${MAX_CLARIFY} символов.`);
    const opts = await options();
    let newModel = rec.task.model;
    if (model !== undefined && model !== '' && model !== null) {
      if (typeof model !== 'string') throw new HttpError(400, 'Выберите модель из списка.');
      const list = opts.engines.length ? (opts.modelsByEngine[rec.task.engine] || []) : opts.models;
      if (!list.some(item => item.id === model.trim())) throw new HttpError(400, 'Выберите модель из списка.');
      newModel = model.trim();
    }
    const mine = !!(active && active.id === id && now() - active.since < ACTIVE_TTL_MS);
    if (!mine && active && now() - active.since < ACTIVE_TTL_MS) throw new HttpError(409, 'Уже выполняется другая разовая задача.');
    const sameContext = mine && newModel === rec.task.model;
    const n = rec.rounds.length + 1;
    const prev = active;
    active = { id, since: now(), status: 'dispatched', report_to: rec.task.report_to, tokenHash: null }; // старый токен приёмки недействителен
    const label = rec.task.labels || {};
    const head = [`РАЗОВАЯ ЗАДАЧА ${id}: УТОЧНЕНИЕ (раунд ${n})`];
    const tail = [
      '', 'После выполнения: 1) пришли полный отчёт тому, кому докладываешь (send_message); 2) вызови POST http://127.0.0.1:3000/api/one-shot-task/report с телом {"id":"' + id + '","summary":"кратко, что сделано","report":"тот же полный отчёт текстом"}.',
      'Сам память не обнуляй: после отчёта принимающий проверит результаты, примет их и только потом обнулит исполнителя.',
    ];
    let msg;
    if (sameContext) msg = [...head, 'Это дополнение к твоей текущей задаче, контекст прежний.', '', 'УТОЧНЕНИЕ:', add, ...tail].join('\n');
    else {
      const task = { ...rec.task, model: newModel, labels: { ...label, model: (opts.modelsByEngine[rec.task.engine] || opts.models || []).find(item => item.id === newModel)?.title || newModel } };
      const rounds = rec.rounds.map(r => [`--- Раунд ${r.n} (${r.kind === 'task' ? 'задание' : 'уточнение'}) ---`, r.text, ...(r.report ? ['Твой отчёт:', r.report] : r.summary ? ['Кратко по итогу:', r.summary] : [])].join('\n'));
      msg = [...head, 'Контекст восстановлен: прежний исполнитель обнулён или модель сменена. Ниже исходное задание и прошлые раунды.', '', compose(task, id).split('\n').slice(1, -3).join('\n'), '', ...rounds, '', 'НОВОЕ УТОЧНЕНИЕ:', add, ...tail].join('\n');
    }
    try {
      if (!sameContext) {
        if (typeof resetExecutor !== 'function') throw new HttpError(501, 'Смена исполнителя не настроена.');
        await resetExecutor({ taskId: id, engine: rec.task.engine, model: newModel });
      }
      await dispatch({ taskId: id, text: msg, task: rec.task, clarify: true });
    } catch (error) {
      active = prev;
      throw error instanceof HttpError ? error : new HttpError(503, 'Не удалось передать уточнение исполнителю. Повторите позже.');
    }
    rec.rounds.push({ n, at: now(), kind: 'clarify', model: newModel, text: add });
    rec.task.model = newModel; rec.updatedAt = now();
    await saveRecord(rec);
    return { id, round: n, status: 'dispatched', context: sameContext ? 'same' : 'restored' };
  }

  // Обнуление памяти исполнителя — ТОЛЬКО явный вызов по подтверждённому отчёту (finish() его не запускает).
  // resetExecutor() делает DELETE сессии, rm storage и пересоздание сессии «Вжик»; сюда приходит из server.mjs.
  async function reset(id) {
    if (typeof resetExecutor !== 'function') throw new HttpError(501, 'Обнуление не настроено.');
    checkActive(id);
    if (active.status !== 'accepted') throw new HttpError(409, 'Обнуление возможно только после приёмки результатов (report → accept → reset).');
    try { await resetExecutor({ taskId: id }); } catch { throw new HttpError(503, 'Не удалось обнулить исполнителя.'); }
    finish(id);
    return { id, status: 'reset' };
  }

  // HTTP-обвязка: возвращает true, если запрос обработан. send(res,status,obj) и readJson(req) даёт server.mjs.
  async function handle(req, res, pathname, { send, readJson }) {
    if (pathname === '/api/one-shot-task/options' && req.method === 'GET') { send(res, 200, await options()); return true; }
    if (pathname === '/api/one-shot-task' && req.method === 'GET') { send(res, 200, { active: state() }); return true; }
    const gate = { '/api/one-shot-task/reset': b => reset(b && b.id), '/api/one-shot-task/report': b => report(b && b.id, b && b.summary, b && b.report), '/api/one-shot-task/clarify': b => clarify(b), '/api/one-shot-task/accept': b => accept(b && b.id, b && b.token) };
    if (gate[pathname] && req.method === 'POST') {
      try {
        const body = await readJson(req);
        send(res, 200, await gate[pathname](body));
      } catch (error) {
        send(res, error instanceof HttpError ? error.status : 400, { error: error instanceof HttpError ? error.message : 'Некорректный запрос.' });
      }
      return true;
    }
    if (pathname !== '/api/one-shot-task' || req.method !== 'POST') return false;
    try {
      send(res, 202, await submit(await readJson(req)));
    } catch (error) {
      send(res, error instanceof HttpError ? error.status : 400, { error: error instanceof HttpError ? error.message : 'Некорректный запрос.' });
    }
    return true;
  }

  return { options, validate, compose, submit, finish, report, accept, clarify, reset, state, handle };
}
