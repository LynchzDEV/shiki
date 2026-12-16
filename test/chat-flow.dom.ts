import type { Draft } from '../client/chat-drafts'
import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Chat = { thread: unknown[]; jobs: unknown[]; running?: boolean; live?: { jobId: string; offset: number; partial: boolean }; queue?: unknown[]; answer?: (url: string) => Record<string, unknown> }
type Deferred = { promise: Promise<Response>; resolve: (response: Response) => void }

const feed = { bots: [{ id: 'shikidan', name: 'Shiki', description: '', kind: 'general', presetId: null, look: { kind: 'mochi', palette: 'lilac' }, engine: 'claude', model: null, projects: [], canAsk: [], instructions: '', tools: { read: true, edit: true, web: true }, power: 'full', usable: true, unavailable: null }], recent: [], lastBotId: 'shikidan', removed: [] }
const prompt = (jobId: string, text: string, web?: boolean) => ({ role: 'user', kind: 'prompt', jobId, ts: 1000, text, ...(web === undefined ? {} : { web }) })
const chart = (jobId: string) => ({ role: 'assistant', kind: 'text', jobId, text: 'Here:\n\n```html\n<!doctype html><h1>Sales</h1>\n```' })
const job = (id: string, root: string, status: string) => ({ id, threadRoot: root, purpose: 'chat', engine: 'claude', cwd: '/work', label: id, status, startedAt: 1000, endedAt: status === 'running' ? null : 2000 })
const longTurns = Array.from({ length: 30 }, (_, index) => index + 1)
const chats: Record<string, Chat> = {
  'c-live': { thread: [prompt('c-live', 'Write a long story')], jobs: [job('c-live', 'c-live', 'running')], running: true, live: { jobId: 'c-live', offset: 0, partial: false } },
  'c-idle': { thread: [prompt('c-idle', 'Plan the release'), { role: 'assistant', kind: 'text', jobId: 'c-idle', text: 'Here is the plan.' }], jobs: [job('c-idle', 'c-idle', 'done')] },
  'c-gone': { thread: [prompt('c-gone', 'Hi')], jobs: [job('c-gone', 'c-gone', 'done')] },
  'c-chart': { thread: [prompt('c-chart', 'Chart sales', true), chart('c-chart')], jobs: [job('c-chart', 'c-chart', 'done')] },
  'c-chart-no-web': { thread: [prompt('c-chart-no-web', 'Chart sales', false), chart('c-chart-no-web')], jobs: [job('c-chart-no-web', 'c-chart-no-web', 'done')] },
  'c-chart-old': { thread: [prompt('c-chart-old', 'Chart sales'), chart('c-chart-old')], jobs: [job('c-chart-old', 'c-chart-old', 'done')] },
  'c-chart-live': { thread: [prompt('c-chart-live', 'Chart sales')], jobs: [job('c-chart-live', 'c-chart-live', 'running')], running: true, live: { jobId: 'c-chart-live', offset: 0, partial: false } },
  'c-steps': { thread: [prompt('c-steps', 'Check the tests'), { role: 'assistant', kind: 'text', jobId: 'c-steps', text: 'Looking now.' }, { role: 'assistant', kind: 'tool', jobId: 'c-steps', title: 'Bash', detail: 'bun test', input: '{"command":"bun test"}', result: '' }], jobs: [job('c-steps', 'c-steps', 'running')], running: true },
  'c-two': { thread: [prompt('t1', 'First'), { role: 'assistant', kind: 'text', jobId: 't1', text: 'One.' }, prompt('t2', 'Second'), { role: 'assistant', kind: 'text', jobId: 't2', text: 'Two.' }], jobs: [job('c-two', 'c-two', 'done'), job('t1', 'c-two', 'done'), job('t2', 'c-two', 'done')] },
  'c-shots': { thread: [{ ...prompt('c-shots', 'Look'), images: ['/var/cfg/drops/u-2/0a1b2c3d-gone.png', 'busy.png'] }], jobs: [job('c-shots', 'c-shots', 'done')] },
  'c-tool-done': { thread: [prompt('c-tool-done', 'Run it'), { role: 'assistant', kind: 'tool', jobId: 'c-tool-done', title: 'Bash', detail: 'echo hello', input: '{"command":"echo hello"}', result: 'hello', resultIsError: false, toolUseId: 'tu1' }, { role: 'assistant', kind: 'text', jobId: 'c-tool-done', text: 'Done.' }], jobs: [job('c-tool-done', 'c-tool-done', 'done')] },
  'c-long': { thread: longTurns.flatMap(n => [prompt(`t${n}`, `Question ${n}`), { role: 'assistant', kind: 'text', jobId: `t${n}`, text: `Answer ${n}` }]), jobs: [job('c-long', 'c-long', 'done'), ...longTurns.map(n => job(`t${n}`, 'c-long', 'done'))] },
}
const deferred = (): Deferred => { let resolve: (response: Response) => void = () => {}; const promise = new Promise<Response>(done => { resolve = done }); return { promise, resolve } }
let answerReply: () => Promise<Response> = async () => Response.json({ ok: true, id: 'turn-2' })
let answerStart: () => Promise<Response> = async () => Response.json({ id: 'c-new' })
const threadGates: Record<string, Promise<unknown>> = {}
const threadFails = new Set<string>()
const threadUrls: string[] = []
const toasts: string[] = []
const scrolled: HTMLElement[] = []
const gate = (chat: string): (() => void) => { let open: () => void = () => {}; threadGates[chat] = new Promise<void>(done => { open = done }); return open }
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const loaders = (): number => doc.querySelectorAll('#messages .chat-loading').length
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
const message = (): HTMLTextAreaElement => byId('message') as HTMLTextAreaElement
const send = async (text: string): Promise<void> => { message().value = text; (byId('composer') as HTMLFormElement).requestSubmit(); await flush() }
const pendingRows = (): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>('#messages .msg.user.pending')]
const promptOf = (id: string): string | null | undefined => doc.querySelector(`#messages [data-turn="${id}"][data-part="prompt"] .user-message`)?.textContent
const addTurn = (chat: string, id: string, text: string): void => { chats[chat]!.thread.push(prompt(id, text)); chats[chat]!.jobs.push(job(id, chat, 'done')) }

