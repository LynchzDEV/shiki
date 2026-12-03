import { beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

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
const terminal = (id: string, title: string, owner: string): Json => ({ kind: 'terminal', id, title, updatedAt: NOW - 2 * MIN, cwd: '/work', engine: 'claude', sessionId: null, live: true, owner })
const HISTORY = [
  chat('c-a1', 'Drafting release notes', NOW - 20_000, 'u-1', { bot: 'release' }),
  chat('c-a2', 'Plan the offsite', NOW - 3 * HOUR, 'u-1'),
  chat('c-m1', 'Grill the Q3 pitch', NOW - MIN, 'u-2', { bot: 'grill', running: true }),
  chat('c-m2', 'Renewal email for Hoshi', NOW - 3 * HOUR, 'u-2', { bot: 'pricing', reply: 'The renewal draft is ready' }),
  chat('c-m3', 'Older pitch', NOW - 5 * HOUR, 'u-2', { bot: 'grill' }),
  chat('c-m4', 'Ask Shiki about invoices', NOW - 7 * HOUR, 'u-2'),
  chat('c-x', 'Escaped title', NOW - HOUR, 'u-3', { bot: 'xss' }),
  ...RAVI_BOTS.map((entry, index) => chat(`c-r${index + 1}`, `Ravi chat ${index + 1}`, NOW - 2 * HOUR - index * MIN, 'u-3', { bot: entry.id })),
  chat('c-l1', 'RFP answers draft', NOW - 6 * HOUR, 'u-5', { bot: 'gone-bot' }),
  chat('c-t1', 'Acceptance criteria', NOW - 8 * HOUR, 'u-4'),
  terminal('t-mine', 'kchat', 'u-1'),
  terminal('t-ravi', 'army', 'u-3'),
]
const ROOTS: Record<string, Json> = { 'c-m1': { id: 'c-m1', threadRoot: 'c-m1', purpose: 'chat', engine: 'claude', cwd: '/work', label: 'Grill the Q3 pitch', status: 'done', startedAt: NOW - 2 * MIN, endedAt: NOW - MIN, bot: 'grill', owner: 'u-2' } }
const THREADS: Record<string, unknown[]> = { 'c-m1': [{ role: 'user', kind: 'prompt', jobId: 'c-m1', ts: NOW - 2 * MIN, text: 'Would a CFO believe we cut onboarding from 3 days to 1?' }, { role: 'assistant', kind: 'text', jobId: 'c-m1', text: 'Maybe. Show the import time.' },
  { role: 'assistant', kind: 'tool', jobId: 'c-m1', title: 'Edit', detail: '/work/pitch.md', input: JSON.stringify({ file_path: '/work/pitch.md', old_string: '3 days', new_string: '1 day' }), result: 'The file was updated', resultIsError: false, toolUseId: 'tu-1' },
  { role: 'assistant', kind: 'permission', jobId: 'c-m1', requestId: 'req-1', toolName: 'Bash', title: 'Grill wants to run a command', description: 'To count the rows', command: 'wc -l rows.csv', target: null, plan: null, suppressAlways: false, state: 'pending' }] }

let history: Json[] = HISTORY
let users = USERS
let usersAsked = 0
let phone = false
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
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' || (phone && query === '(max-width: 899px)'), media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string) => {
    const url = String(input)
    if (url === '/api/auth/me') return Response.json({ ...ME, via: 'session', user: null, terminal: true })
    if (url === '/api/users') { usersAsked++; return ME.teamMode && ME.role === 'admin' ? Response.json(users) : Response.json({ error: 'Admins only.' }, { status: 403 }) }
    if (url === '/api/history') return Response.json({ items: history })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] })
    if (url === '/api/roster') return Response.json({ pinned: [], terminals: [] })
    if (url === '/api/providers') return Response.json({ providers: [{ id: 'claude', name: 'Claude', models: [], signedIn: true }] })
    const chatId = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && chatId) return Response.json({ jobs: ROOTS[chatId] ? [ROOTS[chatId]] : [] })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) return Response.json({ messages: THREADS[thread] ?? [], versions: {}, branchPoints: [], running: false })
    if (url === '/api/jobs/c-m1/queue') return Response.json({ items: [{ id: 'q-1', text: 'and the churn numbers', queuedAt: NOW }] })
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
    test('Mine shows only the admin’s chats', () => {
      expect(scope().hidden).toBe(false)
      expect(scopeButton('mine').getAttribute('aria-pressed')).toBe('true')
      expect(mineBotKeys()).toEqual(['bot:release', 'bot:shikidan'])
      expect(mineTerminalKeys()).toEqual(['terminal:t-mine'])
      expect(groups()).toEqual([])
    })

    test('Everyone groups people by recent activity with You first when you were last active', async () => {
      await showEveryone()
      expect(scopeButton('everyone').getAttribute('aria-pressed')).toBe('true')
      expect(scopeButton('everyone').querySelector('span')!.textContent).toBe('5')
      expect(groupNames()).toEqual(['You', 'Mai Tanaka', 'Ravi Patel', 'Lena Weber', 'Tom Reyes'])
      expect(groups().map(entry => entry.querySelector('.sb-person-role')!.textContent)).toEqual(['Admin', 'Biz', 'Dev', 'Removed', 'PO'])
      expect(groups().map(entry => entry.querySelector('.sb-person-ini')!.textContent)).toEqual(['AS', 'MT', 'RP', 'LW', 'TR'])
      expect(mineBotKeys()).toEqual([])
      expect(localStorage.getItem('skd.roster.scope.u-1')).toBe('everyone')
      expect(rowNames('Mai Tanaka')).toEqual(['Biz grill bot', 'Pricing explainer', 'Shiki'])
      expect(groupRows('Mai Tanaka')[0]!.querySelector('.sb-person-row-preview')!.textContent).toBe('Working… · 1m')
      expect(groupRows('Mai Tanaka')[1]!.querySelector('.sb-person-row-preview')!.textContent).toBe('The renewal draft is ready · 3h')
      expect(group('Mai Tanaka').querySelector('.sb-person-count')!.textContent).toBe('3')
    })

    test('groups start as drawn: You closed, the next three people open, the rest closed', () => {
      expect(openNames()).toEqual(['Mai Tanaka', 'Ravi Patel', 'Lena Weber'])
      expect(groupRows('You')).toHaveLength(0)
      expect(groupRows('Tom Reyes')).toHaveLength(0)
      expect(localStorage.getItem('skd.roster.open.u-1.u-4')).toBeNull()
    })

    test('the open groups stay put when activity reorders the list', async () => {
      history = HISTORY.map(item => item.id === 'c-t1' ? { ...item, updatedAt: NOW } : item)
      await repoll()
      expect(groupNames()).toEqual(['Tom Reyes', 'You', 'Mai Tanaka', 'Ravi Patel', 'Lena Weber'])
      expect(openNames()).toEqual(['Mai Tanaka', 'Ravi Patel', 'Lena Weber'])
      history = HISTORY
      await repoll()
    })

    test('a group shows 3 rows and Show N more', async () => {
      expect(group('Ravi Patel').querySelector('.sb-person-count')!.textContent).toBe('10')
      expect(groupRows('Ravi Patel')).toHaveLength(3)
      const more = group('Ravi Patel').querySelector<HTMLButtonElement>('.sb-person-more')!
      expect(more.textContent).toBe('Show 7 more')
      more.click()
      await flush()
      expect(groupRows('Ravi Patel')).toHaveLength(10)
      expect(group('Ravi Patel').querySelector('.sb-person-more')).toBeNull()
      expect(rowNames('Ravi Patel')).toContain('army')
    })

    test('a live dot marks a person whose bot is answering', () => {
      expect(groups().filter(entry => entry.querySelector('.sb-person-live') !== null).map(entry => entry.querySelector('.sb-person-name')!.textContent)).toEqual(['Mai Tanaka'])
    })

    test('a removed person’s group is marked Removed', () => {
      expect(group('Lena Weber').querySelector('.sb-person-role')!.textContent).toBe('Removed')
      expect(rowNames('Lena Weber')).toEqual(['Removed bot'])
      expect(groupRows('Lena Weber')[0]!.querySelector('.sb-person-row-preview')!.textContent).toBe('RFP answers draft · 6h')
    })

    test('a group collapses and stays collapsed', async () => {
      groupHead('Mai Tanaka').click()
      await flush()
      expect(groupHead('Mai Tanaka').getAttribute('aria-expanded')).toBe('false')
      expect(groupRows('Mai Tanaka')).toHaveLength(0)
      expect(localStorage.getItem('skd.roster.open.u-1.u-2')).toBe('0')
      await repoll()
      expect(groupRows('Mai Tanaka')).toHaveLength(0)
      groupHead('Mai Tanaka').click()
      await flush()
      expect(groupRows('Mai Tanaka')).toHaveLength(3)
      expect(localStorage.getItem('skd.roster.open.u-1.u-2')).toBe('1')
    })

    test('a bot named like markup renders as text in Everyone', () => {
      expect(list().querySelector('img')).toBeNull()
      expect(rowNames('Ravi Patel')).toContain(XSS)
    })

    test('opening Mai’s chat from Everyone is read-only', async () => {
      groupRows('Mai Tanaka')[0]!.click()
      await flush(30)
      expect(opened.at(-1)).toBe('c-m1')
      expect(groupRows('Mai Tanaka')[0]!.classList.contains('sel')).toBe(true)
      const notice = byId('chat-notice')
      expect(notice.hidden).toBe(false)
      expect(notice.querySelector('.chat-notice-text > strong')!.textContent).toBe('Mai Tanaka’s chat')
      expect(notice.querySelector('.chat-notice-text > span')!.textContent).toBe('You can read it. Only Mai can reply.')
      expect(notice.querySelector('#chat-notice-spirit use')!.getAttribute('href')).toBe('#eye-icon')
      expect(byId('chat-notice-new').hidden).toBe(true)
      expect(doc.querySelector<HTMLElement>('.composer')!.hidden).toBe(true)
      expect(doc.querySelector('.msg.assistant time')!.textContent).toMatch(/^Mai Tanaka · /)
      expect(doc.body.dataset.chatOwner).toBe('u-2')
    })

    test('someone else’s chat offers no answer to a permission, no queued × and no Undo this edit', async () => {
      groupRows('Mai Tanaka')[0]!.click()
      await flush(30)
      const card = doc.querySelector('.chat-perm')!
      expect(card).not.toBeNull()
      expect(card.querySelectorAll('.chat-perm-actions button')).toHaveLength(0)
      expect(card.querySelector('.chat-perm-note')!.textContent).toBe('Nothing runs until Mai chooses')
      expect(byId('queued').querySelector('.queued-row')).not.toBeNull()
      expect(byId('queued').querySelector('.queued-x')).toBeNull()
      const edit = doc.querySelector<HTMLDetailsElement>('.tool-row[data-kind="edit"]')!
      edit.open = true
      edit.dispatchEvent(new window.Event('toggle'))
      expect(doc.querySelector('.diff-undo')).toBeNull()
      expect(doc.querySelector('.diff-open')).not.toBeNull()
    })

    test('on a phone only the group holding the open chat starts open', async () => {
      localStorage.removeItem('skd.roster.open.u-1.u-2')
      phone = true
      await repoll()
      expect(openNames()).toEqual(['Mai Tanaka'])
      phone = false
      await repoll()
      expect(openNames()).toEqual(['Mai Tanaka', 'Ravi Patel', 'Lena Weber'])
    })

    test('reading someone else’s chat with a bot you also use leaves Mine unselected', async () => {
      groupRows('Mai Tanaka')[2]!.click()
      await flush(30)
      expect(opened.at(-1)).toBe('c-m4')
      await showMine()
      expect(list().querySelector('.sb-row.sel')).toBeNull()
      await showEveryone()
      expect(groupRows('Mai Tanaka')[2]!.classList.contains('sel')).toBe(true)
      groupRows('Mai Tanaka')[0]!.click()
      await flush(30)
    })

    test('the N chats menu of someone else’s chat keeps Export only', async () => {
      const chats = byId('chat-chats')
      expect(chats.hidden).toBe(false)
      expect(chats.textContent).toBe('2 chats')
      chats.click()
      await flush()
      const items = [...doc.querySelectorAll<HTMLElement>('.chats-menu .chats-item')]
      expect(items.map(entry => entry.dataset.id)).toEqual(['c-m1', 'c-m3'])
      items[0]!.querySelector<HTMLButtonElement>('.chats-more')!.click()
      await flush()
      expect([...doc.querySelectorAll('.row-menu [role="menuitem"]')].map(entry => entry.textContent)).toEqual(['Export as Markdown'])
      chats.click()
      await flush()
    })

    test('the phone ⋯ on someone else’s chat keeps Export only, as the server refuses their delete', async () => {
      dispatchEvent(new window.CustomEvent('quiet:screen', { detail: 'conversation' }))
      doc.querySelector<HTMLElement>('[data-screen-actions]')!.click()
      await flush()
      expect([...doc.querySelectorAll('.row-menu [role="menuitem"]')].map(entry => entry.textContent)).toEqual(['Export as Markdown'])
      doc.body.click()
      await flush()
    })

    test('a new chat leaves the read-only notice behind', async () => {
      dispatchEvent(new window.Event('quiet:new-chat'))
      await flush()
      expect(byId('chat-notice').hidden).toBe(true)
      expect(doc.body.dataset.chatOwner).toBeUndefined()
      expect(byId('chat-notice-new').hidden).toBe(false)
    })

    test('Everyone with nobody else', async () => {
      history = HISTORY.filter(item => item.owner === 'u-1')
      await repoll()
      expect(groupNames()).toEqual(['You'])
      expect(list().querySelector('.sb-person-empty')!.textContent).toBe('No one else has chats yet.')
      history = HISTORY
      await repoll()
    })

    test('someone added elsewhere gets their name once their chat shows up, and focus refetches people', async () => {
      await showEveryone()
      const asked = usersAsked
      users = { ...USERS, users: [...USERS.users, person('u-9', 'Nora Lin', 'biz')] }
      history = [...HISTORY, chat('c-n1', 'First chat', NOW, 'u-9')]
      await repoll()
      await repoll()
      await Bun.sleep(400)
      await flush()
      expect(groupNames()).toContain('Nora Lin')
      expect(usersAsked).toBe(asked + 1)
      users = { ...users, users: users.users.map(entry => entry.id === 'u-4' ? { ...entry, role: 'dev' } : entry) }
      window.dispatchEvent(new window.Event('focus'))
      window.dispatchEvent(new window.Event('focus'))
      await Bun.sleep(400)
      await flush()
      expect(usersAsked).toBe(asked + 2)
      expect(group('Tom Reyes').querySelector('.sb-person-role')!.textContent).toBe('Dev')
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
}
