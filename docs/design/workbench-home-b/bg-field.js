/**
 * 首页背景：透视点阵（A 版）或 ASCII 字符阵（B 版，<html data-v="b">）。两版共用同一套几何和交互，只是画法不同。
 * 观察者站在一个大球体内部往前看：球面经纬线上的点经过透视投影，形成四周弧形、中间收拢的点阵。
 * 点阵会缓慢转动和漂移，随鼠标轻微反向视差；鼠标附近的点亮成黄色；点空白处会起一圈涟漪；
 * 偶尔有一个点连出两三条短线再淡出。标题和输入框周围的点自动变淡，不抢内容。
 * B 版不画点，按「透视隧道」给每个等宽字符格算亮度：一圈圈环缓慢往外推、几道放射纹缓慢转，越靠中心越淡；
 * 亮度越高字符越重（- ~ = + * %，不用 . : 这类像点的字符），鼠标附近换成深色的 + * # @，点空白处的涟漪、定时的外扩光环同样作用在字符上。
 * 只在首页（#s1 未完成）绘制；系统开了「减少动态效果」时只画静止的一帧。
 */
(() => {
  const canvas = document.getElementById('dotField');
  const ctx = canvas && canvas.getContext('2d');
  if (!ctx) return;

  const ASCII = document.documentElement.dataset.v === 'b';
  const LOOK = ASCII ? {
    dot: 'rgb(150,150,160)', dotAlpha: 0.56, levels: 16,
    glowFrom: [104, 104, 114], glowTo: [20, 20, 28],
    cellW: 12, cellH: 20, font: '500 13px "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
    ramp: ['-', '~', '=', '+', '*', '%'], hotRamp: ['+', '*', '#', '@'],
  } : {
    dot: 'rgb(176,176,184)', dotAlpha: 0.46, levels: 16,
    glowFrom: [255, 217, 124], glowTo: [255, 200, 68],
    bond: 'rgb(150,150,162)', bondAlpha: 0.55,
  };
  let cols = 0, rowsN = 0;
  /* B 版输入框周边（<html data-halo>）：1 字符光晕、2 终端框角（框角是页面里的元素，这里只负责清出留白）、3 扫描环 */
  const HALO = document.documentElement.dataset.halo || '1';
  let emph = 0; /* 鼠标在输入框上或正在输入时趋近 1 */
  const SPHERE = 4000, ROWS = 200, COLS = 200;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const home = () => !document.getElementById('s1')?.classList.contains('done');

  /* 球面经纬点：越靠两极每行的点越稀 */
  const points = [], rowStart = [], rowStep = [];
  for (let r = 0; r <= ROWS; r++) {
    const lat = (r * Math.PI) / ROWS, s = Math.sin(lat), y = SPHERE * Math.cos(lat);
    const step = r === 0 || r === ROWS ? COLS : s > 0.67 ? 1 : s > 0.32 ? 2 : s > 0.16 ? 4 : s > 0.08 ? 8 : 20;
    rowStart.push(points.length);
    rowStep.push(step);
    for (let c = 0; c < COLS; c += step) {
      const lon = (c * 2 * Math.PI) / COLS;
      points.push({ x: SPHERE * s * Math.sin(lon), y, z: SPHERE * s * Math.cos(lon), r, c, px: 0, py: 0, frame: -1 });
    }
  }
  const pointAt = (r, c) => {
    if (r < 0 || r > ROWS) return null;
    const step = rowStep[r];
    const col = (((Math.round(c / step) * step) % COLS) + COLS) % COLS;
    return points[rowStart[r] + col / step];
  };
  const neighbours = (p) => {
    const s = rowStep[p.r];
    return [...new Set([pointAt(p.r, p.c + s), pointAt(p.r, p.c - s), pointAt(p.r + 1, p.c), pointAt(p.r - 1, p.c), pointAt(p.r + 1, p.c + s), pointAt(p.r - 1, p.c - s)])]
      .filter((q) => q && q !== p);
  };

  /* 外圈放大：半径 n 映射到 a，满足 a - a³/2 = n（中间几乎不变，越往外放得越开），预先算成查表 */
  const EDGE_A = 0.72, EDGE_N = EDGE_A * (1 - 0.5 * EDGE_A * EDGE_A), TABLE = 512;
  const spread = new Float32Array(TABLE + 1);
  for (let i = 0; i <= TABLE; i++) {
    const n = (i * EDGE_N) / TABLE;
    let a = n;
    for (let k = 0; k < 8; k++) a -= (a - 0.5 * a * a * a - n) / (1 - 1.5 * a * a);
    spread[i] = i ? a / n : 1;
  }
  const spreadAt = (n) => {
    const f = Math.min(TABLE, (n * TABLE) / EDGE_N), i = Math.min(TABLE - 1, Math.floor(f));
    return spread[i] + (spread[i + 1] - spread[i]) * (f - i);
  };
  const smooth = (e) => e * e * (3 - 2 * e);

  let w = 0, h = 0, raf = 0, last = 0, lastPaint = 0, spin = 0, wakeUntil = 0;
  const pan = { x: 0, y: 0 };
  const mouse = { x: 0, y: 0, inside: false, on: false };
  const glow = { x: 0, y: 0, amount: 0 };
  const ripples = [], pulses = [], twinkles = new Map();
  let bond = null, nextRing = 0, nextBond = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (ASCII) { cols = Math.ceil(w / LOOK.cellW); rowsN = Math.ceil(h / LOOK.cellH); }
    wake();
  }

  /* 标题和输入框在画布里的范围（四周留一点余量），点阵在这块区域附近变淡 */
  function contentBox() {
    const c = canvas.getBoundingClientRect();
    const box = document.querySelector('#s1 .cmp-surface')?.getBoundingClientRect();
    const title = document.querySelector('#s1 h1')?.getBoundingClientRect();
    if (!box || !title) return { cx: w / 2, cy: h / 2, left: w / 2, right: w / 2, top: h / 2, bottom: h / 2, cl: w / 2, cr: w / 2, ct: h / 2, cb: h / 2 };
    const k = scaleOf(c), X = (v) => (v - c.left) * k, Y = (v) => (v - c.top) * k;
    return {
      cx: X(box.left + box.width / 2), cy: Y(box.top + box.height / 2),
      left: X(Math.min(box.left, title.left)) - 14, right: X(Math.max(box.right, title.right)) + 14,
      top: Y(Math.min(box.top, title.top)) - 10, bottom: Y(Math.max(box.bottom, title.bottom)) + 14,
      cl: X(box.left), cr: X(box.right), ct: Y(box.top), cb: Y(box.bottom),
    };
  }

  function drawDots(buckets, lit, L, cx, cy) {
    ctx.fillStyle = LOOK.dot;
    for (let lv = 1; lv <= L; lv++) {
      const b = buckets[lv];
      if (!b.length) continue;
      ctx.globalAlpha = (lv / L) * LOOK.dotAlpha;
      for (let i = 0; i < b.length; i += 3) ctx.fillRect(b[i] - b[i + 2] / 2, b[i + 1] - b[i + 2] / 2, b[i + 2], b[i + 2]);
    }
    for (let i = 0; i < lit.length; i += 4) {
      const hot = lit[i + 3], size = lit[i + 2] + hot * 4.5;
      const dx = lit[i] - cx, dy = lit[i + 1] - cy, d = Math.hypot(dx, dy) || 1;
      const x = lit[i] + (dx / d) * hot * 5, y = lit[i + 1] + (dy / d) * hot * 5;
      ctx.fillStyle = 'rgb(' + LOOK.glowFrom.map((v, j) => Math.floor(v + (LOOK.glowTo[j] - v) * hot)).join(',') + ')';
      ctx.globalAlpha = 0.25 + 0.75 * hot;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x - size / 2, y - size / 2, size, size, size * 0.3) : ctx.rect(x - size / 2, y - size / 2, size, size);
      ctx.fill();
    }
  }

  /* ASCII 隧道：每格的亮度 = 往外推的环 × 0.6 + 放射纹 × 0.4，再乘离中心远近和离内容远近 */
  function drawAscii(now, box, cx, cy, life) {
    const cw = LOOK.cellW, ch = LOOK.cellH, sec = now / 1000, ramp = LOOK.ramp, hotRamp = LOOK.hotRamp;
    const tiers = 8, plain = Array.from({ length: tiers + 1 }, () => []), hot = [];
    const ox = cx + pan.x * 0.6, oy = cy + pan.y * 0.6, sx = 1 / (w * 0.5), sy = 1 / (h * 0.62);
    const comp = document.querySelector('#s1 .composer');
    emph += ((comp && comp.matches(':hover, .focus') ? 1 : 0) - emph) * 0.18;
    /* 扫描环：外扩 28px 的圆角矩形周长上，彗星头 5 秒一圈（输入时 2.5 秒），尾巴 220px */
    const rl = box.cl - 28, rr = box.cr + 28, rt = box.ct - 28, rb = box.cb + 28, rw = rr - rl, rh = rb - rt, per = 2 * (rw + rh);
    const head = ((sec * per) / (5 - 2.5 * emph)) % per, trail = 220;
    const along = (x, y) => { /* 一点在外扩矩形周长上的位置（从左上角顺时针量） */
      const px = Math.max(rl, Math.min(rr, x)), py = Math.max(rt, Math.min(rb, y));
      const dl = px - rl, dr = rr - px, dt = py - rt, db = rb - py, m = Math.min(dl, dr, dt, db);
      return m === dt ? dl : m === dr ? rw + dt : m === db ? rw + rh + dr : 2 * rw + rh + db;
    };
    for (let r = 0; r < rowsN; r++) {
      const y = (r + 0.5) * ch;
      for (let c = 0; c < cols; c++) {
        const x = (c + 0.5) * cw;
        const dx = (x - ox) * sx, dy = (y - oy) * sy, rad = Math.hypot(dx, dy) + 0.035;
        const depth = 1 / rad, ang = Math.atan2(dy, dx) + spin * 40;
        const rings = 0.5 + 0.5 * Math.sin(depth * 5.2 - sec * 0.55 * life * 1.6);
        const spokes = 0.5 + 0.5 * Math.sin(ang * 10 + depth * 0.9 + sec * 0.08 * life);
        const away = smooth(Math.min(1, Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom)) / 120));
        let v = (rings * 0.62 + spokes * 0.38) * Math.min(1, rad * 1.5) * (0.18 + 0.82 * away);
        for (const g of pulses) { const d = Math.hypot(x - cx, y - cy), band = 1 - Math.abs(d - g.radius) / 90; if (band > 0) v += smooth(band) * g.fade * 0.5 * away; }
        for (const q of ripples) { const d = Math.hypot(x - q.x, y - q.y), band = 1 - Math.abs(d - q.radius) / q.band; if (band > 0) v += smooth(band) * q.strength * 0.7; }
        let heat = 0;
        const dc = Math.hypot(Math.max(box.cl - x, 0, x - box.cr), Math.max(box.ct - y, 0, y - box.cb));
        if (dc > 0 && dc < 120) {
          if (HALO === '1') { /* 字符光晕：贴着输入框最密最深，往外 100px 淡开，轻轻呼吸 */
            const reach = y < box.ct ? 26 : 110; /* 上沿只留一窄条，不压副标题 */
            const f = Math.max(0, 1 - (dc - 6) / reach) ** 2.2;
            heat = Math.max(heat, Math.min(0.62, f * (0.34 + 0.1 * Math.sin(sec * 1.3 - dc * 0.06) + 0.26 * emph)));
          } else if (HALO === '2') { /* 终端框角：四周清出 48px 留白，框角在页面里画 */
            v *= smooth(Math.max(0, Math.min(1, (dc - 8) / 40)));
          } else if (HALO === '3' && dc > 14 && dc < 44) { /* 扫描环：一圈淡字符，彗星段换成墨色 */
            v = Math.max(v * 0.4, 0.36);
            const back = (head - along(x, y) + per) % per;
            if (back < trail) heat = Math.max(heat, (1 - back / trail) ** 1.4 * (0.75 + 0.25 * emph));
          }
        }
        if (glow.amount > 0.01) { const d2 = (x - glow.x) ** 2 + (y - glow.y) ** 2; if (d2 < 2 * 52 * 52 * 4.5) heat = Math.max(heat, glow.amount * Math.exp(-d2 / (2 * 52 * 52)) * (0.35 + 0.65 * away)); }
        if (heat > 0.06) hot.push(x, y, heat);
        else if (v > 0.14) plain[Math.min(tiers, Math.round(v * tiers))].push(x, y);
      }
    }
    ctx.font = LOOK.font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = LOOK.dot;
    for (let tier = 1; tier <= tiers; tier++) {
      const list = plain[tier];
      if (!list.length) continue;
      const v = tier / tiers, glyph = ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))];
      ctx.globalAlpha = (0.3 + 0.7 * v) * LOOK.dotAlpha;
      for (let i = 0; i < list.length; i += 2) ctx.fillText(glyph, list[i], list[i + 1]);
    }
    for (let i = 0; i < hot.length; i += 3) {
      const heat = hot[i + 2], glyph = hotRamp[Math.min(hotRamp.length - 1, Math.floor(heat * hotRamp.length))];
      ctx.fillStyle = 'rgb(' + LOOK.glowFrom.map((c, j) => Math.floor(c + (LOOK.glowTo[j] - c) * heat)).join(',') + ')';
      ctx.globalAlpha = 0.3 + 0.7 * heat;
      ctx.fillText(glyph, hot[i], hot[i + 1]);
    }
    ctx.globalAlpha = 1;
  }

  function paint(now, dt) {
    const still = reduced.matches;
    const k = (tau) => (still ? 1 : 1 - Math.exp(-dt / tau));
    const box = contentBox();
    const cx = w / 2 + (box.cx - w / 2) * 0.9, cy = h / 2 + (box.cy - h / 2) * 0.9;
    const diag = Math.hypot(w, h), focal = h / (2 * Math.tan(Math.PI / 8));
    const sec = now / 1000, life = still ? 0 : 0.6;

    if (!still) spin += ((1.5 * Math.PI) / 180 / 60000) * dt;
    const drift = still ? 0 : 13;
    const tx = drift * (0.62 * Math.sin(sec * 0.19 + 1.3) + 0.38 * Math.sin(sec * 0.113 + 4.1));
    const ty = drift * 0.7 * (0.58 * Math.sin(sec * 0.157 + 0.4) + 0.42 * Math.sin(sec * 0.089 + 2.6));
    const par = mouse.inside && !still ? 56 : 0;
    pan.x += (tx - (mouse.x / w - 0.5) * 2 * par - pan.x) * k(190);
    pan.y += (ty - (mouse.y / h - 0.5) * 1.4 * par - pan.y) * k(190);
    if (mouse.inside) { const f = glow.amount < 0.02 ? 1 : k(70); glow.x += (mouse.x - glow.x) * f; glow.y += (mouse.y - glow.y) * f; }
    glow.amount += ((mouse.on && !still ? 1 : 0) - glow.amount) * k(140);

    if (life && now > nextRing) { pulses.push({ start: now, dur: 3800, reach: diag * 0.72 }); nextRing = now + 11000 + Math.random() * 6000; }
    for (let i = pulses.length - 1; i >= 0; i--) {
      const g = pulses[i], p = (now - g.start) / g.dur;
      if (p >= 1) { pulses.splice(i, 1); continue; }
      g.radius = 60 + p * g.reach; g.fade = (1 - p) ** 1.4 * Math.min(1, p * 6) * life;
    }
    for (let i = ripples.length - 1; i >= 0; i--) {
      const q = ripples[i], p = (now - q.start) / 960;
      if (p >= 1) { ripples.splice(i, 1); continue; }
      q.radius = q.reach * (1 - (1 - p) ** 1.35); q.strength = (1 - p * p) ** 1.3;
    }
    for (const [pt, tw] of twinkles) if (now - tw.start >= tw.dur) twinkles.delete(pt);
    if (bond && now - bond.start >= 4200) { bond = null; nextBond = now + 4000 + Math.random() * 5000; }
    const wantTwinkle = life && twinkles.size < 4 && Math.random() < ((0.45 + 1.1 * life) * Math.min(dt, 100)) / 1000;
    const wantBond = !ASCII && life && !bond && now > nextBond;
    const pickable = [];

    if (ASCII) { ctx.clearRect(0, 0, w, h); drawAscii(now, box, cx, cy, life || 0.25); return; }
    const cosS = Math.cos(spin), sinS = Math.sin(spin), reachMid = 0.55 * diag;
    const L = LOOK.levels, buckets = Array.from({ length: L + 1 }, () => []), lit = [];

    for (const p of points) {
      const depth = p.z + focal;
      if (depth <= 1) continue;
      const ax = (p.x * focal) / depth, ay = (-p.y * focal) / depth;
      let x = ax * cosS - ay * sinS, y = ax * sinS + ay * cosS;
      if (x < -cx - 120 || x > w - cx + 120 || y < -cy - 120 || y > h - cy + 120) continue;
      const g = spreadAt(Math.sqrt((x / w) ** 2 + (y / h) ** 2));
      x *= g; y *= g;
      const mid = Math.min(1, Math.hypot(x, y) / reachMid);
      const pinch = 1 - 0.16 * (1 - mid) ** 2;
      let sx = cx + x * pinch, sy = cy + y * pinch;
      const away = smooth(Math.min(1, Math.hypot(Math.max(box.left - sx, 0, sx - box.right), Math.max(box.top - sy, 0, sy - box.bottom)) / 120));
      const move = (0.12 + 0.88 * mid) * (0.3 + 0.7 * away);
      sx += pan.x * move; sy += pan.y * move;

      for (const q of ripples) {
        const dx = sx - q.x, dy = sy - q.y, d = Math.hypot(dx, dy);
        if (Math.abs(d - q.radius) >= q.band) continue;
        const s = smooth(1 - Math.abs(d - q.radius) / q.band) * q.strength;
        sx += (dx * 4 * s) / Math.max(1, d); sy += (dy * 4 * s) / Math.max(1, d);
      }
      let lift = 0;
      if (pulses.length) {
        const dx = sx - cx, dy = sy - cy, d = Math.hypot(dx, dy) || 1;
        for (const g2 of pulses) {
          const band = 1 - Math.abs(d - g2.radius) / 80;
          if (band <= 0) continue;
          const s = smooth(band) * g2.fade * away;
          lift = Math.max(lift, s); sx += (dx / d) * 2.2 * s; sy += (dy / d) * 2.2 * s;
        }
      }
      if (sx < -6 || sx > w + 6 || sy < -6 || sy > h + 6) continue;
      p.px = sx; p.py = sy; p.frame = now;
      if ((wantTwinkle || wantBond) && away > 0.92 && mid > 0.22) pickable.push(p);

      const size = 4 * (0.4 + 0.6 * (0.5 + 0.8 * mid));
      const breathe = 1 + life * 0.17 * Math.sin((sec * 2 * Math.PI) / 9 - mid * 2.6);
      const alpha = (0.4 + 0.6 * (0.26 + 0.74 * mid)) * (0.2 + 0.8 * away) * breathe * (1 + lift * 1.3);
      const tw = twinkles.get(p);
      let hot = tw ? life * 0.62 * Math.sin((Math.PI * (now - tw.start)) / tw.dur) ** 2 * away : 0;
      if (glow.amount > 0.01) {
        const d2 = (sx - glow.x) ** 2 + (sy - glow.y) ** 2;
        if (d2 < 2 * 46 * 46 * 4.5) hot = Math.max(hot, glow.amount * Math.exp(-d2 / (2 * 46 * 46)) * (0.35 + 0.65 * away));
      }
      if (hot > 0.045) lit.push(sx, sy, size, hot);
      else { const lv = Math.round(Math.min(1, alpha) * L); if (lv) buckets[lv].push(sx, sy, size); }
    }

    ctx.clearRect(0, 0, w, h);
    drawDots(buckets, lit, L, cx, cy);

    if (wantTwinkle && pickable.length) {
      const p = pickable[Math.floor(Math.random() * pickable.length)];
      if (!twinkles.has(p)) twinkles.set(p, { start: now, dur: 1500 + Math.random() * 900 });
    }
    if (wantBond && pickable.length) {
      const center = pickable[Math.floor(Math.random() * pickable.length)];
      const arms = neighbours(center).sort(() => Math.random() - 0.5).slice(0, Math.random() < 0.5 ? 3 : 2);
      bond = { center, arms, start: now };
    }
    if (bond && bond.center.frame === now) {
      const p = (now - bond.start) / 4200, grow = Math.min(1, p * 2.2);
      ctx.globalAlpha = Math.min(1, p * 4, (1 - p) * 4) * life * LOOK.bondAlpha;
      ctx.strokeStyle = ctx.fillStyle = LOOK.bond; ctx.lineWidth = 1; ctx.lineCap = 'round';
      const { px, py } = bond.center;
      ctx.beginPath();
      for (const a of bond.arms) if (a.frame === now) { ctx.moveTo(px, py); ctx.lineTo(px + (a.px - px) * grow, py + (a.py - py) * grow); }
      ctx.stroke();
      for (const a of [bond.center, ...bond.arms]) if (a.frame === now) { ctx.beginPath(); ctx.arc(a.px, a.py, a === bond.center ? 2.75 : 2, 0, 2 * Math.PI); ctx.fill(); }
    }
    ctx.globalAlpha = 1;
  }

  /* 有交互时每帧画，空闲时约 24 帧一秒，页面不可见或不在首页时停 */
  function frame(now) {
    raf = 0;
    if (document.hidden || !w || !h || !home()) return;
    const busy = now < wakeUntil || ripples.length || glow.amount > 0.01;
    if (busy || now - lastPaint >= 41 || reduced.matches) {
      paint(now, last ? Math.min(64, now - last) : 16);
      last = lastPaint = now;
    }
    if (!reduced.matches) raf = requestAnimationFrame(frame);
  }
  function wake() {
    wakeUntil = performance.now() + 1500;
    if (!raf) raf = requestAnimationFrame(frame);
  }

  const BLOCK = '.side, .toprow, .composer, .recs, .pop, button, a, input, textarea, label';
  /* 页面整体缩放时，屏幕坐标要换算回画布自己的坐标 */
  const scaleOf = (c) => (c.width ? w / c.width : 1);
  const local = (e) => { const c = canvas.getBoundingClientRect(), k = scaleOf(c); return { x: (e.clientX - c.left) * k, y: (e.clientY - c.top) * k }; };
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') { mouse.inside = mouse.on = false; return; }
    const pos = local(e);
    mouse.x = pos.x; mouse.y = pos.y;
    mouse.inside = pos.x >= 0 && pos.y >= 0 && pos.x <= w && pos.y <= h;
    mouse.on = mouse.inside && !(e.target instanceof Element && e.target.closest(BLOCK));
    wake();
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { mouse.inside = mouse.on = false; wake(); });
  addEventListener('blur', () => { mouse.inside = mouse.on = false; });
  addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0 || reduced.matches || !home()) return;
    if (e.target instanceof Element && e.target.closest(BLOCK + ', h1, .hero-sub')) return;
    const pos = local(e);
    if (pos.x < 0 || pos.y < 0 || pos.x > w || pos.y > h) return;
    ripples.push({ x: pos.x, y: pos.y, start: performance.now(), reach: 240, band: 34, radius: 0, strength: 1 });
    if (ripples.length > 4) ripples.shift();
    wake();
  }, { passive: true });
  document.addEventListener('visibilitychange', wake);
  reduced.addEventListener?.('change', wake);
  new ResizeObserver(resize).observe(canvas);
  /* 从别的阶段回到首页时重新开画 */
  new MutationObserver(wake).observe(document.getElementById('s1'), { attributes: true, attributeFilter: ['class'] });
  nextRing = performance.now() + 2500;
  nextBond = performance.now() + 3500;
  resize();
})();