let rawTop = 0
const VIEW = 500
const scrollHeight = (): number => Math.max(VIEW, Math.ceil((messages().textContent?.length ?? 0) / 200) * 400)
const bottom = (): number => scrollHeight() - VIEW
const scrollTop = (): number => Math.max(0, Math.min(rawTop, bottom()))
const readerScrolls = (top: number): void => { stage.dispatchEvent(new window.WheelEvent('wheel', { deltaY: top - scrollTop() })); rawTop = top; stage.dispatchEvent(new window.Event('scroll')) }

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDetailsElement: window.HTMLDetailsElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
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
  window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement): void { scrolled.push(this) }
  addEventListener('quiet:toast', (event) => toasts.push(String((event as CustomEvent).detail)))
  Object.assign(window, { setTimeout, clearTimeout })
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
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' && url.endsWith('/reply')) return await answerReply()
    if (init?.method === 'POST' && url === '/api/jobs') return await answerStart()
    if (url === '/api/bots') return Response.json(feed)
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    const chat = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && chat) return Response.json({ jobs: chats[chat]?.jobs ?? [] })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) {
      threadUrls.push(url)
      await threadGates[thread]
      if (threadFails.has(thread)) return Response.json({ error: 'the server is restarting' }, { status: 500 })
      const entry = chats[thread]
      if (entry === undefined) return Response.json({ error: 'not found' }, { status: 404 })
      if (entry.answer !== undefined) return Response.json(entry.answer(url))
      return Response.json({ messages: entry.thread, versions: {}, branchPoints: [], running: entry.running === true, live: entry.live ?? null })
    }
    const shot = /^\/api\/jobs\/c-shots\/images\/(\d)$/.exec(url)?.[1]
    if (shot) return Response.json({ error: 'image not found' }, { status: shot === '0' ? 404 : 503 })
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
  await sleep(450)
  readerScrolls(bottom())
  await stream(' The wind swept up the streets and rattled along the housetops. '.repeat(8))
  expect(scrollTop()).toBe(bottom())
})

test('a sent message shows at once, grey and pulsing, and a repaint keeps it while the reply is slow', async () => {
  await openChat('c-idle')
  const slow = deferred()
  answerReply = () => slow.promise
  await send('Ship it')
  expect(pendingRows().map(row => row.querySelector('.user-message')?.textContent)).toEqual(['Ship it'])
  expect(messages().lastElementChild).toBe(pendingRows()[0]!)
  dispatchEvent(new window.CustomEvent('quiet:bots', { detail: { ...feed, recent: ['shikidan'] } }))
  await flush()
  expect(pendingRows().map(row => row.querySelector('.user-message')?.textContent)).toEqual(['Ship it'])
  addTurn('c-idle', 'turn-2', 'Ship it')
  slow.resolve(Response.json({ ok: true, id: 'turn-2' }))
  await flush(20)
  expect(pendingRows()).toHaveLength(0)
  expect(promptOf('turn-2')).toBe('Ship it')
})

