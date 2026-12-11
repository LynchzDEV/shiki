import { beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const bot = (id: string, name: string, kind: string, look: [string, string], extra: Json = {}): Json => ({
  id, name, description: `${name} helps`, kind, ownerId: 'owner', presetId: null, look: { kind: look[0], palette: look[1] },
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [],
  roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, power: 'talk', usable: true, unavailable: null, ...extra,
})
const BOTS = [
  bot('shikidan', 'Shiki', 'general', ['mochi', 'lilac'], { roles: ['admin', 'biz', 'po', 'dev'], model: null, power: 'full', ownerId: 'system', tools: { read: true, edit: true, web: true } }),
  bot('biz-preset', 'Biz preset', 'preset', ['ofuda', 'sakura'], { roles: ['admin', 'biz'], allowedModels: ['sonnet', 'opus'], instructions: 'Act as a tough, fair buyer.', canAsk: ['super-dev'], tools: { read: false, edit: false, web: true } }),
  bot('dev-builder', 'Dev builder', 'preset', ['kitsune', 'lilac'], { engine: 'codex', model: 'gpt-5.6-sol', power: 'full', tools: { read: true, edit: true, web: false }, projects: ['proj-army'], projectNames: ['Army'] }),
  bot('po-preset', 'PO preset', 'preset', ['ofuda', 'lilac'], { roles: ['admin', 'po'], power: 'read', tools: { read: true, edit: false, web: false }, projects: ['proj-kchat'], projectNames: ['KChat'] }),
  bot('super-dev', 'Super Dev', 'general', ['hoshi', 'lilac'], { roles: ['admin', 'biz', 'po', 'dev'], model: 'opus', power: 'read', tools: { read: true, edit: false, web: false }, projects: ['proj-kchat'], projectNames: ['KChat'] }),
  bot('market', 'Market research', 'general', ['kumo', 'sky'], { roles: ['admin', 'biz', 'po'], engine: 'glm', model: 'glm-5.3[1m]', tools: { read: false, edit: false, web: true } }),
  bot('release-captain', 'Release captain', 'personal', ['tama', 'lilac'], { presetId: 'dev-builder', roles: [], engine: 'codex', model: 'gpt-5.6-sol', power: 'full', tools: { read: true, edit: true, web: false }, projects: ['proj-army'], projectNames: ['Army'] }),
  bot('docs-gardener', 'Docs gardener', 'personal', ['mochi', 'mint'], { presetId: 'po-preset', roles: [], power: 'read', instructions: 'Tidy the docs.', model: 'opus', tools: { read: true, edit: false, web: false }, projects: ['proj-kchat'], projectNames: ['KChat'] }),
  bot('po-notes', 'PO notes', 'personal', ['kumo', 'paper'], { presetId: 'po-preset', roles: [], power: 'read', tools: { read: true, edit: false, web: false }, projects: ['proj-kchat'], projectNames: ['KChat'] }),
  bot('hidden', 'Hidden helper', 'preset', ['tama', 'mint'], { usable: false }),
]
const chat = (id: string, botId: string): Json => ({ kind: 'chat', id, title: id, updatedAt: 1, project: null, bot: botId, running: false, agents: [] })
const HISTORY = [chat('c1', 'docs-gardener'), chat('c2', 'docs-gardener'), chat('c3', 'docs-gardener'), chat('c4', 'release-captain'), chat('c5', 'dev-builder'), chat('c6', 'biz-preset'), chat('c7', 'biz-preset'), { kind: 'terminal', id: 't1', title: 't', updatedAt: 1, cwd: '/work', engine: 'claude', sessionId: null, live: false }]
const providers = [{ id: 'claude', name: 'Claude', models: ['sonnet', 'opus', 'haiku'], signedIn: true }, { id: 'codex', name: 'Codex', models: ['gpt-5.6-sol'], signedIn: true }, { id: 'glm', name: 'GLM', models: [], signedIn: true }]

let bots: Json[] = BOTS
let postReply: (sent: Json) => Response = (sent) => Response.json({ bot: { ...sent, id: 'bot-new1', ownerId: 'owner', power: 'talk', usable: true, unavailable: null } })
let deleteReply: () => Response = () => Response.json({ ok: true })
const posts: Json[] = []
const deletes: string[] = []
const toasts: unknown[] = []
const views: unknown[] = []
const configs: unknown[] = []
const flush = async (times = 10): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const screen = (): HTMLElement => byId('bots')
const sections = (): HTMLElement[] => [...screen().querySelectorAll<HTMLElement>('.bots-section')]
const sectionNamed = (title: string): HTMLElement | undefined => sections().find(section => section.querySelector('.bots-section-head strong')?.textContent === title)
const shown = (): Record<string, string[] | string> => Object.fromEntries(sections().map(section => {
  const title = section.querySelector('.bots-section-head strong')!.textContent!
  const rows = [...section.querySelectorAll('.bots-row .bots-name')].map(name => name.textContent!)
  return [title, rows.length > 0 ? rows : section.querySelector('.bots-hint')!.textContent!]
}))
const rowOf = (name: string): HTMLElement => [...screen().querySelectorAll<HTMLElement>('.bots-row')].find(row => row.querySelector('.bots-name')?.textContent === name)!
const menu = (): HTMLElement | null => doc.querySelector('.bots-menu')
const menuItems = (): string[] => [...(menu()?.querySelectorAll('.row') ?? [])].map(item => item.textContent!)
const menuItem = (label: string): HTMLButtonElement => [...menu()!.querySelectorAll<HTMLButtonElement>('.row')].find(item => item.textContent === label)!
const key = (target: Element, name: string): void => { target.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) }
const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
  input.value = text
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const search = (text: string): void => type(byId<HTMLInputElement>('bots-search'), text)
const filter = (label: string): void => [...screen().querySelectorAll<HTMLButtonElement>('.bots-filter button')].find(chip => chip.firstChild?.textContent === label)!.click()
const openBots = async (): Promise<void> => { byId('open-bots').click(); await flush() }
const dialog = (): HTMLDialogElement => byId<HTMLDialogElement>('bot-new')
const confirm = (): HTMLDialogElement => byId<HTMLDialogElement>('bot-remove')
const nameField = (): HTMLInputElement => byId<HTMLInputElement>('bot-new-name')
const create = (): HTMLButtonElement => byId<HTMLButtonElement>('bot-new-create')
const pressed = (selector: string): string | undefined => dialog().querySelector<HTMLElement>(`${selector}[aria-pressed="true"]`)?.dataset.value
const chipName = (): string => byId('bot-chip').querySelector('.bot-chip-name')?.textContent ?? ''
const openMenu = (name: string): void => rowOf(name).querySelector<HTMLButtonElement>('.bots-more')!.click()
const removeCopy = async (name: string): Promise<[string, string, string]> => {
  openMenu(name)
  menuItem('Remove…').click()
  await flush()
  const copy: [string, string, string] = [confirm().querySelector('.bot-remove-head')!.textContent!, confirm().querySelector('.bot-remove-body')!.textContent!, byId('bot-remove-confirm').textContent!]
  byId('bot-remove-cancel').click()
  return copy
}

