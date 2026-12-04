import { beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'
import Sortable from 'sortablejs'

import { ShellPage } from '../server/views/shell'

const VIEWER = process.env.ROSTER_VIEWER ?? 'admin'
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
const mineBotKeys = (): string[] => [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="bot"]')].map(element => element.dataset.key!)
const mineTerminalKeys = (): string[] => [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="terminal"]')].map(element => element.dataset.key!)
const repoll = async (): Promise<void> => { doc.dispatchEvent(new window.Event('visibilitychange')); await flush() }
const keys = (): string[] => [...list().querySelectorAll<HTMLElement>('[data-key]')].map(element => element.dataset.key!)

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

test('the sidebar has no Mine or Everyone switch and no list of other people', async () => {
  await repoll()
  expect(doc.getElementById('sb-scope')).toBeNull()
  expect(list().querySelector('.sb-person')).toBeNull()
  expect(mineBotKeys().length).toBeGreaterThan(0)
})

if (VIEWER === 'admin') {
  test('an admin’s sidebar lists only their own chats and terminals, never another person’s', async () => {
    await repoll()
    expect(mineBotKeys()).toEqual(['bot:release', 'bot:shikidan'])
    expect(mineTerminalKeys()).toEqual(['terminal:t-mine'])
    expect(keys().filter(key => /t-(mai|ravi|xss|r\d|lena)/.test(key))).toEqual([])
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
    test('another person’s private terminal from /api/terminals is never listed, and no terminal opens a socket', async () => {
      terminalSessions = [{ id: 't-mai', owner: 'u-2', engine: 'claude', createdAt: NOW - MIN, private: true }, { id: 't-own-live', owner: 'u-1', engine: 'claude', createdAt: NOW - MIN, private: true }]
      await import('../client/terminals')
      await flush(30)
      await repoll()
      expect(keys().filter(key => key.includes('t-mai'))).toEqual([])
      const own = list().querySelector<HTMLElement>('.sb-terms .sb-row[data-key="terminal:t-own-live"]')!
      expect({ tag: own.tagName, private: own.dataset.private, stop: own.querySelector('.sb-person-stop')?.textContent }).toEqual({ tag: 'DIV', private: 'true', stop: 'Stop' })
      expect(sockets.filter(url => url.includes('t-mai') || url.includes('t-own-live'))).toEqual([])
    })
  })
}
