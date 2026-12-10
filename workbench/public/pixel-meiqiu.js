/**
 * <pixel-meiqiu> — 煤球怪像素版（B 版用）。
 * 轮廓照煤球怪原身形（宽腮、两只短圆耳、暖黄胶囊豆眼），按 26×26 像素格重画，4px 一格，配色只用几档炭黑和暖黄。
 * 接口与 <botamon-dot> 相同：setState('idle'|'listening'|'thinking'|'happy'|'curious')、nod()、lookAt(x, y, ms)，
 * 页面换角色时不用改调用处。动作都按「一格一格」跳，不做平滑缩放，保持像素感。
 * 属性：size（像素边长，默认 104）、track-mouse（眼睛跟鼠标）、interactive（点它会跳一下）。
 */
(() => {
  if (customElements.get('pixel-meiqiu')) return;

  /* 煤球怪原身形（200×200 坐标），像素化时按格子中心是否落在轮廓里取样 */
  const BODY = new Path2D('M100 47.2C110.2 47.2 117.2 50.4 122.4 49.4C129.6 47.9 136.4 33.1 147.2 33.1C159.4 33.1 163.8 48.2 164.6 74.6C164.9 82.8 180 95.8 180 118C180 145.6 158 167.2 100 167.2C42 167.2 20 145.6 20 118C20 95.8 35.1 82.8 35.4 74.6C36.2 48.2 40.6 33.1 52.8 33.1C63.6 33.1 70.4 47.9 77.6 49.4C82.8 50.4 89.8 47.2 100 47.2Z');
  const GRID = 26, UNIT = 200 / GRID;
  const C = { hi: '#3a404b', body: '#1f232b', deep: '#121419', rim: '#0a0b0e', eye: '#ffd966', eyeHi: '#fff4c8', badge: '#181b22', mark: '#ffd966' };

  /* 一次算好身体像素和明暗：左上偏亮，下沿偏暗，最外一圈描深 */
  const probe = document.createElement('canvas').getContext('2d');
  const body = [];
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    if (!probe.isPointInPath(BODY, (x + 0.5) * UNIT, (y + 0.5) * UNIT)) continue;
    body.push({ x, y });
  }
  const inBody = new Set(body.map((p) => p.x + ',' + p.y));
  for (const p of body) {
    const edge = ['-1,0', '1,0', '0,-1', '0,1'].some((d) => { const [dx, dy] = d.split(',').map(Number); return !inBody.has(p.x + dx + ',' + (p.y + dy)); });
    const light = (p.x + p.y) / (GRID * 2);
    p.color = edge ? C.rim : light < 0.42 ? C.hi : p.y > 18 ? C.deep : C.body;
  }
  /* 眼睛位置（格）：左眼 x 8–9、右眼 x 15–16，竖向 11–14 */
  const EYES = [{ x: 8 }, { x: 15 }], EYE_TOP = 11, EYE_H = 4;

  /* 头顶右侧的小徽章（像素图，1 = 底色，2 = 黄色） */
  const BADGES = {
    thinking: ['1111111', '1212121', '1111111'],
    listening: ['11111', '12121', '12121', '12221', '11111'],
    curious: ['11111', '12221', '11121', '11211', '11111', '11211', '11111'],
    happy: ['1111111', '1221221', '1222221', '1122211', '1112111', '1111111'],
  };

  class PixelMeiqiu extends HTMLElement {
    /* 只做一次的初始化（建画布、状态、点击）放在 setup；每次挂上页面（包括从首页输入框挪到设置页面板）只重新开始动画和跟随鼠标 */
    setup() {
      const size = parseInt(this.getAttribute('size') || '104', 10);
      this.cell = size / GRID;
      this.attachShadow({ mode: 'open' }).innerHTML =
        `<style>:host{display:inline-block;width:${size}px;height:${size}px;line-height:0;user-select:none}:host([interactive]){cursor:pointer}canvas{width:100%;height:100%;image-rendering:pixelated}</style><canvas></canvas>`;
      this.cv = this.shadowRoot.querySelector('canvas');
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.cv.width = this.cv.height = Math.round(size * dpr);
      this.ctx = this.cv.getContext('2d');
      this.ctx.scale(dpr, dpr);
      this.state = 'idle'; this.temp = null; this.look = { x: 0, y: 0 }; this.gaze = null;
      this.lift = 0; this.liftUntil = 0; this.blinkAt = performance.now() + 2200; this.nodUntil = 0;
      this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.onMove = (e) => {
        if (!this.hasAttribute('track-mouse')) return;
        const r = this.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
        this.look = { x: Math.abs(dx) > 40 ? Math.sign(dx) : 0, y: dy < -60 ? -1 : 0 };
      };
      this.addEventListener('click', () => { if (this.hasAttribute('interactive')) this.flash('happy', 900, 2); });
      this.tick = this.tick.bind(this);
    }
    connectedCallback() {
      if (!this.shadowRoot) this.setup();
      addEventListener('pointermove', this.onMove, { passive: true });
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(this.tick);
    }
    disconnectedCallback() { cancelAnimationFrame(this.raf); removeEventListener('pointermove', this.onMove); }

    setState(s) { this.state = s; this.temp = null; if (s === 'happy') this.hop(2, 500); }
    nod() { this.nodUntil = performance.now() + 140; }
    lookAt(nx, ny, ms = 700) { this.gaze = { x: Math.max(-1, Math.min(1, Math.round(nx))), y: ny < -0.3 ? -1 : 0, until: performance.now() + ms }; }
    hop(cells, ms) { this.lift = cells; this.liftUntil = performance.now() + ms; }
    flash(s, ms, hop) { this.temp = { s, until: performance.now() + ms }; if (hop) this.hop(hop, 420); }

    tick(now) {
      this.raf = requestAnimationFrame(this.tick);
      if (now - (this.last || 0) < 80) return; /* 约 12 帧一秒，像素动画本来就是一格一格的 */
      this.last = now;
      const st = this.temp && now < this.temp.until ? this.temp.s : this.state;
      const k = this.cell, g = this.ctx, size = GRID * k;
      g.clearRect(0, 0, size, size);
      /* 上下浮动：空闲时每 0.6 秒上下一格，点头时下沉一格，跳起时抬高几格 */
      let dy = 0;
      if (!this.reduced) dy = st === 'idle' || st === 'listening' ? (Math.floor(now / 600) % 2 ? -1 : 0) : st === 'thinking' ? (Math.floor(now / 400) % 2 ? -1 : 0) : 0;
      if (now < this.nodUntil) dy = 1;
      if (now < this.liftUntil) dy -= this.lift;
      const oy = 1 + dy;
      for (const p of body) { g.fillStyle = p.color; g.fillRect(p.x * k, (p.y + oy - 1) * k, k, k); }

      const gaze = this.gaze && now < this.gaze.until ? this.gaze : this.look;
      const ex = st === 'thinking' ? 1 : gaze.x, ey = st === 'thinking' ? -1 : gaze.y;
      const blink = !this.reduced && now > this.blinkAt && now < this.blinkAt + 140;
      if (now > this.blinkAt + 140) this.blinkAt = now + 2400 + Math.random() * 3000;
      for (const [i, e] of EYES.entries()) {
        const x = e.x + ex, top = EYE_TOP + ey + oy - 1;
        if (st === 'happy') { /* 开心：眼睛变成向上弯的小拱 */
          g.fillStyle = C.eye;
          g.fillRect(x * k, (top + 2) * k, k, k); g.fillRect((x + 1) * k, (top + 1) * k, k, k); g.fillRect((x + 2) * k, (top + 2) * k, k, k);
          continue;
        }
        let h = blink ? 1 : st === 'listening' ? EYE_H + 1 : EYE_H, t0 = blink ? top + 2 : st === 'listening' ? top - 1 : top;
        if (st === 'curious' && i === 0) { h = 2; t0 = top + 1; }
        g.fillStyle = C.eye; g.fillRect(x * k, t0 * k, 2 * k, h * k);
        if (h > 2) { g.fillStyle = C.eyeHi; g.fillRect(x * k, t0 * k, k, k); }
      }
      const badge = BADGES[st];
      if (badge) {
        const bx = GRID - badge[0].length, by = 0;
        for (let r = 0; r < badge.length; r++) for (let c = 0; c < badge[r].length; c++) {
          const v = badge[r][c];
          if (v === '0') continue;
          let fill = v === '2' ? C.mark : C.badge;
          if (st === 'thinking' && v === '2' && !this.reduced && Math.floor(now / 300) % 3 !== Math.floor(c / 2) % 3) fill = C.badge;
          if (st === 'listening' && v === '2' && !this.reduced && r === 1 && Math.floor(now / 250) % 2) fill = C.badge;
          g.fillStyle = fill; g.fillRect((bx + c) * k, (by + r) * k, k, k);
        }
      }
    }
  }
  customElements.define('pixel-meiqiu', PixelMeiqiu);
})();
