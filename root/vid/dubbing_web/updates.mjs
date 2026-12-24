// Система обновлений движка (Техник, 18.10.2026). Новое делается и проверяется в изолированной копии,
// затем выкатывается подписанным пакетом: проверка подписи и хэшей -> бэкап -> запись -> смоук -> (откат при сбое)
// -> очередь «что нового» для первого сообщения. Автономный модуль без зависимостей.
import { createHash, createPublicKey, sign, verify, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha = b => createHash('sha256').update(b).digest('hex');
const fp = pubB64 => sha(Buffer.from(pubB64, 'base64')).slice(0, 16);
const canon = m => JSON.stringify(m, Object.keys(m).sort());
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); };
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const cmpVer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

export const newSigningKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey };
};

// Сборка пакета из каталога с файлами. whatsNew: {title, text, steps?:[строки]} — короткая демонстрация.
export function buildPackage({ srcDir, outDir, version, title, whatsNew, key, platform, now = Date.now }) {
  if (!VERSION_RE.test(version)) throw new Error('версия вида 1.2.3');
  if (platform != null && !/^\d+\.\d+\.\d+$/.test(String(platform))) throw new Error('platform вида 1.2.3');
  if (!whatsNew?.title || !whatsNew?.text) throw new Error('нужна демонстрация whatsNew {title,text}');
  const files = [];
  const walk = d => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p) : files.push(p); } };
  walk(srcDir);
  const list = files.sort().map(p => { const b = fs.readFileSync(p); const rel = path.relative(srcDir, p).split(path.sep).join('/'); fs.mkdirSync(path.dirname(path.join(outDir, 'files', rel)), { recursive: true }); fs.writeFileSync(path.join(outDir, 'files', rel), b); return { path: rel, sha256: sha(b), size: b.length }; });
  const manifest = { version, title, createdAt: new Date(now()).toISOString(), files: list, whatsNew, signer: fp(key.publicKey), ...(platform ? { platform: String(platform) } : {}) };
  writeJson(path.join(outDir, 'manifest.json'), manifest);
  fs.writeFileSync(path.join(outDir, 'manifest.sig'), sign(null, Buffer.from(canon(manifest)), key.privateKey).toString('base64'));
  fs.writeFileSync(path.join(outDir, 'signer.pub'), key.publicKey);
  return manifest;
}

