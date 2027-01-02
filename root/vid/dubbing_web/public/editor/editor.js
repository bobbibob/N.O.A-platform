// Видеоредактор: интерфейс, таймлайн и предпросмотр. Всё считается в браузере; сервер только отдаёт файлы ready/ на чтение.
import { newProject, uid, outSize, layout, totalDuration, activeVideo, srcTime, drawFrame, videoGain, audioGain, clipDur, parseSrt, fmt } from './editor-render.js';
import { probe, exportProject, encodableHeights, thumbnails, estimateMb } from './editor-export.js';

const $ = (id) => document.getElementById(id);
const MOBILE = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
const PREVIEW_SHORT = 540;

let P = newProject();
let lay = layout(P);
let total = 0;
let T = 0; // курсор, с
let playing = false; let playT0 = 0; let playPerf = 0;
let sel = null; // { kind: 'video'|'audio'|'text', id }
let pps = 40; // пикселей на секунду
const history = [];
const els = new Map(); // id клипа/аудио → media-элемент предпросмотра

const canvas = $('preview');
const ctx = canvas.getContext('2d', { alpha: false });

// ---------- общее ----------
function toast(msg, ms = 3500) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, ms);
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, d = 0) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : d; };

function snapshot() { return JSON.stringify({ aspect: P.aspect, video: P.video, audio: P.audio, texts: P.texts, trackVol: P.trackVol }); }
function commit() { history.push(snapshot()); if (history.length > 100) history.shift(); $('undo').disabled = false; }
function undo() {
  const s = history.pop(); if (!s) return;
  Object.assign(P, JSON.parse(s)); $('undo').disabled = !history.length;
  if (sel && !findSel()) sel = null;
  changed();
}

function findSel() {
  if (!sel) return null;
  const list = sel.kind === 'video' ? P.video : sel.kind === 'audio' ? P.audio : P.texts;
  return list.find((x) => x.id === sel.id) || null;
}

function changed() {
  lay = layout(P); total = totalDuration(P, lay);
  T = clamp(T, 0, total);
  for (const [id, el] of els) if (![...P.video, ...P.audio].some((x) => x.id === id)) { el.pause(); el.removeAttribute('src'); el.load(); els.delete(id); }
  resizePreview(); renderTimeline(); renderInspector(); syncMix();
  $('empty').hidden = P.video.length > 0 || P.texts.length > 0;
  sync(true);
}

// ---------- источники ----------
async function addSource(src) {
  const info = await probe(src);
  Object.assign(src, info);
  P.sources[src.id] = src;
  return src;
}

function fileSource(file) { return { id: uid('s'), name: file.name, file, url: URL.createObjectURL(file) }; }
function serverSource(f) { return { id: uid('s'), name: f.name, server: { project: f.project, name: f.name }, url: `/api/editor/ready/file?project=${encodeURIComponent(f.project)}&name=${encodeURIComponent(f.name)}` }; }

async function addTo(kind, src) {
  try { await addSource(src); } catch (e) { toast(`Не удалось открыть «${src.name}»: ${e.message || e}`, 6000); return; }
  commit();
  if (kind === 'video') {
    if (!src.hasVideo) { history.pop(); toast(`В «${src.name}» нет видео, которое браузер умеет декодировать`, 6000); return; }
    const c = { id: uid('v'), src: src.id, in: 0, out: src.duration, speed: 1, volume: 1, fit: 'cover', zoom: 1, ox: 0, oy: 0, fadeIn: 0, fadeOut: 0, xfade: 0 };
    P.video.push(c); sel = { kind: 'video', id: c.id };
    queueThumbs(src);
  } else {
    if (!src.hasAudio) { history.pop(); toast(`В «${src.name}» нет звука, который браузер умеет декодировать`, 6000); return; }
    const a = { id: uid('a'), src: src.id, track: kind, start: kind === 'voice' ? T : 0, in: 0, out: src.duration, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 };
    P.audio.push(a); sel = { kind: 'audio', id: a.id };
  }
  changed();
  warnLong();
}

// Длинный проект на телефоне: готовый MP4 держится в памяти до скачивания.
const LONG_MOBILE = 10 * 60; let warnedLong = false;
function warnLong() {
  if (MOBILE && !warnedLong && total > LONG_MOBILE) { warnedLong = true; toast(`Проект длиннее ${LONG_MOBILE / 60} минут: на телефоне сборка может не уместиться в память. Лучше 720p или собирать частями.`, 8000); }
}

