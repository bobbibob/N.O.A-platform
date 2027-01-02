import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createMemory, memoryTools } from '../src/plugins/memory-fts.js';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
for (const sqlite of [true, false]) {
  test(`память (sqlite=${sqlite}): сохранить, найти по части слова, кавычки не ломают`, () => {
    const m = createMemory({ dir: tmp(), sqlite });
    m.save("владелец любит дубляж на русском; it's важно", 'pref'); m.save('Сервер VPS2 ведёт связной');
    assert.match(m.search('дубляж')[0].text, /владелец/);
    assert.match(m.search('марин')[0].text, /VPS2/);
    assert.equal(m.search("'; drop table mem; --").length, 0);
    assert.equal(m.search('несуществующее').length, 0);
  });
}
test('профиль и инструменты', async () => {
  const m = createMemory({ dir: tmp() }); const [save, search, prof] = memoryTools(m);
  await save.run({ text: 'ключ API лежит в gdrive' }); assert.equal(JSON.parse(await search.run({ query: 'gdrive' })).length, 1);
  await prof.run({ key: 'язык', value: 'русский' }); assert.equal(m.getProfile().язык, 'русский');
  assert.throws(() => m.save('  '));
});
