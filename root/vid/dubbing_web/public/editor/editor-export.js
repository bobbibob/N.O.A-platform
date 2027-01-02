// Видеоредактор: экспорт в MP4 прямо в браузере (WebCodecs через Mediabunny). Сервер не участвует.
import * as MB from './mediabunny.min.mjs';
import { layout, totalDuration, activeVideo, srcTime, drawFrame, videoGain, audioGain, clipDur, outSize } from './editor-render.js';

const RATE = 48000;
const CHUNK = 10; // секунд за проход: кадры и звук пишутся вперемешку, звук сводится кусками — меньше памяти

export async function encodableHeights(aspect) {
  const res = [];
  for (const h of [720, 1080, 2160]) {
    const [w, hh] = outSize(aspect, h);
    if (await MB.getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: w, height: hh })) res.push(h);
  }
  return res;
}

export function openInput(src) {
  const source = src.file ? new MB.BlobSource(src.file) : new MB.UrlSource(src.url);
  return new MB.Input({ source, formats: MB.ALL_FORMATS });
}

// Сведения об источнике для добавления в проект.
export async function probe(src) {
  const input = openInput(src);
  try {
    const v = await input.getPrimaryVideoTrack();
    const a = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration();
    return {
      duration,
      hasVideo: !!v && await v.canDecode(),
      hasAudio: !!a && await a.canDecode(),
      width: v ? v.displayWidth : 0,
      height: v ? v.displayHeight : 0,
    };
  } finally { input.dispose?.(); }
}

// Миниатюры для таймлайна: [{ t, canvas }] по моментам times (с), высота h пикселей.
export async function* thumbnails(src, times, h) {
  const input = openInput(src);
  try {
    const v = await input.getPrimaryVideoTrack();
    if (!v || !(await v.canDecode())) return;
    const w = Math.max(2, Math.round(h * v.displayWidth / v.displayHeight));
    const sink = new MB.CanvasSink(v, { width: w, height: h, fit: 'fill' });
    let i = 0;
    for await (const c of sink.canvasesAtTimestamps(times)) { if (c) yield { t: times[i], canvas: c.canvas }; i++; }
  } finally { input.dispose?.(); }
}

// Примерный размер MP4 (МБ). Замер на стенде: 7 с 720p и 1080p ≈ 6,2 Мбит/с вместе со звуком.
export function estimateMb(seconds, height) {
  const mbps = height >= 2160 ? 20 : height >= 1080 ? 7 : 6;
  return Math.round(seconds * (mbps + 0.16) / 8);
}

function curve(fn, a, b) {
  const n = Math.max(2, Math.ceil((b - a) * 50) + 1);
  const arr = new Float32Array(n);
  for (let i = 0; i < n; i++) arr[i] = fn(a + (b - a) * i / (n - 1));
  return arr;
}

