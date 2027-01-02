import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const exec = promisify(execFile);
const labels = { read: 'Читает файл', grep: 'Ищет в коде', glob: 'Ищет файлы', write: 'Пишет код', edit: 'Правит код', patch: 'Правит код', shell: 'Выполняет команду', execute: 'Выполняет команду', webfetch: 'Изучает страницу', websearch: 'Ищет в интернете', browser: 'Работает в браузере', question: 'Задаёт вопрос' };

// One upstream connection for all open browser chats. Never relay raw events:
// reasoning, tool inputs and outputs can contain private data.
// session.execution.failed carries data.error = { type, message, status?, response?: { body } } (Session.StructuredError).
// OpenCode already retries inside a step (session.retry.scheduled); this runs only after it gave up.
// Never forward message/body to the browser or logs: only the category, type and numeric status.
export function classifyFailure(error) {
  const type = String(error?.type || '').slice(0, 80), message = String(error?.message || ''), status = Number(error?.status) || undefined;
  const fatal = (reason) => ({ transient: false, reason, type, status });
  if (/free-models-per-day|usage limit|quota|insufficient|credits|billing/i.test(message)) return fatal('Лимит или квота модели исчерпаны');
  if (/credential|unauthorized|api key|login|sign in/i.test(message) || status === 401 || status === 403) return fatal('Нет доступа к провайдеру (ключ или вход)');
  if (/not supported|ModelUnavailable|Model unavailable|not found|free tier can only/i.test(type + ' ' + message) || status === 404) return fatal('Модель недоступна');
  if (status === 429 || status === 408 || status === 409 || (status >= 500 && status <= 599) || /rate limit|timeout|timed out|overload|temporar|ECONN|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket|try again/i.test(message))
    return { transient: true, reason: status === 429 || /rate limit/i.test(message) ? 'Провайдер ограничил частоту запросов' : 'Временный сбой провайдера', type, status };
  return fatal(status ? `Ошибка выполнения (${status})` : 'Ошибка выполнения');
}

// Hidden continuation: not a chat message (source differs), so the web history shows no duplicate of the user's text.
export const RESUME_TEXT = 'Предыдущий ход прервался из-за временного сбоя провайдера. Продолжи с того места, где остановился; не повторяй уже сделанное.';