test('a failed send drops the pending row, shows the error and gives the text back', async () => {
  answerReply = async () => Response.json({ error: 'The server is busy' }, { status: 500 })
  await send('Try this')
  expect(pendingRows()).toHaveLength(0)
  expect(doc.querySelector('#messages .chat-error')?.textContent).toBe('The server is busy')
  expect(message().value).toBe('Try this')
})

test('a queued send drops the pending row once the queued row shows', async () => {
  message().value = ''
  chats['c-idle']!.queue = [{ id: 'q-1', text: 'After this one', queuedAt: 1 }]
  answerReply = async () => Response.json({ queued: true, item: { id: 'q-1', text: 'After this one', queuedAt: 1 } }, { status: 202 })
  await send('After this one')
  await flush()
  expect(pendingRows()).toHaveLength(0)
  expect([...doc.querySelectorAll('#queued .queued-row .user-message')].map(row => row.textContent)).toEqual(['After this one'])
})

test('a queued send keeps its pending row until a newer refresh paints the queued row, with no gap', async () => {
  await openChat('c-live')
  const slow = deferred()
  answerReply = () => slow.promise
  await send('Then summarise it')
  const openFirst = gate('c-live')
  chats['c-live']!.queue = [{ id: 'q-2', text: 'Then summarise it', queuedAt: 2 }]
  slow.resolve(Response.json({ queued: true, item: { id: 'q-2', text: 'Then summarise it', queuedAt: 2 } }, { status: 202 }))
  await flush()
  const openSecond = gate('c-live')
  sources.at(-1)!.onmessage!({ data: JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Chapter one.' }] } }) })
  await sleep(200)
  openFirst()
  await flush(20)
  expect(pendingRows().map(row => row.querySelector('.user-message')?.textContent)).toEqual(['Then summarise it'])
  expect(doc.querySelectorAll('#queued .queued-row')).toHaveLength(0)
  openSecond()
  await flush(20)
  expect(pendingRows()).toHaveLength(0)
  expect([...doc.querySelectorAll('#queued .queued-row .user-message')].map(row => row.textContent)).toEqual(['Then summarise it'])
  delete chats['c-live']!.queue
  delete threadGates['c-live']
})

test('a refresh that paints the sent turn or its queued row before the send answers never shows the message twice', async () => {
  for (const placed of ['turn', 'queue'] as const) {
    await openChat('c-live')
    const text = `Twin check ${placed}`
    const shown = (): number => [...doc.querySelectorAll('#messages .msg.user .user-message, #queued .queued-row .user-message')].filter(node => node.textContent === text).length
    const counts: number[] = []
    const watch = new window.MutationObserver(() => counts.push(shown()))
    watch.observe(doc.body, { childList: true, subtree: true })
    const slow = deferred()
    answerReply = () => slow.promise
    await send(text)
    if (placed === 'turn') addTurn('c-live', 'turn-twin', text)
    else chats['c-live']!.queue = [{ id: 'q-twin', text, queuedAt: 3 }]
    sources.at(-1)!.onmessage!({ data: JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'More.' }] } }) })
    await sleep(200)
    await flush(20)
    expect(shown()).toBe(1)
    slow.resolve(placed === 'turn' ? Response.json({ id: 'turn-twin' }) : Response.json({ queued: true, item: { id: 'q-twin', text, queuedAt: 3 } }, { status: 202 }))
    await flush(20)
    watch.disconnect()
    expect(shown()).toBe(1)
    expect(Math.max(...counts)).toBe(1)
    if (placed === 'turn') { chats['c-live']!.thread.pop(); chats['c-live']!.jobs.pop() } else delete chats['c-live']!.queue
  }
})

test('a message queued and drained into a turn before the send answers shows once, alone or drained with a report or an earlier message', async () => {
  const sent = 'Then summarise it'
  for (const drained of [sent, `${sent}\n\nAgent report: done`, `First one\n\n${sent}`]) {
    await openChat('c-idle')
    const shown = (): number => [...doc.querySelectorAll('#messages .msg.user .user-message')].filter(node => `\n\n${node.textContent}\n\n`.includes(`\n\n${sent}\n\n`)).length
    const counts: number[] = []
    const watch = new window.MutationObserver(() => counts.push(shown()))
    watch.observe(messages(), { childList: true, subtree: true })
    answerReply = async () => {
      addTurn('c-idle', 'turn-drained', drained)
      chats['c-idle']!.queue = []
      return Response.json({ queued: true, item: { id: 'q-drained', text: sent, queuedAt: 3 } }, { status: 202 })
    }
    await send(sent)
    await flush(30)
    watch.disconnect()
    expect(promptOf('turn-drained'), drained).toBe(drained)
    expect(pendingRows(), drained).toHaveLength(0)
    expect(Math.max(...counts), drained).toBe(1)
    chats['c-idle']!.thread.pop()
    chats['c-idle']!.jobs.pop()
    delete chats['c-idle']!.queue
  }
})

