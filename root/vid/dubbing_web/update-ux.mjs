// Автообновление с участием пользователя: «готово» -> авто-установка при простое, иначе плашка «Обновить / Позже».
// Состояние: <stateDir>/update-ready.json (пишет noa-pull после проверки подписи: {pkgDir, version}).
// Эндпоинты: GET /api/updates/status, POST /api/updates/ping|apply|later|ack.
import fs from 'node:fs';
import path from 'node:path';

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };

export function createUpdateUx({ updater, stateDir, idleMs = 5 * 60_000, laterMs = 2 * 3600_000, busy = () => false, requestRestart = async () => {}, now = Date.now, prefix = '' } = {}) {
  const F = { ready: path.join(stateDir, 'update-ready.json'), st: path.join(stateDir, 'update-ux.json') };
  let lastUser = 0, run = null; // run: {version, stage, pct, cold, error}
  const st = () => readJson(F.st, { laterUntil: 0, done: null });

  const isIdle = () => !busy() && now() - lastUser >= idleMs;
  const kind = m => (m.files || []).some(f => !/^public\//.test(f.path)) ? 'cold' : 'hot';

  function current() {
    if (run) return run;
    const rd = readJson(F.ready, null);
    if (!rd || !rd.pkgDir) return null;
    const c = updater.check(rd.pkgDir);
    if (!c.ok) return null;
    return { version: c.manifest.version, title: c.manifest.title, whatsNew: c.manifest.whatsNew || {}, cold: kind(c.manifest) === 'cold', pkgDir: rd.pkgDir };
  }

  async function doApply(cur) {
    run = { version: cur.version, title: cur.title, whatsNew: cur.whatsNew, cold: cur.cold, stage: 'verify', pct: 10 };
    const step = (stage, pct) => { run.stage = stage; run.pct = pct; };
    try {
      step('backup', 35);
      const r = await updater.apply(cur.pkgDir, { smoke: async () => { step('install', 70); return true; } });
      if (!r.ok) { run.error = r.reason; run.stage = 'error'; setTimeout(() => { run = null; }, 30_000); return r; }
      writeJson(F.st, { ...st(), done: { version: cur.version, title: cur.title, whatsNew: cur.whatsNew, cold: cur.cold, shown: false } });
      fs.rmSync(F.ready, { force: true });
      if (cur.cold) { step('restart', 90); await requestRestart({ version: cur.version, cold: true }); }
      else { step('done', 100); setTimeout(() => { run = null; }, 3000); }
      return r;
    } catch (e) { run.error = e.message; run.stage = 'error'; return { ok: false, reason: e.message }; }
  }

  // Периодически: если есть готовое обновление, пользователь не работает и не просил «позже» — ставим сами.
  async function tick() {
    if (run) return;
    const cur = current();
    if (cur && isIdle() && now() >= st().laterUntil) await doApply(cur);
  }

  function status() {
    const s = st(); const cur = current();
    if (run) return { state: run.error ? 'error' : 'applying', ...pub(run), stage: run.stage, pct: run.pct, error: run.error };
    if (s.done && !s.done.shown && updater.version() === s.done.version) return { state: 'done', ...pub(s.done) };
    if (cur && now() >= s.laterUntil) return { state: 'ready', ...pub(cur) };
    return { state: 'none', version: updater.version() };
  }
  const pub = o => ({ version: o.version, title: o.title, changed: o.whatsNew?.text || o.whatsNew?.changed || '', cold: !!o.cold });

  async function handle({ req, res, pathname, body }) {
    if (!pathname.startsWith('/api/updates/')) return false;
    const send = (c, o) => { res.writeHead(c, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); return true; };
    const act = pathname.slice('/api/updates/'.length);
    if (act === 'status' && req.method === 'GET') return send(200, status());
    if (req.method !== 'POST') return send(405, { error: 'метод' });
    if (act === 'ping') { lastUser = now(); return send(200, { ok: true }); }
    if (act === 'later') { writeJson(F.st, { ...st(), laterUntil: now() + laterMs }); return send(200, { ok: true }); }
    if (act === 'ack') { const s = st(); if (s.done) s.done.shown = true; writeJson(F.st, s); return send(200, { ok: true }); }
    if (act === 'apply') {
      if (run) return send(200, { ok: true, already: true });
      const cur = current(); if (!cur) return send(404, { ok: false, reason: 'нет готового обновления' });
      doApply(cur); return send(202, { ok: true });
    }
    return send(404, { error: 'нет' });
  }
  return { handle, tick, status, isIdle, touch: () => { lastUser = now(); } };
}
