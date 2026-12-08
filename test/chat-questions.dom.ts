import { beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'
import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
type Fixture = { messages: Json[]; jobs: Json[]; running?: boolean; queue?: Json[]; branchPoints?: Json[]; group?: Json; askedBy?: Json; askedIn?: Json }
type Deferred = { promise: Promise<Response>; resolve: (response: Response) => void }

const feed = { bots: [{ id: 'shikidan', name: 'Shiki', description: '', kind: 'general', presetId: null, look: { kind: 'mochi', palette: 'lilac' }, engine: 'claude', model: null, projects: [], canAsk: [], instructions: '', tools: { read: true, edit: true, web: true }, power: 'full', usable: true, unavailable: null }], recent: [], lastBotId: 'shikidan', removed: [] }
const ASK = (choices = ['Yes', 'No'], question = 'Ship today?'): string => `Here is the plan.\n\n\`\`\`ask\n${JSON.stringify({ question, choices })}\n\`\`\``
const prompt = (jobId: string, text: string, extra: Json = {}): Json => ({ role: 'user', kind: 'prompt', jobId, ts: 1000, text, ...extra })
const said = (jobId: string, text: string): Json => ({ role: 'assistant', kind: 'text', jobId, text })
const job = (id: string, root: string, extra: Json = {}): Json => ({ id, threadRoot: root, purpose: 'chat', engine: 'claude', cwd: '/work', label: id, status: 'done', startedAt: 1000, endedAt: 2000, ...extra })
const groupHead = (speakers: Record<string, string>): Json => ({ id: 'g-1', name: 'Launch', removed: false, owner: null, bots: [{ id: 'shikidan', name: 'Shiki', look: { kind: 'mochi', palette: 'lilac' }, awake: true }], people: [], speakers, chats: 1 })
const question = (id: string, extra: Partial<Fixture> = {}): Fixture => ({ messages: [prompt(id, 'Plan it'), said(id, ASK())], jobs: [job(id, id)], ...extra })
const chats: Record<string, Fixture> = {}
const addTurn = (chat: string, id: string, text: string, reply = 'Noted.', extra: Json = {}): void => {
  chats[chat]!.messages.push(prompt(id, text), said(id, reply))
  chats[chat]!.jobs.push(job(id, chat, extra))
}

const deferred = (): Deferred => { let resolve: (response: Response) => void = () => {}; const promise = new Promise<Response>(done => { resolve = done }); return { promise, resolve } }
const posts: Array<{ url: string; body: Json }> = []
const deletes: string[] = []
let answerReply: (body: Json, chat: string) => Promise<Response> = async () => Response.json({ ok: true, id: 'turn-x' })
let answerDelete: (chat: string, item: string) => Promise<Response> = async () => Response.json({ ok: true })
let pollRun: (() => void) | null = null
const threadGates: Record<string, Promise<unknown>> = {}

const flush = async (times = 16): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const message = (): HTMLTextAreaElement => byId('message') as HTMLTextAreaElement
const type = (text: string): void => { message().value = text; message().dispatchEvent(new window.Event('input', { bubbles: true })) }
const send = async (text: string): Promise<void> => { type(text); (byId('composer') as HTMLFormElement).requestSubmit(); await flush() }
const openChat = async (id: string): Promise<void> => { dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: id })); await flush(24) }
const poll = async (): Promise<void> => { const run = pollRun; pollRun = null; run?.(); await flush(24) }
const card = (turn: string): HTMLElement | null => doc.querySelector<HTMLElement>(`#messages [data-turn="${turn}"][data-part="reply"] .question-card`)
const controls = (element: HTMLElement): Array<HTMLButtonElement | HTMLInputElement> => [...element.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')]
const isOpen = (element: HTMLElement | null): boolean => element !== null && controls(element).every(control => !control.disabled)
const isClosed = (element: HTMLElement | null): boolean => element !== null && controls(element).every(control => control.disabled)
const choice = (element: HTMLElement, text: string): HTMLButtonElement => [...element.querySelectorAll<HTMLButtonElement>('.question-choice')].find(button => button.textContent === text)!
const replyPosts = (chat: string): Json[] => posts.filter(entry => entry.url === `/api/jobs/${chat}/reply`).map(entry => entry.body)
const queued = (id: string, text: string): Json => ({ id, text, queuedAt: 1, by: null })

function threadOf(fixture: Fixture): Json {
  return {
    messages: fixture.messages, versions: {}, branchPoints: fixture.branchPoints ?? [], running: fixture.running === true, live: null, canReply: true,
    ...(fixture.group === undefined ? {} : { group: fixture.group }),
    ...(fixture.askedBy === undefined ? {} : { askedBy: fixture.askedBy, askedIn: fixture.askedIn }),
  }
}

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
    EventSource: class { onmessage = null; onerror = null; addEventListener(): void {} close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  window.HTMLElement.prototype.scrollTo = () => {}
  window.HTMLElement.prototype.scrollIntoView = () => {}
  const pollingTimeout = (run: () => void, ms?: number): number => {
    if (ms === 5000 || ms === 700) { pollRun = run; return 0 }
    return setTimeout(run, ms) as unknown as number
  }
  Object.assign(window, { setTimeout: pollingTimeout, clearTimeout })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const replyTo = /^\/api\/jobs\/([^/]+)\/reply$/.exec(url)?.[1]
    if (method === 'POST' && replyTo !== undefined) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Json
      posts.push({ url, body })
      return await answerReply(body, replyTo)
    }
    const removing = /^\/api\/jobs\/([^/]+)\/queue\/([^/]+)$/.exec(url)
    if (method === 'DELETE' && removing !== null) { deletes.push(removing[2]!); return await answerDelete(removing[1]!, removing[2]!) }
    if (method === 'POST' && url === '/api/jobs') return Response.json({ id: 'c-made' })
    if (url === '/api/bots') return Response.json(feed)
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    const listed = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && listed) return Response.json({ jobs: chats[listed]?.jobs ?? [] })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) await threadGates[thread]
    if (thread) return chats[thread] === undefined ? Response.json({ error: 'not found' }, { status: 404 }) : Response.json(threadOf(chats[thread]!))
    const queue = /^\/api\/jobs\/([^/]+)\/queue$/.exec(url)?.[1]
    if (queue) return Response.json({ items: chats[queue]?.queue ?? [] })
    return Response.json({ items: [], jobs: [], providers: [] })
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