test('a message that repeats an earlier prompt keeps its pending row through a repaint, until its own answer', async () => {
  await openChat('c-live')
  const slow = deferred()
  answerReply = () => slow.promise
  await send('Write a long story')
  sources.at(-1)!.onmessage!({ data: JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'More.' }] } }) })
  await sleep(300)
  await flush(30)
  expect(pendingRows().map(row => row.querySelector('.user-message')?.textContent)).toEqual(['Write a long story'])
  slow.resolve(Response.json({ ok: true }))
  await flush(30)
  expect(pendingRows()).toHaveLength(0)
})

test('two messages drained into one turn both leave their pending rows', async () => {
  await openChat('c-live')
  const slow = [deferred(), deferred()]
  let posted = 0
  answerReply = () => slow[posted++]!.promise
  await send('Alpha')
  await send('Beta')
  expect(pendingRows()).toHaveLength(2)
  addTurn('c-live', 'turn-ab', 'Alpha\n\nBeta')
  sources.at(-1)!.onmessage!({ data: JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'More.' }] } }) })
  await sleep(300)
  await flush(30)
  expect(promptOf('turn-ab')).toBe('Alpha\n\nBeta')
  expect(pendingRows()).toHaveLength(0)
  for (const answer of slow) answer.resolve(Response.json({ ok: true }))
  await flush(30)
  chats['c-live']!.thread.pop()
  chats['c-live']!.jobs.pop()
})

test('a send refused because the bot is gone drops the pending row', async () => {
  await openChat('c-gone')
  answerReply = async () => Response.json({ error: 'This bot is no longer available' }, { status: 409 })
  await send('Still there?')
  expect(pendingRows()).toHaveLength(0)
  expect(byId('chat-notice').hidden).toBe(false)
})

test('a new chat shows its first message as pending until the chat starts', async () => {
  byId('new-chat').click()
  await flush()
  const slow = deferred()
  answerStart = () => slow.promise
  await send('Hello new chat')
  expect(pendingRows().map(row => row.querySelector('.user-message')?.textContent)).toEqual(['Hello new chat'])
  chats['c-new'] = { thread: [prompt('c-new', 'Hello new chat')], jobs: [job('c-new', 'c-new', 'running')], running: true }
  slow.resolve(Response.json({ id: 'c-new' }))
  await flush(20)
  expect(pendingRows()).toHaveLength(0)
  expect(promptOf('c-new')).toBe('Hello new chat')
})

test('a chat that takes more than 150ms to open shows that it is loading, then its turns', async () => {
  const open = gate('c-idle')
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-idle' }))
  await sleep(60)
  expect(loaders()).toBe(0)
  await sleep(150)
  expect(doc.querySelector('#messages .chat-loading')?.textContent).toBe('Loading chat…')
  open()
  await flush(20)
  expect(loaders()).toBe(0)
  expect(promptOf('c-idle')).toBe('Plan the release')
})

test('the loader survives a bots-feed repaint until the thread has loaded', async () => {
  const open = gate('c-idle')
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-idle' }))
  await sleep(200)
  expect(loaders()).toBe(1)
  dispatchEvent(new window.CustomEvent('quiet:bots', { detail: { ...feed, recent: ['shikidan', 'loader-repaint'] } }))
  await flush()
  expect(loaders()).toBe(1)
  open()
  await flush(20)
  expect(loaders()).toBe(0)
  expect(promptOf('c-idle')).toBe('Plan the release')
})

test('a chat that opens quickly never flashes the loader', async () => {
  let seen = 0
  const watch = new window.MutationObserver(() => { seen += loaders() })
  watch.observe(messages(), { childList: true })
  await openChat('c-gone')
  await sleep(220)
  watch.disconnect()
  expect(seen).toBe(0)
  expect(promptOf('c-gone')).toBe('Hi')
})

test('a chat that fails to open shows the error line, not the loader', async () => {
  const open = gate('c-idle')
  threadFails.add('c-idle')
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-idle' }))
  await sleep(200)
  expect(loaders()).toBe(1)
  open()
  await flush(20)
  threadFails.delete('c-idle')
  expect(loaders()).toBe(0)
  expect(doc.querySelector('#messages .chat-error')?.textContent).toBe('Could not reach the chat: the server is restarting. Retrying…')
})

test('switching chats mid-load shows neither the old chat nor a stuck loader', async () => {
  const open = gate('c-idle')
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-idle' }))
  await sleep(200)
  delete threadGates['c-gone']
  await openChat('c-gone')
  open()
  await sleep(200)
  expect(loaders()).toBe(0)
  expect(promptOf('c-gone')).toBe('Hi')
  expect(promptOf('c-idle')).toBeUndefined()
})

