import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'
import { join } from 'node:path'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document
const quiet = await Bun.file(join(import.meta.dir, '../public/quiet.css')).text()

type Fixture = { id: string; name: string; kind: string; look: [string, string]; engine: string; model: string | null; power: string; projects?: string[]; web?: boolean; presetId?: string; canAsk?: string[]; instructions?: string; usable?: boolean }
const bot = (fixture: Fixture) => ({
  id: fixture.id, name: fixture.name, description: `${fixture.name} helps`, kind: fixture.kind, ownerId: 'owner', presetId: fixture.presetId ?? null, look: { kind: fixture.look[0], palette: fixture.look[1] },
  engine: fixture.engine, model: fixture.model, allowedModels: [], instructions: fixture.instructions ?? '', starters: [], tools: { read: false, edit: false, web: fixture.web ?? false }, projects: fixture.projects ?? [],
  roles: ['admin'], canAsk: fixture.canAsk ?? [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, power: fixture.power, usable: fixture.usable ?? true, unavailable: null,
})
const bots = [
  bot({ id: 'shikidan', name: 'Shikidan', kind: 'preset', look: ['mochi', 'lilac'], engine: 'claude', model: null, power: 'full' }),
  bot({ id: 'dev-builder', name: 'Dev builder', kind: 'preset', look: ['kitsune', 'lilac'], engine: 'codex', model: 'gpt-5.6-sol', power: 'full', projects: ['/work/army', '/work/kchat'] }),
  bot({ id: 'review-buddy', name: 'Review buddy', kind: 'personal', look: ['mochi', 'sky'], engine: 'claude', model: 'opus', power: 'read', projects: ['/work/kchat'], presetId: 'dev-preset' }),
  bot({ id: 'test-triage', name: 'Test triage', kind: 'personal', look: ['hoshi', 'mint'], engine: 'glm', model: 'glm-5.3[1m]', power: 'read', projects: ['/work/army'], presetId: 'dev-preset' }),
  bot({ id: 'dev-preset', name: 'Dev preset', kind: 'preset', look: ['ofuda', 'sky'], engine: 'claude', model: 'opus', power: 'read', projects: ['/work/kchat', '/work/army'] }),
  bot({ id: 'super-dev', name: 'Super Dev', kind: 'general', look: ['hoshi', 'lilac'], engine: 'claude', model: 'opus', power: 'read', projects: ['/work/kchat', '/work/army'] }),
  bot({ id: 'market', name: 'Market research', kind: 'general', look: ['kumo', 'sky'], engine: 'glm', model: 'glm-5.3[1m]', power: 'talk', web: true }),
  bot({ id: 'biz-grill', name: 'Biz grill bot', kind: 'personal', look: ['kitsune', 'peach'], engine: 'claude', model: 'sonnet', power: 'talk', presetId: 'biz-preset', canAsk: ['super-dev', 'market'], instructions: 'Act as a tough, fair buyer. Keep each answer short.' }),
  bot({ id: 'biz-preset', name: 'Biz preset', kind: 'preset', look: ['ofuda', 'sakura'], engine: 'claude', model: 'sonnet', power: 'talk' }),
  bot({ id: 'hidden', name: 'Hidden helper', kind: 'preset', look: ['tama', 'mint'], engine: 'claude', model: null, power: 'read', usable: false }),
]
const armyTalk = bot({ id: 'army-talk', name: 'Army talk', kind: 'preset', look: ['tama', 'sky'], engine: 'claude', model: 'sonnet', power: 'talk', projects: ['/work/army'] })
const feed = { bots, recent: ['dev-builder', 'review-buddy', 'super-dev', 'market'], lastBotId: 'dev-builder', removed: [{ id: 'gone', name: 'Old helper', look: { kind: 'kumo', palette: 'mint' } }] }
const providers = [{ id: 'claude', name: 'Claude', models: [], signedIn: true }, { id: 'codex', name: 'Codex', models: [], signedIn: false }, { id: 'glm', name: 'GLM', models: [], signedIn: true }]
const roots: Record<string, Record<string, unknown>> = {
  'c-old': { id: 'c-old', threadRoot: 'c-old', purpose: 'chat', engine: 'claude', cwd: '/work', label: 'Old chat', status: 'done' },
  'c-gone': { id: 'c-gone', threadRoot: 'c-gone', purpose: 'chat', engine: 'claude', cwd: '/work', label: 'Gone', status: 'done', bot: 'gone' },
  'c-lost': { id: 'c-lost', threadRoot: 'c-lost', purpose: 'chat', engine: 'claude', cwd: '/work', label: 'Lost', status: 'done', bot: 'never-saved' },
}
const posts: Array<{ url: string; body: Record<string, unknown> }> = []
const HOME_SET = (): Response => Response.json({ ok: true, path: '/work' })
let served: typeof feed = feed
let chatHome: () => Response | Promise<Response> = HOME_SET
const toasts: unknown[] = []
const views: unknown[] = []
const terminals: unknown[] = []
const flush = async (times = 8): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const chip = (): HTMLButtonElement => byId('bot-chip') as HTMLButtonElement
const menu = (): HTMLElement => byId('bot-menu')
const search = (): HTMLInputElement => byId('bot-search') as HTMLInputElement
const message = (): HTMLTextAreaElement => byId('message') as HTMLTextAreaElement
const groups = (): Record<string, string[]> => {
  const shown: Record<string, string[]> = {}
  let label = ''
  for (const node of byId('bot-list').children) {
    if (node.classList.contains('group-label')) { label = node.textContent ?? ''; shown[label] = [] }
    else if (node.classList.contains('bot-row')) shown[label]!.push(node.querySelector('.bot-name')!.textContent!)
  }
  return shown
}
const rowOf = (name: string): HTMLButtonElement => [...byId('bot-list').querySelectorAll<HTMLButtonElement>('.bot-row')].find(row => row.querySelector('.bot-name')?.textContent === name)!
const key = (target: Element, name: string): KeyboardEvent => {
  const event = new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}
const type = (text: string): void => {
  search().value = text
  search().dispatchEvent(new window.Event('input', { bubbles: true }))
}
const sendBots = (payload: unknown): void => { dispatchEvent(new window.CustomEvent('quiet:bots', { detail: payload })) }
const newChat = (): void => byId('new-chat').click()
const tagChip = (): HTMLButtonElement => byId('project-chip') as HTMLButtonElement
const tagName = (): string => tagChip().querySelector('.project-chip-name')?.textContent ?? ''
const projectRow = (label: string): HTMLButtonElement => [...byId('project-menu').querySelectorAll<HTMLButtonElement>('.row')].find(row => row.querySelector('span')?.firstChild?.textContent === label)!
const projectRows = (): string[] => [...byId('project-menu').querySelectorAll('.row')].map(row => row.querySelector('span')?.firstChild?.textContent ?? '')
const chipName = (): string => chip().querySelector('.bot-chip-name')?.textContent ?? chip().textContent ?? ''
const submit = async (text: string): Promise<void> => {
  message().value = text
  ;(byId('composer') as HTMLFormElement).requestSubmit()
  await flush(12)
}

beforeAll(async () => {
  window.localStorage.setItem('skd.shell.edit', '1')
  window.localStorage.setItem('skd.shell.project', '/work/army')
  window.localStorage.setItem('skd.term.recentCwd', JSON.stringify(['/work/kchat', '/work/sales']))
  window.localStorage.setItem('skd.shell.mode', 'plan')
  window.localStorage.setItem('skd.shell.engine', 'claude')
  window.localStorage.setItem('skd.shell.model', 'opus')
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
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/bots') return Response.json(served)
    if (url === '/api/providers') return Response.json({ providers })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url === '/api/chat/home') return chatHome()
    if (init?.method === 'POST') {
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>
      if (url === '/api/folders/missing') return Response.json({ missing: (sent.paths as string[]).filter(path => path.endsWith('/gone')) })
      posts.push({ url, body: sent })
      if (url === '/api/jobs' && sent.prompt === 'Refuse me') return Response.json({ error: 'Pick one of this bot\'s projects.' }, { status: 400 })
      const firstProject = sent.bot === undefined || sent.bot === 'shikidan' ? undefined : served.bots.find(entry => entry.id === sent.bot)?.projects[0]
      if (url === '/api/jobs') roots['c-new'] = { id: 'c-new', threadRoot: 'c-new', purpose: 'chat', engine: sent.engine, cwd: sent.cwd, label: 'New', status: 'running', bot: sent.bot ?? 'shikidan', project: sent.project ?? firstProject ?? null }
      return Response.json({ id: url === '/api/jobs' ? 'c-new' : 'turn-2' })
    }
    const chat = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && chat) return Response.json({ jobs: roots[chat] ? [roots[chat]] : [] })
    if (url.includes('/thread')) return Response.json({ messages: [], versions: {}, branchPoints: [], running: false })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  addEventListener('quiet:show', (event) => views.push((event as CustomEvent).detail))
  addEventListener('quiet:open-terminal', (event) => terminals.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

test('the composer shows the bot chip and, for the built-in bot, its project tag', () => {
  for (const gone of ['model-chip', 'model-menu', 'mode-chip', 'mode-menu', 'edit-chip', 'chip-extra', 'chip-group']) expect(doc.getElementById(gone), gone).toBeNull()
  chip().click()
  rowOf('Shikidan').click()
  const composer = byId('composer')
  expect([...composer.querySelectorAll<HTMLElement>('.chip')].filter(entry => !entry.hidden).map(entry => entry.id)).toEqual(['bot-chip', 'project-chip'])
  expect(chip().dataset.kind).toBe('bot')
  expect(chipName()).toBe('Shikidan')
  expect(chip().querySelector('shiki-spirit')?.getAttribute('kind')).toBe('mochi')
  expect(chip().querySelector('shiki-spirit')?.getAttribute('size')).toBe('20')
  expect(chip().querySelector('.bot-power use')?.getAttribute('href')).toBe('#terminal-icon')
  expect(chip().title).toBe('Full access. It can edit files and run commands.')
})

test('new chat preselects the last bot and focuses the message box', () => {
  newChat()
  expect(chip().dataset.kind).toBe('bot')
  expect(chipName()).toBe('Dev builder')
  expect(chip().getAttribute('style')).toContain('--tone: var(--tone-lilac)')
  expect(chip().getAttribute('aria-expanded')).toBe('false')
  expect(doc.activeElement).toBe(message())
})

test('when the last bot is gone, new chat picks the most recent bot still available', () => {
  sendBots({ ...feed, recent: ['review-buddy', 'super-dev'], lastBotId: null })
  newChat()
  expect(chipName()).toBe('Review buddy')
  expect(doc.activeElement).toBe(message())
  sendBots(feed)
  newChat()
  expect(chipName()).toBe('Dev builder')
})

test('search filters every group and Enter picks the first match', () => {
  chip().click()
  expect(menu().hidden).toBe(false)
  expect(chip().getAttribute('aria-expanded')).toBe('true')
  expect(byId('bot-search-field').hidden).toBe(false)
  expect(byId('bot-count').textContent).toBe('9 you can start')
  expect(byId('bot-all').textContent).toBe('All 9')
  expect(doc.activeElement).toBe(search())
  expect(groups()).toEqual({
    Recent: ['Dev builder', 'Review buddy', 'Super Dev'],
    'My bots': ['Review buddy', 'Test triage', 'Biz grill bot'],
    'Presets for Admin': ['Shikidan', 'Dev builder', 'Dev preset', 'Biz preset'],
    'General bots': ['Super Dev', 'Market research'],
  })
  expect(rowOf('Dev builder').classList.contains('current')).toBe(true)
  expect(rowOf('Dev builder').querySelector('.bot-check use')?.getAttribute('href')).toBe('#check-icon')
  const current = [...byId('bot-list').querySelectorAll('.bot-row.current')]
  expect(current).toHaveLength(1)
  expect(byId('bot-list').querySelectorAll('.bot-check use')).toHaveLength(1)
  expect(current[0]!.previousElementSibling?.textContent).toBe('Recent')
  expect(rowOf('Dev builder').querySelector('.bot-line')?.textContent).toBe('Codex gpt-5.6-sol · army, kchat')
  expect(rowOf('Biz grill bot').querySelector('.bot-line')?.textContent).toBe('Claude sonnet · from Biz preset')
  expect(rowOf('Shikidan').querySelector('.bot-line')?.textContent).toBe('Shikidan helps')
  expect(rowOf('Market research').querySelector('.bot-line')?.textContent).toBe('GLM glm-5.3[1m] · web')
  type('dev')
  expect(groups()).toEqual({ Recent: ['Dev builder', 'Super Dev'], 'Presets for Admin': ['Dev builder', 'Dev preset'], 'General bots': ['Super Dev'] })
  expect(byId('bot-clear').hidden).toBe(false)
  expect(byId('bot-count').hidden).toBe(true)
  type('market')
  expect(groups()).toEqual({ 'General bots': ['Market research'] })
  key(search(), 'Enter')
  expect(chip().getAttribute('aria-expanded')).toBe('false')
  expect(chipName()).toBe('Market research')
  expect(chip().querySelector('.bot-power use')?.getAttribute('href')).toBe('#mk-chat')
  expect(doc.activeElement).toBe(message())
})

test('Esc clears the search, then closes and returns focus', () => {
  chip().click()
  type('invoice')
  expect(groups()).toEqual({})
  expect(byId('bot-list').querySelector('.bot-note-head')?.textContent).toBe('No bot matches ‘invoice’')
  expect(byId('bot-list').querySelector('.bot-note-body')?.textContent).toBe('Clear the search to see all 9.')
  const first = key(search(), 'Escape')
  expect(first.defaultPrevented).toBe(true)
  expect(search().value).toBe('')
  expect(chip().getAttribute('aria-expanded')).toBe('true')
  expect(Object.keys(groups())).toHaveLength(4)
  const second = key(search(), 'Escape')
  expect(second.defaultPrevented).toBe(true)
  expect(chip().getAttribute('aria-expanded')).toBe('false')
  expect(doc.activeElement).toBe(chip())
})

test('arrow keys move through rows, hover or focus shows the detail card, and typing jumps into search', () => {
  chip().click()
  key(search(), 'ArrowDown')
  expect((doc.activeElement as HTMLElement).classList.contains('bot-row')).toBe(true)
  expect(doc.activeElement?.querySelector('.bot-name')?.textContent).toBe('Dev builder')
  const card = byId('bot-card')
  expect(card.hidden).toBe(false)
  expect(card.querySelector('.bot-card-name')?.textContent).toBe('Dev builder')
  key(doc.activeElement!, 'ArrowDown')
  expect(doc.activeElement?.querySelector('.bot-name')?.textContent).toBe('Review buddy')
  expect(card.querySelector('.bot-card-name')?.textContent).toBe('Review buddy')
  rowOf('Biz grill bot').dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }))
  expect(card.querySelector('.bot-card-name')?.textContent).toBe('Biz grill bot')
  expect(card.querySelector('.bot-card-kind')?.textContent).toBe('My bot · from Biz preset')
  expect(card.querySelector('shiki-spirit')?.getAttribute('size')).toBe('44')
  expect(card.querySelector('.bot-card-power strong')?.textContent).toBe('Talk only')
  expect(card.querySelector('.bot-card-power span')?.textContent).toBe('It can’t open files or run commands.')
  expect([...card.querySelectorAll('.bot-card-facts > *')].map(node => node.textContent)).toEqual(['AI', 'Claude · sonnet', 'Projects', 'None', 'Can ask', 'Super Dev, Market research'])
  expect(card.querySelector('.bot-card-said')?.textContent).toBe('“Act as a tough, fair buyer. Keep each answer short.”')
  key(rowOf('Review buddy'), 'ArrowUp')
  key(doc.activeElement!, 'ArrowUp')
  expect(doc.activeElement).toBe(search())
  key(search(), 'ArrowDown')
  key(doc.activeElement!, 'q')
  expect(doc.activeElement).toBe(search())
  expect(search().value).toBe('q')
  key(search(), 'Escape')
  key(search(), 'Escape')
  expect(card.hidden).toBe(true)
})

