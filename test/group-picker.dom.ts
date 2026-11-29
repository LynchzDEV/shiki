import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage, type Viewer } from '../server/views/shell'

const VIEWERS: Record<string, Viewer> = {
  team: { teamMode: true, role: 'biz', user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' },
  solo: { teamMode: false, role: 'admin', user: null, terminal: true, listen: '127.0.0.1:7777' },
}
const AS = process.env.GROUP_PICKER_AS ?? 'team'
const team = AS === 'team'
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(ShellPage({ workspaceDir: '/work', viewer: VIEWERS[AS]! }), { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const bot = (id: string, name: string, kind: string, palette: string): Json => ({ id, name, description: '', kind, presetId: kind === 'personal' ? 'b' : null, look: { kind: 'mochi', palette }, engine: 'claude', model: null, allowedModels: [], projects: [], roles: ['biz'], tools: { read: false, edit: false, web: false }, power: 'talk', usable: true, unavailable: null })
const BOTS = [
  bot('m', 'Market research', 'general', 'sky'), bot('b', 'Biz grill bot', 'preset', 'peach'), bot('s', 'Super Dev', 'general', 'lilac'), bot('p', 'My pitch bot', 'personal', 'mint'),
  ...[4, 5, 6, 7, 8, 9].map(n => bot(`b${n}`, `Helper ${n}`, 'preset', 'sakura')),
]
const GROUP = { id: 'g-1', name: 'Q3 launch review', bots: ['m', 'b'], lead: 'm', people: team ? ['u-2'] : [], role: 'biz', owner: team ? 'u-2' : null, createdAt: 1, updatedAt: 1, botViews: [{ id: 'm', name: 'Market research', look: { kind: 'mochi', palette: 'sky' }, awake: true }, { id: 'b', name: 'Biz grill bot', look: { kind: 'mochi', palette: 'peach' }, awake: true }], peopleNames: team ? { 'u-2': 'Mai Tanaka' } : {}, chats: 0, canEdit: true, addable: ['s'] }
const requests: Array<{ method: string; url: string; body: unknown }> = []
let groupReply: () => Response = () => Response.json(GROUP, { status: 201 })
let putReply: () => Response = () => Response.json({ ...GROUP, bots: ['m', 'b', 's'] })
const flush = async (times = 16): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const menuOpen = (): boolean => !byId('bot-menu').hidden
const check = (id: string): HTMLButtonElement | null => byId('bot-list').querySelector<HTMLButtonElement>(`.pick-check[data-bot="${id}"]`)
const person = (id: string): HTMLButtonElement | null => byId('bot-list').querySelector<HTMLButtonElement>(`.pick-person[data-person="${id}"]`)
const labels = (): string[] => [...byId('bot-list').querySelectorAll('.group-label')].map(label => label.textContent ?? '')
const foot = (): { shown: boolean; start: string; note: string } => ({ shown: !byId('pick-foot').hidden, start: byId('pick-start').textContent ?? '', note: byId('pick-note').textContent ?? '' })
const posted = (method: string, url: string): unknown[] => requests.filter(entry => entry.method === method && entry.url === url).map(entry => entry.body)
async function openNewChatPicker(): Promise<void> {
  if (menuOpen()) byId('bot-chip').click()
  byId('new-chat').click()
  await flush()
  byId('bot-chip').click()
  await flush()
}

beforeAll(async () => {
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.HTMLElement.prototype.scrollTo = () => {}
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, HTMLInputElement: window.HTMLInputElement, HTMLTemplateElement: window.HTMLTemplateElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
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
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: 'm' })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (method === 'GET' && url === '/api/groups') return Response.json({ groups: [GROUP], peopleChoices: team ? [{ id: 'u-5', name: 'Lena Weber' }] : [] })
    if (method === 'POST' && url === '/api/groups') return groupReply()
    if (method === 'PUT' && url === '/api/groups/g-1') return putReply()
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    if (method === 'POST' && url === '/api/jobs') return Response.json({ id: 'c-one' })
    if (url.startsWith('/api/jobs')) return Response.json({ items: [], jobs: [], messages: [] })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush(24)
})

test('checking two bots shows Start group', async () => {
  await openNewChatPicker()
  expect(foot().shown).toBe(false)
  check('m')!.click()
  expect([check('m')!.getAttribute('aria-checked'), foot().shown, foot().start]).toEqual(['true', true, 'Start chat'])
  check('b')!.click()
  expect(foot().start).toBe('Start group')
  expect(menuOpen()).toBe(true)
  check('b')!.click()
  expect([check('b')!.getAttribute('aria-checked'), foot().start]).toEqual(['false', 'Start chat'])
})

test('a ninth bot is refused with the group size note', async () => {
  await openNewChatPicker()
  for (const id of ['m', 'b', 's', 'b4', 'b5', 'b6', 'b7', 'b8']) check(id)!.click()
  expect(foot().note).toBe('')
  check('b9')!.click()
  expect([check('b9')!.getAttribute('aria-checked'), foot().note, foot().start]).toEqual(['false', 'A group holds up to 8 bots.', 'Start group'])
  check('b8')!.click()
  expect(foot().note).toBe('')
})

test('personal bots have no check box', async () => {
  await openNewChatPicker()
  const row = [...byId('bot-list').querySelectorAll<HTMLElement>('.bot-row')].find(entry => entry.dataset.bot === 'p')!
  expect(row.closest('.pick-row')!.querySelector('.pick-check')).toBeNull()
  expect(check('m')!.getAttribute('aria-label')).toBe('Add Market research to a group')
})

test.if(team)('Start group posts the checked bots and people, then opens the group', async () => {
  await openNewChatPicker()
  expect(labels()).not.toContain('People')
  check('m')!.click()
  check('b')!.click()
  expect(labels()).toContain('People')
  expect(person('u-5')!.textContent).toContain('Lena Weber')
  person('u-5')!.click()
  expect(person('u-5')!.getAttribute('aria-checked')).toBe('true')
  byId('pick-start').click()
  await flush(32)
  expect(posted('POST', '/api/groups').at(-1)).toEqual({ bots: ['m', 'b'], people: ['u-5'] })
  expect(window.location.search).toBe('?group=g-1')
  expect(menuOpen()).toBe(false)
  expect(byId('chat-head-name').textContent).toBe('Q3 launch review')
})

test.if(team)('a refused group keeps the picker open with the server’s words', async () => {
  groupReply = () => Response.json({ error: 'Biz can’t use Helper 4.' }, { status: 400 })
  await openNewChatPicker()
  check('m')!.click()
  check('b4')!.click()
  byId('pick-start').click()
  await flush()
  expect([menuOpen(), foot().note]).toEqual([true, 'Biz can’t use Helper 4.'])
  groupReply = () => Response.json(GROUP, { status: 201 })
})

test.if(!team)('the People group shows only in team mode', async () => {
  await openNewChatPicker()
  check('m')!.click()
  check('b')!.click()
  expect(labels()).not.toContain('People')
  byId('pick-start').click()
  await flush(32)
  expect(posted('POST', '/api/groups').at(-1)).toEqual({ bots: ['m', 'b'], people: [] })
})

test('one checked bot starts a normal chat', async () => {
  const before = posted('POST', '/api/groups').length
  await openNewChatPicker()
  check('s')!.click()
  byId('pick-start').click()
  await flush()
  expect(menuOpen()).toBe(false)
  expect([byId('bot-chip').dataset.kind, byId('bot-chip').querySelector('.bot-chip-name')!.textContent]).toEqual(['bot', 'Super Dev'])
  byId<HTMLTextAreaElement>('message').value = 'hello'
  byId<HTMLFormElement>('composer').requestSubmit()
  await flush(32)
  expect((posted('POST', '/api/jobs').at(-1) as Json).bot).toBe('s')
  expect(posted('POST', '/api/groups')).toHaveLength(before)
})

test('Add bot lists only addable bots and appends', async () => {
  dispatchEvent(new window.CustomEvent('quiet:open-group', { detail: 'g-1' }))
  await flush()
  doc.querySelector<HTMLElement>('#chat-head .cast-add')!.click()
  await flush()
  expect(menuOpen()).toBe(true)
  expect([...byId('bot-list').querySelectorAll<HTMLElement>('.bot-row')].map(row => row.querySelector('.bot-name')!.textContent)).toEqual(['Super Dev'])
  expect(byId('bot-list').querySelector('.pick-check')).toBeNull()
  expect(foot().shown).toBe(false)
  byId('bot-list').querySelector<HTMLElement>('.bot-row')!.click()
  await flush()
  expect(posted('PUT', '/api/groups/g-1').at(-1)).toEqual({ bots: ['m', 'b', 's'] })
  expect(menuOpen()).toBe(false)
  expect(byId('bot-chip').querySelector('.bot-chip-name')!.textContent).toBe('Q3 launch review')
})

test('a refused Add bot shows the server’s words', async () => {
  const toasts: string[] = []
  addEventListener('quiet:toast', (event) => toasts.push(String((event as CustomEvent).detail)))
  putReply = () => Response.json({ error: 'A group holds up to 8 bots.' }, { status: 400 })
  doc.querySelector<HTMLElement>('#chat-head .cast-add')!.click()
  await flush()
  byId('bot-list').querySelector<HTMLElement>('.bot-row')!.click()
  await flush()
  expect(toasts.at(-1)).toBe('A group holds up to 8 bots.')
})
