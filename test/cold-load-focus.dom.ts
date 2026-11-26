import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { PHONE_QUERY } from '../client/shared'
import { ShellPage } from '../server/views/shell'

const load = process.env.COLD_LOAD ?? 'desktop'
const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const url = load === 'hash' ? 'http://127.0.0.1:7777/#queue' : load === 'chat' ? 'http://127.0.0.1:7777/?chat=c1' : 'http://127.0.0.1:7777/'
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url, pretendToBeVisual: true, virtualConsole })
const doc = window.document

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: load === 'phone' && query === PHONE_QUERY, media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
    CSS: { escape: (value: string) => value },
  })
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch
  await import('../client/shell')
  for (let index = 0; index < 6; index++) await new Promise(resolve => setTimeout(resolve, 0))
})

test(`cold load (${load}): the message box has focus only on a desktop New chat`, () => {
  expect(doc.activeElement?.id === 'message').toBe(load === 'desktop')
})
