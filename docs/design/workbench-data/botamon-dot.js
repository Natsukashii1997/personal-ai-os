/**
 * <botamon-dot> — 煤球怪 IP（定稿眼型 1 · 全高对比旗舰交互版 v6）
 * 零依赖原生 Web Component，100% 锁定宽腮短圆耳煤球怪原身形 × 去发光精致暖黄胶囊豆眼。
 *
 * 全套高对比视觉与创意交互：
 * 1. 本命技「吐泡泡」：鼓腮小嘴 `o` 吸气 → 吐出高对比虹彩晶莹泡泡（可点破为水花爆裂 + POP 环）
 * 2. 「3 连戳暴击」：深黑 ×3 ♥ 暴击徽章 + 满屏深描边彩带/爱心/星星喷发 + 欢呼旋转大跳
 * 3. 「蓄力超级跳」：深底高对比蓄力能量弧 + 压扁抖动蓄力 + 升空速度线 + 落地冲击波与烟尘团
 * 4. 「8 态高对比微表情与右耳外侧气泡徽章」：
 *    idle / listening(声波胶囊) / thinking(思绪云胶囊) / happy(暖心星徽章) /
 *    curious(?圆徽章) / shy(害羞///徽章) / dizzy(深描边绕头星环 + 旋转@@) / sleepy(粗体Zz + 睡梦泡)
 */
