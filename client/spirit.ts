import { SHAPE_EVENT, spiritShapes, type SpiritFill } from './spirit-shapes'

const NS = 'http://www.w3.org/2000/svg'
const INK = '#344155'
const W = '#ffffff'

const mix = (a: string, b: string, t: number): string => {
  const p = parseInt(a.slice(1), 16), q = parseInt(b.slice(1), 16)
  const c = (s: number): number => Math.round(((p >> s) & 255) + ((((q >> s) & 255) - ((p >> s) & 255)) * t))
  return '#' + [16, 8, 0].map(s => c(s).toString(16).padStart(2, '0')).join('')
}

type Palette = [string, string, string, string]
const PAL: Record<string, Palette> = {
  sakura: [mix('#f2b9cc', W, .55), '#f2b9cc', '#e48fad', '#a8649f'],
  lilac: [mix('#e6def7', W, .45), '#e6def7', '#c8b6f3', '#8062bd'],
  sky: [mix('#91b0dc', W, .74), mix('#91b0dc', W, .4), '#91b0dc', mix('#91b0dc', '#6b4fb0', .4)],
  mint: [mix('#dcece1', W, .5), '#dcece1', '#9dcaa8', mix('#3f7352', '#9dcaa8', .3)],
  peach: [mix('#f5dde3', W, .4), mix('#d4a091', W, .5), '#d4a091', '#9a737b'],
  paper: [W, '#f6f7fb', '#e2e6f0', '#aeb8ca'],
}

interface Kind { pal: string; d?: string; f: [number, number]; e: number; es: number; spec: [number, number]; float?: number; round?: number; dyn?: boolean }
const KINDS: Record<string, Kind> = {
  mochi: { pal: 'sakura', d: 'M50 33C73 33 88 50 88 68C88 84 72 92 50 92C28 92 12 84 12 68C12 50 27 33 50 33Z', f: [50, 65], e: 11.5, es: 1, spec: [36, 47] },
  kitsune: { pal: 'peach', d: 'M50 38C72 38 87 52 87 68C87 84 71 92 50 92C29 92 13 84 13 68C13 52 28 38 50 38Z', f: [50, 67], e: 11.5, es: 1, spec: [35, 51] },
  kumo: { pal: 'sky', d: 'M27 92C14 92 7 84 9 75C3 68 7 56 19 56C18 43 32 35 44 40C49 29 67 28 73 42C86 41 95 53 90 64C97 71 92 92 77 92Z', f: [50, 71], e: 12, es: 1.02, spec: [38, 50] },
  ofuda: { pal: 'paper', d: 'M37 18H63Q72 18 72 27V81Q72 90 63 90H37Q28 90 28 81V27Q28 18 37 18Z', f: [50, 57], e: 9.5, es: .9, spec: [37, 30], float: 5 },
  hoshi: { pal: 'lilac', d: 'M50 12Q61 41 88 52Q61 63 50 92Q39 63 12 52Q39 41 50 12Z', f: [50, 55], e: 8.5, es: .82, spec: [43, 36], round: 9 },
  tama: { pal: 'lilac', f: [50, 69], e: 10.5, es: .95, spec: [38, 55], float: 6, dyn: true },
  daruma: { pal: 'sakura', d: 'M50 14C73 14 87 34 87 59C87 82 71 94 50 94C29 94 13 82 13 59C13 34 27 14 50 14Z', f: [50, 52], e: 9.5, es: .95, spec: [34, 28] },
  onigiri: { pal: 'paper', d: 'M50 14C56 14 60 18 64 25L86 66C92 78 86 91 72 91H28C14 91 8 78 14 66L36 25C40 18 44 14 50 14Z', f: [50, 53], e: 8.5, es: .9, spec: [44, 30] },
  usagi: { pal: 'lilac', d: 'M50 43C71 43 85 56 85 72C85 87 70 94 50 94C30 94 15 87 15 72C15 56 29 43 50 43Z', f: [50, 69], e: 10.5, es: .95, spec: [36, 55] },
}
type EarSpec = [number, string, string]
const EARS: Record<string, { specs: EarSpec[]; pivot: [number, number, number] }> = {
  kitsune: { specs: [[-1, 'M18 56C13 40 15 24 21 15C28 19 38 30 44 41Z', 'M22 46C20 36 21 28 24 23C28 27 33 33 37 40Z'], [1, 'M82 56C87 40 85 24 79 15C72 19 62 30 56 41Z', 'M78 46C80 36 79 28 76 23C72 27 67 33 63 40Z']], pivot: [33, 67, 47] },
  usagi: { specs: [[-1, 'M37 50C30 36 29 15 36 10C44 11 46 32 45 48Z', 'M38.5 43C34.5 33 34 20 37.5 16C41 18 42.5 31 42 43Z'], [1, 'M63 50C70 36 71 15 64 10C56 11 54 32 55 48Z', 'M61.5 43C65.5 33 66 20 62.5 16C59 18 57.5 31 58 43Z']], pivot: [41, 59, 48] },
}

interface Spring { v: number; t: number; vel: number; k: number; d: number }
interface Particle { n: SVGElement; life: number; max: number; type: string; x: number; y: number; vx: number; vy: number; r: number; vr: number; sc: number; on?: boolean }
interface Eye { g: SVGElement; c: SVGElement; x: number; y: number; hap: SVGElement; slp: SVGElement; sqz: SVGElement; brow: SVGElement }
type Attrs = Record<string, string | number>

