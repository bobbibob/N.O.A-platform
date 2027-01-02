import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { sttChain, transcribe, loadKeys } from '../src/stt.js';
const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stt-')), 'a.mp3'); fs.writeFileSync(f, 'x');
const ok = text => async () => ({ ok: true, json: async () => ({ text }) });
test('Groq первый, OpenAI запасной', () => assert.deepEqual(sttChain({ OPENAI_API_KEY: 'o', GROQ_API_KEY: 'g' }).map(p => p.name), ['groq', 'openai']));
test('при наличии обоих ключей уходит в Groq', async () => {
  const urls = []; const r = await transcribe(f, { env: { GROQ_API_KEY: 'g', OPENAI_API_KEY: 'o' }, fetchImpl: async (u) => { urls.push(u); return ok('привет')(); }, log() {} });
  assert.equal(r.provider, 'groq'); assert.match(urls[0], /groq/); assert.equal(urls.length, 1);
});
test('сбой Groq → запасной OpenAI с логом', async () => {
  const logs = []; const r = await transcribe(f, { env: { GROQ_API_KEY: 'g', OPENAI_API_KEY: 'o' }, log: m => logs.push(m), fetchImpl: async u => /groq/.test(u) ? { ok: false, status: 429, text: async () => 'лимит' } : ok('резерв')() });
  assert.equal(r.provider, 'openai'); assert.equal(r.text, 'резерв'); assert.ok(logs.length);
});
test('нет Groq-ключа: лог и OpenAI; нет ключей — понятная ошибка, не падение', async () => {
  const logs = []; assert.equal((await transcribe(f, { env: { OPENAI_API_KEY: 'o' }, log: m => logs.push(m), fetchImpl: ok('x') })).provider, 'openai'); assert.match(logs[0], /GROQ_API_KEY не найден/);
  assert.match((await transcribe(f, { env: {}, fetchImpl: ok('x') })).error, /GROQ_API_KEY/);
});
test('ключи читаются из общего файла, окружение приоритетнее', () => {
  const kf = path.join(path.dirname(f), 'k.env'); fs.writeFileSync(kf, 'GROQ_API_KEY=filekey\nexport OPENAI_API_KEY="fo"\n');
  assert.equal(loadKeys({}, [kf]).GROQ_API_KEY, 'filekey'); assert.equal(loadKeys({ GROQ_API_KEY: 'env' }, [kf]).GROQ_API_KEY, 'env'); assert.equal(loadKeys({}, [kf]).OPENAI_API_KEY, 'fo');
});
