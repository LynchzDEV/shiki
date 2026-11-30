import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Deferred = { promise: Promise<Response>; resolve: (response: Response) => void }
const deferred = (): Deferred => { let resolve: (response: Response) => void = () => {}; const promise = new Promise<Response>(done => { resolve = done }); return { promise, resolve } }

const feed = { bots: [{ id: 'shikidan', name: 'Shiki', description: '', kind: 'general', presetId: null, look: { kind: 'mochi', palette: 'lilac' }, engine: 'claude', model: null, projects: [], canAsk: [], instructions: '', tools: { read: true, edit: true, web: true }, power: 'full', usable: true, unavailable: null }], recent: [], lastBotId: 'shikidan', removed: [] }
const prompt = (jobId: string, text: string) => ({ role: 'user', kind: 'prompt', jobId, ts: 1000, text })
const job = (id: string, root: string) => ({ id, threadRoot: root, purpose: 'chat', engine: 'claude', cwd: '/work', label: id, status: 'done', startedAt: 1000, endedAt: 2000 })
const chat = (id: string) => ({ thread: [prompt(id, `Hello ${id}`), { role: 'assistant', kind: 'text', jobId: id, text: 'Hi.' }], jobs: [job(id, id)] })
const chats: Record<string, ReturnType<typeof chat>> = { 'c-a': chat('c-a'), 'c-b': chat('c-b'), 'c-made': chat('c-made'), 'c-group': chat('c-group') }
const GROUP = { groups: [{ id: 'g-1', name: 'Launch', bots: ['shikidan'], lead: 'shikidan', people: [], role: 'admin', owner: null, botViews: [{ id: 'shikidan', name: 'Shiki', look: { kind: 'mochi', palette: 'lilac' }, awake: true }], peopleNames: {}, chats: 0, canEdit: true, addable: [] }], peopleChoices: [] }

let answerReply: () => Promise<Response> = async () => Response.json({ ok: true, id: 'turn-2' })
let answerStart: () => Promise<Response> = async () => Response.json({ id: 'c-made' })
let answerGroup: () => Promise<Response> = async () => Response.json({ chat: 'c-group' }, { status: 201 })
let answerDrop: () => Promise<Response> = async () => Response.json({ path: '/drops/shot.png' })
const posts: { url: string; body: Record<string, unknown> }[] = []

const flush = async (times = 16): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const message = (): HTMLTextAreaElement => byId('message') as HTMLTextAreaElement
const type = (text: string): void => { message().value = text; message().dispatchEvent(new window.Event('input', { bubbles: true })) }
const openChat = async (id: string): Promise<void> => { dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: id })); await flush() }
const newChat = async (): Promise<void> => { byId('new-chat').click(); await flush() }
const openGroup = async (id: string): Promise<void> => { dispatchEvent(new window.CustomEvent('quiet:open-group', { detail: id })); await flush() }
const send = async (text: string): Promise<void> => { type(text); (byId('composer') as HTMLFormElement).requestSubmit(); await flush() }
const notSent = (): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>('#messages .not-sent')]
const openedChat = (): string | undefined => doc.body.dataset.chat
const attachImage = (path: string): void => { dispatchEvent(new window.CustomEvent('quiet:message-restore', { detail: { text: `${message().value}${path} `, images: [path] } })) }
const trayImages = (): string[] => { const snapshot = { images: [] as string[] }; dispatchEvent(new window.CustomEvent('quiet:collect-images', { detail: snapshot })); return snapshot.images }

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
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.assign(window, { setTimeout, clearTimeout })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' && url === '/api/chat/drops') return await answerDrop()
    if (init?.method === 'POST') posts.push({ url, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> })
    if (init?.method === 'POST' && url.endsWith('/reply')) return await answerReply()
    if (init?.method === 'POST' && url === '/api/jobs') return await answerStart()
    if (init?.method === 'POST' && url === '/api/groups/g-1/chats') return await answerGroup()
    if (url === '/api/bots') return Response.json(feed)
    if (url === '/api/groups') return Response.json(GROUP)
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    const listed = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && listed) return Response.json({ jobs: chats[listed]?.jobs ?? [] })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) {
      const entry = chats[thread]
      if (entry === undefined) return Response.json({ error: 'not found' }, { status: 404 })
      return Response.json({ messages: entry.thread, versions: {}, branchPoints: [], running: false, live: null })
    }
    return Response.json({ items: [], jobs: [], providers: [] })
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

test('text typed in one chat stays with that chat when another chat opens', async () => {
  await openChat('c-a')
  type('half a thought for A')
  await openChat('c-b')
  expect(message().value).toBe('')
  await openChat('c-a')
  expect(message().value).toBe('half a thought for A')
  type('')
})

test('an attached image stays with its chat across a switch', async () => {
  await openChat('c-a')
  attachImage('/drops/a.png')
  expect(trayImages()).toEqual(['/drops/a.png'])
  await openChat('c-b')
  expect(trayImages()).toEqual([])
  expect(message().value).toBe('')
  await openChat('c-a')
  expect(trayImages()).toEqual(['/drops/a.png'])
  type('')
  expect(trayImages()).toEqual([])
})