const ptr = { x: 0, y: 0, t: -1e9 }
let lastKey = -1e9
let reduce: MediaQueryList
let io: IntersectionObserver | null = null
const live = new Set<Spirit>()
const placed = new Set<Spirit>()
let raf = 0
const SETTLED_FRAME_MS = 1000 / 6
const LIVELY_FRAME_MS = 15
const SETTLE_SPRINGS = ['lx', 'ly', 'hx', 'hy', 'lean', 'sq', 'open', 'wide', 'happy', 'sleepE', 'squeeze', 'brow', 'ms', 'mo', 'mw', 'blush', 'app', 'app2', 'think', 'sweat'] as const
let lastSettledBeat = 0
const loop = (now: number): void => {
  raf = 0
  const settledBeat = now - lastSettledBeat >= SETTLED_FRAME_MS
  if (settledBeat) lastSettledBeat = now
  for (const s of live) s.step(now, settledBeat)
  if (live.size) raf = requestAnimationFrame(loop)
}
const wake = (): void => { if (!raf) raf = requestAnimationFrame(loop) }
const setup = (): void => {
  addEventListener('pointermove', (e: PointerEvent) => { ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = performance.now() }, { passive: true, capture: true })
  addEventListener('keydown', () => { lastKey = performance.now() }, { passive: true, capture: true })
  addEventListener(SHAPE_EVENT, (e: Event) => { for (const s of placed) if (s.getAttribute('kind') === (e as CustomEvent<string>).detail) s.redraw() })
  reduce = matchMedia('(prefers-reduced-motion: reduce)')
  if ('IntersectionObserver' in window) io = new IntersectionObserver(entries => { for (const e of entries) { const s = e.target as unknown as Spirit; s.visible = e.isIntersecting; s.sync() } })
}
const rnd = (a: number, b: number): number => a + Math.random() * (b - a)
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))
const mk = (tag: string, at: Attrs, parent?: Element): SVGElement => {
  const n = document.createElementNS(NS, tag) as SVGElement
  for (const k in at) n.setAttribute(k, String(at[k]))
  if (parent) parent.appendChild(n)
  return n
}
const sp = (v: number, k: number, d: number): Spring => ({ v, t: v, vel: 0, k, d })
const PETAL = 'M0 4.5C-3.3 2.6 -3.7 -1.7 -1.6 -4.4L0 -3.1L1.6 -4.4C3.7 -1.7 3.3 2.6 0 4.5Z'
const HEART = 'M0 4C-6 0 -4.6 -5.4 0 -2.4C4.6 -5.4 6 0 0 4Z'
const STAR = 'M0 -5Q.9 -.9 5 0Q.9 .9 0 5Q-.9 .9 -5 0Q-.9 -.9 0 -5Z'
let uid = 0

class Spirit extends HTMLElement {
  static get observedAttributes(): string[] { return ['kind', 'palette', 'size', 'state', 'still'] }
  visible = true
  private gradId = 'sp' + (++uid)
  private timers: Array<{ at: number; fn: () => void }> = []
  private parts: Particle[] = []
  private hopY = 0
  private hopV = 0
  private spinAt = -1e9
  private ph = Math.random() * 6.28
  private nextBlink = 0
  private nextLook = 0
  private nextAct = 0
  private nextFx = 0
  private lastStep = 0
  private syl = 0
  private lastSac = 0
  private lt: [number, number] = [0, 0]
  private noticeUntil = 0
  private rect: DOMRect | null = null
  private rectAt = 0
  private state = 'idle'
  private built = false
  private wired = false
  private wasShy = false
  private puffInit = false
  private side = 1
  private nod = 0
  private ba = .018
  private bf = .23
  private kind = 'mochi'
  private K!: Kind
  private L = 1
  private svg!: SVGElement
  private shadow!: SVGElement
  private glow?: SVGElement
  private puff?: SVGElement
  private sat?: SVGElement
  private rig!: SVGElement
  private ears?: Array<{ g: SVGElement; side: number }>
  private earPivot: [number, number, number] = [33, 67, 47]
  private tassel?: SVGElement
  private body!: SVGElement
  private vol!: SVGElement
  private specG!: SVGElement
  private bloom?: SVGElement
  private face!: SVGElement
  private blush: SVGElement[] = []
  private eyes: Eye[] = []
  private mouth!: SVGElement
  private sweat?: SVGElement
  private thinkFx: SVGElement[] = []
  private zs: Array<{ n: SVGElement; life: number }> = []
  private s: Record<string, Spring> = {
    lx: sp(0, 520, 36), ly: sp(0, 520, 36), hx: sp(0, 80, 12), hy: sp(0, 80, 12),
    lean: sp(0, 120, 11), sq: sp(0, 380, 15), open: sp(1, 900, 48), wide: sp(1, 300, 18),
    happy: sp(0, 260, 30), sleepE: sp(0, 110, 22), squeeze: sp(0, 520, 40), brow: sp(0, 200, 24),
    ms: sp(.55, 200, 22), mo: sp(0, 700, 34), mw: sp(3.8, 200, 22), blush: sp(.8, 60, 14),
    app: sp(0, 140, 5.5), app2: sp(0, 155, 5.5), px: sp(0, 38, 7), py: sp(0, 38, 7),
    tx: sp(0, 48, 5.5), ty: sp(0, 48, 5.5), think: sp(0, 120, 20), sweat: sp(0, 120, 20),
  }

