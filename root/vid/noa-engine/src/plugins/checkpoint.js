// Контрольные точки: перед write/edit копия файла во ~/.noa/checkpoints/<sid>/N; restore откатывает. Инструменты оборачиваются, не меняя исходные.
import fs from 'node:fs';
import path from 'node:path';

export function createCheckpoints({ dir }) {
  fs.mkdirSync(dir, { recursive: true });
  const indexFile = path.join(dir, 'index.jsonl');
  const read = () => { try { return fs.readFileSync(indexFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  let n = read().length;
  function snapshot(file, tool) {
    const abs = path.resolve(file), existed = fs.existsSync(abs), id = ++n;
    if (existed) fs.copyFileSync(abs, path.join(dir, String(id)));
    fs.appendFileSync(indexFile, JSON.stringify({ id, file: abs, existed, tool, ts: Date.now() }) + '\n');
    return id;
  }
  function restore(id) {
    const e = read().find(x => x.id === id); if (!e) throw new Error('нет контрольной точки ' + id);
    if (e.existed) fs.copyFileSync(path.join(dir, String(id)), e.file); else fs.rmSync(e.file, { force: true });
    return e;
  }
  // откат всех правок после точки id (в обратном порядке) — состояние «как до id»
  function rollbackTo(id) { const es = read().filter(x => x.id >= id).reverse(); es.forEach(e => restore(e.id)); return es.length; }
  function wrap(tools) {
    for (const name of ['write', 'edit']) {
      const t = tools.get(name); if (!t) continue; const run = t.run;
      t.run = (input, ctx) => { try { snapshot(path.resolve(ctx?.root ?? '.', input.path ?? input.file_path ?? ''), name); } catch {} return run.call(t, input, ctx); };
    }
    return tools;
  }
  return { snapshot, restore, rollbackTo, list: read, wrap };
}
