import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { parseCaps, senseTools, grantCaps, ALL_CAPS } from '../src/plugins/senses.js';
import { createSkills, skillTools } from '../src/plugins/skills.js';
import { ToolRegistry } from '../src/tools.js';
test('parseCaps: по умолчанию все', () => {
  assert.deepEqual(parseCaps(''), ALL_CAPS); assert.deepEqual(parseCaps('1, 3'), ['text', 'video']); assert.deepEqual(parseCaps('аудио'), ['audio']);
});
test('listen_audio без ключа — понятная ошибка; с ключом — вызывает Whisper', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-'));
  const run = async (c, a) => { if (c === 'ffmpeg') fs.writeFileSync(a.at(-1), 'x'); return { stdout: '' }; };
  assert.match(await senseTools({ outDir: dir, env: {}, run }).listen_audio.run({ path: 'a.wav' }), /GROQ_API_KEY/);
  const f = async (u) => ({ ok: true, json: async () => ({ text: 'привет' }), url: u });
  assert.equal(await senseTools({ outDir: dir, env: { GROQ_API_KEY: 'k' }, run, fetchImpl: f }).listen_audio.run({ path: 'a.wav' }), 'привет');
});
test('watch_video: кадры по длительности; skill_use выдаёт инструменты по caps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-')); const calls = [];
  const run = async (c, a) => { calls.push(c); return { stdout: c === 'ffprobe' ? '10.0\n' : '' }; };
  const s = senseTools({ outDir: dir, run }); const r = JSON.parse(await s.watch_video.run({ path: 'v.mp4', frames: 3 }));
  assert.equal(r.duration, 10); assert.equal(r.frames.length, 3);
  const skills = createSkills(path.join(dir, 'sk')); skills.save({ name: 'v', body: 'шаги', caps: ['text', 'video'] });
  const tools = new ToolRegistry(); skillTools(skills, { onUse: caps => grantCaps(tools, s, caps) }).forEach(t => tools.add(t));
  const out = await tools.get('skill_use').run({ name: 'v' }); assert.match(out, /watch_video/); assert.ok(tools.get('watch_video')); assert.ok(!tools.get('listen_audio'));
  await tools.get('skill_use').run({ name: 'v' }); // повторно — без дубликата
});
