import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'
import Sortable from 'sortablejs'

import { PHONE_TERMINAL_QUERY } from '../client/shared'
import { ShellPage } from '../server/views/shell'
import { SCREEN_LINK } from '../server/views/screen-link'

const page = ShellPage({ workspaceDir: '/work' })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

const NOW = Date.now()
const MIN = 60_000
const DAY = 86_400_000
const chat = (id: string, title: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({ kind: 'chat', id, title, updatedAt, project: null, running: false, agents: [], ...extra })
const history = [
  chat('c-rel-new', 'Drafting release notes', NOW - MIN, { bot: 'release', running: true }),
  chat('c-legacy', 'Legacy chat', NOW - 2 * 60 * MIN),
  chat('c-waiting', 'Waiting on a failed agent', NOW - 3 * DAY, { agents: [{ id: 'j1', label: 'fix', status: 'failed', chatId: 'c-waiting', startedAt: NOW - 3 * DAY, landedAt: null, stoppedAt: null, reviewOf: null }] }),
  chat('c-rel-old', 'Old release chat', NOW - 2 * DAY, { bot: 'release' }),
  chat('c-dev', 'Import handles 40k rows.', NOW - 2 * DAY - MIN, { bot: 'super-dev' }),
  chat('c-churn', 'Churn reasons', NOW - 5 * DAY, { bot: 'churn' }),
  chat('c-gone', 'Ask the old bot', NOW - 6 * DAY, { bot: 'deleted-bot' }),
  { kind: 'terminal', id: 't1', title: 'kchat', updatedAt: NOW - 3 * MIN, cwd: '/work/kchat', engine: 'claude', sessionId: null, live: true },
  { kind: 'terminal', id: 't-old', title: 'army', updatedAt: NOW - 3 * 60 * MIN, cwd: '/work/army', engine: 'codex', sessionId: null, live: false },
]
const bot = (id: string, name: string, kind: string, look: [string, string], unavailable = false, usable = !unavailable) => ({ id, name, description: `${name} does its job`, kind, look: { kind: look[0], palette: look[1] }, unavailable: unavailable ? 'This bot is no longer available' : null, usable })
const bots = [
  bot('shikidan', 'Shikidan', 'preset', ['mochi', 'lilac']),
  bot('release', 'Release captain', 'preset', ['tama', 'lilac']),
  bot('super-dev', 'Super Dev', 'general', ['hoshi', 'sky']),
  bot('churn', 'Churn analyst', 'personal', ['kumo', 'mint'], true),
  bot('dev-only', 'Dev helper', 'preset', ['ofuda', 'peach'], false, false),
]
let historyReply: () => Response = () => Response.json({ items: history })
let workerMessage: (event: { data: unknown }) => void = () => {}
let botsReply: () => Response = () => Response.json({ bots, recent: [], lastBotId: null })
let rosterReply: () => Response = () => Response.json({ pinned: [] })
let rosterSave: (body: unknown) => Response | Promise<Response> = (body) => Response.json(body)
const rosterPuts: unknown[] = []
const toasts: unknown[] = []
const opened: unknown[] = []
const phoneMedia = { matches: true, media: PHONE_TERMINAL_QUERY, addEventListener() {}, removeEventListener() {} }
const flush = async (times = 6): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const list = (): HTMLElement => byId('sidebar-list')
const row = (key: string): HTMLElement => list().querySelector<HTMLElement>(`.sb-row[data-key="${key}"]`)!
const botKeys = (): string[] => [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="bot"]')].map(element => element.dataset.key!)
const section = (label: string): HTMLElement => [...list().querySelectorAll<HTMLElement>('.sb-day')].find(head => head.firstChild?.textContent === label)!
const spirit = (key: string): Element => row(key).querySelector('shiki-spirit')!

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => query === PHONE_TERMINAL_QUERY ? phoneMedia : { matches: false, media: query, addEventListener() {}, removeEventListener() {} },
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => { workerMessage = listener } } } })
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url) === '/api/history') return historyReply()
    if (String(url) === '/api/bots') return botsReply()
    if (String(url) === '/api/roster' && init?.method === 'PUT') { const body: unknown = JSON.parse(String(init.body)); rosterPuts.push(body); return rosterSave(body) }
    if (String(url) === '/api/roster') return rosterReply()
    if (String(url).startsWith('/api/jobs/c-missing/thread')) return new Response('gone', { status: 404 })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:open-chat', (event) => opened.push((event as CustomEvent).detail))
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/sidebar')
  await import('../client/attention')
  await import('../client/chat')
  await flush()
})

