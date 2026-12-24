// НЕ ЖИВОЙ — живая копия в .noa/modules/studio/src
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeReason, reconcileStatus } from './channel-reason.mjs';
const exec = promisify(execFile);
const remote = 'gdrive:youtube/Служебные данные/Канал UCr6Lq5xjtd4Cp01LYKir4rw/Очередь канала — 16 языков.json';
const MAX_STALE_MS = 10 * 60_000;
let rcloneActive = 0; const rcloneWaiters = [];
// общий лимит одновременных запусков rclone этого модуля (1), чтобы при нагрузке не плодить процессы
async function limited(fn) {
  if (rcloneActive >= 1) await new Promise(resolve => rcloneWaiters.push(resolve));
  rcloneActive++;
  try { return await fn(); } finally { rcloneActive--; rcloneWaiters.shift()?.(); }
}
export function createChannelQueue({ run = exec, now = Date.now } = {}) {
  let cached, inflight;
  return async () => {
    if (cached?.until > now()) return cached.value;
    const stale = cached && now() - cached.until < MAX_STALE_MS;
    if (!inflight) inflight = limited(async () => {
      const { stdout } = await run('rclone', ['cat', remote, '--drive-root-folder-id', '1zyXQevsvQKjRwAKgpB-MYSUDXCNSk5h_'], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
      const queue = JSON.parse(stdout); if (!Array.isArray(queue.videos)) throw new Error('Invalid channel queue');
      const value = { updated_at: queue.updated_at, videos: queue.videos.map(video => {
        const variants = (video.variants || []).map(variant => ({
          language: variant.language,
          language_name: variant.language_name,
          status: reconcileStatus(variant),
          progress: variant.progress || 0,
          result_file_id: variant.result_file_id,
          blocker: normalizeReason(variant),
        }));
        return {
          id: video.id, title: video.title, source_url: video.source_url, upload_date: video.upload_date,
          status: video.status, progress: video.progress || 0, stage: video.stage, language_stages: video.language_stages,
          blocker: normalizeReason(video), original_file_id: video.original_file_id, variants,
        };
      }) };
      cached = { until: now() + 15_000, value }; return value;
    }).finally(() => { inflight = undefined; });
    // stale-while-revalidate: протухший кэш отдаём сразу, обновление идёт в фоне
    if (stale) { inflight.catch(() => {}); return cached.value; }
    return inflight;
  };
}
