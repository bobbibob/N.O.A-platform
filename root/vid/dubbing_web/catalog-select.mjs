// «Выбрать» из каталога плагинов DeepSeek. Выбор = немедленное решение владельца «да» (после confirm в UI): status 'approved', без NEEDS-USER/pending.
// Сам скрипт ничего не устанавливает — установка отдельным шагом по approved. Старые NEEDS-USER считаются выбранными (обратная совместимость).
import { readFile, writeFile, rename } from 'node:fs/promises';
import fsp from 'node:fs/promises';
import path from 'node:path';

export function createCatalogSelect({ dataFile, store = '/opt/noa/status/dsh-install-requests.json', modulesHome = '/root/.noa' }) {
  const LIVE = new Set(['approved', 'NEEDS-USER']);
  let names = null;
  const known = async () => names ??= new Set(JSON.parse(await readFile(dataFile, 'utf8')).items.map(i => i[0]));
  const load = async () => { try { return JSON.parse(await readFile(store, 'utf8')); } catch { return { requests: [] }; } };
  let chain = Promise.resolve();
  const save = db => { const tmp = store + '.tmp'; return writeFile(tmp, JSON.stringify(db, null, 1)).then(() => rename(tmp, store)); };

  // true — запрос обработан. send(res, code, obj), body(req) -> объект — из server.mjs.
  return async function handle(req, res, pathname, { send, body }) {
    if (pathname === '/api/catalog/mine' && req.method === 'GET') { // «Мои»: установленные .age-модули (id, name, description, version, enabled)
      const state = await fsp.readFile(path.join(modulesHome, 'modules.json'), 'utf8').then(JSON.parse, () => ({}));
      const dirs = await fsp.readdir(path.join(modulesHome, 'modules')).catch(() => []);
      const mine = [];
      for (const id of dirs.sort()) {
        const m = await fsp.readFile(path.join(modulesHome, 'modules', id, 'module.json'), 'utf8').then(JSON.parse, () => null);
        if (m) mine.push({ id, name: m.name || id, description: m.description || '', version: m.version || '', enabled: state[id]?.enabled !== false, source: 'age' });
      }
      return send(res, 200, { mine }), true;
    }
    if (pathname === '/api/catalog/selected' && req.method === 'GET') {
      const db = await load();
      return send(res, 200, { selected: db.requests.filter(r => LIVE.has(r.status)).map(r => r.name) }), true;
    }
    if (pathname !== '/api/catalog/select' || req.method !== 'POST') return false;
    if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Ожидается JSON.' }), true;
    let input; try { input = await body(req); } catch { return send(res, 400, { error: 'Некорректный запрос.' }), true; }
    const name = String(input?.name || ''), unselect = input?.selected === false;
    if (!name || name.length > 200 || !(await known()).has(name)) return send(res, 404, { error: 'Такого плагина нет в каталоге.' }), true;
    const out = chain.then(async () => {
      const db = await load(); const cur = db.requests.find(r => r.name === name && LIVE.has(r.status));
      if (unselect) { if (cur) cur.status = 'WITHDRAWN'; }
      else if (cur) { if (cur.status !== 'approved') { cur.status = 'approved'; cur.approved_at = new Date().toISOString(); } }
      else db.requests.push({ name, status: 'approved', installed: false, requested_by: 'owner-web', at: new Date().toISOString(), approved_at: new Date().toISOString(),
        checklist: ['source code reviewed', 'license compatible', 'deps audited', 'permissions scoped', 'price/data egress accepted', 'owner approval recorded'] });
      await save(db); return { ok: true, name, selected: !unselect };
    });
    chain = out.catch(() => {});
    return send(res, 200, await out), true;
  };
}