test('the roster starts open from 900px and on phone without a chat in the URL', async () => {
  const { rosterStartsOpen } = await import('../client/roster')
  expect(page).toContain('<div class="sb-shell" id="sb-shell">')
  expect(byId('sb-shell').classList.contains('collapsed')).toBe(false)
  expect(doc.querySelector('.canvas')!.hasAttribute('inert')).toBe(true)
  expect(rosterStartsOpen(true, new URL('http://x/'))).toBe(true)
  expect(rosterStartsOpen(true, new URL('http://x/?chat=c1'))).toBe(false)
  expect(rosterStartsOpen(true, new URL('http://x/?terminal=t1#terminal'))).toBe(false)
  expect(rosterStartsOpen(false, new URL('http://x/?chat=c1'))).toBe(true)
  expect(byId('phone-sessions').getAttribute('aria-expanded')).toBe('true')
  expect(byId('sidebar').contains(doc.activeElement)).toBe(false)
})

test('on a phone a link that opens a screen closes the roster before the first paint', async () => {
  const { rosterStartsOpen } = await import('../client/roster')
  const early = page.slice(page.indexOf('<div class="sb-shell" id="sb-shell">'), page.indexOf('<aside id="sidebar"'))
  expect(early).toContain(`matchMedia('${PHONE_TERMINAL_QUERY}')`)
  expect(early).toContain(JSON.stringify(SCREEN_LINK))
  expect(early).toContain("classList.add('collapsed')")
  for (const link of ['/?chat=c1', '/?terminal=t1#terminal', '/#terminal', '/#queue', '/?job=j1', '/?screen=studio']) expect(rosterStartsOpen(true, new URL(link, 'http://x')), link).toBe(false)
  for (const link of ['/', '/#', '/?theme=dark', '/#queued', '/?screen=other']) expect(rosterStartsOpen(true, new URL(link, 'http://x')), link).toBe(true)
})

test('chats are grouped under their bot', () => {
  expect(botKeys()).toEqual(['bot:release', 'bot:shikidan', 'bot:super-dev', 'bot:churn', 'bot:deleted-bot'])
  expect(section('Bots').querySelector('span')?.textContent).toBe('5')
  const release = row('bot:release')
  expect(release.querySelector('.sb-t')?.textContent).toBe('Release captain')
  expect(release.querySelector('time')?.textContent).toBe('1m')
  expect(release.querySelector('.sb-pv')?.textContent).toBe('Drafting release notes')
  expect(release.getAttribute('style')).toContain('--tone: var(--tone-lilac)')
  expect(spirit('bot:release').getAttribute('kind')).toBe('tama')
  expect(spirit('bot:release').getAttribute('size')).toBe('34')
})

test('chats without a bot sit under Shikidan', () => {
  const shikidan = row('bot:shikidan')
  expect(shikidan.querySelector('.sb-t')?.textContent).toBe('Shikidan')
  expect(shikidan.querySelector('.sb-pv')?.textContent).toBe('Legacy chat')
  expect(shikidan.querySelector('time')?.textContent).toBe('2h')
})

test('a general bot shows the General badge before its last line', () => {
  const dev = row('bot:super-dev')
  expect(dev.querySelector('.sb-badge')?.textContent).toBe('General')
  expect(dev.querySelector('.sb-pv')?.textContent).toBe('Import handles 40k rows.')
  expect(dev.querySelector('time')?.textContent).toBe('2d')
})

test('a bot with an unavailable preset shows the No longer available badge', () => {
  const churn = row('bot:churn')
  expect(churn.hasAttribute('data-off')).toBe(true)
  expect(churn.querySelector('.sb-t')?.textContent).toBe('Churn analyst')
  expect(churn.querySelector('.sb-l2 use')?.getAttribute('href')).toBe('#lock-icon')
  expect(churn.querySelector('.sb-pv')?.textContent).toBe('No longer available')
  expect(spirit('bot:churn').getAttribute('palette')).toBe('paper')
  expect(spirit('bot:churn').getAttribute('state')).toBe('sleep')
})