describe('a question card in a chat', () => {
  test('the latest finished reply’s card is open, and a running thread closes it in place', async () => {
    chats['c-run'] = question('c-run')
    await openChat('c-run')
    const shown = card('c-run')
    expect(shown!.querySelector('.question-text')!.textContent).toBe('Ship today?')
    expect(isOpen(shown)).toBe(true)
    chats['c-run']!.running = true
    await poll()
    expect(card('c-run')).toBe(shown)
    expect(isClosed(shown)).toBe(true)
    chats['c-run']!.running = false
    await poll()
    expect(card('c-run')).toBe(shown)
    expect(isOpen(shown)).toBe(true)
  })

  test('a thread that opens running paints the card closed on its first paint', async () => {
    chats['c-busy'] = question('c-busy', { running: true })
    await openChat('c-busy')
    expect(isClosed(card('c-busy'))).toBe(true)
  })

  test('a queued message closes the card and its leaving the queue reopens the same card', async () => {
    chats['c-queue'] = question('c-queue')
    await openChat('c-queue')
    const shown = card('c-queue')
    chats['c-queue']!.queue = [queued('q-other', 'later')]
    await poll()
    expect(isClosed(shown)).toBe(true)
    chats['c-queue']!.queue = []
    await poll()
    expect(card('c-queue')).toBe(shown)
    expect(isOpen(shown)).toBe(true)
  })

  test('cancelling a typed queued message reopens the card', async () => {
    chats['c-cancel'] = question('c-cancel', { queue: [queued('q-typed', 'wait')] })
    await openChat('c-cancel')
    const shown = card('c-cancel')
    expect(isClosed(shown)).toBe(true)
    answerDelete = async () => { chats['c-cancel']!.queue = []; return Response.json({ ok: true }) }
    doc.querySelector<HTMLButtonElement>('#queued .queued-x')!.click()
    await flush(24)
    expect(isOpen(card('c-cancel'))).toBe(true)
    expect(card('c-cancel')).toBe(shown)
  })

  test('a typed send closes the card while its row is pending, and a failed send reopens it', async () => {
    chats['c-typed'] = question('c-typed')
    await openChat('c-typed')
    const shown = card('c-typed')
    const slow = deferred()
    answerReply = () => slow.promise
    await send('Let me think')
    expect(doc.querySelector('#messages .pending')).not.toBeNull()
    expect(isClosed(shown)).toBe(true)
    slow.resolve(Response.json({ error: 'boom' }, { status: 500 }))
    await flush(24)
    expect(doc.querySelector('#messages .pending')).toBeNull()
    expect(isOpen(card('c-typed'))).toBe(true)
    expect(card('c-typed')).toBe(shown)
    type('')
  })

  test('editing or branching in the composer closes the card until the banner is cancelled', async () => {
    chats['c-edit'] = question('c-edit')
    await openChat('c-edit')
    const shown = card('c-edit')
    doc.querySelector<HTMLButtonElement>('#messages [data-turn="c-edit"][data-part="prompt"] button[title="Edit message"]')!.click()
    expect(isClosed(shown)).toBe(true)
    byId('composer-banner-cancel').click()
    expect(isOpen(shown)).toBe(true)
    type('')
  })

  test('a chat this viewer only reads keeps the card closed', async () => {
    chats['c-read'] = question('c-read', { askedBy: { id: 'shikidan', name: 'Shiki' }, askedIn: { id: 'c-run', title: 'Elsewhere' } })
    await openChat('c-read')
    expect(isClosed(card('c-read'))).toBe(true)
  })

  test('a raw HTML element that looks like a card is never opened or closed by the chat', async () => {
    chats['c-raw'] = { messages: [prompt('c-raw', 'Show'), said('c-raw', `<fieldset class="question-card">raw</fieldset>\n\n${ASK()}`)], jobs: [job('c-raw', 'c-raw')] }
    await openChat('c-raw')
    const raw = doc.querySelector<HTMLFieldSetElement>('#messages fieldset.question-card')!
    expect(raw.disabled).toBe(false)
    chats['c-raw']!.running = true
    await poll()
    expect(raw.disabled).toBe(false)
    expect(isClosed(card('c-raw'))).toBe(true)
  })
})