test('an html block in a finished reply shows as a sandboxed preview', async () => {
  await openChat('c-chart')
  const frame = liveReply().querySelector('.md iframe')
  expect(frame?.getAttribute('sandbox')).toBe('allow-scripts')
  expect((frame as HTMLIFrameElement).srcdoc).toContain('<h1>Sales</h1>')
})

test('a reply from a turn without web access, or from an old turn, waits for Run preview, then shows exactly one preview', async () => {
  for (const chat of ['c-chart-no-web', 'c-chart-old']) {
    await openChat(chat)
    expect(liveReply().querySelector('iframe'), chat).toBeNull()
    const run = liveReply().querySelector<HTMLButtonElement>('.code-head .preview-run')
    expect(run?.textContent, chat).toBe('Run preview')
    run!.click()
    expect(liveReply().querySelectorAll('.md iframe'), chat).toHaveLength(1)
    expect(liveReply().querySelector('.md iframe')!.getAttribute('sandbox')).toBe('allow-scripts')
    expect(liveReply().querySelector('.preview-run')).toBeNull()
  }
})

test('a new turn leaves an earlier preview in place, so its frame never reloads', async () => {
  await openChat('c-chart')
  const frame = doc.querySelector('#messages iframe')!
  const removed: Node[] = []
  const watch = new window.MutationObserver(records => { for (const record of records) removed.push(...record.removedNodes) })
  watch.observe(messages(), { childList: true })
  answerReply = async () => { addTurn('c-chart', 'turn-chart-2', 'Thanks'); return Response.json({ id: 'turn-chart-2' }) }
  await send('Thanks')
  await flush(30)
  watch.disconnect()
  expect(promptOf('turn-chart-2')).toBe('Thanks')
  expect(doc.querySelector('#messages iframe')).toBe(frame)
  expect(removed.filter(node => node.contains(frame))).toEqual([])
  chats['c-chart']!.thread.pop()
  chats['c-chart']!.jobs.pop()
})

test('an html block in a reply that is still streaming stays a code card', async () => {
  await openChat('c-chart-live')
  await stream('Here:\n\n```html\n<!doctype html><h1>Sales</h1>\n```')
  expect(liveReply().dataset.live).toBe('1')
  expect(liveReply().querySelector('.md .code-card pre')?.textContent).toContain('<h1>Sales</h1>')
  expect(liveReply().querySelector('iframe')).toBeNull()
})

test('an attached image the server no longer stores shows its name with No longer stored', async () => {
  await openChat('c-shots')
  for (const shot of doc.querySelectorAll('#messages .chat-shot')) shot.dispatchEvent(new window.Event('error'))
  await flush()
  expect([...doc.querySelectorAll('#messages .chat-attach figcaption')].map(caption => caption.textContent)).toEqual(['gone.png · No longer stored', 'busy.png · sent as image'])
})

test('an image in a message still being sent is never probed and shows only its file name', async () => {
  byId('new-chat').click()
  await flush()
  const slow = deferred()
  answerStart = () => slow.promise
  const asked: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = ((input: string, init?: RequestInit) => { asked.push(String(input)); return realFetch(input, init) }) as typeof fetch
  addEventListener('quiet:collect-attachments', event => {
    const { attachments } = (event as CustomEvent<Draft>).detail
    attachments.push({ path: '/var/cfg/drops/u-2/shot.png', kind: 'image' })
  }, { once: true })
  try {
    await send('See this')
    for (const shot of doc.querySelectorAll('#messages .msg.user.pending .chat-shot')) shot.dispatchEvent(new window.Event('error'))
    await flush()
    expect([...doc.querySelectorAll('#messages .msg.user.pending .chat-attach figcaption')].map(caption => caption.textContent)).toEqual(['shot.png · sent as image'])
    expect(asked.filter(url => url.includes('/images/'))).toEqual([])
  } finally {
    globalThis.fetch = realFetch
    answerStart = async () => Response.json({ id: 'c-new' })
    slow.resolve(Response.json({ error: 'stopped' }, { status: 500 }))
    await flush(20)
  }
})

test('Go to chat lands on the turn, on its branch, and scrolls to its reply', async () => {
  threadUrls.length = 0
  scrolled.length = 0
  dispatchEvent(new window.CustomEvent('quiet:open-turn', { detail: { chat: 'c-two', turn: 't1' } }))
  await flush(16)
  expect(threadUrls[0]).toBe('/api/jobs/c-two/thread?leaf=t1')
  expect(window.localStorage.getItem('skd.chat.leaf.c-two')).toBe('t1')
  expect(scrolled).toHaveLength(1)
  expect([scrolled[0]!.dataset.turn, scrolled[0]!.dataset.part]).toEqual(['t1', 'reply'])
})

