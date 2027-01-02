import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const sessionId = 'ses_agent_main_noa0722905d97dd992a53b136ca85180';
const stateFile = '/root/.config/noa/channel-supervisor.json';
export function evaluate({ videos, active, mediaBusy, studioBusy, quota, previous = {}, now }) {
  const remaining = videos.flatMap(video => (video.variants || []).filter(v => ['queued','running'].includes(v.status) && !v.blocker).map(v => [video.id, v.language, v.status, v.progress]));
  if (!remaining.length || active || mediaBusy || studioBusy || !quota.known || quota.exhausted || quota.remaining_chars <= 0) return { state: { ...previous, idleSince: null }, reason: 'busy, blocked, quota unknown/exhausted or no work' };
  const fingerprint = createHash('sha256').update(JSON.stringify(remaining)).digest('hex').slice(0, 16);
  const idleSince = previous.fingerprint === fingerprint && previous.idleSince ? previous.idleSince : now;
  const state = { ...previous, fingerprint, idleSince };
  if (now - idleSince < 180000 || now - (previous.lastReminder || 0) < 900000) return { state, reason: 'idle grace / cooldown' };
  const firstVideoId = remaining[0][0];
  return { state, remind: true, requestId: randomUUID(), targets: remaining.filter(([videoId]) => videoId === firstVideoId).slice(0, 2).map(([videoId, language, status, progress]) => ({ videoId, language, status, progress })) };
}

async function request(route, body) {
  const response = await fetch(`http://127.0.0.1:3000${route}`, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error(`Supervisor API HTTP ${response.status}`);
  return response.json();
}
async function mediaBusy() {
  for (const entry of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const comm = (await fs.readFile(`/proc/${entry}/comm`, 'utf8')).trim();
      if (['ffmpeg','ffprobe'].includes(comm)) return true;
      if (!['python','python3','node'].includes(comm)) continue;
      const cwd = await fs.readlink(`/proc/${entry}/cwd`);
      const args = await fs.readFile(`/proc/${entry}/cmdline`, 'utf8');
      if (cwd.startsWith('/tmp/opencode/channel-') || args.includes('/tmp/opencode/channel-') || cwd.startsWith('/opt/noa/web-agents/agent-murml5yd-256ed7')) return true;
    } catch {}
  }
  return false;
}
export async function run() {
  let previous = {};
  try { previous = JSON.parse(await fs.readFile(stateFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const [channel, activity, batches, quota, processing] = await Promise.all([request('/api/channel'), request('/api/chat/agents/activity'), request('/api/batches'), request('/api/quota'), mediaBusy()]);
  const studioBusy = (batches.batches || []).some(b => (b.videos || []).some(v => !['completed','failed'].includes(v.status)));
  const result = evaluate({ videos: channel.videos || [], active: activity.activities?.[sessionId] !== false, mediaBusy: processing, studioBusy, quota, previous, now: Date.now() });
  if (result.remind) {
    // Recheck just before admission: never steer/intercept an active agent step.
    const latest = await request('/api/chat/agents/activity');
    if (latest.activities?.[sessionId] !== false || await mediaBusy()) { result.state.idleSince = null; }
    else {
      const targets = result.targets.map(item => `${item.videoId}/${item.language}`).join(' и ');
      await request(`/api/chat/messages?session_id=${sessionId}`, { request_id: result.requestId, text: `Автоматический контроль разрешённой владельцем очереди: сессия idle и локальных процессов обработки не обнаружено несколько минут, студийная очередь свободна. Следующие незаблокированные варианты очереди: ${targets}. Проверь фактические файлы, процессы и API-задачи. Если работа уже идёт — НЕ запускай её повторно. Иначе немедленно начни указанные варианты (максимум два языка одновременно), сначала обновив их через worker-update.mjs в running. Не возвращайся к blocked-вариантам, пока их причина не устранена; после блокера переходи к следующему queued. Не создавай новых сессий/подагентов, не делай повторный TTS без выявленной смысловой ошибки, не включай доплаты. Сообщи факт запуска с ID вариантов/процессов либо конкретный новый блокер.` });
      result.state.lastReminder = Date.now();
      console.log('Idle queue detected: continuation reminder admitted. Actual processing still requires confirmation.');
    }
  } else console.log(`Queue supervision: ${result.reason}`);
  await fs.writeFile(`${stateFile}.tmp`, JSON.stringify(result.state), { mode: 0o600 });
  await fs.rename(`${stateFile}.tmp`, stateFile);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) run().catch(error => { console.error(error.message); process.exitCode = 1; });
