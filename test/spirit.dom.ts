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