test('only Full access tags are coloured', () => {
  chip().click()
  const tags = [...byId('bot-list').querySelectorAll<HTMLElement>('.bot-row .bot-tag')]
  const full = tags.filter(tag => tag.dataset.power === 'full')
  expect(full.map(tag => tag.textContent)).toEqual(['Full access', 'Full access', 'Full access'])
  expect(full.map(tag => tag.closest('.bot-row')!.querySelector('.bot-name')!.textContent)).toEqual(['Dev builder', 'Shikidan', 'Dev builder'])
  expect(new Set(tags.filter(tag => tag.dataset.power !== 'full').map(tag => tag.textContent))).toEqual(new Set(['Reads files', 'Talk only']))
  expect(rowOf('Review buddy').querySelector('.bot-tag use')?.getAttribute('href')).toBe('#eye-icon')
  expect(quiet).toMatch(/\.bot-tag \{[^}]*background: var\(--field\);[^}]*color: var\(--text-soft\);/)
  expect(quiet).toContain('.bot-tag[data-power="full"] { background: var(--red-bg); color: var(--red-ink); }')
  expect(quiet.match(/var\(--red-(bg|ink)\)/g)?.length).toBeGreaterThan(0)
  expect(quiet).not.toMatch(/\.bot-tag\[data-power="(talk|read)"\]/)
  expect(quiet, 'the open chip keeps its text colour under the pointer, as in 1B and 1D').toContain('.bot-chip[aria-expanded="true"] { color: var(--text-strong); }')
  key(search(), 'Escape')
})

