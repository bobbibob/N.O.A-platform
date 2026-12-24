// Только чтение: сведения для встроенного модуля «Обновление». GET /api/updates/info, POST /api/updates/check.
import fs from 'node:fs';
import path from 'node:path';

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const num = v => String(v || '0').split('.').map(x => parseInt(x, 10) || 0);
const newer = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };

export function createUpdateInfo({ stateDir = '/root/.config/noa/updates', channelFile = '/srv/noa-updates/channel.json', nativeDir = '/opt/noa/noa-autoupd/state-vps1', seenFile = '/srv/noa-updates/seen.jsonl', pullLog = '/opt/noa/noa-autoupd/pull.log', currentVersion = () => null, now = Date.now } = {}) {
  const lastLine = f => { try { const l = fs.readFileSync(f, 'utf8').trim().split('\n').pop(); return l ? JSON.parse(l) : null; } catch { return null; } };
  function info() {
    const pick = n => (fs.existsSync(path.join(nativeDir, n)) ? nativeDir : stateDir);
    const inst = readJson(path.join(pick('installed.json'), 'installed.json'), {});
    const hist = Array.isArray(inst.history) ? inst.history : [];
    const ready = readJson(path.join(stateDir, 'update-ready.json'), null);
    const ch = readJson(channelFile, null);
    const wn = readJson(path.join(pick('whatsnew.json'), 'whatsnew.json'), []);
    const seen = lastLine(seenFile)
    let logAt = null; try { logAt = fs.statSync(pullLog).mtime.toISOString(); } catch {};
    const version = inst.version || currentVersion() || null;
    const pendingRestart = !!ready || fs.existsSync(path.join(stateDir, 'pending-restart')) || fs.existsSync(path.join(nativeDir, 'pending-restart.json'));
    const channel = ch ? { latest: ch.latest || null, hold: !!ch.hold, versions: (ch.versions || []).length } : null;
    const platform = /^\d+\.\d+\.\d+$/.test(String(inst.platform ?? '')) ? String(inst.platform) : null;
    return {
      version, platform,
      lastUpdateAt: hist.length ? hist[hist.length - 1].at : null,
      lastCheckAt: [seen?.at, logAt].filter(Boolean).sort().pop() || null,
      status: !channel ? 'unknown' : channel.hold ? 'hold' : pendingRestart ? 'pending-restart' : 'ok',
      channel, pending: ready ? { version: ready.version || null } : null,
      available: !!(ready || (channel && channel.latest && !channel.hold && version && newer(channel.latest, version))),
      whatsNew: (Array.isArray(wn) ? wn : []).slice(-10).reverse().map(w => ({ version: w.version || w.id, title: w.title || '', text: String(w.text || '').slice(0, 600), at: w.at || null })),
    };
  }
  async function handle({ req, res, pathname }) {
    const send = (c, o) => { res.writeHead(c, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); return true; };
    if (pathname === '/api/updates/info' && req.method === 'GET') return send(200, info());
    if (pathname === '/api/updates/check' && req.method === 'POST') {
      try { const i = info(); if (i.status === 'unknown') return send(200, { result: 'error', error: 'канал обновлений недоступен', at: new Date(now()).toISOString() });
        return send(200, { result: i.available ? 'available' : 'none', latest: i.channel?.latest || i.pending?.version || null, status: i.status, at: new Date(now()).toISOString() }); }
      catch (e) { return send(200, { result: 'error', error: e.message }); }
    }
    return false;
  }
  return { info, handle };
}
