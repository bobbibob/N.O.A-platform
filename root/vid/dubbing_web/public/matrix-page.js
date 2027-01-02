// Page theme «Матрица» ⇄ «Светлая» (owner, 6 Oct 2026 — a TEST variant). «Матрица»: the whole main page is dark with
// the digital rain of the «Сеть агентов · Глаз» panel behind the content — one fixed canvas, dimmed, ≤ 20 fps, paused
// while the tab is hidden, a static frame for prefers-reduced-motion. «Светлая»: the page as before, the canvas stops.
// The choice is remembered (localStorage), default «Матрица». Loaded synchronously in <head>: no light flash.
(() => {
  const KEY = 'noa-page-theme', root = document.documentElement;
  const THEMES = ['matrix', 'lightmatrix', 'light'];   // the switch cycles through these
  const norm = value => THEMES.includes(value) ? value : 'matrix';
  const read = () => { try { return norm(localStorage.getItem(KEY)); } catch { return 'matrix'; } };
  // Внутри iframe модуля (баг №1/rollq №446): наследуем уже решённую хостом тему (geo/brazilpasport/matrix/...),
  // а не свой localStorage — иначе matrix-page.css[data-page-theme=matrix] (!important) красит geo/brazilpasport.
  // Только чтение атрибутов хоста, без localStorage.setItem — настройка пользователя не трогается.
  const hostRoot = () => { try { return window.parent && window.parent !== window ? window.parent.document.documentElement : null; } catch { return null; } };
  const fromHost = () => {
    const hd = hostRoot(); if (!hd) return false;
    root.dataset.pageTheme = hd.dataset.pageTheme || read();
    if (hd.dataset.theme) root.dataset.theme = hd.dataset.theme; else delete root.dataset.theme;
    return true;
  };
  if (!fromHost()) root.dataset.pageTheme = read();

  let canvas, ctx, plan, rain, running = false, last = 0, resizeTimer;
  window.__pageMatrixFrames = 0;   // diagnostics for tests: frames drawn
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const api = () => window.NoaAgentTree;   // the same rain generator as the eye panel (agents.js)
  // Rain colours; the appearance palette (drawers.js) recolours them via noaPageTheme.setColors.
  const DEFAULT_COLORS = { bg: '11, 18, 14', head: '142, 217, 171', tail: '60, 200, 110' };
  let colors = DEFAULT_COLORS;
  // «Светлая Матрица»: pale background, dark green rain; the appearance palette does not apply to it.
  const LIGHT_COLORS = { bg: '238, 245, 240', head: '31, 107, 69', tail: '31, 107, 69' };
  // The canvas belongs to the «matrix» theme variant (#99/#102): geo/brazilpasport show their own background instead.
  // No variant set at all (legacy pages without theme-select.js) defaults to «on», same as before this gate existed.
  const themeOn = () => root.dataset.theme !== 'geo' && root.dataset.theme !== 'brazilpasport';
  const rainOn = () => themeOn() && root.dataset.pageTheme !== 'lightmatrix';
  const palette = () => root.dataset.pageTheme === 'lightmatrix' ? LIGHT_COLORS : colors;

  // «Светлая Матрица»: instead of the green rain — a sun with soft rays and drifting clouds (owner, 20 Oct 2026).
  const sunny = () => root.dataset.pageTheme === 'light';
  let clouds = null, cloudsFor = '', skyTime = 0;
  const makeClouds = (width, height) => {
    let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;   // fixed seed: the same sky on every load
    const count = width < 640 ? 5 : 8;
    const list = Array.from({ length: count }, (_, i) => ({
      x: (i / count) * (width + 300) - 150 + rnd() * 60, y: height * (0.06 + rnd() * 0.5), k: 0.6 + rnd() * 0.9,
      v: 5 + rnd() * 11, a: 0.5 + rnd() * 0.3,
      puffs: [[0, 0, 34], [38, -14, 42], [82, -2, 36], [118, 6, 28], [26, 10, 26], [64, 12, 30]].map(([dx, dy, r]) => [dx + rnd() * 6, dy + rnd() * 4, r]),
    }));
    for (const c of list) {   // one blurred offscreen sprite per cloud (like teach.js sprite()): soft edges, cheap per frame
      const pad = 24, cv = document.createElement('canvas'), k = c.k;
      cv.width = Math.ceil(190 * k) + pad * 2; cv.height = Math.ceil(100 * k) + pad * 2;
      const g = cv.getContext('2d'); g.filter = `blur(${Math.max(4, 9 * k)}px)`;
      for (const [dx, dy, pr] of c.puffs) {
        const px = pad + (dx + 40) * k, py = cv.height / 2 + dy * k, rg = g.createRadialGradient(px, py, 0, px, py, pr * k);
        rg.addColorStop(0, 'rgba(255, 255, 255, 0.95)'); rg.addColorStop(1, 'rgba(255, 255, 255, 0)');
        g.fillStyle = rg; g.beginPath(); g.arc(px, py, pr * k, 0, Math.PI * 2); g.fill();
      }
      c.sprite = cv;
    }
    return list;
  };
  function drawSky() {
    const { width, height } = rain;
    if (!clouds || cloudsFor !== `${width}x${height}`) { clouds = makeClouds(width, height); cloudsFor = `${width}x${height}`; }
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, 'rgb(205, 232, 248)'); sky.addColorStop(0.55, 'rgb(226, 241, 244)'); sky.addColorStop(1, 'rgb(238, 245, 240)');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, width, height);
    // Soft sun without a disc: radial light from above-right + blurred god-rays ('lighter'), as in teach.js makeSun().
    const sx = width * 0.8, sy = -height * 0.25, br = 0.9 + 0.1 * Math.sin(skyTime * 0.7), reach = Math.max(width, height) * 1.25;
    const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, reach);
    glow.addColorStop(0, `rgba(255, 244, 205, ${0.6 * br})`); glow.addColorStop(0.25, `rgba(255, 238, 190, ${0.22 * br})`); glow.addColorStop(1, 'rgba(255, 238, 190, 0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, width, height);
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.filter = 'blur(6px)';
    for (let i = 0; i < 9; i++) {
      const ang = 1.05 + i * 0.16 + 0.03 * Math.sin(skyTime * 0.35 + i * 1.7), w = 0.06 + 0.045 * ((i * 5) % 4), al = (0.025 + 0.014 * ((i * 3) % 4)) * br;
      const lg = ctx.createLinearGradient(sx, sy, sx + Math.cos(ang) * reach, sy + Math.sin(ang) * reach);
      lg.addColorStop(0, `rgba(255, 248, 225, ${al})`); lg.addColorStop(1, 'rgba(255, 248, 225, 0)');
      ctx.fillStyle = lg; ctx.beginPath(); ctx.moveTo(sx, sy);
      ctx.lineTo(sx + Math.cos(ang - w) * reach, sy + Math.sin(ang - w) * reach); ctx.lineTo(sx + Math.cos(ang + w) * reach, sy + Math.sin(ang + w) * reach); ctx.fill();
    }
    ctx.restore();
    for (const c of clouds) {
      const sp = c.sprite, span = sp.width, x = ((c.x + skyTime * c.v + span) % (width + span * 2)) - span;
      ctx.globalAlpha = Math.min(1, c.a + 0.3); ctx.drawImage(sp, x, c.y - sp.height / 2);
    }
    ctx.globalAlpha = 1;
    window.__pageMatrixFrames++;
  }
  function draw(full) {
    if (sunny()) return drawSky();
    const { width, height } = rain, colors = palette();
    const strength = 1;
    ctx.fillStyle = `rgba(${colors.bg}, ${full ? 1 : 0.14})`;
    ctx.fillRect(0, 0, width, height);
    for (const drop of rain.drops) {
      const { font, alpha } = plan.layers[drop.layer];
      ctx.font = `${font}px ui-monospace, monospace`;
      const tail = full ? drop.length : 2;
      for (let k = tail - 1; k >= 0; k--) {
        const y = drop.y - k * font;
        if (y < -font || y > height + font) continue;
        // Dimmed so that any text over it keeps WCAG AA (≥ 4.5:1, see status/MATRIX-PAGE.md): heads ≤ 0.25, tails ≤ 0.3.
        ctx.fillStyle = k === 0 ? `rgba(${colors.head}, ${0.25 * alpha * strength})` : `rgba(${colors.tail}, ${0.3 * alpha * strength * (1 - k / drop.length)})`;
        const glyph = api().glyphAt(rain, drop, k);
        if (glyph !== ' ') ctx.fillText(glyph, drop.x, y);
      }
    }
    window.__pageMatrixFrames++;
  }
  function resize() {
    if (!canvas || !api()) return;
    const width = window.innerWidth, height = window.innerHeight;
    plan = api().matrixPlan({ width, height, reducedMotion: reduced?.matches });
    canvas.width = Math.round(width * plan.scale); canvas.height = Math.round(height * plan.scale);
    ctx.setTransform(plan.scale, 0, 0, plan.scale, 0, 0);
    rain = api().createRain(plan, { width, height, seed: 11 });
    for (let i = 0; i < 60; i++) api().stepRain(rain, plan, 1 / plan.fps);
    draw(true);
  }
  function loop(now) {
    if (!running) return;
    requestAnimationFrame(loop);
    if (now - last < 1000 / plan.fps) return;   // ~20 fps
    const dt = Math.min(0.15, (now - last) / 1000 || 1 / plan.fps); last = now;
    if (sunny()) skyTime += dt; else api().stepRain(rain, plan, dt);
    draw(false);
  }
  function sync() {
    const active = rainOn() && !document.hidden && Boolean(canvas);
    if (canvas) canvas.hidden = !rainOn();
    const animate = active && !reduced?.matches;
    if (active && !rain) resize();
    if (animate && !running) { running = true; last = 0; requestAnimationFrame(loop); }
    if (!animate) running = false;   // light theme, hidden tab or reduced motion: no frames
  }
  function setTheme(theme) {
    root.dataset.pageTheme = norm(theme);
    if (rain && ctx && plan) draw(true);   // repaint at once: the rain colours differ between themes
    try { localStorage.setItem(KEY, root.dataset.pageTheme); } catch {}
    sync();
  }
  document.addEventListener('DOMContentLoaded', () => {
    if (window.HTMLCanvasElement && api()) {
      canvas = document.createElement('canvas'); canvas.id = 'page-matrix'; canvas.setAttribute('aria-hidden', 'true');
      ctx = canvas.getContext('2d');
      if (ctx) document.body.prepend(canvas); else canvas = null;
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    }
    reduced?.addEventListener?.('change', () => { rain = null; sync(); });
    window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { rain = null; sync(); }, 200); }, { passive: true });
    // Живая пересинхронизация с хостом (переключение темы в шапке сайта без перезагрузки iframe-модуля).
    try {
      const hd = hostRoot();
      if (hd) new MutationObserver(() => { fromHost(); sync(); }).observe(hd, { attributes: true, attributeFilter: ['data-theme', 'data-page-theme'] });
    } catch {}
  });
  function setColors(accent, background) {
    const rgb = hex => /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.slice(1).match(/../g).map(v => parseInt(v, 16)) : null;
    const a = rgb(accent), b = rgb(background);
    colors = {
      bg: b ? b.join(', ') : DEFAULT_COLORS.bg,
      head: a ? a.map(v => Math.round(v + (255 - v) * 0.3)).join(', ') : DEFAULT_COLORS.head,
      tail: a ? a.join(', ') : DEFAULT_COLORS.tail,
    };
    if (canvas && rain && ctx && plan && root.dataset.pageTheme === 'matrix') draw(true);
  }
  window.noaPageTheme = { set: setTheme, setColors, get: () => root.dataset.pageTheme, running: () => running };
})();