beforeAll(async () => {
  const dialogProto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>
  dialogProto.showModal = function (this: HTMLDialogElement): void { this.open = true }
  dialogProto.close = function (this: HTMLDialogElement): void {
    if (!this.open) return
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.HTMLElement.prototype.scrollTo = () => {}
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
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/bots' && init?.method === 'POST') {
      const sent = JSON.parse(String(init.body)) as Json
      posts.push(sent)
      const reply = postReply(sent)
      if (reply.ok) bots = [...bots, ((await reply.clone().json()) as { bot: Json }).bot]
      return reply
    }
    if (url.startsWith('/api/bots/') && init?.method === 'DELETE') {
      const id = decodeURIComponent(url.slice('/api/bots/'.length))
      deletes.push(id)
      const reply = deleteReply()
      if (reply.ok) bots = bots.filter(entry => entry.id !== id)
      return reply
    }
    if (url === '/api/bots') return Response.json({ bots, recent: [], lastBotId: null, removed: [] })
    if (url === '/api/providers') return Response.json({ providers })
    if (url === '/api/history') return Response.json({ items: HISTORY })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  addEventListener('quiet:show', (event) => views.push((event as CustomEvent).detail))
  addEventListener('quiet:bot-config', (event) => configs.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

beforeEach(async () => {
  bots = BOTS
  deletes.length = 0
  postReply = (sent) => Response.json({ bot: { ...sent, id: 'bot-new1', ownerId: 'owner', power: 'talk', usable: true, unavailable: null } })
  deleteReply = () => Response.json({ ok: true })
  if (dialog().open) dialog().close()
  if (confirm().open) confirm().close()
  await openBots()
  search('')
  filter('All roles')
})

test('sections list bots by kind', () => {
  expect(screen().hidden).toBe(false)
  expect(screen().querySelector('h1')?.textContent).toBe('Bots')
  expect(screen().querySelector('.bots-count')?.textContent).toBe('9 bots · 4 roles')
  expect(shown()).toEqual({
    'My bots': ['Release captain', 'Docs gardener', 'PO notes'],
    Presets: ['Biz preset', 'Dev builder', 'PO preset'],
    'General bots': ['Shiki', 'Super Dev', 'Market research'],
  })
  expect(sectionNamed('My bots')!.querySelector('.bots-hint')!.textContent).toBe('Only you can see these')
  expect(sectionNamed('Presets')!.querySelector('.bots-n')!.textContent).toBe('3')
  const biz = rowOf('Biz preset')
  expect(biz.querySelector('.bots-tile')?.getAttribute('style')).toContain('--tone: var(--tone-sakura)')
  expect(biz.querySelector('.bots-tile shiki-spirit')?.getAttribute('kind')).toBe('ofuda')
  expect(biz.querySelector('.bots-ai')?.textContent).toBe('Claude · sonnet')
  expect(biz.querySelector('.bots-ai img')?.getAttribute('src')).toBe('/providers/claude.svg')
  expect(biz.querySelector('.bot-tag')?.textContent).toBe('Talk only')
  expect([...biz.querySelectorAll<HTMLElement>('.bots-tool')].map(tile => [tile.textContent, tile.title])).toEqual([['W', 'Web search']])
  expect([...biz.querySelectorAll('.bots-role')].map(chip => chip.textContent)).toEqual(['Biz'])
  expect(rowOf('Dev builder').querySelector('.bot-tag')?.getAttribute('data-power')).toBe('full')
  expect(rowOf('Dev builder').querySelector('.bots-meta')?.textContent).toBe('1 bot made')
  expect(rowOf('Dev builder').querySelector('.bots-ai')?.textContent).toBe('Codex · gpt-5.6-sol')
  expect([...rowOf('Super Dev').querySelectorAll('.bots-role')].map(chip => chip.textContent)).toEqual(['Biz', 'PO', 'Dev'])
  expect(rowOf('Super Dev').querySelector('.bots-meta')?.textContent).toBe('')
  expect([...rowOf('Shiki').querySelectorAll('.bots-role')].map(chip => chip.textContent)).toEqual(['Biz', 'PO', 'Dev'])
  expect(rowOf('Docs gardener').querySelector('.bots-meta')?.textContent).toBe('KChat · 3 chats')
  expect(rowOf('Docs gardener').querySelectorAll('.bots-role')).toHaveLength(0)
  expect([...rowOf('Docs gardener').querySelectorAll('.bots-actions button')].map(button => button.textContent || button.getAttribute('aria-label'))).toEqual(['Edit', 'Chat', 'More for Docs gardener'])
  expect([...rowOf('Biz preset').querySelectorAll('.bots-actions button')].map(button => button.textContent || button.getAttribute('aria-label'))).toEqual(['Use preset', 'Chat', 'More for Biz preset'])
  expect([...rowOf('Market research').querySelectorAll('.bots-actions button')].map(button => button.textContent || button.getAttribute('aria-label'))).toEqual(['Chat', 'More for Market research'])
})

test('the General bots hint says each chat keeps its own thread', () => {
  expect(sectionNamed('General bots')!.querySelector('.bots-hint')!.textContent).toBe('Any bot can ask these. Each chat keeps its own thread with them.')
})

test('the Bots footer row shows as current while Bots or bot settings is open', () => {
  expect(byId('open-bots').getAttribute('aria-current')).toBe('page')
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'bot-config' }))
  expect(byId('open-bots').getAttribute('aria-current')).toBe('page')
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'welcome' }))
  expect(byId('open-bots').getAttribute('aria-current')).toBeNull()
})

