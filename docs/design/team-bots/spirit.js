/* <shiki-spirit> · living bot characters for Shikidan. Plain JS, no library.
   Attributes: kind (mochi|kitsune|kumo|ofuda|hoshi|tama), palette (sakura|lilac|sky|mint|peach|paper),
   size (px), state (idle|listening|thinking|talking|happy|blocked|sleep), track (eyes follow pointer),
   listen="right|down|left|up" (reacts to typing), shy (looks away while a password field is focused),
   calm (no idle antics, for dense lists), still (one static frame). */
(() => {
  if (customElements.get('shiki-spirit')) return;
  const NS = 'http://www.w3.org/2000/svg', INK = '#344155', W = '#ffffff';
  const mix = (a, b, t) => { const p = parseInt(a.slice(1), 16), q = parseInt(b.slice(1), 16); const c = s => Math.round(((p >> s) & 255) + ((((q >> s) & 255) - ((p >> s) & 255)) * t)); return '#' + [16, 8, 0].map(s => c(s).toString(16).padStart(2, '0')).join(''); };
  const PAL = {
    sakura: [mix('#f2b9cc', W, .55), '#f2b9cc', '#e48fad', '#a8649f'],
    lilac: [mix('#e6def7', W, .45), '#e6def7', '#c8b6f3', '#8062bd'],
    sky: [mix('#91b0dc', W, .74), mix('#91b0dc', W, .4), '#91b0dc', mix('#91b0dc', '#6b4fb0', .4)],
    mint: [mix('#dcece1', W, .5), '#dcece1', '#9dcaa8', mix('#3f7352', '#9dcaa8', .3)],
    peach: [mix('#f5dde3', W, .4), mix('#d4a091', W, .5), '#d4a091', '#9a737b'],
    paper: [W, '#f6f7fb', '#e2e6f0', '#aeb8ca'],
  };
  const KINDS = {
    mochi: { pal: 'sakura', d: 'M50 33C73 33 88 50 88 68C88 84 72 92 50 92C28 92 12 84 12 68C12 50 27 33 50 33Z', f: [50, 65], e: 11.5, es: 1, spec: [36, 47] },
    kitsune: { pal: 'peach', d: 'M50 38C72 38 87 52 87 68C87 84 71 92 50 92C29 92 13 84 13 68C13 52 28 38 50 38Z', f: [50, 67], e: 11.5, es: 1, spec: [35, 51] },
    kumo: { pal: 'sky', d: 'M27 92C14 92 7 84 9 75C3 68 7 56 19 56C18 43 32 35 44 40C49 29 67 28 73 42C86 41 95 53 90 64C97 71 92 92 77 92Z', f: [50, 71], e: 12, es: 1.02, spec: [38, 50] },
    ofuda: { pal: 'paper', d: 'M37 18H63Q72 18 72 27V81Q72 90 63 90H37Q28 90 28 81V27Q28 18 37 18Z', f: [50, 57], e: 9.5, es: .9, spec: [37, 30], float: 5 },
    hoshi: { pal: 'lilac', d: 'M50 12Q61 41 88 52Q61 63 50 92Q39 63 12 52Q39 41 50 12Z', f: [50, 55], e: 8.5, es: .82, spec: [43, 36], round: 9 },
    tama: { pal: 'lilac', f: [50, 69], e: 10.5, es: .95, spec: [38, 55], float: 6, dyn: true },
  };
  const ptr = { x: 0, y: 0, t: -1e9 };
  let lastKey = -1e9;
  addEventListener('pointermove', e => { ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = performance.now(); }, { passive: true, capture: true });
  addEventListener('keydown', () => { lastKey = performance.now(); }, true);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const live = new Set();
  let raf = 0, last = 0;
  const loop = now => {
    raf = 0; const dt = last ? Math.min(1 / 30, (now - last) / 1000) : 1 / 60; last = now;
    for (const s of live) s._tick(now, dt);
    if (live.size) raf = requestAnimationFrame(loop); else last = 0;
  };
  const wake = () => { if (!raf) raf = requestAnimationFrame(loop); };
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => { for (const e of es) { e.target._vis = e.isIntersecting; e.target._sync(); } }) : null;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const mk = (tag, at, parent) => { const n = document.createElementNS(NS, tag); for (const k in at) n.setAttribute(k, at[k]); if (parent) parent.appendChild(n); return n; };
  const sp = (v, k, d) => ({ v, t: v, vel: 0, k, d });
  const PETAL = 'M0 4.5C-3.3 2.6 -3.7 -1.7 -1.6 -4.4L0 -3.1L1.6 -4.4C3.7 -1.7 3.3 2.6 0 4.5Z';
  const HEART = 'M0 4C-6 0 -4.6 -5.4 0 -2.4C4.6 -5.4 6 0 0 4Z';
  const STAR = 'M0 -5Q.9 -.9 5 0Q.9 .9 0 5Q-.9 .9 -5 0Q-.9 -.9 0 -5Z';
  let uid = 0;

  class Spirit extends HTMLElement {
    static get observedAttributes() { return ['kind', 'palette', 'size', 'state', 'still']; }
    constructor() {
      super();
      this._id = 'sp' + (++uid); this._vis = true; this._timers = []; this._parts = [];
      this._hopY = 0; this._hopV = 0; this._spinAt = -1e9; this._ph = Math.random() * 6.28;
      this._nextBlink = 0; this._nextLook = 0; this._nextAct = 0; this._nextFx = 0; this._syl = 0; this._lastSac = 0; this._lt = [0, 0];
      this._noticeUntil = 0; this._rect = null; this._rectAt = 0; this._state = 'idle';
      this._s = {
        lx: sp(0, 520, 36), ly: sp(0, 520, 36), hx: sp(0, 80, 12), hy: sp(0, 80, 12),
        lean: sp(0, 120, 11), sq: sp(0, 380, 15), open: sp(1, 900, 48), wide: sp(1, 300, 18),
        happy: sp(0, 260, 30), sleepE: sp(0, 110, 22), squeeze: sp(0, 520, 40), brow: sp(0, 200, 24),
        ms: sp(.55, 200, 22), mo: sp(0, 700, 34), mw: sp(3.8, 200, 22), blush: sp(.8, 60, 14),
        app: sp(0, 140, 5.5), app2: sp(0, 155, 5.5), px: sp(0, 38, 7), py: sp(0, 38, 7),
        tx: sp(0, 48, 5.5), ty: sp(0, 48, 5.5), think: sp(0, 120, 20), sweat: sp(0, 120, 20),
      };
      this.attachShadow({ mode: 'open' });
    }
    connectedCallback() {
      if (!this._built) { this._build(); this._enter(this.getAttribute('state') || 'idle', true); }
      if (!this._wired) {
        this._wired = true;
        this.addEventListener('pointerenter', () => this._notice());
        this.addEventListener('pointerdown', () => this._poke());
      }
      if (!this.hasAttribute('role')) this.setAttribute('role', 'img');
      io && io.observe(this);
      this._sync();
    }
    disconnectedCallback() { io && io.unobserve(this); live.delete(this); }
    attributeChangedCallback(n, o, v) {
      if (!this._built || o === v) return;
      if (n === 'state') this._enter(v || 'idle');
      else if (n !== 'still') this._build();
      this._sync();
    }
    _sync() {
      const on = this.isConnected && this._vis && !this.hasAttribute('still') && !reduce.matches;
      if (on) { live.add(this); wake(); }
      else { live.delete(this); for (const k in this._s) this._s[k].v = this._s[k].t; this._render(this._ph); }
    }
    _later(ms, fn) { this._timers.push({ at: performance.now() + ms, fn }); }

    _build() {
      const kind = KINDS[this.getAttribute('kind')] ? this.getAttribute('kind') : 'mochi';
      const K = KINDS[kind], P = PAL[this.getAttribute('palette')] || PAL[K.pal];
      const size = Math.max(12, +this.getAttribute('size') || 40);
      const L = size >= 64 ? 2 : size >= 30 ? 1 : 0;
      Object.assign(this, { _kind: kind, _K: K, _P: P, _L: L });
      this.setAttribute('aria-label', this.getAttribute('label') || `${kind} bot`);
      const id = this._id, R = this.shadowRoot;
      R.innerHTML = `<style>:host{display:inline-block;position:relative;flex:none;width:${size}px;height:${size}px;vertical-align:middle;-webkit-tap-highlight-color:transparent}svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;transition:filter .8s ease,opacity .8s ease}</style>`;
      const svg = this._svg = mk('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' }, R);
      const defs = mk('defs', {}, svg);
      const grad = (tag, gid, at, stops) => { const g = mk(tag, { id: id + gid, ...at }, defs); stops.forEach(([o, c, a = 1, style]) => { const s = mk('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }, g); if (style) s.setAttribute('style', style); }); };
      grad('linearGradient', 'b', { x1: .2, y1: .02, x2: .8, y2: 1 }, [[0, P[0]], [.36, P[1]], [.76, P[2]], [1, P[3]]]);
      grad('radialGradient', 'v', { cx: .34, cy: .26, r: .86 }, [[0, W, .6], [.4, W, 0], [.74, P[3], 0], [1, P[3], .42]]);
      grad('radialGradient', 'h', {}, [[0, W, .95], [1, W, 0]]);
      grad('radialGradient', 's', {}, [[0, '#000', .5, 'stop-color:var(--spirit-shadow,#6f7d99)'], [1, '#000', 0, 'stop-color:var(--spirit-shadow,#6f7d99)']]);
      grad('radialGradient', 'k', {}, [[0, '#e48fad', .62], [1, '#e48fad', 0]]);
      grad('linearGradient', 'e', { x1: 0, y1: 0, x2: 0, y2: 1 }, [[.3, INK], [1, mix(INK, P[3], .55)]]);
      grad('radialGradient', 'g', {}, [[0, P[2], .5], [.6, P[2], .16], [1, P[2], 0]]);
      const fill = `url(#${id}b)`;
      if (kind === 'tama') this._glow = mk('ellipse', { cx: 50, cy: 62, rx: 48, ry: 44, fill: `url(#${id}g)` }, svg);
      this._shadow = mk('ellipse', { cx: 50, cy: 94, rx: 30, ry: 4.6, fill: `url(#${id}s)` }, svg);
      if (kind === 'kumo') { this._puff = mk('g', {}, svg); mk('circle', { r: 7, fill }, this._puff); mk('circle', { r: 7, fill: `url(#${id}v)` }, this._puff); }
      if (kind === 'hoshi') this._sat = mk('path', { d: STAR, fill: P[2] }, svg);
      const rig = this._rig = mk('g', {}, svg);
      const back = mk('g', {}, rig);
      if (kind === 'kitsune') {
        this._ears = [[-1, 'M18 56C13 40 15 24 21 15C28 19 38 30 44 41Z', 'M22 46C20 36 21 28 24 23C28 27 33 33 37 40Z'], [1, 'M82 56C87 40 85 24 79 15C72 19 62 30 56 41Z', 'M78 46C80 36 79 28 76 23C72 27 67 33 63 40Z']].map(([side, o, i]) => {
          const g = mk('g', {}, back); mk('path', { d: o, fill }, g); mk('path', { d: o, fill: `url(#${id}v)` }, g); mk('path', { d: i, fill: '#f2b9cc', opacity: .9 }, g); return { g, side };
        });
      }
      if (kind === 'ofuda') {
        const t = this._tassel = mk('g', {}, back);
        mk('path', { d: 'M50 88V99', stroke: '#a8649f', 'stroke-width': 1.6, 'stroke-linecap': 'round', fill: 'none' }, t);
        mk('circle', { cx: 50, cy: 100, r: 3, fill: '#e48fad' }, t);
        mk('path', { d: 'M47.6 102.5L46.5 110M50 103V111M52.4 102.5L53.5 110', stroke: '#e48fad', 'stroke-width': 1.5, 'stroke-linecap': 'round' }, t);
      }
      const bodyG = mk('g', {}, rig);
      const bAt = K.round ? { stroke: fill, 'stroke-width': K.round, 'stroke-linejoin': 'round' } : {};
      this._body = mk('path', { d: K.d || '', fill, ...bAt }, bodyG);
      this._vol = mk('path', { d: K.d || '', fill: `url(#${id}v)`, ...(K.round ? { stroke: `url(#${id}v)`, 'stroke-width': K.round, 'stroke-linejoin': 'round' } : {}) }, bodyG);
      if (kind === 'kitsune') mk('ellipse', { cx: 50, cy: 81, rx: 20, ry: 9.5, fill: W, opacity: .42 }, bodyG);
      if (kind === 'ofuda') {
        mk('rect', { x: 28, y: 28, width: 44, height: 5.5, fill: '#e48fad' }, bodyG);
        mk('path', { d: 'M50 70C50.5 75 49 80 50.5 84', stroke: '#8062bd', 'stroke-width': 2.6, 'stroke-linecap': 'round', fill: 'none', opacity: .55 }, bodyG);
        mk('path', { d: 'M45 76.5H55', stroke: '#8062bd', 'stroke-width': 2, 'stroke-linecap': 'round', opacity: .45 }, bodyG);
      }
      this._specG = mk('g', {}, bodyG);
      mk('ellipse', { cx: K.spec[0], cy: K.spec[1], rx: kind === 'ofuda' ? 7 : 10, ry: kind === 'ofuda' ? 4 : 6, fill: `url(#${id}h)`, transform: `rotate(-28 ${K.spec[0]} ${K.spec[1]})` }, this._specG);
      if (kind === 'mochi') {
        const b = this._bloom = mk('g', {}, rig);
        for (let i = 0; i < 5; i++) mk('path', { d: 'M0 0C-3.4 -2.6 -3.2 -8.4 -1.2 -9.6L0 -8.5L1.2 -9.6C3.2 -8.4 3.4 -2.6 0 0Z', fill: W, transform: `rotate(${i * 72})` }, b);
        mk('circle', { r: 2.1, fill: '#e48fad' }, b);
      }
      const F = K.f, es = K.es * (L === 0 ? 1.45 : 1), sw = L === 0 ? 4.4 : 2.3;
      const face = this._face = mk('g', {}, rig);
      this._blush = L >= 1 ? [-1, 1].map(sd => mk('ellipse', { cx: F[0] + sd * (K.e + 8.5), cy: F[1] + 5.5, rx: 5.2, ry: 3, fill: `url(#${id}k)` }, face)) : [];
      const arc = (d) => mk('path', { d, fill: 'none', stroke: INK, 'stroke-width': sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: 0 }, face);
      this._eyes = [-1, 1].map(sd => {
        const x = F[0] + sd * K.e, y = F[1];
        const g = mk('g', {}, face);
        mk('ellipse', { cx: 0, cy: 0, rx: 4.1 * es, ry: 5.5 * es, fill: `url(#${id}e)` }, g);
        const c = mk('g', {}, g);
        if (L >= 1) { mk('circle', { cx: 1.3 * es, cy: -2 * es, r: 1.75 * es, fill: W }, c); mk('circle', { cx: -1.4 * es, cy: 2.2 * es, r: .8 * es, fill: W, opacity: .85 }, c); }
        const r = 4.2 * es;
        return {
          g, c, x, y,
          hap: arc(`M${x - r} ${y + 1.6}Q${x} ${y - 4.6 * es} ${x + r} ${y + 1.6}`),
          slp: arc(`M${x - r} ${y}Q${x} ${y + 4.2 * es} ${x + r} ${y}`),
          sqz: arc(sd < 0 ? `M${x - 3.4 * es} ${y - 3.4 * es}L${x + 3 * es} ${y}L${x - 3.4 * es} ${y + 3.4 * es}` : `M${x + 3.4 * es} ${y - 3.4 * es}L${x - 3 * es} ${y}L${x + 3.4 * es} ${y + 3.4 * es}`),
          brow: arc(sd < 0 ? `M${x - 4.5} ${y - 9.5}L${x + 3.5} ${y - 12}` : `M${x + 4.5} ${y - 9.5}L${x - 3.5} ${y - 12}`),
        };
      });
      this._mouth = mk('path', { fill: INK, stroke: INK, 'stroke-width': L === 0 ? 3.6 : 1.9, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, face);
      if (L >= 1) {
        this._sweat = mk('g', { opacity: 0 }, face);
        mk('path', { d: 'M0 -4.5C2 -1.5 3.2 .8 3.2 2.4A3.2 3.2 0 0 1 -3.2 2.4C-3.2 .8 -2 -1.5 0 -4.5Z', fill: PAL.sky[1] }, this._sweat);
        mk('ellipse', { cx: -1, cy: 2, rx: .9, ry: 1.3, fill: W }, this._sweat);
      }
      const fx = mk('g', {}, svg);
      this._think = L >= 1 ? [0, 1, 2].map(i => mk('path', { d: STAR, fill: i === 1 ? '#91b0dc' : '#c8b6f3', opacity: 0 }, fx)) : [];
      this._parts = L >= 1 ? Array.from({ length: 7 }, () => ({ n: mk('path', { opacity: 0 }, fx), life: 0 })) : [];
      this._zs = L >= 1 ? [0, 1].map(() => { const n = mk('text', { 'font-size': 13, 'font-weight': 700, 'font-family': 'Helvetica Neue,Arial,sans-serif', fill: '#8062bd', opacity: 0 }, fx); n.textContent = 'z'; return { n, life: 0 }; }) : [];
      this._built = true;
      this._render(performance.now() / 1000);
    }

    _enter(st, snap) {
      const s = this._s; this._state = st;
      const set = o => { for (const k in o) s[k].t = o[k]; };
      set({ happy: 0, sleepE: 0, squeeze: 0, brow: 0, ms: .55, mo: 0, mw: 3.8, blush: .8, lean: 0, think: 0, sweat: 0, wide: 1 });
      this._ba = .018; this._bf = .23;
      if (st === 'listening') set({ ms: .3, mw: 3 });
      if (st === 'thinking') set({ ms: -.1, mo: .2, mw: 2.1, think: 1, blush: .5 });
      if (st === 'talking') set({ ms: .35, mw: 3.4 });
      if (st === 'happy') { set({ happy: 1, ms: 1, mo: .55, mw: 5, blush: 1 }); this._nextAct = 0; }
      if (st === 'blocked') { set({ brow: 1, ms: -.7, mo: .06, mw: 3.2, blush: .2, sweat: 1 }); if (!snap) this._flinch(); }
      if (st === 'sleep') { set({ sleepE: 1, ms: .15, mo: .14, mw: 1.8, blush: .35, lean: 5 }); this._ba = .03; this._bf = .14; this._nextAct = performance.now() + 3000; }
      if (this._svg) this._svg.style.filter = st === 'sleep' ? 'saturate(.35)' : '';
      if (this._svg) this._svg.style.opacity = st === 'sleep' ? .82 : 1;
      if (snap) for (const k in s) s[k].v = s[k].t;
    }
    _look(x, y) { const s = this._s; s.lx.t = x; s.ly.t = y; s.hx.t = x * .75; s.hy.t = y * .6; this._lt = [x, y]; this._lastSac = performance.now(); }
    _blink() { const s = this._s; s.open.t = 0; this._later(80, () => { s.open.t = 1; }); }
    _hop(k = 1) { const s = this._s; s.sq.vel -= 2.3 * k; this._later(105, () => { this._hopV = -105 * k; this._hopY = -.01; s.sq.vel += 3.4 * k; }); }
    _flinch(k = 1) { const s = this._s; s.squeeze.t = 1; s.lean.vel -= 230 * k; s.sq.vel -= 2.6 * k; this._later(650 * k, () => { if (this._state === 'blocked') s.squeeze.t = 0; this._look(-.35, .4); }); }
    _notice() {
      if (this._state === 'sleep' || this.hasAttribute('still')) return;
      const s = this._s; s.wide.t = 1.16; s.blush.vel += 2; this._noticeUntil = performance.now() + 1800;
      this._later(600, () => { s.wide.t = 1; }); if (this._hopY === 0) this._hop(.55);
    }
    _poke() { const s = this._s; s.sq.vel -= 3.2; s.app.vel += 300; s.app2.vel += 300; this._spawn('heart', 1); this._blink(); }
    _spawn(type, n) {
      for (let i = 0; i < n; i++) {
        const p = this._parts.find(q => q.life <= 0); if (!p) return;
        const petal = type === 'petal';
        Object.assign(p, { type, life: petal ? rnd(1.3, 1.9) : 1.3, x: 50 + rnd(-14, 14), y: 92 + this._hopY - (petal ? 50 : 56), vx: petal ? rnd(-55, 55) : rnd(-8, 8), vy: petal ? rnd(-75, -40) : -34, r: rnd(0, 360), vr: rnd(-260, 260), sc: petal ? rnd(.75, 1.15) : 1.1 });
        p.max = p.life;
        p.n.setAttribute('d', petal ? PETAL : type === 'heart' ? HEART : STAR);
        p.n.setAttribute('fill', petal ? (Math.random() < .5 ? '#f2b9cc' : '#e48fad') : type === 'heart' ? mix('#c8b6f3', '#e48fad', .45) : '#91b0dc');
      }
    }

    _tick(now, dt) {
      for (let i = this._timers.length - 1; i >= 0; i--) if (this._timers[i].at <= now) { const f = this._timers[i].fn; this._timers.splice(i, 1); f(); }
      const t = now / 1000, s = this._s, st = this._state, L = this._L;
      if (now > this._nextBlink && st !== 'sleep') { this._blink(); if (Math.random() < .2) this._later(240, () => this._blink()); this._nextBlink = now + rnd(2300, 6400); }
      const ae = document.activeElement;
      const shy = this.hasAttribute('shy') && ae && ae.type === 'password' && st !== 'sleep';
      const listening = this.hasAttribute('listen') && now - lastKey < 1500 && (st === 'idle' || st === 'listening');
      const tracking = L >= 1 && (this.hasAttribute('track') || now < this._noticeUntil) && now - ptr.t < 6000 && st !== 'sleep';
      if (shy) { s.lx.t = -.9; s.ly.t = .25; s.hx.t = -.8; s.hy.t = .2; s.happy.t = 1; s.blush.t = 1; this._wasShy = true; }
      else if (this._wasShy) { this._wasShy = false; s.happy.t = st === 'happy' ? 1 : 0; s.blush.t = .8; this._look(0, 0); }
      if (shy) { /* eyes politely shut */ }
      else if (listening) {
        const dir = { right: [.85, .15], left: [-.85, .15], down: [.1, .8], up: [0, -.7] }[this.getAttribute('listen')] || [.1, .8];
        if (Math.abs(this._lt[0] - dir[0]) > .05) this._look(dir[0], dir[1]);
        if (now - lastKey < 40 && now - (this._nod || 0) > 140) { this._nod = now; s.sq.vel -= .7; }
      } else if (tracking) {
        if (!this._rect || now - this._rectAt > 250) { this._rect = this.getBoundingClientRect(); this._rectAt = now; }
        const r = this._rect, tx = Math.tanh((ptr.x - r.left - r.width / 2) / 320), ty = Math.tanh((ptr.y - r.top - r.height / 2) / 260);
        const d = Math.hypot(tx - this._lt[0], ty - this._lt[1]);
        if (d > .14 || (now - this._lastSac > 650 && d > .03)) this._look(tx, ty);
      } else if (now > this._nextLook) {
        if (st === 'thinking') { this._side = -(this._side || 1); this._look(this._side * rnd(.45, .8), rnd(-.9, -.55)); this._nextLook = now + rnd(900, 1700); }
        else if (st === 'talking') { const a = Math.random() < .22; this._look(a ? rnd(-.7, .7) : rnd(-.12, .12), a ? rnd(-.3, .3) : rnd(-.05, .1)); this._nextLook = now + rnd(1400, 3000); }
        else if (st === 'sleep') { this._nextLook = now + 9e9; }
        else if (st !== 'blocked') { const c = Math.random() < .55; this._look(c ? rnd(-.12, .12) : rnd(-.8, .8), c ? rnd(-.08, .08) : rnd(-.5, .55)); this._nextLook = now + rnd(1300, 4200); }
      }
      if (st === 'thinking') s.lean.t = Math.sin(t * .9) * 4;
      if (st === 'talking' && now > this._syl) {
        if (Math.random() < .14) { s.mo.t = 0; this._syl = now + rnd(200, 420); }
        else { s.mo.t = rnd(.25, 1); this._syl = now + rnd(75, 150); if (s.mo.t > .86 && Math.random() < .5) s.sq.vel += .9; }
      }
      if (st === 'happy' && now > this._nextAct) { this._hop(1.15); this._later(130, () => this._spawn('petal', 3)); this._nextAct = now + rnd(1500, 2500); }
      if (st === 'blocked' && now > this._nextAct) { if (this._nextAct) this._flinch(.4); this._nextAct = now + rnd(5000, 8000); }
      if (st === 'sleep') {
        if (now > this._nextFx) { const z = this._zs.find(q => q.life <= 0); if (z) z.life = 2.4; this._nextFx = now + 1500; }
        if (now > this._nextAct) { s.lean.t = 11; this._later(1700, () => { if (this._state === 'sleep') { s.lean.t = 4; s.lean.vel -= 70; s.sq.vel += 1.2; } }); this._nextAct = now + rnd(6000, 9500); }
      }
      if ((st === 'idle' || st === 'listening') && L >= 1 && !this.hasAttribute('calm') && !shy && now > this._nextAct) {
        if (this._nextAct) {
          const acts = ['hop', 'tilt', 'around', 'wiggle', this._kind === 'kitsune' ? 'twitch' : this._kind === 'hoshi' ? 'spin' : 'hop'];
          const a = acts[Math.floor(Math.random() * acts.length)];
          if (a === 'hop') this._hop(.8);
          if (a === 'tilt') { s.lean.t = (Math.random() < .5 ? -1 : 1) * 8; this._later(1100, () => { s.lean.t = 0; }); }
          if (a === 'around' && !tracking) { this._look(-.8, -.1); this._later(700, () => this._look(.8, -.2)); this._later(1500, () => this._look(0, 0)); this._nextLook = now + 2400; }
          if (a === 'wiggle') s.lean.vel += 170;
          if (a === 'twitch') { s.app2.vel += 520; this._later(260, () => { s.app2.vel += 380; }); }
          if (a === 'spin') this._spinAt = now;
        }
        this._nextAct = now + rnd(5500, 12000);
      }
      const sub = dt > 1 / 90 ? 2 : 1, h = dt / sub;
      const rot = s.lean.v + s.hx.v * 4;
      s.app.t = clamp(-s.sq.v * 60, -28, 28) - (this._kind === 'ofuda' ? rot : 0);
      s.app2.t = clamp(-s.sq.v * 60, -28, 28);
      for (let i = 0; i < sub; i++) for (const k in s) { const q = s[k]; q.vel += (q.k * (q.t - q.v) - q.d * q.vel) * h; q.v += q.vel * h; }
      if (this._hopY < 0) {
        this._hopV += 820 * dt; this._hopY += this._hopV * dt;
        if (this._hopY >= 0) { if (this._hopV > 40) { s.sq.vel -= this._hopV * .022; s.app.vel += this._hopV * 1.3; s.app2.vel += this._hopV * 1.3; } this._hopY = 0; this._hopV = 0; }
      }
      for (const p of this._parts) if (p.life > 0) {
        p.life -= dt; const petal = p.type === 'petal';
        p.vy += (petal ? 55 : -12) * dt; p.vx *= 1 - 1.6 * dt; p.x += (p.vx + (petal ? Math.sin(t * 5 + p.r) * 14 : Math.sin(t * 4) * 6)) * dt; p.y += p.vy * dt; p.r += p.vr * dt * (petal ? 1 : 0);
      }
      for (const z of this._zs) if (z.life > 0) z.life -= dt;
      this._render(t);
    }

    _render(t) {
      const s = this._s, K = this._K, L = this._L, F = K.f;
      const br = Math.sin(t * 6.2832 * (this._bf || .23) + this._ph) * (this._ba || .018);
      const fl = K.float ? -K.float - Math.sin(t * 1.5 + this._ph) * 1.8 : 0;
      const sq = s.sq.v + br, sy = 1 + sq, sx = 1 - sq * .65;
      const hy = this._hopY + fl;
      const spin = this._kind === 'hoshi' ? (() => { const u = clamp((performance.now() - this._spinAt) / 950, 0, 1); return (u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2) * 360; })() : 0;
      const tremble = this._state === 'blocked' ? Math.sin(t * 41) * .35 : 0;
      const rot = s.lean.v + s.hx.v * 4 + tremble + spin + (this._kind === 'hoshi' ? Math.sin(t * .7 + this._ph) * 5 : 0);
      this._rig.setAttribute('transform', `translate(50 ${92 + hy}) rotate(${rot}) scale(${sx} ${sy}) translate(-50 -92)`);
      const lift = clamp(-hy / 26, 0, 1);
      this._shadow.setAttribute('rx', 30 * (1 - lift * .4) * (1 + Math.max(0, -sq) * .5));
      this._shadow.setAttribute('opacity', 1 - lift * .55);
      if (this._glow) this._glow.setAttribute('opacity', .75 + Math.sin(t * 2.1) * .2);
      if (this._K.dyn) {
        const tx = 40 + s.tx.v + Math.sin(t * 2.3 + this._ph) * 2.6, ty = 10 + s.ty.v + Math.sin(t * 3.1) * 1.4;
        s.tx.t = -rot * .9 - s.hx.v * 5; s.ty.t = -this._hopY * .25;
        const d = `M64 47C66 34 54 26 ${tx} ${ty}C${43 + (tx - 40) * .5} ${27 + (ty - 10) * .4} 30 36 27 57A26 26 0 1 0 64 47Z`;
        this._body.setAttribute('d', d); this._vol.setAttribute('d', d);
      }
      this._face.setAttribute('transform', `translate(${s.hx.v * 3.4} ${s.hy.v * 2.6 - br * 18})`);
      this._specG.setAttribute('transform', `translate(${-s.hx.v * 2.4} ${-s.hy.v * 1.8})`);
      const hide = clamp(Math.max(s.happy.v, s.sleepE.v, s.squeeze.v), 0, 1);
      const open = clamp(s.open.v, .06, 1.12), w = s.wide.v, es = K.es * (L === 0 ? 1.45 : 1);
      for (const e of this._eyes) {
        e.g.setAttribute('transform', `translate(${e.x + s.lx.v * 1.4} ${e.y + s.ly.v * 1.2 + (1 - open) * 1.8 * es}) scale(${w} ${w * open})`);
        e.g.setAttribute('opacity', 1 - hide);
        e.c.setAttribute('opacity', open > .5 ? 1 : 0);
        e.hap.setAttribute('opacity', clamp(s.happy.v - s.sleepE.v, 0, 1));
        e.slp.setAttribute('opacity', clamp(s.sleepE.v, 0, 1));
        e.sqz.setAttribute('opacity', clamp(s.squeeze.v, 0, 1));
        e.brow.setAttribute('opacity', clamp(s.brow.v - s.squeeze.v, 0, 1) * (L >= 1 ? 1 : 0));
      }
      const showMouth = L >= 1 || this._state === 'talking' || this._state === 'happy';
      const mx = F[0], my = F[1] + K.e * .55 + 2.2, mw = s.mw.v * (L === 0 ? 1.5 : 1), ms = s.ms.v, mo = Math.max(0, s.mo.v) * (L === 0 ? 1.3 : 1);
      this._mouth.setAttribute('d', `M${mx - mw} ${my}Q${mx} ${my + ms * 3.4} ${mx + mw} ${my}Q${mx} ${my + ms * 3.4 + mo * 9} ${mx - mw} ${my}Z`);
      this._mouth.setAttribute('opacity', showMouth ? 1 : 0);
      for (const b of this._blush) b.setAttribute('opacity', clamp(s.blush.v, 0, 1.2));
      if (this._ears) for (const { g, side } of this._ears) g.setAttribute('transform', `rotate(${side * (side < 0 ? s.app.v : s.app2.v) - rot * .45} ${side < 0 ? 33 : 67} 47)`);
      if (this._bloom) this._bloom.setAttribute('transform', `translate(69 37) rotate(${22 + s.app.v * .8 - rot * .4}) scale(${L === 0 ? 1.15 : .95})`);
      if (this._tassel) this._tassel.setAttribute('transform', `rotate(${s.app.v * .9} 50 89)`);
      if (this._puff) {
        s.px.t = 86 + rot * .25; s.py.t = 30 + hy * .7 + Math.sin(t * 1.3 + this._ph) * 2.2;
        if (!this._puffInit) { s.px.v = s.px.t; s.py.v = s.py.t; this._puffInit = true; }
        this._puff.setAttribute('transform', `translate(${s.px.v} ${s.py.v}) scale(${1 + Math.sin(t * 1.9) * .05})`);
      }
      if (this._sat) { const a = t * .9 + this._ph, front = Math.sin(a) > 0; this._sat.setAttribute('transform', `translate(${50 + Math.cos(a) * 46} ${50 + hy + Math.sin(a) * 12}) scale(${front ? .95 : .6}) rotate(${t * 40})`); this._sat.setAttribute('opacity', front ? 1 : .45); }
      if (this._sweat) { const u = (t * .55) % 1; this._sweat.setAttribute('transform', `translate(${F[0] + K.e + 11} ${F[1] - 12 + u * 5})`); this._sweat.setAttribute('opacity', clamp(s.sweat.v, 0, 1) * (u < .8 ? 1 : (1 - u) * 5)); }
      this._think.forEach((n, i) => { const a = t * 1.9 + i * 2.094, f = (Math.sin(a) + 1) / 2; n.setAttribute('transform', `translate(${74 + Math.cos(a) * 12} ${20 + hy + Math.sin(a) * 5}) scale(${(.45 + f * .5) * (L === 2 ? 1 : 1.3)}) rotate(${t * 90})`); n.setAttribute('opacity', clamp(s.think.v, 0, 1) * (.45 + f * .55)); });
      for (const p of this._parts) {
        if (p.life <= 0) { if (p.on) { p.n.setAttribute('opacity', 0); p.on = false; } continue; }
        p.on = true; const a = Math.min(1, p.life / .45) * Math.min(1, (p.max - p.life) / .12);
        p.n.setAttribute('transform', `translate(${p.x} ${p.y}) rotate(${p.r}) scale(${p.sc * (p.type === 'heart' ? 1 + (p.max - p.life) * .5 : 1)})`); p.n.setAttribute('opacity', a);
      }
      for (const z of this._zs) { if (z.life <= 0) { z.n.setAttribute('opacity', 0); continue; } const u = 1 - z.life / 2.4; z.n.setAttribute('transform', `translate(${64 + u * 18} ${36 - u * 30 + hy}) scale(${.7 + u * .6})`); z.n.setAttribute('opacity', Math.min(1, u * 5) * (1 - u)); }
    }
  }
  customElements.define('shiki-spirit', Spirit);
})();