export function createUpdater({ root, stateDir, trustedKeys = [], now = Date.now, network = '*', modulesDir = process.env.NOA_MODULES || '/root/.noa/modules' } = {}) {
  if (!root || !stateDir) throw new Error('root и stateDir обязательны');
  const trusted = new Set(trustedKeys.map(fp));
  const F = { installed: path.join(stateDir, 'installed.json'), pending: path.join(stateDir, 'whatsnew.json'), seen: path.join(stateDir, 'seen.json') };
  const target = rel => {
    if (path.isAbsolute(rel) || rel.split('/').includes('..') || rel.includes('\0')) throw new Error('небезопасный путь: ' + rel);
    if (rel.startsWith('@modules/')) { // 0.0.9: модули вне ROOT: @modules/<id>/<путь> -> modulesDir/<id>/<путь>
      const m = rel.match(/^@modules\/([a-z0-9][a-z0-9-]{0,63})\/(.+)$/); if (!m) throw new Error('небезопасный путь модуля: ' + rel);
      return path.join(modulesDir, m[1], m[2]);
    }
    return path.join(root, rel);
  };

  function check(pkgDir) {
    const manifest = readJson(path.join(pkgDir, 'manifest.json'));
    if (!manifest) return { ok: false, reason: 'нет manifest.json' };
    let pub, sig;
    try { pub = fs.readFileSync(path.join(pkgDir, 'signer.pub'), 'utf8').trim(); sig = Buffer.from(fs.readFileSync(path.join(pkgDir, 'manifest.sig'), 'utf8'), 'base64'); } catch { return { ok: false, reason: 'нет подписи' }; }
    if (!trusted.has(fp(pub)) || manifest.signer !== fp(pub)) return { ok: false, reason: 'подписант не доверенный' };
    const pk = createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' });
    if (!verify(null, Buffer.from(canon(manifest)), pk, sig)) return { ok: false, reason: 'подпись не сходится' };
    if (!VERSION_RE.test(manifest.version)) return { ok: false, reason: 'плохая версия' };
    const cur = readJson(F.installed, { version: '0.0.0', history: [] });
    if (cmpVer(manifest.version, cur.version) <= 0) return { ok: false, reason: `версия ${manifest.version} не новее установленной ${cur.version}` };
    for (const f of manifest.files) {
      try { target(f.path); } catch (e) { return { ok: false, reason: e.message }; }
      let b; try { b = fs.readFileSync(path.join(pkgDir, 'files', f.path)); } catch { return { ok: false, reason: 'нет файла ' + f.path }; }
      if (sha(b) !== f.sha256) return { ok: false, reason: 'хэш не сходится: ' + f.path };
    }
    return { ok: true, manifest };
  }

  function restore(bdir) {
    const j = readJson(path.join(bdir, 'undo.json'), { restore: [], remove: [] });
    for (const r of j.restore) { const dst = target(r); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(bdir, 'old', r), dst); }
    for (const r of j.remove) fs.rmSync(target(r), { force: true });
  }

  // smoke: async () => true|false — проверка после записи (тесты/запуск); при false или исключении — автоматический откат.
  async function apply(pkgDir, { smoke = async () => true } = {}) {
    const c = check(pkgDir);
    if (!c.ok) return { ok: false, reason: c.reason };
    const m = c.manifest, bdir = path.join(stateDir, 'backups', m.version);
    fs.rmSync(bdir, { recursive: true, force: true });
    const undo = { restore: [], remove: [] };
    for (const f of m.files) {
      const dst = target(f.path);
      if (fs.existsSync(dst)) { fs.mkdirSync(path.dirname(path.join(bdir, 'old', f.path)), { recursive: true }); fs.copyFileSync(dst, path.join(bdir, 'old', f.path)); undo.restore.push(f.path); } else undo.remove.push(f.path);
    }
    writeJson(path.join(bdir, 'undo.json'), undo);
    try {
      for (const f of m.files) { const dst = target(f.path); fs.mkdirSync(path.dirname(dst), { recursive: true }); const t = dst + '.upd'; fs.copyFileSync(path.join(pkgDir, 'files', f.path), t); fs.renameSync(t, dst); }
      if (!(await smoke(m))) throw new Error('смоук-проверка не пройдена');
    } catch (e) {
      restore(bdir);
      return { ok: false, rolledBack: true, reason: e.message };
    }
    const cur = readJson(F.installed, { version: '0.0.0', history: [] });
    cur.history.push({ version: cur.version, to: m.version, at: new Date(now()).toISOString() });
    cur.version = m.version;
    writeJson(F.installed, cur);
    const pending = readJson(F.pending, []);
    pending.push({ id: m.version, version: m.version, title: m.title, ...m.whatsNew, at: new Date(now()).toISOString() });
    writeJson(F.pending, pending);
    return { ok: true, version: m.version };
  }

  function rollback() {
    const cur = readJson(F.installed, { version: '0.0.0', history: [] });
    const last = cur.history.pop();
    if (!last) return { ok: false, reason: 'нечего откатывать' };
    const bdir = path.join(stateDir, 'backups', cur.version);
    if (!fs.existsSync(bdir)) return { ok: false, reason: 'нет бэкапа ' + cur.version };
    restore(bdir);
    const gone = cur.version; cur.version = last.version;
    writeJson(F.installed, cur);
    writeJson(F.pending, readJson(F.pending, []).filter(p => p.id !== gone));
    return { ok: true, version: cur.version, removed: gone };
  }

  // «Что нового»: первое сообщение пользователя после обновления -> одна непоказанная демонстрация (самая новая).
  // Показ общий на всю сеть (решение владельца 18.10): закрыто на одном устройстве — не показывается нигде (входа нет, ключ один).
  // Решение владельца 19.10: отметка «пройдено» — НА УРОВНЕ СЕТИ (serverside per network),
  // один раз на сеть, НЕ на каждом устройстве. Поэтому ключ сети, а не клиента; прежние «*» остаются как есть.
  const NET = String(network || '*');
  // Переход с общего ключа «*» на ключ сети: исторические отметки из «*» относятся и к этой сети
  // (демо показывалось всем). Иначе после перехода старые демо показались бы заново.
  const seenOf = all => [...new Set([...(all[NET] || []), ...(NET === '*' ? [] : all['*'] || [])])];
  function nextDemo() {
    const seen = seenOf(readJson(F.seen, {}));
    const list = readJson(F.pending, []).filter(p => !seen.includes(p.id));
    return list.length ? list[list.length - 1] : null;
  }
  function markSeen(_client, id) {
    const all = readJson(F.seen, {});
    // Показанная демонстрация закрывает и все более старые непоказанные: пользователю не нужна лестница из модалок.
    // Каскад по версии — только если ОБА id валидный семвер (иначе cmpVer даёт NaN и сравнение ломается);
    // сам закрытый id пишем всегда, независимо от формата.
    const older = readJson(F.pending, []).map(p => p.id)
      .filter(v => v === id || (VERSION_RE.test(v) && VERSION_RE.test(id) && cmpVer(v, id) <= 0));
    all[NET] = [...new Set([...seenOf(all), id, ...older])];
    writeJson(F.seen, all);
  }
  return { check, apply, rollback, nextDemo, markSeen, version: () => readJson(F.installed, { version: '0.0.0' }).version };
}