function bindFile(inputId, kind) {
  $(inputId).addEventListener('change', async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    for (const f of files) await addTo(kind, fileSource(f));
  });
}
bindFile('addVideo', 'video'); bindFile('addVoice', 'voice'); bindFile('addMusic', 'music');

$('addSrt').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const subs = parseSrt(await f.text());
  if (!subs.length) return toast('В файле нет субтитров SRT');
  commit();
  for (const s of subs) P.texts.push({ id: uid('t'), text: s.text, start: s.start, end: s.end, pos: 'bottom', size: 0.05, color: '#ffffff', box: true });
  toast(`Добавлено субтитров: ${subs.length}`); changed();
});

$('addText').addEventListener('click', () => {
  commit();
  const x = { id: uid('t'), text: 'Текст', start: T, end: T + 3, pos: 'center', size: 0.07, color: '#ffffff', box: false };
  P.texts.push(x); sel = { kind: 'text', id: x.id }; changed();
});

// С сервера: только чтение из dubbing_output/*/ready
$('fromServer').addEventListener('click', async () => {
  const dlg = $('serverDlg'); const list = $('serverList');
  list.textContent = 'Загрузка…'; dlg.showModal();
  try {
    const { files } = await (await fetch('/api/editor/ready', { cache: 'no-store' })).json();
    list.textContent = files.length ? '' : 'В ready/ пока нет файлов.';
    for (const f of files) {
      const row = document.createElement('div'); row.className = 've-item';
      const nm = document.createElement('div'); nm.className = 'nm';
      nm.innerHTML = `<div></div><div class="muted"></div>`;
      nm.children[0].textContent = f.name; nm.children[1].textContent = `${f.project} · ${(f.size / 1048576).toFixed(1)} МБ`;
      const acts = document.createElement('div'); acts.className = 'acts';
      const isVideo = f.type.startsWith('video/');
      for (const [kind, label] of [...(isVideo ? [['video', 'В видео']] : []), ['voice', 'В озвучку'], ['music', 'В музыку']]) {
        const b = document.createElement('button'); b.textContent = label;
        b.onclick = async () => { dlg.close(); toast('Открываю…'); await addTo(kind, serverSource(f)); };
        acts.append(b);
      }
      if (f.name.toLowerCase().endsWith('.srt')) {
        acts.textContent = '';
        const b = document.createElement('button'); b.textContent = 'Субтитры';
        b.onclick = async () => { dlg.close(); const subs = parseSrt(await (await fetch(serverSource(f).url)).text()); commit(); for (const s of subs) P.texts.push({ id: uid('t'), text: s.text, start: s.start, end: s.end, pos: 'bottom', size: 0.05, color: '#ffffff', box: true }); changed(); };
        acts.append(b);
      }
      row.append(nm, acts); list.append(row);
    }
  } catch (e) { list.textContent = `Ошибка: ${e.message || e}`; }
});
$('serverClose').addEventListener('click', () => $('serverDlg').close());

// ---------- миниатюры на таймлайне ----------
const THUMB_H = 38;
const thumbs = new Map(); // id источника → { step, imgs: Map(индекс → canvas) }
const thumbQueue = [];
let thumbBusy = false;

function queueThumbs(src) {
  if (!src.hasVideo || thumbs.has(src.id)) return;
  const step = Math.max(0.5, src.duration / 80);
  thumbs.set(src.id, { step, imgs: new Map() });
  thumbQueue.push(src); pumpThumbs();
}

async function pumpThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  try {
    while (thumbQueue.length) {
      const src = thumbQueue.shift(); const th = thumbs.get(src.id);
      const n = Math.floor(src.duration / th.step);
      const times = Array.from({ length: n + 1 }, (_, k) => Math.min(k * th.step, Math.max(0, src.duration - 0.05)));
      let got = 0;
      try {
        for await (const { t, canvas: c } of thumbnails(src, times, THUMB_H * 2)) {
          th.imgs.set(Math.round(t / th.step), c);
          if (++got % 4 === 0 || got === times.length) redrawThumbs(src.id);
          if (!P.sources[src.id]) break;
        }
      } catch (e) { console.warn('миниатюры', src.name, e); }
      redrawThumbs(src.id);
    }
  } finally { thumbBusy = false; }
}

