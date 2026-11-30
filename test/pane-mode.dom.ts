import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work', pane: true })
const body = page.slice(page.indexOf('<body'), page.indexOf('</body>') + 7)
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(body, { url: 'http://127.0.0.1:7777/?chat=c1&pane=1', pretendToBeVisual: true, virtualConsole })
const doc = window.document
const streams: string[] = []
const intervals: number[] = []
const flush = async (): Promise<void> => { for (let index = 0; index < 4; index++) await new Promise(resolve => setTimeout(resolve, 0)) }

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; constructor(url: string) { streams.push(url) } close(): void {} },
    CSS: { escape: (value: string) => value },
    Notification: { permission: 'default', requestPermission: async () => 'default' },
  })
  const realInterval = globalThis.setInterval
  globalThis.setInterval = ((run: () => void, ms: number) => { intervals.push(ms); return realInterval(() => {}, 1_000_000) }) as typeof setInterval
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch
  await import('../client/shell')
  await import('../client/attention')
  await import('../client/usage-card')
  await import('../client/shell-activity')
  await flush()
})

test('a pane copy marks its body so the sidebar, toolbar and sidebar toggles stay hidden', () => {
  expect(doc.body.hasAttribute('data-pane')).toBe(true)
  expect(ShellPage({ workspaceDir: '/work' })).not.toMatch(/<body[^>]*data-pane/)
})

test('a pane copy opens neither the attention stream nor the queue stream', () => {
  expect(streams).not.toContain('/api/attention/stream')
  expect(streams).not.toContain('/api/queue/stream')
})

test('a pane copy runs neither the usage poll nor the agents activity poll', () => {
  expect(intervals).not.toContain(15000)
  expect(intervals).not.toContain(3000)
})