test('a bot missing from both lists still shows Removed bot', () => {
  const gone = row('bot:deleted-bot')
  expect(gone.querySelector('.sb-t')?.textContent).toBe('Removed bot')
  expect(gone.hasAttribute('data-off')).toBe(true)
  expect(gone.querySelector('.sb-pv')?.textContent).toBe('No longer available')
  expect(spirit('bot:deleted-bot').getAttribute('kind')).toBe('mochi')
  expect(spirit('bot:deleted-bot').getAttribute('palette')).toBe('paper')
  expect(spirit('bot:deleted-bot').getAttribute('state')).toBe('sleep')
})

test('a running chat shows the thinking spirit', () => {
  expect(spirit('bot:release').getAttribute('state')).toBe('thinking')
  expect(spirit('bot:release').hasAttribute('calm')).toBe(false)
  expect(spirit('bot:super-dev').getAttribute('state')).toBe('idle')
  expect(spirit('bot:super-dev').hasAttribute('calm')).toBe(true)
})

test('the roster shows no Groups section', () => {
  expect(section('Groups')).toBeUndefined()
  expect(list().textContent).not.toContain('Groups')
  expect(list().getAttribute('aria-label')).toBe('Bots and terminals')
  expect([...list().querySelectorAll('.sb-day')].map(head => head.firstChild?.textContent)).toEqual(['Bots', 'Terminals'])
})

test('Terminals section lists open terminals', () => {
  const terminals = section('Terminals')
  expect(terminals.querySelector('span')?.textContent).toBe('2')
  const rows = [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="terminal"]')]
  expect(rows.map(element => element.dataset.key)).toEqual(['terminal:t1', 'terminal:t-old'])
  expect(rows.map(element => element.querySelector('.sb-pv')?.textContent)).toEqual(['Claude Code · live', 'Codex · ended'])
  expect(rows[0]!.querySelector('.sb-t')?.textContent).toBe('kchat')
  expect(rows[0]!.querySelector('.sb-tile use')?.getAttribute('href')).toBe('#terminal-icon')
  expect(rows[0]!.closest('.sb-item')?.querySelector('.sb-morph')).not.toBeNull()
})

test('a bot row opens its latest chat', () => {
  opened.length = 0
  const release = row('bot:release')
  expect(release.getAttribute('href')).toBe('?chat=c-rel-new')
  release.click()
  expect(opened).toEqual(['c-rel-new'])
})

test('the number keys open the rows top to bottom: bots, then terminals', () => {
  opened.length = 0
  doc.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: '2', code: 'Digit2', metaKey: true, bubbles: true, cancelable: true }))
  expect(opened).toEqual(['c-legacy'])
})

test('the open chat selects its bot row, even an older chat of that bot', async () => {
  byId('conversation').hidden = false
  dispatchEvent(new window.CustomEvent('quiet:chat-open', { detail: 'c-rel-old' }))
  await flush()
  expect(row('bot:release').classList.contains('sel')).toBe(true)
  expect(row('bot:release').getAttribute('aria-current')).toBe('page')
  expect(list().querySelectorAll('.sb-row.sel')).toHaveLength(1)
})

test('a failed bots refresh keeps the last known names', async () => {
  botsReply = () => new Response('down', { status: 500 })
  dispatchEvent(new window.CustomEvent('quiet:chat-open', { detail: 'c-rel-new' }))
  await flush()
  expect(row('bot:release').querySelector('.sb-t')?.textContent).toBe('Release captain')
  expect(row('bot:churn').querySelector('.sb-t')?.textContent).toBe('Churn analyst')
})

test('the footer lists Bots, Connectors, Marketplace and the account row, in that order, and so does the rail', () => {
  const foot = doc.querySelector('.sb-foot')!
  expect([...foot.children].map(child => child.id)).toEqual(['open-bots', 'open-connectors', 'open-marketplace', 'open-settings'])
  expect(byId('open-bots').dataset.show).toBe('bots')
  expect(byId('open-connectors').textContent).toBe('Connectors')
  expect(byId('open-marketplace').textContent).toBe('Marketplace')
  expect(byId('open-marketplace').querySelector('use')?.getAttribute('href')).toBe('#store-icon')
  expect(doc.getElementById('all-history')).toBeNull()
  const rail = [...doc.querySelectorAll<HTMLElement>('.sb-strip .sb-icon')].map(icon => icon.dataset.click ?? icon.dataset.dialog)
  expect(rail.slice(-4)).toEqual(['open-bots', 'open-connectors', 'open-marketplace', 'settings'])
  expect(byId('open-settings').dataset.dialog).toBe('settings')
  expect(byId('open-settings').querySelector('small')?.textContent).toBe('Admin')
})