test('the footer opens the Bots screen and today\'s New terminal, naming only the signed-in AIs', () => {
  chip().click()
  byId('bot-manage').click()
  expect(views.at(-1)).toBe('bots')
  expect(chip().getAttribute('aria-expanded')).toBe('false')
  chip().click()
  byId('bot-terminal').click()
  expect(terminals.at(-1)).toEqual({ restore: false })
  expect(byId('bot-terminal').querySelector('small')?.textContent).toBe('Claude Code, GLM')
})

test('the Recent group shows only with the search field', () => {
  sendBots({ ...feed, bots: bots.slice(0, 7) })
  chip().click()
  expect(byId('bot-search-field').hidden).toBe(true)
  expect(Object.keys(groups())).not.toContain('Recent')
  key(doc.activeElement!, 'Escape')
  sendBots(feed)
  chip().click()
  expect(byId('bot-search-field').hidden).toBe(false)
  expect(Object.keys(groups())[0]).toBe('Recent')
  key(search(), 'Escape')
  expect(menu().hidden).toBe(true)
})

test('the built-in Shikidan card has no Projects line; other bots keep theirs', () => {
  chip().click()
  rowOf('Shikidan').dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }))
  const card = byId('bot-card')
  expect(card.querySelector('.bot-card-name')?.textContent).toBe('Shikidan')
  expect([...card.querySelectorAll('dt')].map(term => term.textContent)).toEqual(['AI', 'Can ask'])
  rowOf('Super Dev').dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }))
  expect([...card.querySelectorAll('dt')].map(term => term.textContent)).toEqual(['AI', 'Projects', 'Can ask'])
  key(search(), 'Escape')
  expect(menu().hidden).toBe(true)
})