(function () {
  if (customElements.get('botamon-dot')) return;

  let uidCounter = 0;

  // Lightweight procedural micro-SFX (Web Audio API)
  const SFX = {
    enabled: false,
    ctx: null,
    _ensure() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },
    play(type) {
      const ctx = this._ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (type === 'boing') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(520, now + 0.11);
        osc.frequency.exponentialRampToValueAtTime(340, now + 0.2);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.start(now); osc.stop(now + 0.23);
      } else if (type === 'bubble') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(340, now);
        osc.frequency.exponentialRampToValueAtTime(920, now + 0.13);
        gain.gain.setValueAtTime(0.065, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
        osc.start(now); osc.stop(now + 0.16);
      } else if (type === 'pop') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(760, now);
        osc.frequency.exponentialRampToValueAtTime(1280, now + 0.045);
        gain.gain.setValueAtTime(0.095, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
        osc.start(now); osc.stop(now + 0.065);
      } else if (type === 'charge') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(220, now);
        osc.frequency.exponentialRampToValueAtTime(440, now + 0.38);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
        osc.start(now); osc.stop(now + 0.42);
      } else if (type === 'hop') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(320, now);
        osc.frequency.exponentialRampToValueAtTime(780, now + 0.15);
        gain.gain.setValueAtTime(0.085, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
        osc.start(now); osc.stop(now + 0.2);
      } else if (type === 'land') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(170, now);
        osc.frequency.exponentialRampToValueAtTime(75, now + 0.09);
        gain.gain.setValueAtTime(0.07, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        osc.start(now); osc.stop(now + 0.12);
      } else if (type === 'combo') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.07);
        osc.frequency.setValueAtTime(783.99, now + 0.14);
        osc.frequency.setValueAtTime(1046.5, now + 0.21);
        gain.gain.setValueAtTime(0.07, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
        osc.start(now); osc.stop(now + 0.38);
      } else if (type === 'purr') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.07);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        osc.start(now); osc.stop(now + 0.25);
      } else if (type === 'dizzy') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(460, now);
        osc.frequency.linearRampToValueAtTime(320, now + 0.08);
        osc.frequency.linearRampToValueAtTime(510, now + 0.16);
        osc.frequency.linearRampToValueAtTime(290, now + 0.26);
        gain.gain.setValueAtTime(0.06, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
        osc.start(now); osc.stop(now + 0.29);
      } else if (type === 'tick') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(580 + Math.random() * 140, now);
        gain.gain.setValueAtTime(0.025, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
        osc.start(now); osc.stop(now + 0.04);
      }
    }
  };
  window.BotamonSFX = SFX;

  // Exact locked Eye-1 Botamon silhouette (200x200 viewBox)
  const BODY_PATH =
    'M 100 47.2 ' +
    'C 110.2 47.2 117.2 50.4 122.4 49.4 ' +
    'C 129.6 47.9 136.4 33.1 147.2 33.1 ' +
    'C 159.4 33.1 163.8 48.2 164.6 74.6 ' +
    'C 164.9 82.8 180.0 95.8 180.0 118.0 ' +
    'C 180.0 145.6 158.0 167.2 100.0 167.2 ' +
    'C 42.0 167.2 20.0 145.6 20.0 118.0 ' +
    'C 20.0 95.8 35.1 82.8 35.4 74.6 ' +
    'C 36.2 48.2 40.6 33.1 52.8 33.1 ' +
    'C 63.6 33.1 70.4 47.9 77.6 49.4 ' +
    'C 82.8 50.4 89.8 47.2 100.0 47.2 Z';

  const EYE_LX = 75.0;
  const EYE_RX = 125.0;
  const EYE_CY = 103.5;
  const EYE_W = 19.0;
  const EYE_H = 30.0;

  class BotamonDot extends HTMLElement {
    static get observedAttributes() {
      return ['state', 'size', 'track-mouse', 'interactive', 'shadow', 'theme', 'auto-sleep', 'scroll-react'];
    }

    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this._uid = ++uidCounter;
      this._state = 'idle';
      this._tempState = null;
      this._tempTimer = null;

      // Second-order spring physics
      this._sx = 1; this._vsx = 0;
      this._sy = 1; this._vsy = 0;
      this._tx = 0; this._vtx = 0;
      this._ty = 0; this._vty = 0;
      this._rot = 0; this._vrot = 0;

      // Gaze tracking + autonomous idle curiosity glances
      this._lookX = 0; this._lookY = 0;
      this._targetLookX = 0; this._targetLookY = 0;
      this._gazeOverride = null;
      this._lastPointerMoveAt = performance.now();
      this._idleGlance = { x: 0, y: 0, nextAt: performance.now() + 4500 };

      // Organic blink
      this._blink = 1;
      this._blinkPhase = 'open';
      this._nextBlinkAt = performance.now() + 1800 + Math.random() * 2400;

      // Pointer / drag / petting / combo / dizzy-spin
      this._isPressed = false;
      this._pressStart = 0;
      this._pressOrigin = { x: 0, y: 0 };
      this._dragOffset = { x: 0, y: 0 };
      this._isHovered = false;
      this._lastActivity = performance.now();
      this._autoSleeping = false;

      // Programmatic charge-hop animation state
      this._autoChargeStart = 0;
      this._autoChargeEnd = 0;

      // Special timed FX flags
      this._puffUntil = 0;
      this._blowMouthUntil = 0;
      this._comboBadgeUntil = 0;
      this._speedLinesUntil = 0;

      // Petting
      this._petDir = 0;
      this._petFlips = 0;
      this._lastPetX = null;
      this._petResetTimer = null;
      this._isBeingPetted = false;

      // Click cadence
      this._clickCount = 0;
      this._lastClickAt = 0;
      this._singleClickTimer = null;

      // Mouse circling dizzy detector
      this._lastAngle = null;
      this._spinAccum = 0;
      this._spinDecayAt = 0;

      // Active floating bubbles & confetti physics particles
      this._bubbles = [];
      this._particles = [];

      // Scroll momentum
      this._lastScrollY = window.scrollY;

      this._t0 = performance.now();
      this._lastFrame = performance.now();
      this._raf = null;

      this._onPointerMove = this._onPointerMove.bind(this);
      this._onPointerUp = this._onPointerUp.bind(this);
      this._onScroll = this._onScroll.bind(this);
      this._tick = this._tick.bind(this);
    }

    connectedCallback() {
      this._render();
      this._cacheEls();
      this._bindEvents();
      this._applyAttrState();
      window.addEventListener('pointermove', this._onPointerMove, { passive: true });
      window.addEventListener('pointerup', this._onPointerUp);
      window.addEventListener('scroll', this._onScroll, { passive: true });
      this._lastFrame = performance.now();
      this._raf = requestAnimationFrame(this._tick);
    }

    disconnectedCallback() {
      window.removeEventListener('pointermove', this._onPointerMove);
      window.removeEventListener('pointerup', this._onPointerUp);
      window.removeEventListener('scroll', this._onScroll);
      if (this._raf) cancelAnimationFrame(this._raf);
      clearTimeout(this._tempTimer);
      clearTimeout(this._petResetTimer);
      clearTimeout(this._singleClickTimer);
    }

    attributeChangedCallback(name, oldVal, newVal) {
      if (oldVal === newVal) return;
      if (!this._svg) return;
      if (name === 'size') this._updateSize();
      if (name === 'state') this._applyAttrState();
      if (name === 'shadow') this._updateShadowVis();
      if (name === 'theme') this._updateTheme();
    }

    get state() { return this._state; }
    set state(val) { this.setAttribute('state', val); }

    setState(val) {
      this._wakeUp();
      this._tempState = null;
      clearTimeout(this._tempTimer);
      this.setAttribute('state', val);
    }

    lookAt(nx, ny, durationMs = 700) {
      this._gazeOverride = {
        x: Math.max(-1, Math.min(1, nx)) * 9.5,
        y: Math.max(-1, Math.min(1, ny)) * 6.5,
        until: performance.now() + durationMs
      };
    }

    /** 1. Signature Botamon Move: Puff cheeks with cute 'o' mouth & blow crisp iridescent bubbles! */
    blowBubbles(count = 5) {
      this._wakeUp();
      const now = performance.now();
      this._puffUntil = now + 240;
      this._blowMouthUntil = now + 820;
      this._vsx += 1.75;
      this._vsy += 0.95;
      this._vty -= 28;
      this._setTempState('shy', 240);

      setTimeout(() => {
        this._vsx -= 2.0;
        this._vsy += 1.55;
        this._vty -= 65;
        this._setTempState('happy', 1250);
        for (let i = 0; i < count; i++) {
          setTimeout(() => {
            this._spawnBubble(i, count);
            if (i < 3) SFX.play('bubble');
          }, i * 105);
        }
        this.dispatchEvent(new CustomEvent('botamon-bubbles', { bubbles: true, composed: true }));
      }, 220);
    }

    /** 2. 3-Combo Super Celebration: High-contrast ×3 ♥ badge + bold outlined confetti explosion + joy leap! */
    celebrate() {
      this._wakeUp();
      const now = performance.now();
      this._comboBadgeUntil = now + 1650;
      this._speedLinesUntil = now + 380;
      this._vty -= 390;
      this._vsy += 2.6;
      this._vsx -= 1.8;
      this._vrot += (Math.random() > 0.5 ? 1 : -1) * 145;
      SFX.play('combo');
      this._spawnConfettiBurst(14);
      this._setTempState('happy', 1750);
      this.dispatchEvent(new CustomEvent('botamon-combo', { bubbles: true, composed: true }));

      // Landing shockwave after big combo leap
      setTimeout(() => {
        this._vsx += 2.4;
        this._vsy -= 2.1;
        this._spawnLandingImpact(1.1);
        SFX.play('land');
      }, 380);
    }

    /** 3. Cinematic Charge-Hop: Visible wind-up charge meter -> speedlines high leap -> dust puff landing! */
    chargeHop(windupMs = 460) {
      this._wakeUp();
      const now = performance.now();
      this._autoChargeStart = now;
      this._autoChargeEnd = now + windupMs;
      this._setTempState('shy', windupMs);
      SFX.play('charge');

      setTimeout(() => {
        this._autoChargeStart = 0;
        this._autoChargeEnd = 0;
        this.hop(1.22);
        this._setTempState('happy', 1350);
        this.dispatchEvent(new CustomEvent('botamon-hop', { bubbles: true, composed: true }));
      }, windupMs);
    }

    /** Direct elastic jump with speedlines & landing dust shockwave */
    hop(power = 1.0) {
      this._wakeUp();
      const now = performance.now();
      this._speedLinesUntil = now + 340;
      this._vty -= 370 * power;
      this._vsy += 2.4 * power;
      this._vsx -= 1.65 * power;
      SFX.play('hop');
      this._spawnSparkles(7, false);

      setTimeout(() => {
        this._vsx += 2.2 * power;
        this._vsy -= 1.9 * power;
        this._spawnLandingImpact(power);
        SFX.play('land');
      }, 350);
    }

    /** Trigger adorable dizzy spiral eyes */
    triggerDizzy(durationMs = 2400) {
      this._wakeUp();
      this._spinAccum = 0;
      this._vrot += 110;
      this._vsx += 1.2;
      this._vsy -= 1.0;
      SFX.play('dizzy');
      this._setTempState('dizzy', durationMs);
      this.dispatchEvent(new CustomEvent('botamon-dizzy', { bubbles: true, composed: true }));
      setTimeout(() => { this._vrot -= 130; }, durationMs - 260);
    }

    /** Playful mochi poke */
    poke(durationMs = 1050) {
      this._wakeUp();
      this._vsx += 2.6;
      this._vsy -= 2.3;
      this._vty += 110;
      this._vrot += (Math.random() > 0.5 ? 1 : -1) * 38;
      SFX.play('boing');
      this._spawnSparkles(6, false);
      this._setTempState('happy', durationMs);
      this.dispatchEvent(new CustomEvent('botamon-poke', { bubbles: true, composed: true }));
    }

    /** Subtle cute nod on keystroke */
    nod(typingProgress = null) {
      this._wakeUp();
      this._vsy -= 0.72;
      this._vsx += 0.62;
      this._vty += 28;
      this._vrot += (Math.random() - 0.5) * 14;
      SFX.play('tick');
      if (typeof typingProgress === 'number') {
        this.lookAt(-0.75 + typingProgress * 1.5, 0.58, 700);
      }
    }

    _wakeUp() {
      this._lastActivity = performance.now();
      if (this._autoSleeping) {
        this._autoSleeping = false;
        this._vty -= 150;
        this._vsy += 1.1;
        SFX.play('boing');
        this.dispatchEvent(new CustomEvent('botamon-wake', { bubbles: true, composed: true }));
      }
    }

    _setTempState(stateName, ms) {
      this._tempState = stateName;
      clearTimeout(this._tempTimer);
      this._tempTimer = setTimeout(() => {
        this._tempState = null;
      }, ms);
    }

    _effectiveState() {
      if (this._isBeingPetted) return 'happy';
      if (this._tempState) return this._tempState;
      if (this._autoSleeping && this._state === 'idle') return 'sleepy';
      return this._state;
    }

    _applyAttrState() {
      const s = (this.getAttribute('state') || 'idle').toLowerCase();
      this._state = s;
      if (s === 'happy') {
        this._vty -= 165; this._vsy += 1.1; this._vsx -= 0.85;
        this._spawnSparkles(6, true);
      } else if (s === 'curious') {
        this._vrot += 28; this._vsy += 0.65;
      } else if (s === 'listening') {
        this._vsy += 0.55; this._vty -= 45;
      } else if (s === 'shy') {
        this._vsx += 0.9; this._vsy -= 0.8; this._vrot -= 26;
      } else if (s === 'dizzy') {
        this._vrot += 95;
      }
    }

    _updateSize() {
      const sz = parseInt(this.getAttribute('size') || '172', 10);
      this.shadowRoot.host.style.setProperty('--botamon-size', sz + 'px');
    }

    _updateShadowVis() {
      const show = this.getAttribute('shadow') !== 'false';
      if (this._shadowEl) this._shadowEl.style.display = show ? '' : 'none';
    }

    _updateTheme() {
      const dark = this.getAttribute('theme') === 'dark';
      if (this._rimEl) this._rimEl.style.opacity = dark ? '0.32' : '0';
      if (this._svg) this._svg.classList.toggle('dark-mode', dark);
    }

    _render() {
      const id = this._uid;
      const sz = parseInt(this.getAttribute('size') || '172', 10);

      this.shadowRoot.innerHTML = `
        <style>
          :host {
            display: inline-block;
            width: var(--botamon-size, ${sz}px);
            height: var(--botamon-size, ${sz}px);
            user-select: none;
            -webkit-user-select: none;
            touch-action: none;
            position: relative;
            line-height: 0;
          }
          .wrap {
            width: 100%;
            height: 100%;
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          :host([interactive]) .wrap { cursor: grab; }
          :host([interactive]) .wrap:active { cursor: grabbing; }
          svg {
            width: 100%;
            height: 100%;
            overflow: visible;
          }
          .sparkle {
            pointer-events: none;
            transform-box: fill-box;
            transform-origin: center;
            animation: sparklePop 0.74s cubic-bezier(0.22, 1, 0.36, 1) forwards;
          }
          @keyframes sparklePop {
            0% { opacity: 0; transform: translate(0, 0) scale(0.35) rotate(0deg); }
            22% { opacity: 1; }
            100% { opacity: 0; transform: translate(var(--dx), var(--dy)) scale(1.12) rotate(55deg); }
          }
          .bubble-node {
            cursor: pointer;
          }
          .bubble-node:hover {
            filter: brightness(1.08) drop-shadow(0 3px 8px rgba(59, 130, 246, 0.35));
          }
          .pop-ring {
            pointer-events: none;
            transform-box: fill-box;
            transform-origin: center;
            animation: ringPop 0.36s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          }
          @keyframes ringPop {
            0% { opacity: 1; transform: scale(0.55); }
            100% { opacity: 0; transform: scale(1.95); }
          }
          .land-ring {
            pointer-events: none;
            transform-box: fill-box;
            transform-origin: center;
            animation: landWave 0.44s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          }
          @keyframes landWave {
            0% { opacity: 0.95; transform: scale(0.55, 0.55); }
            100% { opacity: 0; transform: scale(1.55, 1.35); }
          }
          .dust-puff {
            pointer-events: none;
            transform-box: fill-box;
            transform-origin: center;
            animation: dustBurst 0.45s cubic-bezier(0.22, 1, 0.36, 1) forwards;
          }
          @keyframes dustBurst {
            0% { opacity: 0.95; transform: translate(0, 0) scale(0.45); }
            100% { opacity: 0; transform: translate(var(--dx), var(--dy)) scale(1.25); }
          }
          .speed-lines {
            opacity: 0;
            transition: opacity 0.14s ease;
            pointer-events: none;
          }
          .speed-lines.active {
            opacity: 1;
            animation: speedStreak 0.32s ease-out infinite;
          }
          @keyframes speedStreak {
            0% { transform: translateY(6px); }
            100% { transform: translateY(-10px); }
          }
          .zzz {
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Rounded", sans-serif;
            font-weight: 850;
            fill: #1b1f29;
            stroke: #ffffff;
            stroke-width: 3.5px;
            paint-order: stroke;
            pointer-events: none;
            opacity: 0;
          }
          svg.dark-mode .zzz {
            fill: #ffd966;
            stroke: #12141b;
          }
          .zzz.active { animation: zzzFloat 2.3s ease-in-out infinite; }
          .zzz.z2.active { animation-delay: 1.05s; }
          @keyframes zzzFloat {
            0% { opacity: 0; transform: translate(0, 8px) scale(0.76); }
            25% { opacity: 1; }
            80% { opacity: 0.95; }
            100% { opacity: 0; transform: translate(14px, -24px) scale(1.16); }
          }

          /* Unified High-Contrast Obsidian Floating Badges */
          .badge-pop {
            opacity: 0;
            transform-box: fill-box;
            transform-origin: bottom left;
            transform: scale(0.5) translateY(8px);
            transition: opacity 0.2s ease, transform 0.34s cubic-bezier(0.34, 1.56, 0.64, 1);
            pointer-events: none;
          }
          .badge-pop.active {
            opacity: 1;
            transform: scale(1) translateY(0);
          }
          .badge-fill {
            fill: #181b22;
            stroke: #ffffff;
            stroke-width: 2.2px;
          }
          svg.dark-mode .badge-fill {
            fill: #262b38;
            stroke: #ffd966;
            stroke-width: 1.6px;
          }

          .think-group.active .think-dot { animation: thinkBounce 1.15s ease-in-out infinite; }
          .think-group.active .td2 { animation-delay: 0.16s; }
          .think-group.active .td3 { animation-delay: 0.32s; }
          @keyframes thinkBounce {
            0%, 100% { opacity: 0.45; transform: translateY(0); }
            45% { opacity: 1; transform: translateY(-4.5px); }
          }

          .listen-group.active .eq-bar {
            transform-box: fill-box;
            transform-origin: center;
            animation: eqPulse 0.72s ease-in-out infinite alternate;
          }
          .listen-group.active .eq2 { animation-delay: 0.18s; }
          .listen-group.active .eq3 { animation-delay: 0.34s; }
          @keyframes eqPulse {
            from { transform: scaleY(0.42); }
            to { transform: scaleY(1.15); }
          }

          .curious-badge.active .curious-inner {
            transform-box: fill-box;
            transform-origin: center;
            animation: qBob 1.3s ease-in-out infinite;
          }
          @keyframes qBob {
            0%, 100% { transform: translateY(0) rotate(5deg); }
            50% { transform: translateY(-4.5px) rotate(11deg); }
          }

          .happy-badge.active .happy-inner {
            transform-box: fill-box;
            transform-origin: center;
            animation: heartBeat 0.8s ease-in-out infinite alternate;
          }
          @keyframes heartBeat {
            from { transform: scale(0.94) rotate(-4deg); }
            to { transform: scale(1.08) rotate(5deg); }
          }

          .shy-badge.active .shy-inner {
            transform-box: fill-box;
            transform-origin: center;
            animation: shyWiggle 0.45s ease-in-out infinite alternate;
          }
          @keyframes shyWiggle {
            from { transform: rotate(-6deg); }
            to { transform: rotate(4deg); }
          }

          .dizzy-spiral {
            transform-box: fill-box;
            transform-origin: center;
          }
          .dizzy-group.active .dizzy-spiral {
            animation: spinSwirl 0.85s linear infinite;
          }
          .dizzy-group.active .dizzy-r {
            animation-direction: reverse;
          }
          @keyframes spinSwirl {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
          }
          .orbit-stars {
            opacity: 0;
            transition: opacity 0.2s ease;
          }
          .orbit-stars.active {
            opacity: 1;
            animation: starWobble 0.85s ease-in-out infinite alternate;
          }
          @keyframes starWobble {
            from { transform: translateX(-5px) translateY(-1.5px); }
            to { transform: translateX(5px) translateY(2px); }
          }
        </style>
        <div class="wrap" part="wrap">
          <svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" aria-label="煤球怪 IP">
            <defs>
              <!-- Exact refined velvet-charcoal gradient -->
              <radialGradient id="bodyGrad-${id}" cx="50%" cy="44%" r="54%">
                <stop offset="0%" stop-color="#38404a" />
                <stop offset="38%" stop-color="#22262e" />
                <stop offset="76%" stop-color="#13151a" />
                <stop offset="100%" stop-color="#0b0d10" />
              </radialGradient>

              <!-- Warm rosy cheeks -->
              <radialGradient id="blushGrad-${id}" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#ff8598" stop-opacity="0.48" />
                <stop offset="100%" stop-color="#ff8598" stop-opacity="0" />
              </radialGradient>

              <!-- High-contrast Pixar/Nintendo iridescent soap bubble gradient (super legible on white & dark!) -->
              <radialGradient id="bubbleGrad-${id}" cx="32%" cy="28%" r="72%">
                <stop offset="0%" stop-color="#ffffff" stop-opacity="0.96" />
                <stop offset="38%" stop-color="#bae6fd" stop-opacity="0.62" />
                <stop offset="72%" stop-color="#fde68a" stop-opacity="0.52" />
                <stop offset="100%" stop-color="#c4b5fd" stop-opacity="0.72" />
              </radialGradient>
              <!-- 质感层：丝绒高光、上沿轮廓光、绒毛边缘、毛毡颗粒、眼睛上亮下暖 -->
              <radialGradient id="sheen-${id}" cx="47%" cy="40%" r="46%">
                <stop offset="0%" stop-color="#9aa6b8" stop-opacity="0.42" />
                <stop offset="45%" stop-color="#5b6576" stop-opacity="0.16" />
                <stop offset="100%" stop-color="#2a2f38" stop-opacity="0" />
              </radialGradient>
              <linearGradient id="rim-${id}" x1="0.15" y1="0" x2="0.6" y2="0.9">
                <stop offset="0%" stop-color="#e6ecf5" stop-opacity="0.55" />
                <stop offset="42%" stop-color="#e6ecf5" stop-opacity="0" />
              </linearGradient>
              <linearGradient id="eyeGrad-${id}" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#ffe68f" />
                <stop offset="100%" stop-color="#f6c443" />
              </linearGradient>
              <linearGradient id="ao-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#05060a" stop-opacity="0" /><stop offset="100%" stop-color="#05060a" stop-opacity="0.45" /></linearGradient>
              <clipPath id="bodyClip-${id}"><path d="${BODY_PATH}" /></clipPath>
              <filter id="fur-${id}" x="-6%" y="-6%" width="112%" height="112%">
                <feTurbulence type="fractalNoise" baseFrequency="0.95" numOctaves="2" seed="4" result="n" />
                <feDisplacementMap in="SourceGraphic" in2="n" scale="2.8" xChannelSelector="R" yChannelSelector="G" />
              </filter>
              <filter id="grain-${id}" x="0" y="0" width="100%" height="100%">
                <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11" />
                <feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.11 0" />
                <feComposite in2="SourceGraphic" operator="in" />
              </filter>
            </defs>

            <!-- Crisp minimal flat ground shadow -->
            <ellipse id="groundShadow" cx="100" cy="173" rx="58" ry="8" fill="#111318" opacity="0.10" />

            <!-- Ground impact FX layer (behind/under body base) -->
            <g id="groundFxLayer"></g>

            <!-- Launch speedlines (visible during high hop & combo!) -->
            <g id="speedLines" class="speed-lines">
              <line x1="22" y1="86" x2="22" y2="122" stroke="#181b22" stroke-width="3.2" stroke-linecap="round" opacity="0.55" />
              <line x1="12" y1="104" x2="12" y2="132" stroke="#eab308" stroke-width="2.8" stroke-linecap="round" opacity="0.85" />
              <line x1="178" y1="86" x2="178" y2="122" stroke="#181b22" stroke-width="3.2" stroke-linecap="round" opacity="0.55" />
              <line x1="188" y1="104" x2="188" y2="132" stroke="#eab308" stroke-width="2.8" stroke-linecap="round" opacity="0.85" />
            </g>

            <!-- Main Animated Body Group -->
            <g id="bodyRoot">
              <path d="${BODY_PATH}" fill="#0d0f13" opacity="0.55" filter="url(#fur-${id})" transform="translate(100 100) scale(1.012) translate(-100 -100)" />
              <path d="${BODY_PATH}" fill="url(#bodyGrad-${id})" filter="url(#fur-${id})" />
              <g clip-path="url(#bodyClip-${id})">
                <rect x="0" y="0" width="200" height="200" fill="url(#sheen-${id})" />
                <rect x="0" y="0" width="200" height="200" fill="#fff" filter="url(#grain-${id})" />
                <path d="${BODY_PATH}" fill="none" stroke="url(#rim-${id})" stroke-width="3.2" />
                <rect x="0" y="118" width="200" height="60" fill="url(#ao-${id})" />
              </g>
              <path id="darkRim" d="${BODY_PATH}" fill="none" stroke="#8ea2bd" stroke-width="1.45" opacity="0" />

              <!-- High-contrast Charge-Hop Energy Meter above head (dark pill track + bright gold fill!) -->
              <g id="chargeMeter" opacity="0" style="filter:drop-shadow(0 3px 8px rgba(17,20,28,0.18));">
                <path d="M 64 20 Q 100 2 136 20" fill="none" stroke="#181b22" stroke-width="11" stroke-linecap="round" />
                <path d="M 64 20 Q 100 2 136 20" fill="none" stroke="#374151" stroke-width="5.5" stroke-linecap="round" />
                <path id="chargeArc" d="M 64 20 Q 100 2 136 20" fill="none" stroke="#ffd966" stroke-width="5.5" stroke-linecap="round" stroke-dasharray="82" stroke-dashoffset="82" />
              </g>

              <!-- Warm rosy cheeks -->
              <g id="blushGroup" opacity="0" style="transition: opacity 0.24s ease;">
                <ellipse cx="51" cy="123" rx="12" ry="6.2" fill="url(#blushGrad-${id})" />
                <ellipse cx="149" cy="123" rx="12" ry="6.2" fill="url(#blushGrad-${id})" />
              </g>

              <!-- Eyes Layer: Crisp zero-glow Eye 1 language (#ffd966) -->
              <g id="eyesGroup">
                <g id="normalEyes">
                  <rect id="leftEye" x="65.5" y="88.5" width="19" height="30" rx="9.5" fill="url(#eyeGrad-${id})" />
                  <rect id="rightEye" x="115.5" y="88.5" width="19" height="30" rx="9.5" fill="url(#eyeGrad-${id})" />
                  <ellipse id="leftCatch" cx="71" cy="96" rx="3.4" ry="4.2" fill="#fffdf2" opacity="0.92" />
                  <ellipse id="rightCatch" cx="121" cy="96" rx="3.4" ry="4.2" fill="#fffdf2" opacity="0.92" />
                </g>

                <g id="happyEyes" opacity="0">
                  <path d="M 62 108 Q 75 90 88 108" fill="none" stroke="#ffd966" stroke-width="7.6" stroke-linecap="round" />
                  <path d="M 112 108 Q 125 90 138 108" fill="none" stroke="#ffd966" stroke-width="7.6" stroke-linecap="round" />
                </g>

                <g id="shyEyes" opacity="0">
                  <path d="M 65 95 L 82 103.5 L 65 112" fill="none" stroke="#ffd966" stroke-width="6.4" stroke-linecap="round" stroke-linejoin="round" />
                  <path d="M 135 95 L 118 103.5 L 135 112" fill="none" stroke="#ffd966" stroke-width="6.4" stroke-linecap="round" stroke-linejoin="round" />
                </g>

                <g id="dizzyEyes" class="dizzy-group" opacity="0">
                  <g transform="translate(75, 103.5)">
                    <path class="dizzy-spiral dizzy-l" d="M 0 0 C 3 -3 7 -2 7 2 C 7 7 1 10 -4 8 C -10 6 -11 -2 -7 -8 C -3 -13 6 -13 11 -8" fill="none" stroke="#ffd966" stroke-width="4.4" stroke-linecap="round" />
                  </g>
                  <g transform="translate(125, 103.5)">
                    <path class="dizzy-spiral dizzy-r" d="M 0 0 C 3 -3 7 -2 7 2 C 7 7 1 10 -4 8 C -10 6 -11 -2 -7 -8 C -3 -13 6 -13 11 -8" fill="none" stroke="#ffd966" stroke-width="4.4" stroke-linecap="round" />
                  </g>
                </g>

                <g id="sleepyEyes" opacity="0">
                  <path d="M 63 105 Q 75 114.5 87 105" fill="none" stroke="#ffd966" stroke-width="6.2" stroke-linecap="round" />
                  <path d="M 113 105 Q 125 114.5 137 105" fill="none" stroke="#ffd966" stroke-width="6.2" stroke-linecap="round" />
                </g>
              </g>

              <!-- Cute tiny golden 'o' blowing mouth (visible during bubble-blow!) -->
              <circle id="blowMouth" cx="100" cy="127" r="5.5" fill="#ffd966" opacity="0" style="transition: opacity 0.14s ease;" />

              <!-- Cute breathing sleep bubble -->
              <g id="sleepBubble" opacity="0" style="transition: opacity 0.35s ease;">
                <circle id="sleepBubbleC" cx="115" cy="128" r="9.5" fill="url(#bubbleGrad-${id})" stroke="#3b82f6" stroke-width="1.7" />
                <circle cx="111.5" cy="124.5" r="2.8" fill="#ffffff" opacity="0.95" />
              </g>

              <!-- ===== HIGH-CONTRAST FLOATING STATUS BADGES (All cleanly positioned outside top-right ear!) ===== -->

              <!-- 1. Thinking: Dark Thought Pill + 3 Golden Dots -->
              <g transform="translate(152, -4)">
                <g id="thinkGroup" class="badge-pop think-group" style="filter:drop-shadow(0 4px 10px rgba(17,20,28,0.16));">
                  <circle class="badge-fill" cx="3" cy="36" r="4.2" />
                  <circle class="badge-fill" cx="12" cy="27" r="5.6" />
                  <rect class="badge-fill" x="15" y="0" width="48" height="28" rx="14" />
                  <circle class="think-dot td1" cx="28" cy="14" r="3.6" fill="#ffd966" />
                  <circle class="think-dot td2" cx="39" cy="14" r="3.6" fill="#ffd966" />
                  <circle class="think-dot td3" cx="50" cy="14" r="3.6" fill="#ffd966" />
                </g>
              </g>

              <!-- 2. Listening: Dark Voice-Wave Pill -->
              <g transform="translate(162, 4)">
                <g id="listenGroup" class="badge-pop listen-group" style="filter:drop-shadow(0 4px 10px rgba(17,20,28,0.16));">
                  <rect class="badge-fill" x="0" y="0" width="36" height="28" rx="14" />
                  <rect class="eq-bar eq1" x="9.5" y="9" width="3.6" height="10" rx="1.8" fill="#ffd966" />
                  <rect class="eq-bar eq2" x="16.2" y="6" width="3.6" height="16" rx="1.8" fill="#ffd966" />
                  <rect class="eq-bar eq3" x="22.9" y="9" width="3.6" height="10" rx="1.8" fill="#ffd966" />
                </g>
              </g>

              <!-- 3. Curious: Dark Circle '?' Badge -->
              <g transform="translate(160, 0)">
                <g id="curiousBadge" class="badge-pop curious-badge" style="filter:drop-shadow(0 4px 10px rgba(17,20,28,0.18));">
                  <g class="curious-inner">
                    <circle class="badge-fill" cx="18" cy="18" r="17" />
                    <text x="18" y="25.5" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Rounded', sans-serif" font-size="22" font-weight="850" fill="#ffd966">?</text>
                  </g>
                </g>
              </g>

              <!-- 4. Happy: Dark Circle Heart-Sparkle Badge -->
              <g transform="translate(160, 0)">
                <g id="happyBadge" class="badge-pop happy-badge" style="filter:drop-shadow(0 4px 10px rgba(17,20,28,0.18));">
                  <g class="happy-inner">
                    <circle class="badge-fill" cx="18" cy="18" r="17" />
                    <path d="M 18 25.5 C 11 20 8.5 15 12.2 11.8 C 14.5 9.8 17 11.4 18 13.4 C 19 11.4 21.5 9.8 23.8 11.8 C 27.5 15 25 20 18 25.5 Z" fill="#ff7a98" />
                    <circle cx="13.8" cy="14.2" r="1.5" fill="#ffffff" opacity="0.85" />
                  </g>
                </g>
              </g>

              <!-- 5. Combo ×3! Pill Badge (pops during 3-poke combo!) -->
              <g transform="translate(148, -6)">
                <g id="comboBadge" class="badge-pop" style="filter:drop-shadow(0 5px 12px rgba(17,20,28,0.22));">
                  <rect class="badge-fill" x="0" y="0" width="58" height="30" rx="15" />
                  <text x="29" y="20.5" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Rounded', sans-serif" font-size="14.5" font-weight="850" fill="#ffd966">×3 ♥</text>
                </g>
              </g>

              <!-- 6. Shy: Dark Pill '///' Blush Badge -->
              <g transform="translate(158, 4)">
                <g id="shyBadge" class="badge-pop shy-badge" style="filter:drop-shadow(0 4px 10px rgba(17,20,28,0.16));">
                  <g class="shy-inner">
                    <rect class="badge-fill" x="0" y="0" width="42" height="26" rx="13" />
                    <line x1="12" y1="18" x2="16" y2="8" stroke="#ff8fa3" stroke-width="3" stroke-linecap="round" />
                    <line x1="19.5" y1="18" x2="23.5" y2="8" stroke="#ff8fa3" stroke-width="3" stroke-linecap="round" />
                    <line x1="27" y1="18" x2="31" y2="8" stroke="#ff8fa3" stroke-width="3" stroke-linecap="round" />
                  </g>
                </g>
              </g>

              <!-- 7. Dizzy: Orbit Ring + Outlined Golden Stars -->
              <g id="orbitStars" class="orbit-stars">
                <ellipse cx="100" cy="16" rx="44" ry="9" fill="none" stroke="#6b7280" stroke-width="1.7" stroke-dasharray="6 5" opacity="0.72" />
                <path d="M 62 11 L 65 18 L 72 21 L 65 24 L 62 31 L 59 24 L 52 21 L 59 18 Z" fill="#ffd23f" stroke="#181b22" stroke-width="1.8" stroke-linejoin="round" />
                <path d="M 138 7 L 140.8 13.5 L 147.5 16 L 140.8 18.5 L 138 25 L 135.2 18.5 L 128.5 16 L 135.2 13.5 Z" fill="#ffe066" stroke="#181b22" stroke-width="1.8" stroke-linejoin="round" />
                <circle cx="100" cy="7" r="4.2" fill="#ffd23f" stroke="#181b22" stroke-width="1.6" />
              </g>

              <!-- 8. Sleepy: Bold Outlined Z z -->
              <g id="zzzGroup">
                <text id="zzz1" class="zzz z1" x="168" y="36" font-size="23">Z</text>
                <text id="zzz2" class="zzz z2" x="188" y="18" font-size="16">z</text>
              </g>
            </g>

            <!-- Interactive Floating Bubbles, Confetti & Sparkles FX Layers -->
            <g id="bubbleLayer"></g>
            <g id="confettiLayer"></g>
            <g id="fxLayer"></g>
          </svg>
        </div>
      `;
    }

    _cacheEls() {
      const sr = this.shadowRoot;
      this._svg = sr.querySelector('svg');
      this._wrap = sr.querySelector('.wrap');
      this._bodyRoot = sr.getElementById('bodyRoot');
      this._shadowEl = sr.getElementById('groundShadow');
      this._rimEl = sr.getElementById('darkRim');
      this._chargeMeter = sr.getElementById('chargeMeter');
      this._chargeArc = sr.getElementById('chargeArc');
      this._speedLines = sr.getElementById('speedLines');
      this._groundFxLayer = sr.getElementById('groundFxLayer');
      this._eyesGroup = sr.getElementById('eyesGroup');
      this._normalEyes = sr.getElementById('normalEyes');
      this._happyEyes = sr.getElementById('happyEyes');
      this._shyEyes = sr.getElementById('shyEyes');
      this._dizzyEyes = sr.getElementById('dizzyEyes');
      this._sleepyEyes = sr.getElementById('sleepyEyes');
      this._blowMouth = sr.getElementById('blowMouth');
      this._sleepBubble = sr.getElementById('sleepBubble');
      this._sleepBubbleC = sr.getElementById('sleepBubbleC');
      this._leftEye = sr.getElementById('leftEye');
      this._rightEye = sr.getElementById('rightEye');
      this._leftCatch = sr.getElementById('leftCatch');
      this._rightCatch = sr.getElementById('rightCatch');
      this._blushGroup = sr.getElementById('blushGroup');
      this._thinkGroup = sr.getElementById('thinkGroup');
      this._listenGroup = sr.getElementById('listenGroup');
      this._curiousBadge = sr.getElementById('curiousBadge');
      this._happyBadge = sr.getElementById('happyBadge');
      this._comboBadge = sr.getElementById('comboBadge');
      this._shyBadge = sr.getElementById('shyBadge');
      this._orbitStars = sr.getElementById('orbitStars');
      this._zzz1 = sr.getElementById('zzz1');
      this._zzz2 = sr.getElementById('zzz2');
      this._bubbleLayer = sr.getElementById('bubbleLayer');
      this._confettiLayer = sr.getElementById('confettiLayer');
      this._fxLayer = sr.getElementById('fxLayer');
      this._updateShadowVis();
      this._updateTheme();
    }

    _bindEvents() {
      this._wrap.addEventListener('pointerenter', () => {
        if (!this.hasAttribute('interactive')) return;
        this._wakeUp();
        this._isHovered = true;
        this._vsy += 0.58;
        this._vsx -= 0.4;
        this._vty -= 30;
      });

      this._wrap.addEventListener('pointerleave', () => {
        this._isHovered = false;
        this._isBeingPetted = false;
        this._petFlips = 0;
        this._lastPetX = null;
      });

      this._wrap.addEventListener('pointerdown', (e) => {
        if (e.target && e.target.closest && e.target.closest('.bubble-node')) return;
        if (!this.hasAttribute('interactive')) return;
        e.preventDefault();
        this._wakeUp();
        this._isPressed = true;
        this._pressStart = performance.now();
        this._pressOrigin = { x: e.clientX, y: e.clientY };
        this._dragOffset = { x: 0, y: 0 };
        this._vsx += 1.3;
        this._vsy -= 1.2;
      });
    }

    _onScroll() {
      if (!this.hasAttribute('scroll-react')) return;
      const dy = window.scrollY - this._lastScrollY;
      this._lastScrollY = window.scrollY;
      if (Math.abs(dy) < 2) return;
      const clamped = Math.max(-28, Math.min(28, dy));
      this._vty -= clamped * 2.2;
      this._vsy += Math.abs(clamped) * 0.015;
      this.lookAt(0, clamped > 0 ? 0.7 : -0.7, 350);
    }

    _onPointerUp() {
      if (!this._isPressed) return;
      const now = performance.now();
      const heldMs = now - this._pressStart;
      const dragDist = Math.hypot(this._dragOffset.x, this._dragOffset.y);
      this._isPressed = false;
      this._dragOffset = { x: 0, y: 0 };

      if (dragDist > 16) {
        this._vsy += 1.6;
        this._vsx -= 1.25;
        SFX.play('boing');
        this._spawnSparkles(7, false);
        this._setTempState('happy', 1100);
        this.dispatchEvent(new CustomEvent('botamon-stretch', { bubbles: true, composed: true }));
        return;
      }

      if (heldMs > 300) {
        const power = Math.min(1.35, 0.95 + (heldMs - 300) / 700);
        this.hop(power);
        this._setTempState('happy', 1350);
        this.dispatchEvent(new CustomEvent('botamon-hop', { bubbles: true, composed: true }));
        return;
      }

      if (now - this._lastClickAt < 340) this._clickCount += 1;
      else this._clickCount = 1;
      this._lastClickAt = now;
      clearTimeout(this._singleClickTimer);

      if (this._clickCount === 1) {
        this._vsx += 1.8;
        this._vsy -= 1.6;
        this._singleClickTimer = setTimeout(() => {
          if (this._clickCount === 1) this.poke(1050);
        }, 210);
      } else if (this._clickCount === 2) {
        this._singleClickTimer = setTimeout(() => {
          if (this._clickCount === 2) this.blowBubbles(5);
        }, 180);
      } else if (this._clickCount >= 3) {
        this._clickCount = 0;
        this.celebrate();
      }
    }

    _onPointerMove(e) {
      this._lastPointerMoveAt = performance.now();
      const rect = this.getBoundingClientRect();
      if (!rect.width) return;

      if (this._isPressed) {
        const rawDx = e.clientX - this._pressOrigin.x;
        const rawDy = e.clientY - this._pressOrigin.y;
        this._dragOffset.x = Math.tanh(rawDx / 60) * 26;
        this._dragOffset.y = Math.tanh(rawDy / 60) * 22;
      }

      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      const dist = Math.hypot(dx, dy) || 1;

      // Circling dizzy detector
      if (this.hasAttribute('interactive') && !this._isPressed && dist > 36 && dist < rect.width * 1.45 && this._effectiveState() !== 'dizzy') {
        const ang = Math.atan2(dy, dx);
        if (this._lastAngle !== null) {
          let delta = ang - this._lastAngle;
          if (delta > Math.PI) delta -= Math.PI * 2;
          if (delta < -Math.PI) delta += Math.PI * 2;
          if (Math.abs(delta) < 1.2) {
            this._spinAccum += delta;
            this._spinDecayAt = performance.now() + 360;
            if (Math.abs(this._spinAccum) > Math.PI * 3.8) {
              this.triggerDizzy(2500);
            }
          }
        }
        this._lastAngle = ang;
      } else {
        this._lastAngle = null;
      }

      // Head petting detector
      if (this._isHovered && !this._isPressed && this.hasAttribute('interactive')) {
        const relY = (e.clientY - rect.top) / rect.height;
        if (relY >= 0.05 && relY <= 0.56) {
          if (this._lastPetX !== null) {
            const pdx = e.clientX - this._lastPetX;
            if (Math.abs(pdx) > 4) {
              const dir = pdx > 0 ? 1 : -1;
              if (this._petDir && dir !== this._petDir) {
                this._petFlips += 1;
                if (this._petFlips >= 2) {
                  if (!this._isBeingPetted) {
                    this._isBeingPetted = true;
                    SFX.play('purr');
                    this._spawnSparkles(5, true);
                    this.dispatchEvent(new CustomEvent('botamon-pet', { bubbles: true, composed: true }));
                  }
                  this._vrot += dir * 22;
                }
              }
              this._petDir = dir;
              this._lastPetX = e.clientX;
              clearTimeout(this._petResetTimer);
              this._petResetTimer = setTimeout(() => {
                this._isBeingPetted = false;
                this._petFlips = 0;
                this._petDir = 0;
              }, 460);
            }
          } else {
            this._lastPetX = e.clientX;
          }
        }
      }

      if (!this.hasAttribute('track-mouse')) {
        this._targetLookX = 0;
        this._targetLookY = 0;
        return;
      }
      if (this._autoSleeping && dist < 140) this._wakeUp();
      const mag = Math.min(1, dist / 280);
      this._targetLookX = (dx / dist) * mag * 9.5;
      this._targetLookY = (dy / dist) * mag * 6.5;
    }

    /** Crisp Pixar/Nintendo style iridescent soap bubble (100% legible on pure white & dark!) */
    _spawnBubble(idx = 0, total = 5) {
      if (!this._bubbleLayer) return;
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'bubble-node');
      const r = 12.5 + Math.random() * 6.5;

      // Outer soap sphere with crisp sky-indigo rim
      const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('r', r.toFixed(1));
      c.setAttribute('fill', `url(#bubbleGrad-${this._uid})`);
      c.setAttribute('stroke', idx % 2 === 0 ? '#3b82f6' : '#8b5cf6');
      c.setAttribute('stroke-width', '2.1');

      // Upper-left crisp curved specular crescent
      const arc = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const ar = r * 0.62;
      arc.setAttribute('d', `M ${(-ar * 0.85).toFixed(1)} ${(-ar * 0.15).toFixed(1)} A ${ar.toFixed(1)} ${ar.toFixed(1)} 0 0 1 ${(-ar * 0.1).toFixed(1)} ${(-ar * 0.88).toFixed(1)}`);
      arc.setAttribute('fill', 'none');
      arc.setAttribute('stroke', '#ffffff');
      arc.setAttribute('stroke-width', '2.6');
      arc.setAttribute('stroke-linecap', 'round');

      // Lower-right warm golden reflection dot
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('cx', (r * 0.42).toFixed(1));
      dot.setAttribute('cy', (r * 0.44).toFixed(1));
      dot.setAttribute('r', (r * 0.16).toFixed(1));
      dot.setAttribute('fill', '#ffd966');

      g.appendChild(c);
      g.appendChild(arc);
      g.appendChild(dot);
      this._bubbleLayer.appendChild(g);

      const spread = (idx / Math.max(1, total - 1)) - 0.5;
      const b = {
        el: g,
        x: 100 + spread * 24,
        y: 118,
        vx: spread * 78 + (Math.random() - 0.5) * 18,
        vy: -(52 + Math.random() * 26),
        r,
        age: 0,
        life: 2.3 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
        popped: false
      };

      g.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        this._popBubble(b, true);
      });

      this._bubbles.push(b);
    }

    _popBubble(b, byUser = false) {
      if (b.popped) return;
      b.popped = true;
      b.el.remove();
      if (byUser) {
        SFX.play('pop');
        this.dispatchEvent(new CustomEvent('botamon-bubble-pop', { bubbles: true, composed: true }));
      }
      // Crisp high-contrast pop ring + 6 splash droplets
      const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      ring.setAttribute('cx', b.x.toFixed(1));
      ring.setAttribute('cy', b.y.toFixed(1));
      ring.setAttribute('r', (b.r * 1.05).toFixed(1));
      ring.setAttribute('fill', 'none');
      ring.setAttribute('stroke', '#3b82f6');
      ring.setAttribute('stroke-width', '2.5');
      ring.setAttribute('stroke-dasharray', '5 5');
      ring.setAttribute('class', 'pop-ring');
      this._fxLayer.appendChild(ring);
      setTimeout(() => ring.remove(), 380);

      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI * 2 * i) / 6;
        const drop = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        drop.setAttribute('r', '2.8');
        drop.setAttribute('fill', i % 2 === 0 ? '#38bdf8' : '#ffd23f');
        drop.setAttribute('stroke', '#181b22');
        drop.setAttribute('stroke-width', '1.1');
        drop.setAttribute('class', 'sparkle');
        drop.setAttribute('transform', `translate(${b.x.toFixed(1)}, ${b.y.toFixed(1)})`);
        drop.style.setProperty('--dx', (Math.cos(ang) * 22).toFixed(1) + 'px');
        drop.style.setProperty('--dy', (Math.sin(ang) * 22).toFixed(1) + 'px');
        this._fxLayer.appendChild(drop);
        setTimeout(() => drop.remove(), 750);
      }
    }

    /** Crisp ground shockwave ring + cartoon dust puffs on landing */
    _spawnLandingImpact(power = 1.0) {
      if (!this._groundFxLayer) return;
      const ring = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
      ring.setAttribute('cx', '100');
      ring.setAttribute('cy', '172');
      ring.setAttribute('rx', (54 * power).toFixed(1));
      ring.setAttribute('ry', '10');
      ring.setAttribute('fill', 'none');
      ring.setAttribute('stroke', '#181b22');
      ring.setAttribute('stroke-width', '2.4');
      ring.setAttribute('stroke-dasharray', '8 6');
      ring.setAttribute('class', 'land-ring');
      this._groundFxLayer.appendChild(ring);
      setTimeout(() => ring.remove(), 460);

      // Left & right cartoon dust puffs
      [-1, 1].forEach(side => {
        for (let j = 0; j < 2; j++) {
          const puff = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          puff.setAttribute('r', (6.5 - j * 1.8).toFixed(1));
          puff.setAttribute('fill', j === 0 ? '#ffd966' : '#e5e7eb');
          puff.setAttribute('stroke', '#181b22');
          puff.setAttribute('stroke-width', '1.6');
          puff.setAttribute('class', 'dust-puff');
          puff.setAttribute('transform', `translate(${100 + side * (46 + j * 8)}, ${166 - j * 3})`);
          puff.style.setProperty('--dx', (side * (24 + j * 14)).toFixed(1) + 'px');
          puff.style.setProperty('--dy', (-10 - j * 6).toFixed(1) + 'px');
          this._groundFxLayer.appendChild(puff);
          setTimeout(() => puff.remove(), 470);
        }
      });
    }

    /** Physics-driven high-contrast outlined confetti burst for 3-combo celebration! */
    _spawnConfettiBurst(count = 14) {
      if (!this._confettiLayer) return;
      const palette = ['#ffd23f', '#ff6b8b', '#38bdf8', '#34d399', '#a78bfa'];
      for (let i = 0; i < count; i++) {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const col = palette[i % palette.length];
        const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        if (i % 3 === 0) {
          // Heart
          shape.setAttribute('d', 'M 0 5 C -6.5 -1 -8.5 -6.5 -4.2 -9 C -1.8 -10.5 0 -8.2 0 -6.4 C 0 -8.2 1.8 -10.5 4.2 -9 C 8.5 -6.5 6.5 -1 0 5 Z');
        } else if (i % 3 === 1) {
          // Crisp 4-point star
          shape.setAttribute('d', 'M 0 -7.5 L 2.2 -2.2 L 7.5 0 L 2.2 2.2 L 0 7.5 L -2.2 2.2 L -7.5 0 L -2.2 -2.2 Z');
        } else {
          // Confetti ribbon rect
          shape.setAttribute('d', 'M -5 -3 L 5 -3 L 5 3 L -5 3 Z');
        }
        shape.setAttribute('fill', col);
        shape.setAttribute('stroke', '#181b22');
        shape.setAttribute('stroke-width', '1.6');
        shape.setAttribute('stroke-linejoin', 'round');
        g.appendChild(shape);
        this._confettiLayer.appendChild(g);

        const ang = (-Math.PI * 0.92) + (Math.PI * 0.84) * (i / Math.max(1, count - 1)) + (Math.random() - 0.5) * 0.2;
        const speed = 115 + Math.random() * 95;
        this._particles.push({
          el: g,
          x: 100 + Math.cos(ang) * 26,
          y: 78 + Math.sin(ang) * 18,
          vx: Math.cos(ang) * speed,
          vy: Math.sin(ang) * speed - 45,
          rot: Math.random() * 360,
          vrot: (Math.random() - 0.5) * 460,
          age: 0,
          life: 0.95 + Math.random() * 0.45
        });
      }
    }

    /** High-contrast dark-outlined sparkles & hearts (100% readable on white!) */
    _spawnSparkles(count = 6, hearts = false) {
      if (!this._fxLayer) return;
      for (let i = 0; i < count; i++) {
        const angle = (-Math.PI * 0.9) + (Math.PI * 0.8) * (i / Math.max(1, count - 1)) + (Math.random() - 0.5) * 0.3;
        const startX = 100 + Math.cos(angle) * 58;
        const startY = 86 + Math.sin(angle) * 46;
        const dx = Math.cos(angle) * (28 + Math.random() * 22);
        const dy = Math.sin(angle) * (22 + Math.random() * 18) - 12;
        const size = 5.5 + Math.random() * 4;

        const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        if (hearts && i % 2 === 0) {
          el.setAttribute('d', 'M 0 4.5 C -6 -1.2 -8 -6.5 -4 -8.8 C -1.8 -10 0 -7.8 0 -6 C 0 -7.8 1.8 -10 4 -8.8 C 8 -6.5 6 -1.2 0 4.5 Z');
          el.setAttribute('fill', '#ff6b8b');
        } else {
          el.setAttribute('d', `M 0 ${-size} Q 0 0 ${size} 0 Q 0 0 0 ${size} Q 0 0 ${-size} 0 Q 0 0 0 ${-size} Z`);
          el.setAttribute('fill', i % 2 === 0 ? '#ffd23f' : '#38bdf8');
        }
        el.setAttribute('stroke', '#181b22');
        el.setAttribute('stroke-width', '1.5');
        el.setAttribute('stroke-linejoin', 'round');
        el.setAttribute('class', 'sparkle');
        el.setAttribute('transform', `translate(${startX.toFixed(1)}, ${startY.toFixed(1)})`);
        el.style.setProperty('--dx', dx.toFixed(1) + 'px');
        el.style.setProperty('--dy', dy.toFixed(1) + 'px');
        this._fxLayer.appendChild(el);
        setTimeout(() => el.remove(), 760);
      }
    }

    _setCapsule(el, cx, cy, w, h) {
      const clampedH = Math.max(3.2, h);
      const r = Math.min(w, clampedH) / 2;
      el.setAttribute('x', (cx - w / 2).toFixed(2));
      el.setAttribute('y', (cy - clampedH / 2).toFixed(2));
      el.setAttribute('width', w.toFixed(2));
      el.setAttribute('height', clampedH.toFixed(2));
      el.setAttribute('rx', r.toFixed(2));
    }

    _tick(now) {
      const dt = Math.min(0.04, (now - this._lastFrame) / 1000);
      this._lastFrame = now;
      const t = (now - this._t0) / 1000;

      if (now > this._spinDecayAt) this._spinAccum *= Math.exp(-5 * dt);

      if (this.hasAttribute('auto-sleep') && this._state === 'idle' && !this._autoSleeping && !this._isHovered && !this._isPressed) {
        if (now - this._lastActivity > 15000) this._autoSleeping = true;
      }

      if (this._state === 'idle' && !this._autoSleeping && now - this._lastPointerMoveAt > 4500) {
        if (now >= this._idleGlance.nextAt) {
          const r = Math.random();
          if (r < 0.35) { this._idleGlance.x = 0; this._idleGlance.y = 0; }
          else {
            this._idleGlance.x = (Math.random() - 0.5) * 14;
            this._idleGlance.y = (Math.random() - 0.5) * 7;
          }
          this._idleGlance.nextAt = now + 2200 + Math.random() * 2600;
        }
      }

      const st = this._effectiveState();

      // 1. Posture targets
      let targetSX = 1, targetSY = 1, targetTX = 0, targetTY = 0, targetRot = 0;
      let stateLookX = (now - this._lastPointerMoveAt > 4500 && st === 'idle') ? this._idleGlance.x : this._targetLookX;
      let stateLookY = (now - this._lastPointerMoveAt > 4500 && st === 'idle') ? this._idleGlance.y : this._targetLookY;
      if (this._gazeOverride && now < this._gazeOverride.until) {
        stateLookX = this._gazeOverride.x;
        stateLookY = this._gazeOverride.y;
      }

      if (st === 'idle') {
        const b = Math.sin(t * 2.3);
        targetSX = 1 + b * 0.016;
        targetSY = 1 - b * 0.016;
        targetTY = -Math.sin(t * 1.9) * 3.0;
        targetRot = stateLookX * 0.44;
      } else if (st === 'listening') {
        const b = Math.sin(t * 3.8);
        targetSX = 0.986 + b * 0.014;
        targetSY = 1.03 - b * 0.014;
        targetTY = -4.6 + Math.sin(t * 3.8) * 1.5;
        targetRot = -2.8 + stateLookX * 0.52;
      } else if (st === 'thinking') {
        targetTY = -7.2 + Math.sin(t * 2.8) * 4.2;
        targetRot = Math.sin(t * 1.7) * 5.2;
        const b = Math.sin(t * 2.8);
        targetSX = 1 - b * 0.014;
        targetSY = 1 + b * 0.014;
        stateLookX = 5.2 + Math.sin(t * 1.4) * 2.4;
        stateLookY = -7.2 + Math.cos(t * 1.8) * 1.2;
      } else if (st === 'happy') {
        const bounce = Math.abs(Math.sin(t * 6.4));
        targetTY = -bounce * 9.5;
        targetSX = 1.045 - bounce * 0.05;
        targetSY = 0.955 + bounce * 0.058;
        targetRot = this._isBeingPetted ? Math.sin(t * 8.5) * 5.5 : Math.sin(t * 6.4) * 3.6;
        stateLookX *= 0.3;
        stateLookY *= 0.3;
      } else if (st === 'curious') {
        targetRot = 8.2 + Math.sin(t * 2.2) * 1.6;
        targetTY = -3.4 + Math.sin(t * 2.2) * 1.8;
        targetSX = 0.99;
        targetSY = 1.022;
      } else if (st === 'shy') {
        targetRot = -7.5;
        targetSX = 1.05;
        targetSY = 0.94;
        targetTY = 2.0;
        stateLookX = -5.5;
        stateLookY = 2.5;
      } else if (st === 'dizzy') {
        targetRot = Math.sin(t * 10.5) * 9.5;
        targetTX = Math.sin(t * 7.5) * 4.5;
        targetTY = -2.5 + Math.cos(t * 7.5) * 2.5;
        stateLookX = Math.sin(t * 9) * 3;
        stateLookY = Math.cos(t * 9) * 2;
      } else if (st === 'sleepy') {
        const b = Math.sin(t * 1.3);
        targetSX = 1.042 + b * 0.032;
        targetSY = 0.948 - b * 0.032;
        targetTY = 2.6 - b * 1.2;
        targetRot = -2.2 + b * 0.8;
        stateLookX = 0;
        stateLookY = 3.5;
        const br = 8.0 + (b + 1) * 3.8;
        this._sleepBubbleC.setAttribute('r', br.toFixed(2));
      }

      if (now < this._puffUntil) {
        targetSX = 1.16;
        targetSY = 1.06;
        targetTY = -3;
      }

      // Charge-hop meter (from EITHER user long-press OR programmatic chargeHop() button!)
      let chargeProg = 0;
      if (this._autoChargeEnd > now && this._autoChargeStart > 0) {
        chargeProg = Math.min(1, (now - this._autoChargeStart) / (this._autoChargeEnd - this._autoChargeStart));
        targetSX = 1.12 + chargeProg * 0.12;
        targetSY = 0.86 - chargeProg * 0.11;
        targetTY = 4.5 + chargeProg * 5.5;
        targetRot = Math.sin(now * 0.072) * (chargeProg * 5.2);
      } else if (this._isPressed) {
        const dragDist = Math.hypot(this._dragOffset.x, this._dragOffset.y);
        if (dragDist > 6) {
          targetTX = this._dragOffset.x * 0.72;
          targetTY = this._dragOffset.y * 0.65;
          targetSX = 1 + Math.abs(this._dragOffset.x) * 0.006 - Math.abs(this._dragOffset.y) * 0.004;
          targetSY = 1 + Math.abs(this._dragOffset.y) * 0.006 - Math.abs(this._dragOffset.x) * 0.004;
          targetRot = this._dragOffset.x * 0.45;
        } else {
          chargeProg = Math.min(1, Math.max(0, (now - this._pressStart - 130) / 360));
          targetSX = 1.12 + chargeProg * 0.11;
          targetSY = 0.86 - chargeProg * 0.10;
          targetTY = 4.5 + chargeProg * 5.0;
          targetRot = chargeProg > 0.2 ? Math.sin(now * 0.068) * (chargeProg * 5.0) : 0;
        }
      }

      if (chargeProg > 0.06) {
        this._chargeMeter.setAttribute('opacity', Math.min(1, chargeProg * 1.4).toFixed(2));
        this._chargeArc.setAttribute('stroke-dashoffset', (82 * (1 - chargeProg)).toFixed(1));
      } else {
        this._chargeMeter.setAttribute('opacity', '0');
      }

      // 2. Spring-damper integration
      const k = 160, d = 14.2;
      this._vsx += ((targetSX - this._sx) * k - this._vsx * d) * dt;
      this._sx += this._vsx * dt;

      this._vsy += ((targetSY - this._sy) * k - this._vsy * d) * dt;
      this._sy += this._vsy * dt;

      this._vtx += ((targetTX - this._tx) * 145 - this._vtx * 13.5) * dt;
      this._tx += this._vtx * dt;

      this._vty += ((targetTY - this._ty) * 130 - this._vty * 12.8) * dt;
      this._ty += this._vty * dt;

      this._vrot += ((targetRot - this._rot) * 125 - this._vrot * 12.2) * dt;
      this._rot += this._vrot * dt;

      const eyeLerp = 1 - Math.exp(-13.5 * dt);
      this._lookX += (stateLookX - this._lookX) * eyeLerp;
      this._lookY += (stateLookY - this._lookY) * eyeLerp;

      // 3. Blink
      const isStandardEyes = (st === 'idle' || st === 'listening' || st === 'thinking' || st === 'curious');
      if (isStandardEyes) {
        if (this._blinkPhase === 'open' && now >= this._nextBlinkAt) this._blinkPhase = 'closing';
        if (this._blinkPhase === 'closing') {
          this._blink -= dt * 16.5;
          if (this._blink <= 0.06) { this._blink = 0.06; this._blinkPhase = 'opening'; }
        } else if (this._blinkPhase === 'opening') {
          this._blink += dt * 14.5;
          if (this._blink >= 1) {
            this._blink = 1;
            this._blinkPhase = 'open';
            const dbl = Math.random() < 0.22;
            this._nextBlinkAt = now + (dbl ? 175 : 2300 + Math.random() * 3200);
          }
        }
      } else {
        this._blink = 1;
      }

      // 4. Update floating interactive bubbles
      for (let i = this._bubbles.length - 1; i >= 0; i--) {
        const b = this._bubbles[i];
        if (b.popped) { this._bubbles.splice(i, 1); continue; }
        b.age += dt;
        b.y += b.vy * dt;
        b.x += (b.vx + Math.sin(b.age * 4.8 + b.phase) * 15) * dt;
        b.vx *= Math.exp(-1.6 * dt);
        const popIn = Math.min(1, b.age / 0.14);
        const wobbleX = 1 + Math.sin(b.age * 7.5 + b.phase) * 0.065;
        const wobbleY = 1 - Math.sin(b.age * 7.5 + b.phase) * 0.065;
        b.el.setAttribute('transform', `translate(${b.x.toFixed(1)}, ${b.y.toFixed(1)}) scale(${(popIn * wobbleX).toFixed(3)}, ${(popIn * wobbleY).toFixed(3)})`);
        if (b.age >= b.life) {
          this._popBubble(b, false);
          this._bubbles.splice(i, 1);
        }
      }

      // 5. Update confetti physics particles (gravity + spin)
      for (let i = this._particles.length - 1; i >= 0; i--) {
        const p = this._particles[i];
        p.age += dt;
        p.vy += 320 * dt; // Gravity
        p.vx *= Math.exp(-1.2 * dt);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vrot * dt;
        const fade = p.age > p.life * 0.65 ? Math.max(0, 1 - (p.age - p.life * 0.65) / (p.life * 0.35)) : 1;
        p.el.setAttribute('opacity', fade.toFixed(2));
        p.el.setAttribute('transform', `translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)}) rotate(${p.rot.toFixed(1)})`);
        if (p.age >= p.life) {
          p.el.remove();
          this._particles.splice(i, 1);
        }
      }

      // 6. Apply SVG transforms
      this._bodyRoot.setAttribute(
        'transform',
        `translate(${(100 + this._tx).toFixed(2)}, ${(167 + this._ty).toFixed(2)}) rotate(${this._rot.toFixed(2)}) scale(${this._sx.toFixed(4)}, ${this._sy.toFixed(4)}) translate(-100, -167)`
      );

      const lift = Math.max(-8, -this._ty);
      const shScale = Math.max(0.55, (1 - lift * 0.015) * (0.5 + this._sx * 0.5));
      const shOpacity = Math.max(0.03, 0.10 - lift * 0.003);
      this._shadowEl.setAttribute('cx', (100 + this._tx * 0.65).toFixed(1));
      this._shadowEl.setAttribute('rx', (58 * shScale).toFixed(1));
      this._shadowEl.setAttribute('opacity', shOpacity.toFixed(3));

      // Speedlines during hop/combo launch
      this._speedLines.classList.toggle('active', now < this._speedLinesUntil);

      // Blowing 'o' mouth during bubble-blow
      this._blowMouth.setAttribute('opacity', now < this._blowMouthUntil ? '1' : '0');

      // Eyes & Badges visibility
      this._eyesGroup.setAttribute('transform', `translate(${this._lookX.toFixed(2)}, ${this._lookY.toFixed(2)})`);

      this._normalEyes.setAttribute('opacity', isStandardEyes ? '1' : '0');
      this._happyEyes.setAttribute('opacity', st === 'happy' ? '1' : '0');
      this._shyEyes.setAttribute('opacity', st === 'shy' ? '1' : '0');
      this._dizzyEyes.setAttribute('opacity', st === 'dizzy' ? '1' : '0');
      this._dizzyEyes.classList.toggle('active', st === 'dizzy');
      this._sleepyEyes.setAttribute('opacity', st === 'sleepy' ? '1' : '0');

      const showCombo = now < this._comboBadgeUntil;
      const showCharge = chargeProg > 0.06;
      const showShyBadge = st === 'shy' && !showCharge && now >= this._puffUntil;
      const showHappyBadge = st === 'happy' && !showCombo;

      this._blushGroup.setAttribute('opacity', (st === 'happy' || st === 'shy') ? '1' : '0');
      this._sleepBubble.setAttribute('opacity', st === 'sleepy' ? '1' : '0');
      this._orbitStars.classList.toggle('active', st === 'dizzy');
      this._curiousBadge.classList.toggle('active', st === 'curious');
      this._thinkGroup.classList.toggle('active', st === 'thinking');
      this._listenGroup.classList.toggle('active', st === 'listening');
      this._happyBadge.classList.toggle('active', showHappyBadge);
      this._comboBadge.classList.toggle('active', showCombo);
      this._shyBadge.classList.toggle('active', showShyBadge);
      this._zzz1.classList.toggle('active', st === 'sleepy');
      this._zzz2.classList.toggle('active', st === 'sleepy');

      if (isStandardEyes) {
        const gazeNorm = this._lookX / 9.5;
        let lw = EYE_W * (1 + gazeNorm * 0.065);
        let rw = EYE_W * (1 - gazeNorm * 0.065);
        let lh = EYE_H;
        let rh = EYE_H;

        if (st === 'listening') { lw *= 1.04; rw *= 1.04; lh *= 1.07; rh *= 1.07; }
        else if (st === 'curious') { lw *= 0.88; lh *= 0.84; rw *= 1.10; rh *= 1.15; }
        else if (this._isHovered && !this._isPressed) { lh *= 1.05; rh *= 1.05; }

        if (this._isPressed) { lh *= 0.76; rh *= 0.76; lw *= 1.06; rw *= 1.06; }

        const squeeze = Math.abs(gazeNorm) * 2.2;
        this._setCapsule(this._leftEye, EYE_LX + squeeze * 0.5, EYE_CY, lw, lh * this._blink);
        this._setCapsule(this._rightEye, EYE_RX - squeeze * 0.5, EYE_CY, rw, rh * this._blink);
        // 眼睛高光跟着眼睛走，眨眼时隐去
        const cOp = this._blink > 0.55 ? '0.92' : '0';
        const lcx = EYE_LX + squeeze * 0.5 - lw * 0.2, rcx = EYE_RX - squeeze * 0.5 - rw * 0.2;
        const ccy = EYE_CY - lh * this._blink * 0.24;
        this._leftCatch.setAttribute('cx', lcx.toFixed(2)); this._leftCatch.setAttribute('cy', ccy.toFixed(2)); this._leftCatch.setAttribute('opacity', cOp);
        this._rightCatch.setAttribute('cx', rcx.toFixed(2)); this._rightCatch.setAttribute('cy', ccy.toFixed(2)); this._rightCatch.setAttribute('opacity', cOp);
      }

      this._raf = requestAnimationFrame(this._tick);
    }
  }

  customElements.define('botamon-dot', BotamonDot);
})();