describe('answering a question card', () => {
  test('a choice posts its text after the question’s turn with no from, and the card turns answered', async () => {
    chats['c-pick'] = question('c-pick')
    localStorage.setItem('skd.chat.leaf.c-pick', 'some-other-leaf')
    await openChat('c-pick')
    const shown = card('c-pick')!
    answerReply = async (body) => { addTurn('c-pick', 'c-pick-2', String(body.message)); return Response.json({ ok: true, id: 'c-pick-2' }) }
    choice(shown, 'Yes').click()
    await flush(24)
    expect(replyPosts('c-pick')).toEqual([{ message: 'Yes', parentTurnId: 'c-pick', permissionMode: expect.any(String) }])
    const answered = card('c-pick')!
    expect(answered).not.toBe(shown)
    expect(answered.classList.contains('answered')).toBe(true)
    expect(answered.querySelector('.question-choice.picked')!.textContent).toBe('Yes')
    expect(isClosed(answered)).toBe(true)
  })

  test('typed text in the card is sent as is and shows as Answered: after it lands', async () => {
    chats['c-other'] = question('c-other')
    await openChat('c-other')
    const shown = card('c-other')!
    answerReply = async (body) => { addTurn('c-other', 'c-other-2', String(body.message)); return Response.json({ ok: true, id: 'c-other-2' }) }
    shown.querySelector<HTMLInputElement>('.question-input')!.value = 'Next week'
    shown.querySelector<HTMLButtonElement>('.question-send')!.click()
    await flush(24)
    expect(replyPosts('c-other').at(-1)!.message).toBe('Next week')
    expect(card('c-other')!.querySelector('.question-answer')!.textContent).toBe('Answered: Next week')
  })

  test('a failed card send keeps the card open with an error and leaves the composer alone', async () => {
    chats['c-fail'] = question('c-fail')
    await openChat('c-fail')
    answerReply = async () => Response.json({ error: 'boom' }, { status: 500 })
    choice(card('c-fail')!, 'No').click()
    await flush(24)
    expect(card('c-fail')!.querySelector<HTMLElement>('.question-error')!.hidden).toBe(false)
    expect(isOpen(card('c-fail'))).toBe(true)
    expect(message().value).toBe('')
    expect(doc.querySelector('#messages .not-sent')).toBeNull()
    expect(doc.querySelector('#messages .chat-error')).toBeNull()
  })

  test('a card answer refused because the bot is gone never lands in the composer; a typed one still does', async () => {
    chats['c-gone'] = question('c-gone')
    await openChat('c-gone')
    answerReply = async () => Response.json({ error: 'This bot is no longer available' }, { status: 409 })
    choice(card('c-gone')!, 'Yes').click()
    await flush(24)
    expect(byId('chat-notice').hidden).toBe(false)
    expect(isClosed(card('c-gone'))).toBe(true)
    byId('chat-notice-new').click()
    await flush()
    expect(message().value).toBe('')
    chats['c-gone2'] = question('c-gone2')
    await openChat('c-gone2')
    await send('Typed then refused')
    byId('chat-notice-new').click()
    await flush()
    expect(message().value).toBe('Typed then refused')
    type('')
  })

  test('a send still in flight keeps the card closed across a chat switch, and a failure reopens it', async () => {
    chats['c-fly'] = question('c-fly')
    chats['c-elsewhere'] = question('c-elsewhere')
    await openChat('c-fly')
    const slow = deferred()
    answerReply = () => slow.promise
    choice(card('c-fly')!, 'Yes').click()
    await flush()
    await openChat('c-elsewhere')
    await openChat('c-fly')
    const back = card('c-fly')!
    expect(isClosed(back)).toBe(true)
    const yes = choice(back, 'Yes')
    yes.disabled = false
    yes.click()
    await flush()
    expect(replyPosts('c-fly')).toHaveLength(1)
    slow.resolve(Response.json({ error: 'boom' }, { status: 500 }))
    await flush(24)
    expect(isOpen(card('c-fly'))).toBe(true)
  })

  test('a send in flight that is then queued stays locked after a chat switch', async () => {
    chats['c-fly2'] = question('c-fly2')
    await openChat('c-fly2')
    const slow = deferred()
    answerReply = () => slow.promise
    choice(card('c-fly2')!, 'No').click()
    await flush()
    await openChat('c-elsewhere')
    await openChat('c-fly2')
    chats['c-fly2']!.queue = [queued('q-fly2', 'No')]
    slow.resolve(Response.json({ ok: true, item: { id: 'q-fly2' } }, { status: 202 }))
    await flush(24)
    await poll()
    chats['c-fly2']!.queue = []
    await poll()
    expect(doc.querySelector('#messages .pending')).toBeNull()
    expect(isClosed(card('c-fly2'))).toBe(true)
  })
})

