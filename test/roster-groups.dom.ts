import { beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const VIEWER = process.env.GROUPS_VIEWER ?? 'member'
const ME = { member: { teamMode: true, role: 'biz', userId: 'u-2' }, admin: { teamMode: true, role: 'admin', userId: 'u-1' }, solo: { teamMode: false, role: 'admin', userId: null } }[VIEWER]!
const page = ShellPage({ workspaceDir: '/work' })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const viewerScript = `<script type="application/json" id="skd-viewer">${JSON.stringify({ teamMode: ME.teamMode, role: ME.role, user: ME.userId === null ? null : { id: ME.userId, name: 'Viewer', email: 'viewer@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' })}</script>`
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${viewerScript}${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const look = (kind: string, palette: string) => ({ kind, palette })
const bot = (id: string, name: string, kind: string, palette: [string, string]): Json => ({ id, name, description: '', kind, look: look(...palette), unavailable: null, usable: true })
const BOTS = [bot('m', 'Market research', 'general', ['kumo', 'sky']), bot('b', 'Biz grill bot', 'preset', ['kitsune', 'peach']), bot('s', 'Super Dev', 'general', ['hoshi', 'lilac'])]
const view = (id: string, name: string, bots: Array<[string, string, string, string, boolean]>, people: string[], createdAt: number): Json => ({
  id, name, bots: bots.map(entry => entry[0]), lead: bots[0]![0], people, role: 'biz', owner: people[0] ?? null, createdAt, updatedAt: createdAt,
  botViews: bots.map(([botId, botName, kind, palette, awake]) => ({ id: botId, name: botName, look: look(kind, palette), awake })),
  peopleNames: Object.fromEntries(people.map(person => [person, { 'u-1': 'Aiko Sato', 'u-2': 'Mai Tanaka', 'u-3': 'Ravi Patel', 'u-5': 'Lena Weber' }[person] ?? person])), chats: 1, canEdit: true, addable: [],
})
const M: [string, string, string, string, boolean] = ['m', 'Market research', 'kumo', 'sky', true]
const B: [string, string, string, string, boolean] = ['b', 'Biz grill bot', 'kitsune', 'peach', true]
const S: [string, string, string, string, boolean] = ['s', 'Super Dev', 'hoshi', 'lilac', true]
const solo = ME.userId === null
const mine = (people: string[]): string[] => solo ? [] : [...new Set([ME.userId!, ...people])]
const GROUPS = [
  view('g-q3', 'Q3 launch review', [M, B, S], mine(['u-2', 'u-5']), NOW - 9 * HOUR),
  view('g-ren', 'Renewals', [B, M, S], mine(['u-2']), NOW - 8 * HOUR),
  view('g-new', 'Fresh group', [M, S], mine(['u-2']), NOW - 7 * HOUR),
  ...(VIEWER === 'admin' ? [view('g-ops', 'Ops review', [S, M], ['u-3'], NOW - 6 * HOUR)] : []),
]
const summary = (id: string, name: string, extra: Json): Json => ({ id, name, bots: ['m', 'b', 's'], people: [], answering: null, last: null, ...extra })
const chat = (id: string, updatedAt: number, extra: Json): Json => ({ kind: 'chat', id, title: id, updatedAt, project: null, running: false, agents: [], ...(solo ? {} : { owner: ME.userId }), ...extra })
const HISTORY = [
  chat('c-q3', NOW - MIN, { bot: 'm', running: true, group: summary('g-q3', 'Q3 launch review', { answering: 'b', last: { from: solo ? null : 'u-5', text: 'grill that' } }) }),
  chat('c-ren', NOW - 2 * HOUR, { bot: 'b', waiting: true, group: summary('g-ren', 'Renewals', { spoke: 'm', last: { from: ME.userId, text: 'who renews in December?' } }) }),
  chat('c-one', NOW - 3 * HOUR, { bot: 'b' }),
  ...(VIEWER === 'admin' ? [chat('c-ops', NOW - HOUR, { bot: 's', owner: 'u-3', group: summary('g-ops', 'Ops review', { last: { from: 'u-3', text: 'ship it?' } }) })] : []),
]
let groupsReply: () => Response = () => Response.json({ groups: GROUPS, peopleChoices: [] })
const flush = async (times = 8): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const list = (): HTMLElement => doc.getElementById('sidebar-list')!
const groupRowsShown = (): HTMLElement[] => [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="group"]')]
const heads = (): string[] => [...list().querySelectorAll<HTMLElement>('.sb-day')].map(head => head.textContent ?? '')
const repoll = async (): Promise<void> => { window.dispatchEvent(new window.Event('quiet:people')); await flush() }
const roster = await import('../client/roster')

beforeAll(async () => {
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (url: string) => {
    const path = String(url)
    if (path === '/api/history') return Response.json({ items: HISTORY })
    if (path === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: null })
    if (path === '/api/roster') return Response.json({ pinned: [] })
    if (path === '/api/groups') return groupsReply()
    if (path === '/api/users') return Response.json({ users: [{ id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin' }, { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz' }, { id: 'u-3', name: 'Ravi Patel', email: 'ravi@kumo.co', role: 'dev' }, { id: 'u-5', name: 'Lena Weber', email: 'lena@kumo.co', role: 'biz' }], removed: [] })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/sidebar')
  await flush()
})

describe('group rows (pure)', () => {
  const groups = roster.readGroups({ groups: GROUPS })
  const items = HISTORY as never
  const names = { 'u-1': 'Aiko Sato', 'u-2': 'Mai Tanaka', 'u-5': 'Lena Weber', 'u-3': 'Ravi Patel' }

  test('rosterRows leaves group chats out', () => {
    expect(roster.rosterRows(items, roster.readBots({ bots: BOTS })!).map(row => row.key)).toEqual(['bot:b'])
  })

  test('groupRows gives one row per group, newest chat first, and a group with no chat last', () => {
    const rows = roster.groupRows(items, groups, ME.userId, names, false, NOW)
    expect(rows.map(row => row.id)).toEqual(['g-q3', 'g-ren', 'g-new'])
    expect(rows.at(-1)!.latest).toBeNull()
  })

  test('groupRowElement stacks three spirits and carries the state on the third', () => {
    const [busy] = roster.groupRows(items, groups, ME.userId, names, false, NOW)
    const element = roster.groupRowElement(busy!, NOW)
    const spirits = [...element.querySelectorAll('.sb-tile shiki-spirit')]
    expect(spirits.map(spirit => spirit.getAttribute('size'))).toEqual(['22', '20', '22'])
    expect(spirits[2]!.getAttribute('state')).toBe('thinking')
    for (const spirit of spirits.slice(0, 2)) {
      expect(spirit.getAttribute('calm')).toBe('1')
      expect(spirit.hasAttribute('state')).toBe(false)
    }
    expect(element.getAttribute('href')).toBe('?chat=c-q3')
  })

  test('the third spirit is the bot answering or that answered last; the first two follow cast order', () => {
    const rows = roster.groupRows(items, groups, ME.userId, names, false, NOW)
    const kinds = (id: string): string[] => [...roster.groupRowElement(rows.find(row => row.id === id)!, NOW).querySelectorAll('.sb-tile shiki-spirit')].map(spirit => spirit.getAttribute('kind')!)
    expect(kinds('g-q3')).toEqual(['kumo', 'hoshi', 'kitsune'])
    expect(kinds('g-ren')).toEqual(['kitsune', 'hoshi', 'kumo'])
    expect(kinds('g-new')).toEqual(['kumo', 'hoshi'])
  })

  test('a group with two bots stacks two spirits, the second carrying the state', () => {
    const fresh = roster.groupRows(items, groups, ME.userId, names, false, NOW).find(row => row.id === 'g-new')!
    const element = roster.groupRowElement(fresh, NOW)
    expect([...element.querySelectorAll('.sb-tile shiki-spirit')].map(spirit => [spirit.getAttribute('size'), spirit.getAttribute('state')])).toEqual([['22', null], ['22', 'idle']])
    expect(element.getAttribute('href')).toBe('?group=g-new')
    expect(element.querySelector('time')).toBeNull()
  })

  test('every bot asleep puts the group to sleep', () => {
    const asleep = roster.readGroups({ groups: [view('g-zz', 'Asleep', [[...M.slice(0, 4), false] as never, [...S.slice(0, 4), false] as never], [], NOW)] })
    expect(roster.groupRows([], asleep, null, {}, false, NOW)[0]!.state).toBe('sleep')
  })

  test('a group row shows Needs your OK', () => {
    const renewals = roster.groupRows(items, groups, ME.userId, names, false, NOW).find(row => row.id === 'g-ren')!
    expect(roster.groupRowElement(renewals, NOW).querySelector('.sb-badge')?.textContent).toBe('Needs your OK')
  })

  test('the preview names who is answering', () => {
    const preview = roster.groupRowElement(roster.groupRows(items, groups, ME.userId, names, false, NOW)[0]!, NOW).querySelector<HTMLElement>('.sb-pv')!
    expect(preview.textContent).toBe('Biz grill bot is answering…')
    expect(preview.dataset.tone).toBe('busy')
  })

  test('a group waiting on someone else’s OK says who it waits for, not who is answering', () => {
    const waitingItems = items.map(item => item.id === 'c-q3' ? { ...item, waitingFor: 'Ken' } : item)
    const preview = roster.groupRowElement(roster.groupRows(waitingItems, groups, ME.userId, names, false, NOW)[0]!, NOW).querySelector<HTMLElement>('.sb-pv')!
    expect(preview.textContent).toBe('Waiting for Ken')
  })

  test('the preview shows your last message', () => {
    const renewals = roster.groupRows(items, groups, ME.userId, names, false, NOW).find(row => row.id === 'g-ren')!
    expect(renewals.preview).toBe('You: who renews in December?')
  })

  test.if(!solo)('the preview shows a teammate’s message with their first name', () => {
    const idle = HISTORY.map(item => item.id === 'c-q3' ? { ...item, running: false, group: { ...(item.group as Json), answering: null } } : item) as never
    const q3 = roster.groupRows(idle, groups, ME.userId, names, false, NOW).find(row => row.id === 'g-q3')!
    expect(q3.preview).toBe('Lena: grill that')
  })

  test('the admin’s Everyone view lists every group and reads Group and a time, even while a bot answers', () => {
    const outside = roster.readGroups({ groups: [view('g-a', 'A', [M, B], ['u-3'], NOW), view('g-b', 'B', [S, M], ['u-5'], NOW)] })
    const chats = [chat('c-a', NOW - HOUR, { running: true, group: summary('g-a', 'A', { answering: 'm' }) }), chat('c-b', NOW - 2 * HOUR, { group: summary('g-b', 'B', {}) })] as never
    const rows = roster.groupRows(chats, outside, 'u-1', names, true, NOW)
    expect(rows.map(row => row.id)).toEqual(['g-a', 'g-b'])
    expect(rows.map(row => row.preview)).toEqual(['Group · 1h', 'Group · 2h'])
  })
})

describe(`the sidebar as ${VIEWER}`, () => {
  test('bot rows leave group chats out', () => {
    expect([...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="bot"]')].map(row => row.dataset.key)).toEqual(['bot:b'])
  })

  test('the Groups section sits below Bots and counts the viewer’s groups', () => {
    expect(heads().filter(head => /^(Bots|Groups)/.test(head))).toEqual(['Bots1', 'Groups3'])
    expect(groupRowsShown().map(row => row.dataset.key)).toEqual(['group:g-q3', 'group:g-ren', 'group:g-new'])
    expect(groupRowsShown()[0]!.querySelector('.sb-t')?.textContent).toBe('Q3 launch review')
    expect(groupRowsShown()[0]!.querySelector('time')?.textContent).toBe('1m')
  })

  test('opening a group with no chat asks for its empty chat', async () => {
    const asked: unknown[] = []
    window.addEventListener('quiet:open-group', (event) => asked.push((event as CustomEvent).detail))
    groupRowsShown().find(row => row.dataset.key === 'group:g-new')!.click()
    expect(asked).toEqual(['g-new'])
  })

  test('the Groups section is hidden with no groups', async () => {
    groupsReply = () => Response.json({ groups: [], peopleChoices: [] })
    await repoll()
    expect(heads().some(head => head.startsWith('Groups'))).toBe(false)
    groupsReply = () => Response.json({ groups: GROUPS, peopleChoices: [] })
    await repoll()
    expect(heads().some(head => head.startsWith('Groups'))).toBe(true)
  })

  test.if(VIEWER === 'admin')('Everyone puts each group chat under its person as Group and a time', async () => {
    doc.querySelector<HTMLElement>('#sb-scope [data-scope="everyone"]')!.click()
    await flush()
    const ravi = list().querySelector<HTMLElement>('[data-person="u-3"]')!
    if (ravi.querySelector('.sb-person-head')!.getAttribute('aria-expanded') !== 'true') { ravi.querySelector<HTMLElement>('.sb-person-head')!.click(); await flush() }
    const entry = list().querySelector<HTMLElement>('[data-person="u-3"] .sb-person-row[data-key="u-3/group:g-ops"]')!
    expect(entry.querySelector('.sb-person-row-name')?.textContent).toBe('Ops review')
    expect(entry.querySelector('.sb-person-row-preview')?.textContent).toBe('Group · 1h')
    expect(list().querySelector('.sb-person-row[data-key$="/bot:s"]')).toBeNull()
    doc.querySelector<HTMLElement>('#sb-scope [data-scope="mine"]')!.click()
    await flush()
  })
})
