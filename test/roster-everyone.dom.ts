import { beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'
import Sortable from 'sortablejs'

import { ShellPage } from '../server/views/shell'

const VIEWER = process.env.EVERYONE_VIEWER ?? 'admin'
const page = ShellPage({ workspaceDir: '/work' })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const ME = { admin: { teamMode: true, role: 'admin', userId: 'u-1' }, off: { teamMode: false, role: 'admin', userId: null }, member: { teamMode: true, role: 'biz', userId: 'u-2' } }[VIEWER]!
const viewerScript = `<script type="application/json" id="skd-viewer">${JSON.stringify({ teamMode: ME.teamMode, role: ME.role, user: ME.userId === null ? null : { id: ME.userId, name: '', email: '' }, terminal: true, listen: '127.0.0.1:7777' })}</script>`
const { window } = new JSDOM(`<body>${viewerScript}${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const XSS = '<img src=x onerror=alert(1)>'
const person = (id: string, name: string, role: string): Json => ({ id, name, email: `${id}@kumo.co`, role, tempPassword: false, createdAt: '2026-11-28T00:00:00.000Z', epoch: 1, chats: 0, lastActive: null })
const USERS = { users: [person('u-1', 'Aiko Sato', 'admin'), person('u-2', 'Mai Tanaka', 'biz'), person('u-3', 'Ravi Patel', 'dev'), person('u-4', 'Tom Reyes', 'po')], removed: [{ id: 'u-5', name: 'Lena Weber', email: 'lena@kumo.co', role: 'biz', removedAt: '2026-11-28T00:00:00.000Z' }] }
const bot = (id: string, name: string, kind: string, look: [string, string], owner: string, extra: Json = {}): Json => ({ id, name, description: '', kind, presetId: kind === 'personal' ? 'biz-preset' : null, look: { kind: look[0], palette: look[1] }, engine: 'claude', model: null, allowedModels: [], tools: { read: true, edit: false, web: false }, roles: kind === 'personal' ? [] : ['biz'], power: 'talk', usable: true, unavailable: null, owner, mine: owner === 'u-1', ...extra })
const RAVI_BOTS = Array.from({ length: 8 }, (_, index) => bot(`r${index + 1}`, `Ravi bot ${index + 1}`, 'personal', ['mochi', 'sky'], 'u-3'))
const BOTS = [
  bot('shikidan', 'Shiki', 'preset', ['mochi', 'lilac'], 'u-1'),
  bot('biz-preset', 'Biz writer', 'preset', ['mochi', 'mint'], 'u-1'),
  bot('release', 'Release captain', 'personal', ['tama', 'lilac'], 'u-1'),
  bot('grill', 'Biz grill bot', 'personal', ['kitsune', 'peach'], 'u-2'),
  bot('pricing', 'Pricing explainer', 'personal', ['mochi', 'sakura'], 'u-2'),
  bot('xss', XSS, 'personal', ['kumo', 'mint'], 'u-3'),
  ...RAVI_BOTS,
]
const chat = (id: string, title: string, at: number, owner: string, extra: Json = {}): Json => ({ kind: 'chat', id, title, updatedAt: at, project: null, running: false, agents: [], owner, ...extra })
const terminal = (id: string, title: string, owner: string, at = NOW - 2 * MIN, live = true): Json => ({ kind: 'terminal', id, title, updatedAt: at, cwd: '/work', engine: 'claude', sessionId: null, live, owner })
const privateTerminal = (id: string, owner: string, at: number): Json => ({ kind: 'terminal', id, updatedAt: at, engine: 'claude', live: true, private: true, owner })
const HISTORY = [
  chat('c-a1', 'Drafting release notes', NOW - 20_000, 'u-1', { bot: 'release' }),
  chat('c-a2', 'Plan the offsite', NOW - 3 * HOUR, 'u-1'),
  terminal('t-mine', 'kchat', 'u-1'),
  privateTerminal('t-mai', 'u-2', NOW - MIN),
  terminal('t-ravi', 'army', 'u-3', NOW - 3 * MIN),
  terminal('t-xss', XSS, 'u-3', NOW - 4 * MIN),
  ...[1, 2, 3].map(index => terminal(`t-r${index}`, `Ravi shell ${index}`, 'u-3', NOW - (4 + index) * MIN)),
  terminal('t-lena', 'old shell', 'u-5', NOW - HOUR, false),
]
let history: Json[] = HISTORY
let users = USERS
let usersAsked = 0
let terminalSessions: Json[] | null = null
const sockets: string[] = []
const opened: unknown[] = []
const flush = async (times = 14): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const list = (): HTMLElement => byId('sidebar-list')
const scope = (): HTMLElement => byId('sb-scope')
const scopeButton = (name: 'mine' | 'everyone'): HTMLButtonElement => scope().querySelector<HTMLButtonElement>(`[data-scope="${name}"]`)!
const groups = (): HTMLElement[] => [...list().querySelectorAll<HTMLElement>('.sb-person')]
const group = (name: string): HTMLElement => groups().find(entry => entry.querySelector('.sb-person-name')?.textContent === name)!
const groupHead = (name: string): HTMLButtonElement => group(name).querySelector<HTMLButtonElement>('.sb-person-head')!
const groupRows = (name: string): HTMLElement[] => [...group(name).querySelectorAll<HTMLElement>('.sb-person-row')]
const groupNames = (): string[] => groups().map(entry => entry.querySelector('.sb-person-name')!.textContent!)
const openNames = (): string[] => groups().filter(entry => entry.querySelector('.sb-person-head')!.getAttribute('aria-expanded') === 'true').map(entry => entry.querySelector('.sb-person-name')!.textContent!)
const rowNames = (name: string): string[] => groupRows(name).map(entry => entry.querySelector('.sb-person-row-name')!.textContent!)
const mineBotKeys = (): string[] => [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="bot"]')].map(element => element.dataset.key!)
const mineTerminalKeys = (): string[] => [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="terminal"]')].map(element => element.dataset.key!)
const repoll = async (): Promise<void> => { doc.dispatchEvent(new window.Event('visibilitychange')); await flush() }
const showEveryone = async (): Promise<void> => { scopeButton('everyone').click(); await flush() }
const showMine = async (): Promise<void> => { scopeButton('mine').click(); await flush() }

beforeAll(async () => {
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.HTMLElement.prototype.scrollTo = () => {}
  window.matchMedia = ((query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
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
    WebSocket: class { static OPEN = 1; readyState = 0; constructor(url: string) { sockets.push(String(url)) } close(): void {} send(): void {} },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string) => {
    const url = String(input)
    if (url === '/api/auth/me') return Response.json({ ...ME, via: 'session', user: null, terminal: true })
    if (url === '/api/users') { usersAsked++; return ME.teamMode && ME.role === 'admin' ? Response.json(users) : Response.json({ error: 'Admins only.' }, { status: 403 }) }
    if (url === '/api/history') return Response.json({ items: history })
    if (url === '/api/terminals' && terminalSessions !== null) return Response.json({ sessions: terminalSessions })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] })
    if (url === '/api/roster') return Response.json({ pinned: [], terminals: [] })
    if (url === '/api/providers') return Response.json({ providers: [{ id: 'claude', name: 'Claude', models: [], signedIn: true }] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:open-chat', (event) => opened.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/sidebar')
  await import('../client/chat')
  await flush(30)
})

if (VIEWER !== 'admin') {
  test('the switch is hidden with team mode off and for members', async () => {
    await repoll()
    expect(scope().hidden).toBe(true)
    expect(groups()).toEqual([])
    expect(mineBotKeys().length).toBeGreaterThan(0)
  })
} else {
  describe('Mine and Everyone', () => {
    const ended: unknown[] = []
    window.addEventListener('quiet:terminal-end', (event) => ended.push((event as CustomEvent).detail))

    test('Mine shows only the admin’s chats', () => {
      expect(scope().hidden).toBe(false)
      expect(scopeButton('mine').getAttribute('aria-pressed')).toBe('true')
      expect(mineBotKeys()).toEqual(['bot:release', 'bot:shikidan'])
      expect(mineTerminalKeys()).toEqual(['terminal:t-mine'])
      expect(groups()).toEqual([])
    })

    test('Everyone lists people by their open terminals and never shows a chat', async () => {
      await showEveryone()
      expect(scopeButton('everyone').getAttribute('aria-pressed')).toBe('true')
      expect(scopeButton('everyone').querySelector('span')!.textContent).toBe('4')
      expect(groupNames()).toEqual(['Mai Tanaka', 'You', 'Ravi Patel', 'Lena Weber'])
      expect(groups().map(entry => entry.querySelector('.sb-person-role')!.textContent)).toEqual(['Biz', 'Admin', 'Dev', 'Removed'])
      expect(mineBotKeys()).toEqual([])
      expect(localStorage.getItem('skd.roster.scope.u-1')).toBe('everyone')
      expect(list().querySelector('a[href^="?chat="]')).toBeNull()
      expect(list().querySelector('.sb-person-live')).toBeNull()
      expect(rowNames('Mai Tanaka')).toEqual(['Private terminal'])
      expect(groupRows('Mai Tanaka')[0]!.querySelector('.sb-person-row-preview')!.textContent).toBe('Terminal · 1m')
    })

    test('groups start as drawn: You closed, the next three people open', () => {
      expect(openNames()).toEqual(['Mai Tanaka', 'Ravi Patel', 'Lena Weber'])
      expect(groupRows('You')).toHaveLength(0)
    })

    test('a group shows 3 rows and Show N more', async () => {
      expect(group('Ravi Patel').querySelector('.sb-person-count')!.textContent).toBe('5')
      expect(groupRows('Ravi Patel')).toHaveLength(3)
      const more = group('Ravi Patel').querySelector<HTMLButtonElement>('.sb-person-more')!
      expect(more.textContent).toBe('Show 2 more')
      more.click()
      await flush()
      expect(groupRows('Ravi Patel')).toHaveLength(5)
      expect(rowNames('Ravi Patel')[0]).toBe('army')
    })

    test('a private live terminal offers Stop, and a terminal the admin can read does not', () => {
      expect(groupRows('Mai Tanaka')[0]!.tagName).toBe('DIV')
      expect(groupRows('Ravi Patel')[0]!.tagName).toBe('A')
      const stop = groupRows('Mai Tanaka')[0]!.querySelector<HTMLButtonElement>('.sb-person-stop')!
      expect(stop.textContent).toBe('Stop')
      stop.click()
      expect(ended.at(-1)).toBe('t-mai')
      expect(opened).toEqual([])
      expect(group('Ravi Patel').querySelector('.sb-person-stop')).toBeNull()
      expect(group('Lena Weber').querySelector('.sb-person-stop')).toBeNull()
    })

    test('a group collapses and stays collapsed', async () => {
      groupHead('Ravi Patel').click()
      await flush()
      expect(groupHead('Ravi Patel').getAttribute('aria-expanded')).toBe('false')
      expect(localStorage.getItem('skd.roster.open.u-1.u-3')).toBe('0')
      await repoll()
      expect(groupRows('Ravi Patel')).toHaveLength(0)
      groupHead('Ravi Patel').click()
      await flush()
      expect(groupRows('Ravi Patel')).toHaveLength(5)
      expect(localStorage.getItem('skd.roster.open.u-1.u-3')).toBe('1')
    })

    test('a terminal named like markup renders as text in Everyone', () => {
      expect(list().querySelector('img')).toBeNull()
      expect(rowNames('Ravi Patel')).toContain(XSS)
    })

    test('Everyone with nobody else says chats are never shown', async () => {
      history = HISTORY.filter(item => item.owner === 'u-1')
      await repoll()
      expect(groupNames()).toEqual(['You'])
      expect(list().querySelector('.sb-person-empty')!.textContent).toBe('No one else has terminals open. Chats are only ever seen by the people in them.')
      history = HISTORY
      await repoll()
    })

    test('someone added elsewhere gets their name once their terminal shows up, and focus refetches people', async () => {
      const asked = usersAsked
      users = { ...USERS, users: [...USERS.users, person('u-9', 'Nora Lin', 'biz')] }
      history = [...HISTORY, terminal('t-n1', 'First shell', 'u-9', NOW)]
      await repoll()
      await repoll()
      await Bun.sleep(400)
      await flush()
      expect(groupNames()).toContain('Nora Lin')
      expect(usersAsked).toBe(asked + 1)
      users = { ...users, users: users.users.map(entry => entry.id === 'u-3' ? { ...entry, role: 'po' } : entry) }
      window.dispatchEvent(new window.Event('focus'))
      window.dispatchEvent(new window.Event('focus'))
      await Bun.sleep(400)
      await flush()
      expect(usersAsked).toBe(asked + 2)
      expect(group('Ravi Patel').querySelector('.sb-person-role')!.textContent).toBe('PO')
      users = USERS
      history = HISTORY
      window.dispatchEvent(new window.Event('focus'))
      await Bun.sleep(400)
      await flush()
    })

    test('with storage blocked, Everyone stays on through the next polls', async () => {
      const real = globalThis.localStorage
      const blocked = () => { throw new Error('blocked') }
      Object.assign(globalThis, { localStorage: { getItem: blocked, setItem: blocked, removeItem: blocked } })
      try {
        await showEveryone()
        await repoll()
        await repoll()
        expect(scopeButton('everyone').getAttribute('aria-pressed')).toBe('true')
        expect(groupNames().length).toBeGreaterThan(0)
      } finally {
        Object.assign(globalThis, { localStorage: real })
      }
    })

    test('Mine comes back and is remembered', async () => {
      await showMine()
      expect(mineBotKeys()).toEqual(['bot:release', 'bot:shikidan'])
      expect(localStorage.getItem('skd.roster.scope.u-1')).toBe('mine')
    })
  })

  describe('People’s bots', () => {
    const show = async (): Promise<HTMLElement> => {
      dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'bots' }))
      await flush(20)
      return byId('bots')
    }

    test('People’s bots lists other people’s personal bots under their names', async () => {
      const screen = await show()
      const mine = screen.querySelector<HTMLElement>('.bots-section[data-kind="personal"]')!
      expect([...mine.querySelectorAll('.bots-name')].map(entry => entry.textContent)).toEqual(['Release captain'])
      const people = screen.querySelector<HTMLElement>('.bots-section[data-kind="people"]')!
      expect(people.querySelector('.bots-section-head strong')!.textContent).toBe('People’s bots')
      expect(people.querySelector('.bots-n')!.textContent).toBe('11')
      expect([...people.querySelectorAll('.bots-owner')].map(entry => entry.textContent)).toEqual(['Mai Tanaka', 'Ravi Patel'])
      const mai = people.querySelector<HTMLElement>('.bots-owner-group[data-owner="u-2"]')!
      expect([...mai.querySelectorAll('.bots-name')].map(entry => entry.textContent)).toEqual(['Biz grill bot', 'Pricing explainer'])
      expect(mai.querySelector('.bots-chat')).toBeNull()
      expect(mai.querySelector('.bots-alt')!.textContent).toBe('Edit')
    })

    test('a bot named like markup renders as text in People’s bots', async () => {
      const screen = await show()
      expect(screen.querySelector('img:not(.bots-logo)')).toBeNull()
      expect([...screen.querySelectorAll('.bots-section[data-kind="people"] .bots-name')].map(entry => entry.textContent)).toContain(XSS)
    })

    test('the role filter narrows People’s bots to people with that role', async () => {
      const screen = await show()
      ;[...screen.querySelectorAll<HTMLButtonElement>('.bots-chip')].find(entry => entry.firstChild?.textContent === 'Dev')!.click()
      await flush()
      expect([...screen.querySelectorAll('.bots-section[data-kind="people"] .bots-owner')].map(entry => entry.textContent)).toEqual(['Ravi Patel'])
      ;[...screen.querySelectorAll<HTMLButtonElement>('.bots-chip')].find(entry => entry.firstChild?.textContent === 'All roles')!.click()
      await flush()
    })
  })

  describe('a person’s own terminal they can no longer read', () => {
    test('Mine shows it as the same stop-only row as Everyone: no rename, no pin, no drag', async () => {
      const ended: unknown[] = []
      const dragged: unknown[] = []
      const onEnd = (event: Event): void => { ended.push((event as CustomEvent).detail) }
      const onDrag = (event: Event): void => { dragged.push((event as CustomEvent).detail) }
      window.addEventListener('quiet:terminal-end', onEnd)
      window.addEventListener('quiet:pane-drag', onDrag)
      history = [...HISTORY, privateTerminal('t-own', 'u-1', NOW - 30_000)]
      try {
        await showMine()
        await repoll()
        await repoll()
        const row = list().querySelector<HTMLElement>('.sb-terms .sb-row[data-key="terminal:t-own"]')!
        expect({ tag: row.tagName, private: row.dataset.private, name: row.querySelector('.sb-person-row-name')?.textContent, stop: row.querySelector('.sb-person-stop')?.textContent }).toEqual({ tag: 'DIV', private: 'true', name: 'Private terminal', stop: 'Stop' })
        const box = list().querySelector<HTMLElement>('.sb-terms')!
        expect(row.closest(Sortable.get(box)!.options.draggable!)).toBeNull()
        expect(row.querySelector('.sb-menu, .sb-morph')).toBeNull()
        row.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        row.querySelector('.sb-person-row-name')!.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
        await flush()
        expect(list().querySelector('.row-menu, .sb-rename')).toBeNull()
        for (const type of ['pointerdown', 'pointermove', 'pointerup']) row.dispatchEvent(new window.Event(type, { bubbles: true }))
        await flush()
        expect(dragged).toEqual([])
        list().querySelector<HTMLButtonElement>('.sb-terms .sb-row[data-key="terminal:t-own"] .sb-person-stop')!.click()
        expect(ended).toEqual(['t-own'])
        expect(opened).toEqual([])
      } finally {
        window.removeEventListener('quiet:terminal-end', onEnd)
        window.removeEventListener('quiet:pane-drag', onDrag)
        history = HISTORY
        await repoll()
      }
    })
  })

  describe('the live terminal refresh', () => {
    test('a private terminal listed by /api/terminals stays a stop-only row and never opens a socket', async () => {
      terminalSessions = [{ id: 't-mai', owner: 'u-2', engine: 'claude', createdAt: NOW - MIN, private: true }]
      await import('../client/terminals')
      await flush(30)
      await showEveryone()
      const row = groupRows('Mai Tanaka')[0]!
      expect({ tag: row.tagName, private: row.dataset.private, stop: row.querySelector('.sb-person-stop')?.textContent }).toEqual({ tag: 'DIV', private: 'true', stop: 'Stop' })
      expect(rowNames('Mai Tanaka')).toEqual(['Private terminal'])
      expect(sockets.filter(url => url.includes('t-mai'))).toEqual([])
    })
  })
}
