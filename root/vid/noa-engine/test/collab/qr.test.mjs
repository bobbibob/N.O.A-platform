import { test } from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { qrMatrix, qrSvg } from '../../src/collab/qr.mjs';
const FMT = m => { const d = m; let r = d << 10; for (let i = 14; i >= 10; i--) if (r >> i & 1) r ^= 0x537 << (i - 10); return ((d << 10) | r) ^ 0x5412; };
// маска эталона определяется по его форматным битам (ничьи в штрафах решаются по-разному — оба варианта читаемы)
const refMask = rows => { let f = 0; for (let i = 0; i < 15; i++) { const bit = i <= 5 ? rows[i][8] : i === 6 ? rows[7][8] : i === 7 ? rows[8][8] : i === 8 ? rows[8][7] : rows[8][14 - i]; if (bit === '1') f |= 1 << i; } for (let m = 0; m < 8; m++) if (FMT(m) === f) return m; };
test('QR совпадает с эталоном python qrcode (при той же маске)', { skip: !fs.existsSync('/tmp/qrref.json') }, () => {
  const ref = JSON.parse(fs.readFileSync('/tmp/qrref.json', 'utf8'));
  for (const [t, rows] of Object.entries(ref)) {
    const G = qrMatrix(t, { mask: refMask(rows) }).map(r => r.map(v => (v ? '1' : '0')).join(''));
    assert.deepEqual(G, rows, 'не совпало: ' + t.slice(0, 20));
  }
});
test('SVG и лимит длины', () => {
  assert.match(qrSvg('hello'), /^<svg/);
  assert.throws(() => qrMatrix('a'.repeat(300)), /too long/);
});