describe('a queued card answer', () => {
  test('in a group the answer is queued, and cancelling it with this browser’s button reopens the same card', async () => {
    chats['c-grp'] = question('c-grp', { group: groupHead({ 'c-grp': 'shikidan' }) })
    await openChat('c-grp')
    const shown = card('c-grp')!
    answerReply = async (body) => { chats['c-grp']!.queue = [queued('q-grp', String(body.message))]; return Response.json({ ok: true, item: { id: 'q-grp' } }, { status: 202 }) }
    choice(shown, 'Yes').click()
    await flush(24)
    expect(isClosed(card('c-grp'))).toBe(true)
    expect(doc.querySelector('#queued .user-message')!.textContent).toBe('Yes')
    answerDelete = async () => { chats['c-grp']!.queue = []; return Response.json({ ok: true }) }
    doc.querySelector<HTMLButtonElement>('#queued .queued-x')!.click()
    await flush(24)
    expect(deletes.at(-1)).toBe('q-grp')
    expect(card('c-grp')).toBe(shown)
    expect(isOpen(shown)).toBe(true)
    choice(shown, 'No').click()
    await flush(24)
    expect(replyPosts('c-grp').map(body => body.message)).toEqual(['Yes', 'No'])
  })

  test('cancelling a queued answer before its POST returns reopens the card once the 202 arrives', async () => {
    chats['c-early'] = question('c-early')
    await openChat('c-early')
    const shown = card('c-early')!
    const slow = deferred()
    answerReply = () => { chats['c-early']!.queue = [queued('q-early', 'Yes')]; return slow.promise }
    choice(shown, 'Yes').click()
    await flush()
    await poll()
    answerDelete = async () => { chats['c-early']!.queue = []; return Response.json({ ok: true }) }
    doc.querySelector<HTMLButtonElement>('#queued .queued-x')!.click()
    await flush(24)
    slow.resolve(Response.json({ ok: true, item: { id: 'q-early' } }, { status: 202 }))
    await flush(24)
    await poll()
    expect(deletes.at(-1)).toBe('q-early')
    expect(isOpen(card('c-early'))).toBe(true)
  })

  test('a cancel that loses the race to dispatch (404) keeps the card locked', async () => {
    chats['c-race'] = question('c-race')
    await openChat('c-race')
    answerReply = async () => { chats['c-race']!.queue = [queued('q-race', 'Yes')]; return Response.json({ ok: true, item: { id: 'q-race' } }, { status: 202 }) }
    choice(card('c-race')!, 'Yes').click()
    await flush(24)
    answerDelete = async () => { chats['c-race']!.queue = []; return Response.json({ error: 'not queued' }, { status: 404 }) }
    doc.querySelector<HTMLButtonElement>('#queued .queued-x')!.click()
    await flush(24)
    expect(isClosed(card('c-race'))).toBe(true)
  })

  test('in the gap between leaving the queue and the reply turn the card stays locked, then shows answered', async () => {
    chats['c-gap'] = question('c-gap')
    await openChat('c-gap')
    answerReply = async () => { chats['c-gap']!.queue = [queued('q-gap', 'Yes')]; return Response.json({ ok: true, item: { id: 'q-gap' } }, { status: 202 }) }
    choice(card('c-gap')!, 'Yes').click()
    await flush(24)
    chats['c-gap']!.queue = []
    await poll()
    expect(isClosed(card('c-gap'))).toBe(true)
    addTurn('c-gap', 'c-gap-2', 'Yes')
    await poll()
    expect(card('c-gap')!.querySelector('.question-choice.picked')!.textContent).toBe('Yes')
  })

  test('switching branches and chats during the gap keeps the card locked', async () => {
    const main = [prompt('c-br', 'Start'), said('c-br', 'Ok.'), prompt('c-br-q', 'Plan it'), said('c-br-q', ASK())]
    chats['c-br'] = { messages: [...main], jobs: [job('c-br', 'c-br'), job('c-br-q', 'c-br'), job('c-br-alt', 'c-br', { branchFrom: 'c-br' })] }
    await openChat('c-br')
    answerReply = async () => { chats['c-br']!.queue = [queued('q-br', 'No')]; return Response.json({ ok: true, item: { id: 'q-br' } }, { status: 202 }) }
    choice(card('c-br-q')!, 'No').click()
    await flush(24)
    chats['c-br']!.queue = []
    chats['c-br']!.messages = [prompt('c-br', 'Start'), said('c-br', 'Ok.'), prompt('c-br-alt', 'Other way'), said('c-br-alt', 'Sure.')]
    await poll()
    expect(card('c-br-q')).toBeNull()
    chats['c-br']!.messages = [...main]
    await poll()
    expect(isClosed(card('c-br-q'))).toBe(true)
    await openChat('c-elsewhere')
    await openChat('c-br')
    expect(isClosed(card('c-br-q'))).toBe(true)
    addTurn('c-br', 'c-br-a', 'No')
    await poll()
    expect(card('c-br-q')!.querySelector('.question-choice.picked')!.textContent).toBe('No')
  })

  test('a question that is itself a branch’s first turn stays locked until a successor appears', async () => {
    chats['c-be'] = { messages: [prompt('c-be', 'Start'), said('c-be', 'Ok.'), prompt('c-be-q', 'Again'), said('c-be-q', ASK())], jobs: [job('c-be', 'c-be'), job('c-be-q', 'c-be', { branchFrom: 'c-be' })], branchPoints: [{ turnId: 'c-be-q', label: 'Again', mainLeaf: 'c-be' }] }
    await openChat('c-be')
    answerReply = async () => { chats['c-be']!.queue = [queued('q-be', 'Yes')]; return Response.json({ ok: true, item: { id: 'q-be' } }, { status: 202 }) }
    choice(card('c-be-q')!, 'Yes').click()
    await flush(24)
    chats['c-be']!.queue = []
    await poll()
    expect(doc.querySelector('#messages .pending')).toBeNull()
    expect(isClosed(card('c-be-q'))).toBe(true)
    addTurn('c-be', 'c-be-a', 'Yes')
    await poll()
    expect(card('c-be-q')!.classList.contains('answered')).toBe(true)
  })
})

