import { beforeAll, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

import type { Outcome, OutcomeStrip } from '../client/outcome-strip'

const { window } = new JSDOM('<body><main id="host"></main></body>', { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true })
const doc = window.document
const outcome = (seq: number, target: string): Outcome => ({ seq, at: Date.now(), ok: true, kind: 'command', tool: 'Bash', target, result: `${target} result`, detail: `${target} detail`, actor: { by: 'main', label: 'Main agent', engine: 'claude' } })

let reply: () => Response = () => Response.json({ items: [], totals: {} })
const asked: string[] = []
const flush = async (): Promise<void> => { for (let index = 0; index < 10; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const tip = (): HTMLElement | null => doc.querySelector<HTMLElement>('.oc-tip')
let strip: OutcomeStrip

beforeAll(async () => {
  Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', { get() { return doc.body } })
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get() { return 200 } })
  Object.assign(globalThis, {
    window, document: doc, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    location: window.location, innerWidth: 1200, getComputedStyle: window.getComputedStyle,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    ResizeObserver: class { constructor(private readonly changed: () => void) {} observe(): void { this.changed() } disconnect(): void {} },
  })
  globalThis.fetch = (async (input: string) => { asked.push(String(input)); return reply() }) as typeof fetch
  const { createOutcomeStrip } = await import('../client/outcome-strip')
  strip = createOutcomeStrip()
  doc.getElementById('host')!.append(strip.element)
})

test('a team-mode window replaces the strip, and a revoked source empties it and its tooltip', async () => {
  reply = () => Response.json({ items: [outcome(1, 'SECRET-A'), outcome(2, 'kept')], totals: { passed: 2, failed: 0 }, last: 2, window: true })
  strip.setSource('chat=c-1')
  await flush()
  expect(strip.element.querySelectorAll('.oc-sq')).toHaveLength(2)
  strip.element.querySelector<HTMLElement>('.oc-sq')!.dispatchEvent(new window.Event('mouseenter'))
  expect(tip()!.hidden).toBe(false)
  expect(tip()!.textContent).toContain('SECRET-A')

  reply = () => Response.json({ items: [outcome(1, 'kept')], totals: { passed: 1, failed: 0 }, last: 1, window: true })
  strip.refresh()
  await flush()
  expect(asked.at(-1)).toBe('/api/outcomes?chat=c-1&limit=500')
  expect(strip.element.querySelectorAll('.oc-sq')).toHaveLength(1)
  expect(tip()!.hidden).toBe(true)
  expect(doc.body.textContent).not.toContain('SECRET-A')

  strip.element.querySelector<HTMLElement>('.oc-sq')!.dispatchEvent(new window.Event('mouseenter'))
  expect(tip()!.textContent).toContain('kept')
  reply = () => Response.json({ error: 'session not found' }, { status: 404 })
  strip.refresh()
  await flush()
  expect(strip.element.hidden).toBe(true)
  expect(strip.element.querySelectorAll('.oc-sq')).toHaveLength(0)
  expect(tip()!.hidden).toBe(true)
  expect(tip()!.childElementCount).toBe(0)
  expect(doc.body.textContent).not.toContain('kept')
})

test('leaving a square empties the tooltip, so no outcome text stays in the page', async () => {
  reply = () => Response.json({ items: [outcome(1, 'gone-on-leave')], totals: { passed: 1, failed: 0 }, last: 1 })
  strip.setSource('chat=c-2')
  await flush()
  expect(asked.at(-1)).toBe('/api/outcomes?chat=c-2&after=0')
  const cell = strip.element.querySelector<HTMLElement>('.oc-sq')!
  cell.dispatchEvent(new window.Event('mouseenter'))
  expect(tip()!.textContent).toContain('gone-on-leave')
  cell.dispatchEvent(new window.Event('mouseleave'))
  expect(tip()!.hidden).toBe(true)
  expect(tip()!.childElementCount).toBe(0)
})