test('a Reads files row names its projects; a Talk-only personal bot lists none', async () => {
  bots = [...BOTS, bot('po-talk', 'PO chatter', 'personal', ['kumo', 'mint'], { presetId: 'po-preset', roles: [], projects: ['proj-kchat'], projectNames: ['KChat'], tools: { read: false, edit: false, web: true } })]
  await openBots()
  expect(rowOf('PO chatter').querySelector('.bots-meta')?.textContent).toBe('')
  expect(rowOf('PO notes').querySelector('.bots-meta')?.textContent).toBe('KChat')
})

test('an empty section stays hidden while searching', async () => {
  bots = BOTS.filter(entry => entry.kind !== 'general')
  await openBots()
  search('zzz')
  expect(Object.keys(shown())).toEqual(['My bots', 'Presets'])
})

test("closing the remove confirm returns focus to the row's menu button", async () => {
  const more = (name: string): HTMLElement | null => rowOf(name).querySelector('.bots-more')
  openMenu('Docs gardener')
  menuItem('Remove…').click()
  await flush()
  byId('bot-remove-cancel').click()
  await flush()
  expect(doc.activeElement).toBe(more('Docs gardener'))
  openMenu('Docs gardener')
  menuItem('Duplicate').click()
  await flush()
  byId('bot-new-cancel').click()
  await flush()
  expect(doc.activeElement).toBe(more('Docs gardener'))
  openMenu('Docs gardener')
  menuItem('Remove…').click()
  await flush()
  byId('bot-remove-confirm').click()
  await flush()
  expect(rowOf('Docs gardener')).toBeUndefined()
  expect(doc.activeElement).toBe(more('PO notes'))
})

