import { beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { MOBILE_QUERY } from '../client/shared'
import { ShellPage, type Viewer } from '../server/views/shell'

const VIEWERS: Record<string, Viewer> = {
  member: { teamMode: true, role: 'biz', user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' },
  lena: { teamMode: true, role: 'biz', user: { id: 'u-5', name: 'Lena Weber', email: 'lena@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' },
  outsider: { teamMode: true, role: 'admin', user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co' }, terminal: true, listen: '127.0.0.1:7777' },
}
const AS = process.env.GROUP_CHAT_AS ?? 'member'
const member = AS === 'member'
const lena = AS === 'lena'
let mobile = false
const outsider = AS === 'outsider'
const ME = VIEWERS[AS]!.user!.id
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(ShellPage({ workspaceDir: '/work', viewer: VIEWERS[AS]! }), { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const NOW = Date.now()
const MIN = 60_000
const look = (kind: string, palette: string) => ({ kind, palette })
const bot = (id: string, name: string, kind: string, palette: string): Json => ({ id, name, description: '', kind: 'preset', look: look(kind, palette), engine: 'claude', model: null, allowedModels: [], projects: [], presetId: null, roles: ['biz'], tools: { read: false, edit: false, web: false }, power: 'talk', usable: true, unavailable: null })
const BOTS = [bot('shikidan', 'Shiki', 'mochi', 'lilac'), { ...bot('m', 'Market research', 'kumo', 'sky'), canAsk: ['s', 'b', 'shikidan'], askable: ['s', 'shikidan'] }, bot('b', 'Biz grill bot', 'kitsune', 'peach'), bot('s', 'Super Dev', 'hoshi', 'lilac')]
const botView = (id: string, name: string, kind: string, palette: string, awake = true) => ({ id, name, look: look(kind, palette), awake })
const CAST = [botView('m', 'Market research', 'kumo', 'sky'), botView('b', 'Biz grill bot', 'kitsune', 'peach'), botView('s', 'Super Dev', 'hoshi', 'lilac', false)]
const GROUP_VIEW = { id: 'g-1', name: 'Q3 launch review', bots: ['m', 'b', 's'], lead: 'm', people: ['u-2', 'u-5'], role: 'biz', owner: 'u-2', createdAt: NOW - 60 * MIN, updatedAt: NOW - 60 * MIN, botViews: CAST, peopleNames: { 'u-2': 'Mai Tanaka', 'u-5': 'Lena Weber' }, chats: 1, canEdit: !lena, addable: member ? ['x'] : [] }
const group = (extra: Json = {}): Json => ({ id: 'g-1', name: 'Q3 launch review', removed: false, owner: 'u-2', bots: CAST, people: [{ id: 'u-2', name: 'Mai' }, { id: 'u-5', name: 'Lena' }], speakers: { c1: 'm', g2: 'b', g3: 'm' }, chats: 1, ...extra })
const HTML = '```html\n<p>hi</p>\n```'
const MESSAGES = [
  { role: 'user', kind: 'prompt', jobId: 'c1', ts: NOW - 5 * MIN, text: '@Market research how do competitors price onboarding?', by: 'u-2', web: false },
  { role: 'assistant', kind: 'text', jobId: 'c1', text: `Two of three charge for it.\n\n${HTML}`, strictPreview: true },
  { role: 'system', kind: 'skipped', jobId: 'g3', bots: ['s'] },
  { role: 'user', kind: 'prompt', jobId: 'g3', ts: NOW - 3 * MIN, text: 'grill that from a CFO’s side', by: 'u-5', web: false },
  { role: 'assistant', kind: 'text', jobId: 'g3', text: 'Done.', strictPreview: true },
  { role: 'assistant', kind: 'text', jobId: 'g2', text: 'If two rivals charge…', strictPreview: true, partial: true },
  { role: 'assistant', kind: 'permission', jobId: 'g2', requestId: 'p1', toolName: 'WebSearch', title: 'Search the web', description: 'To check rival prices.', command: null, target: 'onboarding pricing', plan: null, suppressAlways: true, state: 'pending' },
]
const JOBS = [
  { id: 'c1', threadRoot: 'c1', purpose: 'chat', bot: 'm', owner: 'u-2', status: 'done', startedAt: NOW - 5 * MIN, endedAt: NOW - 4 * MIN, engine: 'claude' },
  { id: 'g3', threadRoot: 'c1', purpose: 'chat', bot: 'm', owner: 'u-2', status: 'done', startedAt: NOW - 3 * MIN, endedAt: NOW - 2 * MIN, engine: 'claude' },
  { id: 'g2', threadRoot: 'c1', purpose: 'chat', bot: 'b', owner: 'u-2', status: 'running', startedAt: NOW - MIN, endedAt: null, engine: 'claude' },
]
const HISTORY = [
  { kind: 'chat', id: 'c1', title: 'how do competitors price', updatedAt: NOW - MIN, project: null, running: true, agents: [], bot: 'm', owner: 'u-2', group: { id: 'g-1', name: 'Q3 launch review', bots: ['m', 'b', 's'], people: ['u-2', 'u-5'], answering: 'b', last: null } },
  { kind: 'chat', id: 'c-solo', title: 'A one-bot chat', updatedAt: NOW - 30 * MIN, project: null, running: false, agents: [], bot: 'm', owner: 'u-2' },
  { kind: 'chat', id: 'c-biz', title: 'Nobody to ask', updatedAt: NOW - 40 * MIN, project: null, running: false, agents: [], bot: 'b', owner: 'u-2' },
]
const THREADS: Record<string, () => Json> = {
  c1: () => ({ rootId: 'c1', running: true, canReply: true, messages: MESSAGES, group: group() }),
  'c-del': () => ({ rootId: 'c-del', running: false, canReply: false, messages: MESSAGES.slice(0, 2), group: group({ name: 'Removed group', removed: true, bots: CAST.map(entry => ({ ...entry, awake: false })), speakers: { c1: 'm' } }) }),
  'c-ask': () => ({ rootId: 'c-ask', running: false, canReply: true, messages: [{ role: 'user', kind: 'prompt', jobId: 'c-ask', ts: NOW - 2 * MIN, text: '@Market research ask Super Dev', by: 'u-5', web: false }, { role: 'assistant', kind: 'text', jobId: 'c-ask', text: 'Asking Super Dev.', strictPreview: true }], asks: [{ thread: 'a1', turn: 'a1', askedIn: 'c-ask', bot: 's', question: 'Check the pricing page', status: 'running', permissions: [{ requestId: 'p2', toolName: 'WebSearch', title: 'Search the web', description: 'To read the page.', command: null, target: 'pricing', plan: null, suppressAlways: true, state: 'pending' }], cwd: '/tmp' }], group: group({ speakers: { 'c-ask': 'm' } }) }),
  'c-fail': () => ({ rootId: 'c-fail', running: false, canReply: true, messages: [{ role: 'user', kind: 'prompt', jobId: 'c-fail', ts: NOW - 2 * MIN, text: '@Market research go', by: 'u-2', web: false }, { role: 'assistant', kind: 'result', jobId: 'c-fail', text: 'The engine stopped.', isError: true, strictPreview: true }], group: group({ speakers: { 'c-fail': 'm' } }) }),
  'c-2': () => ({ rootId: 'c-2', running: true, canReply: true, messages: [{ role: 'user', kind: 'prompt', jobId: 'c-2', ts: NOW, text: 'hi', by: 'u-2', web: false }], group: group({ speakers: { 'c-2': 'm' } }) }),
}
const PAIR_JOBS = [
  { id: 'c-pair', threadRoot: 'c-pair', purpose: 'chat', bot: 'm', owner: 'u-2', status: 'running', startedAt: NOW - 2000, endedAt: null, engine: 'claude' },
  { id: 'p2', threadRoot: 'c-pair', purpose: 'chat', bot: 'b', owner: 'u-2', status: 'running', startedAt: NOW - 1999, endedAt: null, engine: 'claude' },
]
THREADS['c-pair'] = () => ({
  rootId: 'c-pair', running: true, canReply: true,
  messages: [
    { role: 'user', kind: 'prompt', jobId: 'c-pair', ts: NOW - 2000, text: '@everyone hello', by: 'u-2', web: false },
    { role: 'assistant', kind: 'text', jobId: 'c-pair', text: 'Hi from Market', strictPreview: true, partial: true },
    { role: 'assistant', kind: 'text', jobId: 'p2', text: 'Hi from Biz', strictPreview: true, partial: true },
  ],
  group: group({ speakers: { 'c-pair': 'm', p2: 'b' } }),
  live: { jobId: 'p2', offset: 7, partial: true },
  lives: [{ jobId: 'c-pair', offset: 5, partial: true }, { jobId: 'p2', offset: 7, partial: true }],
})
const requests: Array<{ method: string; url: string; body: unknown }> = []
let queueItems: Json[] = []
const toasts: string[] = []
let newChatReply: () => Response = () => Response.json({ chat: 'c-2' }, { status: 201 })
const flush = async (times = 16): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const reply = (turn: string): HTMLElement => doc.querySelector<HTMLElement>(`#messages [data-turn="${turn}"][data-part="reply"]`)!
const posted = (url: string): unknown[] => requests.filter(entry => entry.method === 'POST' && entry.url === url).map(entry => entry.body)
function typeMention(message: HTMLTextAreaElement, text: string): void {
  message.value = text
  message.setSelectionRange(text.length, text.length)
  message.dispatchEvent(new window.Event('input', { bubbles: true }))
}
async function openChat(id: string): Promise<void> {
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: id }))
  await flush(24)
}

beforeAll(async () => {
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.HTMLElement.prototype.scrollTo = () => {}
  const dialogProto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>
  dialogProto.showModal ??= function (this: HTMLDialogElement): void { this.open = true }
  dialogProto.close ??= function (this: HTMLDialogElement): void { this.open = false }
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, HTMLInputElement: window.HTMLInputElement, HTMLTemplateElement: window.HTMLTemplateElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent, File: window.File,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ get matches() { return mobile && query === MOBILE_QUERY }, media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; addEventListener(): void {} close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
    IntersectionObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
    MutationObserver: window.MutationObserver,
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    requests.push({ method, url, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) })
    if (url === '/api/history') return Response.json({ items: HISTORY })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: 'm' })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (/^\/api\/bots\/[^/]+\/ais$/.test(url)) return Response.json({ ais: [{ engine: 'claude', name: 'Claude', isDefault: true }, { engine: 'glm', name: 'GLM', isDefault: false }] })
    if (url === '/api/groups') return Response.json({ groups: outsider ? [{ ...GROUP_VIEW, canEdit: true, addable: [] }] : [GROUP_VIEW], peopleChoices: [] })
    if (url === '/api/users') return Response.json({ users: [{ id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin' }, { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz' }, { id: 'u-5', name: 'Lena Weber', email: 'lena@kumo.co', role: 'biz' }], removed: [] })
    if (method === 'POST' && url === '/api/groups/g-1/chats') return newChatReply()
    if (method === 'POST' && url.endsWith('/kill')) return Response.json({ ok: true })
    const thread = /^\/api\/jobs\/([^/?]+)\/thread/.exec(url)?.[1]
    if (thread !== undefined) return THREADS[thread] === undefined ? Response.json({ error: 'job not found' }, { status: 404 }) : Response.json(THREADS[thread]!())
    if (url.startsWith('/api/jobs?chat=c-pair')) return Response.json({ jobs: PAIR_JOBS })
    if (url.startsWith('/api/jobs?chat=')) return Response.json({ jobs: url.endsWith('c-2') ? [{ ...JOBS[0], id: 'c-2', threadRoot: 'c-2', status: 'running', endedAt: null }] : JOBS.map(job => url.endsWith('c-del') ? { ...job, threadRoot: 'c-del', id: job.id === 'c1' ? 'c-del' : job.id } : job) })
    if (url === '/api/jobs/c1/queue') return Response.json({ items: queueItems })
    if (url.startsWith('/api/jobs/')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push(String((event as CustomEvent).detail)))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush(24)
  await openChat('c1')
})