function drawThumbs(cv) {
  const clip = cv._clip; const src = P.sources[clip.src]; const th = thumbs.get(clip.src);
  if (!src || !th || !th.imgs.size) return;
  const w = Math.min(8000, Math.max(16, Math.round(clipDur(clip) * pps)));
  const dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = Math.round(w * dpr); cv.height = THUMB_H * dpr;
  const c = cv.getContext('2d');
  const tw = THUMB_H * (src.width && src.height ? src.width / src.height : 16 / 9);
  for (let x = 0; x < w; x += tw) {
    const t = clip.in + ((x + tw / 2) / pps) * (clip.speed || 1);
    let k = Math.round(t / th.step); let img = th.imgs.get(k);
    for (let d = 1; !img && d < 200; d++) img = th.imgs.get(k - d) || th.imgs.get(k + d);
    if (img) c.drawImage(img, x * dpr, 0, tw * dpr, THUMB_H * dpr);
  }
}

function redrawThumbs(srcId) {
  for (const cv of document.querySelectorAll('canvas.ve-thumbs')) if (cv._clip.src === srcId) drawThumbs(cv);
}

// ---------- предпросмотр ----------
function resizePreview() {
  const [w, h] = outSize(P.aspect, PREVIEW_SHORT);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

function mediaFor(item, kind) {
  let el = els.get(item.id);
  const src = P.sources[item.src];
  if (!el) {
    el = document.createElement(kind === 'video' ? 'video' : 'audio');
    el.preload = 'auto'; el.playsInline = true; el.crossOrigin = 'anonymous'; el.src = src.url;
    els.set(item.id, el);
  }
  return el;
}

function syncEl(el, want, rate, vol, active) {
  if (!active) { if (!el.paused) el.pause(); return; }
  el.volume = clamp(vol, 0, 1);
  el.playbackRate = rate;
  if (playing) {
    if (el.paused) { el.currentTime = want; el.play().catch(() => {}); } else if (Math.abs(el.currentTime - want) > 0.3) el.currentTime = want;
  } else {
    if (!el.paused) el.pause();
    if (Math.abs(el.currentTime - want) > 0.04 && !el.seeking) el.currentTime = want;
  }
}

function sync(force) {
  for (const L of lay) {
    const el = mediaFor(L.clip, 'video');
    const act = T >= L.start - (force ? 0 : 0.5) && T < L.end;
    const on = T >= L.start && T < L.end;
    syncEl(el, on ? srcTime(L, T) : L.clip.in, L.clip.speed || 1, videoGain(P, L, T), act || on);
  }
  for (const a of P.audio) {
    const el = mediaFor(a, 'audio');
    const end = a.start + clipDur(a);
    const on = T >= a.start && T < end;
    syncEl(el, on ? a.in + (T - a.start) * (a.speed || 1) : a.in, a.speed || 1, audioGain(P, a, T), on);
  }
}

function draw() {
  drawFrame(ctx, canvas.width, canvas.height, P, lay, T, (L) => {
    const el = els.get(L.clip.id);
    return el && el.readyState >= 2 ? { img: el, w: el.videoWidth, h: el.videoHeight } : null;
  });
  $('time').textContent = `${fmt(T)} / ${fmt(total)}`;
  $('playhead').style.left = `${8 + T * pps}px`;
}

function loop() {
  if (playing) {
    T = playT0 + (performance.now() - playPerf) / 1000;
    if (T >= total) { T = total; setPlaying(false); }
    sync(false);
    const tl = $('tl'); const x = 8 + T * pps;
    if (x > tl.scrollLeft + tl.clientWidth - 40) tl.scrollLeft = x - 40;
  }
  draw();
  requestAnimationFrame(loop);
}

function setPlaying(on) {
  if (on && !(total > 0)) return;
  if (on && T >= total - 0.05) T = 0;
  playing = on; playT0 = T; playPerf = performance.now();
  $('play').textContent = on ? '⏸' : '▶';
  sync(true);
}
function seek(t) { T = clamp(t, 0, total); if (playing) { playT0 = T; playPerf = performance.now(); } sync(true); }

$('play').addEventListener('click', () => setPlaying(!playing));

// ---------- таймлайн ----------
function rowOf(item, kind) { return kind === 'video' ? 'video' : kind === 'audio' ? item.track : 'text'; }

function clipEl(kind, item, start, dur, label, xf) {
  const d = document.createElement('div');
  d.className = 've-clip' + (sel?.id === item.id ? ' sel' : '');
  d.dataset.kind = kind === 'audio' ? item.track : kind;
  d.style.left = `${start * pps}px`; d.style.width = `${Math.max(16, dur * pps)}px`;
  const lb = document.createElement('span'); lb.className = 'lb'; lb.textContent = label; d.append(lb);
  if (kind === 'video') { const cv = document.createElement('canvas'); cv.className = 've-thumbs'; cv._clip = item; d.prepend(cv); drawThumbs(cv); }
  if (xf) { const x = document.createElement('div'); x.className = 'xf'; x.style.width = `${xf * pps}px`; d.prepend(x); }
  const hl = document.createElement('div'); hl.className = 'h l';
  const hr = document.createElement('div'); hr.className = 'h r';
  d.append(hl, hr);
  d.addEventListener('pointerdown', (e) => startDrag(e, kind, item, e.target === hl ? 'l' : e.target === hr ? 'r' : 'm'));
  return d;
}

function renderTimeline() {
  const width = Math.max(total + 10, 30) * pps;
  $('tlInner').style.width = `${width + 16}px`;
  const ruler = $('ruler'); ruler.textContent = '';
  const step = pps >= 80 ? 1 : pps >= 30 ? 2 : pps >= 12 ? 5 : pps >= 5 ? 10 : 30;
  for (let s = 0; s * pps < width; s += step) {
    const i = document.createElement('i'); i.style.left = `${s * pps}px`;
    const sp = document.createElement('span'); sp.style.left = `${s * pps}px`; sp.textContent = fmt(s).replace(/\.0$/, '');
    ruler.append(i, sp);
  }
  for (const row of document.querySelectorAll('.ve-row')) row.querySelectorAll('.ve-clip').forEach((n) => n.remove());
  const rows = Object.fromEntries([...document.querySelectorAll('.ve-row')].map((r) => [r.dataset.row, r]));
  for (const L of lay) rows.video.append(clipEl('video', L.clip, L.start, L.dur, P.sources[L.clip.src]?.name || 'видео', L.xf));
  for (const a of P.audio) rows[a.track].append(clipEl('audio', a, a.start, clipDur(a), P.sources[a.src]?.name || 'звук'));
  for (const x of P.texts) rows.text.append(clipEl('text', x, x.start, x.end - x.start, x.text.split('\n')[0]));
  draw();
}

function startDrag(e, kind, item, part) {
  e.preventDefault(); e.stopPropagation();
  const was = sel?.id === item.id;
  sel = { kind, id: item.id };
  if (!was) { renderTimeline(); renderInspector(); }
  const x0 = e.clientX; const orig = { ...item };
  const src = item.src ? P.sources[item.src] : null;
  let moved = false;
  const node = e.currentTarget; node.setPointerCapture?.(e.pointerId);
  const onMove = (ev) => {
    const dt = (ev.clientX - x0) / pps;
    if (!moved && Math.abs(ev.clientX - x0) < 4) return;
    if (!moved) { commit(); moved = true; }
    const sp = item.speed || 1;
    if (kind === 'text') {
      if (part === 'l') item.start = clamp(orig.start + dt, 0, orig.end - 0.2);
      else if (part === 'r') item.end = Math.max(orig.start + 0.2, orig.end + dt);
      else { const len = orig.end - orig.start; item.start = Math.max(0, orig.start + dt); item.end = item.start + len; }
    } else if (part === 'l') {
      const ni = clamp(orig.in + dt * sp, 0, orig.out - 0.1);
      if (kind === 'audio') item.start = Math.max(0, orig.start + (ni - orig.in) / sp);
      item.in = ni;
    } else if (part === 'r') {
      item.out = clamp(orig.out + dt * sp, orig.in + 0.1, src?.duration ?? orig.out);
    } else if (kind === 'audio') {
      item.start = Math.max(0, orig.start + dt);
    } else if (kind === 'video') {
      // перетаскивание видео-клипа: смена порядка по центру
      const L = lay.find((l) => l.clip.id === item.id);
      const center = (L.start + L.end) / 2 + dt;
      const others = P.video.filter((c) => c.id !== item.id);
      let idx = 0; let t = 0;
      for (const c of others) { const d = clipDur(c); if (center > t + d / 2) idx++; t += d; }
      const cur = P.video.indexOf(item);
      if (idx !== cur) { P.video.splice(cur, 1); P.video.splice(idx, 0, item); }
      return; // порядок применяется на отпускании
    }
    lay = layout(P); total = totalDuration(P, lay); renderTimeline();
  };
  const onUp = () => {
    node.removeEventListener('pointermove', onMove); node.removeEventListener('pointerup', onUp); node.removeEventListener('pointercancel', onUp);
    if (moved) changed(); else renderInspector();
  };
  node.addEventListener('pointermove', onMove); node.addEventListener('pointerup', onUp); node.addEventListener('pointercancel', onUp);
}

// Курсор: тап/перетаскивание по линейке
$('ruler').addEventListener('pointerdown', (e) => {
  const r = $('ruler'); r.setPointerCapture(e.pointerId);
  const at = (ev) => seek((ev.clientX - r.getBoundingClientRect().left) / pps);
  at(e);
  const mv = (ev) => at(ev);
  const up = () => { r.removeEventListener('pointermove', mv); r.removeEventListener('pointerup', up); };
  r.addEventListener('pointermove', mv); r.addEventListener('pointerup', up);
});
for (const row of document.querySelectorAll('.ve-row')) row.addEventListener('click', (e) => {
  if (e.target !== row) return;
  seek((e.clientX - $('ruler').getBoundingClientRect().left) / pps);
  if (sel) { sel = null; renderTimeline(); renderInspector(); }
});

function zoom(f) {
  const tl = $('tl'); const center = (tl.scrollLeft + tl.clientWidth / 2) / pps;
  pps = clamp(pps * f, 2, 400); renderTimeline();
  tl.scrollLeft = center * pps - tl.clientWidth / 2;
}
$('zoomIn').addEventListener('click', () => zoom(1.5));
$('zoomOut').addEventListener('click', () => zoom(1 / 1.5));

// ---------- правка ----------
function split() {
  const item = findSel();
  if (sel?.kind === 'video' || !item) {
    const L = (item && lay.find((l) => l.clip.id === item.id && T > l.start + 0.05 && T < l.end - 0.05)) || activeVideo(lay, T).filter((l) => T > l.start + 0.05 && T < l.end - 0.05).pop();
    if (!L) return toast('Поставьте курсор внутрь клипа');
    commit();
    const s = srcTime(L, T);
    const b = { ...L.clip, id: uid('v'), in: s, xfade: 0, fadeIn: 0 };
    L.clip.out = s; L.clip.fadeOut = 0;
    P.video.splice(P.video.indexOf(L.clip) + 1, 0, b);
    sel = { kind: 'video', id: b.id };
  } else if (sel.kind === 'audio') {
    const end = item.start + clipDur(item);
    if (!(T > item.start + 0.05 && T < end - 0.05)) return toast('Поставьте курсор внутрь выбранного звука');
    commit();
    const s = item.in + (T - item.start) * (item.speed || 1);
    const b = { ...item, id: uid('a'), in: s, start: T, fadeIn: 0 };
    item.out = s; item.fadeOut = 0;
    P.audio.push(b); sel = { kind: 'audio', id: b.id };
  } else {
    if (!(T > item.start + 0.05 && T < item.end - 0.05)) return toast('Поставьте курсор внутрь выбранного текста');
    commit();
    const b = { ...item, id: uid('t'), start: T };
    item.end = T; P.texts.push(b); sel = { kind: 'text', id: b.id };
  }
  changed();
}
$('split').addEventListener('click', split);

function removeSel() {
  const item = findSel(); if (!item) return;
  commit();
  if (sel.kind === 'video') P.video.splice(P.video.indexOf(item), 1);
  else if (sel.kind === 'audio') P.audio.splice(P.audio.indexOf(item), 1);
  else P.texts.splice(P.texts.indexOf(item), 1);
  sel = null; changed();
}
$('del').addEventListener('click', removeSel);
$('undo').addEventListener('click', undo);
$('aspect').addEventListener('change', (e) => { commit(); P.aspect = e.target.value; changed(); });

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select, dialog')) return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing); }
  else if (e.key === 's' || e.key === 'S' || e.key === 'ы' || e.key === 'Ы') split();
  else if (e.key === 'Delete' || e.key === 'Backspace') removeSel();
  else if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'я')) { e.preventDefault(); undo(); }
  else if (e.key === 'ArrowLeft') seek(T - 1 / (P.fps || 30));
  else if (e.key === 'ArrowRight') seek(T + 1 / (P.fps || 30));
});

