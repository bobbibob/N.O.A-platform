import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

// Фейковый OpenAI-совместимый сервер: 1-й запрос -> tool_call read, 2-й -> финальный текст.
function sse(chunks) { return chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'; }
test('e2e: bin/noa.js через OpenAI-совместимый сервер читает файл и отвечает', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noa-'));
  fs.writeFileSync(path.join(root, 'a.txt'), 'секрет-42');
  let n = 0, secondBody;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d); req.on('end', () => {
      n++; res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (n === 1) res.end(sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: JSON.stringify({ path: 'a.txt' }) } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }]));
      else { secondBody = b; res.end(sse([{ choices: [{ delta: { content: 'Файл содержит секрет-42' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 6 } }])); }
    });
  });
  await new Promise(r => srv.listen(0, r));
  const env = { ...process.env, NOA_BASE_URL: `http://127.0.0.1:${srv.address().port}`, NOA_API_KEY: 'x', NOA_MODEL: 'm' };
  const out = await new Promise((resolve, reject) => execFile('node', ['bin/noa.js', '--provider', 'openai', '--root', root, 'прочитай a.txt'], { env }, (e, so, se) => e ? reject(Object.assign(e, { se })) : resolve({ so, se })));
  srv.close();
  assert.match(out.so, /секрет-42/);
  assert.match(out.se, /\[perm\] read allow/);
  assert.match(secondBody, /секрет-42/); // результат инструмента ушёл модели
});
