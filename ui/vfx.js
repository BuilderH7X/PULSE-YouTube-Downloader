/* ============================================================================
   PULSE VFX Engine — 60fps Aurora, Particle Field, Warp Suction, Shockwaves,
   Celebration Burst, Live Spectrum Visualizer, 3D Tilt & Web Audio Micro-SFX
   ============================================================================ */

(function () {
  "use strict";

  const PALETTES = {
    video: {
      orbs: [
        [0, 240, 255],
        [79, 124, 255],
        [139, 92, 246],
      ],
      particles: [
        [110, 246, 255],
        [140, 170, 255],
        [184, 146, 255],
      ],
      ring: [0, 240, 255],
    },
    audio: {
      orbs: [
        [255, 46, 136],
        [255, 159, 28],
        [168, 85, 247],
      ],
      particles: [
        [255, 130, 188],
        [255, 198, 112],
        [204, 148, 255],
      ],
      ring: [255, 46, 136],
    },
    complete: {
      orbs: [
        [16, 245, 160],
        [0, 240, 255],
        [255, 209, 102],
      ],
      particles: [
        [110, 255, 200],
        [120, 248, 255],
        [255, 224, 138],
      ],
      ring: [16, 245, 160],
    },
  };

  const lerp = (a, b, t) => a + (b - a) * t;
  const lerpRGB = (c1, c2, t) => [
    lerp(c1[0], c2[0], t),
    lerp(c1[1], c2[1], t),
    lerp(c1[2], c2[2], t),
  ];
  const rgba = (c, a) => `rgba(${c[0] | 0}, ${c[1] | 0}, ${c[2] | 0}, ${a})`;

  class AmbientCanvas {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.width = window.innerWidth;
      this.height = window.innerHeight;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);

      this.targetTheme = "video";
      this.mode = "idle"; // idle | loading | downloading | complete
      this.energy = 0; // 0..1 intensity driven by download speed
      this.time = 0;

      this.currentOrbs = PALETTES.video.orbs.map((c) => [...c]);
      this.currentParticles = PALETTES.video.particles.map((c) => [...c]);
      this.currentRing = [...PALETTES.video.ring];

      this.mouse = { x: this.width * 0.5, y: this.height * 0.5, active: false };
      this.particles = [];
      this.shockwaves = [];
      this.sparks = [];
      this.flashAlpha = 0;

      this.resize();
      this._initParticles();
      this._bindEvents();
      this._raf = requestAnimationFrame(this._loop.bind(this));
    }

    _bindEvents() {
      window.addEventListener("resize", () => this.resize());
      window.addEventListener("pointermove", (e) => {
        this.mouse.x = e.clientX;
        this.mouse.y = e.clientY;
        this.mouse.active = true;
      });
      window.addEventListener("pointerleave", () => {
        this.mouse.active = false;
      });
    }

    resize() {
      this.width = window.innerWidth;
      this.height = window.innerHeight;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.floor(this.width * this.dpr);
      this.canvas.height = Math.floor(this.height * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }

    _initParticles() {
      const count = Math.min(82, Math.max(46, Math.floor((this.width * this.height) / 15000)));
      this.particles = [];
      for (let i = 0; i < count; i++) {
        this.particles.push(this._makeParticle(true));
      }
    }

    _makeParticle(randomPos) {
      const w = this.width;
      const h = this.height;
      return {
        x: randomPos ? Math.random() * w : Math.random() < 0.5 ? -10 : w + 10,
        y: randomPos ? Math.random() * h : Math.random() * h,
        vx: (Math.random() - 0.5) * 0.42,
        vy: (Math.random() - 0.5) * 0.36 - 0.08,
        r: Math.random() * 2.1 + 0.7,
        alpha: Math.random() * 0.55 + 0.18,
        colorIdx: iMod(Math.floor(Math.random() * 3), 3),
        phase: Math.random() * Math.PI * 2,
      };
    }

    setTheme(theme) {
      if (PALETTES[theme]) this.targetTheme = theme;
    }

    setMode(mode) {
      this.mode = mode;
    }

    setEnergy(normEnergy) {
      this.energy = Math.max(0, Math.min(1, normEnergy));
    }

    triggerShockwave(x, y, maxRadius, colorRGB, lineWidth = 2.5) {
      const col = colorRGB || [...this.currentRing];
      this.shockwaves.push({
        x: x ?? this.width * 0.5,
        y: y ?? this.height * 0.5,
        r: 12,
        maxR: maxRadius || Math.hypot(this.width, this.height) * 0.48,
        alpha: 0.75,
        color: col,
        lineWidth,
      });
    }

    triggerClickSparks(x, y, count = 14) {
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
        const speed = Math.random() * 3.8 + 1.4;
        const col = this.currentParticles[i % 3];
        this.sparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: Math.random() * 2.6 + 1.2,
          life: 1,
          decay: Math.random() * 0.025 + 0.022,
          gravity: 0.06,
          spin: 0,
          angle,
          shape: "circle",
          color: [...col],
        });
      }
    }

    triggerCelebration(cx, cy) {
      const x = cx ?? this.width * 0.5;
      const y = cy ?? this.height * 0.46;
      this.flashAlpha = 0.24;

      // Triple expanding shockwave rings
      this.triggerShockwave(x, y, Math.max(this.width, this.height) * 0.56, [16, 245, 160], 3.5);
      setTimeout(() => this.triggerShockwave(x, y, Math.max(this.width, this.height) * 0.44, [0, 240, 255], 2.5), 110);
      setTimeout(() => this.triggerShockwave(x, y, Math.max(this.width, this.height) * 0.34, [255, 209, 102], 2.0), 230);

      // 140 glowing sparks, diamonds & ribbons
      const palette = [
        [16, 245, 160],
        [0, 240, 255],
        [255, 209, 102],
        [255, 255, 255],
        [168, 85, 247],
      ];
      for (let i = 0; i < 140; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = Math.pow(Math.random(), 0.7) * 11.5 + 2.5;
        const shapeRoll = Math.random();
        const shape = shapeRoll < 0.55 ? "circle" : shapeRoll < 0.8 ? "diamond" : "ribbon";
        this.sparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - Math.random() * 2.4,
          size: shape === "ribbon" ? Math.random() * 7 + 5 : Math.random() * 3.8 + 1.6,
          life: 1,
          decay: Math.random() * 0.011 + 0.007,
          gravity: 0.14,
          spin: (Math.random() - 0.5) * 0.25,
          angle: Math.random() * Math.PI * 2,
          shape,
          color: palette[i % palette.length],
        });
      }
    }

    _loop() {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const speedMul = this.mode === "downloading" ? 1.85 + this.energy * 1.4 : this.mode === "loading" ? 1.5 : 1;
      this.time += 0.008 * speedMul;

      // Smoothly interpolate theme colors
      const target = PALETTES[this.targetTheme] || PALETTES.video;
      for (let i = 0; i < 3; i++) {
        this.currentOrbs[i] = lerpRGB(this.currentOrbs[i], target.orbs[i], 0.045);
        this.currentParticles[i] = lerpRGB(this.currentParticles[i], target.particles[i], 0.05);
      }
      this.currentRing = lerpRGB(this.currentRing, target.ring, 0.06);

      // Deep background base
      ctx.fillStyle = "#05060c";
      ctx.fillRect(0, 0, w, h);

      // Drifting iridescent aurora orbs
      const orbConfigs = [
        {
          cx: w * (0.24 + Math.sin(this.time * 0.72) * 0.14),
          cy: h * (0.22 + Math.cos(this.time * 0.55) * 0.12),
          rad: Math.max(w, h) * 0.44,
          alpha: this.mode === "downloading" ? 0.26 : 0.18,
          col: this.currentOrbs[0],
        },
        {
          cx: w * (0.78 + Math.cos(this.time * 0.61) * 0.13),
          cy: h * (0.74 + Math.sin(this.time * 0.48) * 0.14),
          rad: Math.max(w, h) * 0.46,
          alpha: this.mode === "downloading" ? 0.24 : 0.17,
          col: this.currentOrbs[1],
        },
        {
          cx: w * (0.52 + Math.sin(this.time * 0.44 + 1.8) * 0.18),
          cy: h * (0.52 + Math.cos(this.time * 0.68 + 0.9) * 0.16),
          rad: Math.max(w, h) * 0.36,
          alpha: this.mode === "complete" ? 0.25 : this.mode === "downloading" ? 0.2 : 0.12,
          col: this.currentOrbs[2],
        },
      ];

      ctx.save();
      ctx.globalCompositeOperation = "screen";
      for (const orb of orbConfigs) {
        const g = ctx.createRadialGradient(orb.cx, orb.cy, 0, orb.cx, orb.cy, orb.rad);
        g.addColorStop(0, rgba(orb.col, orb.alpha));
        g.addColorStop(0.55, rgba(orb.col, orb.alpha * 0.3));
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(orb.cx, orb.cy, orb.rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Subtle horizon grid glow during download
      if (this.mode === "downloading") {
        this._drawEnergyGrid(ctx, w, h);
      }

      // Luminous particles + cursor constellation + download suction streams
      const cx = w * 0.34;
      const cy = h * 0.5;
      const isDownloading = this.mode === "downloading";

      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        p.phase += 0.03;

        if (isDownloading) {
          const dx = cx - p.x;
          const dy = cy - p.y;
          const dist = Math.hypot(dx, dy) || 1;
          const pull = 0.065 + this.energy * 0.16;
          p.vx = p.vx * 0.92 + (dx / dist) * pull;
          p.vy = p.vy * 0.92 + (dy / dist) * pull;
          // Tangential swirl
          p.vx += (-dy / dist) * 0.035;
          p.vy += (dx / dist) * 0.035;

          const prevX = p.x;
          const prevY = p.y;
          p.x += p.vx * (1.8 + this.energy * 2.2);
          p.y += p.vy * (1.8 + this.energy * 2.2);

          // Draw velocity streak
          const col = this.currentParticles[p.colorIdx];
          ctx.strokeStyle = rgba(col, p.alpha * 0.72);
          ctx.lineWidth = p.r * 0.9;
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();

          if (dist < 42) {
            // Respawn at outer edge
            const edge = Math.floor(Math.random() * 4);
            if (edge === 0) { p.x = Math.random() * w; p.y = -12; }
            else if (edge === 1) { p.x = w + 12; p.y = Math.random() * h; }
            else if (edge === 2) { p.x = Math.random() * w; p.y = h + 12; }
            else { p.x = -12; p.y = Math.random() * h; }
            p.vx = (Math.random() - 0.5) * 0.8;
            p.vy = (Math.random() - 0.5) * 0.8;
          }
        } else {
          // Gentle mouse parallax/repulsion
          if (this.mouse.active) {
            const dx = p.x - this.mouse.x;
            const dy = p.y - this.mouse.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < 14000 && d2 > 4) {
              const force = (1 - Math.sqrt(d2) / 118) * 0.14;
              p.x += (dx / Math.sqrt(d2)) * force;
              p.y += (dy / Math.sqrt(d2)) * force;
            }
          }
          p.x += p.vx;
          p.y += p.vy;

          if (p.x < -16) p.x = w + 14;
          if (p.x > w + 16) p.x = -14;
          if (p.y < -16) p.y = h + 14;
          if (p.y > h + 16) p.y = -14;
        }

        const twinkle = 0.72 + Math.sin(p.phase) * 0.28;
        const col = this.currentParticles[p.colorIdx];
        ctx.fillStyle = rgba(col, p.alpha * twinkle);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Constellation filaments near cursor (idle/ready mode)
      if (!isDownloading && this.mouse.active) {
        const mx = this.mouse.x;
        const my = this.mouse.y;
        const near = [];
        for (const p of this.particles) {
          if (Math.hypot(p.x - mx, p.y - my) < 165) near.push(p);
        }
        for (let i = 0; i < near.length; i++) {
          for (let j = i + 1; j < near.length; j++) {
            const d = Math.hypot(near[i].x - near[j].x, near[i].y - near[j].y);
            if (d < 110) {
              const a = (1 - d / 110) * 0.22;
              ctx.strokeStyle = rgba(this.currentRing, a);
              ctx.lineWidth = 0.85;
              ctx.beginPath();
              ctx.moveTo(near[i].x, near[i].y);
              ctx.lineTo(near[j].x, near[j].y);
              ctx.stroke();
            }
          }
        }
      }

      // Expanding shockwave rings
      for (let i = this.shockwaves.length - 1; i >= 0; i--) {
        const sw = this.shockwaves[i];
        sw.r += (sw.maxR - sw.r) * 0.085 + 3.2;
        sw.alpha *= 0.945;
        if (sw.alpha < 0.015 || sw.r >= sw.maxR) {
          this.shockwaves.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.strokeStyle = rgba(sw.color, sw.alpha);
        ctx.lineWidth = sw.lineWidth;
        ctx.shadowColor = rgba(sw.color, sw.alpha);
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Sparks & celebration confetti
      ctx.save();
      for (let i = this.sparks.length - 1; i >= 0; i--) {
        const s = this.sparks[i];
        s.vx *= 0.968;
        s.vy = s.vy * 0.968 + s.gravity;
        s.x += s.vx;
        s.y += s.vy;
        s.angle += s.spin;
        s.life -= s.decay;
        if (s.life <= 0) {
          this.sparks.splice(i, 1);
          continue;
        }

        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.angle);
        ctx.globalAlpha = Math.max(0, s.life);
        ctx.fillStyle = rgba(s.color, 1);
        ctx.shadowColor = rgba(s.color, 0.85);
        ctx.shadowBlur = 10;

        if (s.shape === "circle") {
          ctx.beginPath();
          ctx.arc(0, 0, s.size, 0, Math.PI * 2);
          ctx.fill();
        } else if (s.shape === "diamond") {
          const r = s.size * 1.25;
          ctx.beginPath();
          ctx.moveTo(0, -r);
          ctx.lineTo(r * 0.72, 0);
          ctx.lineTo(0, r);
          ctx.lineTo(-r * 0.72, 0);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillRect(-s.size * 0.5, -s.size * 0.22, s.size, s.size * 0.44);
        }
        ctx.restore();
      }
      ctx.restore();

      // Celebration flash bloom
      if (this.flashAlpha > 0.005) {
        ctx.fillStyle = rgba(this.currentRing, this.flashAlpha);
        ctx.fillRect(0, 0, w, h);
        this.flashAlpha *= 0.9;
      }

      this._raf = requestAnimationFrame(this._loop.bind(this));
    }

    _drawEnergyGrid(ctx, w, h) {
      const horizon = h * 0.74;
      const offset = (this.time * 90) % 44;
      ctx.save();
      ctx.strokeStyle = rgba(this.currentRing, 0.065 + this.energy * 0.055);
      ctx.lineWidth = 1;

      // Perspective horizontal lines
      for (let i = 0; i < 8; i++) {
        const t = ((i * 44 + offset) / (8 * 44));
        const y = horizon + Math.pow(t, 1.9) * (h - horizon + 20);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      // Radiating vertical lines
      const vanishX = w * 0.5;
      for (let j = -7; j <= 7; j++) {
        ctx.beginPath();
        ctx.moveTo(vanishX + j * 28, horizon);
        ctx.lineTo(vanishX + j * 180, h + 10);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function iMod(n, m) {
    return ((n % m) + m) % m;
  }

  /* ---- Live Reactive Spectrum Bars (Download Core) ---- */
  class SpectrumVisualizer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.bars = 42;
      this.values = new Float32Array(this.bars);
      this.active = false;
      this.energy = 0.25;
      this.theme = "video";
      this.t = 0;
      this._raf = requestAnimationFrame(this._loop.bind(this));
    }

    setState(active, energy, theme) {
      this.active = active;
      this.energy = Math.max(0.15, Math.min(1, energy));
      if (theme) this.theme = theme;
    }

    _loop() {
      const ctx = this.ctx;
      const w = this.canvas.width;
      const h = this.canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (this.active) {
        this.t += 0.11 + this.energy * 0.12;
        const gap = w / this.bars;
        const barW = Math.max(3, gap * 0.56);
        const pal = PALETTES[this.theme] || PALETTES.video;

        for (let i = 0; i < this.bars; i++) {
          const norm = i / (this.bars - 1);
          const arch = Math.sin(norm * Math.PI);
          const wave =
            Math.abs(Math.sin(this.t * 1.3 + i * 0.34)) * 0.55 +
            Math.abs(Math.cos(this.t * 0.85 - i * 0.52)) * 0.35 +
            Math.random() * 0.16;
          const target = Math.max(0.08, wave * (0.4 + arch * 0.65) * (0.55 + this.energy * 0.6));
          this.values[i] = lerp(this.values[i], target, 0.28);

          const bh = Math.min(h - 4, this.values[i] * (h - 6));
          const x = i * gap + (gap - barW) * 0.5;
          const y = (h - bh) * 0.5;
          const c = lerpRGB(pal.orbs[0], pal.orbs[2], norm);

          const grad = ctx.createLinearGradient(x, y, x, y + bh);
          grad.addColorStop(0, rgba(c, 0.95));
          grad.addColorStop(1, rgba(pal.orbs[1], 0.45));

          ctx.fillStyle = grad;
          ctx.beginPath();
          if (ctx.roundRect) {
            ctx.roundRect(x, y, barW, bh, 4);
          } else {
            ctx.rect(x, y, barW, bh);
          }
          ctx.fill();
        }
      }

      this._raf = requestAnimationFrame(this._loop.bind(this));
    }
  }

  /* ---- 3D Spring-Damped Perspective Card Tilt ---- */
  class TiltController {
    constructor(card, glare) {
      this.card = card;
      this.glare = glare;
      this.tx = 0;
      this.ty = 0;
      this.cx = 0;
      this.cy = 0;
      this.hovering = false;
      this._bind();
      this._loop();
    }

    _bind() {
      this.card.addEventListener("pointermove", (e) => {
        const rect = this.card.getBoundingClientRect();
        const px = (e.clientX - rect.left) / rect.width;
        const py = (e.clientY - rect.top) / rect.height;
        this.tx = (px - 0.5) * 9;
        this.ty = (0.5 - py) * 7;
        this.hovering = true;
        if (this.glare) {
          this.glare.style.background = `radial-gradient(380px circle at ${px * 100}% ${py * 100}%, rgba(255,255,255,0.17), transparent 58%)`;
        }
      });
      this.card.addEventListener("pointerleave", () => {
        this.tx = 0;
        this.ty = 0;
        this.hovering = false;
      });
    }

    _loop() {
      this.cx = lerp(this.cx, this.tx, 0.12);
      this.cy = lerp(this.cy, this.ty, 0.12);
      if (Math.abs(this.cx) > 0.01 || Math.abs(this.cy) > 0.01) {
        this.card.style.transform = `perspective(1100px) rotateY(${this.cx.toFixed(2)}deg) rotateX(${this.cy.toFixed(2)}deg)`;
      } else if (!this.hovering) {
        this.card.style.transform = "";
      }
      requestAnimationFrame(() => this._loop());
    }
  }

  /* ---- Synthesized Web Audio UI Micro-SFX ---- */
  class SoundEngine {
    constructor() {
      this.enabled = true;
      this._ctx = null;
    }

    _getCtx() {
      if (!this.enabled) return null;
      if (!this._ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this._ctx = new AudioCtx();
      }
      if (this._ctx.state === "suspended") {
        this._ctx.resume().catch(() => {});
      }
      return this._ctx;
    }

    _tone(freq, dur, type = "sine", vol = 0.055, delay = 0, slideTo = null) {
      const ctx = this._getCtx();
      if (!ctx) return;
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    click() {
      this._tone(620, 0.06, "triangle", 0.035, 0, 780);
    }

    switchFormat(isAudio) {
      if (isAudio) {
        this._tone(420, 0.09, "sine", 0.045, 0, 560);
      } else {
        this._tone(580, 0.09, "sine", 0.045, 0, 460);
      }
    }

    fetched() {
      this._tone(523.25, 0.14, "sine", 0.04, 0);
      this._tone(659.25, 0.16, "sine", 0.04, 0.06);
      this._tone(783.99, 0.22, "sine", 0.035, 0.12);
    }

    start() {
      this._tone(220, 0.28, "triangle", 0.055, 0, 540);
      this._tone(440, 0.22, "sine", 0.035, 0.04, 880);
    }

    complete() {
      // Bright harmonic chord bloom
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, idx) => {
        this._tone(n, 0.55, "sine", 0.048, idx * 0.075);
      });
    }

    error() {
      this._tone(260, 0.14, "sawtooth", 0.03, 0, 180);
      this._tone(190, 0.18, "sawtooth", 0.028, 0.09, 130);
    }
  }

  window.PULSE_VFX = {
    AmbientCanvas,
    SpectrumVisualizer,
    TiltController,
    SoundEngine,
  };
})();