// ---------- инспектор ----------
function field(label, value, onInput, opts = {}) {
  const l = document.createElement('label'); if (opts.wide) l.className = 'wide';
  l.append(label);
  let inp;
  if (opts.options) {
    inp = document.createElement('select');
    for (const [v, t] of opts.options) { const o = document.createElement('option'); o.value = v; o.textContent = t; inp.append(o); }
    inp.value = value;
  } else if (opts.area) { inp = document.createElement('textarea'); inp.value = value; }
  else if (opts.checkbox) { inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = !!value; }
  else {
    inp = document.createElement('input');
    inp.type = opts.type || 'number'; inp.value = opts.type === 'color' || opts.type === 'text' ? value : String(Math.round(value * 1000) / 1000);
    if (opts.step) inp.step = opts.step; if (opts.min != null) inp.min = opts.min; if (opts.max != null) inp.max = opts.max;
    inp.inputMode = 'decimal';
  }
  let committed = false;
  const fire = () => {
    if (!committed) { commit(); committed = true; }
    onInput(opts.checkbox ? inp.checked : inp.value);
    lay = layout(P); total = totalDuration(P, lay); renderTimeline(); sync(true);
  };
  inp.addEventListener(opts.type === 'range' || opts.area || opts.type === 'text' || opts.type === 'color' ? 'input' : 'change', fire);
  inp.addEventListener('blur', () => { committed = false; });
  l.append(inp);
  return l;
}