export async function exportProject(p, { height, onProgress, signal }) {
  const lay = layout(p);
  const total = totalDuration(p, lay);
  if (!(total > 0)) throw new Error('Пустой проект');
  const [W, H] = outSize(p.aspect, height);
  const fps = p.fps || 30;
  const vcodec = await MB.getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H });
  if (!vcodec) throw new Error(`Браузер не умеет кодировать видео ${W}×${H}`);

  // Звуковые элементы: звук видео-клипов + дорожки озвучки/музыки.
  const sounds = [];
  for (const L of lay) {
    const s = p.sources[L.clip.src];
    if (s?.hasAudio && (L.clip.volume ?? 1) > 0) sounds.push({ src: s, start: L.start, end: L.end, in: L.clip.in, speed: L.clip.speed || 1, gain: (t) => videoGain(p, L, t) });
  }
  for (const a of p.audio) {
    const s = p.sources[a.src];
    if (s?.hasAudio && (a.volume ?? 1) > 0) sounds.push({ src: s, start: a.start, end: a.start + clipDur(a), in: a.in, speed: a.speed || 1, gain: (t) => audioGain(p, a, t) });
  }
  const acodec = sounds.length ? await MB.getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: RATE }) : null;

  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false });
  const vsrc = new MB.CanvasSource(canvas, { codec: vcodec, bitrate: MB.QUALITY_HIGH, keyFrameInterval: 2 });
  output.addVideoTrack(vsrc, { frameRate: fps });
  let asrc = null;
  if (acodec) { asrc = new MB.AudioBufferSource({ codec: acodec, bitrate: MB.QUALITY_HIGH }); output.addAudioTrack(asrc); }

  const inputs = new Map();
  const input = (s) => { if (!inputs.has(s.id)) inputs.set(s.id, openInput(s)); return inputs.get(s.id); };
  const frames = new Map(); // клип → { it, cur: VideoSample } — кадр рисуется прямо из декодера, без копии в canvas
  const totalFrames = Math.ceil(total * fps);
  let aborted = false;
  const check = () => { if (signal?.aborted) { aborted = true; throw new DOMException('Отменено', 'AbortError'); } };

  async function clipFrames(L) {
    let st = frames.get(L);
    if (!st) {
      const track = await input(p.sources[L.clip.src]).getPrimaryVideoTrack();
      if (!track) { frames.set(L, (st = { it: null })); return st; }
      const sink = new MB.VideoSampleSink(track);
      const first = Math.ceil(L.start * fps - 1e-6); const last = Math.ceil(L.end * fps - 1e-6) - 1;
      const times = function* () { for (let k = first; k <= last; k++) yield srcTime(L, k / fps); };
      st = { it: sink.samplesAtTimestamps(times()), cur: null };
      frames.set(L, st);
    }
    return st;
  }

  async function renderAudio(a, b) {
    const len = Math.round((b - a) * RATE);
    if (len <= 0) return;
    const oc = new OfflineAudioContext(2, len, RATE);
    for (const s of sounds) {
      if (s.end <= a || s.start >= b) continue;
      const t0 = Math.max(a, s.start); const t1 = Math.min(b, s.end);
      const g = oc.createGain();
      g.gain.setValueCurveAtTime(curve(s.gain, t0, t1), t0 - a, Math.max(1e-3, t1 - t0));
      g.connect(oc.destination);
      const track = await input(s.src).getPrimaryAudioTrack();
      if (!track) continue;
      const from = s.in + (t0 - s.start) * s.speed; const to = s.in + (t1 - s.start) * s.speed;
      for await (const wb of new MB.AudioBufferSink(track).buffers(Math.max(0, from - 0.05), to)) {
        const when = s.start + (wb.timestamp - s.in) / s.speed - a; // момент в куске
        const node = oc.createBufferSource();
        node.buffer = wb.buffer; node.playbackRate.value = s.speed; node.connect(g);
        const lo = Math.max(when, t0 - a); const hi = Math.min(when + wb.duration / s.speed, t1 - a);
        if (hi <= lo) continue;
        node.start(lo, (lo - when) * s.speed, (hi - lo) * s.speed);
      }
    }
    const buf = await oc.startRendering();
    await asrc.add(buf);
  }

  try {
    await output.start();
    for (let a = 0, k = 0; a < total; a += CHUNK) {
      const b = Math.min(total, a + CHUNK);
      const kEnd = Math.min(totalFrames, Math.ceil(b * fps - 1e-6));
      for (; k < kEnd; k++) {
        check();
        const t = k / fps;
        const act = activeVideo(lay, t);
        for (const L of act) {
          const st = await clipFrames(L);
          if (st.it) { const r = await st.it.next(); if (!r.done && r.value && r.value !== st.cur) { st.cur?.close(); st.cur = r.value; } }
        }
        for (const [L, st] of frames) if (t >= L.end && st.it) { await st.it.return?.(); st.it = null; st.cur?.close(); st.cur = null; }
        drawFrame(ctx, W, H, p, lay, t, (L) => { const smp = frames.get(L)?.cur; return smp ? { img: smp.toCanvasImageSource(), w: smp.displayWidth, h: smp.displayHeight } : null; });
        await vsrc.add(t, 1 / fps);
        if (k % 5 === 0) onProgress?.(k / totalFrames);
      }
      if (asrc) { check(); await renderAudio(a, b); }
    }
    await output.finalize();
    onProgress?.(1);
    return { blob: new Blob([output.target.buffer], { type: 'video/mp4' }), width: W, height: H, vcodec, acodec };
  } catch (e) {
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
    throw aborted ? new DOMException('Отменено', 'AbortError') : e;
  } finally {
    for (const st of frames.values()) { await st.it?.return?.().catch(() => {}); st.cur?.close(); }
    for (const i of inputs.values()) i.dispose?.();
  }
}
