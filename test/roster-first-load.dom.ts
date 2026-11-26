import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { PHONE_TERMINAL_QUERY } from '../client/shared'
import { ShellPage } from '../server/views/shell'

const failing = process.env.ROSTER_FIRST_LOAD_FAILS
const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document
const bots = [{ id: 'shikidan', name: 'Shikidan', description: 'The built-in assistant', kind: 'preset', look: { kind: 'mochi', palette: 'lilac' }, unavailable: null, usable: true }]
const history = [{ kind: 'chat', id: 'c1', title: 'Hello', updatedAt: Date.now(), project: null, running: false, agents: [] }]
const list = (): HTMLElement => doc.getElementById('sidebar-list') as HTMLElement

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: query === PHONE_TERMINAL_QUERY, media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
    CSS: { escape: (value: string) => value },
  })
  globalThis.fetch = (async (url: string) => {
    if (String(url) === '/api/history') return failing === 'history' ? new Response('down', { status: 503 }) : Response.json({ items: history })
    if (String(url) === '/api/bots') return failing === 'bots' ? new Response('down', { status: 503 }) : Response.json({ bots, recent: [], lastBotId: null })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/sidebar')
  for (let index = 0; index < 6; index++) await new Promise(resolve => setTimeout(resolve, 0))
})

test.if(failing === 'history')('if the chat list fails on first load, no presets are offered, only Reconnecting…', () => {
  expect(list().querySelector('.sb-reconnecting')?.textContent).toBe('Reconnecting…')
  expect(list().querySelectorAll('.sb-roster[data-kind="preset"], .sb-roster[data-kind="bot"]')).toHaveLength(0)
})

test.if(failing === 'bots')('if the bots fail on first load, Reconnecting… shows with no bot rows', () => {
  expect(list().querySelector('.sb-reconnecting')?.textContent).toBe('Reconnecting…')
  expect(list().querySelectorAll('.sb-roster[data-kind="preset"], .sb-roster[data-kind="bot"]')).toHaveLength(0)
})