test('the locked chip stays flat: no hover lift or press', () => {
  expect(quiet).toContain('.bot-chip[data-kind="locked"]:is(:hover, :active) { transform: none; }')
})

test('recent pills are hidden with fewer than 2 bots', () => {
  newChat()
  const pills = byId('recent-bots')
  expect(pills.hidden).toBe(false)
  expect([...pills.querySelectorAll('.recent-pill')].map(pill => pill.textContent)).toEqual(['Dev builder', 'Review buddy', 'Super Dev', 'Market research'])
  expect(pills.querySelector('.recent-pill[aria-pressed="true"]')?.textContent).toBe('Dev builder')
  expect(pills.querySelector('.recent-pill shiki-spirit')?.getAttribute('size')).toBe('24')
  expect(pills.querySelector('.recent-all')?.textContent).toBe('All bots')
  ;[...pills.querySelectorAll<HTMLButtonElement>('.recent-pill')][2]!.click()
  expect(chipName()).toBe('Super Dev')
  expect(doc.activeElement).toBe(message())
  expect(pills.querySelector('.recent-pill[aria-pressed="true"]')?.textContent).toBe('Super Dev')
  pills.querySelector<HTMLButtonElement>('.recent-all')!.click()
  expect(chip().getAttribute('aria-expanded')).toBe('true')
  key(search(), 'Escape')
  sendBots({ ...feed, bots: [bots[0], bots.at(-1)], recent: ['shikidan'], lastBotId: 'shikidan' })
  expect(pills.hidden).toBe(true)
  chip().click()
  expect(byId('bot-search-field').hidden).toBe(true)
  expect(byId('bot-all').textContent).toBe('')
  key(doc.activeElement!, 'Escape')
  expect(menu().hidden).toBe(true)
  sendBots(feed)
  expect(pills.hidden).toBe(false)
})

