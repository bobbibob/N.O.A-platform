// Адаптер плагинов DeepSeek harness: НЕ исполняет чужой код. Принимает manifest (package.json-подобный) и
// реализацию, которую мы сами проверили и подали; разрешает только заявленные И выданные права.
const KNOWN_CAPS = new Set(['fs.read', 'fs.write', 'shell', 'net', 'env']);
const NAME = /^[a-z0-9][a-z0-9._@/-]{0,80}$/;
export function validateManifest(m) {
  const errors = [];
  if (!m || typeof m !== 'object') return { ok: false, errors: ['manifest не объект'] };
  if (!NAME.test(String(m.name || ''))) errors.push('name: недопустимое имя');
  if (!m.license) errors.push('license: не указана');
  if (!/^\d+\.\d+\.\d+/.test(String(m.version || ''))) errors.push('version: нужен semver');
  const caps = m.capabilities ?? [];
  if (!Array.isArray(caps) || caps.some(c => !KNOWN_CAPS.has(c))) errors.push('capabilities: неизвестное право');
  if (m.scripts && (m.scripts.postinstall || m.scripts.preinstall || m.scripts.install)) errors.push('scripts: install-скрипты запрещены');
  return { ok: !errors.length, errors };
}
// grant — права, выданные пользователем; плагин получает только пересечение с заявленными.
export function loadPlugin(manifest, impl, { grant = [] } = {}) {
  const v = validateManifest(manifest); if (!v.ok) throw new Error('плагин отклонён: ' + v.errors.join('; '));
  const need = manifest.capabilities ?? []; const missing = need.filter(c => !grant.includes(c));
  if (missing.length) throw new Error(`плагин ${manifest.name}: не выданы права ${missing.join(', ')}`);
  const tools = (impl.tools || []).map(t => ({ ...t, name: `${manifest.name.replace(/[^a-z0-9]+/g, '_')}__${t.name}`, readOnly: t.readOnly === true && !need.some(c => c !== 'fs.read') }));
  return { manifest, tools };
}

// Реестр <home>/dsh-plugins.json: [{manifest, entry, sha256, grant}]. Код входа грузится ТОЛЬКО если sha256 файла
// совпал с закреплённым (то есть владелец его проверил и зафиксировал). Любая ошибка плагина не валит движок.
export async function loadRegistry(file, { baseDir = '.', log = () => {} } = {}) {
  const fs = await import('node:fs'), path = await import('node:path'), crypto = await import('node:crypto'), { pathToFileURL } = await import('node:url');
  let list; try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    try {
      const p = path.resolve(baseDir, e.entry), sum = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      if (!e.sha256 || sum !== e.sha256) throw new Error('sha256 не совпал — код не закреплён');
      const impl = await import(pathToFileURL(p).href);
      out.push(loadPlugin(e.manifest, impl.default ?? impl, { grant: e.grant ?? [] }));
    } catch (err) { log(`[dsh] ${e?.manifest?.name ?? '?'}: отклонён — ${err.message}`); }
  }
  return out;
}
