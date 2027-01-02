import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export async function driveResults(folderId) {
  if (!/^[a-zA-Z0-9_-]{10,200}$/.test(folderId)) throw new Error('Invalid result folder');
  const { stdout } = await exec('rclone', ['lsjson', 'gdrive:', '--drive-root-folder-id', folderId, '--recursive', '--files-only'], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
  // Only final files: never offer clean voice tracks or intermediate media.
  return JSON.parse(stdout).filter(file => !file.IsDir && /^[a-zA-Z0-9_-]{10,200}$/.test(file.ID || '') && /^(ready\/)?[^/]+\.(mp4|mp3)$/i.test(file.Path)).map(file => ({
    id: file.ID, name: file.Name, type: /\.mp4$/i.test(file.Name) ? 'video' : 'audio',
    preview_url: `https://drive.google.com/file/d/${file.ID}/preview`,
    view_url: `https://drive.google.com/file/d/${file.ID}/view`,
  }));
}