test('quiet:pick-bot preselects that bot', () => {
  newChat()
  dispatchEvent(new window.CustomEvent('quiet:pick-bot', { detail: { botId: 'biz-grill' } }))
  expect(chipName()).toBe('Biz grill bot')
  expect(doc.activeElement).toBe(message())
  newChat()
  toasts.length = 0
  dispatchEvent(new window.CustomEvent('quiet:pick-bot', { detail: { botId: 'hidden' } }))
  expect(chipName()).toBe('Dev builder')
  dispatchEvent(new window.CustomEvent('quiet:pick-bot', { detail: { botId: 'gone' } }))
  dispatchEvent(new window.CustomEvent('quiet:pick-bot', { detail: { botId: 'never-made' } }))
  expect(chipName()).toBe('Dev builder')
  expect(toasts).toEqual(['Hidden helper is no longer available', 'Old helper is no longer available', 'This bot is no longer available'])
})

test('the recent pills show on the generic New chat only, not on a new chat opened for one bot', async () => {
  const { startChat } = await import('../client/sidebar')
  const pills = byId('recent-bots')
  newChat()
  expect(pills.hidden).toBe(false)
  startChat('biz-grill')
  expect(chipName()).toBe('Biz grill bot')
  expect(pills.hidden).toBe(true)
  sendBots({ ...feed, recent: ['review-buddy', 'dev-builder'] })
  expect(pills.hidden).toBe(true)
  newChat()
  expect(pills.hidden).toBe(false)
  sendBots(feed)
})