test('a turn that is not in the chat scrolls nowhere and raises nothing', async () => {
  scrolled.length = 0
  dispatchEvent(new window.CustomEvent('quiet:open-turn', { detail: { chat: 'c-idle', turn: 'nope' } }))
  await flush(16)
  expect(scrolled).toHaveLength(0)
  expect(promptOf('c-idle')).toBe('Plan the release')
})

test('a chat opened on a turn that was deleted says so and shows Welcome', async () => {
  toasts.length = 0
  dispatchEvent(new window.CustomEvent('quiet:open-turn', { detail: { chat: 'c-deleted', turn: 't9' } }))
  await flush(16)
  expect(toasts).toEqual(['This chat was deleted.'])
  expect(byId('welcome').hidden).toBe(false)
})

test('a plain open still asks for no leaf and does not scroll to a reply', async () => {
  window.localStorage.removeItem('skd.chat.leaf.c-idle')
  threadUrls.length = 0
  scrolled.length = 0
  await openChat('c-idle')
  expect(threadUrls[0]).toBe('/api/jobs/c-idle/thread')
  expect(scrolled).toHaveLength(0)
})

const promptRows = (): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>('#messages [data-part="prompt"]')]

test('a long chat draws only its newest 20 turns at first', async () => {
  await openChat('c-long')
  expect(promptRows()).toHaveLength(20)
  expect(promptRows()[0]!.textContent).toContain('Question 11')
  expect(doc.querySelectorAll('#messages .chat-earlier')).toHaveLength(1)
  expect(messages().firstElementChild?.classList.contains('chat-earlier')).toBe(true)
})

test('a long chat repainted while it loads still draws only its newest 20 turns', async () => {
  const open = gate('c-long')
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-long' }))
  await flush()
  dispatchEvent(new window.CustomEvent('quiet:bots', { detail: { ...feed, recent: ['shikidan', 'long-chat-repaint'] } }))
  await flush()
  open()
  await flush(20)
  expect(promptRows()).toHaveLength(20)
  expect(promptRows()[0]!.dataset.turn).toBe('t11')
})

test('opening a long chat at an old turn draws back to it', async () => {
  scrolled.length = 0
  dispatchEvent(new window.CustomEvent('quiet:open-turn', { detail: { chat: 'c-long', turn: 't3' } }))
  await flush(16)
  expect(promptOf('t3')).toBe('Question 3')
  expect(promptRows()[0]!.dataset.turn).toBe('t3')
  expect(promptRows()[0]!.textContent).toContain('Question 3')
  expect(scrolled.map(node => [node.dataset.turn, node.dataset.part])).toEqual([['t3', 'reply']])
})

test('Full screen in a chat card carries the chat title', async () => {
  await openChat('c-chart')
  let detail: { chatTitle?: string } = {}
  addEventListener('quiet:page-full', (event) => { detail = (event as CustomEvent).detail }, { once: true })
  liveReply().querySelector<HTMLButtonElement>('.preview-full')!.click()
  expect(detail.chatTitle).toBe('c-chart')
})

test('a running reply ends with one live status line that carries the current step', async () => {
  await openChat('c-steps')
  const reply = liveReply()
  const body = reply.querySelector('.msg-body')!
  const line = body.querySelector<HTMLElement>('.activity-line')!
  expect([...body.children].indexOf(line)).toBeGreaterThan([...body.children].indexOf(body.querySelector('.md')!))
  expect(line.textContent).toMatch(/^Writing · [\dms ]+ · Running bun test$/)
  expect(reply.querySelector('.step-tick')).toBeNull()
  await sleep(1100)
  expect(line.querySelector('.activity-step')?.textContent).toBe(' · Running bun test')
})

test('a finished reply keeps its summary line at the top', async () => {
  await openChat('c-idle')
  const body = liveReply().querySelector('.msg-body')!
  expect(body.querySelector('.msg-meta + .activity-line')).not.toBeNull()
})

