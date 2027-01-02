// ВНИМАНИЕ: SIGTERM/SIGINT здесь обрабатываются через once(...)→process.exit(0). Если кто-то добавит graceful shutdown,
// его нужно вызывать ДО этого exit(0), иначе он будет пропущен.
// Сбор частых сохранений в одну запись: первый запрос пишет сразу, остальные в течение `delay` мс
// сливаются в одну запись (снимок берётся в момент записи, т.е. самый свежий).
// Промис request() завершается только после записи на диск. На выходе процесса незаписанное дописывается синхронно.
const flushers = new Set();
// Async work that must finish before a SIGTERM/SIGINT exit (e.g. background journal sync), at most SHUTDOWN_MS.
const shutdownHooks = new Set();
const SHUTDOWN_MS = 5000;
let hooked = false;
function hook() {
  if (hooked) return; hooked = true;
  process.once('exit', () => { for (const flush of flushers) { try { flush(); } catch {} } });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    if (!shutdownHooks.size) return process.exit(0);
    const timer = setTimeout(() => process.exit(0), SHUTDOWN_MS);
    Promise.all([...shutdownHooks].map(fn => Promise.resolve().then(fn).catch(() => {}))).finally(() => { clearTimeout(timer); process.exit(0); });
  });
}
export function onShutdown(fn) { shutdownHooks.add(fn); hook(); return () => shutdownHooks.delete(fn); }
export function createThrottledSaver({ write, writeSync, delay = 300 }) {
  let busy = false, next = null;
  const defer = () => { const d = {}; d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; }); d.promise.catch(() => {}); return d; };
  async function run(d) {
    busy = true;
    try { await write(); d.resolve(); } catch (error) { d.reject(error); }
    setTimeout(() => { busy = false; if (next) { const n = next; next = null; run(n); } }, delay);
  }
  const flush = () => { if (!next) return; const n = next; next = null; try { writeSync(); n.resolve(); } catch (error) { n.reject(error); } };
  flushers.add(flush); hook();
  return { request() { if (!busy) { const d = defer(); run(d); return d.promise; } return (next ??= defer()).promise; }, flush, dispose() { flushers.delete(flush); } };
}
