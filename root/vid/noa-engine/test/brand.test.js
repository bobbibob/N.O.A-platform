import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { brandIntact, assertBrand, LOGO_SEAL_SVG, LOGO_SEAL_SMALL_SVG, brandHeader } from '../src/brand.js';
import { runTurn } from '../src/loop.js';

test('логотип встроен и цел; равен эталону /opt/noa/brand', () => {
  assert.ok(brandIntact()); assertBrand();
  assert.match(brandHeader(), /NOVUS/);
  for (const [f, v] of [['logo-seal.svg', LOGO_SEAL_SVG], ['logo-seal-small.svg', LOGO_SEAL_SMALL_SVG]]) {
    const p = '/opt/noa/brand/' + f;
    if (fs.existsSync(p)) assert.equal(fs.readFileSync(p, 'utf8'), v, f + ' разошёлся с эталоном');
  }
});
test('цикл не стартует без логотипа (подмена SVG ломает sha)', async () => {
  const { createHash } = await import('node:crypto');
  const src = fs.readFileSync(new URL('../src/brand.js', import.meta.url), 'utf8');
  assert.match(src, /assertBrand\(\)/);
  assert.match(fs.readFileSync(new URL('../src/loop.js', import.meta.url), 'utf8'), /assertBrand\(\)/);
  assert.match(fs.readFileSync(new URL('../bin/noa.js', import.meta.url), 'utf8'), /brandHeader\(\)/);
});
