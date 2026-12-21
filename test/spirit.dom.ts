import { afterEach, beforeAll, expect, spyOn, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', error => { throw error })
const { window } = new JSDOM('<body></body>', { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })

const motion = { reduce: false }
const frames: FrameRequestCallback[] = []
Object.assign(window, {
  matchMedia: (query: string) => ({ get matches() { return query.includes('prefers-reduced-motion') && motion.reduce }, addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (cb: FrameRequestCallback) => { frames.push(cb); return 0 },
})
for (const key of ['window', 'document', 'customElements', 'HTMLElement', 'matchMedia', 'requestAnimationFrame', 'addEventListener', 'dispatchEvent', 'CustomEvent', 'Element'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : (window as never)[key], configurable: true, writable: true })
}

const make = (attrs: Record<string, string> = {}): HTMLElement => {
  const el = document.createElement('shiki-spirit')
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  document.body.append(el)
  return el
}
const firstStop = (el: HTMLElement): string => el.shadowRoot!.querySelector('linearGradient stop')!.getAttribute('stop-color')!

beforeAll(async () => { await import('../client/spirit') })

test('registers shiki-spirit', () => {
  expect(customElements.get('shiki-spirit')).toBeDefined()
})

test('renders the requested kind and palette', () => {
  const kitsune = make({ kind: 'kitsune', palette: 'sky', size: '64' })
  expect(kitsune.shadowRoot!.querySelector('ellipse[rx="20"]')).not.toBeNull()
  expect(make({ kind: 'mochi' }).shadowRoot!.querySelector('ellipse[rx="20"]')).toBeNull()
  expect(kitsune.shadowRoot!.querySelector('svg')).not.toBeNull()
  expect(firstStop(kitsune)).toBe('#e2eaf6')
  expect(firstStop(make({ kind: 'mochi', palette: 'mint' }))).not.toBe(firstStop(kitsune))
  expect(make({ kind: 'kumo' }).shadowRoot!.querySelector('circle[r="7"]')).not.toBeNull()
  expect(make({ kind: 'mochi' }).shadowRoot!.querySelector('circle[r="7"]')).toBeNull()
})

test.each(['dragon', 'constructor', 'toString', '__proto__'])('kind %s falls back to mochi and the palette follows the kind default', kind => {
  const unknown = make({ kind })
  expect(unknown.shadowRoot!.querySelector('ellipse[rx="20"]')).toBeNull()
  expect(firstStop(unknown)).toBe(firstStop(make({ kind: 'mochi' })))
})

test.each(['constructor', 'toString', 'nope'])('palette %s falls back to the kind default', palette => {
  expect(firstStop(make({ kind: 'kitsune', palette }))).toBe(firstStop(make({ kind: 'kitsune' })))
})

test('sets aria-hidden on connect', () => {
  expect(make({ kind: 'hoshi' }).getAttribute('aria-hidden')).toBe('true')
})

test('does not start the loop under prefers-reduced-motion, and starts it otherwise', () => {
  motion.reduce = true
  frames.length = 0
  make({ kind: 'tama' })
  expect(frames).toHaveLength(0)
  motion.reduce = false
  make({ kind: 'tama' })
  expect(frames.length).toBeGreaterThan(0)
})

test('loading the module twice does not throw and adds no listener, media query or observer', async () => {
  const before = customElements.get('shiki-spirit')
  const calls: string[] = []
  const real = { add: globalThis.addEventListener, media: globalThis.matchMedia }
  Object.assign(globalThis, {
    addEventListener: (...args: Parameters<typeof addEventListener>) => { calls.push(`listener ${String(args[0])}`); return real.add(...args) },
    matchMedia: (query: string) => { calls.push(`media ${query}`); return real.media(query) },
  })
  try { await import('../client/spirit?second') } finally { Object.assign(globalThis, { addEventListener: real.add, matchMedia: real.media }) }
  expect(calls).toEqual([])
  expect(customElements.get('shiki-spirit')).toBe(before)
})

const KIND_LIST = ['mochi', 'kitsune', 'kumo', 'ofuda', 'hoshi', 'tama', 'daruma', 'onigiri', 'usagi']
const PALETTE_LIST = ['sakura', 'lilac', 'sky', 'mint', 'peach', 'paper']
const bodyOf = (el: HTMLElement): string => el.shadowRoot!.querySelectorAll('path[fill^="url(#"]')[0]?.getAttribute('d') ?? ''

test('the client character list holds all nine kinds', async () => {
  const { CHARACTERS } = await import('../client/bot-fields')
  expect([...CHARACTERS].toSorted()).toEqual(KIND_LIST.toSorted())
})

test.each(KIND_LIST)('%s draws its own body in all six colours', kind => {
  const stops = new Set<string>()
  for (const palette of PALETTE_LIST) {
    const el = make({ kind, palette, size: '64' })
    expect(bodyOf(el)).not.toBe('')
    if (kind !== 'mochi') expect(bodyOf(el)).not.toBe(bodyOf(make({ kind: 'mochi', size: '64' })))
    stops.add(firstStop(el))
  }
  expect(stops.size).toBe(PALETTE_LIST.length)
})

test('daruma has a white face patch and a gold swirl, onigiri a nori band, usagi two ears', () => {
  const daruma = make({ kind: 'daruma', size: '64' }).shadowRoot!
  expect(daruma.querySelector('ellipse[rx="23"][ry="19"]')).not.toBeNull()
  expect(daruma.querySelector('path[stroke="#f2c96b"]')).not.toBeNull()
  expect(make({ kind: 'onigiri', size: '64' }).shadowRoot!.querySelector('path[d="M33 69H67V91H33Z"]')).not.toBeNull()
  const usagi = make({ kind: 'usagi', size: '64' }).shadowRoot!
  expect(usagi.querySelector('path[d="M37 50C30 36 29 15 36 10C44 11 46 32 45 48Z"]')).not.toBeNull()
  expect(usagi.querySelector('path[d="M63 50C70 36 71 15 64 10C56 11 54 32 55 48Z"]')).not.toBeNull()
})

test('new characters default to their own colour', () => {
  expect(firstStop(make({ kind: 'daruma' }))).toBe(firstStop(make({ kind: 'mochi', palette: 'sakura' })))
  expect(firstStop(make({ kind: 'onigiri' }))).toBe(firstStop(make({ kind: 'ofuda', palette: 'paper' })))
  expect(firstStop(make({ kind: 'usagi' }))).toBe(firstStop(make({ kind: 'hoshi', palette: 'lilac' })))
})

const CUSTOM = { d: 'M50 30C72 30 86 46 86 66C86 84 70 92 50 92C30 92 14 84 14 66C14 46 28 30 50 30Z', f: [50, 64], e: 11, es: 1, spec: [36, 44], parts: [{ d: 'M20 50L26 18L44 34Z', fill: 'base', behind: true }, { d: 'M44 80L56 80L50 86Z', fill: 'gold' }] }

test('a custom kind draws its own body and parts once its shape is defined, and recolours', async () => {
  const { defineShape } = await import('../client/spirit-shapes')
  defineShape('c-00000000000000aa', CUSTOM)
  const el = make({ kind: 'c-00000000000000aa', palette: 'mint', size: '64' })
  const root = el.shadowRoot!
  expect(root.querySelector(`path[d="${CUSTOM.d}"]`)).not.toBeNull()
  expect(root.querySelector('path[d="M20 50L26 18L44 34Z"]')!.getAttribute('fill')).toBe(root.querySelectorAll('linearGradient stop')[1]!.getAttribute('stop-color'))
  expect(root.querySelector('path[d="M44 80L56 80L50 86Z"]')!.getAttribute('fill')).toBe('#f2c96b')
  expect(firstStop(el)).not.toBe(firstStop(make({ kind: 'c-00000000000000aa', palette: 'peach' })))
})

test('a custom kind with no shape yet draws mochi, then redraws when the shape arrives', async () => {
  const { defineShape } = await import('../client/spirit-shapes')
  const el = make({ kind: 'c-00000000000000bb', size: '64' })
  expect(bodyOf(el)).toBe(bodyOf(make({ kind: 'mochi', size: '64' })))
  defineShape('c-00000000000000bb', CUSTOM)
  expect(el.shadowRoot!.querySelector(`path[d="${CUSTOM.d}"]`)).not.toBeNull()
})

test('defineShape ignores bad kinds and malformed shapes, and never writes markup', async () => {
  const { defineShape, spiritShapes } = await import('../client/spirit-shapes')
  defineShape('mochi', CUSTOM)
  defineShape('c-00000000000000cc', { ...CUSTOM, d: 42 })
  defineShape('c-00000000000000dd', { ...CUSTOM, parts: [{ d: 'M1 1L2 2Z', fill: 'url(#x)' }] })
  expect(['mochi', 'c-00000000000000cc', 'c-00000000000000dd'].some(kind => spiritShapes().has(kind))).toBe(false)
  defineShape('c-00000000000000ee', { ...CUSTOM, d: '"><img src=x onerror=alert(1)>' })
  const el = make({ kind: 'c-00000000000000ee', size: '64' })
  expect(el.shadowRoot!.querySelector('img')).toBeNull()
})

test('a group view from the server registers its bots custom shapes, so the cast draws them', async () => {
  const { readGroups } = await import('../client/roster')
  const shape = { ...CUSTOM, e: 12 }
  const [group] = readGroups({ groups: [{ id: 'g1', name: 'Team', botViews: [{ id: 'b1', name: 'Cat', look: { kind: 'c-00000000000000ff', palette: 'sky', shape }, awake: true }] }] })
  expect(group!.bots[0]!.look.shape).toEqual(shape as never)
  expect(make({ kind: 'c-00000000000000ff', size: '64' }).shadowRoot!.querySelector(`path[d="${CUSTOM.d}"]`)).not.toBeNull()
})

let clock = performance.now()
const play = (ms: number, hz = 120): void => {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000 / hz) {
    clock += 1000 / hz
    for (const loop of new Set(frames.splice(0))) loop(clock)
  }
}
const countRedraws = (el: HTMLElement): (() => number) => {
  const rig = el.shadowRoot!.querySelector('svg > g')!
  const write = rig.setAttribute.bind(rig)
  let redraws = 0
  rig.setAttribute = (name: string, value: string) => { if (name === 'transform') redraws++; write(name, value) }
  return () => redraws
}
const steadyRandom = () => spyOn(Math, 'random').mockReturnValue(.99)
afterEach(() => { (Math.random as unknown as { mockRestore?: () => void }).mockRestore?.() })

test('a settled face redraws about 6 times a second instead of every frame', () => {
  steadyRandom()
  const face = make({ kind: 'mochi', calm: '1' })
  play(1500)
  const redraws = countRedraws(face)
  play(2000)
  expect(redraws()).toBeGreaterThanOrEqual(10)
  expect(redraws()).toBeLessThanOrEqual(14)
})

test('a working face redraws every frame on a 60 Hz screen', () => {
  steadyRandom()
  const face = make({ kind: 'mochi', state: 'thinking' })
  play(500, 60)
  const redraws = countRedraws(face)
  play(1000, 60)
  expect(redraws()).toBeGreaterThanOrEqual(59)
})

test('a working face redraws at most 60 times a second on a 120 Hz screen', () => {
  steadyRandom()
  const face = make({ kind: 'mochi', state: 'thinking' })
  play(500)
  const redraws = countRedraws(face)
  play(1000)
  expect(redraws()).toBeGreaterThanOrEqual(58)
  expect(redraws()).toBeLessThanOrEqual(62)
})

test('a long gap between frames does not throw the face out of shape', () => {
  steadyRandom()
  const face = make({ kind: 'mochi', state: 'happy', size: '64' })
  play(3000, 4)
  const transform = face.shadowRoot!.querySelector('svg > g')!.getAttribute('transform')!
  const [rotation, scaleX, scaleY] = [/rotate\(([^)]+)\)/, /scale\(([^ ]+) /, /scale\([^ ]+ ([^)]+)\)/].map(pattern => Number(transform.match(pattern)![1]))
  expect(Math.abs(rotation!)).toBeLessThan(45)
  expect(scaleX!).toBeGreaterThan(.5)
  expect(scaleY!).toBeLessThan(1.5)
})

test('settled faces redraw together on the same frames', () => {
  steadyRandom()
  const faces = ['mochi', 'kitsune', 'usagi'].map(kind => { play(50); return make({ kind, calm: '1' }) })
  play(1500)
  const redrawFrames = new Set<number>()
  for (const face of faces) {
    const rig = face.shadowRoot!.querySelector('svg > g')!
    const write = rig.setAttribute.bind(rig)
    rig.setAttribute = (name: string, value: string) => { if (name === 'transform') redrawFrames.add(clock); write(name, value) }
  }
  play(2000)
  expect(redrawFrames.size).toBeLessThanOrEqual(14)
})
