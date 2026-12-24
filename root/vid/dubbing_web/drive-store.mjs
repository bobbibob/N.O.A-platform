// НЕ ЖИВОЙ — живая копия в .noa/modules/studio/src
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export class DriveQueueStore {
  constructor({ folderId = '1zyXQevsvQKjRwAKgpB-MYSUDXCNSk5h_', remote = 'gdrive:', directory = 'Служебные данные координатора', executable = 'rclone' } = {}) {
    this.flags = ['--drive-root-folder-id', folderId];
    this.remote = remote; this.directory = directory; this.executable = executable;
    this.cached = undefined;
  }
  async run(args) { return (await exec(this.executable, [...args, ...this.flags], { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })).stdout; }
  async load() {
    if (!this.cached) {
      const entries = JSON.parse(await this.run(['lsjson', this.remote]));
      const folders = entries.filter(item => item.Name === this.directory);
      if (folders.length > 1 || folders.some(item => !item.IsDir)) throw new Error('Conflicting queue folder on Drive');
      let batches = [];
      if (folders.length) {
        const contents = JSON.parse(await this.run(['lsjson', `${this.remote}${this.directory}`]));
        const files = contents.filter(item => item.Name === 'queue.json');
        if (files.length > 1 || files.some(item => item.IsDir)) throw new Error('Conflicting queue file on Drive');
        if (files.length) {
          const state = JSON.parse(await this.run(['cat', `${this.remote}${this.directory}/queue.json`]));
          if (state.version !== 1 || !Array.isArray(state.batches)) throw new Error('Invalid cloud queue; refusing to overwrite');
          batches = state.batches;
        }
      }
      this.cached = batches;
    }
    return structuredClone(this.cached);
  }
  async save(batches) {
    // No local queue file or media: JSON goes to rclone through stdin.
    const data = JSON.stringify({ version: 1, updated_at: new Date().toISOString(), batches });
    if (Buffer.byteLength(data) > 8 * 1024 * 1024) throw new Error('Queue storage limit reached');
    await new Promise((resolve, reject) => {
      const child = spawn(this.executable, ['rcat', `${this.remote}${this.directory}/queue.json`, ...this.flags], { stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('Drive save timeout')); }, 120_000);
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Drive save failed (${code})`)); });
      child.stdin.on('error', () => {});
      child.stdin.end(data);
    });
    this.cached = structuredClone(batches);
  }
}

export class MemoryQueueStore {
  constructor(batches = []) { this.batches = structuredClone(batches); }
  async load() { return structuredClone(this.batches); }
  async save(batches) { this.batches = structuredClone(batches); }
}