test('a bot removed while the list is open disappears with a toast', () => {
  chip().click()
  sendBots({ ...feed, bots: bots.filter(entry => entry.id !== 'test-triage') })
  expect(groups()['My bots']).toEqual(['Review buddy', 'Biz grill bot'])
  expect(toasts.at(-1)).toBe('Test triage is no longer available')
  expect(search().value).toBe('')
  key(search(), 'Escape')
  sendBots(feed)
})

test('with no bot listed the chip asks for one and sending is off', async () => {
  sendBots({ ...feed, bots: [bots.at(-1)], recent: [], lastBotId: null })
  expect(chip().dataset.kind).toBe('pick')
  expect(chip().textContent).toBe('Pick a bot')
  expect(message().placeholder).toBe('Pick a bot to start')
  expect((byId('composer').querySelector('.send') as HTMLButtonElement).disabled).toBe(true)
  chip().click()
  expect(byId('bot-list').querySelector('.bot-note-head')?.textContent).toBe('No bots for Admin yet')
  key(doc.activeElement!, 'Escape')
  const before = posts.length
  await submit('hello')
  expect(posts.length).toBe(before)
  expect(message().value).toBe('hello')
  sendBots(feed)
  expect(chip().dataset.kind).toBe('bot')
  expect(message().placeholder).toBe('Write a message here…')
  expect((byId('composer').querySelector('.send') as HTMLButtonElement).disabled).toBe(false)
  message().value = ''
})

test('when the list fails to load the chip keeps the last bot', () => {
  newChat()
  sendBots(null)
  expect(chipName()).toBe('Dev builder')
  chip().click()
  expect(byId('bot-list').querySelector('.bot-note-head')?.textContent).toBe('Couldn’t load your bots')
  expect(byId('bot-list').querySelector('.bot-note-body')?.textContent).toBe('Your last bot, Dev builder, is still picked.')
  expect(byId('bot-list').querySelector('.bot-note-action')?.textContent).toBe('Try again')
  byId('bot-list').querySelector<HTMLButtonElement>('.bot-note-action')!.click()
  key(doc.activeElement!, 'Escape')
})

test('starting a chat posts the bot and its engine', async () => {
  await flush()
  newChat()
  chip().click()
  rowOf('Market research').click()
  await submit('Size the market for kumo')
  const start = posts.find(post => post.url === '/api/jobs')!
  expect(start.body).toMatchObject({ purpose: 'chat', bot: 'market', engine: 'glm', cwd: '/work', prompt: 'Size the market for kumo', label: 'Size the market for kumo' })
})

test('starting a chat sends no model, permission mode, edit or project', () => {
  const start = posts.find(post => post.url === '/api/jobs')!
  for (const field of ['model', 'permissionMode', 'edit', 'project']) expect(start.body, field).not.toHaveProperty(field)
})

test('the chip in an open chat does not open', async () => {
  expect(chip().dataset.kind).toBe('locked')
  expect(chipName()).toBe('Market research')
  expect(chip().hasAttribute('aria-expanded')).toBe(false)
  expect(chip().hasAttribute('aria-haspopup')).toBe(false)
  expect(chip().tabIndex).toBe(-1)
  expect(chip().querySelector('.caret-sm')).toBeNull()
  expect(chip().querySelector('.bot-power use')?.getAttribute('href')).toBe('#mk-chat')
  expect(chip().title).toBe('This chat stays with Market research. Start a new chat to use another bot.')
  chip().click()
  expect(menu().hidden).toBe(true)
  expect(byId('recent-bots').closest('section')!.hidden).toBe(true)
  await submit('And the next step?')
  const reply = posts.at(-1)!
  expect(reply.url).toBe('/api/jobs/c-new/reply')
  expect(reply.body).not.toHaveProperty('model')
  expect(reply.body).not.toHaveProperty('permissionMode')
})

