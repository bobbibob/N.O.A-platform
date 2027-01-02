import { readFile } from 'node:fs/promises';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  if (!process.argv[i].startsWith('--') || process.argv[i + 1] === undefined) throw new Error('Expected --name value');
  args[process.argv[i].slice(2)] = process.argv[i + 1];
}
if (!args.queue && (!args.id || !args.status)) throw new Error('--id and --status are required');
const token = process.env.DUBBING_WORKER_TOKEN || (await readFile('/root/.config/noa/web-worker-token', 'utf8')).trim();
if (args.queue) {
  const response = await fetch(`${process.env.DUBBING_WEB_LOCAL_URL || 'http://127.0.0.1:3000'}/api/worker/queue`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Queue lookup failed: ${response.status}`);
  console.log(JSON.stringify(await response.json()));
  process.exit(0);
}
const input = { status: args.status };
if (args.progress !== undefined) input.progress = Number(args.progress);
if (args.stage) input.stage = { id: args.stage, label: args['stage-label'] || args.stage, progress: Number(args['stage-progress'] || 0) };
if (args.message) input.message = args.message;
if (args.title) input.title = args.title;
if (args['folder-id']) input.result_folder_id = args['folder-id'];
if (args.checks) input.checks = JSON.parse(args.checks);
const response = await fetch(`${process.env.DUBBING_WEB_LOCAL_URL || 'http://127.0.0.1:3000'}/api/worker/videos/${encodeURIComponent(args.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(input), signal: AbortSignal.timeout(120_000) });
const data = await response.json();
if (!response.ok) throw new Error(data.error || `Update failed: ${response.status}`);
console.log(JSON.stringify({ id: data.video.id, status: data.video.status, progress: data.video.progress, stage: data.video.stage }));