test('the Bots footer row shows the bots view', () => {
  byId('open-bots').click()
  expect(byId('bots').hidden).toBe(false)
  expect(byId('conversation').hidden).toBe(true)
})

test('collapsed, the rail shows the first five bots as their spirits', () => {
  byId('sb-shell').classList.add('collapsed')
  dispatchEvent(new window.Event('quiet:sidebar-toggle'))
  const minis = [...byId('sidebar-mini').querySelectorAll<HTMLElement>('.sb-mini[data-kind="bot"]')]
  expect(minis.map(mini => mini.dataset.key)).toEqual(['bot:release', 'bot:shikidan', 'bot:super-dev', 'bot:churn', 'bot:deleted-bot'])
  expect(minis[0]!.getAttribute('title')).toBe('Release captain')
  expect(minis[0]!.querySelector('shiki-spirit')?.getAttribute('size')).toBe('32')
  expect(byId('sidebar-mini').querySelector('[data-kind="terminal"]')).toBeNull()
})

const refresh = async (): Promise<void> => {
  dispatchEvent(new window.CustomEvent('quiet:chat-open', { detail: 'c-rel-new' }))
  await flush()
}
const reconnecting = (): Element | null => list().querySelector('.sb-reconnecting')

test('a failed refresh keeps the last roster and shows Reconnecting…', async () => {
  byId('sb-shell').classList.remove('collapsed')
  botsReply = () => Response.json({ bots, recent: [], lastBotId: null })
  await refresh()
  const before = botKeys()
  expect(reconnecting()).toBeNull()
  historyReply = () => new Response('down', { status: 503 })
  await refresh()
  expect(botKeys()).toEqual(before)
  expect(reconnecting()?.textContent).toBe('Reconnecting…')
  expect(section('Bots').nextElementSibling).toBe(reconnecting())
  historyReply = () => Response.json({ items: history })
  await refresh()
  expect(reconnecting()).toBeNull()
  botsReply = () => new Response('down', { status: 500 })
  await refresh()
  expect(botKeys()).toEqual(before)
  expect(reconnecting()?.textContent).toBe('Reconnecting…')
  botsReply = () => Response.json({ bots, recent: [], lastBotId: null })
  await refresh()
  expect(reconnecting()).toBeNull()
})

test('with no chats the presets for the role are listed with Chat', async () => {
  historyReply = () => Response.json({ items: history.filter(item => item.kind !== 'chat') })
  await refresh()
  const presets = [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="preset"]')]
  expect(presets.map(element => element.dataset.key)).toEqual(['preset:shikidan', 'preset:release'])
  expect(botKeys()).toEqual([])
  expect(section('Bots').lastElementChild?.textContent).toBe('2')
  const release = presets[1]!
  expect(release.tagName).toBe('DIV')
  expect(release.querySelector('.sb-t')?.textContent).toBe('Release captain')
  expect(release.querySelector('.sb-pv')?.textContent).toBe('Release captain does its job')
  expect(release.querySelector('time')).toBeNull()
  expect(release.querySelector('shiki-spirit')?.getAttribute('kind')).toBe('tama')
  expect(release.querySelector('shiki-spirit')?.getAttribute('size')).toBe('34')
  expect(release.querySelector('button.sb-chat')?.textContent).toBe('Chat')
  expect(release.title).toBe('Release captain\nRelease captain does its job')
  expect(list().querySelector('[data-key="preset:dev-only"]')).toBeNull()
  expect(list().querySelector('[data-key="preset:super-dev"]')).toBeNull()
})

test('Chat dispatches quiet:pick-bot and opens New chat', async () => {
  const events: string[] = []
  addEventListener('quiet:new-chat', () => events.push('new-chat'))
  addEventListener('quiet:pick-bot', (event) => events.push(`pick:${(event as CustomEvent<{ botId: string }>).detail.botId}`))
  byId('conversation').hidden = false
  list().querySelector<HTMLElement>('[data-key="preset:release"] .sb-chat')!.click()
  expect(events).toEqual(['new-chat', 'pick:release'])
  expect(byId('welcome').hidden).toBe(false)
})

