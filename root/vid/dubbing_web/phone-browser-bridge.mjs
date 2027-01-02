import { readFile, writeFile, rename } from 'node:fs/promises';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

const equal = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const json = (res, code, value) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};
const readBody = async req => {
  let data = '';
  for await (const chunk of req) {
    data += chunk.toString();
    if (data.length > 40_000) throw new Error('Слишком большой ответ браузера');
  }
  return JSON.parse(data);
};

export function createPhoneBrowserBridge({ file = '/root/.config/noa/phone-browser.json', now = Date.now } = {}) {
  let pending = null, lastSeen = 0, connecting = false;
  const credentials = () => readFile(file, 'utf8').then(JSON.parse);
  const valid = (req, token) => equal(req.headers.authorization, `Bearer ${token}`);
  const finish = (code, value) => {
    const task = pending;
    pending = null;
    if (task) { clearTimeout(task.timer); task.resolve({ code, value }); }
  };
  async function handle(req, res, pathname) {
    if (!pathname.startsWith('/api/phone-browser/')) return false;
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': 'chrome-extension://*', 'Access-Control-Allow-Headers': 'authorization, content-type, ngrok-skip-browser-warning', 'Access-Control-Allow-Methods': 'GET, POST' }); res.end(); return true; }
    let config;
    try { config = await credentials(); } catch { return json(res, 503, { error: 'Мост не настроен' }), true; }
    if (pathname === '/api/phone-browser/connect' && req.method === 'POST') {
      let input;
      try { input = await readBody(req); } catch { return json(res, 400, { error: 'Некорректный запрос' }), true; }
      if (connecting) return json(res, 409, { error: 'Подключение уже выполняется. Повторите через несколько секунд.' }), true;
      connecting = true;
      try {
        const phoneToken = randomBytes(32).toString('hex');
        const next = { ...config, phoneToken };
        const temporary = `${file}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
        await rename(temporary, file);
        if (pending) finish(503, { error: 'Браузер переподключён' });
        lastSeen = now();
        return json(res, 200, { token: phoneToken }), true;
      } finally { connecting = false; }
    }
    if (pathname === '/api/phone-browser/status' && req.method === 'GET' && valid(req, config.adminToken)) {
      return json(res, 200, { paired: Boolean(config.phoneToken), connected: now() - lastSeen < 75_000, busy: Boolean(pending) }), true;
    }
    if (pathname === '/api/phone-browser/command' && req.method === 'POST' && valid(req, config.adminToken)) {
      if (now() - lastSeen >= 75_000) return json(res, 503, { error: 'Браузер не подключён или спит' }), true;
      if (pending) return json(res, 409, { error: 'Уже выполняется команда' }), true;
      let command;
      try { command = await readBody(req); } catch { return json(res, 400, { error: 'Некорректная команда' }), true; }
      if (!['navigate', 'read', 'click', 'fill', 'scroll'].includes(command?.action) || typeof command.value !== 'string' || command.value.length > 2048) return json(res, 400, { error: 'Недопустимая команда' }), true;
      if ((command.action === 'click' || command.action === 'fill') && (!command.value.trim() || command.value.length > 512)) return json(res, 400, { error: 'Нужен CSS-селектор до 512 символов' }), true;
      if (command.action === 'fill') {
        if (typeof command.text !== 'string' || command.text.length > 8000) return json(res, 400, { error: 'Нужен вводимый текст до 8000 символов' }), true;
        if (command.submit !== undefined && typeof command.submit !== 'boolean') return json(res, 400, { error: 'Недопустимая команда' }), true;
      }
      if (command.action === 'scroll' && !['', 'top', 'bottom'].includes(command.value.trim()) && (!command.value.trim() || command.value.length > 512)) return json(res, 400, { error: 'Нужны top, bottom, пустое значение или CSS-селектор' }), true;
      if (command.action === 'navigate') {
        try {
          const url = new URL(command.value);
          if (url.protocol !== 'https:' || url.username || url.password || isIP(url.hostname) || url.hostname === 'localhost' || url.hostname.endsWith('.local') || !url.hostname.includes('.')) throw Error();
        }
        catch { return json(res, 400, { error: 'Нужен публичный HTTPS-адрес' }), true; }
      }
      const id = randomUUID();
      const result = await new Promise(resolve => {
        pending = { id, command, resolve, timer: setTimeout(() => finish(504, { error: 'Браузер не ответил за 75 секунд' }), 75_000) };
        res.on('close', () => { if (!res.writableEnded && pending?.id === id) finish(499, { error: 'Отменено' }); });
      });
      if (!res.destroyed) json(res, result.code, result.value);
      return true;
    }
    if (!config.phoneToken || !valid(req, config.phoneToken)) return json(res, 401, { error: 'Телефон не подключён' }), true;
    if (pathname === '/api/phone-browser/poll' && req.method === 'GET') {
      lastSeen = now();
      return json(res, 200, { task: pending?.delivered ? null : pending ? (pending.delivered = true, { id: pending.id, ...pending.command }) : null }), true;
    }
    if (pathname === '/api/phone-browser/result' && req.method === 'POST') {
      let input;
      try { input = await readBody(req); } catch { return json(res, 400, { error: 'Некорректный ответ' }), true; }
      if (!pending || input?.id !== pending.id || !pending.delivered) return json(res, 409, { error: 'Команда больше не ожидается' }), true;
      const text = typeof input.text === 'string' ? input.text.slice(0, 24_000) : '';
      const url = typeof input.url === 'string' ? input.url.slice(0, 2048) : '';
      finish(200, { ok: input.ok === true, text, url });
      return json(res, 200, { received: true }), true;
    }
    return json(res, 404, { error: 'Не найдено' }), true;
  }
  return { handle };
}
