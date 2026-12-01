import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', error => { throw error })
const { window } = new JSDOM('<body></body>', { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })

const motion = { reduce: false }
const frames: number[] = []
Object.assign(window, {
  matchMedia: (query: string) => ({ get matches() { return query.includes('prefers-reduced-motion') && motion.reduce }, addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(0) && 0 * Number(cb),
})
for (const key of ['window', 'document', 'customElements', 'HTMLElement', 'matchMedia', 'requestAnimationFrame', 'addEventListener', 'Element'] as const) {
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