test('Needs your OK follows the chat the row opens: an older waiting chat shows nothing, a waiting latest chat shows the badge', async () => {
  historyReply = () => Response.json({ items: history })
  await refresh()
  expect(row('bot:shikidan').querySelector('.sb-badge')).toBeNull()
  const failed = { id: 'j2', label: 'fix', status: 'failed', chatId: 'c-legacy', startedAt: NOW - MIN, landedAt: null, stoppedAt: null, reviewOf: null }
  historyReply = () => Response.json({ items: history.map(item => item.id === 'c-legacy' ? { ...item, agents: [failed] } : item) })
  await refresh()
  const shikidan = row('bot:shikidan')
  expect(shikidan.querySelector('.sb-badge')?.textContent).toBe('Needs your OK')
  expect(shikidan.querySelector('.sb-badge')?.hasAttribute('data-needs')).toBe(true)
  expect(shikidan.querySelector('.sb-pv')?.textContent).toBe('Legacy chat')
  expect(row('bot:super-dev').querySelector('.sb-badge')?.textContent).toBe('General')
  expect(row('bot:release').querySelector('.sb-badge')).toBeNull()
  historyReply = () => Response.json({ items: history })
  await refresh()
})

test('a time-only change keeps the focused row element and an armed button', async () => {
  const focused = row('bot:super-dev')
  const remove = list().querySelector<HTMLButtonElement>('.sb-item .sb-morph')!
  focused.focus()
  remove.click()
  expect(remove.dataset.armed).toBe('true')
  const dev = history.find(item => item.id === 'c-dev')!
  dev.updatedAt = NOW - 3 * DAY - MIN
  await refresh()
  expect(row('bot:super-dev')).toBe(focused)
  expect(doc.activeElement).toBe(focused)
  expect(focused.querySelector('time')?.textContent).toBe('3d')
  expect(list().querySelector('.sb-item .sb-morph')).toBe(remove)
  expect(remove.dataset.armed).toBe('true')
})

test('opening a screen in code closes the roster on phone and leaves desktop alone', async () => {
  const shell = byId('sb-shell')
  const open = (): void => { shell.classList.remove('collapsed') }
  const openers: Array<[string, () => void]> = [
    ['quiet:show', () => dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'queue' }))],
    ['quiet:open-chat', () => dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-dev' }))],
    ['quiet:agent-open', () => dispatchEvent(new window.CustomEvent('quiet:agent-open', { detail: { jobId: 'j1' } }))],
    ['mc:open', () => workerMessage({ data: { type: 'mc:open', link: '/#queue' } })],
  ]
  for (const [name, fire] of openers) {
    phoneMedia.matches = true
    open()
    fire()
    await flush()
    expect(shell.classList.contains('collapsed'), `${name} on phone`).toBe(true)
    phoneMedia.matches = false
    open()
    fire()
    await flush()
    expect(shell.classList.contains('collapsed'), `${name} on desktop`).toBe(false)
  }
  phoneMedia.matches = true
})

test('Search opens History over a closed roster on phone, and leaves the desktop roster open', async () => {
  const shell = byId('sb-shell')
  for (const [phone, collapsed] of [[true, true], [false, false]] as const) {
    phoneMedia.matches = phone
    if (!byId('history').hidden) byId('search').click()
    shell.classList.remove('collapsed')
    byId('search').click()
    await flush()
    expect(shell.classList.contains('collapsed'), `phone ${phone}`).toBe(collapsed)
    expect(doc.querySelector('.canvas')!.hasAttribute('inert'), `phone ${phone}`).toBe(false)
    expect(doc.activeElement, `phone ${phone}`).toBe(byId('chat-search'))
  }
  phoneMedia.matches = true
})

test('a chat that vanished sends the owner to New chat in the background, without closing the phone roster they are using', async () => {
  const shell = byId('sb-shell')
  phoneMedia.matches = true
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-missing' }))
  shell.classList.remove('collapsed')
  await flush(12)
  expect(byId('welcome').hidden).toBe(false)
  expect(shell.classList.contains('collapsed')).toBe(false)
})