  constructor() {
    super()
    this.attachShadow({ mode: 'open' })
  }

  connectedCallback(): void {
    this.setAttribute('aria-hidden', 'true')
    if (!this.built) { this.build(); this.enter(this.getAttribute('state') || 'idle', true) }
    if (!this.wired) {
      this.wired = true
      this.addEventListener('pointerenter', () => this.notice())
      this.addEventListener('pointerdown', () => this.poke())
    }
    io?.observe(this)
    placed.add(this)
    this.sync()
  }

  disconnectedCallback(): void { io?.unobserve(this); live.delete(this); placed.delete(this) }

  redraw(): void { if (this.built) { this.build(); this.sync() } }

  attributeChangedCallback(n: string, o: string | null, v: string | null): void {
    if (!this.built || o === v) return
    if (n === 'state') this.enter(v || 'idle')
    else if (n !== 'still') this.build()
    this.sync()
  }

  sync(): void {
    const on = this.isConnected && this.visible && !this.hasAttribute('still') && !reduce.matches
    if (on) { live.add(this); wake() }
    else { live.delete(this); for (const k in this.s) this.s[k].v = this.s[k].t; this.render(this.ph) }
  }

  private later(ms: number, fn: () => void): void { this.timers.push({ at: performance.now() + ms, fn }) }

  step(now: number, settledBeat: boolean): void {
    const since = now - this.lastStep
    if (this.lastStep && (since < LIVELY_FRAME_MS || (!settledBeat && !this.lively(now)))) return
    const dt = this.lastStep ? Math.min(.25, since / 1000) : 1 / 60
    this.lastStep = now
    this.tick(now, dt)
  }

  private lively(now: number): boolean {
    if (this.state !== 'idle' && this.state !== 'sleep') return true
    if (this.hopY < 0 || now < this.noticeUntil || now - this.spinAt < 950 || this.parts.some(p => p.life > 0)) return true
    if (this.hasAttribute('listen') && now - lastKey < 1500) return true
    if (this.hasAttribute('track') && now - ptr.t < 250) return true
    return SETTLE_SPRINGS.some(k => { const q = this.s[k]; return Math.abs(q.vel) > .5 || Math.abs(q.t - q.v) > .05 })
  }