test("People's bots is hidden with no other people's bots", () => {
  expect(sectionNamed('People’s bots')).toBeUndefined()
  expect(sections()).toHaveLength(3)
})

test('role filter narrows rows', () => {
  const chips = [...screen().querySelectorAll<HTMLButtonElement>('.bots-filter button')]
  expect(chips.map(chip => chip.textContent)).toEqual(['All roles9', 'Admin6', 'Biz4', 'PO4', 'Dev2'])
  expect(chips[0]!.getAttribute('aria-pressed')).toBe('true')
  expect(screen().querySelector('.bots-filter-note')?.textContent).toBe('Filter applies to presets, general bots and people’s bots')
  filter('PO')
  expect([...screen().querySelectorAll('.bots-filter button')].map(chip => chip.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true', 'false'])
  expect(shown()).toEqual({ 'My bots': ['Release captain', 'Docs gardener', 'PO notes'], Presets: ['PO preset'], 'General bots': ['Shiki', 'Super Dev', 'Market research'] })
  filter('Dev')
  expect(shown()).toEqual({ 'My bots': ['Release captain', 'Docs gardener', 'PO notes'], Presets: 'No presets for Dev.', 'General bots': ['Shiki', 'Super Dev'] })
  expect(sectionNamed('Presets')!.querySelector('.bots-card')).toBeNull()
})

test('the search filters every section and collapses empty ones', () => {
  search('market')
  expect(shown()).toEqual({ 'My bots': 'No bots of your own match ‘market’.', Presets: 'No presets match ‘market’.', 'General bots': ['Market research'] })
  search('gpt-5.6')
  expect(shown()).toEqual({ 'My bots': ['Release captain'], Presets: ['Dev builder'], 'General bots': 'No general bots match ‘gpt-5.6’.' })
  search('po preset')
  expect(shown()).toMatchObject({ 'My bots': ['Docs gardener', 'PO notes'], Presets: ['PO preset'] })
  search('Biz')
  expect(shown()).toEqual({ 'My bots': 'No bots of your own match ‘Biz’.', Presets: ['Biz preset'], 'General bots': ['Shiki', 'Super Dev', 'Market research'] })
  search('helps')
  expect(Object.values(shown()).flat()).toHaveLength(9)
  filter('Dev')
  search('market')
  expect(shown()).toMatchObject({ 'General bots': 'No general bots match ‘market’.' })
})

test('Chat opens New chat with that bot picked', async () => {
  rowOf('Market research').querySelector<HTMLButtonElement>('.bots-chat')!.click()
  await flush()
  expect(byId('welcome').hidden).toBe(false)
  expect(screen().hidden).toBe(true)
  expect(chipName()).toBe('Market research')
  expect(doc.activeElement).toBe(byId('message'))
  await openBots()
  bots = BOTS.map(entry => entry.id === 'market' ? { ...entry, usable: false, unavailable: 'This bot is no longer available' } : entry)
  rowOf('Market research').querySelector<HTMLButtonElement>('.bots-chat')!.click()
  await flush()
  expect(toasts.at(-1)).toBe('Market research is no longer available')
  expect(screen().hidden).toBe(false)
  expect(rowOf('Market research')).toBeUndefined()
})

test('the built-in Shiki bot has no delete action', async () => {
  const actions = [...rowOf('Shiki').querySelectorAll<HTMLButtonElement>('.bots-actions button')]
  expect(actions.map(button => button.textContent)).toEqual(['Chat'])
  expect(rowOf('Shiki').querySelector('.bots-more')).toBeNull()
  rowOf('Shiki').querySelector<HTMLButtonElement>('.bots-tap')!.click()
  await flush()
  expect(doc.querySelector('.bots-menu')).toBeNull()
  expect(chipName()).toBe('Shiki')
})

test('the menu offers Share with roles only on presets and general bots', async () => {
  openMenu('Docs gardener')
  const more = rowOf('Docs gardener').querySelector<HTMLButtonElement>('.bots-more')!
  expect(more.getAttribute('aria-expanded')).toBe('true')
  expect(menuItems()).toEqual(['Edit', 'Duplicate', 'Remove…'])
  expect(menuItem('Remove…').classList.contains('danger')).toBe(true)
  expect(menuItem('Remove…').previousElementSibling?.classList.contains('divider')).toBe(true)
  expect(doc.activeElement).toBe(menuItem('Edit'))
  key(menuItem('Edit'), 'Escape')
  expect(menu()).toBeNull()
  expect(more.getAttribute('aria-expanded')).toBe('false')
  expect(doc.activeElement).toBe(more)
  openMenu('Biz preset')
  expect(menuItems()).toEqual(['Configure and test', 'Share with roles…', 'Duplicate', 'Remove…'])
  menuItem('Configure and test').click()
  expect(configs.at(-1)).toEqual({ target: { id: 'biz-preset' } })
  expect(views.at(-1)).toBe('bot-config')
  await openBots()
  openMenu('Super Dev')
  expect(menuItems()).toEqual(['Configure and test', 'Share with roles…', 'Duplicate', 'Remove…'])
  menuItem('Share with roles…').click()
  expect(configs.at(-1)).toEqual({ target: { id: 'super-dev' }, section: 'roles' })
  await openBots()
  openMenu('Super Dev')
  menuItem('Duplicate').click()
  expect(configs.at(-1)).toEqual({ target: { draftFrom: 'super-dev' } })
  await openBots()
  rowOf('Docs gardener').querySelector<HTMLButtonElement>('.bots-alt')!.click()
  expect(configs.at(-1)).toEqual({ target: { id: 'docs-gardener' } })
})

test('Use preset opens the dialog with tools locked', async () => {
  rowOf('Biz preset').querySelector<HTMLButtonElement>('.bots-alt')!.click()
  await flush()
  expect(dialog().open).toBe(true)
  expect(dialog().querySelector('.bot-new-title')?.textContent).toBe('New bot')
  expect(dialog().querySelector('.bot-new-from')?.textContent).toBe('from Biz preset')
  expect(byId('bot-new-start').hidden).toBe(true)
  expect(nameField().value).toBe('')
  expect(doc.activeElement).toBe(nameField())
  expect(create().disabled).toBe(true)
  expect(byId<HTMLTextAreaElement>('bot-new-instructions').value).toBe('Act as a tough, fair buyer.')
  const model = byId<HTMLSelectElement>('bot-new-model')
  expect([...model.options].map(option => [option.value, option.textContent])).toEqual([['sonnet', 'Claude · sonnet'], ['opus', 'Claude · opus']])
  expect(model.value).toBe('sonnet')
  expect(model.hidden).toBe(false)
  expect(byId('bot-new-model-fixed').hidden).toBe(true)
  expect(pressed('.bot-new-kind')).toBe('kitsune')
  expect(pressed('.bot-new-swatch')).toBe('peach')
  expect(byId('bot-new-preview').getAttribute('kind')).toBe('kitsune')
  expect(byId('bot-new-ask').textContent).toBe('Super Dev')
  const locked = byId('bot-new-locked')
  expect(locked.querySelector('use')?.getAttribute('href')).toBe('#lock-icon')
  expect(locked.textContent).toContain('Set by Biz preset. You can turn tools off later in the bot’s settings.')
  expect([...locked.querySelectorAll('dt, dd')].map(cell => cell.textContent)).toEqual(['Tools', 'Talk only, Web', 'Projects', 'None', 'AI family', 'Claude', 'Visible to', 'Only you'])
  expect(dialog().querySelectorAll('input[type="checkbox"], input[type="radio"]')).toHaveLength(0)
  byId('bot-new-cancel').click()
  expect(dialog().open).toBe(false)
})

test('a preset with one allowed model shows the model read-only', async () => {
  bots = BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, allowedModels: ['opus'] } : entry)
  await openBots()
  rowOf('Biz preset').querySelector<HTMLButtonElement>('.bots-alt')!.click()
  await flush()
  expect(byId('bot-new-model').hidden).toBe(true)
  const fixed = byId('bot-new-model-fixed')
  expect(fixed.hidden).toBe(false)
  expect(fixed.textContent).toBe('Claude · opus')
  expect(fixed.closest('.bot-new-model')?.hasAttribute('data-locked')).toBe(true)
  type(nameField(), 'Opus grill')
  create().click()
  await flush()
  expect(posts.at(-1)).toMatchObject({ name: 'Opus grill', model: 'opus' })
})