const resetRoster = async (): Promise<void> => {
  phoneMedia.matches = false
  byId('sb-shell').classList.remove('collapsed')
  historyReply = () => Response.json({ items: history })
  botsReply = () => Response.json({ bots, recent: [], lastBotId: null })
  rosterReply = () => Response.json({ pinned: [] })
  rosterSave = (body) => Response.json(body)
  rosterPuts.length = 0
  toasts.length = 0
  await refresh()
}
const pinnedKeys = (): string[] => [...list().querySelectorAll<HTMLElement>('.sb-row[data-kind="bot"]')].filter(element => element.querySelector('.sb-pin')).map(element => element.dataset.key!)
const menuItems = (): string[] => [...list().querySelectorAll<HTMLElement>('.row-menu [role="menuitem"]')].map(item => item.textContent ?? '')
const menuButton = (key: string): HTMLButtonElement => row(key).closest('.sb-item')!.querySelector<HTMLButtonElement>('.sb-menu')!
const choose = (label: string): void => { [...list().querySelectorAll<HTMLButtonElement>('.row-menu [role="menuitem"]')].find(item => item.textContent === label)!.click() }
const sortable = (): Sortable => Sortable.get(list().querySelector<HTMLElement>('.sb-bots')!)!
const sortEvent = (fields: Record<string, unknown>): Sortable.SortableEvent => fields as unknown as Sortable.SortableEvent
const startDrag = (pointer = 'mouse'): void => {
  sortable().options.onChoose?.(sortEvent({ item: list().querySelector('.sb-bots .sb-item'), originalEvent: { type: pointer === 'touch' ? 'touchstart' : 'mousedown' } }))
  sortable().options.onStart?.(sortEvent({}))
}
const tap = (element: HTMLElement): void => {
  for (const type of ['pointerdown', 'pointerup']) element.dispatchEvent(new window.Event(type, { bubbles: true }))
  element.click()
}
const endDrag = (from: number, to: number): void => {
  sortable().options.onUnchoose?.(sortEvent({}))
  sortable().options.onEnd?.(sortEvent({ oldDraggableIndex: from, newDraggableIndex: to }))
}

test('a chat of a deleted bot shows its real name as no longer available', async () => {
  await resetRoster()
  botsReply = () => Response.json({ bots, removed: [{ id: 'deleted-bot', name: 'Market research', look: { kind: 'kumo', palette: 'sky' } }], recent: [], lastBotId: null })
  await refresh()
  const gone = row('bot:deleted-bot')
  expect(gone.querySelector('.sb-t')?.textContent).toBe('Market research')
  expect(gone.hasAttribute('data-off')).toBe(true)
  expect(gone.querySelector('.sb-l2 use')?.getAttribute('href')).toBe('#lock-icon')
  expect(gone.querySelector('.sb-pv')?.textContent).toBe('No longer available')
  expect(gone.getAttribute('style')).toContain('--tone: var(--tone-paper)')
  expect(spirit('bot:deleted-bot').getAttribute('kind')).toBe('kumo')
  expect(spirit('bot:deleted-bot').getAttribute('palette')).toBe('paper')
  expect(spirit('bot:deleted-bot').getAttribute('state')).toBe('sleep')
})

test('pinned bots come first in pinned order', async () => {
  await resetRoster()
  rosterReply = () => Response.json({ pinned: ['super-dev', 'churn', 'never-heard-of'] })
  await refresh()
  expect(botKeys()).toEqual(['bot:super-dev', 'bot:churn', 'bot:release', 'bot:shikidan', 'bot:deleted-bot'])
  expect(pinnedKeys()).toEqual(['bot:super-dev', 'bot:churn'])
  expect(section('Bots').querySelector('span')?.textContent).toBe('5')
  const glyph = row('bot:super-dev').querySelector<HTMLElement>('.sb-l1 .sb-pin')!
  expect(glyph.getAttribute('title')).toBe('Pinned to top')
  expect(glyph.querySelector('use')?.getAttribute('href')).toBe('#pin-icon')
  expect(glyph.previousElementSibling?.className).toBe('sb-t')
  expect(glyph.nextElementSibling?.tagName).toBe('TIME')
  byId('sb-shell').classList.add('collapsed')
  dispatchEvent(new window.Event('quiet:sidebar-toggle'))
  expect([...byId('sidebar-mini').querySelectorAll<HTMLElement>('.sb-mini[data-kind="bot"]')].map(mini => mini.dataset.key)).toEqual(['bot:super-dev', 'bot:churn', 'bot:release', 'bot:shikidan', 'bot:deleted-bot'])
  byId('sb-shell').classList.remove('collapsed')
  dispatchEvent(new window.Event('quiet:sidebar-toggle'))
})