  private build(): void {
    const requested = this.getAttribute('kind') ?? ''
    const custom = spiritShapes().get(requested)
    const kind = custom || Object.hasOwn(KINDS, requested) ? requested : 'mochi'
    const K: Kind = custom ? { pal: 'lilac', d: custom.d, f: custom.f, e: custom.e, es: custom.es, spec: custom.spec } : KINDS[kind]
    const requestedPalette = this.getAttribute('palette') ?? ''
    const P = Object.hasOwn(PAL, requestedPalette) ? PAL[requestedPalette] : PAL[K.pal]
    const tint: Record<SpiritFill, string> = { light: P[0], base: P[1], mid: P[2], deep: P[3], white: W, ink: INK, gold: '#f2c96b', blush: '#e48fad', nori: '#3f4b55' }
    const drawParts = (behind: boolean, parent: SVGElement): void => { for (const part of custom?.parts ?? []) if ((part.behind === true) === behind) mk('path', { d: part.d, fill: tint[part.fill] }, parent) }
    const size = Math.max(12, +(this.getAttribute('size') ?? 0) || 40)
    const L = size >= 64 ? 2 : size >= 30 ? 1 : 0
    Object.assign(this, { kind, K, L })
    const id = this.gradId
    const R = this.shadowRoot!
    R.innerHTML = `<style>:host{display:inline-block;position:relative;flex:none;width:${size}px;height:${size}px;vertical-align:middle;-webkit-tap-highlight-color:transparent}svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;transition:filter .8s ease,opacity .8s ease}</style>`
    const svg = this.svg = mk('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' }, R as unknown as Element)
    const defs = mk('defs', {}, svg)
    const grad = (tag: string, gid: string, at: Attrs, stops: Array<[number, string, number?, string?]>): void => {
      const g = mk(tag, { id: id + gid, ...at }, defs)
      for (const [o, c, a = 1, style] of stops) {
        const s = mk('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }, g)
        if (style) s.setAttribute('style', style)
      }
    }
    grad('linearGradient', 'b', { x1: .2, y1: .02, x2: .8, y2: 1 }, [[0, P[0]], [.36, P[1]], [.76, P[2]], [1, P[3]]])
    grad('radialGradient', 'v', { cx: .34, cy: .26, r: .86 }, [[0, W, .6], [.4, W, 0], [.74, P[3], 0], [1, P[3], .42]])
    grad('radialGradient', 'h', {}, [[0, W, .95], [1, W, 0]])
    grad('radialGradient', 's', {}, [[0, '#000', .5, 'stop-color:var(--spirit-shadow,#6f7d99)'], [1, '#000', 0, 'stop-color:var(--spirit-shadow,#6f7d99)']])
    grad('radialGradient', 'k', {}, [[0, '#e48fad', .62], [1, '#e48fad', 0]])
    grad('linearGradient', 'e', { x1: 0, y1: 0, x2: 0, y2: 1 }, [[.3, INK], [1, mix(INK, P[3], .55)]])
    grad('radialGradient', 'g', {}, [[0, P[2], .5], [.6, P[2], .16], [1, P[2], 0]])
    const fill = `url(#${id}b)`
    this.glow = kind === 'tama' ? mk('ellipse', { cx: 50, cy: 62, rx: 48, ry: 44, fill: `url(#${id}g)` }, svg) : undefined
    this.shadow = mk('ellipse', { cx: 50, cy: 94, rx: 30, ry: 4.6, fill: `url(#${id}s)` }, svg)
    this.puff = undefined
    if (kind === 'kumo') { this.puff = mk('g', {}, svg); mk('circle', { r: 7, fill }, this.puff); mk('circle', { r: 7, fill: `url(#${id}v)` }, this.puff) }
    this.sat = kind === 'hoshi' ? mk('path', { d: STAR, fill: P[2] }, svg) : undefined
    const rig = this.rig = mk('g', {}, svg)
    const back = mk('g', {}, rig)
    this.ears = undefined
    this.earPivot = EARS[kind]?.pivot ?? [33, 67, 47]
    if (Object.hasOwn(EARS, kind)) {
      const inner = kind === 'usagi' ? P[1] : '#f2b9cc'
      this.ears = EARS[kind].specs.map(([side, o, i]) => {
        const g = mk('g', {}, back)
        mk('path', { d: o, fill }, g)
        mk('path', { d: o, fill: `url(#${id}v)` }, g)
        mk('path', { d: i, fill: inner, opacity: .9 }, g)
        return { g, side }
      })
    }
    this.tassel = undefined
    if (kind === 'ofuda') {
      const t = this.tassel = mk('g', {}, back)
      mk('path', { d: 'M50 88V99', stroke: '#a8649f', 'stroke-width': 1.6, 'stroke-linecap': 'round', fill: 'none' }, t)
      mk('circle', { cx: 50, cy: 100, r: 3, fill: '#e48fad' }, t)
      mk('path', { d: 'M47.6 102.5L46.5 110M50 103V111M52.4 102.5L53.5 110', stroke: '#e48fad', 'stroke-width': 1.5, 'stroke-linecap': 'round' }, t)
    }
    drawParts(true, back)
    const bodyG = mk('g', {}, rig)
    const bAt: Attrs = K.round ? { stroke: fill, 'stroke-width': K.round, 'stroke-linejoin': 'round' } : {}
    this.body = mk('path', { d: K.d || '', fill, ...bAt }, bodyG)
    this.vol = mk('path', { d: K.d || '', fill: `url(#${id}v)`, ...(K.round ? { stroke: `url(#${id}v)`, 'stroke-width': K.round, 'stroke-linejoin': 'round' } : {}) }, bodyG)
    drawParts(false, bodyG)
    if (kind === 'kitsune') mk('ellipse', { cx: 50, cy: 81, rx: 20, ry: 9.5, fill: W, opacity: .42 }, bodyG)
    if (kind === 'ofuda') {
      mk('rect', { x: 28, y: 28, width: 44, height: 5.5, fill: '#e48fad' }, bodyG)
      mk('path', { d: 'M50 70C50.5 75 49 80 50.5 84', stroke: '#8062bd', 'stroke-width': 2.6, 'stroke-linecap': 'round', fill: 'none', opacity: .55 }, bodyG)
      mk('path', { d: 'M45 76.5H55', stroke: '#8062bd', 'stroke-width': 2, 'stroke-linecap': 'round', opacity: .45 }, bodyG)
    }
    if (kind === 'onigiri') {
      mk('path', { d: 'M33 69H67V91H33Z', fill: '#3f4b55' }, bodyG)
      mk('path', { d: 'M33 69H67', stroke: '#56636e', 'stroke-width': 1.4 }, bodyG)
    }
    this.specG = mk('g', {}, bodyG)
    mk('ellipse', { cx: K.spec[0], cy: K.spec[1], rx: kind === 'ofuda' ? 7 : 10, ry: kind === 'ofuda' ? 4 : 6, fill: `url(#${id}h)`, transform: `rotate(-28 ${K.spec[0]} ${K.spec[1]})` }, this.specG)
    this.bloom = undefined
    if (kind === 'mochi') {
      const b = this.bloom = mk('g', {}, rig)
      for (let i = 0; i < 5; i++) mk('path', { d: 'M0 0C-3.4 -2.6 -3.2 -8.4 -1.2 -9.6L0 -8.5L1.2 -9.6C3.2 -8.4 3.4 -2.6 0 0Z', fill: W, transform: `rotate(${i * 72})` }, b)
      mk('circle', { r: 2.1, fill: '#e48fad' }, b)
    }
    const F = K.f
    const es = K.es * (L === 0 ? 1.45 : 1)
    const sw = L === 0 ? 4.4 : 2.3
    const face = this.face = mk('g', {}, rig)
    if (kind === 'daruma') {
      mk('ellipse', { cx: 50, cy: 51, rx: 23, ry: 19, fill: W, opacity: .88 }, face)
      mk('path', { d: 'M33 80q8.5 6 17 0q8.5 6 17 0', stroke: '#f2c96b', 'stroke-width': 2.4, 'stroke-linecap': 'round', fill: 'none' }, rig)
    }
    this.blush = L >= 1 ? [-1, 1].map(sd => mk('ellipse', { cx: F[0] + sd * (K.e + 8.5), cy: F[1] + 5.5, rx: 5.2, ry: 3, fill: `url(#${id}k)` }, face)) : []
    const arc = (d: string): SVGElement => mk('path', { d, fill: 'none', stroke: INK, 'stroke-width': sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: 0 }, face)
    this.eyes = [-1, 1].map(sd => {
      const x = F[0] + sd * K.e, y = F[1]
      const g = mk('g', {}, face)
      mk('ellipse', { cx: 0, cy: 0, rx: 4.1 * es, ry: 5.5 * es, fill: `url(#${id}e)` }, g)
      const c = mk('g', {}, g)
      if (L >= 1) {
        mk('circle', { cx: 1.3 * es, cy: -2 * es, r: 1.75 * es, fill: W }, c)
        mk('circle', { cx: -1.4 * es, cy: 2.2 * es, r: .8 * es, fill: W, opacity: .85 }, c)
      }
      const r = 4.2 * es
      return {
        g, c, x, y,
        hap: arc(`M${x - r} ${y + 1.6}Q${x} ${y - 4.6 * es} ${x + r} ${y + 1.6}`),
        slp: arc(`M${x - r} ${y}Q${x} ${y + 4.2 * es} ${x + r} ${y}`),
        sqz: arc(sd < 0 ? `M${x - 3.4 * es} ${y - 3.4 * es}L${x + 3 * es} ${y}L${x - 3.4 * es} ${y + 3.4 * es}` : `M${x + 3.4 * es} ${y - 3.4 * es}L${x - 3 * es} ${y}L${x + 3.4 * es} ${y + 3.4 * es}`),
        brow: arc(sd < 0 ? `M${x - 4.5} ${y - 9.5}L${x + 3.5} ${y - 12}` : `M${x + 4.5} ${y - 9.5}L${x - 3.5} ${y - 12}`),
      }
    })
    this.mouth = mk('path', { fill: INK, stroke: INK, 'stroke-width': L === 0 ? 3.6 : 1.9, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, face)
    this.sweat = undefined
    if (L >= 1) {
      const sw2 = this.sweat = mk('g', { opacity: 0 }, face)
      mk('path', { d: 'M0 -4.5C2 -1.5 3.2 .8 3.2 2.4A3.2 3.2 0 0 1 -3.2 2.4C-3.2 .8 -2 -1.5 0 -4.5Z', fill: PAL.sky[1] }, sw2)
      mk('ellipse', { cx: -1, cy: 2, rx: .9, ry: 1.3, fill: W }, sw2)
    }
    const fx = mk('g', {}, svg)
    this.thinkFx = L >= 1 ? [0, 1, 2].map(i => mk('path', { d: STAR, fill: i === 1 ? '#91b0dc' : '#c8b6f3', opacity: 0 }, fx)) : []
    this.parts = L >= 1 ? Array.from({ length: 7 }, () => ({ n: mk('path', { opacity: 0 }, fx), life: 0, max: 0, type: '', x: 0, y: 0, vx: 0, vy: 0, r: 0, vr: 0, sc: 1 })) : []
    this.zs = L >= 1 ? [0, 1].map(() => {
      const n = mk('text', { 'font-size': 13, 'font-weight': 700, 'font-family': 'Helvetica Neue,Arial,sans-serif', fill: '#8062bd', opacity: 0 }, fx)
      n.textContent = 'z'
      return { n, life: 0 }
    }) : []
    this.built = true
    this.render(performance.now() / 1000)
  }

  private enter(st: string, snap = false): void {
    const s = this.s
    this.state = st
    const set = (o: Record<string, number>): void => { for (const k in o) s[k].t = o[k] }
    set({ happy: 0, sleepE: 0, squeeze: 0, brow: 0, ms: .55, mo: 0, mw: 3.8, blush: .8, lean: 0, think: 0, sweat: 0, wide: 1 })
    this.ba = .018
    this.bf = .23
    if (st === 'listening') set({ ms: .3, mw: 3 })
    if (st === 'thinking') set({ ms: -.1, mo: .2, mw: 2.1, think: 1, blush: .5 })
    if (st === 'talking') set({ ms: .35, mw: 3.4 })
    if (st === 'happy') { set({ happy: 1, ms: 1, mo: .55, mw: 5, blush: 1 }); this.nextAct = 0 }
    if (st === 'blocked') { set({ brow: 1, ms: -.7, mo: .06, mw: 3.2, blush: .2, sweat: 1 }); if (!snap) this.flinch() }
    if (st === 'sleep') { set({ sleepE: 1, ms: .15, mo: .14, mw: 1.8, blush: .35, lean: 5 }); this.ba = .03; this.bf = .14; this.nextAct = performance.now() + 3000 }
    if (this.svg) {
      this.svg.style.filter = st === 'sleep' ? 'saturate(.35)' : ''
      this.svg.style.opacity = st === 'sleep' ? '.82' : '1'
    }
    if (snap) for (const k in s) s[k].v = s[k].t
  }

  private look(x: number, y: number): void {
    const s = this.s
    s.lx.t = x; s.ly.t = y; s.hx.t = x * .75; s.hy.t = y * .6
    this.lt = [x, y]
    this.lastSac = performance.now()
  }
  private blink(): void { const s = this.s; s.open.t = 0; this.later(80, () => { s.open.t = 1 }) }
  private hop(k = 1): void {
    const s = this.s
    s.sq.vel -= 2.3 * k
    this.later(105, () => { this.hopV = -105 * k; this.hopY = -.01; s.sq.vel += 3.4 * k })
  }
  private flinch(k = 1): void {
    const s = this.s
    s.squeeze.t = 1; s.lean.vel -= 230 * k; s.sq.vel -= 2.6 * k
    this.later(650 * k, () => { if (this.state === 'blocked') s.squeeze.t = 0; this.look(-.35, .4) })
  }
  private notice(): void {
    if (this.state === 'sleep' || this.hasAttribute('still')) return
    const s = this.s
    s.wide.t = 1.16; s.blush.vel += 2
    this.noticeUntil = performance.now() + 1800
    this.later(600, () => { s.wide.t = 1 })
    if (this.hopY === 0) this.hop(.55)
  }
  private poke(): void {
    const s = this.s
    s.sq.vel -= 3.2; s.app.vel += 300; s.app2.vel += 300
    this.spawn('heart', 1)
    this.blink()
  }
  private spawn(type: string, n: number): void {
    for (let i = 0; i < n; i++) {
      const p = this.parts.find(q => q.life <= 0)
      if (!p) return
      const petal = type === 'petal'
      Object.assign(p, { type, life: petal ? rnd(1.3, 1.9) : 1.3, x: 50 + rnd(-14, 14), y: 92 + this.hopY - (petal ? 50 : 56), vx: petal ? rnd(-55, 55) : rnd(-8, 8), vy: petal ? rnd(-75, -40) : -34, r: rnd(0, 360), vr: rnd(-260, 260), sc: petal ? rnd(.75, 1.15) : 1.1 })
      p.max = p.life
      p.n.setAttribute('d', petal ? PETAL : type === 'heart' ? HEART : STAR)
      p.n.setAttribute('fill', petal ? (Math.random() < .5 ? '#f2b9cc' : '#e48fad') : type === 'heart' ? mix('#c8b6f3', '#e48fad', .45) : '#91b0dc')
    }
  }

  tick(now: number, dt: number): void {
    for (let i = this.timers.length - 1; i >= 0; i--) {
      if (this.timers[i].at <= now) { const f = this.timers[i].fn; this.timers.splice(i, 1); f() }
    }
    const t = now / 1000, s = this.s, st = this.state, L = this.L
    if (now > this.nextBlink && st !== 'sleep') {
      this.blink()
      if (Math.random() < .2) this.later(240, () => this.blink())
      this.nextBlink = now + rnd(2300, 6400)
    }
    const ae = document.activeElement as HTMLInputElement | null
    const shy = this.hasAttribute('shy') && !!ae && ae.type === 'password' && st !== 'sleep'
    const listening = this.hasAttribute('listen') && now - lastKey < 1500 && (st === 'idle' || st === 'listening')
    const tracking = L >= 1 && (this.hasAttribute('track') || now < this.noticeUntil) && now - ptr.t < 6000 && st !== 'sleep'
    if (shy) { s.lx.t = -.9; s.ly.t = .25; s.hx.t = -.8; s.hy.t = .2; s.happy.t = 1; s.blush.t = 1; this.wasShy = true }
    else if (this.wasShy) { this.wasShy = false; s.happy.t = st === 'happy' ? 1 : 0; s.blush.t = .8; this.look(0, 0) }
    if (shy) { /* eyes politely shut */ }
    else if (listening) {
      const dirs: Record<string, [number, number]> = { right: [.85, .15], left: [-.85, .15], down: [.1, .8], up: [0, -.7] }
      const dir = dirs[this.getAttribute('listen') ?? ''] || [.1, .8]
      if (Math.abs(this.lt[0] - dir[0]) > .05) this.look(dir[0], dir[1])
      if (now - lastKey < 40 && now - this.nod > 140) { this.nod = now; s.sq.vel -= .7 }
    } else if (tracking) {
      if (!this.rect || now - this.rectAt > 250) { this.rect = this.getBoundingClientRect(); this.rectAt = now }
      const r = this.rect, tx = Math.tanh((ptr.x - r.left - r.width / 2) / 320), ty = Math.tanh((ptr.y - r.top - r.height / 2) / 260)
      const d = Math.hypot(tx - this.lt[0], ty - this.lt[1])
      if (d > .14 || (now - this.lastSac > 650 && d > .03)) this.look(tx, ty)
    } else if (now > this.nextLook) {
      if (st === 'thinking') { this.side = -this.side; this.look(this.side * rnd(.45, .8), rnd(-.9, -.55)); this.nextLook = now + rnd(900, 1700) }
      else if (st === 'talking') { const a = Math.random() < .22; this.look(a ? rnd(-.7, .7) : rnd(-.12, .12), a ? rnd(-.3, .3) : rnd(-.05, .1)); this.nextLook = now + rnd(1400, 3000) }
      else if (st === 'sleep') { this.nextLook = now + 9e9 }
      else if (st !== 'blocked') { const c = Math.random() < .55; this.look(c ? rnd(-.12, .12) : rnd(-.8, .8), c ? rnd(-.08, .08) : rnd(-.5, .55)); this.nextLook = now + rnd(1300, 4200) }
    }
    if (st === 'thinking') s.lean.t = Math.sin(t * .9) * 4
    if (st === 'talking' && now > this.syl) {
      if (Math.random() < .14) { s.mo.t = 0; this.syl = now + rnd(200, 420) }
      else { s.mo.t = rnd(.25, 1); this.syl = now + rnd(75, 150); if (s.mo.t > .86 && Math.random() < .5) s.sq.vel += .9 }
    }
    if (st === 'happy' && now > this.nextAct) { this.hop(1.15); this.later(130, () => this.spawn('petal', 3)); this.nextAct = now + rnd(1500, 2500) }
    if (st === 'blocked' && now > this.nextAct) { if (this.nextAct) this.flinch(.4); this.nextAct = now + rnd(5000, 8000) }
    if (st === 'sleep') {
      if (now > this.nextFx) { const z = this.zs.find(q => q.life <= 0); if (z) z.life = 2.4; this.nextFx = now + 1500 }
      if (now > this.nextAct) { s.lean.t = 11; this.later(1700, () => { if (this.state === 'sleep') { s.lean.t = 4; s.lean.vel -= 70; s.sq.vel += 1.2 } }); this.nextAct = now + rnd(6000, 9500) }
    }
    if ((st === 'idle' || st === 'listening') && L >= 1 && !this.hasAttribute('calm') && !shy && now > this.nextAct) {
      if (this.nextAct) {
        const acts = ['hop', 'tilt', 'around', 'wiggle', this.kind === 'kitsune' ? 'twitch' : this.kind === 'hoshi' ? 'spin' : 'hop']
        const a = acts[Math.floor(Math.random() * acts.length)]
        if (a === 'hop') this.hop(.8)
        if (a === 'tilt') { s.lean.t = (Math.random() < .5 ? -1 : 1) * 8; this.later(1100, () => { s.lean.t = 0 }) }
        if (a === 'around' && !tracking) { this.look(-.8, -.1); this.later(700, () => this.look(.8, -.2)); this.later(1500, () => this.look(0, 0)); this.nextLook = now + 2400 }
        if (a === 'wiggle') s.lean.vel += 170
        if (a === 'twitch') { s.app2.vel += 520; this.later(260, () => { s.app2.vel += 380 }) }
        if (a === 'spin') this.spinAt = now
      }
      this.nextAct = now + rnd(5500, 12000)
    }
    const sub = Math.max(1, Math.ceil(dt * 90)), h = dt / sub
    const rot = s.lean.v + s.hx.v * 4
    s.app.t = clamp(-s.sq.v * 60, -28, 28) - (this.kind === 'ofuda' ? rot : 0)
    s.app2.t = clamp(-s.sq.v * 60, -28, 28)
    for (let i = 0; i < sub; i++) for (const k in s) { const q = s[k]; q.vel += (q.k * (q.t - q.v) - q.d * q.vel) * h; q.v += q.vel * h }
    if (this.hopY < 0) {
      this.hopV += 820 * dt; this.hopY += this.hopV * dt
      if (this.hopY >= 0) { if (this.hopV > 40) { s.sq.vel -= this.hopV * .022; s.app.vel += this.hopV * 1.3; s.app2.vel += this.hopV * 1.3 } this.hopY = 0; this.hopV = 0 }
    }
    for (const p of this.parts) if (p.life > 0) {
      p.life -= dt
      const petal = p.type === 'petal'
      p.vy += (petal ? 55 : -12) * dt; p.vx *= 1 - 1.6 * dt; p.x += (p.vx + (petal ? Math.sin(t * 5 + p.r) * 14 : Math.sin(t * 4) * 6)) * dt; p.y += p.vy * dt; p.r += p.vr * dt * (petal ? 1 : 0)
    }
    for (const z of this.zs) if (z.life > 0) z.life -= dt
    this.render(t)
  }

  private render(t: number): void {
    const s = this.s, K = this.K, L = this.L, F = K.f
    const br = Math.sin(t * 6.2832 * this.bf + this.ph) * this.ba
    const fl = K.float ? -K.float - Math.sin(t * 1.5 + this.ph) * 1.8 : 0
    const sq = s.sq.v + br, sy = 1 + sq, sx = 1 - sq * .65
    const hy = this.hopY + fl
    const spin = this.kind === 'hoshi' ? (() => { const u = clamp((performance.now() - this.spinAt) / 950, 0, 1); return (u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2) * 360 })() : 0
    const tremble = this.state === 'blocked' ? Math.sin(t * 41) * .35 : 0
    const rot = s.lean.v + s.hx.v * 4 + tremble + spin + (this.kind === 'hoshi' ? Math.sin(t * .7 + this.ph) * 5 : 0)
    this.rig.setAttribute('transform', `translate(50 ${92 + hy}) rotate(${rot}) scale(${sx} ${sy}) translate(-50 -92)`)
    const lift = clamp(-hy / 26, 0, 1)
    this.shadow.setAttribute('rx', String(30 * (1 - lift * .4) * (1 + Math.max(0, -sq) * .5)))
    this.shadow.setAttribute('opacity', String(1 - lift * .55))
    if (this.glow) this.glow.setAttribute('opacity', String(.75 + Math.sin(t * 2.1) * .2))
    if (K.dyn) {
      const tx = 40 + s.tx.v + Math.sin(t * 2.3 + this.ph) * 2.6, ty = 10 + s.ty.v + Math.sin(t * 3.1) * 1.4
      s.tx.t = -rot * .9 - s.hx.v * 5; s.ty.t = -this.hopY * .25
      const d = `M64 47C66 34 54 26 ${tx} ${ty}C${43 + (tx - 40) * .5} ${27 + (ty - 10) * .4} 30 36 27 57A26 26 0 1 0 64 47Z`
      this.body.setAttribute('d', d); this.vol.setAttribute('d', d)
    }
    this.face.setAttribute('transform', `translate(${s.hx.v * 3.4} ${s.hy.v * 2.6 - br * 18})`)
    this.specG.setAttribute('transform', `translate(${-s.hx.v * 2.4} ${-s.hy.v * 1.8})`)
    const hide = clamp(Math.max(s.happy.v, s.sleepE.v, s.squeeze.v), 0, 1)
    const open = clamp(s.open.v, .06, 1.12), w = s.wide.v, es = K.es * (L === 0 ? 1.45 : 1)
    for (const e of this.eyes) {
      e.g.setAttribute('transform', `translate(${e.x + s.lx.v * 1.4} ${e.y + s.ly.v * 1.2 + (1 - open) * 1.8 * es}) scale(${w} ${w * open})`)
      e.g.setAttribute('opacity', String(1 - hide))
      e.c.setAttribute('opacity', open > .5 ? '1' : '0')
      e.hap.setAttribute('opacity', String(clamp(s.happy.v - s.sleepE.v, 0, 1)))
      e.slp.setAttribute('opacity', String(clamp(s.sleepE.v, 0, 1)))
      e.sqz.setAttribute('opacity', String(clamp(s.squeeze.v, 0, 1)))
      e.brow.setAttribute('opacity', String(clamp(s.brow.v - s.squeeze.v, 0, 1) * (L >= 1 ? 1 : 0)))
    }
    const showMouth = L >= 1 || this.state === 'talking' || this.state === 'happy'
    const mx = F[0], my = F[1] + K.e * .55 + 2.2, mw = s.mw.v * (L === 0 ? 1.5 : 1), ms = s.ms.v, mo = Math.max(0, s.mo.v) * (L === 0 ? 1.3 : 1)
    this.mouth.setAttribute('d', `M${mx - mw} ${my}Q${mx} ${my + ms * 3.4} ${mx + mw} ${my}Q${mx} ${my + ms * 3.4 + mo * 9} ${mx - mw} ${my}Z`)
    this.mouth.setAttribute('opacity', showMouth ? '1' : '0')
    for (const b of this.blush) b.setAttribute('opacity', String(clamp(s.blush.v, 0, 1.2)))
    const [pl, pr, py] = this.earPivot
    if (this.ears) for (const { g, side } of this.ears) g.setAttribute('transform', `rotate(${side * (side < 0 ? s.app.v : s.app2.v) - rot * .45} ${side < 0 ? pl : pr} ${py})`)
    if (this.bloom) this.bloom.setAttribute('transform', `translate(69 37) rotate(${22 + s.app.v * .8 - rot * .4}) scale(${L === 0 ? 1.15 : .95})`)
    if (this.tassel) this.tassel.setAttribute('transform', `rotate(${s.app.v * .9} 50 89)`)
    if (this.puff) {
      s.px.t = 86 + rot * .25; s.py.t = 30 + hy * .7 + Math.sin(t * 1.3 + this.ph) * 2.2
      if (!this.puffInit) { s.px.v = s.px.t; s.py.v = s.py.t; this.puffInit = true }
      this.puff.setAttribute('transform', `translate(${s.px.v} ${s.py.v}) scale(${1 + Math.sin(t * 1.9) * .05})`)
    }
    if (this.sat) {
      const a = t * .9 + this.ph, front = Math.sin(a) > 0
      this.sat.setAttribute('transform', `translate(${50 + Math.cos(a) * 46} ${50 + hy + Math.sin(a) * 12}) scale(${front ? .95 : .6}) rotate(${t * 40})`)
      this.sat.setAttribute('opacity', front ? '1' : '.45')
    }
    if (this.sweat) {
      const u = (t * .55) % 1
      this.sweat.setAttribute('transform', `translate(${F[0] + K.e + 11} ${F[1] - 12 + u * 5})`)
      this.sweat.setAttribute('opacity', String(clamp(s.sweat.v, 0, 1) * (u < .8 ? 1 : (1 - u) * 5)))
    }
    this.thinkFx.forEach((n, i) => {
      const a = t * 1.9 + i * 2.094, f = (Math.sin(a) + 1) / 2
      n.setAttribute('transform', `translate(${74 + Math.cos(a) * 12} ${20 + hy + Math.sin(a) * 5}) scale(${(.45 + f * .5) * (L === 2 ? 1 : 1.3)}) rotate(${t * 90})`)
      n.setAttribute('opacity', String(clamp(s.think.v, 0, 1) * (.45 + f * .55)))
    })
    for (const p of this.parts) {
      if (p.life <= 0) { if (p.on) { p.n.setAttribute('opacity', '0'); p.on = false } continue }
      p.on = true
      const a = Math.min(1, p.life / .45) * Math.min(1, (p.max - p.life) / .12)
      p.n.setAttribute('transform', `translate(${p.x} ${p.y}) rotate(${p.r}) scale(${p.sc * (p.type === 'heart' ? 1 + (p.max - p.life) * .5 : 1)})`)
      p.n.setAttribute('opacity', String(a))
    }
    for (const z of this.zs) {
      if (z.life <= 0) { z.n.setAttribute('opacity', '0'); continue }
      const u = 1 - z.life / 2.4
      z.n.setAttribute('transform', `translate(${64 + u * 18} ${36 - u * 30 + hy}) scale(${.7 + u * .6})`)
      z.n.setAttribute('opacity', String(Math.min(1, u * 5) * (1 - u)))
    }
  }
}

if (!customElements.get('shiki-spirit')) {
  setup()
  customElements.define('shiki-spirit', Spirit)
}
