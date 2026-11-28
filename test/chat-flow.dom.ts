import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Chat = { thread: unknown[]; jobs: unknown[]; running?: boolean; live?: { jobId: string; offset: number; partial: boolean }; queue?: unknown[] }
type Deferred = { promise: Promise<Response>; resolve: (response: Response) => void }

const feed = { bots: [{ id: 'shikidan', name: 'Shikidan', description: '', kind: 'preset', presetId: null, look: { kind: 'mochi', palette: 'lilac' }, engine: 'claude', model: null, projects: [], canAsk: [], instructions: '', tools: { read: true, edit: true, web: true }, power: 'full', usable: true, unavailable: null }], recent: [], lastBotId: 'shikidan', removed: [] }
const prompt = (jobId: string, text: string) => ({ role: 'user', kind: 'prompt', jobId, ts: 1000, text })
const job = (id: string, root: string, status: string) => ({ id, threadRoot: root, purpose: 'chat', engine: 'claude', cwd: '/work', label: id, status, startedAt: 1000, endedAt: status === 'running' ? null : 2000 })
const chats: Record<string, Chat> = {
  'c-live': { thread: [prompt('c-live', 'Write a long story')], jobs: [job('c-live', 'c-live', 'running')], running: true, live: { jobId: 'c-live', offset: 0, partial: false } },
}
const sources: Array<{ url: string; onmessage: ((event: { data: string }) => void) | null }> = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const messages = (): HTMLElement => byId('messages')
const stage = doc.querySelector('.stage') as HTMLElement
const openChat = async (id: string): Promise<void> => { dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: id })); await flush(16) }
const stream = async (text: string): Promise<void> => {
  sources.at(-1)!.onmessage!({ data: JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }) })
  await flush()
}
const liveReply = (): HTMLElement => doc.querySelector<HTMLElement>('#messages [data-part="reply"]')!

let rawTop = 0
const VIEW = 500
const scrollHeight = (): number => Math.max(VIEW, Math.ceil((messages().textContent?.length ?? 0) / 200) * 400)
const bottom = (): number => scrollHeight() - VIEW
const scrollTop = (): number => Math.max(0, Math.min(rawTop, bottom()))
const readerScrolls = (top: number): void => { rawTop = top; stage.dispatchEvent(new window.Event('scroll')); stage.dispatchEvent(new window.Event('scrollend')) }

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
    EventSource: class { onmessage = null; onerror = null; constructor(readonly url: string) { sources.push(this) } close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  window.HTMLElement.prototype.scrollTo = () => {}
  Object.defineProperty(stage, 'scrollHeight', { get: scrollHeight })
  Object.defineProperty(stage, 'clientHeight', { get: () => VIEW })
  Object.defineProperty(stage, 'scrollTop', { get: scrollTop, set: (value: number) => { rawTop = value } })
  stage.scrollTo = ((options: ScrollToOptions) => {
    const next = Math.max(0, Math.min(options.top ?? 0, bottom()))
    if (next === scrollTop()) return
    rawTop = next
    setTimeout(() => { stage.dispatchEvent(new window.Event('scroll')); stage.dispatchEvent(new window.Event('scrollend')) }, 0)
  }) as typeof stage.scrollTo
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string) => {
    const url = String(input)
    if (url === '/api/bots') return Response.json(feed)
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    const chat = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && chat) return Response.json({ jobs: chats[chat]?.jobs ?? [] })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) {
      const entry = chats[thread]
      if (entry === undefined) return Response.json({ error: 'not found' }, { status: 404 })
      return Response.json({ messages: entry.thread, versions: {}, branchPoints: [], running: entry.running === true, live: entry.live ?? null })
    }
    const queue = /^\/api\/jobs\/([^/]+)\/queue/.exec(url)?.[1]
    if (queue) return Response.json({ items: chats[queue]?.queue ?? [] })
    return Response.json({ items: [], jobs: [], providers: [] })
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

test('a streaming reply grows without a caret bar after the text', async () => {
  await openChat('c-live')
  await stream('Once upon a time')
  expect(liveReply().querySelector('.md')?.textContent).toContain('Once upon a time')
  expect([...liveReply().querySelector('.md')!.children].map(child => child.tagName)).toEqual(['P'])
})

test('the chat follows a streamed reply while the reader is at the bottom', async () => {
  await openChat('c-live')
  expect(scrollTop()).toBe(bottom())
  await stream('It was a dark and stormy night, and the rain fell in torrents. '.repeat(8))
  expect(bottom()).toBeGreaterThan(VIEW)
  expect(scrollTop()).toBe(bottom())
})

test('a reader who scrolled up 300px stays put while the reply grows', async () => {
  const height = scrollHeight()
  await stream('.')
  expect(scrollHeight()).toBe(height)
  readerScrolls(bottom() - 300)
  const kept = scrollTop()
  await stream(' Except at occasional intervals, when it was checked by a violent gust. '.repeat(8))
  expect(scrollHeight()).toBeGreaterThan(height)
  expect(scrollTop()).toBe(kept)
})

test('a reader who scrolls back down is followed again', async () => {
  readerScrolls(bottom())
  await stream(' The wind swept up the streets and rattled along the housetops. '.repeat(8))
  expect(scrollTop()).toBe(bottom())
})
