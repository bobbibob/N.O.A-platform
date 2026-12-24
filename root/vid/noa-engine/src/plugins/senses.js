// «Органы чувств» агента: прослушивание аудио (Whisper API) и просмотр видео (кадры + субтитры). Выдаются навыку по его capabilities.
import fs from 'node:fs'; import path from 'node:path'; import { execFile } from 'node:child_process'; import { promisify } from 'node:util';
import { transcribe } from '../stt.js';
const sh = promisify(execFile);
export const CAPS = { text: { label: 'текст', tools: [] }, audio: { label: 'прослушивание', tools: ['listen_audio'] }, video: { label: 'просмотр видео', tools: ['watch_video'] } };
export const ALL_CAPS = Object.keys(CAPS);
export const parseCaps = (s, fallback = ALL_CAPS) => {
  const t = String(s ?? '').trim(); if (!t) return fallback;
  const map = { 1: 'text', 2: 'audio', 3: 'video', текст: 'text', аудио: 'audio', прослушивание: 'audio', видео: 'video', просмотр: 'video' };
  const out = [...new Set(t.toLowerCase().split(/[\s,;]+/).filter(Boolean).map(x => ALL_CAPS.includes(x) ? x : map[x] ?? (/^видео|просмотр/.test(x) ? 'video' : /^аудио|прослуш/.test(x) ? 'audio' : null)).filter(Boolean))];
  return out.length ? out : fallback;
};
export function senseTools({ outDir, fetchImpl = fetch, env = process.env, run = (c, a) => sh(c, a, { maxBuffer: 1 << 26 }) } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const tag = () => Date.now().toString(36);
  return {
    listen_audio: { name: 'listen_audio', description: 'Прослушать аудио/видео-файл: расшифровка речи в текст (Whisper: Groq по умолчанию, OpenAI запасной)', schema: { type: 'object', properties: { path: { type: 'string' }, language: { type: 'string' } }, required: ['path'] },
      async run({ path: src, language }) {
        const mp3 = path.join(outDir, `audio-${tag()}.mp3`); await run('ffmpeg', ['-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', mp3]);
        const r = await transcribe(mp3, { language, env: env === process.env ? undefined : env, fetchImpl }); return r.error ?? r.text;
      } },
    watch_video: { name: 'watch_video', description: 'Просмотреть видео: равномерные кадры (файлы-картинки) + длительность; для URL — ещё и субтитры', schema: { type: 'object', properties: { path: { type: 'string' }, frames: { type: 'number' } }, required: ['path'] },
      async run({ path: src, frames = 8 }) {
        const n = Math.max(1, Math.min(32, frames | 0)), id = tag(), res = { frames: [] };
        if (/^https?:\/\//.test(src)) { // субтитры без скачивания видео
          try { await run('yt-dlp', ['--skip-download', '--write-auto-subs', '--write-subs', '--sub-langs', 'ru.*,en.*', '--convert-subs', 'srt', '-o', path.join(outDir, `sub-${id}`), src]); const f = fs.readdirSync(outDir).find(x => x.startsWith(`sub-${id}`)); if (f) res.captions = fs.readFileSync(path.join(outDir, f), 'utf8').replace(/\d+\n[\d:,]+ --> [\d:,]+\n/g, '').slice(0, 20000); } catch (e) { res.captions_error = String(e.message).slice(0, 200); }
          return JSON.stringify(res);
        }
        const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src]); const dur = parseFloat(stdout) || 0; res.duration = dur;
        for (let i = 0; i < n; i++) { const f = path.join(outDir, `frame-${id}-${i}.jpg`); await run('ffmpeg', ['-y', '-ss', String(dur * (i + 0.5) / n), '-i', src, '-frames:v', '1', '-q:v', '4', f]); res.frames.push(f); }
        return JSON.stringify(res);
      } },
  };
}
// Выдать инструменты по возможностям навыка (идемпотентно)
export function grantCaps(tools, available, caps) {
  const granted = [];
  for (const c of caps) for (const n of CAPS[c]?.tools ?? []) if (available[n] && !tools.get(n)) { tools.add(available[n]); granted.push(n); }
  return granted;
}