function button(label, fn) { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; return b; }

function renderInspector() {
  const box = $('inspector'); box.textContent = '';
  const item = findSel(); if (!item) return;
  const h = document.createElement('h2');
  const src = item.src ? P.sources[item.src] : null;
  const dur = src?.duration ?? 0;
  if (sel.kind === 'video') {
    h.textContent = `Клип: ${src?.name || ''}`; box.append(h);
    box.append(
      field('Начало в файле, с', item.in, (v) => { item.in = clamp(num(v), 0, item.out - 0.1); }, { step: 0.1, min: 0 }),
      field('Конец в файле, с', item.out, (v) => { item.out = clamp(num(v), item.in + 0.1, dur); }, { step: 0.1, min: 0 }),
      field('Скорость', item.speed, (v) => { item.speed = clamp(num(v, 1), 0.25, 4); }, { options: [[0.25, '0.25×'], [0.5, '0.5×'], [0.75, '0.75×'], [1, '1×'], [1.25, '1.25×'], [1.5, '1.5×'], [2, '2×'], [3, '3×'], [4, '4×']] }),
      field('Громкость', item.volume, (v) => { item.volume = clamp(num(v, 1), 0, 2); }, { type: 'range', step: 0.05, min: 0, max: 2 }),
      field('Вписать', item.fit, (v) => { item.fit = v; }, { options: [['cover', 'Заполнить (кроп)'], ['contain', 'Целиком (поля)']] }),
      field('Масштаб', item.zoom, (v) => { item.zoom = clamp(num(v, 1), 0.2, 5); }, { type: 'range', step: 0.01, min: 0.5, max: 3 }),
      field('Сдвиг X', item.ox, (v) => { item.ox = clamp(num(v), -1, 1); }, { type: 'range', step: 0.01, min: -0.5, max: 0.5 }),
      field('Сдвиг Y', item.oy, (v) => { item.oy = clamp(num(v), -1, 1); }, { type: 'range', step: 0.01, min: -0.5, max: 0.5 }),
      field('Появление, с', item.fadeIn, (v) => { item.fadeIn = clamp(num(v), 0, 10); }, { step: 0.1, min: 0 }),
      field('Затухание, с', item.fadeOut, (v) => { item.fadeOut = clamp(num(v), 0, 10); }, { step: 0.1, min: 0 }),
      field('Переход из предыдущего, с', item.xfade, (v) => { item.xfade = clamp(num(v), 0, 5); }, { step: 0.1, min: 0, wide: true }),
    );
    const i = P.video.indexOf(item);
    const row = document.createElement('div'); row.className = 'row';
    row.append(
      button('◀ Раньше', () => { if (i > 0) { commit(); P.video.splice(i, 1); P.video.splice(i - 1, 0, item); changed(); } }),
      button('Позже ▶', () => { if (i < P.video.length - 1) { commit(); P.video.splice(i, 1); P.video.splice(i + 1, 0, item); changed(); } }),
      button('Курсор к началу', () => { const L = lay.find((l) => l.clip === item); if (L) seek(L.start); }),
    );
    box.append(row);
  } else if (sel.kind === 'audio') {
    h.textContent = `${item.track === 'voice' ? 'Озвучка' : 'Музыка'}: ${src?.name || ''}`; box.append(h);
    box.append(
      field('Старт на таймлайне, с', item.start, (v) => { item.start = Math.max(0, num(v)); }, { step: 0.1, min: 0 }),
      field('Дорожка', item.track, (v) => { item.track = v; }, { options: [['voice', 'Озвучка'], ['music', 'Музыка']] }),
      field('Начало в файле, с', item.in, (v) => { item.in = clamp(num(v), 0, item.out - 0.1); }, { step: 0.1, min: 0 }),
      field('Конец в файле, с', item.out, (v) => { item.out = clamp(num(v), item.in + 0.1, dur); }, { step: 0.1, min: 0 }),
      field('Громкость', item.volume, (v) => { item.volume = clamp(num(v, 1), 0, 2); }, { type: 'range', step: 0.05, min: 0, max: 2 }),
      field('Скорость', item.speed, (v) => { item.speed = clamp(num(v, 1), 0.25, 4); }, { options: [[0.5, '0.5×'], [0.75, '0.75×'], [1, '1×'], [1.25, '1.25×'], [1.5, '1.5×'], [2, '2×']] }),
      field('Появление, с', item.fadeIn, (v) => { item.fadeIn = clamp(num(v), 0, 20); }, { step: 0.1, min: 0 }),
      field('Затухание, с', item.fadeOut, (v) => { item.fadeOut = clamp(num(v), 0, 20); }, { step: 0.1, min: 0 }),
    );
    const row = document.createElement('div'); row.className = 'row';
    row.append(button('Начать с курсора', () => { commit(); item.start = T; changed(); }));
    box.append(row);
  } else {
    h.textContent = 'Текст'; box.append(h);
    box.append(
      field('Текст', item.text, (v) => { item.text = v; }, { area: true, wide: true }),
      field('Начало, с', item.start, (v) => { item.start = clamp(num(v), 0, item.end - 0.1); }, { step: 0.1, min: 0 }),
      field('Конец, с', item.end, (v) => { item.end = Math.max(item.start + 0.1, num(v)); }, { step: 0.1, min: 0 }),
      field('Место', item.pos, (v) => { item.pos = v; }, { options: [['top', 'Сверху'], ['center', 'По центру'], ['bottom', 'Снизу']] }),
      field('Размер', item.size, (v) => { item.size = clamp(num(v, 0.05), 0.02, 0.2); }, { type: 'range', step: 0.005, min: 0.02, max: 0.15 }),
      field('Цвет', item.color, (v) => { item.color = v; }, { type: 'color' }),
      field('Плашка', item.box, (v) => { item.box = v; }, { checkbox: true }),
    );
    const row = document.createElement('div'); row.className = 'row';
    row.append(button('Начать с курсора', () => { commit(); const len = item.end - item.start; item.start = T; item.end = T + len; changed(); }));
    box.append(row);
  }
}