test('a preset that allows no list of models gives the new bot its own model, read-only, and saves none', async () => {
  rowOf('PO preset').querySelector<HTMLButtonElement>('.bots-alt')!.click()
  await flush()
  expect(byId('bot-new-model').hidden).toBe(true)
  const fixed = byId('bot-new-model-fixed')
  expect(fixed.hidden).toBe(false)
  expect(fixed.textContent).toBe('Claude · sonnet')
  expect(fixed.closest('.bot-new-model')?.hasAttribute('data-locked')).toBe(true)
  expect(byId('bot-new-locked').textContent).toContain('Set by PO preset')
  expect([...byId('bot-new-locked').querySelectorAll('dt, dd')].map(cell => cell.textContent).slice(2, 4)).toEqual(['Projects', 'KChat'])
  type(nameField(), 'PO helper')
  create().click()
  await flush()
  expect(posts.at(-1)).toMatchObject({ name: 'PO helper', presetId: 'po-preset', model: null })
})

test('Use preset creates a personal bot at the top of My bots', async () => {
  rowOf('Biz preset').querySelector<HTMLButtonElement>('.bots-alt')!.click()
  await flush()
  type(nameField(), '  ')
  expect(create().disabled).toBe(true)
  type(nameField(), 'Biz grill bot')
  expect(create().disabled).toBe(false)
  dialog().querySelector<HTMLButtonElement>('.bot-new-kind[data-value="kumo"]')!.click()
  dialog().querySelector<HTMLButtonElement>('.bot-new-swatch[data-value="mint"]')!.click()
  expect(byId('bot-new-preview').getAttribute('kind')).toBe('kumo')
  expect(byId('bot-new-preview').getAttribute('palette')).toBe('mint')
  const model = byId<HTMLSelectElement>('bot-new-model')
  model.value = 'opus'
  model.dispatchEvent(new window.Event('change', { bubbles: true }))
  create().click()
  await flush()
  expect(posts.at(-1)).toEqual({
    name: 'Biz grill bot', description: '', kind: 'personal', presetId: 'biz-preset', look: { kind: 'kumo', palette: 'mint' }, engine: 'claude', engines: ['claude'], model: 'opus',
    allowedModels: [], instructions: 'Act as a tough, fair buyer.', starters: [], tools: { read: false, edit: false, web: true }, projects: [], roles: [], canAsk: ['super-dev'],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
  })
  expect(dialog().open).toBe(false)
  expect(shown()['My bots']).toEqual(['Biz grill bot', 'Release captain', 'Docs gardener', 'PO notes'])
  expect(rowOf('Biz grill bot').classList.contains('fresh')).toBe(true)
})

