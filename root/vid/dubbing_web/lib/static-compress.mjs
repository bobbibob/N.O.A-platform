// Сжатие (gzip) и ETag/304 для статики: js/css/html/svg/json вне /api. Остальные ответы не трогаем.
// Cache-Control остаётся тем, что поставил обработчик (no-cache = ревалидация по ETag, правки подхватываются по F5).
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

const TYPE_RE = /^(text\/(javascript|css|html)|application\/(javascript|json)|image\/svg\+xml)/i;
const MIN_SIZE = 1024;
const cache = new Map(); // etag -> gzip Buffer (небольшой LRU по числу записей)
const CACHE_MAX = 200;

const lower = (h) => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), v]));

export function wrapStatic(req, res, pathname) {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || pathname.startsWith('/api/')) return;
  const ae = String(req.headers['accept-encoding'] || '');
  const inm = String(req.headers['if-none-match'] || '');
  const origWriteHead = res.writeHead.bind(res), origEnd = res.end.bind(res), origWrite = res.write.bind(res);
  let held = null; // { status, headers }
  let passthrough = false;
  const flush = () => { passthrough = true; res.writeHead = origWriteHead; res.end = origEnd; res.write = origWrite; if (held) { const h = held; held = null; origWriteHead(h.status, h.headers); } };

  res.writeHead = (status, a, b) => {
    const headers = typeof a === 'object' && a !== null ? a : b;
    if (status !== 200 || passthrough) { held = null; flush(); return origWriteHead(status, a, b); }
    const merged = { ...lower(res.getHeaders()), ...lower(headers) };
    const cc = String(merged['cache-control'] || '');
    if (!TYPE_RE.test(String(merged['content-type'] || '')) || merged['content-encoding'] || merged['set-cookie'] || merged['content-disposition'] || /no-store|private/i.test(cc) || typeof a === 'string') {
      flush(); return origWriteHead(status, a, b);
    }
    held = { status, headers: headers || {} };
    return res;
  };
  res.write = (...args) => { flush(); return origWrite(...args); };
  res.end = (chunk, enc, cb) => {
    if (passthrough || !held || chunk == null || typeof chunk === 'function') { flush(); return origEnd(chunk, enc, cb); }
    const body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8');
    const { status, headers } = held; held = null;
    const hl = lower(headers);
    const etag = 'W/"' + createHash('sha1').update(body).digest('base64url').slice(0, 22) + '"';
    const base = { ...headers };
    for (const k of Object.keys(base)) if (['content-length', 'transfer-encoding', 'etag'].includes(k.toLowerCase())) delete base[k];
    base.ETag = etag; base.Vary = hl.vary ? hl.vary + ', Accept-Encoding' : 'Accept-Encoding';
    if (!hl['cache-control'] && !res.getHeader('cache-control')) base['Cache-Control'] = 'no-cache';
    passthrough = true; res.writeHead = origWriteHead; res.end = origEnd; res.write = origWrite;
    if (inm && inm.split(',').some(t => t.trim() === etag)) { origWriteHead(304, base); return origEnd(); }
    const gzOk = /\bgzip\b/i.test(ae) && body.length >= MIN_SIZE;
    const send = (buf, extra) => {
      origWriteHead(status, { ...base, ...extra, 'Content-Length': buf.length });
      return origEnd(req.method === 'HEAD' ? undefined : buf);
    };
    if (!gzOk) return send(body, {});
    const hit = cache.get(etag);
    if (hit) return send(hit, { 'Content-Encoding': 'gzip' });
    zlib.gzip(body, { level: 6 }, (err, gz) => {
      if (err || gz.length >= body.length) return send(body, {});
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(etag, gz);
      send(gz, { 'Content-Encoding': 'gzip' });
    });
    return res;
  };
}
