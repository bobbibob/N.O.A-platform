import { TEST_ROOT } from './test-isolation.mjs';   // isolation guard: must stay the first import
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLogoGuard, LOGO_FILES } from './logo-guard.mjs';
void TEST_ROOT;

test('logo guard restores a changed or missing logo from the reference and leaves the reference alone', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'logoguard-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const pub = path.join(dir, 'pub'), ref = path.join(dir, 'ref'); const { mkdir } = await import('node:fs/promises'); await mkdir(pub); await mkdir(ref);
  for (const f of LOGO_FILES) await writeFile(path.join(ref, f), `<svg id="${f}"/>`);
  await writeFile(path.join(pub, LOGO_FILES[0]), '<svg id="tampered"/>');            // changed; second file missing
  const guard = createLogoGuard({ publicDir: pub, refDirs: [ref], log: { warn() {} } });
  const st = await guard.check();
  assert.deepEqual(st.restored.sort(), [...LOGO_FILES].sort());
  for (const f of LOGO_FILES) { assert.equal(await readFile(path.join(pub, f), 'utf8'), `<svg id="${f}"/>`); assert.equal(await readFile(path.join(ref, f), 'utf8'), `<svg id="${f}"/>`); }
  assert.deepEqual((await guard.check()).restored.length, st.restored.length, 'nothing more to restore');
});
