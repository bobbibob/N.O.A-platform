(() => {
  const T = window.NoaAgentTree;
  const COLORS = { youtube: '#4fc3ff', social: '#ff7fbf', vps2: '#ffb347', web: '#c792ff', other: '#8fd9a8' };
  const stage = document.getElementById('stage'), cam = document.getElementById('cam'), scene = document.getElementById('scene');
  const legend = document.getElementById('legend'), tip = document.getElementById('tip');
  const reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
  let yaw = 0.35, pitch = 0.42, zoom = Math.max(.5, Math.min(1, innerWidth / 760)), panX = 0, panY = 0, auto = !reduce, t0 = performance.now(), swayBase = 0;
  let expandInner = true, last = null, nodes = [], baseK = 1, layoutW = 1000, layoutH = 700;
  const el = (tag, cls, parent) => { const d = document.createElement(tag); if (cls) d.className = cls; if (parent) parent.append(d); return d; };
  const deg = r => (r * 180 / Math.PI).toFixed(2) + 'deg';
  const STATE_COLOR = { on: '#4cff8a', wait: '#ffc94d', error: '#ff5a5a', off: '#33404a' };

  // Глубина (Z): новые агенты дальше (depth из eyeLayout), подагенты рядами уходят вглубь, всё слегка выгнуто куполом к зрителю.
  function zOf(n) {
    if (n.role === 'core') return 150;
    const rho = Math.hypot(n.rx, n.ry), dome = 110 * Math.max(0, 1 - (rho / 760) ** 2);
    const depth = (n.depth || 0) * 220 + (n.role === 'fan' ? 40 + (n.row || 0) * 60 : 0);
    return dome - depth + (n.role === 'inner' || n.role === 'more' ? 40 : 0);
  }

  function seg(a, b, cls, color, parent, w) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, L = Math.hypot(dx, dy, dz) || 1;
    const th = Math.atan2(dy, dx), ps = -Math.asin(dz / L);
    for (const flip of [0, 1]) {
      const s = el('div', 'th ' + cls, parent);
      s.style.width = L.toFixed(1) + 'px'; s.style.setProperty('--c', color); if (w) s.style.height = w + 'px';
      s.style.transform = `translate3d(${a.x.toFixed(1)}px,${a.y.toFixed(1)}px,${a.z.toFixed(1)}px) rotateZ(${deg(th)}) rotateY(${deg(ps)})${flip ? ' rotateX(90deg)' : ''}`;
    }
  }

  function build(listed, tasks) {
    last = [listed, tasks];
    const tree = T.buildTree(listed);
    scene.textContent = ''; legend.textContent = '';
    if (!tree.core) { nodes = []; return; }
    const work = T.workAreas(listed, tasks);
    const areaKeys = Object.fromEntries(Object.entries(work).filter(([, w]) => w.area).map(([id, w]) => [id, w.area]));
    const compact = stage.clientWidth < 700;
    const map = T.eyeLayout(tree, { compact, expandInner, areas: areaKeys, showAll: true });
    layoutW = map.width; layoutH = map.height;
    nodes = map.nodes.filter(n => !n.toggle);
    const at = new Map(nodes.map(n => [n.id, n]));
    // ряд подагента (для Z): считаем по удалению от корня
    for (const n of nodes) {
      n.rx = n.x - map.cx; n.ry = n.y - map.cy;
      if (n.role === 'fan') { const p = at.get(n.parent); const d = p ? Math.hypot(n.x - p.x, n.y - p.y) : 0; n.row = Math.max(0, Math.round(d / 110) - 1); }
    }
    // Разведение: узлы (с учётом ширины подписи) не налезают друг на друга; ядро неподвижно.
    const boxOf = n => { const nm = n.agent ? (n.agent.title || '').split(/\s*[—·]\s*/)[0] : ''; const b = n.r * 2 * (n.scale || 1); return { w: Math.max(b + 8, Math.min(nm.length, 14) * 7.5 + 8), h: b + (n.agent && n.role !== 'core' ? 38 : 8) }; };
    const sp = nodes.filter(n => n.role !== 'core');
    for (const n of sp) Object.assign(n, boxOf(n), { fy: n.ry });
    for (let it = 0; it < 120; it++) {
      let moved = false;
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j]; if (a.role === 'core' && b.role === 'core') continue;
        const A = a.w ? a : Object.assign(a, boxOf(a)), B = b.w ? b : Object.assign(b, boxOf(b));
        const ox = (A.w + B.w) / 2 - Math.abs(a.rx - b.rx), oy = (A.h + B.h) / 2 - Math.abs(a.ry - b.ry);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const wa = a.role === 'core' ? 0 : a.role === 'root' ? .5 : 1, wb = b.role === 'core' ? 0 : b.role === 'root' ? .5 : 1, tw = wa + wb || 1;
        if (oy <= ox) { const d = (a.ry <= b.ry ? 1 : -1) * oy; a.ry -= d * wa / tw; b.ry += d * wb / tw; }
        else { const d = (a.rx <= b.rx ? 1 : -1) * ox; a.rx -= d * wa / tw; b.rx += d * wb / tw; }
      }
      if (!moved) break;
    }
    { let hw = 0, hh = 0; for (const n of nodes) { const B = n.w ? n : boxOf(n); hw = Math.max(hw, Math.abs(n.rx) + B.w / 2); hh = Math.max(hh, Math.abs(n.ry) + B.h / 2); } layoutW = Math.max(layoutW * .7, hw * 2 + 40); layoutH = Math.max(layoutH * .7, hh * 2 + 40); }
    for (const n of nodes) n.z = zOf(n);
    const zmin = Math.min(...nodes.map(n => n.z)); for (const n of nodes) n.z += 90 - zmin;
    const P = n => ({ x: n.rx, y: n.ry, z: n.z });
    // Око: фото плоскостью за зрачком, зрачок светится
    const ph = map.photo;
    if (ph) {
      const f = el('div', 'photo', scene);
      // Фото — плоскость z=0 (центр вращения), все узлы перед ней; зрачок чуть выше.
      f.style.cssText = `width:${ph.width}px;height:${ph.height}px;left:${ph.x - map.cx}px;top:${ph.y - map.cy}px`;
      const pu = el('div', 'pupil', scene); const R = ph.pupil;
      pu.style.cssText = `width:${2 * R}px;height:${2 * R}px;margin:${-R}px 0 0 ${-R}px;transform:translateZ(4px)`;
    }
    const areaOfNode = n => n.agent && areaKeys[n.agent.id] || 'other';
    // нити
    const th = el('div', 'threads', scene);
    for (const t of map.threads) {
      const a = at.get(t.from), b = at.get(t.to); if (!a || !b) continue;
      const col = t.kind === 'root' ? '#ffffff' : '#9aa6ad';
      seg(P(a), P(b), t.kind, col, th, t.kind === 'root' ? 2 : 1.5);
    }
    // цепочки зон (цветные пунктиры) и нить координатор→зона (белая)
    const groups = new Map();
    for (const n of nodes) { const k = n.agent && areaKeys[n.agent.id]; if (k) { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n); } }
    // зона = хаб (кольцо с названием) в центре группы; от каждого агента зоны, в т.ч. подагента-координатора, нить к хабу
    const hubs = [];
    for (const [k, g] of groups) {
      const c = COLORS[k] || COLORS.other, m = g.length;
      if (m < 2) continue;
      const hp = { x: g.reduce((a, n) => a + n.rx, 0) / m, y: g.reduce((a, n) => a + n.ry, 0) / m, z: g.reduce((a, n) => a + n.z, 0) / m + 40 };
      { const L = Math.hypot(hp.x, hp.y) || 1; hp.x += hp.x / L * 70; hp.y += hp.y / L * 70; }
      for (let it = 0; it < 40; it++) { let mv = false; for (const n of nodes) { const dx = hp.x - n.rx, dy = hp.y - n.ry, ox = 40 + (n.w || 30) / 2 - Math.abs(dx), oy = 18 + (n.h || 30) / 2 - Math.abs(dy); if (ox > 0 && oy > 0) { mv = true; if (oy < ox) hp.y += (dy >= 0 ? 1 : -1) * oy; else hp.x += (dx >= 0 ? 1 : -1) * ox; } } if (!mv) break; }
      const hn = Object.assign(document.createElement('div'), { className: 'n hub' });
      hn.style.transform = `translate3d(${hp.x.toFixed(1)}px,${hp.y.toFixed(1)}px,${hp.z.toFixed(1)}px)`; hn.style.setProperty('--c', c);
      const hb = el('div', 'bb', hn); const lab = el('span', 'hubl', hb); lab.textContent = (T.AREAS.find(a => a.key === k) || {}).name || k;
      hubs.push(hn);
      g.forEach(n => seg(P(n), hp, 'zone', c, th, 2));
    }
    hubs.forEach(h => scene.append(h));
    // узлы
    const inLegend = new Map();
    for (const n of nodes) {
      const d = el('div', 'n ' + n.role, scene); d.style.transform = `translate3d(${n.rx.toFixed(1)}px,${n.ry.toFixed(1)}px,${n.z.toFixed(1)}px)`;
      const bb = el('div', 'bb', d); n.el = d; n.bb = bb;
      const sc = n.scale || 1, size = n.r * 2 * sc;
      const bulb = el('i', '', bb); bulb.style.width = bulb.style.height = size + 'px';
      if (n.more) { d.classList.add('more'); bulb.textContent = n.toggle ? (n.expanded ? '−' : '+' + n.more.length) : '+' + n.more.length; bulb.style.fontSize = Math.max(9, size * 0.5) + 'px'; bulb.style.setProperty('--c', '#9aa6ad'); }
      else {
        const k = areaOfNode(n), c = COLORS[k], st = T.bulbState(n.agent);
        bulb.style.setProperty('--c', c); bulb.style.setProperty('--s', STATE_COLOR[st]); d.classList.add('st-' + st);
        if (T.hasVps2Access(n.agent)) { d.classList.add('vps2'); const v = el('b', 'v2', bb); v.textContent = '⇄'; v.style.left = `calc(50% + ${size / 2 - 4}px)`; v.style.top = `calc(50% - ${size / 2 + 10}px)`; }
        const sp = el('span', 'lb', bb); const nm = (n.agent.title || '').split(/\s*[—·]\s*/)[0];
        sp.style.top = `calc(50% + ${size / 2 + 3}px)`; sp.textContent = nm.length > 16 ? nm.slice(0, 15) + '…' : nm; sp.title = nm;
        n.lb = sp; n.pri = n.role === 'core' ? 0 : n.role === 'root' ? 1 : 2;
        if (work[n.agent.id] && work[n.agent.id].areaName && n.role !== 'core') { const ar = el('small', 'ar', bb); ar.style.top = `calc(50% + ${size / 2 + 19}px)`; ar.textContent = work[n.agent.id].areaName; ar.style.color = c; }
        if (n.role !== 'core') { if (!inLegend.has(k)) inLegend.set(k, []); inLegend.get(k).push(nm); }
      }
      d.addEventListener('pointerenter', () => showTip(n));
      d.addEventListener('pointermove', e => { tip.style.left = Math.min(e.clientX + 12, innerWidth - 270) + 'px'; tip.style.top = e.clientY + 12 + 'px'; });
      d.addEventListener('pointerleave', () => { tip.hidden = true; });
      if (n.toggle) d.addEventListener('click', () => { expandInner = !expandInner; build(...last); });
    }
    const names = { youtube: 'YouTube', social: 'Соцсети', vps2: 'VPS2', web: 'Веб и Android', other: 'Прочие / сервис' };
    for (const k of Object.keys(COLORS)) {
      if (!inLegend.has(k)) continue;
      const li = el('li', '', legend); li.style.setProperty('--c', COLORS[k]);
      const list = inLegend.get(k);
      // Длинный список (Прочие / сервис) — свёрнут до «имя (N) ▸», раскрывается по клику и не закрывает узлы графа.
      if (list.length > 4) {
        li.className = 'long';
        el('b', '', li).textContent = names[k] + ' (' + list.length + ') ';
        el('span', 'more', li).textContent = '▸';
        el('div', 'full', li).textContent = list.join(' · ');
        li.addEventListener('click', () => { li.classList.toggle('open'); applyView(); });
      } else { el('b', '', li).textContent = names[k] + ': '; li.append(list.join(' · ')); }
    }
    const v2 = nodes.filter(n => n.agent && T.hasVps2Access(n.agent));
    if (v2.length) { const li = el('li', 'vps2-access', legend); li.style.setProperty('--c', COLORS.vps2); el('b', '', li).textContent = 'Доступ к VPS2: '; li.append(v2.map(n => n.agent.title.split(/\s*[—·]\s*/)[0]).join(' · ')); }
    applyView(); declutter();
  }

  function showTip(n) {
    tip.textContent = '';
    if (n.more) { el('b', '', tip).textContent = n.toggle ? 'Служебные подагенты главного агента (' + n.more.length + ')' : '+' + n.more.length; tip.hidden = false; return; }
    const a = n.agent, st = T.bulbState(a);
    el('b', '', tip).textContent = a.title;
    el('div', '', tip).textContent = T.STATE_TEXT[st];
    const r = T.responsibility(a); if (r) el('div', 'rs', tip).textContent = r;
    tip.hidden = false;
  }

  function applyView() {
    const w = stage.clientWidth, h = stage.clientHeight;
    const topR = w < 700 ? 96 : 66, botR = Math.max(w < 700 ? 96 : 70, legend.offsetHeight + 20);
    baseK = Math.min(w / layoutW, Math.max(120, h - topR - botR) / layoutH) * 0.96;
    cam.style.transform = `translate(${panX}px,${panY + (topR - botR) / 2}px) scale(${(baseK * zoom).toFixed(4)})`;
    scene.style.setProperty('--ry', deg(yaw)); scene.style.setProperty('--rx', deg(pitch));
    scene.style.transform = `rotateX(${deg(pitch)}) rotateY(${deg(yaw)})`;
  }

  // Подписи: у ближних к камере остаются, налезающие друг на друга прячутся (показываются при наведении).
  function declutter() {
    if (!nodes.length) return;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), placed = [];
    const list = nodes.filter(n => n.lb).map(n => {
      const x1 = n.rx * cy + n.z * sy, z1 = -n.rx * sy + n.z * cy, z2 = n.ry * sp + z1 * cp;
      return { n, z: z2 };
    }).sort((a, b) => a.n.pri - b.n.pri || b.z - a.z);
    const bulbs = nodes.filter(n => n.lb).map(n => { const b = n.bb.firstChild.getBoundingClientRect(); return { n, r: [b.left, b.top, b.width, b.height] }; });
    const X = (a, b) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
    for (const { n } of list) {
      const r = n.bb.getBoundingClientRect(), s = n.lb.getBoundingClientRect(), a = n.bb.querySelector('small.ar'), w = Math.max(s.width, a ? a.getBoundingClientRect().width : 0, 30) * 0.5;
      const box = [r.left + r.width / 2 - w, s.top, w * 2, a ? 30 : 15];
      const hit = n.pri > 0 && ((innerWidth < 600 && n.role !== 'root') || placed.some(p => X(box, p)) || bulbs.some(b => b.n !== n && X(box, b.r)));
      if (!hit) placed.push(box);
      n.lb.style.visibility = hit ? 'hidden' : ''; if (a) a.style.visibility = hit ? 'hidden' : '';
    }
  }

  let lastDecl = 0;
  (function loop(t) {
    if (auto && !reduce) { yaw = swayBase + 0.6 * Math.sin((t - t0) * 0.00018); applyView(); }
    if (t - lastDecl > 250) { lastDecl = t; declutter(); }
    requestAnimationFrame(loop);
  })(performance.now());

  const pts = new Map(); let drag = null, pinch = 0, mode = 'rot';
  stage.addEventListener('pointerdown', e => {
    if (e.target.closest('#zoomctl')) return;
    pts.set(e.pointerId, e); stage.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY }; mode = e.shiftKey || e.button === 2 ? 'pan' : 'rot';
    if (auto) { auto = false; }
  });
  stage.addEventListener('contextmenu', e => e.preventDefault());
  stage.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, e);
    if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); if (pinch) zoom = Math.max(.4, Math.min(5, zoom * d / pinch)); pinch = d; applyView(); return; }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag = { x: e.clientX, y: e.clientY };
    if (mode === 'pan') { panX += dx; panY += dy; } else { yaw += dx * 0.006; pitch = Math.max(-1.2, Math.min(1.35, pitch + dy * 0.005)); }
    applyView();
  });
  const up = e => { pts.delete(e.pointerId); pinch = 0; if (!pts.size) drag = null; declutter(); };
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  stage.addEventListener('wheel', e => { e.preventDefault(); zoom = Math.max(.4, Math.min(5, zoom * (e.deltaY < 0 ? 1.1 : 0.9))); applyView(); declutter(); }, { passive: false });
  const zb = f => () => { zoom = Math.max(.4, Math.min(5, zoom * f)); applyView(); declutter(); };
  document.getElementById('zin').addEventListener('click', zb(1.25));
  document.getElementById('zout').addEventListener('click', zb(0.8));
  document.getElementById('zfit').addEventListener('click', () => { zoom = Math.max(.5, Math.min(1, innerWidth / 760)); panX = panY = 0; yaw = 0.35; pitch = 0.42; swayBase = 0; auto = !reduce; t0 = performance.now(); applyView(); declutter(); });
  addEventListener('resize', () => { if (last) build(...last); });

  async function load() {
    const j = async u => { try { const r = await fetch(u); return r.ok ? await r.json() : {}; } catch { return {}; } };
    const pre = window.__MAP3D_PRE; window.__MAP3D_PRE = null;
    const [s, t] = await (pre || Promise.all([j('/api/chat/sessions'), j('/api/tasks')]));
    const listed = (s.sessions && s.sessions.length) ? s : { sessions: window.__MAP3D_SESSIONS || [], main_id: s.main_id };
    build(listed, Array.isArray(t) ? t : t.tasks || []);
  }
  load(); setInterval(load, 30000);
})();