test('a message sent into the running reply says so and has no ×, and once read it shows as your message under the turn it went into', async () => {
  chats['c-idle']!.queue = [{ id: 'q-live', text: 'Also add tests', queuedAt: 1, live: true }, { id: 'q-wait', text: 'Then deploy', queuedAt: 2 }]
  await openChat('c-idle')
  const rows = [...doc.querySelectorAll<HTMLElement>('#queued .queued-row')]
  expect(rows.map(row => row.querySelector('.queued-meta small')?.textContent)).toEqual(['Sent · the bot stops and reads it now', 'Queued · sends when the reply finishes'])
  expect(rows.map(row => row.querySelector('.queued-x') !== null)).toEqual([false, true])
  chats['c-idle']!.queue = []
  chats['c-slip'] = { thread: [prompt('c-slip', 'Write the parser'), { role: 'assistant', kind: 'text', jobId: 'c-slip', text: 'Started.' }, { role: 'user', kind: 'slipped', jobId: 'c-slip', text: 'Also add tests' }, { role: 'assistant', kind: 'text', jobId: 'c-slip', text: 'Parser and tests done.' }], jobs: [job('c-slip', 'c-slip', 'done')] }
  await openChat('c-slip')
  const said = [...doc.querySelectorAll<HTMLElement>('#messages .msg.user')].map(row => [row.querySelector('.user-message')?.textContent, row.querySelector('.u-actions') !== null])
  expect(said).toEqual([['Write the parser', true], ['Also add tests', true]])
  const slipActions = [...doc.querySelectorAll<HTMLElement>('#messages .msg.user')][1]!.querySelectorAll<HTMLButtonElement>('.u-act')
  expect([...slipActions].map(button => button.title)).toEqual(['Edit message', 'Copy', 'Branch from this message'])
  slipActions[0]!.click()
  expect(doc.querySelector<HTMLTextAreaElement>('#message')!.value).toBe('Write the parser\n\nAlso add tests')
  const order = [...doc.querySelectorAll<HTMLElement>('#messages > [data-turn="c-slip"]')].map(row => row.querySelector('.user-message, .md')?.textContent?.trim())
  expect(order).toEqual(['Write the parser', 'Started.', 'Also add tests', 'Parser and tests done.'])
})

test('the × of a queued message sits beside its Queued line and removes only that message', async () => {
  chats['c-idle']!.queue = [{ id: 'q-1', text: 'First queued', queuedAt: 1 }, { id: 'q-2', text: 'Second queued', queuedAt: 2 }]
  await openChat('c-idle')
  const rows = [...doc.querySelectorAll<HTMLElement>('#queued .queued-row')]
  expect(rows.map(row => row.querySelector('.queued-meta .queued-x') !== null)).toEqual([true, true])
  const deleted: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = ((input: string, init?: RequestInit) => { if (init?.method === 'DELETE') deleted.push(String(input)); return realFetch(input, init) }) as typeof fetch
  try {
    rows[1]!.querySelector<HTMLButtonElement>('.queued-x')!.click()
    await flush()
    expect(deleted).toEqual(['/api/jobs/c-idle/queue/q-2'])
  } finally {
    globalThis.fetch = realFetch
    chats['c-idle']!.queue = []
  }
})

test('an open chat asks only for the turns after the finished ones it holds, and still draws them all', async () => {
  const said = (jobId: string, text: string) => ({ role: 'assistant', kind: 'text', jobId, text })
  chats['c-delta'] = {
    thread: [],
    jobs: [job('d1', 'c-delta', 'done'), job('d2', 'c-delta', 'running')],
    answer: url => url.includes('have=')
      ? { messages: [prompt('d2', 'Second'), said('d2', 'Two.')], turns: [{ id: 'd1', rev: 'r1', settled: true }, { id: 'd2', rev: 'r2b', settled: true }], from: 1, running: false, versions: {}, branchPoints: [] }
      : { messages: [prompt('d1', 'First'), said('d1', 'One.'), prompt('d2', 'Second')], turns: [{ id: 'd1', rev: 'r1', settled: true }, { id: 'd2', rev: 'r2', settled: false }], from: 0, running: true, versions: {}, branchPoints: [] },
  }
  threadUrls.length = 0
  await openChat('c-delta')
  expect(promptOf('d2')).toBe('Second')
  chats['c-delta']!.jobs = [job('d1', 'c-delta', 'done'), job('d2', 'c-delta', 'done')]
  await sleep(900)
  await flush()
  expect(threadUrls.slice(0, 2)).toEqual(['/api/jobs/c-delta/thread', '/api/jobs/c-delta/thread?have=1.r1'])
  expect([promptOf('d1'), promptOf('d2')]).toEqual(['First', 'Second'])
  expect(doc.querySelector('#messages [data-turn="d1"][data-part="reply"] .md')?.textContent).toContain('One.')
  expect(doc.querySelector('#messages [data-turn="d2"][data-part="reply"] .md')?.textContent).toContain('Two.')
})

