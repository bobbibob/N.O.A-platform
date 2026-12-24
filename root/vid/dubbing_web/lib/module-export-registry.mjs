import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
const { createExportMetadata } = await import(process.env.NOA_AGE2_MODULE || '/opt/noa/noa-engine/src/age2.js');

const UNIVERSAL_MODULES = new Set(['chat-minimize', 'geo', 'one-shot-task', 'studio', 'sunset', 'teach', 'theme-loader']);
export function deliveryModeFor(moduleId, policy = 'reusable') {
  if (policy === 'one-time') return 'target-bound';
  return UNIVERSAL_MODULES.has(moduleId) ? 'universal' : 'target-bound';
}

function locked(projection) {
  const error = new Error('Экспорт уже был выполнен как одноразовый');
  error.code = 'AGE2_EXPORT_LOCKED'; error.projection = projection;
  return error;
}

export class ExportRegistry {
  constructor(file) { this.file = file; this.state = this.#load(); }
  #load() { try { const x = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (x?.format === 'noa-export-registry/1') return x; } catch {} return { format: 'noa-export-registry/1', modules: {}, history: [] }; }
  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(this.state, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.file); fs.chmodSync(this.file, 0o600);
  }
  record(metadata) {
    const current = this.state.modules[metadata.moduleId];
    if (current?.oneTimeExported) throw locked(this.projection(metadata.moduleId));
    this.state.history.push({ id: metadata.id, moduleId: metadata.moduleId, moduleVersion: metadata.moduleVersion, policy: metadata.policy, deliveryMode: metadata.deliveryMode, exportedAt: metadata.exportedAt });
    if (metadata.policy === 'one-time') this.state.modules[metadata.moduleId] = { oneTimeExported: true, exportId: metadata.id, deliveryMode: metadata.deliveryMode, exportedAt: metadata.exportedAt };
    this.#save(); return this.projection(metadata.moduleId);
  }
  // Происхождение установки: 'catalog' = скачан по ссылке из каталога → экспорт запрещён (решение владельца 26.10).
  markOrigin(moduleId, origin) {
    const cur = this.state.modules[moduleId] || {};
    if ((cur.origin || null) === (origin || null)) return;
    const next = { ...cur }; if (origin) next.origin = origin; else delete next.origin;
    if (Object.keys(next).length) this.state.modules[moduleId] = next; else delete this.state.modules[moduleId];
    this.#save();
  }
  projection(moduleId) {
    const x = this.state.modules[moduleId];
    if (x?.origin === 'catalog') return { canExport: false, export: { status: 'catalog', policy: null, deliveryMode: null, exportedAt: null, reason: 'Установлен из каталога — экспорт недоступен' } };
    return x?.oneTimeExported
      ? { canExport: false, export: { status: 'exported', policy: 'one-time', deliveryMode: x.deliveryMode ?? 'target-bound', exportedAt: x.exportedAt } }
      : { canExport: true, export: { status: 'available', policy: 'reusable', deliveryMode: deliveryModeFor(moduleId), exportedAt: null } };
  }
  assertCanExport(moduleId) {
    const p = this.projection(moduleId);
    if (!p.canExport) {
      if (p.export?.status === 'catalog') { const e = new Error(p.export.reason); e.code = 'AGE2_EXPORT_FORBIDDEN'; e.projection = p; throw e; }
      throw locked(p);
    }
    return p;
  }
}

export function createExportIssuer({ registryFile, sourceInstanceId, now = Date.now } = {}) {
  const registry = new ExportRegistry(registryFile);
  return { prepare: (files, { policy } = {}) => { const manifest = JSON.parse(Buffer.from(files['module.json']).toString('utf8')); return createExportMetadata(files, { policy, deliveryMode: deliveryModeFor(manifest.id, policy), sourceInstanceId, exportedAt: now() }); }, record: metadata => registry.record(metadata), markOrigin: (id, origin) => registry.markOrigin(id, origin), projection: id => registry.projection(id), assertCanExport: id => registry.assertCanExport(id), registry };
}