test('duplicating a personal bot starts with an empty name and Create disabled', async () => {
  openMenu('Docs gardener')
  menuItem('Duplicate').click()
  await flush()
  expect(dialog().open).toBe(true)
  expect(byId('bot-new-start').hidden).toBe(true)
  expect(dialog().querySelector('.bot-new-from')?.textContent).toBe('from PO preset')
  expect(nameField().value).toBe('')
  expect(doc.activeElement).toBe(nameField())
  expect(create().disabled).toBe(true)
  expect(byId<HTMLTextAreaElement>('bot-new-instructions').value).toBe('Tidy the docs.')
  expect(byId<HTMLSelectElement>('bot-new-model').value).toBe('')
  expect(byId('bot-new-model-fixed').textContent).toBe('Claude · sonnet')
  expect(pressed('.bot-new-kind')).toBe('mochi')
  expect(pressed('.bot-new-swatch')).toBe('mint')
  type(nameField(), 'Docs keeper')
  expect(create().disabled).toBe(false)
  byId('bot-new-cancel').click()
})

test('a duplicate name shows inline and keeps the dialog open', async () => {
  postReply = () => Response.json({ error: 'You already have a bot called Docs gardener.', field: 'name' }, { status: 400 })
  openMenu('Docs gardener')
  menuItem('Duplicate').click()
  await flush()
  type(nameField(), 'Docs gardener')
  create().click()
  await flush()
  expect(dialog().open).toBe(true)
  expect(nameField().value).toBe('Docs gardener')
  expect(nameField().getAttribute('aria-invalid')).toBe('true')
  expect(byId('bot-new-name-error').textContent).toBe('You already have a bot called Docs gardener.')
  expect(byId('bot-new-name-error').hidden).toBe(false)
  type(nameField(), 'Docs gardener 2')
  expect(byId('bot-new-name-error').hidden).toBe(true)
  expect(nameField().hasAttribute('aria-invalid')).toBe(false)
  postReply = () => Response.json({ error: 'boom' }, { status: 500 })
  create().click()
  await flush()
  const banner = byId('bot-new-banner')
  expect(banner.hidden).toBe(false)
  expect(banner.textContent).toContain('Couldn’t save. Your changes are kept.')
  expect(dialog().open).toBe(true)
  postReply = (sent) => Response.json({ bot: { ...sent, id: 'bot-new2', ownerId: 'owner', power: 'read', usable: true, unavailable: null } })
  banner.querySelector<HTMLButtonElement>('button')!.click()
  await flush()
  expect(dialog().open).toBe(false)
  expect(shown()['My bots']).toEqual(['Docs gardener 2', 'Release captain', 'Docs gardener', 'PO notes'])
})

