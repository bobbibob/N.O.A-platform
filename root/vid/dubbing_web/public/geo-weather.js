// #99 (task-board #69, owner/координатор): independent weather widget — decoupled from the «Око сети»
// agent-tree scene (agents.js startGeoScene/.geo-scene stays untouched and visually unaffected).
// Reads only /api/geo/scene (lib/geo-web.mjs is never touched).
// Gated by the same #atmo-toggle/localStorage key as agents.js (owner, 25 Oct 2026 via координатор, plan
// #99 B/C): off by default, fully built only while the toggle is on, fully destroyed when off.
// v2 (этап 2, координатор 08.11): объёмные облака из пре-рендер-спрайтов (светлый верх, тень снизу, 3 слоя
// с параллаксом), дождь/снег в 3 слоя глубины, туман градиентными полосами с дрейфом, молния в грозу,
// кроссфейд при смене погоды. В кадре нет ctx.filter/shadowBlur и getBoundingClientRect — только
// drawImage готовых спрайтов и по одному stroke на слой, чтобы держать 30+ fps на телефоне.
(() => {
  const ATMO_KEY = 'noa-atmo-enabled';
  const readAtmoEnabled = () => { try { return localStorage.getItem(ATMO_KEY) === '1'; } catch { return false; } };
  const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const rand = (a, b) => a + Math.random() * (b - a);
  const FADE_MS = 1200;

  function buildWidget() {
    const el = document.createElement('div');
    el.id = 'geo-weather-widget';
    const canvas = document.createElement('canvas');
    const badge = document.createElement('div');
    badge.className = 'geo-weather-badge';
    el.append(canvas, badge);
    document.body.appendChild(el);
    return { el, canvas, badge };
  }

  // Палитра облаков: [свет сверху, тень снизу] по погоде и времени суток.
  function cloudTone(kind, night) {
    if (kind === 'rain' || kind === 'storm') return night ? ['74,82,94', '22,26,33'] : ['176,184,192', '92,101,112'];
    if (kind === 'snow') return night ? ['120,130,146', '52,60,72'] : ['246,248,251', '170,180,192'];
    return night ? ['104,116,136', '38,46,60'] : ['255,255,255', '178,190,204'];
  }

  // Объёмное облако: тень (смещена вниз) + светлые клубы + блик сверху. Мягкие края — от радиальных
  // градиентов; отступ pad, чтобы края не обрезались прямоугольником спрайта (дефект v1).
  function makeCloudSprite(width, tone) {
    const [lite, dark] = tone;
    const w = Math.round(width), h = Math.round(width * .58), pad = Math.round(width * .18);
    const off = document.createElement('canvas');
    off.width = w + pad * 2; off.height = h + pad * 2;
    const g = off.getContext('2d');
    const puffs = [];
    const n = 9 + Math.round(width / 14);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const cx = pad + w * (.1 + .8 * u + rand(-.04, .04));
      const hump = Math.sin(u * Math.PI);              // выше в середине — «кучевой» силуэт
      const r = w * (.1 + .12 * hump + rand(0, .05));
      const cy = pad + h * (.72 - .34 * hump + rand(-.05, .05));
      puffs.push([cx, cy, r]);
    }
    const blob = (cx, cy, r, rgb, a) => {
      const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, `rgba(${rgb},${a})`);
      grad.addColorStop(.55, `rgba(${rgb},${a * .78})`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = grad;
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    };
    for (const [cx, cy, r] of puffs) blob(cx, cy + r * .32, r * 1.08, dark, .55);
    for (const [cx, cy, r] of puffs) blob(cx, cy, r, lite, .7);
    for (const [cx, cy, r] of puffs) blob(cx - r * .15, cy - r * .3, r * .55, lite, .45);
    return off;
  }

  // Полоса тумана: горизонтальный и вертикальный градиент, без резких краёв.
  function makeFogBand(w, h, rgb) {
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.round(w)); off.height = Math.max(1, Math.round(h));
    const g = off.getContext('2d');
    g.setTransform(1, 0, 0, h / w, 0, 0);
    const grad = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    grad.addColorStop(0, `rgba(${rgb},.75)`);
    grad.addColorStop(.6, `rgba(${rgb},.35)`);
    grad.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, w);
    return off;
  }

  function skyColors(kind, night) {
    if (kind === 'sun') return night ? ['#081428', '#1a3352'] : ['#6fb9e8', '#d9efff'];
    if (kind === 'cloud') return night ? ['#11171f', '#252e3a'] : ['#9fb1c0', '#dbe4ea'];
    if (kind === 'rain' || kind === 'storm') return night ? ['#080b10', '#1a2029'] : ['#56636e', '#8b97a3'];
    if (kind === 'snow') return night ? ['#121823', '#27303d'] : ['#b9c5cf', '#eef2f5'];
    if (kind === 'fog') return night ? ['#15181c', '#2a2f34'] : ['#bfc5c8', '#e4e7e7'];
    return night ? ['#081428', '#1a3352'] : ['#6fb9e8', '#d9efff'];
  }

  function drawSky(ctx, w, h, kind, night) {
    const [a, b] = skyColors(kind, night);
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, a); grad.addColorStop(1, b);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  function drawSunGlow(ctx, w, h, t, night) {
    const cx = w * .74, cy = h * .3 + Math.sin(t / 4000) * 2;
    const r = Math.min(w, h) * (night ? .42 : .7);
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    if (night) {   // луна: холодное гало
      grad.addColorStop(0, 'rgba(236,242,255,.95)');
      grad.addColorStop(.12, 'rgba(220,230,255,.55)');
      grad.addColorStop(.4, 'rgba(160,185,230,.14)');
      grad.addColorStop(1, 'rgba(160,185,230,0)');
    } else {
      grad.addColorStop(0, 'rgba(255,246,214,1)');
      grad.addColorStop(.14, 'rgba(255,226,160,.75)');
      grad.addColorStop(.45, 'rgba(255,200,120,.22)');
      grad.addColorStop(1, 'rgba(255,200,120,0)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }

  function drawClouds(ctx, w, clouds, t) {
    for (const c of clouds) {
      const sw = c.sprite.width, span = w + sw;
      const x = ((c.x + t * c.speed / 1000) % span + span) % span - sw;
      ctx.globalAlpha = c.opacity;
      ctx.drawImage(c.sprite, x, c.y + Math.sin(t / 5200 + c.phase) * 1.2);
    }
    ctx.globalAlpha = 1;
  }

  function drawFog(ctx, w, h, fog, t, rgb) {
    const ground = ctx.createLinearGradient(0, h * .35, 0, h);
    ground.addColorStop(0, `rgba(${rgb},0)`);
    ground.addColorStop(1, `rgba(${rgb},.55)`);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, w, h);
    for (const f of fog) {
      const sw = f.sprite.width, span = w + sw;
      const x = ((f.x + t * f.speed / 1000) % span + span) % span - sw * .75;
      ctx.globalAlpha = f.opacity * (.75 + .25 * Math.sin(t / 3100 + f.phase));
      ctx.drawImage(f.sprite, x, f.y + Math.sin(t / 4300 + f.phase) * 3);
    }
    ctx.globalAlpha = 1;
  }

  // Дождь: слой = один path и один stroke. Дальний — тонкий, бледный, медленный; ближний — длинный, быстрый.
  function drawRain(ctx, w, h, layers, t, night) {
    ctx.lineCap = 'round';
    for (const L of layers) {
      ctx.strokeStyle = night ? `rgba(170,190,215,${L.alpha})` : `rgba(226,236,246,${L.alpha})`;
      ctx.lineWidth = L.width;
      ctx.beginPath();
      const span = h + L.len * 2;
      for (const d of L.drops) {
        const y = ((d.y0 + t * L.speed * d.k / 1000) % span) - L.len;
        const x = ((d.x + y * L.wind) % (w + 20) + w + 20) % (w + 20) - 10;
        ctx.moveTo(x, y);
        ctx.lineTo(x + L.len * L.wind, y + L.len);
      }
      ctx.stroke();
    }
  }

  function drawSnow(ctx, w, h, layers, t) {
    ctx.fillStyle = '#fff';
    for (const L of layers) {
      ctx.globalAlpha = L.alpha;
      ctx.beginPath();
      for (const f of L.flakes) {
        const y = ((f.y0 + t * L.speed / 1000) % (h + 8)) - 4;
        const x = f.x + Math.sin(t / 1400 + f.phase) * L.sway;
        ctx.moveTo(x + L.r, y);
        ctx.arc(x, y, L.r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Молния: случайный ломаный разряд + вспышка неба, затухание ~0.35 с, пауза 4–9 с.
  function makeBolt(w, h) {
    const pts = [[w * rand(.25, .75), -2]];
    let [x, y] = pts[0];
    while (y < h * .8) { x += rand(-.09, .09) * w; y += rand(.08, .16) * h; pts.push([x, y]); }
    return pts;
  }

  function drawStorm(ctx, w, h, storm, t) {
    if (t >= storm.next) { storm.at = t; storm.next = t + rand(4000, 9000); storm.bolt = makeBolt(w, h); }
    const age = t - storm.at;
    if (age < 0 || age > 380) return;
    const k = age < 60 ? 1 : age < 110 ? .35 : age < 160 ? .8 : Math.max(0, 1 - (age - 160) / 220);
    ctx.fillStyle = `rgba(225,232,255,${.38 * k})`;
    ctx.fillRect(0, 0, w, h);
    ctx.beginPath();
    storm.bolt.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(190,205,255,${.35 * k})`; ctx.lineWidth = 4; ctx.stroke();
    ctx.strokeStyle = `rgba(255,255,255,${.95 * k})`; ctx.lineWidth = 1.2; ctx.stroke();
  }

  function regenerate(w, h, kind, night, intensity) {
    const scene = {};
    const amount = Math.min(1, Math.max(.35, intensity ?? .6));
    if (kind !== 'fog') {
      const tone = cloudTone(kind, night);
      // 3 слоя: дальний (мелкий, медленный, бледный) → ближний (крупный, быстрее). Параллакс скоростью.
      const plan = kind === 'sun'
        ? [[1, .5, .45, 3], [1, .75, .6, 6]]
        : kind === 'cloud'
          ? [[3, .45, .55, 3], [2, .7, .75, 6], [2, 1, .9, 10]]
          : [[3, .5, .6, 3], [3, .75, .8, 6], [2, 1, .95, 10]];
      scene.clouds = [];
      plan.forEach(([count, size, opacity, speed], layer) => {
        for (let i = 0; i < count; i++) {
          const sprite = makeCloudSprite(w * size * rand(.45, .62), tone);
          scene.clouds.push({
            sprite, x: rand(0, w + sprite.width), phase: rand(0, 6),
            y: h * (layer === 0 ? rand(-.2, .05) : layer === 1 ? rand(-.1, .2) : rand(.05, .3)) - sprite.height * .2,
            speed: speed * rand(.8, 1.2), opacity: opacity * (night ? .9 : 1),
          });
        }
      });
    }
    if (kind === 'rain' || kind === 'storm') {
      const k = kind === 'storm' ? 1.3 : amount;
      scene.rain = [
        { n: 46, speed: 150, len: 6, width: .7, alpha: .22, wind: .12 },
        { n: 28, speed: 230, len: 10, width: 1, alpha: .34, wind: .15 },
        { n: 12, speed: 340, len: 16, width: 1.4, alpha: .5, wind: .18 },
      ].map(L => ({
        ...L,
        drops: Array.from({ length: Math.round(L.n * k) }, () => ({ x: rand(0, w + 20), y0: rand(0, h + L.len * 2), k: rand(.85, 1.15) })),
      }));
    }
    if (kind === 'storm') scene.storm = { at: -1e9, next: performance.now() + rand(1200, 3000), bolt: null };
    if (kind === 'snow') {
      scene.snow = [
        { n: 26, speed: 9, r: .8, sway: 2, alpha: .5 },
        { n: 16, speed: 15, r: 1.3, sway: 3.5, alpha: .75 },
        { n: 7, speed: 24, r: 2, sway: 5, alpha: .95 },
      ].map(L => ({ ...L, flakes: Array.from({ length: Math.round(L.n * amount * 1.4) }, () => ({ x: rand(0, w), y0: rand(0, h), phase: rand(0, 6) })) }));
    }
    if (kind === 'fog') {
      scene.fogRgb = night ? '150,158,166' : '246,247,246';
      scene.fog = [.12, .38, .62, .86].map((pos, i) => {
        const sprite = makeFogBand(w * rand(1.1, 1.5), h * rand(.32, .45), scene.fogRgb);
        return { sprite, x: rand(0, w), y: h * pos - sprite.height / 2, speed: 4 + i * 3, phase: rand(0, 6), opacity: .5 + i * .1 };
      });
    }
    return scene;
  }

  function badgeText(data) {
    const city = data?.city?.name || data?.city;
    const temp = data?.weather?.temp;
    if (!city || temp == null) return null;
    return `${city} · ${Math.round(temp)}°`;
  }

  async function loadScene() {
    try {
      const response = await fetch('/api/geo/scene');
      if (!response.ok) return null;
      return await response.json();
    } catch { return null; }
  }

  let widget = null;

  function start() {
    if (widget) return;
    const { el, canvas, badge } = buildWidget();
    const ctx = canvas.getContext('2d');
    let scene = {}, kind = null, night = false, intensity = .6, rafId = 0, resizeTimer = 0, intervalId = 0;
    let w = 0, h = 0, dpr = 1, fade = null;

    function measure() {
      const rect = el.getBoundingClientRect();
      w = rect.width; h = rect.height;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (!w || !h) return false;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return true;
    }

    function resize() {
      if (kind && measure()) { scene = regenerate(w, h, kind, night, intensity); paintOnce(); }
    }

    function drawFrame(t) {
      drawSky(ctx, w, h, kind, night);
      if (kind === 'sun' || (kind === 'cloud' && night)) drawSunGlow(ctx, w, h, t, night);
      if (scene.clouds) drawClouds(ctx, w, scene.clouds, t);
      if (scene.fog) drawFog(ctx, w, h, scene.fog, t, scene.fogRgb);
      if (scene.rain) drawRain(ctx, w, h, scene.rain, t, night);
      if (scene.snow) drawSnow(ctx, w, h, scene.snow, t);
      if (scene.storm) drawStorm(ctx, w, h, scene.storm, t);
    }

    function render(t) {
      rafId = 0;
      if (!w || !h || !kind) return;
      drawFrame(t);
      if (fade) {   // кроссфейд: поверх нового кадра гаснет снимок старой погоды
        const a = 1 - (t - fade.at) / FADE_MS;
        if (a <= 0) fade = null;
        else {
          ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = a;
          ctx.drawImage(fade.snap, 0, 0); ctx.restore();
        }
      }
      if (!reducedMotion() && !document.hidden) rafId = requestAnimationFrame(render);
    }

    function paintOnce() { if (!rafId) rafId = requestAnimationFrame(render); }

    async function applyScene() {
      const data = await loadScene();
      if (!widget || widget.el !== el) return;
      const text = badgeText(data);
      if (!text) { el.classList.remove('is-ready'); return; }
      const nextKind = data.weather.kind || 'sun';
      const nextNight = data.daypart === 'night';
      const nextIntensity = Number(data.weather.intensity) || .6;
      badge.textContent = text;
      if (nextKind === kind && nextNight === night && w) { el.classList.add('is-ready'); return; }
      if (kind && canvas.width && canvas.height) {
        const snap = document.createElement('canvas');
        snap.width = canvas.width; snap.height = canvas.height;
        snap.getContext('2d').drawImage(canvas, 0, 0);
        fade = { snap, at: performance.now() };
      }
      kind = nextKind; night = nextNight; intensity = nextIntensity;
      el.dataset.kind = kind;
      if (measure()) scene = regenerate(w, h, kind, night, intensity);
      el.classList.add('is-ready');
      paintOnce();
    }

    // Keep the widget below the Claude/OpenAI limits strip (its height varies by width and content).
    const limits = document.getElementById('ai-limits');
    const placeBelowLimits = () => {
      const bottom = limits && limits.offsetHeight ? limits.getBoundingClientRect().bottom + window.scrollY : 0;
      if (bottom) el.style.setProperty('--geo-weather-below', Math.round(bottom + 8) + 'px');
      else el.style.removeProperty('--geo-weather-below');
    };
    const limitsObserver = limits && 'ResizeObserver' in window ? new ResizeObserver(placeBelowLimits) : null;
    if (limitsObserver) limitsObserver.observe(limits);
    placeBelowLimits();

    const onResize = () => { placeBelowLimits(); clearTimeout(resizeTimer); resizeTimer = setTimeout(resize, 200); };
    const onVisibility = () => {
      if (document.hidden) { cancelAnimationFrame(rafId); rafId = 0; }
      else { paintOnce(); applyScene(); }
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);

    widget = {
      el,
      destroy() {
        cancelAnimationFrame(rafId);
        clearInterval(intervalId);
        clearTimeout(resizeTimer);
        if (limitsObserver) limitsObserver.disconnect();
        window.removeEventListener('resize', onResize);
        document.removeEventListener('visibilitychange', onVisibility);
        el.remove();
        scene = {}; fade = null;
        widget = null;
      },
    };
    applyScene();
    intervalId = setInterval(() => { if (!document.hidden) applyScene(); }, 10 * 60 * 1000);
  }

  function stop() {
    if (widget) widget.destroy();
  }

  function sync() {
    if (readAtmoEnabled()) start();
    else stop();
  }

  document.addEventListener('DOMContentLoaded', () => {
    sync();
    const atmoToggle = document.getElementById('atmo-toggle');
    if (atmoToggle) atmoToggle.addEventListener('change', sync);
    window.addEventListener('storage', (e) => { if (e.key === ATMO_KEY) sync(); });
  });
})();
