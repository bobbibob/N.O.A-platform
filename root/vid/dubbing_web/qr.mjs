// Генератор QR без зависимостей: режим Byte, уровень коррекции M, версии 1–10 (до 213 байт).
const EC = { 1: [10, 1, 16], 2: [16, 1, 28], 3: [26, 1, 44], 4: [18, 2, 32], 5: [24, 2, 43], 6: [16, 4, 27], 7: [18, 4, 31], 8: [22, 2, 38, 2, 39], 9: [22, 3, 36, 2, 37], 10: [26, 4, 43, 1, 44] };
const ALIGN = { 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
function rs(data, n) {
  let g = [1];
  for (let i = 0; i < n; i++) { const ng = new Array(g.length + 1).fill(0); g.forEach((c, j) => { ng[j] ^= c; ng[j + 1] ^= mul(c, EXP[i]); }); g = ng; }
  const r = new Array(n).fill(0);
  for (const d of data) { const f = d ^ r[0]; r.shift(); r.push(0); if (f) for (let j = 0; j < n; j++) r[j] ^= mul(g[j + 1], f); }
  return r;
}
function fmtBits(mask) { const d = (0 << 3) | mask; let r = d << 10; for (let i = 14; i >= 10; i--) if (r >> i & 1) r ^= 0x537 << (i - 10); return ((d << 10) | r) ^ 0x5412; }
function verBits(v) { let r = v << 12; for (let i = 17; i >= 12; i--) if (r >> i & 1) r ^= 0x1f25 << (i - 12); return (v << 12) | r; }

export function qrMatrix(text, { mask: forced } = {}) {
  const bytes = Buffer.from(text, 'utf8');
  let ver = 0;
  for (let v = 1; v <= 10; v++) { const [, b1, d1, b2 = 0, d2 = 0] = EC[v]; if (bytes.length <= b1 * d1 + b2 * d2 - 2 - (v > 9 ? 1 : 0)) { ver = v; break; } }
  if (!ver) throw new Error('text too long for QR v1-10 (max 213 bytes)');
  const [ecn, b1, d1, b2 = 0, d2 = 0] = EC[ver], cap = b1 * d1 + b2 * d2;
  const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push(v >> i & 1); };
  put(4, 4); put(bytes.length, ver > 9 ? 16 : 8); for (const b of bytes) put(b, 8);
  put(0, Math.min(4, cap * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const cw = []; for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let p = 0; cw.length < cap; p++) cw.push(p % 2 ? 0x11 : 0xec);
  const blocks = []; let o = 0;
  for (let i = 0; i < b1 + b2; i++) { const n = i < b1 ? d1 : d2; blocks.push(cw.slice(o, o + n)); o += n; }
  const ecs = blocks.map(b => rs(b, ecn)), out = [];
  for (let i = 0; i < Math.max(d1, d2); i++) for (const b of blocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ecn; i++) for (const e of ecs) out.push(e[i]);
  const dbits = []; for (const c of out) for (let i = 7; i >= 0; i--) dbits.push(c >> i & 1);

  const N = 17 + 4 * ver, M = Array.from({ length: N }, () => new Array(N).fill(null)), F = Array.from({ length: N }, () => new Array(N).fill(false));
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < N && c < N) { M[r][c] = v; F[r][c] = true; } };
  const finder = (r, c) => { for (let i = -1; i <= 7; i++) for (let j = -1; j <= 7; j++) set(r + i, c + j, i >= 0 && i <= 6 && j >= 0 && j <= 6 && (i === 0 || i === 6 || j === 0 || j === 6 || (i >= 2 && i <= 4 && j >= 2 && j <= 4))); };
  finder(0, 0); finder(0, N - 7); finder(N - 7, 0);
  const al = ALIGN[ver] || [];
  for (const r of al) for (const c of al) { if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (c === 6 && r === al[al.length - 1])) continue; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) set(r + i, c + j, Math.max(Math.abs(i), Math.abs(j)) !== 1); }
  for (let i = 8; i < N - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  set(N - 8, 8, true);
  for (let i = 0; i < 9; i++) { if (!F[8][i]) set(8, i, false); if (!F[i][8]) set(i, 8, false); }
  for (let i = 0; i < 8; i++) { if (!F[8][N - 1 - i]) set(8, N - 1 - i, false); if (!F[N - 1 - i][8]) set(N - 1 - i, 8, false); }
  if (ver >= 7) { const vb = verBits(ver); for (let i = 0; i < 18; i++) { const v = !!(vb >> i & 1), a = Math.floor(i / 3), b = N - 11 + (i % 3); set(a, b, v); set(b, a, v); } }
  const reserved = F.map(r => r.slice());
  const place = mask => {
    const G = M.map(r => r.slice()); let k = 0, up = true;
    for (let c = N - 1; c > 0; c -= 2) { if (c === 6) c--; for (let t = 0; t < N; t++) { const r = up ? N - 1 - t : t; for (const cc of [c, c - 1]) { if (reserved[r][cc]) continue; let v = !!dbits[k++]; const m = [(r + cc) % 2 === 0, r % 2 === 0, cc % 3 === 0, (r + cc) % 3 === 0, (Math.floor(r / 2) + Math.floor(cc / 3)) % 2 === 0, (r * cc) % 2 + (r * cc) % 3 === 0, ((r * cc) % 2 + (r * cc) % 3) % 2 === 0, ((r + cc) % 2 + (r * cc) % 3) % 2 === 0][mask]; G[r][cc] = v !== m; } } up = !up; }
    return G;
  };
  const setFormat = (G, mask) => {
    const fb = fmtBits(mask), bit = i => !!(fb >> i & 1);
    for (let i = 0; i <= 5; i++) G[i][8] = bit(i); G[7][8] = bit(6); G[8][8] = bit(7); G[8][7] = bit(8);
    for (let i = 9; i < 15; i++) G[8][14 - i] = bit(i);
    for (let i = 0; i < 8; i++) G[8][N - 1 - i] = bit(i);
    for (let i = 8; i < 15; i++) G[N - 15 + i][8] = bit(i);
    G[N - 8][8] = true;
  };
  const penalty = G => {
    let p = 0;
    for (const get of [(a, b) => G[a][b], (a, b) => G[b][a]]) for (let a = 0; a < N; a++) { let run = 1; for (let b = 1; b < N; b++) { if (get(a, b) === get(a, b - 1)) { run++; if (b === N - 1 && run >= 5) p += run - 2; } else { if (run >= 5) p += run - 2; run = 1; } } }
    for (let r = 0; r < N - 1; r++) for (let c = 0; c < N - 1; c++) if (G[r][c] === G[r][c + 1] && G[r][c] === G[r + 1][c] && G[r][c] === G[r + 1][c + 1]) p += 3;
    const pat = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], rev = [...pat].reverse();
    for (const get of [(a, b) => G[a][b], (a, b) => G[b][a]]) for (let a = 0; a < N; a++) for (let b = 0; b + 11 <= N; b++) {
      const seg = Array.from({ length: 11 }, (_, i) => +get(a, b + i));
      if (seg.every((v, i) => v === pat[i])) p += 40;
      if (seg.every((v, i) => v === rev[i])) p += 40;
    }
    let dark = 0; for (const r of G) for (const v of r) if (v) dark++;
    p += Math.floor(Math.abs(dark * 100 / (N * N) - 50) / 5) * 10;
    return p;
  };
  let best = null, bp = Infinity;
  for (let m = 0; m < 8; m++) { if (forced !== undefined && m !== forced) continue; const G = place(m); setFormat(G, m); const p = penalty(G); if (p < bp) { bp = p; best = G; } }
  return best;
}

export function qrSvg(text, { scale = 6, margin = 4 } = {}) {
  const G = qrMatrix(text), n = G.length, size = (n + margin * 2) * scale;
  let d = '';
  G.forEach((row, r) => row.forEach((v, c) => { if (v) d += `M${(c + margin) * scale} ${(r + margin) * scale}h${scale}v${scale}h-${scale}z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