test('a new bot the server refuses shows its reason in the banner, and other failures keep the usual copy', async () => {
  postReply = () => Response.json({ error: 'Codex isn’t signed in on this server.' }, { status: 400 })
  rowOf('Biz preset').querySelector<HTMLButtonElement>('.bots-alt')!.click()
  await flush()
  type(nameField(), 'Refused bot')
  create().click()
  await flush()
  const banner = byId('bot-new-banner')
  expect(banner.hidden).toBe(false)
  expect(banner.querySelector('span')?.textContent).toBe('Codex isn’t signed in on this server.')
  postReply = () => Response.json({ error: 'boom' }, { status: 500 })
  banner.querySelector<HTMLButtonElement>('button')!.click()
  await flush()
  expect(banner.querySelector('span')?.textContent).toBe('Couldn’t save. Your changes are kept.')
  byId('bot-new-cancel').click()
})

test('New bot starts from a preset, or blank', async () => {
  byId('bots-new').click()
  await flush()
  expect(dialog().open).toBe(true)
  expect(byId('bot-new-start').hidden).toBe(false)
  expect([...byId('bot-new-start').querySelectorAll<HTMLButtonElement>('button')].map(button => button.textContent)).toEqual(['Biz preset', 'Dev builder', 'PO preset', 'Blank'])
  expect(dialog().querySelector('.bot-new-from')?.textContent).toBe('from Biz preset')
  byId('bot-new-start').querySelector<HTMLButtonElement>('[data-preset="dev-builder"]')!.click()
  expect(dialog().querySelector('.bot-new-from')?.textContent).toBe('from Dev builder')
  expect([...byId<HTMLSelectElement>('bot-new-model').options].map(option => option.textContent)).toEqual(['Codex · gpt-5.6-sol'])
  byId('bot-new-start').querySelector<HTMLButtonElement>('[data-blank]')!.click()
  expect(dialog().open).toBe(false)
  expect(configs.at(-1)).toEqual({ target: { blank: true } })
  expect(views.at(-1)).toBe('bot-config')
})

test('an admin with no presets can still start a blank bot', async () => {
  bots = BOTS.filter(entry => entry.kind !== 'preset' || entry.id === 'shikidan')
  await openBots()
  expect(byId<HTMLButtonElement>('bots-new').disabled).toBe(false)
  byId('bots-new').click()
  await flush()
  expect(dialog().open).toBe(true)
  const choices = [...byId('bot-new-start').querySelectorAll<HTMLButtonElement>('button')]
  expect(choices.map(button => button.textContent)).toEqual(['Blank'])
  expect(doc.activeElement).toBe(choices[0])
  expect(byId('bot-new-form').hasAttribute('data-only-blank')).toBe(true)
  expect(create().disabled).toBe(true)
  choices[0]!.click()
  expect(dialog().open).toBe(false)
  expect(configs.at(-1)).toEqual({ target: { blank: true } })
})