describe('which card is open and what it shows', () => {
  test('a finished reply whose text changes but keeps its question still shows an open card', async () => {
    chats['c-patch'] = question('c-patch')
    await openChat('c-patch')
    chats['c-patch']!.messages[1] = said('c-patch', `Updated intro.\n\n${ASK()}`)
    await poll()
    expect(doc.querySelector('#messages [data-turn="c-patch"][data-part="reply"] .md')!.textContent).toContain('Updated intro.')
    expect(doc.querySelector('#messages [data-turn="c-patch"][data-part="reply"] .code-card')).toBeNull()
    expect(isOpen(card('c-patch'))).toBe(true)
  })

  test('a choice that changes to text of the same length shows the new text', async () => {
    chats['c-same'] = question('c-same')
    await openChat('c-same')
    chats['c-same']!.messages[1] = said('c-same', ASK(['Now', 'No']))
    await poll()
    expect([...card('c-same')!.querySelectorAll('.question-choice')].map(button => button.textContent)).toEqual(['Now', 'No'])
    expect(isOpen(card('c-same'))).toBe(true)
  })

  test('an agent turn after the question closes the card without answering it, and nothing can be sent from it', async () => {
    chats['c-agent'] = question('c-agent')
    await openChat('c-agent')
    const shown = card('c-agent')!
    addTurn('c-agent', 'c-agent-2', '[agent Build it · codex] done', 'Landed.', { source: 'agent' })
    await poll()
    expect(card('c-agent')).toBe(shown)
    expect(shown.classList.contains('answered')).toBe(false)
    expect(isClosed(shown)).toBe(true)
    const yes = choice(shown, 'Yes')
    yes.disabled = false
    yes.click()
    await flush()
    expect(replyPosts('c-agent')).toEqual([])
  })

  test('a group bot speaking next leaves the card unanswered; a member’s message answers it', async () => {
    chats['c-speak'] = { messages: [prompt('c-speak', 'Plan it'), said('c-speak', ASK()), said('c-speak-2', 'I agree.')], jobs: [job('c-speak', 'c-speak'), job('c-speak-2', 'c-speak')], group: groupHead({ 'c-speak': 'shikidan', 'c-speak-2': 'shikidan' }) }
    await openChat('c-speak')
    expect(card('c-speak')!.classList.contains('answered')).toBe(false)
    expect(isClosed(card('c-speak'))).toBe(true)
    chats['c-member'] = { ...question('c-member'), group: groupHead({ 'c-member': 'shikidan', 'c-member-2': 'shikidan' }) }
    chats['c-member']!.messages.push(prompt('c-member-2', 'No', { by: 'u-9' }), said('c-member-2', 'Ok.'))
    chats['c-member']!.jobs.push(job('c-member-2', 'c-member'))
    await openChat('c-member')
    expect(card('c-member')!.querySelector('.question-choice.picked')!.textContent).toBe('No')
  })

  test('an earlier question in a reply is shown answered and only the last one opens', async () => {
    chats['c-two'] = { messages: [prompt('c-two', 'Plan it'), said('c-two', `${ASK(['A'], 'First?')}\n\n${ASK(['B'], 'Second?')}`)], jobs: [job('c-two', 'c-two')] }
    await openChat('c-two')
    const cards = [...doc.querySelectorAll<HTMLElement>('#messages [data-turn="c-two"] .question-card')]
    expect(cards.map(entry => entry.querySelector('.question-text')!.textContent)).toEqual(['First?', 'Second?'])
    expect(isClosed(cards[0]!)).toBe(true)
    expect(isOpen(cards[1]!)).toBe(true)
  })

  test('a chat started from elsewhere closes the previous chat’s card before its first paint', async () => {
    chats['c-before'] = question('c-before')
    chats['c-made'] = question('c-made')
    await openChat('c-before')
    const shown = card('c-before')!
    let open: () => void = () => {}
    threadGates['c-made'] = new Promise<void>(done => { open = done })
    dispatchEvent(new window.CustomEvent('quiet:start-chat', { detail: { engine: 'claude', cwd: '/work', prompt: 'New topic' } }))
    await flush()
    expect(doc.body.dataset.chat).toBe('c-made')
    expect(isClosed(shown)).toBe(true)
    open()
    await flush(24)
    expect(replyPosts('c-made')).toEqual([])
  })
})
