// Engine-independent "ask the user with options" store (tool ask_options, task #54).
// An agent (OpenCode or Claude) creates a form; the web UI renders it with the existing renderQuestions
// (radio / checkbox + button); the chosen answer is delivered back to the agent as a normal user message.
// The call never blocks the agent's turn. Forms are one-shot, bound to the creating session, TTL 24 h.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const MAX_OPTIONS = 10, MAX_TEXT = 200, MAX_QUESTION = 500, MAX_OPEN = 20, TTL = 24 * 3600_000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const clean = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';

export function createAgentQuestions(file, { now = Date.now } = {}) {
  let chain = Promise.resolve();
  const lock = fn => (chain = chain.then(fn, fn));
  async function load() {
    try { const v = JSON.parse(await readFile(file, 'utf8')); return v && typeof v.forms === 'object' ? v : { forms: {} }; }
    catch { return { forms: {} }; }
  }
  // 13.12 (техник, координатор А): pending() зовётся на каждый GET /api/chat/messages каждой сессии — файл читается один раз,
  // дальше формы живут в памяти (пишет их только этот процесс); файл — для сохранности между рестартами. Опрос не ждёт
  // колбэка readFile в очереди event loop (стадия ask 190–1000 мс при elu=100%). create/reply правят копию под lock,
  // память меняется только после успешной записи файла.
  let memory = null;
  const loadShared = () => (memory ||= load());
  const loadCopy = async () => structuredClone(await loadShared());
  async function save(state) {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600 }); await rename(tmp, file);
    memory = Promise.resolve(state);
  }
  const prune = state => { for (const [id, f] of Object.entries(state.forms)) if (f.expires < now() || (f.answered && f.answered + 3600_000 < now())) delete state.forms[id]; };
  const view = f => ({ id: f.id, title: f.title, fields: f.fields });
  return {
    async create(session, input) {
      const question = clean(input?.question, MAX_QUESTION);
      if (!question) throw fail(400, 'Нужен question.');
      const raw = Array.isArray(input.options) ? input.options : [];
      const options = [...new Set(raw.map(o => clean(typeof o === 'string' ? o : o?.label, MAX_TEXT)).filter(Boolean))];
      if (options.length < 2 || raw.length > MAX_OPTIONS) throw fail(400, `Нужно от 2 до ${MAX_OPTIONS} вариантов.`);
      const multiple = input.multiple === true, custom = input.allow_custom === true;
      return lock(async () => {
        const state = await loadCopy(); prune(state);
        if (Object.values(state.forms).filter(f => f.session === session && !f.answered).length >= MAX_OPEN) throw fail(409, 'Слишком много неотвеченных вопросов.');
        const id = 'frm_ask_' + randomBytes(12).toString('hex');
        const f = { id, session, title: clean(input.title, 100) || 'Вопрос агента', created: now(), expires: now() + TTL, multiple, custom, question, options,
          fields: [{ key: 'choice', title: question, type: multiple ? 'multiselect' : 'select', required: true, custom, options: options.map(o => ({ label: o, value: o })) }] };
        state.forms[id] = f; await save(state);
        return view(f);
      });
    },
    async pending(session) {
      const state = await loadShared();
      return Object.values(state.forms).filter(f => f.session === session && !f.answered && f.expires > now()).map(view);
    },
    // Bell indicator (P1): open (unanswered, unexpired) questions per session. No form text — only counts.
    async summary() {
      const state = await loadShared(), sessions = {};
      for (const f of Object.values(state.forms)) {
        if (f.answered || f.expires <= now()) continue;
        const s = sessions[f.session] ||= { count: 0, oldest: f.created };
        s.count++; s.oldest = Math.min(s.oldest, f.created);
      }
      return { total: Object.values(sessions).reduce((n, s) => n + s.count, 0), sessions };
    },
    owns: id => typeof id === 'string' && id.startsWith('frm_ask_'),
    // Validates the answer against the options; one-shot. Returns the text to deliver as a user message.
    async reply(session, id, answer) {
      return lock(async () => {
        const state = await loadCopy(); prune(state);
        const f = state.forms[id];
        if (!f || f.session !== session) throw fail(404, 'Вопрос уже закрыт или не принадлежит этому чату.');
        if (f.answered) throw fail(409, 'На этот вопрос уже ответили.');
        const raw = answer?.choice;
        const list = (Array.isArray(raw) ? raw : [raw]).map(v => clean(typeof v === 'string' ? v : '', MAX_TEXT)).filter(Boolean);
        if (!list.length || (!f.multiple && list.length > 1)) throw fail(400, 'Выберите ' + (f.multiple ? 'хотя бы один вариант.' : 'один вариант.'));
        if (list.length > MAX_OPTIONS + 1) throw fail(400, 'Слишком много значений.');
        const custom = list.filter(v => !f.options.includes(v));
        if (custom.length && !f.custom) throw fail(400, 'Такого варианта нет.');
        f.answered = now(); await save(state);
        return { text: `Ответ на вопрос «${f.question}»: ${list.join('; ')}`, answer: list };
      });
    },
  };
}