function syncMix() { for (const r of document.querySelectorAll('[data-track]')) r.value = P.trackVol[r.dataset.track] ?? 1; }
for (const r of document.querySelectorAll('[data-track]')) {
  r.addEventListener('pointerdown', () => commit());
  r.addEventListener('input', () => { P.trackVol[r.dataset.track] = num(r.value, 1); sync(true); });
}

// ---------- экспорт ----------
let exportAbort = null;
$('exportBtn').addEventListener('click', async () => {
  if (!P.video.length && !P.texts.length) return toast('Сначала добавьте видео');
  setPlaying(false);
  const dlg = $('exportDlg'); const list = $('resList');
  $('expMsg').textContent = 'Проверяю, какие размеры умеет кодировать браузер…'; $('expLink').hidden = true; $('expProg').hidden = true; $('expStart').disabled = true;
  list.textContent = ''; dlg.showModal();
  if (typeof VideoEncoder === 'undefined') { $('expMsg').textContent = 'Этот браузер не поддерживает WebCodecs. Нужен Chrome/Edge 94+, Safari 17+ или свежий Firefox.'; return; }
  let hs = await encodableHeights(P.aspect).catch(() => []);
  if (MOBILE) hs = hs.filter((h) => h <= 1080); // 4K на телефоне не предлагаем
  if (!hs.length) { $('expMsg').textContent = 'Браузер не умеет кодировать видео нужного размера.'; return; }
  const def = hs.includes(1080) ? 1080 : hs[hs.length - 1];
  for (const h of hs) {
    const [w, hh] = outSize(P.aspect, h);
    const l = document.createElement('label');
    l.innerHTML = `<input type="radio" name="res" value="${h}"${h === def ? ' checked' : ''}> ${h === 2160 ? '4K' : `${h}p`} <span class="muted">${w}×${hh}, ≈${estimateMb(total, h)} МБ</span>`;
    list.append(l);
  }
  const mb = estimateMb(total, def); const limit = MOBILE ? 400 : 1500;
  $('expMsg').textContent = `Длительность ${fmt(total)}. Сборка идёт на этом устройстве — не закрывайте вкладку.` +
    (mb > limit || (MOBILE && total > LONG_MOBILE) ? ` ⚠ Длинный проект (≈${mb} МБ в ${def}p): файл собирается в памяти${MOBILE ? ' телефона' : ''} и может не поместиться. Надёжнее ${MOBILE ? '720p или ' : ''}собрать частями по 5–10 минут.` : '');
  $('expStart').disabled = false;
});