test('a pinned bot without chats shows and opens New chat with it', async () => {
  await resetRoster()
  botsReply = () => Response.json({ bots: [...bots, bot('docs', 'Docs gardener', 'preset', ['mochi', 'mint'])], recent: [], lastBotId: null })
  rosterReply = () => Response.json({ pinned: ['docs'] })
  await refresh()
  expect(botKeys()[0]).toBe('bot:docs')
  const docs = row('bot:docs')
  expect(docs.querySelector('.sb-t')?.textContent).toBe('Docs gardener')
  expect(docs.querySelector('.sb-pv')?.textContent).toBe('Docs gardener does its job')
  expect(docs.querySelector('time')).toBeNull()
  expect(docs.querySelector('.sb-pin')).not.toBeNull()
  expect(spirit('bot:docs').getAttribute('kind')).toBe('mochi')
  expect(list().querySelector('[data-kind="preset"]')).toBeNull()
  const events: string[] = []
  const record = (event: Event): void => { events.push(event.type === 'quiet:pick-bot' ? `pick:${(event as CustomEvent<{ botId: string }>).detail.botId}` : 'new-chat') }
  addEventListener('quiet:new-chat', record)
  addEventListener('quiet:pick-bot', record)
  opened.length = 0
  byId('conversation').hidden = false
  docs.click()
  removeEventListener('quiet:new-chat', record)
  removeEventListener('quiet:pick-bot', record)
  expect(events).toEqual(['new-chat', 'pick:docs'])
  expect(opened).toEqual([])
  expect(byId('welcome').hidden).toBe(false)
})

test('Move up/down reorders pinned rows', async () => {
  await resetRoster()
  rosterReply = () => Response.json({ pinned: ['super-dev', 'churn'] })
  await refresh()
  menuButton('bot:release').click()
  expect(menuItems()).toEqual(['Pin to top'])
  expect(menuButton('bot:release').getAttribute('aria-expanded')).toBe('true')
  doc.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  expect(list().querySelector('.row-menu')).toBeNull()
  expect(doc.activeElement).toBe(row('bot:release'))
  menuButton('bot:churn').click()
  expect(menuItems()).toEqual(['Unpin', 'Move up'])
  choose('Move up')
  expect(rosterPuts).toEqual([{ pinned: ['churn', 'super-dev'] }])
  expect(botKeys().slice(0, 3)).toEqual(['bot:churn', 'bot:super-dev', 'bot:release'])
  expect(list().querySelector('.row-menu')).toBeNull()
  expect(doc.activeElement).toBe(row('bot:churn'))
  await flush()
  row('bot:churn').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  expect(menuItems()).toEqual(['Unpin', 'Move down'])
  choose('Move down')
  expect(rosterPuts.at(-1)).toEqual({ pinned: ['super-dev', 'churn'] })
  await flush()
  row('bot:super-dev').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  expect(menuItems()).toEqual(['Unpin', 'Move down'])
  choose('Unpin')
  expect(rosterPuts.at(-1)).toEqual({ pinned: ['churn'] })
  await flush()
  menuButton('bot:release').click()
  choose('Pin to top')
  expect(rosterPuts.at(-1)).toEqual({ pinned: ['release', 'churn'] })
  await flush()
  expect(pinnedKeys()).toEqual(['bot:release', 'bot:churn'])
})

test('dropping a row in the pinned area pins it at that spot', async () => {
  await resetRoster()
  rosterReply = () => Response.json({ pinned: ['super-dev', 'churn'] })
  await refresh()
  startDrag()
  historyReply = () => Response.json({ items: [chat('c-new', 'A new bot chat', NOW, { bot: 'churn' }), ...history] })
  await refresh()
  expect(botKeys()).toEqual(['bot:super-dev', 'bot:churn', 'bot:release', 'bot:shikidan', 'bot:deleted-bot'])
  historyReply = () => Response.json({ items: history })
  let save: (response: Response) => void = () => {}
  rosterSave = () => new Promise(resolve => { save = resolve })
  endDrag(2, 1)
  expect(rosterPuts).toEqual([{ pinned: ['super-dev', 'release', 'churn'] }])
  expect(botKeys()).toEqual(['bot:super-dev', 'bot:release', 'bot:churn', 'bot:shikidan', 'bot:deleted-bot'])
  await refresh()
  expect(pinnedKeys()).toEqual(['bot:super-dev', 'bot:release', 'bot:churn'])
  save(Response.json({ pinned: ['super-dev', 'release', 'churn'] }))
  rosterReply = () => Response.json({ pinned: ['super-dev', 'release', 'churn'] })
  await refresh()
  startDrag()
  endDrag(3, 4)
  expect(rosterPuts).toHaveLength(1)
  expect(botKeys()).toEqual(['bot:super-dev', 'bot:release', 'bot:churn', 'bot:shikidan', 'bot:deleted-bot'])
})

