// Видеоредактор: модель проекта, раскладка по таймлайну и отрисовка кадра — общие для предпросмотра и экспорта.

export const ASPECTS = { '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1] };
export const TRACKS = ['voice', 'music'];

export function newProject() {
  return { aspect: '9:16', fps: 30, sources: {}, video: [], audio: [], texts: [], trackVol: { video: 1, voice: 1, music: 1 } };
}

let seq = 0;
export const uid = (p) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function outSize(aspect, height) {
  const [a, b] = ASPECTS[aspect] || ASPECTS['9:16'];
  // height — «короткая сторона» пресета: 720p/1080p/2160p; размеры чётные для H.264.
  const short = height;
  const w = a <= b ? short : Math.round(short * a / b);
  const h = a <= b ? Math.round(short * b / a) : short;
  return [w & ~1, h & ~1];
}

export const clipDur = (c) => Math.max(0, (c.out - c.in) / (c.speed || 1));

// Видео-клипы идут подряд; xfade клипа — наложение на предыдущий (перекрёстный переход).
export function layout(p) {
  const res = [];
  let t = 0;
  p.video.forEach((c, i) => {
    const dur = clipDur(c);
    const prev = res[i - 1];
    const xf = prev ? Math.max(0, Math.min(c.xfade || 0, dur / 2, prev.dur / 2)) : 0;
    const start = Math.max(0, t - xf);
    const L = { clip: c, i, start, end: start + dur, dur, xf, xfOut: 0 };
    if (prev) prev.xfOut = xf;
    res.push(L);
    t = L.end;
  });
  return res;
}

export function totalDuration(p, lay = layout(p)) {
  let d = lay.length ? lay[lay.length - 1].end : 0;
  for (const a of p.audio) d = Math.max(d, a.start + clipDur(a));
  for (const x of p.texts) d = Math.max(d, x.end);
  return d;
}

export const srcTime = (L, t) => Math.min(L.clip.out - 1e-3, Math.max(L.clip.in, L.clip.in + (t - L.start) * (L.clip.speed || 1)));

function ramp(t, start, end, fin, fout) {
  let g = 1;
  if (fin > 0) g = Math.min(g, (t - start) / fin);
  if (fout > 0) g = Math.min(g, (end - t) / fout);
  return Math.max(0, Math.min(1, g));
}

// Непрозрачность видео-клипа в момент t: затемнение (fadeIn/fadeOut) и вход перехода.
export function videoAlpha(L, t) {
  const c = L.clip;
  let a = ramp(t, L.start, L.end, c.fadeIn || 0, c.fadeOut || 0);
  if (L.xf > 0 && t < L.start + L.xf) a *= (t - L.start) / L.xf;
  return Math.max(0, Math.min(1, a));
}

// Громкость (множитель) звука видео-клипа в момент t: громкость клипа и дорожки, фейды, переходы.
export function videoGain(p, L, t) {
  const c = L.clip;
  let g = (c.volume ?? 1) * (p.trackVol.video ?? 1) * ramp(t, L.start, L.end, c.fadeIn || 0, c.fadeOut || 0);
  if (L.xf > 0 && t < L.start + L.xf) g *= (t - L.start) / L.xf;
  if (L.xfOut > 0 && t > L.end - L.xfOut) g *= (L.end - t) / L.xfOut;
  return Math.max(0, g);
}

export function audioGain(p, a, t) {
  const end = a.start + clipDur(a);
  return Math.max(0, (a.volume ?? 1) * (p.trackVol[a.track] ?? 1) * ramp(t, a.start, end, a.fadeIn || 0, a.fadeOut || 0));
}

export const activeVideo = (lay, t) => lay.filter((L) => t >= L.start && t < L.end);

export function drawFit(ctx, img, iw, ih, W, H, c) {
  if (!iw || !ih) return;
  const s = (c.fit === 'contain' ? Math.min(W / iw, H / ih) : Math.max(W / iw, H / ih)) * (c.zoom || 1);
  const dw = iw * s; const dh = ih * s;
  ctx.drawImage(img, (W - dw) / 2 + (c.ox || 0) * W, (H - dh) / 2 + (c.oy || 0) * H, dw, dh);
}

function wrap(ctx, text, maxW) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/)) {
      const test = line ? `${line} ${w}` : w;
      if (line && ctx.measureText(test).width > maxW) { lines.push(line); line = w; } else line = test;
    }
    lines.push(line);
  }
  return lines;
}

export function drawText(ctx, W, H, x) {
  if (!x.text) return;
  const fs = Math.max(8, Math.round((x.size || 0.05) * Math.min(W, H)));
  ctx.save();
  ctx.font = `700 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const lines = wrap(ctx, x.text, W * 0.88);
  const lh = fs * 1.25; const bh = lines.length * lh;
  const cy = x.pos === 'top' ? H * 0.1 + bh / 2 : x.pos === 'center' ? H / 2 : H * 0.88 - bh / 2;
  lines.forEach((ln, i) => {
    const y = cy - bh / 2 + lh * (i + 0.5);
    if (x.box) {
      const w = ctx.measureText(ln).width + fs * 0.6;
      ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(W / 2 - w / 2, y - lh / 2, w, lh);
    } else {
      ctx.lineWidth = Math.max(2, fs * 0.12); ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineJoin = 'round'; ctx.strokeText(ln, W / 2, y);
    }
    ctx.fillStyle = x.color || '#fff'; ctx.fillText(ln, W / 2, y);
  });
  ctx.restore();
}

// getImage(L) → { img, w, h } | null — источник кадра для активного клипа (video-элемент или canvas декодера).
export function drawFrame(ctx, W, H, p, lay, t, getImage) {
  ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  for (const L of activeVideo(lay, t)) {
    const im = getImage(L);
    if (!im) continue;
    ctx.globalAlpha = videoAlpha(L, t);
    drawFit(ctx, im.img, im.w, im.h, W, H, L.clip);
  }
  ctx.globalAlpha = 1;
  for (const x of p.texts) if (t >= x.start && t < x.end) drawText(ctx, W, H, x);
}

// SRT → [{start,end,text}]
export function parseSrt(src) {
  const ts = (s) => { const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000 : NaN; };
  const out = [];
  for (const block of String(src).replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.trim().split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = ts(a); const end = ts(b);
    const text = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) out.push({ start, end, text });
  }
  return out;
}

export const fmt = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
