// WS /api/audio-live для модуля audio-mode (серверная часть «живого» разговора). Логика — в модуле: server/live.mjs.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function attachAudioLive(server, { authorized, home }) {
  const dir = path.join(home, 'modules', 'audio-mode', 'server');
  const imp = f => import(pathToFileURL(path.join(dir, f)).href);
  let loaded = null;
  const load = () => loaded || (loaded = Promise.all([imp('ws-lite.mjs'), imp('live.mjs')]).catch(e => { loaded = null; throw e; }));
  const active = new Map(); // одна живая сессия на пользователя+агента; новая вытесняет зависшую старую
  server.on('upgrade', (req, socket, head) => {
    let u; try { u = new URL(req.url, 'http://x'); } catch { return; }
    if (u.pathname !== '/api/audio-live') return;
    load().then(([ws, live]) => {
      const sid = u.searchParams.get('session_id') || '';
      const token = /(?:^|;\s*)alina_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || '';
      const origin = req.headers.origin, host = req.headers.host;
      let originOk = true;
      if (origin) { try { originOk = new URL(origin).host === host; } catch { originOk = false; } }
      const key = token + ':' + sid;
      const isWidget = /okhttp/i.test(req.headers['user-agent'] || ''), probe = u.searchParams.get('probe') === '1', take = u.searchParams.get('take') === '1';
      ws.upgradeOne(req, socket, head, {
        authorize: () => (originOk && authorized(req) ? { key } : null),
        onConnection: (conn, r, ctx) => { const old = active.get(ctx.key); const lctx = { lang: u.searchParams.get('lang') || 'ru', sessionId: sid, srvpost: u.searchParams.get('srvpost') === '1', ua: req.headers['user-agent'], ip: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), cookie: req.headers.cookie || '', widget: isWidget, probe }; if (probe) { live.handleLive(conn, lctx); return; } if (old && old.__widget && !isWidget) { try { conn.close(4410, 'widget_active'); } catch {} return; } conn.__widget = isWidget; if (old) { try { old.close(4409, 'replaced'); } catch {} } active.set(ctx.key, conn); conn.on('close', () => { if (active.get(ctx.key) === conn) active.delete(ctx.key); }); live.handleLive(conn, lctx); },
      });
    }).catch(e => { console.warn('[audio-live]', e.message); try { socket.destroy(); } catch {} });
  });
}