test('the project tag offers Shikidan any recent project or none, a bot with several projects its own, a one-project bot its project fixed, and a talk-only bot nothing', () => {
  newChat()
  chip().click()
  rowOf('Shikidan').click()
  expect(tagChip().hidden).toBe(false)
  expect(tagName()).toBe('No project')
  tagChip().click()
  expect(byId('project-menu').hidden).toBe(false)
  expect(tagChip().getAttribute('aria-expanded')).toBe('true')
  expect(projectRows()).toEqual(['kchat', 'sales', 'No project'])
  expect(projectRow('No project').classList.contains('current')).toBe(true)
  projectRow('kchat').click()
  expect(byId('project-menu').hidden).toBe(true)
  expect(tagName()).toBe('kchat')
  expect(tagChip().title).toBe('Project for this chat: /work/kchat')
  chip().click()
  rowOf('Dev builder').click()
  expect(tagName()).toBe('army')
  tagChip().click()
  expect(projectRows()).toEqual(['army', 'kchat'])
  key(doc.activeElement!, 'Escape')
  expect(byId('project-menu').hidden).toBe(true)
  chip().click()
  rowOf('Review buddy').click()
  expect(tagName()).toBe('kchat')
  expect(tagChip().hasAttribute('data-fixed')).toBe(true)
  expect(tagChip().hasAttribute('aria-haspopup')).toBe(false)
  tagChip().click()
  expect(byId('project-menu').hidden).toBe(true)
  chip().click()
  rowOf('Market research').click()
  expect(tagChip().hidden).toBe(true)
  chip().click()
  rowOf('Shikidan').click()
  expect(tagName()).toBe('kchat')
})

test('Bots doesn\'t change who sees a bot: a Bots-only general bot and an old CLI general bot with no roles stay in the admin picker', () => {
  const changed = (id: string, extra: Record<string, unknown>) => bots.map(entry => entry.id === id ? { ...entry, ...extra } : entry)
  sendBots({ ...feed, bots: changed('market', { botsCanAsk: true, roles: ['admin'] }) })
  chip().click()
  expect(groups()['General bots']).toContain('Market research')
  key(doc.activeElement!, 'Escape')
  sendBots({ ...feed, bots: changed('market', { roles: [] }) })
  chip().click()
  expect(groups()['General bots']).toContain('Market research')
  key(doc.activeElement!, 'Escape')
  sendBots(feed)
})

test('the project tag leaves out a bot\'s missing project folders', () => {
  sendBots({ ...feed, bots: bots.map(entry => entry.id === 'dev-builder' ? { ...entry, missingProjects: ['/work/army'] } : entry) })
  chip().click()
  rowOf('Dev builder').click()
  expect(tagName()).toBe('kchat')
  expect(tagChip().hasAttribute('data-fixed')).toBe(true)
  sendBots(feed)
})

test('starting a chat sends the picked project, then the tag shows the chat\'s project fixed; a Shikidan chat with no project sends none and shows no tag', async () => {
  newChat()
  chip().click()
  rowOf('Dev builder').click()
  tagChip().click()
  projectRow('kchat').click()
  const before = posts.length
  await submit('Fix the kchat build')
  expect(posts.slice(before).find(post => post.url === '/api/jobs')?.body).toMatchObject({ bot: 'dev-builder', project: '/work/kchat' })
  expect(tagChip().hidden).toBe(false)
  expect(tagName()).toBe('kchat')
  expect(tagChip().hasAttribute('data-fixed')).toBe(true)
  expect(tagChip().title).toBe('This chat stays in /work/kchat.')
  tagChip().click()
  expect(byId('project-menu').hidden).toBe(true)
  newChat()
  chip().click()
  rowOf('Shikidan').click()
  tagChip().click()
  projectRow('No project').click()
  const next = posts.length
  await submit('What is running?')
  expect(posts.slice(next).find(post => post.url === '/api/jobs')?.body).not.toHaveProperty('project')
  expect(tagChip().hidden).toBe(true)
})

test('an old chat without a bot shows Shikidan locked', async () => {
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-old' }))
  await flush(12)
  expect(chip().dataset.kind).toBe('locked')
  expect(chipName()).toBe('Shikidan')
  expect(chip().querySelector('shiki-spirit')?.getAttribute('kind')).toBe('mochi')
  expect(chip().querySelector('shiki-spirit')?.getAttribute('palette')).toBe('lilac')
  window.localStorage.setItem('skd.chat.mode.c-old', 'acceptEdits')
  await submit('Still there?')
  expect(posts.at(-1)).toMatchObject({ url: '/api/jobs/c-old/reply', body: { permissionMode: 'acceptEdits' } })
})

test('a chat whose bot was deleted shows its saved name asleep, else Removed bot', async () => {
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-gone' }))
  await flush(12)
  expect(chip().dataset.kind).toBe('locked')
  expect(chipName()).toBe('Old helper')
  const spirit = chip().querySelector('shiki-spirit')!
  expect([spirit.getAttribute('kind'), spirit.getAttribute('palette'), spirit.getAttribute('state')]).toEqual(['kumo', 'paper', 'sleep'])
  expect(chip().getAttribute('style')).toContain('--tone: var(--tone-paper)')
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-lost' }))
  await flush(12)
  expect(chipName()).toBe('Removed bot')
  expect(chip().querySelector('shiki-spirit')?.getAttribute('state')).toBe('sleep')
  newChat()
  expect(chip().dataset.kind).toBe('bot')
})

