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
chat('c-cli', [{ ...ask('u8', 'c-cli', 'moni', 'done'), askedIn: null }])
chat('c-perm', [ask('u2', 'c-perm', 'super-dev', 'running', [permission])], true)
const extras: Record<string, Record<string, unknown>> = {}
roots['t1'] = { ...root('t1'), bot: 'super-dev', label: 'Asked Super Dev', askChat: 'c-done', askedBy: 'grill' }
roots['t1-2'] = { ...roots['t1'], id: 't1-2', startedAt: 3000, endedAt: 4000 }
threads['t1'] = [
  { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Can it import 40k rows?' },
  { role: 'assistant', kind: 'text', jobId: 't1', text: 'Mostly yes.' },
  { role: 'user', kind: 'prompt', jobId: 't1-2', ts: 3000, text: 'And 80k?' },
  { role: 'assistant', kind: 'text', jobId: 't1-2', text: 'Not in one go.' },
]
extras['t1'] = { askedBy: { id: 'grill', name: 'Biz grill' }, askedIn: { id: 'c-done', title: 'Q3 pitch' } }
feed.bots.push({ ...bot('churn', 'Churn analyst', 'preset', ['kumo', 'mint']), usable: false, unavailable: 'This bot is no longer available' } as never)
roots['c-churn'] = { ...root('c-churn'), bot: 'churn' }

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
    if (url.startsWith('/api/jobs?chat=') && chatId) return Response.json({ jobs: Object.values(roots).filter(job => job.threadRoot === chatId || job.id === chatId) })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) return Response.json({ messages: threads[thread] ?? [], versions: {}, branchPoints: [], running: roots[thread]?.status === 'running', asks: asksOf[thread] ?? [], ...extras[thread] })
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
  expect(card().querySelector('.ask-stop use')?.getAttribute('href')).toBe('#stop-outline-icon')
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

test('an ask made from the CLI shows under the newest turn', async () => {
  await openChat('c-cli')
  const cards = [...document.querySelectorAll('.ask-card')]
  expect(cards).toHaveLength(1)
  expect(cards[0]!.querySelector('.ask-who')?.textContent).toBe('Asked moni bot · 2 messages')
  expect(cards[0]!.querySelector('.ask-kind')).toBeNull()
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

test('a bot-to-bot thread shows each question from the asking bot', async () => {
  await openChat('t1')
  expect(doc.querySelectorAll('#messages .msg.user')).toHaveLength(0)
  const rows = [...doc.querySelectorAll<HTMLElement>('#messages .msg.assistant')]
  expect(rows.map(row => row.querySelector('.msg-meta strong')?.textContent)).toEqual(['Biz grill', 'Super Dev', 'Biz grill', 'Super Dev'])
  expect(rows[0]!.querySelector('.md')?.textContent?.trim()).toBe('Can it import 40k rows?')
  expect(rows[0]!.querySelector('.avatar shiki-spirit')?.getAttribute('kind')).toBe('kitsune')
  expect(rows[0]!.querySelector('.activity-line, .tool-card')).toBeNull()
})

test('the header shows the asked bot and who asked', () => {
  expect(byId('chat-head-name').textContent).toBe('Super Dev')
  expect(byId('chat-head-status').textContent).toBe('Asked by Biz grill in “Q3 pitch”')
  expect(byId('chat-head-status').dataset.tone).toBe('settled')
  expect(byId('chat-chats').hidden).toBe(true)
})

test("a bot-to-bot thread can't be written in", async () => {
  expect(byId('composer').hidden).toBe(true)
  expect(byId('chat-notice').hidden).toBe(false)
  expect(byId('chat-notice').querySelector('.chat-notice-text strong')?.textContent).toBe('Only Biz grill writes here')
  expect(byId('chat-notice').querySelector('.chat-notice-text > span')?.textContent).toBe('Biz grill asked Super Dev these questions in “Q3 pitch”.')
  const back = byId('chat-notice-new')
  expect(back.textContent).toBe('Back to chat')
  expect(back.querySelector('use')?.getAttribute('href')).toBe('#chevron-icon')
  const opened: string[] = []
  addEventListener('quiet:open-chat', (event) => { opened.push(String((event as CustomEvent).detail)) }, { once: true })
  back.click()
  await flush(16)
  expect(opened).toEqual(['c-done'])
  expect(byId('composer').hidden).toBe(false)
  expect(byId('chat-notice').hidden).toBe(true)
})

test('going back restores New chat on the notice button', async () => {
  await openChat('c-churn')
  const button = byId('chat-notice-new')
  expect(byId('chat-notice').hidden).toBe(false)
  expect(button.textContent).toBe('New chat')
  expect(button.querySelector('use')?.getAttribute('href')).toBe('#plus-icon')
  expect(byId('chat-notice').querySelector('.chat-notice-text strong')?.textContent).toBe('This bot is no longer available')
})

const permissionEntry = (requestId: string, state: string) => ({ role: 'assistant', kind: 'permission', jobId: 'p1', requestId, toolName: 'WebSearch', title: 'Grill wants to search the web', description: '', command: null, target: 'import limits', plan: null, suppressAlways: false, state })
const permissionChat = (id: string, states: string[]) => {
  roots[id] = root(id)
  threads[id] = [{ role: 'user', kind: 'prompt', jobId: id, ts: 1000, text: 'Search the web' }, ...states.map((state, index) => ({ ...permissionEntry(`req_${index}`, state), jobId: id })), { role: 'assistant', kind: 'text', jobId: id, text: 'Done.' }]
  asksOf[id] = []
}
permissionChat('c-allowed', ['allow_always', 'allow_always', 'allow_once'])
permissionChat('c-refused', ['deny', 'cancelled'])
permissionChat('c-waiting', ['pending'])
permissionChat('c-two-waiting', ['pending', 'pending'])
permissionChat('c-five-refused', ['deny', 'cancelled', 'deny', 'cancelled', 'deny'])

test('allowed permissions leave no boxes of their own', async () => {
  await openChat('c-allowed')
  expect(doc.querySelectorAll('#messages .chat-resolved')).toHaveLength(0)
})

test('refused and cancelled permissions keep one line each', async () => {
  await openChat('c-refused')
  const lines = [...doc.querySelectorAll('#messages .chat-resolved')].map(line => line.querySelector('small')?.textContent)
  expect(lines).toEqual(['denied', 'cancelled'])
})

test('a pending permission still shows its card', async () => {
  await openChat('c-waiting')
  expect(doc.querySelector('#messages .chat-perm')).not.toBeNull()
})

test('refused lines sit in one card as plain rows, not separate pills', async () => {
  await openChat('c-five-refused')
  const cards = doc.querySelectorAll('#messages .chat-steps')
  expect(cards).toHaveLength(1)
  expect([...cards[0]!.children].map(row => row.className)).toEqual(Array(5).fill('chat-step chat-resolved'))
})

test('two waiting permissions share one scroll stack, one waiting stays alone', async () => {
  await openChat('c-two-waiting')
  expect(doc.querySelectorAll('#messages .chat-perm-stack > .chat-perm')).toHaveLength(2)
  await openChat('c-waiting')
  expect(doc.querySelectorAll('#messages .chat-perm-stack')).toHaveLength(0)
  expect(doc.querySelectorAll('#messages .chat-perm')).toHaveLength(1)
})