describe(`a group chat as ${AS}`, () => {
  test('the header names the group, counts the cast and puts the answering bot first in size', () => {
    const head = byId('chat-head')
    expect(head.hidden).toBe(false)
    expect(head.hasAttribute('data-group')).toBe(true)
    expect(byId('chat-head-name').textContent).toBe('Q3 launch review')
    expect(byId('chat-head-status').textContent).toBe(member ? 'Group · 3 bots · you and Lena' : lena ? 'Group · 3 bots · you and Mai' : 'Group · 3 bots · Mai and Lena')
    expect(byId('chat-head-tile').childElementCount).toBe(0)
    const boxes = [...head.querySelectorAll<HTMLElement>('.cast-bot')]
    expect(boxes.map(box => [box.dataset.bot, box.title])).toEqual([['m', 'Answered 2 min ago'], ['b', 'Writing an answer'], ['s', 'Not available']])
    expect(head.querySelector<HTMLElement>('.cast-bot[data-bot="b"] .cast-box')!.style.width).toBe('56px')
    expect(byId('chat-chats').getAttribute('aria-label')).toBe('1 chat')
  })

  test.if(member)('Add bot shows for the owner when a bot can be added, and asks for the picker', () => {
    const asked: unknown[] = []
    addEventListener('quiet:group-add-bot', (event) => asked.push((event as CustomEvent).detail))
    doc.querySelector<HTMLElement>('#chat-head .cast-add')!.click()
    expect(asked).toEqual(['g-1'])
  })

  test.if(!member)('people who can’t add a bot see no Add bot', () => {
    expect(doc.querySelector('#chat-head .cast-add')).toBeNull()
  })

  test('a group turn uses its speaker’s look and name', () => {
    const spirit = (turn: string): Element => reply(turn).querySelector('.avatar shiki-spirit')!
    expect([spirit('g2').getAttribute('kind'), spirit('g2').getAttribute('palette'), spirit('g2').getAttribute('state')]).toEqual(['kitsune', 'peach', 'talking'])
    expect(reply('g2').querySelector('.msg-meta strong')!.textContent).toBe('Biz grill bot')
    expect(reply('c1').querySelector('.msg-meta strong')!.textContent).toBe('Market research')
    expect(spirit('g3').getAttribute('state')).toBe('happy')
  })

  test('a later speaker’s turn has no prompt row', () => {
    expect(doc.querySelector('#messages [data-turn="g2"][data-part="prompt"]')).toBeNull()
    expect(doc.querySelectorAll('#messages .msg.user')).toHaveLength(2)
  })

  test('a skipped message shows its line between the message and the answer', () => {
    const line = doc.querySelector<HTMLElement>('#messages .chat-skipped')!
    expect(line.textContent).toBe('Super Dev isn’t available, so it was skipped.')
    const skips = line.closest<HTMLElement>('[data-part]')!
    expect(skips.previousElementSibling).toBe(doc.querySelector('#messages [data-turn="g3"][data-part="prompt"]'))
    expect(skips.nextElementSibling).toBe(reply('g3'))
  })

  test('others’ messages carry the sender’s first name', () => {
    const senders = [...doc.querySelectorAll<HTMLElement>('#messages .msg.user')].map(row => row.querySelector('.chat-sender')?.textContent ?? null)
    expect(senders).toEqual(member ? [null, 'Lena'] : lena ? ['Mai', null] : ['Mai', 'Lena'])
  })

  test('only the asker answers a permission card; everyone else waits for them', () => {
    const card = reply('g2').querySelector<HTMLElement>('.chat-perm')!
    const buttons = [...card.querySelectorAll<HTMLElement>('.chat-perm-actions button')].map(button => button.textContent)
    expect(buttons).toEqual(lena ? ['Deny', 'Allow once'] : [])
    expect(card.querySelector('.chat-perm-note')!.textContent).toBe(lena ? 'Nothing runs until you choose' : 'Waiting for Lena')
  })

  test('only the asker answers a permission inside a bot’s ask card', async () => {
    await openChat('c-ask')
    const card = doc.querySelector<HTMLElement>('#messages .chat-perm')!
    expect([...card.querySelectorAll<HTMLElement>('.chat-perm-actions button')].map(button => button.textContent)).toEqual(lena ? ['Deny', 'Allow once'] : [])
    expect(card.querySelector('.chat-perm-note')!.textContent).toBe(lena ? 'Nothing runs until you choose' : 'Waiting for Lena')
    await openChat('c1')
  })

  test('the chats menu offers Rename to people who write and Delete chat to those the server allows', async () => {
    byId('chat-chats').click()
    doc.querySelector<HTMLElement>('.chats-menu .chats-item .chats-more')!.click()
    expect(doc.querySelector('.chats-menu .chats-item')?.getAttribute('aria-current')).toBe('true')
    const rows = [...doc.querySelectorAll<HTMLElement>('.row-menu .row')].map(row => row.textContent!.trim())
    expect(rows).toEqual(member ? ['Rename', 'Export as Markdown', 'Delete chat'] : lena ? ['Rename', 'Export as Markdown'] : ['Export as Markdown', 'Delete chat'])
    doc.body.click()
    byId('chat-chats').click()
  })

  test('the phone header menu offers Delete chat only to those the server allows', () => {
    dispatchEvent(new window.CustomEvent('quiet:screen', { detail: 'conversation' }))
    doc.querySelector<HTMLElement>('[data-screen-actions]')!.click()
    const rows = [...doc.querySelectorAll<HTMLElement>('.row-menu .row')].map(row => row.textContent!.trim())
    expect(rows).toEqual(lena ? ['Export as Markdown'] : ['Export as Markdown', 'Delete chat'])
    doc.body.click()
  })

  test('on the mobile layout the header menu also offers the group’s chats first, then Rename to those who write', () => {
    dispatchEvent(new window.CustomEvent('quiet:screen', { detail: 'conversation' }))
    mobile = true
    try {
      doc.querySelector<HTMLElement>('[data-screen-actions]')!.click()
      const rows = [...doc.querySelectorAll<HTMLElement>('.row-menu .row')].map(row => row.textContent!.trim())
      expect(rows[0]).toStartWith('Chats with Q3 launch review')
      expect(rows.slice(1)).toEqual([...(member || lena ? ['Rename'] : []), 'Export as Markdown', ...(lena ? [] : ['Delete chat'])])
      doc.body.click()
      expect(doc.querySelector('dialog.touch-sheet')).toBeNull()
    } finally {
      mobile = false
    }
  })

  test('the X on a queued message shows only on your own, and others’ carry their name', async () => {
    queueItems = [{ id: 'q-mai', text: 'from mai', queuedAt: NOW, by: 'u-2' }, { id: 'q-lena', text: 'from lena', queuedAt: NOW, by: 'u-5' }]
    await openChat('c1')
    const rows = [...byId('queued').querySelectorAll<HTMLElement>('.queued-row')]
    expect(rows.map(row => [row.querySelector('.user-message')!.textContent, row.querySelector('.queued-x') !== null, row.querySelector('.queued-column > .chat-sender:first-child')?.textContent ?? null]))
      .toEqual([['from mai', ME === 'u-2', ME === 'u-2' ? null : 'Mai'], ['from lena', ME === 'u-5', ME === 'u-5' ? null : 'Lena']])
    queueItems = []
    await openChat('c1')
  })

  test('a failed group turn shows its error with no Retry, and its bot isn’t marked as answered', async () => {
    await openChat('c-fail')
    expect(reply('c-fail').textContent).toContain('The engine stopped.')
    expect(doc.querySelector('#messages .retry-button')).toBeNull()
    expect(doc.querySelector<HTMLElement>('#chat-head .cast-bot[data-bot="m"]')!.title).toBe('Idle')
    await openChat('c1')
  })

  test('edit, regenerate and branch controls are hidden in group chats', () => {
    expect(doc.querySelector('#messages [aria-label="Edit message"]')).toBeNull()
    expect(doc.querySelector('#messages [aria-label="Branch from this message"]')).toBeNull()
    expect(doc.querySelectorAll('#messages [aria-label="Copy"]')).toHaveLength(2)
  })

  test('@ lists everyone and the group’s bots, and Tab fills in the whole name', async () => {
    const message = byId<HTMLTextAreaElement>('message')
    const menu = doc.querySelector<HTMLElement>('.mention-menu')!
    const names = (): string[] => [...menu.querySelectorAll('.row .mention-name')].map(name => name.textContent!)
    typeMention(message, '@')
    await flush()
    expect(menu.hidden).toBe(false)
    expect(names()).toEqual(['everyone', 'Market research', 'Biz grill bot', 'Super Dev'])
    expect(menu.querySelectorAll('.row .mention-face shiki-spirit')).toHaveLength(3)
    typeMention(message, 'hi @gr')
    await flush()
    expect(names()).toEqual(['Biz grill bot'])
    message.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(message.value).toBe('hi @Biz grill bot ')
    expect(menu.hidden).toBe(true)
    typeMention(message, '@ev')
    await flush()
    message.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(message.value).toBe('@everyone ')
    message.value = ''
  })

  test('a late file lookup never reopens the @ menu once the name is filled in', async () => {
    const message = byId<HTMLTextAreaElement>('message')
    const menu = doc.querySelector<HTMLElement>('.mention-menu')!
    typeMention(message, '@ev')
    message.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    typeMention(message, '@everyone hi')
    await new Promise(resolve => setTimeout(resolve, 200))
    await flush()
    expect(menu.hidden).toBe(true)
    typeMention(message, '')
  })

  test('a group turn’s html block is strict and opens on the page', () => {
    const frame = reply('c1').querySelector('iframe')!
    expect(frame.srcdoc).toContain("default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:")
    expect(reply('c1').querySelector('.code-toggle')!.getAttribute('aria-pressed')).toBe('false')
    expect(reply('c1').querySelector<HTMLElement>('.html-frame')!.hidden).toBe(false)
  })

  test('the composer chip is locked with the group name and the answering bot', () => {
    const chip = byId('bot-chip')
    expect(chip.dataset.kind).toBe('locked')
    expect(chip.querySelector('.bot-chip-name')!.textContent).toBe('Q3 launch review')
    expect(chip.querySelector('shiki-spirit')!.getAttribute('kind')).toBe('kitsune')
  })

  test('the AI picker is hidden in a group chat', () => {
    expect(byId('chat-head').hasAttribute('data-group')).toBe(true)
    expect(byId('chat-ai').hidden).toBe(true)
  })

  test('the history button lists this group’s chats only', () => {
    byId('chat-chats').click()
    expect([...doc.querySelectorAll<HTMLElement>('.chats-menu .chats-item')].map(item => item.dataset.id)).toEqual(['c1'])
    byId('chat-chats').click()
  })

  test.if(member)('the composer takes no files in a group chat', () => {
    expect(doc.body.dataset.chatGroup).toBe('g-1')
    const before = requests.length
    const paste = new window.Event('paste', { cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new window.File(['x'], 'shot.png', { type: 'image/png' })] } })
    byId('message').dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(true)
    expect(toasts.at(-1)).toBe('Group chats can’t take images yet.')
    expect(doc.querySelector('#attach-tray .attach-chip')).toBeNull()
    expect(requests.slice(before)).toEqual([])
  })

  test.if(member)('Stop uses the same control as one-bot chats', async () => {
    const send = doc.querySelector<HTMLButtonElement>('#composer .send')!
    expect(send.dataset.mode).toBe('stop')
    send.click()
    await flush()
    expect(posted('/api/jobs/g2/kill')).toHaveLength(1)
  })

  test.if(member)('a member writes in the composer', () => {
    expect(byId('composer').hidden).toBe(false)
    expect(byId('chat-notice').hidden).toBe(true)
    expect(byId('chat-ended').hidden).toBe(true)
  })

  test.if(outsider)('an admin outside the group reads it without a composer', () => {
    expect(byId('composer').hidden).toBe(true)
    expect(byId('chat-notice').hidden).toBe(false)
    expect(byId('chat-notice').querySelector('.chat-notice-text > strong')!.textContent).toBe('Q3 launch review')
    expect(byId('chat-notice').querySelector('.chat-notice-text > span')!.textContent).toBe('Only people in this group can write here.')
    expect(byId('chat-notice-new').hidden).toBe(true)
  })

  test('a deleted group’s chat is read-only with one muted line', async () => {
    await openChat('c-del')
    expect(byId('composer').hidden).toBe(true)
    expect(byId('chat-notice').hidden).toBe(true)
    expect([byId('chat-ended').hidden, byId('chat-ended').textContent]).toEqual([false, 'This group was deleted.'])
    expect(doc.querySelector('#chat-head .cast-add')).toBeNull()
    expect(byId('chat-head-status').textContent).toBe(member ? 'Group · 3 bots · you and Lena' : lena ? 'Group · 3 bots · you and Mai' : 'Group · 3 bots · Mai and Lena')
    byId('chat-chats').click()
    doc.querySelector<HTMLElement>('.chats-menu .chats-item .chats-more')!.click()
    expect([...doc.querySelectorAll<HTMLElement>('.row-menu .row')].map(row => row.textContent!.trim())).toEqual(['Open beside', 'Export as Markdown'])
    doc.body.click()
    byId('chat-chats').click()
    doc.querySelector<HTMLElement>('[data-screen-actions]')!.click()
    expect([...doc.querySelectorAll<HTMLElement>('.row-menu .row')].map(row => row.textContent!.trim())).toEqual(['Export as Markdown'])
    doc.body.click()
  })

  test('a link to a group that isn’t there goes back to a new chat and says so', async () => {
    dispatchEvent(new window.CustomEvent('quiet:open-group', { detail: 'g-gone' }))
    await flush(24)
    expect(window.location.search).toBe('')
    expect(toasts.at(-1)).toBe('That group isn’t available.')
    expect(doc.body.dataset.chatGroup).toBeUndefined()
    expect(byId('composer').hidden).toBe(false)
  })

  test('bots answering at once share one live stream, each reply growing from its own events', async () => {
    const opened: Array<{ url: string; listeners: Map<string, (event: { data: string }) => void> }> = []
    const stub = (globalThis as { EventSource: unknown }).EventSource
    ;(globalThis as { EventSource: unknown }).EventSource = class {
      onmessage = null
      onerror = null
      listeners = new Map<string, (event: { data: string }) => void>()
      constructor(url: string) { opened.push({ url, listeners: this.listeners }) }
      addEventListener(name: string, listener: (event: { data: string }) => void): void { this.listeners.set(name, listener) }
      close(): void {}
    }
    try {
      await openChat('c-pair')
    } finally {
      ;(globalThis as { EventSource: unknown }).EventSource = stub
    }
    const source = opened.at(-1)!
    expect(source.url).toBe('/api/jobs/c-pair/live?turns=c-pair:5,p2:7')
    expect([...source.listeners.keys()]).toEqual(['c-pair', 'p2'])
    expect([reply('c-pair').dataset.live, reply('p2').dataset.live]).toEqual(['1', '1'])
    source.listeners.get('p2')!({ data: JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' and more' } } }) })
    await flush()
    expect(reply('p2').querySelector('.md')!.textContent).toContain('Hi from Biz and more')
    expect(reply('c-pair').querySelector('.md')!.textContent).not.toContain('and more')
    const writing = [...doc.querySelectorAll<HTMLElement>('#chat-head .cast-bot')].filter(bot => bot.title === 'Writing an answer').map(bot => bot.dataset.bot)
    expect(writing).toEqual(['m', 'b'])
  })

  test('a server without the shared stream still streams its newest reply the old way', async () => {
    const opened: string[] = []
    const stub = (globalThis as { EventSource: unknown }).EventSource
    ;(globalThis as { EventSource: unknown }).EventSource = class { onmessage = null; onerror = null; constructor(url: string) { opened.push(url) } addEventListener(): void {} close(): void {} }
    const pair = THREADS['c-pair']!
    THREADS['c-pair'] = () => { const { lives: _lives, ...older } = pair(); return older }
    try {
      await openChat('c-pair')
    } finally {
      ;(globalThis as { EventSource: unknown }).EventSource = stub
      THREADS['c-pair'] = pair
    }
    expect(opened.at(-1)).toBe('/api/jobs/p2/stream?offset=7')
    expect(reply('p2').dataset.live).toBe('1')
  })

  test('the chat checks again soon while bots are still joining a round or still stopping', async () => {
    const polls: number[] = []
    const realTimeout = window.setTimeout
    const realNow = Date.now
    let clock = realNow()
    Date.now = () => clock
    window.setTimeout = ((run: TimerHandler, delay?: number, ...rest: unknown[]) => { if (String(run).includes('refresh()')) polls.push(delay ?? 0); return realTimeout(run, delay, ...rest) }) as typeof window.setTimeout
    const nextPoll = async (): Promise<number | undefined> => { polls.length = 0; await openChat('c-pair'); return polls.filter(delay => delay >= 700).at(-1) }
    const pair = THREADS['c-pair']!
    try {
      await nextPoll()
      clock += 2500
      expect(await nextPoll()).toBe(5000)
      PAIR_JOBS.push({ ...PAIR_JOBS[1]!, id: 'p3', bot: 's', startedAt: NOW - 1998 })
      THREADS['c-pair'] = () => ({ ...pair(), lives: [...pair().lives, { jobId: 'p3', offset: 0, partial: false }], group: group({ speakers: { 'c-pair': 'm', p2: 'b', p3: 's' } }) })
      expect(await nextPoll()).toBe(700)
      expect(await nextPoll()).toBe(700)
      clock += 2500
      expect(await nextPoll()).toBe(5000)
      for (const job of PAIR_JOBS) Object.assign(job, { stoppedAt: clock })
      expect(await nextPoll()).toBe(700)
    } finally {
      window.setTimeout = realTimeout
      Date.now = realNow
      for (const job of PAIR_JOBS) delete (job as { stoppedAt?: number }).stoppedAt
      PAIR_JOBS.pop()
      THREADS['c-pair'] = pair
    }
  })

  test('a one-bot chat after a group chat clears the group header', async () => {
    THREADS['c-solo'] = () => ({ rootId: 'c-solo', running: false, canReply: true, messages: [{ role: 'user', kind: 'prompt', jobId: 'c-solo', ts: NOW, text: 'solo', web: false }] })
    await openChat('c-solo')
    expect(byId('chat-head').hasAttribute('data-group')).toBe(false)
    expect(byId('chat-head-name').textContent).toBe('Market research')
    expect(byId('chat-cast').hidden).toBe(true)
    expect(byId('chat-ended').hidden).toBe(true)
    expect(doc.body.dataset.chatGroup).toBeUndefined()
    expect(byId('bot-chip').querySelector('.bot-chip-name')!.textContent).toBe('Market research')
  })

  test('@ in a one-bot chat lists only the bots its bot may ask now, with no everyone, and Tab fills one in', async () => {
    await openChat('c-solo')
    const message = byId<HTMLTextAreaElement>('message')
    const menu = doc.querySelector<HTMLElement>('.mention-menu')!
    typeMention(message, '@')
    await flush()
    expect(menu.hidden).toBe(false)
    expect(menu.querySelector('.group-label span')!.textContent).toBe('Market research can ask')
    expect([...menu.querySelectorAll('.row .mention-name')].map(name => name.textContent)).toEqual(['Shiki', 'Super Dev'])
    expect(menu.querySelectorAll('.row .mention-face shiki-spirit')).toHaveLength(2)
    typeMention(message, 'ask @su')
    await flush()
    message.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(message.value).toBe('ask @Super Dev ')
    expect(menu.hidden).toBe(true)
    typeMention(message, '')
  })

  test('@ in a new chat lists the bots the picked bot may ask', async () => {
    dispatchEvent(new window.CustomEvent('quiet:new-chat'))
    await flush(12)
    expect(byId('bot-chip').querySelector('.bot-chip-name')!.textContent).toBe('Market research')
    typeMention(byId<HTMLTextAreaElement>('message'), '@')
    await flush()
    expect([...doc.querySelectorAll('.mention-menu .row .mention-name')].map(name => name.textContent)).toEqual(['Shiki', 'Super Dev'])
    typeMention(byId<HTMLTextAreaElement>('message'), '')
  })

  test('@ in a one-bot chat whose bot may ask nobody lists no bots', async () => {
    THREADS['c-biz'] = () => ({ rootId: 'c-biz', running: false, canReply: true, messages: [{ role: 'user', kind: 'prompt', jobId: 'c-biz', ts: NOW, text: 'hi', web: false }] })
    await openChat('c-biz')
    expect(byId('chat-head-name').textContent).toBe('Biz grill bot')
    typeMention(byId<HTMLTextAreaElement>('message'), '@')
    await flush()
    expect(doc.querySelectorAll('.mention-menu .mention-name')).toHaveLength(0)
    expect(doc.querySelector('.mention-menu')!.textContent).not.toContain('can ask')
    typeMention(byId<HTMLTextAreaElement>('message'), '')
  })

  test.if(member)('?group= opens an empty group chat whose first send posts to the group', async () => {
    dispatchEvent(new window.CustomEvent('quiet:open-group', { detail: 'g-1' }))
    await flush()
    expect(window.location.search).toBe('?group=g-1')
    expect(byId('conversation').hidden).toBe(false)
    expect(byId('chat-head-name').textContent).toBe('Q3 launch review')
    expect(byId('bot-chip').querySelector('.bot-chip-name')!.textContent).toBe('Q3 launch review')
    expect(byId('chat-chats').getAttribute('aria-label')).toBe('1 chat')
    newChatReply = () => Response.json({ error: 'A group message is at most 4000 characters.' }, { status: 400 })
    const message = byId<HTMLTextAreaElement>('message')
    message.value = 'x'.repeat(4001)
    byId<HTMLFormElement>('composer').requestSubmit()
    await flush()
    expect(doc.querySelector('#messages .chat-error')!.textContent).toContain('A group message is at most 4000 characters.')
    expect(message.value).toBe('x'.repeat(4001))
    expect(window.location.search).toBe('?group=g-1')
    newChatReply = () => Response.json({ chat: 'c-2' }, { status: 201 })
    message.value = 'hi'
    byId<HTMLFormElement>('composer').requestSubmit()
    await flush(32)
    expect(posted('/api/groups/g-1/chats').at(-1)).toEqual({ message: 'hi' })
    expect(posted('/api/jobs')).toHaveLength(0)
    expect(window.location.search).toBe('?chat=c-2')
    expect(doc.body.dataset.chat).toBe('c-2')
    expect(doc.querySelector('#messages .msg.user .user-message')!.textContent).toBe('hi')
  })
})