async function runExport(height, fallback) {
  const prog = $('expProg'); const msg = $('expMsg');
  prog.hidden = false; prog.value = 0; $('expStart').disabled = true; $('expLink').hidden = true;
  exportAbort = new AbortController();
  const t0 = performance.now();
  try {
    const r = await exportProject(P, { height, signal: exportAbort.signal, onProgress: (f) => { prog.value = f; const el = (performance.now() - t0) / 1000; msg.textContent = `Сборка ${height}p: ${Math.round(f * 100)}%${f > 0.02 ? `, осталось ~${fmt(el / f - el)}` : ''}`; } });
    const url = URL.createObjectURL(r.blob);
    const a = $('expLink'); const name = `montage-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${height}p.mp4`;
    a.href = url; a.download = name; a.hidden = false; a.textContent = `Скачать (${(r.blob.size / 1048576).toFixed(1)} МБ)`;
    msg.textContent = `Готово: ${r.width}×${r.height}, ${r.vcodec}${r.acodec ? ` + ${r.acodec}` : ''}, за ${fmt((performance.now() - t0) / 1000)}.${fallback ? ' Собрано в 720p: на 1080p не хватило памяти устройства.' : ''}`;
    a.click();
  } catch (e) {
    if (e?.name === 'AbortError') { msg.textContent = 'Сборка отменена.'; return; }
    if (MOBILE && height > 720 && !fallback) { msg.textContent = 'Не хватило ресурсов на 1080p — собираю 720p…'; return runExport(720, true); }
    msg.textContent = `Ошибка сборки: ${e?.message || e}`;
    console.error(e);
  } finally { exportAbort = null; $('expStart').disabled = false; }
}
$('expStart').addEventListener('click', () => {
  const h = Number(document.querySelector('input[name=res]:checked')?.value || 1080);
  runExport(h, false);
});
$('expClose').addEventListener('click', () => { exportAbort?.abort(); $('exportDlg').close(); });

window.addEventListener('beforeunload', (e) => { if (P.video.length || P.audio.length || P.texts.length) { e.preventDefault(); e.returnValue = ''; } });

changed();
requestAnimationFrame(loop);