test('the new-chat screen keeps its own draft apart from open chats', async () => {
  await newChat()
  type('for a brand new chat')
  await openChat('c-a')
  expect(message().value).toBe('')
  await newChat()
  expect(message().value).toBe('for a brand new chat')
  type('')
})

test('a sent message clears the draft, so coming back shows an empty box', async () => {
  await openChat('c-a')
  await send('Ship it')
  await openChat('c-b')
  await openChat('c-a')
  expect(message().value).toBe('')
})

test('a send in A that fails after switching to B leaves B alone and puts the text back in A', async () => {
  await openChat('c-a')
  const slow = deferred()
  answerReply = () => slow.promise
  await send('Try this in A')
  await openChat('c-b')
  type('typing in B')
  slow.resolve(Response.json({ error: 'The server is busy' }, { status: 500 }))
  await flush()
  expect(message().value).toBe('typing in B')
  expect(notSent()).toHaveLength(0)
  await openChat('c-a')
  expect(message().value).toBe('Try this in A')
  answerReply = async () => Response.json({ ok: true, id: 'turn-2' })
  type('')
  await openChat('c-b')
  type('')
})

test('a late failure in A never overwrites a newer draft: it shows Not sent with Retry', async () => {
  await openChat('c-a')
  const slow = deferred()
  answerReply = () => slow.promise
  await send('The first try')
  type('a newer thought')
  slow.resolve(Response.json({ error: 'The server is busy' }, { status: 500 }))
  await flush()
  expect(message().value).toBe('a newer thought')
  expect(notSent()).toHaveLength(1)
  expect(notSent()[0]!.textContent).toContain('Not sent')
  expect(notSent()[0]!.textContent).toContain('The first try')
  expect(notSent()[0]!.querySelector('.copy-button')).not.toBeNull()
  answerReply = async () => Response.json({ ok: true, id: 'turn-3' })
  posts.length = 0
  notSent()[0]!.querySelector<HTMLButtonElement>('.retry-button')!.click()
  await flush()
  expect(posts.filter(post => post.url.endsWith('/reply')).map(post => post.body.message)).toEqual(['The first try'])
  expect(notSent()).toHaveLength(0)
  expect(message().value).toBe('a newer thought')
  type('')
})

test('a late failure in a chat that is not open keeps its newer draft and shows Not sent on return', async () => {
  await openChat('c-a')
  const slow = deferred()
  answerReply = () => slow.promise
  await send('Lost on the way')
  type('newer in A')
  await openChat('c-b')
  slow.resolve(Response.json({ error: 'The server is busy' }, { status: 500 }))
  await flush()
  expect(notSent()).toHaveLength(0)
  await openChat('c-a')
  expect(message().value).toBe('newer in A')
  expect(notSent().map(card => card.querySelector('.not-sent-text')?.textContent)).toEqual(['Lost on the way'])
  answerReply = async () => Response.json({ ok: true, id: 'turn-2' })
  type('')
})

test('a new chat that is created after the person opened another chat does not take them away', async () => {
  await newChat()
  const slow = deferred()
  answerStart = () => slow.promise
  await send('Start something')
  await openChat('c-b')
  slow.resolve(Response.json({ id: 'c-made' }))
  await flush()
  expect(openedChat()).toBe('c-b')
  expect(new URL(window.location.href).searchParams.get('chat')).toBe('c-b')
  expect(notSent()).toHaveLength(0)
  await newChat()
  expect(message().value).toBe('')
  expect(notSent()).toHaveLength(0)
  answerStart = async () => Response.json({ id: 'c-made' })
})

test('a new chat that fails after the person left keeps the text in the new-chat draft', async () => {
  await newChat()
  const slow = deferred()
  answerStart = () => slow.promise
  await send('Never started')
  await openChat('c-b')
  slow.resolve(Response.json({ error: 'The server is busy' }, { status: 500 }))
  await flush()
  expect(message().value).toBe('')
  await newChat()
  expect(message().value).toBe('Never started')
  answerStart = async () => Response.json({ id: 'c-made' })
  type('')
})

test('a draft in a new group chat moves into the thread, and other chats stay empty', async () => {
  await openGroup('g-1')
  const slow = deferred()
  answerGroup = () => slow.promise
  await send('Kick off the group')
  type('follow-up for the group')
  slow.resolve(Response.json({ chat: 'c-group' }, { status: 201 }))
  await flush()
  expect(openedChat()).toBe('c-group')
  expect(message().value).toBe('follow-up for the group')
  await openChat('c-a')
  expect(message().value).toBe('')
  await newChat()
  expect(message().value).toBe('')
  await openChat('c-group')
  expect(message().value).toBe('follow-up for the group')
  type('')
})