test('a chat whose thread takes longer than the idle poll is asked for once, and its answer is drawn', async () => {
  chats['c-slow'] = { thread: [prompt('c-slow', 'Slow to load'), { role: 'assistant', kind: 'text', jobId: 'c-slow', text: 'Worth the wait.' }], jobs: [job('c-slow', 'c-slow', 'done')] }
  const open = gate('c-slow')
  threadUrls.length = 0
  await openChat('c-slow')
  await sleep(5300)
  expect(threadUrls.filter(url => url.startsWith('/api/jobs/c-slow/'))).toEqual(['/api/jobs/c-slow/thread'])
  open()
  await flush()
  delete threadGates['c-slow']
  expect(doc.querySelector('#messages [data-turn="c-slow"][data-part="reply"] .md')?.textContent).toContain('Worth the wait.')
}, 10_000)

test('going back to a chat after another asks only for the turns after the finished ones it held', async () => {
  chats['c-back'] = {
    thread: [],
    jobs: [job('b1', 'c-back', 'done')],
    answer: url => url.includes('have=')
      ? { messages: [], turns: [{ id: 'b1', rev: 'rb1', settled: true }], from: 1, running: false, versions: {}, branchPoints: [] }
      : { messages: [prompt('b1', 'Long ago'), { role: 'assistant', kind: 'text', jobId: 'b1', text: 'Kept.' }], turns: [{ id: 'b1', rev: 'rb1', settled: true }], from: 0, running: false, versions: {}, branchPoints: [] },
  }
  threadUrls.length = 0
  await openChat('c-back')
  await openChat('c-idle')
  await openChat('c-back')
  expect(threadUrls.filter(url => url.startsWith('/api/jobs/c-back/'))).toEqual(['/api/jobs/c-back/thread', '/api/jobs/c-back/thread?have=1.rb1'])
  expect(promptOf('b1')).toBe('Long ago')
  expect(doc.querySelector('#messages [data-turn="b1"][data-part="reply"] .md')?.textContent).toContain('Kept.')
})

test('an answer that starts past what the chat holds is fetched again in full', async () => {
  chats['c-refetch'] = {
    thread: [],
    jobs: [job('e1', 'c-refetch', 'running')],
    answer: url => url.includes('have=')
      ? { messages: [], turns: [{ id: 'e1', rev: 'r1', settled: true }], from: 5, running: false, versions: {}, branchPoints: [] }
      : { messages: [prompt('e1', 'Only')], turns: [{ id: 'e1', rev: 'r1', settled: true }], from: 0, running: true, versions: {}, branchPoints: [] },
  }
  threadUrls.length = 0
  await openChat('c-refetch')
  await sleep(900)
  await flush()
  expect(threadUrls.slice(0, 3)).toEqual(['/api/jobs/c-refetch/thread', '/api/jobs/c-refetch/thread?have=1.r1', '/api/jobs/c-refetch/thread'])
  expect(promptOf('e1')).toBe('Only')
})

const toolRow = (): HTMLDetailsElement => doc.querySelector<HTMLDetailsElement>('#messages .tool-row')!
const openToolRow = (): void => { toolRow().open = true; toolRow().dispatchEvent(new window.Event('toggle')) }

test('a closed tool row has no output until it opens', async () => {
  await openChat('c-tool-done')
  expect(toolRow().querySelector('.tool-detail')).toBeNull()
  openToolRow()
  expect(doc.querySelector('#messages .tool-row .tool-detail .term-out')?.textContent).toContain('hello')
})

test('an open tool row keeps its output across a refresh', async () => {
  const tool = chats['c-tool-done']!.thread[1] as { result: string }
  await openChat('c-tool-done')
  openToolRow()
  tool.result = 'hello again'
  try {
    await sleep(5100)
    await flush()
    expect(toolRow().open).toBe(true)
    expect(toolRow().querySelector('.term-out')?.textContent).toContain('hello')
  } finally {
    tool.result = 'hello'
  }
}, 10000)

test('a rebuilt reply gives a reopened tool row its inner scroll back and an open one its output at once', async () => {
  await openChat('c-tool-done')
  openToolRow()
  const out = toolRow().querySelector<HTMLElement>('.term-out')!
  out.scrollTop = 150
  out.dispatchEvent(new window.Event('scroll'))
  toolRow().open = false
  dispatchEvent(new window.CustomEvent('quiet:bots', { detail: { ...feed, bots: [{ ...feed.bots[0]!, name: 'Shiki renamed' }] } }))
  await flush()
  try {
    expect(toolRow().querySelector('.tool-detail')).toBeNull()
    toolRow().open = true
    await flush()
    expect(toolRow().querySelector<HTMLElement>('.term-out')!.scrollTop).toBe(150)
  } finally {
    dispatchEvent(new window.CustomEvent('quiet:bots', { detail: feed }))
  }
  expect(toolRow().open).toBe(true)
  expect(toolRow().querySelector('.term-out')?.textContent).toContain('hello')
  await flush()
})