test('deleting asks to confirm', async () => {
  openMenu('Docs gardener')
  menuItem('Remove…').click()
  await flush()
  expect(confirm().open).toBe(true)
  expect(deletes).toEqual([])
  expect(confirm().querySelector('.bot-remove-head')?.textContent).toBe('Remove Docs gardener?')
  expect(confirm().querySelector('shiki-spirit')?.getAttribute('state')).toBe('blocked')
  byId('bot-remove-cancel').click()
  expect(confirm().open).toBe(false)
  expect(deletes).toEqual([])
  deleteReply = () => Response.json({ error: 'nope' }, { status: 500 })
  openMenu('Docs gardener')
  menuItem('Remove…').click()
  byId('bot-remove-confirm').click()
  await flush()
  expect(deletes).toEqual(['docs-gardener'])
  expect(confirm().open).toBe(true)
  expect(byId('bot-remove-error').textContent).toBe('Couldn’t remove. Try again.')
  expect(byId('bot-remove-error').hidden).toBe(false)
  deleteReply = () => Response.json({ ok: true })
  byId('bot-remove-confirm').click()
  await flush()
  expect(deletes).toEqual(['docs-gardener', 'docs-gardener'])
  expect(confirm().open).toBe(false)
  expect(rowOf('Docs gardener')).toBeUndefined()
})

test('removing a bot that was already deleted elsewhere counts as removed', async () => {
  deleteReply = () => {
    bots = bots.filter(entry => entry.id !== 'po-notes')
    return Response.json({ error: 'bot not found' }, { status: 404 })
  }
  openMenu('PO notes')
  menuItem('Remove…').click()
  byId('bot-remove-confirm').click()
  await flush()
  expect(deletes.at(-1)).toBe('po-notes')
  expect(confirm().open).toBe(false)
  expect(byId('bot-remove-error').hidden).toBe(true)
  expect(rowOf('PO notes')).toBeUndefined()
})

test("remove confirm counts the bot's chats", async () => {
  expect(await removeCopy('Docs gardener')).toEqual(['Remove Docs gardener?', 'Its 3 chats stay in your history but become read-only. This can’t be undone.', 'Remove bot'])
  expect(await removeCopy('Release captain')).toEqual(['Remove Release captain?', 'Its 1 chat stays in your history but becomes read-only. This can’t be undone.', 'Remove bot'])
  expect(await removeCopy('Super Dev')).toEqual(['Remove Super Dev?', 'This can’t be undone.', 'Remove bot'])
  expect(await removeCopy('Biz preset')).toEqual(['Remove Biz preset?', 'Its 2 chats stay in your history but become read-only. This can’t be undone.', 'Remove preset'])
  expect(await removeCopy('Dev builder')).toEqual(['Remove Dev builder?', '1 bot was made from it, by you. It stops working and its 2 chats become read-only.', 'Remove preset'])
  expect(await removeCopy('PO preset')).toEqual(['Remove PO preset?', '2 bots were made from it, by you. They stop working and their 3 chats become read-only.', 'Remove preset'])
})

test('My bots empty points at the presets', async () => {
  bots = BOTS.filter(entry => entry.kind !== 'personal')
  await openBots()
  const mine = sectionNamed('My bots')!
  expect(mine.querySelector('.bots-empty strong')?.textContent).toBe('No bots of your own yet')
  expect(mine.querySelector('.bots-empty p')?.textContent).toBe('Pick a preset below and make it yours, or start a chat with one directly.')
  mine.querySelector<HTMLButtonElement>('.bots-empty button')!.click()
  expect(doc.activeElement).toBe(rowOf('Biz preset').querySelector('.bots-actions button'))
})

test('with Shiki as the only bot, My bots empty points at New bot and offers no preset button that does nothing', async () => {
  bots = BOTS.filter(entry => entry.id === 'shikidan')
  await openBots()
  const mine = sectionNamed('My bots')!
  expect(mine.querySelector('.bots-empty p')?.textContent).toBe('Make one with New bot, or start a chat with a bot below.')
  expect(mine.querySelector('.bots-empty button')).toBeNull()
  expect(sectionNamed('Presets')).toBeUndefined()
  expect(shown()).toEqual({ 'My bots': 'Only you can see these', 'General bots': ['Shiki'] })
})
