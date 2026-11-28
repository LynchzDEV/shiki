import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

const bot = (id: string, name: string, kind: string, look: [string, string]) => ({
  id, name, description: '', kind, ownerId: 'owner', presetId: null, look: { kind: look[0], palette: look[1] }, engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [],
  tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: {}, power: 'talk', usable: true, unavailable: null,
})
const feed = {
  bots: [bot('shikidan', 'Shiki', 'general', ['mochi', 'lilac']), bot('grill', 'Biz grill', 'preset', ['kitsune', 'peach']), bot('super-dev', 'Super Dev', 'general', ['kumo', 'sky']), bot('moni', 'moni bot', 'preset', ['tama', 'mint'])],
  recent: [], lastBotId: 'grill', removed: [],
}
const root = (id: string, running = false) => ({ id, threadRoot: id, purpose: 'chat', engine: 'claude', cwd: '/work', label: id, status: running ? 'running' : 'done', startedAt: 1000, endedAt: running ? null : 2000, bot: 'grill' })
const roots: Record<string, Record<string, unknown>> = {}
const threads: Record<string, unknown[]> = {}
const asksOf: Record<string, unknown[]> = {}
const ask = (turn: string, askedIn: string, botId: string, status: string, permissions: unknown[] = []) => ({ thread: 't1', turn, askedIn, bot: botId, question: 'Can it import 40k rows?', status, permissions, cwd: '/work/eiz' })
const askTool = (jobId: string, result: string) => ({ role: 'assistant', kind: 'tool', jobId, title: 'mcp__shiki__ask_bot', detail: '', input: JSON.stringify({ bot: 'super-dev', question: 'q' }), result, resultIsError: false })
const chat = (id: string, asks: unknown[], running = false) => {
  roots[id] = root(id, running)
  threads[id] = [{ role: 'user', kind: 'prompt', jobId: id, ts: 1000, text: 'Can our import take 40k rows?' }, { role: 'assistant', kind: 'text', jobId: id, text: 'Let me check with Super Dev.' }, askTool(id, running ? '' : 'Mostly yes.')]
  asksOf[id] = asks
}
const permission = { requestId: 'req_1', toolName: 'WebSearch', title: 'Super Dev wants to search the web', description: 'To check the import limits', command: null, target: 'import limits', plan: null, suppressAlways: false, state: 'pending' }
chat('c-run', [ask('u2', 'c-run', 'super-dev', 'running')], true)
chat('c-moni', [ask('u3', 'c-moni', 'moni', 'done')])
chat('c-done', [ask('u4', 'c-done', 'super-dev', 'done')])
chat('c-fail', [ask('u6', 'c-fail', 'super-dev', 'failed')])
chat('c-gone', [ask('u7', 'c-gone', 'gone-bot', 'done')])
chat('c-perm', [ask('u2', 'c-perm', 'super-dev', 'running', [permission])], true)

const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const openChat = async (id: string): Promise<void> => { dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: id })); await flush(16) }
const card = (): HTMLElement => doc.querySelector<HTMLElement>('#messages .ask-card')!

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
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (method !== 'GET') {
      requests.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
      return Response.json({ ok: true })
    }
    if (url === '/api/bots') return Response.json(feed)
    if (url === '/api/providers') return Response.json({ providers: [{ id: 'claude', name: 'Claude', models: [], signedIn: true }] })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    const chatId = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && chatId) return Response.json({ jobs: roots[chatId] ? [roots[chatId]] : [] })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) return Response.json({ messages: threads[thread] ?? [], versions: {}, branchPoints: [], running: roots[thread]?.status === 'running', asks: asksOf[thread] ?? [] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

test('a running ask shows Asked Super Dev, General bot, Answering… and Stop', async () => {
  await openChat('c-run')
  const text = card().textContent ?? ''
  for (const part of ['Asked Super Dev', '· 1 message', 'General bot', 'Answering…']) expect(text).toContain(part)
  expect(card().getAttribute('style')).toContain('--tone: var(--tone-sky)')
  expect(card().querySelector('.ask-tile shiki-spirit')?.getAttribute('state')).toBe('talking')
  expect(card().querySelector('.ask-open .ask-chevron')).toBeNull()
  expect(doc.querySelectorAll('#messages .tool-row, #messages .blocked-card')).toHaveLength(0)
  card().querySelector<HTMLButtonElement>('.ask-stop')!.click()
  await flush()
  expect(requests.at(-1)).toMatchObject({ url: '/api/jobs/u2/kill', method: 'POST' })
})

test('the asking turn and the header name the bot being asked', () => {
  expect(doc.querySelector('#messages .activity-line')?.textContent).toBe('Waiting for Super Dev')
  expect(byId('chat-head-status').textContent).toBe('Asking Super Dev…')
  expect(byId('chat-head-status').dataset.tone).toBe('live')
})

test('the card sits after the turn\'s text', () => {
  const reply = card().closest('.msg')!
  const parts = [...reply.querySelectorAll('.md, .ask-card')].map(node => node.className.split(' ')[0])
  expect(parts).toEqual(['md', 'ask-card'])
})

test('an asked preset shows no kind pill', async () => {
  await openChat('c-moni')
  expect(card().textContent).toContain('Asked moni bot')
  expect(card().textContent).not.toContain('General bot')
})

test('a settled ask reads Asked Super Dev · 2 messages with no state line', async () => {
  await openChat('c-done')
  expect(card().querySelector('.ask-who')?.textContent).toBe('Asked Super Dev · 2 messages')
  expect(card().querySelector('.ask-state')).toBeNull()
  expect(card().querySelector('.ask-stop')).toBeNull()
  expect(card().querySelector('.ask-open .ask-chevron use')?.getAttribute('href')).toBe('#chevron-icon')
  expect(card().querySelector('.ask-tile shiki-spirit')?.getAttribute('state')).toBe('idle')
})

test("a failed ask reads Couldn't answer", async () => {
  await openChat('c-fail')
  expect(card().querySelector('.ask-state')?.textContent).toBe('Couldn’t answer')
  expect(card().querySelector<HTMLElement>('.ask-state')?.dataset.tone).toBe('failed')
})

test('an ask to a removed bot shows its id', async () => {
  await openChat('c-gone')
  expect(card().querySelector('.ask-who')?.textContent).toBe('Asked gone-bot · 2 messages')
  expect(card().getAttribute('style')).toContain('--tone: var(--tone-paper)')
  expect(card().textContent).not.toContain('General bot')
})

test('a pending permission in the asked bot shows its card under the ask card', async () => {
  await openChat('c-perm')
  const perm = card().querySelector<HTMLElement>('.chat-perm')!
  expect(perm.querySelector('.chat-perm-head strong')?.textContent).toBe('Super Dev wants to search the web')
  expect(perm.querySelector('.chat-cwd')?.textContent).toBe('eiz')
  expect(card().querySelector('.ask-state')?.textContent).toBe('Waiting for your OK')
  expect(byId('chat-head-status').textContent).toBe('Waiting for your OK')
  const allow = [...perm.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Allow once')!
  allow.click()
  await flush()
  expect(requests.find(request => request.url === '/api/jobs/u2/permission')).toMatchObject({ method: 'POST', body: { requestId: 'req_1', decision: 'allow_once' } })
})

test('clicking the card opens the bot-to-bot thread', async () => {
  await openChat('c-done')
  const opened: string[] = []
  addEventListener('quiet:open-chat', (event) => { opened.push(String((event as CustomEvent).detail)) }, { once: true })
  card().querySelector<HTMLButtonElement>('.ask-open')!.click()
  expect(opened).toEqual(['t1'])
})