export function createOpenCodeEvents({ executable = 'opencode', serviceFile = '/root/.config/opencode/service.json', serviceUrl, servicePassword, retryDelays = [15000, 60000, 240000], resume, onGaveUp, log = (...args) => console.warn('[opencode-events]', ...args) } = {}) {
  const listeners = new Set();
  const recovery = new Map(); // session -> { attempt, timer }
  // Защита хода (владелец 19.11): ход окончательно потерян (фатальная ошибка или повторы исчерпаны) — сообщаем серверу.
  let gaveUp = onGaveUp;
  // `opencode service status` spawns a whole CLI; reconnect storms ran it every few seconds.
  // The discovered URL is reused while it works; after a failed connection it is
  // rediscovered at most once per 60 s, so a flapping service cannot respawn the CLI.
  let discovered; // { url, at, stale }
  const forgetService = () => { if (discovered) discovered.stale = true; };
  const serviceStatus = async () => {
    if (discovered && (!discovered.stale || Date.now() - discovered.at < 60000)) return discovered.url;
    const url = (await exec(executable, ['service', 'status'], { timeout: 10000 })).stdout.trim();
    discovered = { url, at: Date.now() };
    return url;
  };
  const defaultResume = async session => {
    const args = ['api', 'post', `/api/session/${session}/prompt`, '--data', JSON.stringify({ id: `msg_resume_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, text: RESUME_TEXT, metadata: { source: 'alina-auto-resume' } })];
    await exec(executable, args, { timeout: 30000 });
  };
  const resumeTurn = resume || defaultResume;
  function clearRecovery(session, keepAttempt = false) {
    const item = recovery.get(session);
    if (!item) return;
    clearTimeout(item.timer); item.timer = undefined;
    if (!keepAttempt) recovery.delete(session);
  }
  function failed(session, error) {
    const info = classifyFailure(error);
    const item = recovery.get(session) || { attempt: 0 };
    recovery.set(session, item);
    log('execution.failed', session, info.transient ? 'transient' : 'fatal', info.type, info.status ?? '', `attempt=${item.attempt}`);
    if (info.transient && item.attempt < retryDelays.length) {
      clearTimeout(item.timer);
      const wait = retryDelays[item.attempt++];
      status(session, 'running', 'Сбой провайдера — повтор', `попытка ${item.attempt}/${retryDelays.length}`);
      item.timer = setTimeout(() => {
        item.timer = undefined;
        Promise.resolve().then(() => resumeTurn(session, item.attempt)).catch(() => { log('resume failed', session); status(session, 'error', 'Ошибка выполнения', 'Не удалось повторить ход'); });
      }, wait);
      item.timer.unref?.();
      emit(session, 'refresh', {});
      return;
    }
    recovery.delete(session);
    const detail = info.transient ? `${info.reason}; повторов: ${item.attempt}, не помогло` : info.reason;
    status(session, 'error', 'Ошибка выполнения', detail);
    emit(session, 'refresh', {});
    try { Promise.resolve(gaveUp?.(session, { reason: detail, transient: info.transient, attempts: item.attempt })).catch(() => {}); } catch { /* уведомление best-effort */ }
  }
  const statuses = new Map();
  let request, retry, connecting = false, delay = 1000;
  function emit(session, event, data) {
    for (const item of listeners) if (item.session === session) item.callback(event, data);
  }
  function status(session, state, label, detail = '') {
    const value = { state, label, detail, at: Date.now() };
    const previous = statuses.get(session);
    statuses.set(session, value);
    if (previous?.state !== state || previous?.label !== label || previous?.detail !== detail) emit(session, 'status', value);
  }
  function handle(event) {
    const { type, data = {} } = event;
    const session = data.sessionID;
    if (!session || !listeners.size) return;
    if (type === 'session.text.delta' && typeof data.delta === 'string' && typeof data.assistantMessageID === 'string') {
      emit(session, 'text', { message: data.assistantMessageID, delta: data.delta });
      status(session, 'running', 'Пишет ответ…');
    } else if (type === 'session.text.started') status(session, 'running', 'Пишет ответ…');
    else if (type === 'session.reasoning.started' || type === 'session.step.started') status(session, 'running', 'Думает…');
    else if (type === 'session.tool.input.started') {
      const name = String(data.name || '').toLowerCase();
      // Only a basename; never forward commands, tool inputs, outputs or reasoning.
      status(session, 'running', labels[name] || 'Работает с инструментом', '');
    } else if (type === 'session.tool.called') {
      const current = statuses.get(session);
      const file = typeof data.input?.path === 'string' ? path.basename(data.input.path).slice(0, 60) : '';
      if (file && current?.state === 'running') status(session, 'running', current.label, file);
    } else if (type === 'session.execution.started' || type === 'session.inbox.delivered') { status(session, 'running', 'Начинает работу…'); emit(session, 'refresh', {}); }
    else if (type === 'session.inbox.enqueued') { if (recovery.get(session)?.timer) clearRecovery(session); status(session, 'queued', 'Сообщение в очереди'); emit(session, 'refresh', {}); }
    else if (type === 'session.execution.succeeded') { clearRecovery(session); status(session, 'idle', 'Готово'); emit(session, 'refresh', {}); }
    else if (type === 'session.execution.failed') failed(session, data.error);
    else if (type === 'session.execution.interrupted') { clearRecovery(session); status(session, 'idle', 'Остановлено'); emit(session, 'refresh', {}); }
  }
  function drop(item) {
    listeners.delete(item);
    if (!listeners.size) { clearTimeout(retry); retry = undefined; request?.destroy(); request = undefined; statuses.clear(); for (const key of [...recovery.keys()]) clearRecovery(key); }
  }
  function schedule() {
    if (!listeners.size || retry) return;
    retry = setTimeout(() => { retry = undefined; connect(); }, delay);
    retry.unref?.();
    delay = Math.min(delay * 2, 15000);
  }
  async function connect() {
    if (connecting || request || !listeners.size) return;
    connecting = true;
    try {
      const [url, password] = await Promise.all([
        serviceUrl || serviceStatus(),
        servicePassword || readFile(serviceFile, 'utf8').then(value => JSON.parse(value).password),
      ]);
      const address = new URL(url);
      if (address.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(address.hostname) || !password) throw new Error('Invalid local OpenCode service');
      address.pathname = '/api/event';
      let buffer = '';
      const connection = http.get(address, { headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`, Accept: 'text/event-stream' } }, response => {
        if (response.statusCode !== 200) { forgetService(); response.resume(); connection.destroy(); return; }
        delay = 1000;
        response.setEncoding('utf8');
        response.on('data', chunk => {
          buffer += chunk;
          if (buffer.length > 1_000_000) { connection.destroy(); return; }
          let end;
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            for (const line of frame.split('\n')) if (line.startsWith('data: ')) {
              try { handle(JSON.parse(line.slice(6))); } catch { /* malformed upstream event */ }
            }
          }
        });
      });
      request = connection;
      connection.on('error', forgetService);
      connection.on('close', () => { if (request === connection) request = undefined; schedule(); });
      if (!listeners.size) connection.destroy();
    } catch { forgetService(); schedule(); }
    finally { connecting = false; }
  }
  return {
    // Other engines (Claude Code) publish into the same per-session stream: same events, same format.
    publish(session, event, data) { if (['text', 'status', 'refresh'].includes(event)) emit(session, event, data); },
    publishStatus(session, state, label, detail = '') { status(session, state, label, detail); },
    subscribe(session, callback) {
      const item = { session, callback }; listeners.add(item);
      if (statuses.has(session)) callback('status', statuses.get(session));
      connect();
      return () => drop(item);
    },
    // Постоянная серверная подписка: без неё поток событий открыт только пока чат смотрят в браузере,
    // и сбой хода у агента без зрителя (ночью, переписка агентов) не повторялся и не замечался.
    guard() {
      const item = { session: null, callback: () => {} }; listeners.add(item);
      connect();
      return () => drop(item);
    },
    setGaveUp(fn) { gaveUp = fn; },
  };
}