test('a plugin start-chat keeps its project, edit and permission mode', async () => {
  const before = posts.length
  dispatchEvent(new window.CustomEvent('quiet:start-chat', { detail: { engine: 'claude', model: 'opus', cwd: '/work/army', prompt: 'Read the task', project: '/work/army', edit: true, permissionMode: 'plan' } }))
  await flush(12)
  expect(posts.slice(before).find(post => post.url === '/api/jobs')?.body).toMatchObject({ purpose: 'chat', engine: 'claude', model: 'opus', cwd: '/work/army', prompt: 'Read the task', project: '/work/army', edit: true, permissionMode: 'plan' })
})

test('a bot with its own projects starts without waiting on Chat home, a talk-only one too', async () => {
  chatHome = () => new Promise(() => {})
  sendBots({ ...feed, bots: [...bots, armyTalk] })
  for (const name of ['Army talk', 'Dev builder']) {
    newChat()
    chip().click()
    rowOf(name).click()
    const before = posts.length
    await submit(`Hello ${name}`)
    expect(posts.slice(before).find(post => post.url === '/api/jobs')?.body, name).toMatchObject({ prompt: `Hello ${name}` })
  }
  sendBots(feed)
  chatHome = HOME_SET
})

test('with no known projects, Shikidan and a bot with no projects don\'t start: the chat says to set Chat home and opens it, and no dialog pops up', async () => {
  const dialogProto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>
  dialogProto.showModal = function (this: HTMLDialogElement): void { this.open = true }
  chatHome = () => Response.json({ ok: false, reason: 'none' })
  for (const name of ['Shikidan', 'Market research']) {
    newChat()
    chip().click()
    rowOf(name).click()
    const before = posts.length
    await submit('Hello there')
    expect(posts.slice(before).filter(post => post.url === '/api/jobs'), name).toHaveLength(0)
    expect(views.at(-1), name).toBe('conversation')
    expect([...doc.querySelectorAll('#messages > *')].map(line => line.className), name).toEqual(['chat-error'])
    expect(doc.querySelector('#messages .chat-error')?.firstChild?.textContent, name).toBe('Set your projects folder in Chat home first.')
    expect(message().value, name).toBe('Hello there')
  }
  expect(doc.getElementById('chat-home')).toBeNull()
  expect(doc.querySelector('dialog[open]')).toBeNull()
  const open = doc.querySelector<HTMLButtonElement>('#messages .chat-error button')!
  expect(open.textContent).toBe('Open Chat home')
  open.click()
  expect((byId('settings') as HTMLDialogElement).open).toBe(true)
  expect(doc.activeElement).toBe(byId('access-home'))
  ;(byId('settings') as HTMLDialogElement).open = false
  chatHome = HOME_SET
})

test('a start the server refuses keeps its error in the chat and gives the text back', async () => {
  newChat()
  chip().click()
  rowOf('Dev builder').click()
  await submit('Refuse me')
  expect(views.at(-1)).toBe('conversation')
  expect([...doc.querySelectorAll('#messages > *')].map(line => [line.className, line.textContent])).toEqual([['chat-error', 'Pick one of this bot\'s projects.']])
  expect(message().value).toBe('Refuse me')
})

test('the Shikidan tag drops a saved or recent folder that no longer exists, so the chat starts with no project', async () => {
  window.localStorage.setItem('skd.term.recentCwd', JSON.stringify(['/work/gone', '/work/kchat']))
  window.localStorage.setItem('skd.chat.shikidanProject', '/work/gone')
  newChat()
  chip().click()
  rowOf('Shikidan').click()
  await flush()
  expect(tagName()).toBe('No project')
  tagChip().click()
  expect(projectRows()).toEqual(['kchat', 'No project'])
  tagChip().click()
  const before = posts.length
  await submit('Hello stale')
  expect(posts.slice(before).find(post => post.url === '/api/jobs')?.body).not.toHaveProperty('project')
  expect(window.localStorage.getItem('skd.chat.shikidanProject')).toBeNull()
})

test('a Talk only bot with projects shows no project tag, before or after its chat starts', async () => {
  served = { ...feed, bots: [...bots, armyTalk] }
  sendBots(served)
  newChat()
  chip().click()
  rowOf('Army talk').click()
  expect(tagChip().hidden).toBe(true)
  await submit('Talk about the army')
  expect(roots['c-new']).toMatchObject({ bot: 'army-talk', project: '/work/army' })
  expect(tagChip().hidden).toBe(true)
  served = feed
  sendBots(feed)
})