test('dragging a pinned row below the group unpins it', async () => {
  await resetRoster()
  rosterReply = () => Response.json({ pinned: ['super-dev', 'release', 'churn'] })
  await refresh()
  startDrag()
  endDrag(0, 4)
  expect(rosterPuts).toEqual([{ pinned: ['release', 'churn'] }])
  expect(botKeys()).toEqual(['bot:release', 'bot:churn', 'bot:shikidan', 'bot:super-dev', 'bot:deleted-bot'])
  expect(row('bot:super-dev').querySelector('.sb-pin')).toBeNull()
})

test('a failed save puts the row back', async () => {
  await resetRoster()
  rosterReply = () => Response.json({ pinned: ['super-dev', 'churn'] })
  await refresh()
  rosterSave = () => Response.json({ error: 'Unknown bot release.' }, { status: 400 })
  startDrag()
  endDrag(2, 0)
  expect(botKeys()[0]).toBe('bot:release')
  await flush()
  expect(botKeys()).toEqual(['bot:super-dev', 'bot:churn', 'bot:release', 'bot:shikidan', 'bot:deleted-bot'])
  expect(toasts).toEqual(['Unknown bot release.'])
  tap(menuButton('bot:churn'))
  choose('Unpin')
  expect(pinnedKeys()).toEqual(['bot:super-dev'])
  await flush()
  expect(pinnedKeys()).toEqual(['bot:super-dev', 'bot:churn'])
  expect(toasts).toEqual(['Unknown bot release.', 'Unknown bot release.'])
})

test('a long press on a bot row opens its menu, and the tap that ends it does not open the chat', async () => {
  await resetRoster()
  opened.length = 0
  sortable().options.onChoose?.(sortEvent({ item: row('bot:release').closest('.sb-item'), originalEvent: { type: 'touchstart' } }))
  sortable().options.onUnchoose?.(sortEvent({ item: row('bot:release').closest('.sb-item') }))
  expect(menuItems()).toEqual(['Pin to top'])
  row('bot:release').click()
  expect(opened).toEqual([])
  doc.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  expect(list().querySelector('.row-menu')).toBeNull()
  sortable().options.onChoose?.(sortEvent({ item: row('bot:release').closest('.sb-item'), originalEvent: { type: 'mousedown' } }))
  sortable().options.onUnchoose?.(sortEvent({ item: row('bot:release').closest('.sb-item') }))
  expect(list().querySelector('.row-menu')).toBeNull()
})

test('the tap that ends a long press does not pick the menu item that scrolled under the finger', async () => {
  await resetRoster()
  sortable().options.onChoose?.(sortEvent({ item: row('bot:release').closest('.sb-item'), originalEvent: { type: 'touchstart' } }))
  sortable().options.onUnchoose?.(sortEvent({ item: row('bot:release').closest('.sb-item') }))
  choose('Pin to top')
  expect(menuItems()).toEqual(['Pin to top'])
  expect(rosterPuts).toEqual([])
  doc.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  expect(list().querySelector('.row-menu')).toBeNull()
})

test('a repaint waits while a finger is held on a bot row, so a long press keeps its row', async () => {
  await resetRoster()
  const held = row('bot:release')
  held.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  historyReply = () => Response.json({ items: [chat('c-new', 'A new bot chat', NOW, { bot: 'churn' }), ...history] })
  await refresh()
  expect(row('bot:release')).toBe(held)
  held.dispatchEvent(new window.Event('pointerup', { bubbles: true }))
  await flush()
  expect(row('bot:release')).not.toBe(held)
  expect(botKeys()[0]).toBe('bot:churn')
})

test('on a phone, tapping Search while History is open closes a reopened roster and shows the welcome screen', async () => {
  phoneMedia.matches = true
  const shell = byId('sb-shell')
  if (!byId('history').hidden) byId('search').click()
  byId('new-chat').click()
  byId('search').click()
  await flush()
  expect(byId('history').hidden).toBe(false)
  expect(shell.classList.contains('collapsed')).toBe(true)
  byId('phone-sessions').click()
  expect(shell.classList.contains('collapsed')).toBe(false)
  byId('search').click()
  await flush()
  expect(shell.classList.contains('collapsed')).toBe(true)
  expect(byId('welcome').hidden).toBe(false)
  expect(byId('history').hidden).toBe(true)
})