test('Retry on a Not sent card that moved into a new chat sends once and the card stays gone', async () => {
  await newChat()
  const slow = deferred()
  answerStart = () => slow.promise
  await send('First attempt')
  type('typed while waiting')
  slow.resolve(Response.json({ error: 'The server is busy' }, { status: 500 }))
  await flush()
  expect(notSent()).toHaveLength(1)
  answerStart = async () => Response.json({ id: 'c-made' })
  await send('typed while waiting')
  expect(openedChat()).toBe('c-made')
  expect(notSent()).toHaveLength(1)
  posts.length = 0
  notSent()[0]!.querySelector<HTMLButtonElement>('.retry-button')!.click()
  await flush()
  expect(posts.filter(post => post.url.endsWith('/reply')).map(post => post.body.message)).toEqual(['First attempt'])
  await openChat('c-b')
  await openChat('c-made')
  expect(notSent()).toHaveLength(0)
})

test('a chat started from a plugin opens with an empty box and leaves the open chat its draft', async () => {
  await openChat('c-a')
  type('still writing in A')
  answerStart = async () => Response.json({ id: 'c-made' })
  dispatchEvent(new window.CustomEvent('quiet:start-chat', { detail: { engine: 'claude', cwd: '/work/app', prompt: 'Read the task context first.' } }))
  await flush()
  expect(openedChat()).toBe('c-made')
  expect(message().value).toBe('')
  await openChat('c-a')
  expect(message().value).toBe('still writing in A')
  type('')
})

test('an upload that finishes after switching chats lands in the chat it was added to', async () => {
  URL.createObjectURL = () => 'blob:shot'
  URL.revokeObjectURL = () => {}
  await openChat('c-a')
  type('see the shot ')
  const slow = deferred()
  answerDrop = () => slow.promise
  const paste = new window.Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } })
  message().dispatchEvent(paste)
  await flush()
  await openChat('c-b')
  type('typing in B')
  slow.resolve(Response.json({ path: '/drops/shot.png' }))
  await flush()
  expect(message().value).toBe('typing in B')
  expect(trayImages()).toEqual([])
  await openChat('c-a')
  expect(message().value).toBe('see the shot /drops/shot.png ')
  expect(trayImages()).toEqual(['/drops/shot.png'])
  answerDrop = async () => Response.json({ path: '/drops/shot.png' })
  type('')
  await openChat('c-b')
  type('')
})

test('a message refused because the bot is gone comes back with its chat after a switch', async () => {
  await openChat('c-a')
  answerReply = async () => Response.json({ error: 'This bot is no longer available' }, { status: 409 })
  await send('Are you there?')
  expect(byId('chat-notice').hidden).toBe(false)
  await openChat('c-b')
  expect(message().value).toBe('')
  await openChat('c-a')
  expect(message().value).toBe('Are you there?')
  answerReply = async () => Response.json({ ok: true, id: 'turn-2' })
  type('')
})

test('New chat on a bot-gone notice carries the refused message once, not twice', async () => {
  await openChat('c-a')
  answerReply = async () => Response.json({ error: 'This bot is no longer available' }, { status: 409 })
  await send('Move me')
  byId('chat-notice-new').click()
  await flush()
  expect(message().value).toBe('Move me')
  await openChat('c-a')
  expect(message().value).toBe('')
  answerReply = async () => Response.json({ ok: true, id: 'turn-2' })
  await newChat()
  type('')
})

test('a refused message stays with its own chat when a plugin opens another chat in between', async () => {
  await openChat('c-a')
  answerReply = async () => Response.json({ error: 'This bot is no longer available' }, { status: 409 })
  await send('Still for A')
  answerStart = async () => Response.json({ id: 'c-made' })
  dispatchEvent(new window.CustomEvent('quiet:start-chat', { detail: { engine: 'claude', cwd: '/work/app', prompt: 'From a plugin.' } }))
  await flush()
  expect(openedChat()).toBe('c-made')
  expect(message().value).toBe('')
  await openChat('c-b')
  await openChat('c-made')
  expect(message().value).toBe('')
  await openChat('c-a')
  expect(message().value).toBe('Still for A')
  answerReply = async () => Response.json({ ok: true, id: 'turn-2' })
  type('')
})

test('a composer start that answers after a plugin opened its chat leaves that chat and its draft alone', async () => {
  await newChat()
  const slow = deferred()
  answerStart = () => slow.promise
  await send('Start from the box')
  answerStart = async () => Response.json({ id: 'c-b' })
  dispatchEvent(new window.CustomEvent('quiet:start-chat', { detail: { engine: 'claude', cwd: '/work/app', prompt: 'From a plugin.' } }))
  await flush()
  expect(openedChat()).toBe('c-b')
  type('Draft for B')
  slow.resolve(Response.json({ id: 'c-made' }))
  await flush()
  expect(openedChat()).toBe('c-b')
  expect(message().value).toBe('Draft for B')
  await openChat('c-made')
  expect(message().value).toBe('')
  await openChat('c-b')
  expect(message().value).toBe('Draft for B')
  answerStart = async () => Response.json({ id: 'c-made' })
  type('')
})
