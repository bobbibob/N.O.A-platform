(() => {
  // ---------- Model and layout (pure; exported for tests as window.NoaAgentTree) ----------
  // Tree of agents as a living tree: trunk = main agent, big branches = root agents, twigs = subagents.
  // Bulb colour: running -> green, waiting (queue / permission) -> yellow, error -> red with a mark,
  // anything else (idle, interrupted, unknown) -> red ("не работает").
  const STATE_OF = { running: 'on', queued: 'wait', approval: 'wait', waiting: 'wait', error: 'error' };
  let sleepIds = [];   // T-DEEPSLEEP-1: ids in deep sleep (from /api/chat/agents/activity)
  let backgroundIds = [];   // Б5 (техник 30.12): «в ходе» только фоновыми скриптами агента, без хода claude
  let nightSleep = {};   // T-SLEEP-1: {id: {phase, since, held}} — агент спит (сжатие памяти), входящие копятся
  function bulbState(agent, activities = {}) {
    if (nightSleep[agent?.id]) return 'sleep night';   // class «bulb sleep night»: the deep-sleep look, its own text
    if (sleepIds.includes(agent?.id)) return 'sleep';
    const known = STATE_OF[agent?.status];
    if (known) return known;
    if (activities[agent?.id] === true) return 'on';
    return 'off';
  }
  const STATE_TEXT = { on: '● работает', off: '○ не работает', wait: '◷ ждёт (очередь или разрешение)', error: '✕ ошибка последнего хода', sleep: '💤 глубокий сон (сообщения от моделей не доставляются)' , 'sleep night': '🌙 спит: сжимает память, входящие копятся до пробуждения' };

  // Responsibility line: instructions (first meaningful line) -> part of the title after "—"/"·" -> placeholder.
  function responsibility(agent, instructions = '') {
    const line = String(instructions || '').split('\n').map(item => item.replace(/^[#>*\-\s]+/, '').trim()).find(item => item.length > 3);
    const text = line || (/[—·]\s*(.+)$/.exec(agent?.title || '')?.[1] ?? '');
    if (!text) return '';
    return text.length > 140 ? text.slice(0, 139).trimEnd() + '…' : text;
  }

  function buildTree(listed) {
    const agents = (listed?.sessions || []).filter(item => ['agent', 'subagent'].includes(item.kind));
    const byId = new Map(agents.map(item => [item.id, item]));
    const core = agents.find(item => item.id === listed?.main_id) || agents.find(item => item.main) || agents[0] || null;
    if (!core) return { core: null, coreChildren: [], branches: [], count: 0 };
    // Effective parent: parent_id (subagents), otherwise the first valid curator from reports_to.
    const parentOf = item => {
      if (item.parent_id && byId.has(item.parent_id) && item.parent_id !== item.id) return item.parent_id;
      const cur = Array.isArray(item.reports_to) ? item.reports_to.find(id => id !== item.id && byId.has(id)) : null;
      return cur || null;
    };
    const children = new Map();
    for (const item of agents) {
      if (item.id === core.id) continue;
      // Orphans (no parent and no curator) grow from the trunk as their own branch.
      const parent = parentOf(item);
      if (!parent) continue;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(item);
    }
    const descendants = (id, depth = 1, seen = new Set([id])) => (children.get(id) || []).flatMap(child => {
      if (seen.has(child.id)) return [];
      seen.add(child.id);
      return [{ agent: child, depth }, ...descendants(child.id, depth + 1, seen)];
    });
    const roots = agents.filter(item => item.id !== core.id && !parentOf(item));
    const coreChildren = descendants(core.id);
    const branches = roots.map(agent => ({ agent, twigs: descendants(agent.id) }));
    // Agents never reached (a parent cycle in the registry) still get their own branch: nobody disappears.
    const reached = new Set([core.id, ...coreChildren.map(c => c.agent.id), ...branches.flatMap(b => [b.agent.id, ...b.twigs.map(c => c.agent.id)])]);
    for (const agent of agents) if (!reached.has(agent.id)) { reached.add(agent.id); branches.push({ agent, twigs: [] }); }
    return { core, coreChildren, branches, count: agents.length };
  }

  // ---------- Eye layout (pure): the pupil of the photo is the main agent, threads run out to the agents ----------
  // Photo: neutral eye picture (1376×768), pupil centre (683, 383), pupil radius ≈ 58 px, iris ≈ 125 px.
  const EYE_PHOTO = { width: 1376, height: 768, cx: 683, cy: 383, pupil: 58, iris: 125 };
  // compact = phone: the photo spans the width, rings are tall ellipses, bulbs are finger-size at 390 px.
  function eyeConfig(compact) {
    return compact
      ? { width: 600, minShown: 390, photoWidth: 600, inner: [118, 118], roots: [200, 320], fans: [278, 478], r: { core: 26, inner: 13, root: 20, fan: 13 }, hit: { core: 36, inner: 31, root: 32, fan: 31 }, gap: 6 }
      : { width: 1000, minShown: 880, photoWidth: 1100, inner: [182, 150], roots: [345, 262], fans: [462, 352], r: { core: 40, inner: 10, root: 17, fan: 11 }, hit: { core: 44, inner: 23, root: 26, fan: 23 }, gap: 6 };
  }
  const onEllipse = (rx, ry, angle) => ({ x: rx * Math.cos(angle), y: ry * Math.sin(angle) });
  // Smallest angle step at `angle` that keeps neighbours `spacing` apart on the ellipse (numeric, deterministic).
  function angleStep(rx, ry, angle, spacing) {
    let step = 0.01;
    const a = onEllipse(rx, ry, angle);
    while (step < Math.PI) { const b = onEllipse(rx, ry, angle + step); if (Math.hypot(a.x - b.x, a.y - b.y) >= spacing) break; step += 0.005; }
    return step;
  }
  // `members` to place: all if they fit, otherwise (slots - 1) of them and one "+N" node with the rest.
  function fitGroup(members, slots) {
    if (members.length <= slots) return { shown: members, more: [] };
    const keep = Math.max(0, slots - 1);
    return { shown: members.slice(0, keep), more: members.slice(keep) };
  }
  // expandInner: the main agent's own subagents (old service ones) are folded into one "+N" by default.
  // areas (id -> area key): agents of one work area stand next to each other; the biggest group is centred at the top.
  function eyeLayout(tree, { compact = false, expandInner = false, areas = {}, showAll = true } = {}) {
    const c = eyeConfig(compact), W = c.width, nodes = [], threads = [];
    const scale = c.photoWidth / EYE_PHOTO.width;
    const photo = { width: c.photoWidth, height: EYE_PHOTO.height * scale, pupil: EYE_PHOTO.pupil * scale, iris: EYE_PHOTO.iris * scale };
    if (!tree.core) return { width: W, height: 200, compact, nodes, threads, photo: null, minShown: c.minShown };
    const spacing = kind => 2 * c.hit[kind] + c.gap;
    // Positions relative to the pupil first; shifted into the view box at the end.
    nodes.push({ id: tree.core.id, agent: tree.core, x: 0, y: 0, r: c.r.core, hit: c.hit.core, role: 'core' });
    // Inner ring: the main agent's own subagents around the iris; a toggle ("+N" / "−") sits right below the pupil.
    const own = tree.coreChildren.map(item => item.agent);
    if (own.length) {
      const toggleId = `toggle:${tree.core.id}`;
      const below = onEllipse(...c.inner, Math.PI / 2);
      nodes.push({ id: toggleId, more: own, parentAgent: tree.core, toggle: true, expanded: expandInner, x: below.x, y: below.y, r: c.r.inner + 3, hit: c.hit.inner, role: 'more', parent: tree.core.id });
      threads.push({ from: tree.core.id, to: toggleId, kind: 'inner' });
      if (expandInner) {
        // Worst place of the ellipse (its short axis) decides how many fit.
        const step = Math.max(angleStep(...c.inner, Math.PI / 2, spacing('inner')), angleStep(...c.inner, 0, spacing('inner')));
        const slots = Math.max(1, Math.floor((2 * Math.PI) / step) - 1);
        const inner = fitGroup(own, slots);
        const items = [...inner.shown.map(agent => ({ agent })), ...(inner.more.length ? [{ more: inner.more }] : [])];
        // The ring starts after the toggle and goes round evenly.
        const gap = (2 * Math.PI) / (items.length + 1);
        items.forEach((item, i) => {
          const p = onEllipse(...c.inner, Math.PI / 2 + gap * (i + 1));
          const id = item.agent ? item.agent.id : `more:${tree.core.id}`;
          nodes.push(item.agent ? { id, agent: item.agent, x: p.x, y: p.y, r: c.r.inner, hit: c.hit.inner, role: 'inner', parent: tree.core.id }
            : { id, more: item.more, parentAgent: tree.core, x: p.x, y: p.y, r: c.r.inner + 3, hit: c.hit.inner, role: 'more', parent: tree.core.id });
          threads.push({ from: tree.core.id, to: id, kind: 'inner' });
        });
      }
    }
    // First circle: root agents, evenly around the eye starting at the top; their subagents fan out further on the same ray.
    const rank = new Map(AREAS.map((area, i) => [area.key, i]));
    const size = key => tree.branches.filter(b => areas[b.agent.id] === key).length;
    const order = b => { const key = areas[b.agent.id]; return key && size(key) > 1 ? [0, -size(key), rank.get(key) ?? 99] : [1, 0, 0]; };
    const roots = tree.branches.map((b, i) => ({ b, i, o: order(b) }))
      .sort((x, y) => x.o[0] - y.o[0] || x.o[1] - y.o[1] || x.o[2] - y.o[2] || x.i - y.i).map(item => item.b), N = roots.length;
    const firstKey = roots[0] && areas[roots[0].agent.id], lead = firstKey && size(firstKey) > 1 ? size(firstKey) : 1;
    let turn = (2 * Math.PI) / Math.max(N, 1), offset = -Math.PI / 2 - ((lead - 1) / 2) * turn;
    // Level by order of addition (owner, 7 Oct 2026): the earliest agents stand nearest the eye, newer ones further out.
    const born = new Map(tree.branches.map((b, i) => [b.agent.id, i]));
    const level = id => 0.84 + (0.3 * born.get(id)) / Math.max(N - 1, 1);
    // Root labels are centred SVG text with no wrap/collision-avoidance: near the top of the ellipse the
    // horizontal gap between neighbours is ≈ rx·turn, which shrinks below a label's width as N grows and the
    // labels start to overlap. Grow the ring (keeping its aspect ratio) until the tightest spot — the innermost
    // level, at the top — fits the widest expected label.
    {
      const labelSpacing = (compact ? 13 : 16) * (compact ? 8 : 7.5) + 16;
      const innerLevel = 0.84, rx0 = c.roots[0] * innerLevel, ry0 = c.roots[1] * innerLevel;
      const p1 = onEllipse(rx0, ry0, -Math.PI / 2), p2 = onEllipse(rx0, ry0, -Math.PI / 2 + turn);
      // N=1: turn=2π puts p2 on p1 up to float noise (~1e-14) → growth ~1e16 and a 4e17-tall map; no neighbour, no growth.
      const fit = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      const growth = N > 1 && fit > 1 ? Math.max(1, Math.min(8, labelSpacing / fit)) : 1;
      c.roots = [c.roots[0] * growth, c.roots[1] * growth];
    }
    roots.forEach(({ agent, twigs }, i) => {
      const angle = offset + turn * i;
      const p = onEllipse(c.roots[0] * level(agent.id), c.roots[1] * level(agent.id), angle);
      // 3D depth: newer agents are further away — smaller and hazier (owner, 7 Oct 2026).
      const depth = born.get(agent.id) / Math.max(N - 1, 1), scale = 1 - 0.36 * depth;
      nodes.push({ id: agent.id, agent, x: p.x, y: p.y, r: c.r.root, hit: c.hit.root, role: 'root', angle, depth, scale });
      threads.push({ from: tree.core.id, to: agent.id, kind: 'root' });
      if (!twigs.length) return;
      const span = N > 1 ? (2 * Math.PI / N) * 0.78 : Math.PI;
      const step = angleStep(...c.fans, angle, spacing('fan'));
      const slots = Math.max(1, Math.floor(span / step) + 1);
      if (showAll) {
        // Все подагенты видны (owner, 8 Oct 2026): переполнение раскладываем по концентрическим рядам на том же луче, без "+N".
        const all = twigs.map(item => item.agent);
        all.forEach((child, k) => {
          const row = Math.floor(k / slots);
          const inRow = Math.min(slots, all.length - row * slots);
          const col = k - row * slots;
          const a = angle + (col - (inRow - 1) / 2) * step;
          const rowR = 1 + row * 0.5;
          const q = onEllipse(c.fans[0] * rowR, c.fans[1] * rowR, a);
          nodes.push({ id: child.id, agent: child, x: q.x, y: q.y, r: c.r.fan, hit: c.hit.fan, role: 'fan', parent: agent.id, depth, scale });
          threads.push({ from: agent.id, to: child.id, kind: 'fan' });
        });
        return;
      }
      const group = fitGroup(twigs.map(item => item.agent), slots);
      const items = [...group.shown.map(child => ({ agent: child })), ...(group.more.length ? [{ more: group.more }] : [])];
      items.forEach((item, j) => {
        const a = angle + (j - (items.length - 1) / 2) * step;
        const q = onEllipse(...c.fans, a);
        const id = item.agent ? item.agent.id : `more:${agent.id}`;
        nodes.push(item.agent ? { id, agent: item.agent, x: q.x, y: q.y, r: c.r.fan, hit: c.hit.fan, role: 'fan', parent: agent.id, depth, scale }
          : { id, more: item.more, parentAgent: agent, x: q.x, y: q.y, r: c.r.fan + 3, hit: c.hit.fan, role: 'more', parent: agent.id, depth, scale });
        threads.push({ from: agent.id, to: id, kind: 'fan' });
      });
    });
    // View box: height from the outermost nodes (+ labels) and the photo. With showAll the width grows to the real extent too, so no one is clipped.
    const label = 30;
    const nodeHalf = n => n.role === 'root' ? Math.max(n.hit, 64) : n.hit;
    const photoL = -EYE_PHOTO.cx * scale, photoR = (EYE_PHOTO.width - EYE_PHOTO.cx) * scale;
    const photoT = -EYE_PHOTO.cy * scale, photoB = (EYE_PHOTO.height - EYE_PHOTO.cy) * scale;
    let left, right;
    if (showAll) {
      left = Math.min(photoL, ...nodes.map(n => n.x - nodeHalf(n))) - 10;
      right = Math.max(photoR, ...nodes.map(n => n.x + nodeHalf(n))) + 10;
    } else {
      for (const n of nodes) { const half = nodeHalf(n); n.x = Math.max(half - W / 2, Math.min(W / 2 - half, n.x)); }   // keep the name label inside
      left = -W / 2; right = W / 2;
    }
    const top = Math.min(photoT, ...nodes.map(n => n.y - n.hit)) - 10;
    const bottom = Math.max(photoB, ...nodes.map(n => n.y + n.hit + (n.role === 'root' || n.role === 'core' ? label : 0))) + 10;
    const cx = -left, cy = -top;
    for (const n of nodes) { n.x = Math.round((n.x + cx) * 10) / 10; n.y = Math.round((n.y + cy) * 10) / 10; }
    const at = new Map(nodes.map(n => [n.id, n]));
    for (const t of threads) {
      const a = at.get(t.from), b = at.get(t.to);
      // Start at the pupil edge; a slight bend makes the threads look woven, not ruled.
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
      const start = a.role === 'core' ? photo.pupil * 0.9 : a.r * (a.scale || 1), end = b.r * (b.scale || 1);
      const x1 = a.x + ux * start, y1 = a.y + uy * start, x2 = b.x - ux * end, y2 = b.y - uy * end;
      const bend = (t.kind === 'root' ? 0.08 : 0.05) * len;
      const qx = (x1 + x2) / 2 - uy * bend, qy = (y1 + y2) / 2 + ux * bend;
      t.d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    }
    return { width: Math.round(right - left), height: Math.round(bottom - top), compact, cx, cy, nodes, threads, minShown: c.minShown,
      photo: { ...photo, x: cx - EYE_PHOTO.cx * scale, y: cy - EYE_PHOTO.cy * scale } };
  }
  // ---------- "Matrix" rain behind the tree (pure plan + step for tests; drawing in the browser) ----------
  // Only digits and short Linux commands (owner, 6 Oct 2026); every command reads top-down in its column.
  const GLYPHS = '0123456789';
  const COMMANDS = ['su', 'ls', 'cd', 'pwd', 'cat', 'top', 'ps', 'df', 'du', 'rm', 'cp', 'mv', 'ssh', 'git', 'vim', 'grep', 'sudo', 'kill', 'ping', 'curl', 'chmod', 'echo', 'exit', 'man', 'tar', 'ip', 'who', 'ln', 'awk', 'sed', 'env', 'mkdir', 'free', 'tail', 'less', 'find', 'nano', 'wget', 'date', 'id'];
  // A column's text: commands and digit groups separated by one empty cell, e.g. "ls 42 grep 7 cd".
  function columnText(rand, length = 48) {
    let text = '';
    while (text.length < length) text += (rand() < 0.55 ? COMMANDS[Math.floor(rand() * COMMANDS.length)] : String(Math.floor(rand() * 10 ** (1 + Math.floor(rand() * 3))))) + ' ';
    return text;
  }
  // Depth layers: far (small, dim, slow) -> near (bigger, brighter, faster). Phones: fewer columns, lower fps.
  function matrixPlan({ width, height, reducedMotion = false }) {
    const phone = width < 700;
    const layers = [
      { font: phone ? 11 : 12, alpha: 0.45, speed: 0.55, gap: phone ? 1.9 : 1.15 },
      { font: phone ? 14 : 16, alpha: 0.75, speed: 0.8, gap: phone ? 2.2 : 1.35 },
      { font: phone ? 17 : 20, alpha: 1, speed: 1.1, gap: phone ? 2.8 : 1.9 },
    ];
    const columns = layers.map(layer => Math.max(1, Math.floor(width / (layer.font * layer.gap))));
    // Internal canvas resolution below 1 (stretched by CSS): a quarter to a third of the pixels to fill per frame.
    return { phone, layers, columns, total: columns.reduce((a, b) => a + b, 0), fps: 20, idleFps: 8, idleAfterMs: 90_000, scale: phone ? 0.5 : 0.6, static: Boolean(reducedMotion), rows: Math.ceil(height / 11) };
  }
  // Deterministic generator (seeded), so tests and the static frame are reproducible.
  function seeded(seed = 1) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 100000) / 100000; }; }
  function createRain(plan, { width, height, seed = 7 } = {}) {
    const rand = seeded(seed), drops = [];
    plan.layers.forEach((layer, l) => {
      for (let i = 0; i < plan.columns[l]; i++) drops.push({ layer: l, font: layer.font, x: Math.round((i + rand() * 0.6) * width / plan.columns[l]), y: rand() * height * 1.2 - height * 0.2, speed: layer.speed * (0.6 + rand() * 0.8), length: 8 + Math.floor(rand() * 18), seed: Math.floor(rand() * 1e6), text: columnText(rand) });
    });
    return { drops, width, height, rand, glyphs: GLYPHS };
  }
  // Advance by dt seconds; a drop that left the bottom restarts above the top with a new length.
  function stepRain(rain, plan, dt) {
    for (const drop of rain.drops) {
      const font = plan.layers[drop.layer].font;
      drop.y += drop.speed * font * 9 * dt;
      if (drop.y - drop.length * font > rain.height) { drop.y = -rain.rand() * rain.height * 0.3; drop.length = 8 + Math.floor(rain.rand() * 18); drop.seed = Math.floor(rain.rand() * 1e6); drop.text = columnText(rain.rand); }
    }
    return rain;
  }
  // Characters stay in place on the screen (as in the film): the cell row picks the character of the column text,
  // so a command reads top-down while the bright head moves over it. Empty cells separate the words.
  function glyphAt(rain, drop, k) {
    const row = Math.floor(drop.y / drop.font) - k, text = drop.text;
    return text[((row % text.length) + text.length) % text.length];
  }
  // Work areas (owner, 7 Oct 2026): who works on what — from the task board (executor = first word of the agent's title).
  // Agents of one area are tied by a coloured dashed thread and listed in the legend («YouTube: медиа-агент · маркетолог · CR-1»).
  const AREAS = [
    { key: 'youtube', name: 'YouTube', re: /youtube|ютуб|озвучк|канал|дубляж|google ads/i },
    { key: 'social', name: 'Соцсети', re: /instagram|facebook|meta|соцсет|соцкоманд/i },
    { key: 'vps2', name: 'VPS2', re: /vps2|втор(ой|ого|ом) vps/i },
    { key: 'web', name: 'Веб и Android', re: /веб|android|apk|вкладк|pwa|приложени/i },
  ];
  const ACTIVE_TASK = { running: 0, preparing: 1, blocked: 2 };
  const firstWord = text => String(text || '').trim().split(/\s*[—·]\s*|\s+/)[0].toLowerCase();
  const areaOf = text => AREAS.find(area => area.re.test(text || '')) || null;
  // Доступ к серверу 2 (VPS2, owner, 8 Oct 2026): сквозной признак, не рабочая область. VPS2 — отдельная сеть администратора,
  // её главный агент — Леонид (в ростере VPS1 его нет). Агенты VPS1 из списка имеют мост в эту сеть; значок висит у каждого.
  // Список — явный (не regex по задачам): это знание координатора, расширять по слову владельца. id надёжнее имени, имя — запасной ключ.
  const VPS2_ACCESS = {
    leader: 'Леонид',
    ids: new Set(['ses_agent_main_noa0d6803e5828e4c586fa6fd44ef1a8']), // связной · второй VPS
    names: [/марина/i],
  };
  const hasVps2Access = agent => !!agent && (VPS2_ACCESS.ids.has(agent.id) || VPS2_ACCESS.names.some(re => re.test(agent.title || '')));
  function workAreas(listed, tasks = []) {
    const out = {};
    const sessions = listed?.sessions || [];
    // A subagent coordinating a direction (e.g. «Организатор соцсетей») belongs to that direction too (owner, 8 Oct 2026):
    // include subagents, not just top-level agents, so a social coordinator is threaded to Соцсети, not left a loose dot.
    // Area is taken from the subagent's own title/task match first, then inherited from its parent agent's area.
    const byId = new Map(sessions.map(item => [item.id, item]));
    const agents = sessions.filter(item => ['agent', 'subagent'].includes(item.kind));
    const inherited = agent => {
      let node = agent, guard = 0;
      while (node && node.parent_id && guard++ < 8) { node = byId.get(node.parent_id); if (node) { const a = areaOf(node.title); if (a) return a; } }
      return null;
    };
    for (const agent of agents) {
      const name = firstWord(agent.title);
      const mine = tasks.filter(task => task && task.status in ACTIVE_TASK && firstWord(task.executor) === name)
        .sort((a, b) => ACTIVE_TASK[a.status] - ACTIVE_TASK[b.status]);
      const area = mine.map(task => areaOf(task.title)).find(Boolean) || areaOf(agent.title) || (agent.parent_id ? inherited(agent) : null);
      if (area || mine.length) out[agent.id] = { area: area?.key || null, areaName: area?.name || '', tasks: mine.map(task => ({ title: task.title, status: task.status })) };
    }
    return out;
  }

  window.NoaAgentTree = { workAreas, AREAS, VPS2_ACCESS, hasVps2Access, bulbState, buildTree, eyeLayout, EYE_PHOTO, responsibility, STATE_TEXT, matrixPlan, createRain, stepRain, GLYPHS, COMMANDS, glyphAt };
  // Chat tabs: a background tab gets +1 unread each time its agent finishes a turn (running → idle); the active tab is read.
  function nextUnread(previous, activities, open, active, unread) {
    const result = {};
    for (const id of open) {
      if (id === active) continue;
      const count = (unread[id] || 0) + (previous?.[id] === true && activities?.[id] === false ? 1 : 0);
      if (count) result[id] = Math.min(count, 99);
    }
    return result;
  }
  window.NoaChatTabs = { nextUnread };
  // Images in agent replies: markdown ![caption](/api/chat/files/<uuid>) — ONLY this server's own file address;
  // any other image (external URL, other path) stays plain text and is never loaded (no tracking, no spoofing).
  const OWN_IMAGE = /!\[([^\]\n]{0,200})\]\((\/api\/chat\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/g;
  function imageParts(text) {
    const parts = []; let offset = 0;
    for (const match of String(text || '').matchAll(OWN_IMAGE)) {
      if (match.index > offset) parts.push({ type: 'text', text: text.slice(offset, match.index) });
      parts.push({ type: 'image', alt: match[1], src: match[2] });
      offset = match.index + match[0].length;
    }
    if (offset < String(text || '').length) parts.push({ type: 'text', text: String(text).slice(offset) });
    return parts;
  }
  window.NoaChatImages = { imageParts };

  // ---------- Markdown of agent replies (pure; a tree of plain nodes, never HTML) ----------
  // Blocks: ``` code ```, # / ## / ### headings, > quotes, - / 1. lists (two levels), | tables |, ---, paragraphs.
  // Inline: `code`, own images, [text](https://…), bare https://… (trailing ).,;:!?*_`'"» are not part of the address),
  // **bold** / __bold__, *italic* / _italic_, ~~strike~~. Node types: text, br, code, b, i, s, link, img.
  const TRAIL = /[)\].,;:!?*_`'"»]+$/;
  const INLINE = [
    ['code', /`([^`\n]+)`/],
    ['img', /!\[([^\]\n]{0,200})\]\((\/api\/chat\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/],
    ['link', /\[([^\]\n]+)\]\((https?:\/\/[^\s<>()"']+)\)/],
    ['b', /\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__/],
    ['s', /~~(?=\S)([\s\S]*?\S)~~/],
    ['i', /(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])/],
    ['url', /https?:\/\/[^\s<>]+/],
  ];
  function inline(text, depth = 0) {
    const out = [];
    let rest = String(text || '');
    while (rest) {
      let best = null;
      for (const [type, re] of INLINE) {
        if (depth > 4 && type !== 'code' && type !== 'url') continue;
        const m = re.exec(rest);
        if (m && (!best || m.index < best.m.index)) best = { type, m };
      }
      if (!best) { pushText(out, rest); break; }
      const { type, m } = best;
      let used = m[0];
      if (m.index) pushText(out, rest.slice(0, m.index));
      if (type === 'code') out.push({ t: 'code', v: m[1] });
      else if (type === 'img') out.push({ t: 'img', alt: m[1], src: m[2] });
      else if (type === 'link') out.push({ t: 'link', href: m[2], c: inline(m[1], depth + 1).filter(n => n.t !== 'link') });
      else if (type === 'url') { used = m[0].replace(TRAIL, ''); out.push({ t: 'link', href: used, c: [{ t: 'text', v: used }] }); }
      else out.push({ t: type, c: inline(m[1] ?? m[2], depth + 1) });
      rest = rest.slice(m.index + used.length);
    }
    return out;
  }
  function pushText(out, value) {
    value.split('\n').forEach((part, i) => {
      if (i) out.push({ t: 'br' });
      if (!part) return;
      const last = out[out.length - 1];
      if (last?.t === 'text') last.v += part; else out.push({ t: 'text', v: part });
    });
  }
  const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
  function markdown(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n'), blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
      if (fence) {
        const body = []; i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
        i++; blocks.push({ t: 'pre', lang: fence[1], v: body.join('\n') }); continue;
      }
      const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading) { blocks.push({ t: 'h', level: Math.min(3, heading[1].length), c: inline(heading[2]) }); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ t: 'hr' }); i++; continue; }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        const head = cells(line), rows = []; i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        blocks.push({ t: 'table', head: head.map(cell => inline(cell)), rows: rows.map(row => head.map((_, k) => inline(row[k] ?? ''))) }); continue;
      }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
        blocks.push({ t: 'quote', c: markdown(body.join('\n')) }); continue;
      }
      const item = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
      if (item.test(line)) {
        const ordered = /\d/.test(item.exec(line)[2]), items = [];
        while (i < lines.length && item.test(lines[i])) {
          const [, indent, mark, body] = item.exec(lines[i]);
          if (/\d/.test(mark) !== ordered && indent.length < 2) break;
          const parts = [body]; i++;
          // Continuation lines (indented, not a new item) belong to the item.
          while (i < lines.length && lines[i].trim() && !item.test(lines[i]) && /^\s{2,}/.test(lines[i])) parts.push(lines[i++].trim());
          items.push({ level: indent.replace(/\t/g, '  ').length >= 2 ? 1 : 0, n: ordered ? parseInt(mark, 10) : null, c: inline(parts.join('\n')) });
        }
        blocks.push({ t: ordered ? 'ol' : 'ul', items }); continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) && !/^\s*>/.test(lines[i]) && !item.test(lines[i]) && !(/^\s*\|.*\|\s*$/.test(lines[i]) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || ''))) para.push(lines[i++]);
      blocks.push({ t: 'p', c: inline(para.join('\n')) });
    }
    return blocks;
  }
  // The reply as seen on the screen, without Markdown marks — for «⧉ Копировать» under the message (Android: Markdown.plain).
  const plainInline = nodes => nodes.map(n => n.t === 'text' || n.t === 'code' ? n.v : n.t === 'br' ? '\n' : n.t === 'img' ? n.alt
    : n.t === 'link' ? (label => label === n.href ? label : `${label} (${n.href})`)(plainInline(n.c)) : plainInline(n.c || [])).join('');
  function plainBlocks(blocks) {
    return blocks.map(b => {
      if (b.t === 'p' || b.t === 'h') return plainInline(b.c);
      if (b.t === 'pre') return b.v;
      if (b.t === 'hr') return '—';
      if (b.t === 'quote') return plainBlocks(b.c);
      if (b.t === 'table') return [b.head, ...b.rows].map(row => row.map(plainInline).join('\t')).join('\n');
      let n = b.items.find(item => item.n != null)?.n ?? 1;
      return b.items.map(item => { const line = '  '.repeat(item.level) + (b.t === 'ol' ? `${item.n ?? n}. ` : '• ') + plainInline(item.c); n = (item.n ?? n) + 1; return line; }).join('\n');
    }).join('\n\n');
  }
  const plain = text => plainBlocks(markdown(text)).trim();
  window.NoaMarkdown = { markdown, inline, plain };

  // ---------- Rendering (browser only) ----------
  const canvas = document.querySelector('#agent-tree-canvas');
  const total = document.querySelector('#tree-total');
  const green = document.querySelector('#tree-green');
  const red = document.querySelector('#tree-red');
  const status = document.querySelector('#agent-tree-status');
  const live = document.querySelector('.tree-live');
  if (!canvas) return;
  // Atmosphere/weather module (owner, 25 Oct 2026 — final call via координатор: NOT tied to any visual
  // theme, off by default everywhere incl. «Гео» — "показы и в geo не должно быть"). A separate
  // toggle (#atmo-toggle, index.html) controls it independently of the theme selector; state in
  // localStorage so it survives reloads. On: city photo + weather layer on top of whichever theme
  // is active (matrix/geo/brazilpasport). Off: fully torn down — nothing left in the DOM.
  const ATMO_KEY = 'noa-atmo-enabled';
  const readAtmoEnabled = () => { try { return localStorage.getItem(ATMO_KEY) === '1'; } catch { return false; } };
  let atmoScene = null;
  function setAtmoEnabled(enabled) {
    try { localStorage.setItem(ATMO_KEY, enabled ? '1' : '0'); } catch {}
    if (enabled && !atmoScene) atmoScene = startGeoScene(canvas.closest('.geo-scene'));
    else if (!enabled && atmoScene) { atmoScene.destroy(); atmoScene = null; }
  }
  window.noaAtmo = { set: setAtmoEnabled, get: readAtmoEnabled };
  if (readAtmoEnabled()) setAtmoEnabled(true);
  const atmoToggle = document.getElementById('atmo-toggle');
  if (atmoToggle) {
    atmoToggle.checked = readAtmoEnabled();
    atmoToggle.addEventListener('change', () => setAtmoEnabled(atmoToggle.checked));
  }
  let matrixScene = null;
  function syncThemeScene() {
    const isMatrix = document.documentElement.dataset.theme === 'matrix';
    if (isMatrix && !matrixScene) matrixScene = startMatrix(canvas.closest('.agent-tree'));
    else if (!isMatrix && matrixScene) { matrixScene.destroy(); matrixScene = null; }
  }
  syncThemeScene();
  new MutationObserver(syncThemeScene).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const NS = 'http://www.w3.org/2000/svg';
  const el = (name, attrs = {}) => { const node = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); return node; };
  const short = (text, max) => (text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text);
  const tip = document.createElement('div');
  tip.className = 'tree-tip'; tip.hidden = true; tip.setAttribute('role', 'dialog'); tip.setAttribute('aria-live', 'polite');
  canvas.style.position = 'relative';
  canvas.append(tip);
  const details = new Map();   // id -> { at, text } responsibility cache (instructions are fetched on first click)
  let openId = null, lastData = null, expandInner = false;
  // Интерактивная карта (owner, 8 Oct 2026): перетаскивание и масштаб всего «ока» без сторонних библиотек.
  // view сохраняется между перерисовками (опрос/ресайз), поэтому выбранный масштаб не сбрасывается.
  const view = { k: 1, tx: 0, ty: 0 };
  let curMap = null, curViewport = null, justDragged = false;
  function clampView() {
    if (!curMap) return;
    view.k = Math.max(1, Math.min(6, view.k));
    const minTx = curMap.width * (1 - view.k), minTy = curMap.height * (1 - view.k);
    view.tx = view.k <= 1 ? 0 : Math.max(minTx, Math.min(0, view.tx));
    view.ty = view.k <= 1 ? 0 : Math.max(minTy, Math.min(0, view.ty));
  }
  function applyView() {
    clampView();
    if (curViewport) curViewport.setAttribute('transform', `translate(${view.tx.toFixed(2)} ${view.ty.toFixed(2)}) scale(${view.k.toFixed(4)})`);
  }
  // Масштаб «к точке»: точка под курсором/пальцем остаётся на месте (координаты уже в единицах viewBox).
  function zoomAt(pvx, pvy, k1) {
    const k0 = view.k;
    k1 = Math.max(1, Math.min(6, k1));
    view.tx = pvx - (k1 / k0) * (pvx - view.tx);
    view.ty = pvy - (k1 / k0) * (pvy - view.ty);
    view.k = k1;
    applyView();
  }
  function zoomBy(factor) { if (curMap) zoomAt(curMap.width / 2, curMap.height / 2, view.k * factor); }
  function resetView() { view.k = 1; view.tx = 0; view.ty = 0; applyView(); }

  async function responsibilityOf(agent) {
    const cached = details.get(agent.id);
    if (cached && Date.now() - cached.at < 300_000) return cached.text;
    let instructions = '';
    try {
      const response = await fetch(`/api/chat/agents/settings?session_id=${encodeURIComponent(agent.id)}`);
      if (response.ok) instructions = (await response.json())?.settings?.instructions || '';
    } catch {}
    const text = responsibility(agent, instructions);
    details.set(agent.id, { at: Date.now(), text });
    return text;
  }
  function closeTip() { tip.hidden = true; openId = null; canvas.querySelectorAll('.bulb.selected').forEach(node => node.classList.remove('selected')); }
  // Second click opens the chat (a chat tab since 0.7.1).
  function openChat(agent) { closeTip(); if (window.noaOpenAgent) window.noaOpenAgent(agent.id); }
  const firstWordTitle = title => String(title || 'Агент').trim().split(/\s*[—·]\s*|\s+/)[0];
  const TASK_STATUS = { running: 'в работе', preparing: 'подготовка', blocked: 'заблокировано' };
  const legend = document.createElement('div');
  legend.className = 'eye-areas'; legend.setAttribute('aria-label', 'Кто над каким направлением работает');
  canvas.before(legend);
  // Кнопки масштаба (owner, 8 Oct 2026): «+», «−» и «показать всех» в углу карты.
  const zoomCtl = document.createElement('div');
  zoomCtl.className = 'eye-zoom';
  const mkZoomBtn = (text, label, fn) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text; b.title = label; b.setAttribute('aria-label', label);
    b.addEventListener('click', event => { event.stopPropagation(); fn(); });
    return b;
  };
  zoomCtl.append(
    mkZoomBtn('+', 'Приблизить', () => zoomBy(1.3)),
    mkZoomBtn('−', 'Отдалить', () => zoomBy(1 / 1.3)),
    mkZoomBtn('⤢', 'Показать всех', resetView)
  );
  canvas.append(zoomCtl);
  const engineName = agent => (agent.engine === 'claude' ? 'Claude Code' : 'OpenCode');
  async function showTip(agent, group) {
    openId = agent.id;
    canvas.querySelectorAll('.bulb.selected').forEach(node => node.classList.remove('selected'));
    group.classList.add('selected');
    const state = bulbState(agent, lastData?.activities);
    tip.replaceChildren();
    const title = document.createElement('strong'); title.textContent = agent.title || 'Агент';
    const meta = document.createElement('div'); meta.className = 'tree-tip-meta';
    meta.textContent = `${STATE_TEXT[state]}${state === 'on' && backgroundIds.includes(agent.id) ? ' · фон (скрипты агента, без хода claude)' : ''} · ${engineName(agent)}${agent.parent_id ? ' · подагент' : agent.id === lastData?.sessions?.main_id ? ' · главный агент (зрачок)' : ''}`;
    const duty = document.createElement('p'); duty.className = 'tree-tip-duty'; duty.textContent = 'Загружаю зону ответственности…';
    const actions = document.createElement('div'); actions.className = 'tree-tip-actions';
    const go = document.createElement('button'); go.type = 'button'; go.textContent = 'Открыть чат';
    go.addEventListener('click', event => { event.stopPropagation(); openChat(agent); });
    const hint = document.createElement('span'); hint.textContent = 'или нажмите на лампочку ещё раз';
    actions.append(go, hint);
    tip.append(title, meta);
    const work = lastData?.work?.[agent.id];
    if (work?.tasks?.length) {
      const now = document.createElement('div'); now.className = `tree-tip-work${work.area ? ' area-' + work.area : ''}`;
      now.textContent = `${work.areaName ? '▶ ' + work.areaName + ' · ' : ''}Сейчас: ${work.tasks.map(task => task.title + (task.status === 'running' ? '' : ` (${TASK_STATUS[task.status]})`)).join('; ')}`;
      tip.append(now);
    }
    tip.append(duty, actions);
    tip.hidden = false;
    place(group);
    const text = await responsibilityOf(agent);
    if (openId === agent.id) { duty.textContent = text ? `Зона ответственности: ${text}` : 'Зона ответственности не указана — её можно задать в ⚙ настройках агента (поле «Инструкции»).'; place(group); }
  }
  // "+N": the subagents that did not fit, as a list (tap one — its card, tap again — its chat).
  function showMore(node, group) {
    openId = node.id;
    canvas.querySelectorAll('.bulb.selected').forEach(item => item.classList.remove('selected'));
    group.classList.add('selected');
    tip.replaceChildren();
    const title = document.createElement('strong'); title.textContent = `Ещё ${node.more.length} · подагенты: ${node.parentAgent?.title || 'агент'}`;
    const list = document.createElement('div'); list.className = 'eye-more-list';
    for (const agent of node.more) {
      const state = bulbState(agent, lastData?.activities);
      const item = document.createElement('button'); item.type = 'button'; item.className = `eye-more-item ${state}`;
      const dot = document.createElement('span'); dot.className = 'eye-dot'; dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span'); name.textContent = agent.title || 'Агент';
      item.append(dot, name); item.setAttribute('aria-label', `${agent.title || 'Агент'} · ${STATE_TEXT[state]}`);
      item.addEventListener('click', event => { event.stopPropagation(); if (openId === agent.id) openChat(agent); else showTip(agent, group); });
      list.append(item);
    }
    tip.append(title, list);
    tip.hidden = false;
    place(group);
  }
  function place(group) {
    const box = canvas.getBoundingClientRect(), bulb = group.querySelector('.hit').getBoundingClientRect();
    const tipWidth = Math.min(300, box.width - 16);
    tip.style.width = tipWidth + 'px';
    let left = bulb.left - box.left + canvas.scrollLeft + bulb.width / 2 - tipWidth / 2;
    left = Math.max(canvas.scrollLeft + 8, Math.min(left, canvas.scrollLeft + box.width - tipWidth - 8));
    const below = bulb.bottom - box.top + canvas.scrollTop + 10;
    const above = bulb.top - box.top + canvas.scrollTop - tip.offsetHeight - 10;
    tip.style.left = left + 'px';
    tip.style.top = (above > canvas.scrollTop + 4 ? above : below) + 'px';
  }

  const PHOTO_URL = '/agent-eye.webp?v=2';
  function render(data) {
    const tree = buildTree(data.sessions);
    if (!tree.core) { status.textContent = 'Агенты пока не зарегистрированы.'; return; }
    const areaKeys = Object.fromEntries(Object.entries(data.work || {}).filter(([, w]) => w.area).map(([id, w]) => [id, w.area]));
    const map = eyeLayout(tree, { compact: (canvas.clientWidth || 1000) < 700, expandInner, areas: areaKeys });
    const svg = el('svg', { viewBox: `0 0 ${map.width} ${map.height}`, role: 'img', 'aria-label': 'Око сети: зрачок — главный агент, нити — агенты и подагенты', class: `eye ${map.compact ? 'compact' : 'wide'}` });
    // «Contain»: svg вписывается по ширине холста, высота — по пропорции карты. Так все агенты видны сразу (k=1),
    // а соотношение viewBox↔пиксели одинаково по осям — расчёт точки под курсором остаётся простым (map.width / rect.width).
    const boxW = canvas.clientWidth || 1000;
    svg.setAttribute('width', boxW);
    svg.setAttribute('height', Math.round(boxW * Math.min(map.height / map.width, 6) || boxW));   // guard: a broken layout must not grow the section to Chrome's 33M px limit
    // Подписи не мельче ~9 px на экране (координатор 08.11): на телефоне выросшее кольцо сжимается в узкий холст (1540 → 366 px),
    // и 14px в единицах viewBox становились 3–4 px. Шрифт подписи = max(CSS, нужный экранный размер × единиц на пиксель / масштаб глубины).
    const unitsPerPx = map.width / boxW;
    const labelSize = (cssPx, screenPx, scale = 1) => Math.max(cssPx, screenPx * unitsPerPx / scale);
    const defs = el('defs');
    defs.innerHTML = `
      <radialGradient id="tree-on" cx="38%" cy="32%"><stop offset="0%" stop-color="#f4fff8"/><stop offset="40%" stop-color="#8cf5b8"/><stop offset="100%" stop-color="#1c8a4c"/></radialGradient>
      <radialGradient id="tree-off" cx="38%" cy="32%"><stop offset="0%" stop-color="#ffe2dc"/><stop offset="45%" stop-color="#e8685a"/><stop offset="100%" stop-color="#8a2a20"/></radialGradient>
      <radialGradient id="tree-wait" cx="38%" cy="32%"><stop offset="0%" stop-color="#fffbe6"/><stop offset="45%" stop-color="#f6d35b"/><stop offset="100%" stop-color="#a77a12"/></radialGradient>
      <radialGradient id="tree-halo"><stop offset="0%" stop-color="#7dffb0" stop-opacity=".55"/><stop offset="100%" stop-color="#7dffb0" stop-opacity="0"/></radialGradient>
      <radialGradient id="pupil-on"><stop offset="0%" stop-color="#eafff1" stop-opacity=".95"/><stop offset="35%" stop-color="#5dff9a" stop-opacity=".75"/><stop offset="100%" stop-color="#00ff66" stop-opacity="0"/></radialGradient>
      <radialGradient id="pupil-off"><stop offset="0%" stop-color="#ffe6e1" stop-opacity=".9"/><stop offset="35%" stop-color="#ff4a3a" stop-opacity=".7"/><stop offset="100%" stop-color="#ff2a1a" stop-opacity="0"/></radialGradient>
      <radialGradient id="pupil-wait"><stop offset="0%" stop-color="#fffbe6" stop-opacity=".9"/><stop offset="35%" stop-color="#f6d35b" stop-opacity=".7"/><stop offset="100%" stop-color="#f6d35b" stop-opacity="0"/></radialGradient>
      <radialGradient id="eye-fade" cx="50%" cy="50%" r="50%"><stop offset="55%" stop-color="#fff"/><stop offset="100%" stop-color="#000"/></radialGradient>
      <mask id="eye-mask" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#eye-fade)"/></mask>`;
    svg.append(defs);
    // Вся рисуемая часть — внутри viewport: его transform двигает и масштабирует «око» (defs остаются на svg).
    const viewport = el('g', { class: 'eye-viewport' });
    // The photo: its pupil sits exactly under the main agent's bulb; edges fade into the backdrop via eye-mask.
    const p = map.photo;
    viewport.append(el('image', { href: PHOTO_URL, x: p.x.toFixed(1), y: p.y.toFixed(1), width: p.width, height: p.height.toFixed(1), preserveAspectRatio: 'none', mask: 'url(#eye-mask)', class: 'eye-photo' }));
    const byId = new Map(map.nodes.map(n => [n.id, n]));
    const stateOf = node => (node.agent ? bulbState(node.agent, data.activities) : node.more.some(agent => bulbState(agent, data.activities) === 'on') ? 'on' : 'off');
    // Threads: lit with a running pulse towards working agents, dim towards the others.
    const threads = el('g', { class: 'eye-threads' });
    for (const t of map.threads) {
      const live = stateOf(byId.get(t.to)) === 'on';
      threads.append(el('path', { class: `eye-thread ${t.kind}${live ? ' live' : ''}`, d: t.d }));
      if (live && !reducedMotion()) {
        const pulse = el('circle', { class: 'eye-pulse', r: t.kind === 'root' ? 4.5 : 3.5 });
        const motion = el('animateMotion', { dur: t.kind === 'root' ? '1.8s' : '1.3s', repeatCount: 'indefinite', path: t.d });
        pulse.append(motion); threads.append(pulse);
      }
    }
    viewport.append(threads);
    // Work areas (owner, 7 Oct 2026): agents of one area stand side by side inside one glowing capsule of the area colour.
    const work = data.work || {};
    const groups = new Map();
    for (const n of map.nodes) { const area = n.agent && work[n.agent.id]?.area; if (area) { if (!groups.has(area)) groups.set(area, []); groups.get(area).push(n); } }
    // Neighbours of one area are joined by a dashed line of the area colour, bulb edge to bulb edge.
    const chains = el('g', { class: 'eye-area-chains' });
    for (const [area, nodes] of groups) {
      const ring = nodes.filter(n => n.role === 'root');
      for (let k = 1; k < ring.length; k++) {
        const a = ring[k - 1], b = ring[k], len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, gap = a.r * (a.scale || 1) + 6, gapB = b.r * (b.scale || 1) + 6;
        chains.append(el('line', { class: `eye-area-chain area-${area}`, x1: (a.x + ux * gap).toFixed(1), y1: (a.y + uy * gap).toFixed(1), x2: (b.x - ux * gapB).toFixed(1), y2: (b.y - uy * gapB).toFixed(1) }));
      }
    }
    viewport.append(chains);
    legend.replaceChildren();
    for (const area of AREAS) {
      const nodes = groups.get(area.key);
      if (!nodes) continue;
      const chip = document.createElement('span'); chip.className = `eye-area-chip area-${area.key}`;
      const label = document.createElement('b'); label.textContent = `▶ ${area.name}: `;
      chip.append(label, nodes.map(n => firstWordTitle(n.agent.title)).join(' · '));
      legend.append(chip);
    }
    // Доступ к серверу 2 (owner, 8 Oct 2026): отдельная строка-мост — кто из агентов VPS1 имеет доступ в сеть VPS2 (главный — Леонид).
    const vps2Agents = map.nodes.filter(n => n.agent && hasVps2Access(n.agent));
    if (vps2Agents.length) {
      const chip = document.createElement('span'); chip.className = 'eye-area-chip vps2-access';
      const label = document.createElement('b'); label.textContent = `⇄ Доступ к серверу 2 (сеть VPS2, главный — ${VPS2_ACCESS.leader}): `;
      chip.append(label, vps2Agents.map(n => firstWordTitle(n.agent.title)).join(' · '));
      legend.append(chip);
    }
    legend.hidden = !legend.childElementCount;
    let running = 0;
    const counted = new Set();
    const labelBlocks = [];
    let coreLabel = null;
    // Far agents first, so the near ones overlap them.
    for (const node of [...map.nodes].sort((a, b) => (b.depth || 0) - (a.depth || 0))) {
      const state = stateOf(node);
      if (node.agent) { counted.add(node.agent.id); if (state === 'on') running++; }
      else for (const agent of node.more) { counted.add(agent.id); if (bulbState(agent, data.activities) === 'on') running++; }
      const name = node.agent ? (node.agent.title || 'Агент') : `ещё ${node.more.length}`;
      const g = el('g', { class: `bulb ${state} ${node.role}${openId === node.id ? ' selected' : ''}`, tabindex: '0', role: 'button',
        'aria-label': node.agent ? `${name} · ${STATE_TEXT[state]} · нажмите: описание, ещё раз — чат` : node.toggle ? `Подагенты ${node.parentAgent?.title || ''}: ${node.more.length} · нажмите — ${node.expanded ? 'свернуть' : 'показать'}` : `Ещё ${node.more.length} подагентов · нажмите — список` });
      const titleTag = el('title'); titleTag.textContent = node.agent ? `${name} · ${STATE_TEXT[state]}` : node.more.map(agent => agent.title).join(', ');
      g.append(titleTag);
      if (node.role === 'core') {
        // The pupil itself: a glow over the photo's pupil (green working, red not, yellow waiting); pulses in steps.
        g.append(el('circle', { class: 'pupil-glow', cx: node.x, cy: node.y, r: p.pupil * 1.9, fill: `url(#pupil-${state === 'on' ? 'on' : state === 'wait' ? 'wait' : 'off'})` }));
        g.append(el('circle', { class: 'pupil-ring', cx: node.x, cy: node.y, r: p.pupil * 0.95 }));
        g.append(el('circle', { class: 'pupil-core', cx: node.x, cy: node.y, r: Math.max(6, p.pupil * 0.22) }));
        const coreFs = labelSize(map.compact ? 17 : 15, 11);
        const label = el('text', { class: 'bulb-label core', x: node.x, y: node.y + p.iris + 7 + coreFs }); label.style.fontSize = `${coreFs.toFixed(1)}px`; label.textContent = node.agent.title || 'Главный агент';
        g.append(label);
        coreLabel = label;
      } else {
        if (state === 'on') g.append(el('circle', { class: 'halo', cx: node.x, cy: node.y, r: node.r * 2.4, fill: 'url(#tree-halo)' }));
        const ringArea = node.agent && work[node.agent.id]?.area;
        if (ringArea) g.append(el('circle', { class: `area-ring area-${ringArea}`, cx: node.x, cy: node.y, r: node.r + 4 }));
        g.append(el('circle', { class: 'glass', cx: node.x, cy: node.y, r: node.r, fill: `url(#tree-${state === 'wait' ? 'wait' : state === 'on' ? 'on' : 'off'})` }));
        g.append(el('circle', { class: 'glint', cx: node.x - node.r * 0.33, cy: node.y - node.r * 0.33, r: Math.max(2, node.r * 0.2) }));
        if (state === 'error') { const mark = el('text', { class: 'error-mark', x: node.x, y: node.y + node.r * 0.38 }); mark.textContent = '!'; g.append(mark); }
        if (node.role === 'more') { const plus = el('text', { class: 'more-mark', x: node.x, y: node.y + 4.5 }); plus.textContent = node.toggle && node.expanded ? '−' : `+${node.more.length}`; g.append(plus); }
        if (node.agent && hasVps2Access(node.agent)) {
          // Доступ к серверу 2: значок-мост в верхнем правом углу кружка (сеть VPS2, главный — Леонид).
          const bx = node.x + node.r * 0.74, by = node.y - node.r * 0.74, br = Math.max(5.5, node.r * 0.46);
          const badge = el('g', { class: 'vps2-badge' });
          const bTitle = el('title'); bTitle.textContent = `Доступ к серверу 2 (сеть VPS2, главный — ${VPS2_ACCESS.leader})`; badge.append(bTitle);
          badge.append(el('circle', { class: 'vps2-badge-dot', cx: bx, cy: by, r: br }));
          const sign = el('text', { class: 'vps2-badge-mark', x: bx, y: by + br * 0.34 }); sign.textContent = '⇄'; badge.append(sign);
          g.append(badge);
        }
        if (node.role === 'root') {
          const fs = labelSize(map.compact ? 14 : 13, 9.5, node.scale || 1), areaFs = labelSize(map.compact ? 13 : 11, 8.5, node.scale || 1);
          const label = el('text', { class: 'bulb-label root', x: node.x, y: node.y + node.r + 3 + fs }); label.style.fontSize = `${fs.toFixed(1)}px`;   // CSSOM, не атрибут style: CSP style-src 'self' режет инлайн-атрибуты
          label.textContent = short(node.agent.title || 'Агент', map.compact ? 13 : 16);
          g.append(label);
          const area = work[node.agent.id];
          const block = { node, g, items: [label], main: false };
          if (area?.area) { const tag = el('text', { class: `bulb-area area-${area.area}`, x: node.x, y: node.y + node.r + 5 + fs + areaFs * 1.1 }); tag.style.fontSize = `${areaFs.toFixed(1)}px`; tag.textContent = `▶ ${area.areaName}`; g.append(tag); block.items.push(tag); block.main = true; }
          labelBlocks.push(block);
        }
      }
      g.append(el('circle', { class: 'hit', cx: node.x, cy: node.y, r: node.hit }));
      const activate = event => {
        if (justDragged) return;   // был drag карты — не считаем это кликом по лампочке
        event.stopPropagation();
        if (node.toggle) { closeTip(); expandInner = !expandInner; render(lastData); return; }
        if (!node.agent) { if (openId === node.id) closeTip(); else showMore(node, g); return; }
        if (openId === node.agent.id) openChat(node.agent); else showTip(node.agent, g);
      };
      g.addEventListener('click', activate);
      g.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(event); } if (event.key === 'Escape') closeTip(); });
      if (node.scale && node.scale < 1) {
        g.setAttribute('transform', `translate(${node.x} ${node.y}) scale(${node.scale.toFixed(3)}) translate(${-node.x} ${-node.y})`);
        g.setAttribute('opacity', (1 - 0.42 * node.depth).toFixed(2));
        if (node.depth > 0.45) g.classList.add('far');
      }
      viewport.append(g);
    }
    svg.append(viewport);
    total.textContent = tree.count;
    green.textContent = running;
    red.textContent = tree.count - running;
    status.textContent = data.monitoring ? '' : 'Статусы работы временно недоступны.';
    if (live) { live.textContent = data.monitoring ? 'STATUS: LIVE MONITORING' : 'STATUS: НЕТ ДАННЫХ'; live.dataset.state = data.monitoring ? 'live' : 'unknown'; }
    canvas.querySelector('svg')?.remove();
    canvas.prepend(svg);
    spreadLabels(labelBlocks, coreLabel, map, unitsPerPx);
    if (document.hidden) svg.pauseAnimations?.();
    curMap = map; curViewport = viewport; attachPanZoom(svg); applyView();
    if (openId) { const again = [...svg.querySelectorAll('.bulb')].find(node => node.classList.contains('selected')); if (again) place(again); else closeTip(); }
  }
  // Раздвигание подписей (координатор 08.11): на узком холсте подписи соседних лампочек слипались и уходили за край.
  // Размеры берём из getBBox уже вставленного svg (единицы viewBox). Для каждой подписи пробуем места под лампочкой,
  // над ней, справа и слева, прижимая к краю холста. Берём первое свободное. Если всё занято, сдвигаем вниз
  // и рисуем тонкую выноску. Сначала размещаем главных (с меткой зоны) и ближних.
  function spreadLabels(blocks, coreLabel, map, unitsPerPx) {
    if (!blocks.length) return;
    const pad = 3 * unitsPerPx;
    const placed = map.nodes.map(n => { const r = (n.role === 'core' ? map.photo.pupil : n.r) * (n.scale || 1); return { x1: n.x - r, y1: n.y - r, x2: n.x + r, y2: n.y + r }; });
    if (coreLabel) { const bb = coreLabel.getBBox(); if (bb.width) placed.push({ x1: bb.x, y1: bb.y, x2: bb.x + bb.width, y2: bb.y + bb.height }); }
    // Кнопки масштаба лежат поверх холста — подписи под них не ставим.
    const zr = zoomCtl.getBoundingClientRect(), svg = coreLabel?.ownerSVGElement || blocks[0].g.ownerSVGElement, m = svg?.getScreenCTM();
    if (zr.width && m) { const inv = m.inverse(), p1 = new DOMPoint(zr.left, zr.top).matrixTransform(inv), p2 = new DOMPoint(zr.right, zr.bottom).matrixTransform(inv); placed.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }); }
    const hits = box => placed.some(o => box.x1 < o.x2 && box.x2 > o.x1 && box.y1 < o.y2 && box.y2 > o.y1);
    const clampX = (cx, w) => Math.min(Math.max(cx, pad + w / 2), map.width - pad - w / 2);
    const clampY = (top, h) => Math.min(Math.max(top, pad), map.height - pad - h);
    const order = [...blocks].sort((a, b) => (b.main - a.main) || ((a.node.depth || 0) - (b.node.depth || 0)));
    for (const b of order) {
      const { node } = b, s = node.scale || 1;
      const lines = b.items.map(t => { const bb = t.getBBox(); return { t, w: bb.width * s, h: bb.height * s, base: (Number(t.getAttribute('y')) - bb.y) * s }; });
      const w = Math.max(...lines.map(l => l.w)), h = lines.reduce((sum, l) => sum + l.h, 0);
      if (!w) continue;   // холст скрыт — getBBox пустой, оставляем исходные места
      const r = node.r * s, gap = 3 * s;
      const at = (cx, top) => { const x = clampX(cx, w), y = clampY(top, h); return { cx: x, top: y, x1: x - w / 2, y1: y, x2: x + w / 2, y2: y + h }; };
      const side = r * 1.5 + gap + 2 * unitsPerPx;   // сбоку — за пределами свечения кружка
      const tries = [at(node.x, node.y + r + gap), at(node.x, node.y - r - gap - h), at(node.x + side + w / 2, node.y - h / 2), at(node.x - side - w / 2, node.y - h / 2)];
      let box = tries.find(c => !hits(c)), leader = false;
      for (let step = 1; !box && step <= 8; step++) {
        const down = at(node.x, node.y + r + gap + step * h * 0.6), up = at(node.x, node.y - r - gap - h - step * h * 0.6);
        box = !hits(down) ? down : !hits(up) ? up : null;
        leader = !!box;
      }
      box ||= tries[0];
      placed.push(box);
      // Координаты внутри g с transform scale(s) вокруг узла: local = node + (viewBox − node) / s.
      const lx = node.x + (box.cx - node.x) / s;
      let top = box.top;
      for (const l of lines) { l.t.setAttribute('x', lx.toFixed(1)); l.t.setAttribute('y', (node.y + (top + l.base - node.y) / s).toFixed(1)); top += l.h; }
      if (leader) {
        const ty = box.top > node.y ? box.top : box.y2, len = Math.hypot(box.cx - node.x, ty - node.y) || 1;
        const line = el('line', { class: 'label-leader', x1: node.x + (box.cx - node.x) / len * node.r, y1: node.y + (ty - node.y) / len * node.r, x2: lx, y2: node.y + (ty - node.y) / s, stroke: '#9fe8bb', 'stroke-opacity': '.55', 'stroke-width': (unitsPerPx / s).toFixed(2) });
        b.g.insertBefore(line, b.items[0]);
      }
    }
  }
  // Перетаскивание (pan) и масштаб (wheel + pinch) прямо по svg. Порог ~6 px отличает перетаскивание от клика.
  function attachPanZoom(svg) {
    const pointers = new Map();
    let dragStart = null, moved = 0, pinchDist = null, captured = false;
    const vbX = (clientX, r) => (clientX - r.left) * (curMap.width / r.width);
    const vbY = (clientY, r) => (clientY - r.top) * (curMap.height / r.height);
    svg.addEventListener('pointerdown', event => {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) { dragStart = { x: event.clientX, y: event.clientY, tx: view.tx, ty: view.ty }; moved = 0; captured = false; svg.classList.add('grabbing'); }
      else { dragStart = null; pinchDist = null; }
    });
    svg.addEventListener('pointermove', event => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const r = svg.getBoundingClientRect();
      if (pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const pvx = vbX((a.x + b.x) / 2, r), pvy = vbY((a.y + b.y) / 2, r);
        if (pinchDist != null && d > 0) zoomAt(pvx, pvy, view.k * (d / pinchDist));
        pinchDist = d;
        return;
      }
      if (!dragStart) return;
      moved = Math.max(moved, Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y));
      // capture только после порога: иначе click уходит на svg и не доходит до лампочки агента
      if (moved > 6 && !captured) { captured = true; try { svg.setPointerCapture?.(event.pointerId); } catch {} }
      view.tx = dragStart.tx + (event.clientX - dragStart.x) * (curMap.width / r.width);
      view.ty = dragStart.ty + (event.clientY - dragStart.y) * (curMap.height / r.height);
      applyView();
    });
    const end = event => {
      pointers.delete(event.pointerId);
      if (captured) { try { svg.releasePointerCapture?.(event.pointerId); } catch {} captured = false; }
      if (pointers.size < 2) pinchDist = null;
      if (pointers.size === 0) {
        svg.classList.remove('grabbing');
        if (moved > 6) { justDragged = true; setTimeout(() => { justDragged = false; }, 0); }
        dragStart = null;
      }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', event => {
      event.preventDefault();
      const r = svg.getBoundingClientRect();
      zoomAt(vbX(event.clientX, r), vbY(event.clientY, r), view.k * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
    }, { passive: false });
  }
  const reducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  // Running pulses (SMIL) stop with the page in the background.
  document.addEventListener('visibilitychange', () => { const svg = canvas.querySelector('svg'); if (!svg) return; if (document.hidden) svg.pauseAnimations?.(); else svg.unpauseAnimations?.(); });

  async function load() {
    try {
      // One request for the whole tree (statuses come with the list); shared with the chat for 10 s.
      const get = (url, maxAge) => window.noaShared ? window.noaShared.json(url, maxAge) : fetch(url).then(async response => ({ ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) }));
      // Решение владельца 28.10.2026 (П1, повторено трижды): «Око сети» — глобальный обзор, не фильтруется
      // выбранным отделом/проектом пользователя. Раньше (#25.1) зеркалил window.noaSessionsUrl (project-filtered
      // чат-переключатель) — отсюда баг «3 агента вместо 61», когда selectedProject был выставлен в узкий отдел.
      // Теперь всегда project=all, как и у шторки (chat.js drawerSessionsUrl, решение владельца 29.10.2026).
      const sessionsUrl = '/api/chat/sessions?project=all';
      const mapUrl = sessionsUrl + '&view=map'; // lets the departments module put the department head in the hub
      // P2 12.11.2026: eye-pre.js started both requests from <head>; the first load accepts that answer even if
      // the deferred scripts took longer than 10 s, and the task board no longer waits behind the tree.
      const first = !lastData;
      const boardRequest = get('/api/tasks', first ? 120_000 : 30_000).catch(() => null);
      let listed = await get(mapUrl, first ? 120_000 : 10_000);
      if (listed.status === 401) throw new Error('Войдите, чтобы увидеть агентов.');
      if (!listed.ok) throw new Error('Сеть агентов недоступна.');
      let sessions = listed.data;
      let activities = {}, sleep = [], monitoring = (sessions.sessions || []).some(item => typeof item.status === 'string');
      {   // statuses come with the list on new servers; sleep marks only from activity
        const wasMonitoring = monitoring;
        try { const activity = await get('/api/chat/agents/activity', 5_000); if (activity.ok) { if (!wasMonitoring) activities = activity.data.activities || {}; sleep = Array.isArray(activity.data.deep_sleep) ? activity.data.deep_sleep : []; backgroundIds = Array.isArray(activity.data.background) ? activity.data.background : []; nightSleep = activity.data.sleep && typeof activity.data.sleep === 'object' ? activity.data.sleep : {}; monitoring = true; } } catch {}
      }
      let work = lastData?.work || {};
      sleepIds = sleep;
      if (first) render(lastData = { sessions, activities, monitoring, work }); // tree first, task areas when the board answers
      try { const board = await boardRequest; if (board?.ok) work = workAreas(sessions, Array.isArray(board.data) ? board.data : board.data.tasks || []); } catch {}
      lastData = { sessions, activities, monitoring, work };
      render(lastData);
    } catch (error) {
      status.textContent = error.message || 'Сеть агентов недоступна.';
      total.textContent = green.textContent = red.textContent = '—'; // иначе плейсхолдер «…» из HTML виснет навсегда при 401/сетевой ошибке
      if (live) { live.textContent = 'STATUS: НЕТ ДАННЫХ'; live.dataset.state = 'unknown'; }
    }
  }
  document.addEventListener('click', event => { if (!tip.hidden && !tip.contains(event.target)) closeTip(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !tip.hidden) closeTip(); });
  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (lastData) render(lastData); }, 200); });
  let loading = null;
  const loadOnce = () => loading ||= load().finally(() => { loading = null; });
  loadOnce();
  setInterval(() => { if (!document.hidden) loadOnce(); }, 10_000);
  window.addEventListener('focus', loadOnce);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadOnce(); });
  window.noaReloadAgents = loadOnce;

  // Local matrix rain inside «Око сети» for the «Матрица» theme variant (the owner's 3-theme decision,
  // 25 Oct 2026): a canvas layer prepended into .agent-tree, reusing the GLYPHS/matrixPlan/createRain/
  // stepRain/glyphAt helpers above. Returns {destroy()} so theme switching (see syncThemeScene below)
  // can tear it down cleanly without leaking listeners/observers/rAF loops.
  function startMatrix(section) {
    if (!section || !window.HTMLCanvasElement) return null;
    const layer = document.createElement('canvas');
    layer.className = 'matrix-rain'; layer.setAttribute('aria-hidden', 'true');
    section.prepend(layer);
    const ctx = layer.getContext('2d');
    if (!ctx) { layer.remove(); return null; }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let plan, rain, tick = 0, last = 0, visible = true, running = false, destroyed = false, lastInput = Date.now(), lastPulse = 0;
    const onInput = () => { lastInput = Date.now(); };
    const inputTypes = ['pointermove', 'pointerdown', 'keydown', 'scroll', 'touchstart', 'wheel'];
    for (const type of inputTypes) window.addEventListener(type, onInput, { passive: true });
    const glow = document.createElement('canvas'); glow.width = glow.height = 48;
    { const g = glow.getContext('2d'), grad = g.createRadialGradient(24, 24, 0, 24, 24, 24);
      grad.addColorStop(0, 'rgba(160, 255, 190, 0.55)'); grad.addColorStop(0.4, 'rgba(60, 255, 130, 0.22)'); grad.addColorStop(1, 'rgba(0, 255, 90, 0)');
      g.fillStyle = grad; g.fillRect(0, 0, 48, 48); }
    window.__matrixFrames = 0;
    let col = null, colKey = '';
    const rgb = hex => /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.slice(1).match(/../g).map(v => parseInt(v, 16)) : null;
    function readColors() {
      const css = getComputedStyle(document.documentElement), bgHex = css.getPropertyValue('--mx-bg').trim(), acHex = css.getPropertyValue('--mx-accent').trim();
      const light = document.documentElement.dataset.pageTheme === 'lightmatrix';
      const key = bgHex + '|' + acHex + '|' + light; if (key === colKey && col) return false; colKey = key;
      const bg = rgb(bgHex), ac = rgb(acHex);
      const base = light ? [236, 244, 238] : bg ? bg.map(v => Math.round(v * 0.45)) : [1, 7, 3];
      const tail = light ? [31, 107, 69] : ac || [40, 255, 110], head = light ? [14, 70, 42] : tail.map(v => Math.round(v + (255 - v) * 0.85));
      let hue = 0;
      if (ac) { const [r, g, b] = ac.map(v => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
        if (d > 0.04) { const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hue = Math.round(h * 60 - 140); } }
      section.style.setProperty('--eye-hue', hue + 'deg');
      section.style.setProperty('--eye-base', `rgb(${base})`);
      col = { base: `rgb(${base})`, fade: `rgba(${base}, 0.11)`, tail: tail.join(', '), head: head.join(', ') };
      const g = glow.getContext('2d'), grad = g.createRadialGradient(24, 24, 0, 24, 24, 24);
      g.clearRect(0, 0, 48, 48);
      grad.addColorStop(0, `rgba(${head}, 0.55)`); grad.addColorStop(0.4, `rgba(${tail}, 0.22)`); grad.addColorStop(1, `rgba(${tail}, 0)`);
      g.fillStyle = grad; g.fillRect(0, 0, 48, 48);
      return true;
    }
    readColors();
    function resize() {
      const width = section.clientWidth, height = section.clientHeight;
      if (!width || !height) return;
      plan = matrixPlan({ width, height, reducedMotion: reduced?.matches });
      layer.width = Math.round(width * plan.scale); layer.height = Math.round(height * plan.scale);
      layer.style.width = width + 'px'; layer.style.height = height + 'px';
      ctx.setTransform(plan.scale, 0, 0, plan.scale, 0, 0);
      rain = createRain(plan, { width, height });
      ctx.fillStyle = col.base; ctx.fillRect(0, 0, width, height);
      for (let i = 0; i < 60; i++) stepRain(rain, plan, 1 / plan.fps);
      draw(true);
    }
    function draw(full) {
      const { width, height } = rain;
      ctx.fillStyle = full ? col.base : col.fade;
      ctx.fillRect(0, 0, width, height);
      for (const drop of rain.drops) {
        const { font, alpha } = plan.layers[drop.layer];
        ctx.font = `${font}px ui-monospace, "MS Gothic", "Noto Sans Mono CJK JP", monospace`;
        const tail = full ? drop.length : 2;
        if (!full && rain.rand() < 0.35) { const k = 2 + Math.floor(rain.rand() * Math.max(1, drop.length - 2)); const y = drop.y - k * font;
          if (y > 0 && y < height) { ctx.fillStyle = col.base; ctx.fillRect(drop.x - 1, y - font * 0.85, font * 0.75, font); ctx.fillStyle = `rgba(${col.tail}, ${alpha * 0.55})`; if (glyphAt(rain, drop, k) !== ' ') ctx.fillText(rain.glyphs[Math.floor(rain.rand() * rain.glyphs.length)], drop.x, y); } }
        for (let k = tail - 1; k >= 0; k--) {
          const y = drop.y - k * font;
          if (y < -font || y > height + font) continue;
          if (k === 0) {
            const size = font * (drop.layer === 2 ? 2.6 : 2);
            ctx.drawImage(glow, drop.x + font * 0.3 - size / 2, y - font * 0.35 - size / 2, size, size);
            ctx.fillStyle = `rgba(${col.head}, ${Math.min(1, alpha + 0.15)})`;
          } else {
            ctx.fillStyle = `rgba(${col.tail}, ${alpha * (1 - k / drop.length) * 0.9})`;
          }
          const glyph = glyphAt(rain, drop, k);
          if (glyph !== ' ') ctx.fillText(glyph, drop.x, y);
        }
      }
      window.__matrixFrames++;
    }
    function loop(now) {
      if (!running) return;
      requestAnimationFrame(loop);
      const idle = Date.now() - lastInput > plan.idleAfterMs;
      const fps = idle ? plan.idleFps : plan.fps;
      if (!idle && now - lastPulse > 700) { lastPulse = now; if (readColors()) draw(true); section.querySelector('#agent-tree-canvas svg')?.classList.toggle('pulse'); }
      if (now - last < 1000 / fps) return;
      const dt = Math.min(0.15, (now - last) / 1000 || 1 / fps); last = now; tick++;
      stepRain(rain, plan, dt);
      draw(false);
    }
    function update() {
      if (destroyed) return;
      const should = Boolean(plan && !plan.static && visible && !document.hidden);
      if (should && !running) { running = true; last = 0; requestAnimationFrame(loop); }
      else if (!should) running = false;
    }
    resize();
    let io = null;
    if ('IntersectionObserver' in window) { io = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); update(); }); io.observe(section); }
    document.addEventListener('visibilitychange', update);
    const onReducedChange = () => { resize(); update(); };
    reduced?.addEventListener?.('change', onReducedChange);
    let resizeTimer, ro = null;
    const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { resize(); update(); }, 150); };
    if ('ResizeObserver' in window) { ro = new ResizeObserver(onResize); ro.observe(section); }
    else window.addEventListener('resize', onResize);
    update();
    return {
      destroy() {
        if (destroyed) return;
        destroyed = true; running = false;
        for (const type of inputTypes) window.removeEventListener(type, onInput);
        document.removeEventListener('visibilitychange', update);
        reduced?.removeEventListener?.('change', onReducedChange);
        if (io) io.disconnect();
        if (ro) ro.disconnect(); else window.removeEventListener('resize', onResize);
        clearTimeout(resizeTimer);
        layer.remove();
        section.style.removeProperty('--eye-hue');
        section.style.removeProperty('--eye-base');
      }
    };
  }

  // Weather/time-of-day backdrop for «Око сети» (geo#77 backend, the owner's task 24 Oct 2026): a photo of the
  // viewer's city (day/night) plus a light rain/snow overlay when the weather calls for it; the page-wide
  // «Матрица» theme (matrix-page.js) is untouched and keeps its own rain.
  function startGeoScene(section) {
    if (!section) return null;
    let destroyed = false;
    const treeEl = section.querySelector('.agent-tree') || section;
    const photo = document.createElement('img');
    photo.className = 'geo-photo'; photo.alt = ''; photo.setAttribute('aria-hidden', 'true');
    treeEl.prepend(photo);
    let weather = null, ctx = null;
    if (window.HTMLCanvasElement) {
      weather = document.createElement('canvas');
      weather.className = 'geo-weather'; weather.setAttribute('aria-hidden', 'true');
      section.prepend(weather);
      ctx = weather.getContext('2d');
    }
    // P1 08.11 (×_×): a lost 2D context is painted by Chrome as an opaque white box with a ×_× icon
    // over the whole map. On loss hide the canvas at once; if it is not restored within 3 s drop the
    // weather layer for good — the map and the bulb pulse keep running without it (координатор 08.11).
    let lostTimer = 0;
    function dropWeather() { clearTimeout(lostTimer); weather?.remove(); weather = null; ctx = null; }
    function onContextLost() {
      if (!weather || lostTimer) return;
      weather.style.display = 'none';
      lostTimer = setTimeout(dropWeather, 3000);
    }
    if (weather) {
      weather.addEventListener('contextlost', onContextLost);   // no preventDefault: it would forbid restore
      weather.addEventListener('contextrestored', () => {
        if (!weather) return;
        clearTimeout(lostTimer); lostTimer = 0;
        weather.style.display = '';
        resize();
      });
    }
    const badge = document.createElement('div');
    badge.className = 'geo-badge'; badge.setAttribute('aria-hidden', 'true');
    section.prepend(badge);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let kind = null, drops = null, visible = true, running = false, last = 0, lastPulse = 0;
    let flash = 0, nextFlash = 0;
    // Cached on resize only — draw() must never touch layout (clientWidth/Height forces a reflow
    // on every animation frame, which is the freeze/jank owner flagged; quality fix 25 Oct 2026).
    let width = 0, height = 0;

    // One visible effect per weather kind, so the backdrop always shows *something* that matches
    // the real weather (not just rain/snow): sun = warm glints, cloud/fog = drifting haze bands,
    // rain/snow = the original drops, storm = rain plus an occasional lightning flash.
    function resize() {
      if (!ctx) return;
      width = section.clientWidth; height = section.clientHeight;
      if (!width || !height) return;
      // Cap the backing store (≤4096 px per side, ≤8 Mpx) — an oversized buffer is what loses the context.
      const dpr = Math.max(0.25, Math.min(2, window.devicePixelRatio || 1, 4096 / width, 4096 / height, Math.sqrt(8e6 / (width * height))));
      weather.width = Math.round(width * dpr); weather.height = Math.round(height * dpr);
      weather.style.width = width + 'px'; weather.style.height = height + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const area = width * height;
      if (kind === 'rain' || kind === 'storm' || kind === 'snow') {
        const want = Math.round(area / (kind === 'snow' ? 14000 : 9000));
        drops = Array.from({ length: Math.max(14, Math.min(140, want)) }, () => ({
          x: Math.random() * width, y: Math.random() * height,
          len: kind === 'snow' ? 2 + Math.random() * 2 : 10 + Math.random() * 14,
          speed: kind === 'snow' ? 30 + Math.random() * 40 : 420 + Math.random() * 260,
          drift: kind === 'snow' ? (Math.random() - 0.5) * 20 : 0,
          r: kind === 'snow' ? 1 + Math.random() * 2 : 0,
        }));
      } else if (kind === 'sun') {
        drops = Array.from({ length: Math.max(10, Math.min(28, Math.round(area / 32000))) }, () => ({
          x: Math.random() * width, y: Math.random() * height * 0.6,
          r: 3 + Math.random() * 4.5, phase: Math.random() * Math.PI * 2, rate: 1.2 + Math.random(),
        }));
      } else if (kind === 'cloud' || kind === 'fog') {
        const count = kind === 'fog' ? 5 : 4;
        drops = Array.from({ length: count }, (_, i) => ({
          x: Math.random() * width, y: (height / count) * (i + 0.3) + (Math.random() - 0.5) * 20,
          w: width * (kind === 'fog' ? 1.05 : 0.65) * (0.7 + Math.random() * 0.6),
          h: kind === 'fog' ? 26 + Math.random() * 18 : 52 + Math.random() * 36,
          speed: (kind === 'fog' ? 8 : 5) + Math.random() * 6,
        }));
      } else drops = null;
      flash = 0; nextFlash = 3000 + Math.random() * 5000;
      draw(0);
    }
    function draw(dt) {
      if (!ctx || !width || !height || lostTimer) return;
      if (ctx.isContextLost?.()) { onContextLost(); return; }
      ctx.clearRect(0, 0, width, height);
      if (kind === 'storm' && flash > 0) { ctx.fillStyle = `rgba(255, 255, 255, ${flash})`; ctx.fillRect(0, 0, width, height); }
      if (!drops) return;
      if (kind === 'rain' || kind === 'storm') {
        ctx.strokeStyle = 'rgba(210, 230, 255, .5)'; ctx.lineWidth = 1.2;
        for (const d of drops) {
          d.y += d.speed * dt;
          if (d.y > height) { d.y = -d.len; d.x = Math.random() * width; }
          ctx.beginPath(); ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - 2, d.y + d.len); ctx.stroke();
        }
      } else if (kind === 'snow') {
        ctx.fillStyle = 'rgba(255, 255, 255, .85)';
        for (const d of drops) {
          d.y += d.speed * dt; d.x += d.drift * dt;
          if (d.y > height) { d.y = -4; d.x = Math.random() * width; }
          if (d.x < 0) d.x += width; else if (d.x > width) d.x -= width;
          ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
        }
      } else if (kind === 'sun') {
        for (const d of drops) {
          d.phase += dt * d.rate;
          const a = Math.max(0, 0.38 + Math.sin(d.phase) * 0.3);
          const glow = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r * 3);
          glow.addColorStop(0, `rgba(255, 225, 150, ${a})`);
          glow.addColorStop(1, 'rgba(255, 225, 150, 0)');
          ctx.fillStyle = glow;
          ctx.beginPath(); ctx.arc(d.x, d.y, d.r * 3, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = `rgba(255, 245, 210, ${Math.min(1, a + 0.25)})`;
          ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
        }
      } else if (kind === 'cloud' || kind === 'fog') {
        ctx.fillStyle = kind === 'fog' ? 'rgba(225, 235, 240, .42)' : 'rgba(255, 255, 255, .3)';
        for (const d of drops) {
          d.x += d.speed * dt;
          if (d.x > width + d.w) d.x = -d.w;
          ctx.beginPath(); ctx.ellipse(d.x, d.y, d.w / 2, d.h / 2, 0, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    function loop(now) {
      if (!running) return;
      requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000 || 1 / 30); last = now;
      if (kind === 'storm') {
        nextFlash -= dt * 1000;
        if (nextFlash <= 0) { flash = 0.55; nextFlash = 3000 + Math.random() * 5000; }
        else if (flash > 0) flash = Math.max(0, flash - dt * 1.4);
      }
      draw(dt);
      // Bulb pulse: one class toggle every 0.7 s (cheap repaint), same cadence as the old rain loop.
      if (now - lastPulse > 700) { lastPulse = now; section.querySelector('#agent-tree-canvas svg')?.classList.toggle('pulse'); }
    }
    function update() {
      const should = visible && !document.hidden && !reduced?.matches;
      if (should && !running) { running = true; last = 0; lastPulse = 0; requestAnimationFrame(loop); }
      else if (!should) running = false;   // paused: no timers, no frames
    }

    let pollTimer;
    function loadPhoto(url) {
      clearTimeout(pollTimer);
      const img = new Image();
      img.onload = () => { if (!destroyed) { photo.src = url; photo.classList.add('loaded'); } };
      img.onerror = async () => {
        if (destroyed) return;
        try {
          const r = await fetch(url);
          if (destroyed) return;
          if (r.status === 202) { const delay = (Number(r.headers.get('Retry-After')) || 15) * 1000; pollTimer = setTimeout(() => loadPhoto(url), delay); }
        } catch {}
      };
      img.src = url;
    }
    let lastQuery = null;
    async function loadScene(query) {
      lastQuery = query;
      try {
        const r = await fetch(`/api/geo/scene?${query}`);
        const data = await r.json();
        if (destroyed) return;
        if (!data.city) { badge.textContent = ''; return; }
        kind = data.weather?.kind || null;
        badge.textContent = data.weather ? `${data.city} · ${Math.round(data.weather.temp)}°C` : '';
        resize();
        loadPhoto(data.photo[data.daypart === 'night' ? 'night' : 'day']);
      } catch { if (!destroyed) badge.textContent = ''; }
    }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        pos => { if (!destroyed) loadScene(`lat=${pos.coords.latitude}&lon=${pos.coords.longitude}`); },
        () => { if (!destroyed && tz) loadScene(`tz=${encodeURIComponent(tz)}`); },
        { timeout: 8000, maximumAge: 36e5 },
      );
    } else if (tz) loadScene(`tz=${encodeURIComponent(tz)}`);

    // Light periodic re-check: weather/daypart can change while the page stays open; re-fetch the
    // same query every 10 min (skipped while hidden) so the backdrop updates without a reload.
    const intervalId = setInterval(() => { if (lastQuery && !document.hidden) loadScene(lastQuery); }, 10 * 60 * 1000);

    let io = null, ro = null;
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); update(); });
      io.observe(section);
    }
    document.addEventListener('visibilitychange', update);
    reduced?.addEventListener?.('change', update);
    let resizeTimer;
    const onWindowResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(resize, 150); };
    if ('ResizeObserver' in window) { ro = new ResizeObserver(onWindowResize); ro.observe(section); }
    else window.addEventListener('resize', onWindowResize);
    update();

    return {
      destroy() {
        if (destroyed) return;
        destroyed = true;
        running = false;
        clearTimeout(pollTimer);
        clearInterval(intervalId);
        clearTimeout(resizeTimer);
        clearTimeout(lostTimer);
        io?.disconnect();
        ro?.disconnect();
        document.removeEventListener('visibilitychange', update);
        reduced?.removeEventListener?.('change', update);
        window.removeEventListener('resize', onWindowResize);
        photo.remove();
        weather?.remove();
        badge.remove();
      },
    };
  }
})();
