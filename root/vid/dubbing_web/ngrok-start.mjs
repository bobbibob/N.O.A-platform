import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const token = process.env.NGROK_AUTHTOKEN || (await readFile('/root/.config/noa/ngrok-authtoken', 'utf8')).trim();
let domain = process.env.DUBBING_PUBLIC_URL;
if (!domain) { try { domain = (await readFile('/root/.config/noa/ngrok-domain', 'utf8')).trim(); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
if (!token) throw new Error('Configure the ngrok account authtoken first.');
const args = ['http', 'http://127.0.0.1:3000', '--inspect=false'];
if (domain) {
  const url = new URL(domain);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash || !/\.ngrok(-free)?\.(app|dev)$/.test(url.hostname)) throw new Error('Configure your assigned HTTPS ngrok domain.');
  args.push(`--url=${url.origin}`);
}
// On the free plan, ngrok selects the account's fixed dev domain when omitted.
const child = spawn('/opt/noa/.dubbing-tools/bin/ngrok', args, { env: { ...process.env, NGROK_AUTHTOKEN: token }, stdio: 'inherit' });
child.on('error', () => { console.error('ngrok failed to start.'); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
