import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const fails = process.env.HELD_SEND === 'fails'
const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document
const feed = { bots: [{ id: 'shikidan', name: 'Shikidan', description: '', kind: 'preset', presetId: null, look: { kind: 'mochi', palette: 'lilac' }, engine: 'claude', model: null, projects: [], canAsk: [], instructions: '', tools: { read: true, edit: true, web: true }, power: 'full', usable: true }], recent: [], lastBotId: 'shikidan', removed: [] }
const posts: Array<{ url: string; body: Record<string, unknown> }> = []
const toasts: unknown[] = []
let release: () => void = () => {}
const gate = new Promise<void>(resolve => { release = resolve })
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  window.HTMLElement.prototype.scrollTo = () => {}
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/bots') { await gate; return fails ? new Response('down', { status: 503 }) : Response.json(feed) }
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> }); return Response.json({ id: 'c-new' }) }
    if (url.includes('/thread')) return Response.json({ messages: [], versions: {}, branchPoints: [], running: false })
    return Response.json({ items: [], jobs: [], providers: [] })
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

test(fails ? 'a send before the bot list loads shows a toast when the list fails' : 'a send before the bot list loads goes out once it arrives', async () => {
  const message = doc.getElementById('message') as HTMLTextAreaElement
  message.value = 'Hello before the list'
  ;(doc.getElementById('composer') as HTMLFormElement).requestSubmit()
  await flush()
  expect(posts.filter(post => post.url === '/api/jobs')).toHaveLength(0)
  release()
  await flush(30)
  const starts = posts.filter(post => post.url === '/api/jobs')
  if (fails) {
    expect(starts).toHaveLength(0)
    expect(toasts.at(-1)).toBe('Couldn’t load your bots, so the message wasn’t sent. Try again.')
    expect(message.value).toBe('Hello before the list')
  } else {
    expect(starts).toHaveLength(1)
    expect(starts[0]!.body).toMatchObject({ purpose: 'chat', bot: 'shikidan', engine: 'claude', prompt: 'Hello before the list' })
  }
})
