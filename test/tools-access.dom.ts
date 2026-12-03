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
const LIMITS = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
const bot = (id: string, name: string, kind: string, look: [string, string], extra: Json = {}): Json => ({
  id, name, description: `${name} helps`, kind, ownerId: 'owner', presetId: null, look: { kind: look[0], palette: look[1] },
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [],
  roles: ['admin'], canAsk: [], limits: LIMITS, power: 'talk', usable: true, unavailable: null, ...extra,
})
const BOTS = [
  bot('shikidan', 'Shikidan', 'preset', ['mochi', 'lilac'], { model: null, power: 'full', ownerId: 'system', tools: { read: true, edit: true, web: true } }),
  bot('biz-preset', 'Biz research', 'preset', ['kumo', 'mint'], { roles: ['admin', 'biz'], tools: { read: true, edit: false, web: true }, projects: ['proj-eiz', 'proj-kchat'], projectNames: ['EizMind', 'KChat'], power: 'read' }),
  bot('market', 'Market news', 'general', ['kumo', 'sky'], { roles: ['admin', 'biz', 'po'], tools: { read: false, edit: false, web: true } }),
  bot('super-dev', 'Super Dev', 'general', ['hoshi', 'lilac'], { roles: ['admin', 'biz', 'po', 'dev'], tools: { read: true, edit: false, web: false }, projects: ['proj-kchat'], projectNames: ['KChat'], power: 'read' }),
  bot('grill', 'Biz grill bot', 'personal', ['kitsune', 'peach'], { presetId: 'biz-preset', roles: [], tools: { read: true, edit: false, web: true }, projects: ['proj-eiz', 'proj-kchat'], projectNames: ['EizMind', 'KChat'], power: 'read' }),
  bot('orphan', 'Old pricing', 'personal', ['mochi', 'paper'], { presetId: 'gone', roles: [], tools: { read: true, edit: false, web: true }, usable: false, unavailable: 'This bot is no longer available' }),
]
const START_POLICY = {
  biz: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: ['proj-eiz', 'proj-kchat'] },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: ['proj-kchat', 'proj-gone'] },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], terminal: 'off' },
}

const project = (folder: string, name: string): Json => ({ id: `proj-${folder}`, name, description: `${name} code`, repos: [`/work/${folder}`], missing: [], bots: [], roles: [] })
const PROJECTS = [project('army', 'Army'), project('eiz', 'EizMind'), project('kchat', 'KChat')]

type Sent = { method: string; url: string; body: Json }
let projects: Json[] = PROJECTS
let policy: Json = structuredClone(START_POLICY)
let policyReply: ((sent: Json) => Response) | null = null
let policyLoads = true
let botsLoad = true
let baseFetch: typeof fetch = globalThis.fetch
const sent: Sent[] = []
const toasts: unknown[] = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const screen = (): HTMLElement => byId('tools-access')
const cell = (role: string, tool: string): HTMLElement => screen().querySelector<HTMLElement>(`.ta-matrix [data-cell="${role}:${tool}"]`)!
const menu = (): HTMLElement | null => screen().querySelector<HTMLElement>('.ta-menu')
const choices = (): string[] => [...menu()!.querySelectorAll('[role="menuitemradio"] .ta-menu-label')].map(entry => entry.textContent!)
const choice = (label: string): HTMLElement => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(entry => entry.querySelector('.ta-menu-label')?.textContent === label)!
const policyPuts = (): Json[] => sent.filter(entry => entry.method === 'PUT' && entry.url === '/api/policy').map(entry => entry.body)
const confirmDialog = (): HTMLDialogElement => byId<HTMLDialogElement>('ta-confirm')
const tab = (label: string): HTMLElement => [...screen().querySelectorAll<HTMLElement>('.ta-tabs [role="tab"]')].find(entry => entry.textContent!.startsWith(label))!
const selectedTab = (): string | null | undefined => screen().querySelector('.ta-tabs [aria-selected="true"]')?.textContent
const key = (target: Element, name: string): void => { target.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) }
const show = async (): Promise<void> => {
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'tools-access' }))
  await flush()
}
const hold = (match: (url: string, method: string) => boolean): Array<() => void> => {
  const pending: Array<() => void> = []
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (match(String(input), init?.method ?? 'GET')) await new Promise<void>(resolve => pending.push(resolve))
    return baseFetch(input, init)
  }) as typeof fetch
  return pending
}
const releaseAll = async (pending: Array<() => void>): Promise<void> => { while (pending.length > 0) { pending.shift()!(); await flush() } }
const boxes = (): string[][] => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map(entry => [entry.textContent!, entry.getAttribute('aria-checked')!])
const CONNECTOR_ROWS = ['slack-read', 'slack-post', 'drive', 'clickup', 'github']
const MEMBERS = ['biz', 'po', 'dev']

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
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, HTMLInputElement: window.HTMLInputElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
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
    const method = init?.method ?? 'GET'
    const payload = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Json
    if (method !== 'GET') sent.push({ method, url, body: payload })
    if (url === '/api/policy' && method === 'PUT') {
      if (policyReply) return policyReply(payload)
      const role = String(payload.role)
      const current = policy[role] as Json
      policy = { ...policy, [role]: Array.isArray(payload.readProjects) ? { ...current, readProjects: payload.readProjects } : { ...current, [String(payload.tool)]: payload.access } }
      return Response.json({ policy })
    }
    if (url === '/api/policy') return policyLoads ? Response.json({ policy }) : new Response('down', { status: 500 })
    if (url === '/api/bots/test') return Response.json({ id: 'test-1' })
    if (url === '/api/jobs/test-1' && method === 'PATCH') return Response.json({ id: 'test-1' })
    if (url === '/api/jobs/test-1/thread') return Response.json({ running: false, messages: [{ role: 'user', kind: 'prompt', jobId: 'test-1', ts: 1, text: 'hello' }, { role: 'assistant', kind: 'text', jobId: 'test-1', text: 'Hi there.' }] })
    if (url === '/api/jobs?chat=test-1') return Response.json({ jobs: [{ id: 'test-1', threadRoot: 'test-1', status: 'done', startedAt: 1, endedAt: 2 }] })
    if (url === '/api/bots') return botsLoad ? Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] }) : new Response('down', { status: 500 })
    if (url.startsWith('/api/bots/')) return Response.json({ bot: BOTS.find(entry => entry.id === decodeURIComponent(url.slice('/api/bots/'.length))) })
    if (url === '/api/providers') return Response.json({ providers: [{ id: 'claude', name: 'Claude', models: ['sonnet', 'opus'], signedIn: true }] })
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    if (url === '/api/projects') return Response.json({ projects })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [], terminals: [] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  baseFetch = globalThis.fetch
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await import('../client/plugins')
  await flush()
})

beforeEach(async () => {
  policy = structuredClone(START_POLICY)
  projects = PROJECTS
  policyReply = null
  policyLoads = true
  botsLoad = true
  globalThis.fetch = baseFetch
  for (const id of ['ta-confirm', 'cfg-leave', 'settings']) if (byId<HTMLDialogElement>(id)?.open) byId<HTMLDialogElement>(id).close()
  if (menu()) key(menu()!, 'Escape')
  doc.querySelector('.acct-menu')?.remove()
  await show()
  sent.length = 0
  toasts.length = 0
})

test('changing a cell puts the policy', async () => {
  expect(screen().hidden).toBe(false)
  expect(selectedTab()).toBe('By role')
  const web = screen().querySelector('.ta-row[data-tool="web"]')!
  expect(web.querySelector('.ta-tool-name')?.textContent).toBe('Web search and pages')
  expect(web.querySelector('.ta-tool-sub')?.textContent).toBe('Used by 4 bots')
  expect(screen().querySelector('.ta-row[data-tool="read"] .ta-tool-sub')?.textContent).toBe('Used by 4 bots')
  expect(cell('biz', 'web').tagName).toBe('BUTTON')
  expect(cell('biz', 'web').textContent).toBe('Allowed')
  cell('biz', 'web').click()
  expect(cell('biz', 'web').getAttribute('aria-expanded')).toBe('true')
  expect(choices()).toEqual(['Allowed', 'Asks first', 'Off'])
  expect([...menu()!.querySelectorAll('[role="menuitemradio"] .ta-menu-desc')].map(entry => entry.textContent)).toEqual(['Bots can use it without asking.', 'The person approves each use in the chat.', 'Biz bots can’t use it.'])
  expect(choice('Allowed').getAttribute('aria-checked')).toBe('true')
  expect(menu()!.querySelector('.ta-menu-note')?.textContent).toBe('Used by 3 Biz bots, including Biz research.')
  expect(doc.activeElement).toBe(choice('Allowed'))
  key(choice('Allowed'), 'ArrowDown')
  expect(doc.activeElement).toBe(choice('Asks first'))
  choice('Asks first').click()
  await flush()
  expect(policyPuts()).toEqual([{ role: 'biz', tool: 'web', access: 'ask' }])
  expect(menu()).toBeNull()
  expect(cell('biz', 'web').textContent).toBe('Asks first')
  expect(doc.activeElement).toBe(cell('biz', 'web'))
  cell('dev', 'web').click()
  expect(menu()!.querySelector('.ta-menu-note')?.textContent).toBe('No Dev bots use it yet.')
  key(choice('Allowed'), 'Escape')
  expect(menu()).toBeNull()
  expect(doc.activeElement).toBe(cell('dev', 'web'))
  expect(policyPuts()).toHaveLength(1)
})

test('edit cells for members are locked Off', () => {
  expect(screen().querySelector('.ta-row[data-tool="edit"] .ta-tool-sub')?.textContent).toBe('Shows as Full access')
  for (const role of MEMBERS) {
    const locked = cell(role, 'edit')
    expect(locked.tagName).toBe('SPAN')
    expect(locked.textContent).toBe('Off')
    expect(locked.getAttribute('aria-disabled')).toBe('true')
    expect(locked.title).toBe('Edit projects and run commands is admin only.')
    locked.click()
    expect(menu()).toBeNull()
  }
  expect(sent).toEqual([])
})

test('turning on Dev terminal asks to confirm with the warning text', async () => {
  expect(screen().querySelector('.ta-row[data-tool="terminal"] .ta-tool-sub')?.textContent).toBe('Raw Claude Code or Codex')
  for (const role of ['biz', 'po']) {
    expect(cell(role, 'terminal').tagName).toBe('SPAN')
    expect(cell(role, 'terminal').title).toBe('Terminals are for Dev only.')
  }
  expect(cell('dev', 'terminal').textContent).toBe('Off')
  cell('dev', 'terminal').click()
  expect(choices()).toEqual(['Allowed', 'Off'])
  choice('Allowed').click()
  await flush()
  expect(confirmDialog().open).toBe(true)
  expect(byId('ta-confirm-head').textContent).toBe('Turn on terminals for Dev?')
  expect(byId('ta-confirm-body').textContent).toBe('A Dev terminal can read everything on this machine, including other people’s chats, saved secrets and the API token.')
  expect(byId('ta-confirm-go').textContent).toBe('Turn on')
  expect(byId('ta-confirm-cancel').textContent).toBe('Cancel')
  expect(policyPuts()).toEqual([])
  byId('ta-confirm-cancel').click()
  await flush()
  expect(confirmDialog().open).toBe(false)
  expect(policyPuts()).toEqual([])
  expect(cell('dev', 'terminal').textContent).toBe('Off')
  cell('dev', 'terminal').click()
  choice('Allowed').click()
  await flush()
  byId('ta-confirm-go').click()
  await flush()
  expect(confirmDialog().open).toBe(false)
  expect(policyPuts()).toEqual([{ role: 'dev', tool: 'terminal', access: 'allowed' }])
  expect(cell('dev', 'terminal').textContent).toBe('Allowed')
  cell('dev', 'terminal').click()
  choice('Off').click()
  await flush()
  expect(confirmDialog().open).toBe(false)
  expect(policyPuts()).toEqual([{ role: 'dev', tool: 'terminal', access: 'allowed' }, { role: 'dev', tool: 'terminal', access: 'off' }])
})

test('connector rows are live cells with the link icon, and no MCP group shows before a server is added', () => {
  expect([...screen().querySelectorAll('.ta-row')].map(row => row.querySelector('.ta-tool-name')?.textContent)).toEqual(['Read projects', 'Edit projects and run commands', 'Terminal', 'Web search and pages', 'Slack · read', 'Slack · post', 'Google Drive', 'ClickUp', 'GitHub'])
  expect([...screen().querySelectorAll('.ta-group-label')].map(label => label.textContent)).toEqual(['Files and commands', 'Research', 'Connectors'])
  for (const tool of CONNECTOR_ROWS) {
    const tile = screen().querySelector(`.ta-row[data-tool="${tool}"] .ta-tile`)!
    expect(tile.querySelector('use')?.getAttribute('href'), tool).toBe('#link-icon')
    expect(tile.textContent, tool).toBe('')
    for (const role of MEMBERS) {
      expect(cell(role, tool).tagName).toBe('BUTTON')
      expect(cell(role, tool).textContent).toBe('Off')
    }
  }
  expect(screen().querySelector('.ta-row[data-tool="web"] .ta-tile use')?.getAttribute('href')).toBe('#search-icon')
  expect(screen().textContent).not.toContain('Not available yet')
})

test('a refused change shows the server message and keeps the old value', async () => {
  policyReply = () => Response.json({ error: 'Admin always has every tool.' }, { status: 400 })
  cell('dev', 'web').click()
  choice('Off').click()
  await flush()
  expect(policyPuts()).toEqual([{ role: 'dev', tool: 'web', access: 'off' }])
  expect(toasts).toEqual(['Admin always has every tool.'])
  expect(cell('dev', 'web').textContent).toBe('Allowed')
  expect(byId('ta-toast').hidden).toBe(true)
  policyReply = () => new Response('down', { status: 500 })
  cell('dev', 'web').click()
  choice('Asks first').click()
  await flush()
  expect(toasts).toEqual(['Admin always has every tool.', 'Couldn’t save. Nothing changed.'])
  expect(cell('dev', 'web').textContent).toBe('Allowed')
})

test('a policy that fails to load offers no edits', async () => {
  for (const failing of ['policy', 'bots']) {
    policyLoads = failing !== 'policy'
    botsLoad = failing !== 'bots'
    await show()
    expect(screen().querySelectorAll('[data-cell]').length).toBe(0)
    expect(screen().querySelector('.ta-failed .bot-note-head')?.textContent).toBe('Couldn’t load Tools and access.')
    expect(toasts).toEqual([])
    policyLoads = true
    botsLoad = true
    screen().querySelector<HTMLElement>('.ta-failed .bot-note-action')!.click()
    await flush()
    expect(screen().querySelector('.ta-failed')).toBeNull()
    expect(cell('biz', 'web').textContent).toBe('Allowed')
  }
  expect(policyPuts()).toEqual([])
})

test('nothing is editable before the policy loads', async () => {
  const pending = hold((url, method) => url === '/api/policy' && method === 'GET')
  await show()
  expect(screen().querySelectorAll('[data-cell]').length).toBe(0)
  expect(screen().querySelector('.ta-matrix')?.getAttribute('aria-busy')).toBe('true')
  expect([...screen().querySelectorAll('.ta-row .ta-cell')].every(entry => entry.textContent === '')).toBe(true)
  await releaseAll(pending)
  expect(screen().querySelector('.ta-matrix')?.hasAttribute('aria-busy')).toBe(false)
  expect(cell('biz', 'web').tagName).toBe('BUTTON')
  expect(policyPuts()).toEqual([])
})

test('the picker lists every project by name and keeps a granted id the list no longer has', async () => {
  cell('po', 'read').click()
  expect(boxes()).toEqual([['Army', 'false'], ['EizMind', 'false'], ['KChat', 'true'], ['proj-gone', 'true']])
  expect(doc.activeElement?.getAttribute('data-project')).toBe('proj-army')
  menu()!.querySelector<HTMLElement>('[data-project="proj-army"]')!.click()
  await flush()
  expect(policyPuts()).toEqual([{ role: 'po', readProjects: ['proj-kchat', 'proj-gone', 'proj-army'] }])
  expect(boxes()).toEqual([['Army', 'true'], ['EizMind', 'false'], ['KChat', 'true'], ['proj-gone', 'true']])
})

test('the picker shows no paths', async () => {
  cell('biz', 'read').click()
  const items = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
  expect(items.map(item => item.title)).toEqual(['Army code', 'EizMind code', 'KChat code'])
  expect(menu()!.textContent).not.toContain('/work')
  expect(screen().querySelector('.ta-matrix')!.textContent).not.toContain('/work')
})

test('with no projects the picker says where to make them', async () => {
  projects = []
  await show()
  cell('dev', 'read').click()
  expect(menu()!.querySelector('.ta-picker-empty')?.textContent).toBe('No projects yet. Make them in a bot’s settings.')
})

test('two quick project changes both land', async () => {
  const pending = hold((url, method) => url === '/api/policy' && method === 'PUT')
  cell('biz', 'read').click()
  menu()!.querySelector<HTMLElement>('[data-project="proj-army"]')!.click()
  menu()!.querySelector<HTMLElement>('[data-project="proj-eiz"]')!.click()
  await flush()
  expect(pending.length).toBe(1)
  await releaseAll(pending)
  expect(policyPuts()).toEqual([{ role: 'biz', readProjects: ['proj-eiz', 'proj-kchat', 'proj-army'] }, { role: 'biz', readProjects: ['proj-kchat', 'proj-army'] }])
  expect((policy.biz as Json).readProjects).toEqual(['proj-kchat', 'proj-army'])
  expect(boxes()).toEqual([['Army', 'true'], ['EizMind', 'false'], ['KChat', 'true']])
  expect([...cell('biz', 'read').querySelectorAll('.ta-project')].map(entry => entry.textContent)).toEqual(['KChat', 'Army'])
})

test('the Admin column is Always and not clickable', () => {
  const heads = [...screen().querySelectorAll('.ta-head .ta-role')]
  expect(heads.map(head => head.textContent)).toEqual(['Admin1', 'Biz', 'PO', 'Dev'])
  for (const row of screen().querySelectorAll<HTMLElement>('.ta-row')) {
    const always = cell('admin', row.dataset.tool!)
    expect(always.tagName).toBe('SPAN')
    expect(always.textContent).toBe('Always')
    expect(always.querySelector('use')?.getAttribute('href')).toBe('#lock-icon')
    always.click()
    expect(menu()).toBeNull()
  }
  expect(sent).toEqual([])
})

test('turning a used tool off names the bots first', async () => {
  cell('biz', 'web').click()
  choice('Off').click()
  await flush()
  expect(confirmDialog().open).toBe(true)
  expect(byId('ta-confirm-head').textContent).toBe('Turn off Web search and pages for Biz?')
  expect(byId('ta-confirm-body').textContent).toBe('These bots lose it from their next message. Their chats keep working without it.')
  expect([...confirmDialog().querySelectorAll('.cfg-confirm-row')].map(row => [row.children[1]!.textContent, row.children[2]!.textContent])).toEqual([['Biz research', 'Preset'], ['Market news', 'General bot'], ['Biz grill bot', 'You']])
  expect(confirmDialog().querySelector('.cfg-confirm-row shiki-spirit')?.getAttribute('kind')).toBe('kumo')
  expect(byId('ta-confirm-go').textContent).toBe('Turn off')
  expect(policyPuts()).toEqual([])
  byId('ta-confirm-cancel').click()
  await flush()
  expect(policyPuts()).toEqual([])
  expect(cell('biz', 'web').textContent).toBe('Allowed')
  cell('biz', 'web').click()
  choice('Off').click()
  await flush()
  byId('ta-confirm-go').click()
  await flush()
  expect(policyPuts()).toEqual([{ role: 'biz', tool: 'web', access: 'off' }])
  expect(cell('biz', 'web').textContent).toBe('Off')
})

test('Undo restores the previous value', async () => {
  cell('po', 'web').click()
  choice('Asks first').click()
  await flush()
  const toast = byId('ta-toast')
  expect(toast.hidden).toBe(false)
  expect(toast.querySelector('span')?.textContent).toBe('Web search and pages set to Asks first for PO.')
  toast.querySelector('button')!.click()
  await flush()
  expect(policyPuts()).toEqual([{ role: 'po', tool: 'web', access: 'ask' }, { role: 'po', tool: 'web', access: 'allowed' }])
  expect(cell('po', 'web').textContent).toBe('Allowed')
  expect(toast.hidden).toBe(true)
})

test('a change that lands during a reload offers no Undo', async () => {
  const pending = hold((url, method) => url === '/api/policy' && method === 'PUT')
  cell('po', 'web').click()
  choice('Asks first').click()
  await flush()
  await show()
  expect(screen().querySelectorAll('[data-cell]').length).toBe(0)
  await releaseAll(pending)
  expect(byId('ta-toast').hidden).toBe(true)
  expect(cell('po', 'web').textContent).toBe('Asks first')
})

test('undoing a terminal turn-off asks first', async () => {
  cell('dev', 'terminal').click()
  choice('Allowed').click()
  byId('ta-confirm-go').click()
  await flush()
  cell('dev', 'terminal').click()
  choice('Off').click()
  await flush()
  sent.length = 0
  byId('ta-toast').querySelector('button')!.click()
  await flush()
  expect(confirmDialog().open).toBe(true)
  expect(byId('ta-confirm-head').textContent).toBe('Turn on terminals for Dev?')
  expect(policyPuts()).toEqual([])
  byId('ta-confirm-cancel').click()
  await flush()
  expect(policyPuts()).toEqual([])
  expect(cell('dev', 'terminal').textContent).toBe('Off')
  expect(byId('ta-toast').hidden).toBe(true)
})

test('Read projects lists the role\'s project names and saves the picked ids', async () => {
  expect([...cell('biz', 'read').querySelectorAll('.ta-project')].map(pill => pill.textContent)).toEqual(['EizMind', 'KChat'])
  expect([...cell('po', 'read').querySelectorAll('.ta-project')].map(pill => pill.textContent)).toEqual(['KChat', 'proj-gone'])
  expect(cell('dev', 'read').textContent).toBe('None')
  expect(cell('dev', 'read').title).toBe('None: the role can’t read any project.')
  cell('po', 'read').click()
  const picker = menu()!
  expect(picker.querySelector('.ta-picker-title')?.textContent).toBe('Pick which projects the role may read.')
  const boxes = (): HTMLElement[] => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
  expect(boxes().map(entry => [entry.textContent, entry.getAttribute('aria-checked')])).toEqual([['Army', 'false'], ['EizMind', 'false'], ['KChat', 'true'], ['proj-gone', 'true']])
  expect(picker.querySelector('[role="menuitemradio"]')).toBeNull()
  boxes()[1]!.click()
  await flush()
  expect(policyPuts()).toEqual([{ role: 'po', readProjects: ['proj-kchat', 'proj-gone', 'proj-eiz'] }])
  expect(menu()).not.toBeNull()
  expect(boxes()[1]!.getAttribute('aria-checked')).toBe('true')
  boxes()[3]!.click()
  await flush()
  expect(policyPuts()[1]).toEqual({ role: 'po', readProjects: ['proj-kchat', 'proj-eiz'] })
  expect(boxes().map(entry => entry.textContent)).toEqual(['Army', 'EizMind', 'KChat', 'proj-gone'])
  key(boxes()[0]!, 'Escape')
  expect(menu()).toBeNull()
  expect([...cell('po', 'read').querySelectorAll('.ta-project')].map(pill => pill.textContent)).toEqual(['KChat', 'EizMind'])
  expect(policyPuts().every(put => !('tool' in put))).toBe(true)
})

test('the Connectors footer opens the Connectors tab', async () => {
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'welcome' }))
  byId('open-connectors').click()
  await flush()
  expect(screen().hidden).toBe(false)
  expect(selectedTab()).toBe('Connectors 0')
  expect(byId('open-connectors').getAttribute('aria-current')).toBe('page')
  expect(screen().querySelector('.ta-mcp-empty')?.textContent).toBe('No MCP servers yet.')
  for (const id of ['ta-add-connector', 'ta-add-mcp']) expect(byId<HTMLButtonElement>(id).disabled).toBe(false)
  tab('MCP servers').click()
  expect(selectedTab()).toBe('MCP servers 0')
  expect(screen().querySelectorAll('.ta-connector')).toHaveLength(0)
  expect(screen().querySelector('.ta-mcp-empty')?.textContent).toBe('No MCP servers yet.')
  expect(byId('open-connectors').getAttribute('aria-current')).toBeNull()
  tab('Connectors').click()
  screen().querySelector<HTMLElement>('.ta-browse')!.click()
  await flush()
  expect(byId('marketplace').hidden).toBe(false)
  expect(screen().hidden).toBe(true)
  await show()
  expect(selectedTab()).toBe('By role')
})

test('Connectors opens its tab after the leave confirm', async () => {
  const { openBotConfig } = await import('../client/bots-screen')
  const dirtyBotSettings = async (): Promise<void> => {
    openBotConfig({ id: 'biz-preset' })
    await flush()
    const instructions = byId<HTMLTextAreaElement>('cfg-instructions')
    instructions.value = 'Unsaved words.'
    instructions.dispatchEvent(new window.Event('input', { bubbles: true }))
    byId('open-connectors').click()
    await flush()
    expect(byId<HTMLDialogElement>('cfg-leave').open).toBe(true)
  }
  await dirtyBotSettings()
  byId('cfg-leave-stay').click()
  await flush()
  expect(screen().hidden).toBe(true)
  byId('open-connectors').click()
  await flush()
  byId('cfg-leave-discard').click()
  await flush()
  expect(screen().hidden).toBe(false)
  expect(selectedTab()).toBe('Connectors 0')
  await dirtyBotSettings()
  byId('cfg-leave-stay').click()
  await flush()
  byId('cfg-instructions').dispatchEvent(new window.Event('input', { bubbles: true }))
  const account = byId('open-account')
  account.click()
  ;[...doc.querySelectorAll<HTMLElement>('.acct-menu [role="menuitem"]')].find(item => item.textContent === 'Tools and access')!.click()
  await flush()
  byId('cfg-leave-discard').click()
  await flush()
  expect(screen().hidden).toBe(false)
  expect(selectedTab()).toBe('By role')
})

test('the account row opens Users, Tools and access and Settings, with no sign-out while team mode is off', async () => {
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'welcome' }))
  const account = byId('open-account')
  expect(account.dataset.dialog).toBeUndefined()
  expect(account.getAttribute('aria-haspopup')).toBe('menu')
  expect(account.getAttribute('aria-label')).toBe('Account')
  expect(account.title).toBe('Account')
  account.click()
  const items = (): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>('.acct-menu [role="menuitem"]')]
  expect(account.getAttribute('aria-expanded')).toBe('true')
  expect(items().map(item => item.textContent)).toEqual(['Users', 'Tools and access', 'My connections', 'Settings', 'Update Shikidan'])
  expect(items().map(item => item.querySelector('use')?.getAttribute('href'))).toEqual(['#users-icon', '#key-icon', '#link-icon', '#settings-icon', '#down-icon'])
  expect(doc.querySelector('.acct-menu .divider')).toBeNull()
  expect(doc.querySelector('.acct-menu .acct-head')).toBeNull()
  expect(doc.activeElement).toBe(items()[0])
  key(items()[0]!, 'ArrowDown')
  expect(doc.activeElement).toBe(items()[1])
  key(items()[1]!, 'Escape')
  expect(doc.querySelector('.acct-menu')).toBeNull()
  expect(account.getAttribute('aria-expanded')).toBe('false')
  expect(doc.activeElement).toBe(account)
  account.click()
  items()[1]!.click()
  await flush()
  expect(doc.querySelector('.acct-menu')).toBeNull()
  expect(screen().hidden).toBe(false)
  expect(selectedTab()).toBe('By role')
  account.click()
  items()[3]!.click()
  expect(byId<HTMLDialogElement>('settings').open).toBe(true)
  expect(doc.querySelector('.acct-menu')).toBeNull()
  expect(doc.activeElement).toBe(account)
  byId<HTMLDialogElement>('settings').close()
  const rail = doc.querySelector<HTMLElement>('.sb-strip .sb-ini')!
  expect(rail.getAttribute('aria-label')).toBe('Account')
  expect(rail.getAttribute('aria-haspopup')).toBe('menu')
  rail.click()
  expect(items().map(item => item.textContent)).toEqual(['Users', 'Tools and access', 'My connections', 'Settings', 'Update Shikidan'])
  expect(rail.getAttribute('aria-expanded')).toBe('true')
  key(items()[0]!, 'Escape')
  expect(doc.activeElement).toBe(rail)
})

test('the Tools and access link in bot settings opens this screen', async () => {
  const { openBotConfig } = await import('../client/bots-screen')
  const startTestChat = async (): Promise<void> => {
    const input = byId<HTMLTextAreaElement>('tc-input')
    input.value = 'hello'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    byId('test-chat').querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
    await flush()
  }
  const link = (): HTMLElement => [...byId('bot-config').querySelectorAll<HTMLElement>('.cfg-link')].find(entry => entry.textContent!.startsWith('Manage tools'))!
  const deletes = (): Sent[] => sent.filter(entry => entry.method === 'PATCH' && entry.url === '/api/jobs/test-1')

  openBotConfig({ id: 'biz-preset' })
  await flush()
  await startTestChat()
  expect(byId('test-chat').querySelector('.tc-turns')?.textContent).toContain('Hi there.')
  link().click()
  await flush()
  expect(byId<HTMLDialogElement>('cfg-leave').open).toBe(false)
  expect(byId('bot-config').hidden).toBe(true)
  expect(screen().hidden).toBe(false)
  expect(selectedTab()).toBe('By role')
  expect(deletes()).toHaveLength(1)

  sent.length = 0
  openBotConfig({ id: 'biz-preset' })
  await flush()
  await startTestChat()
  const instructions = byId<HTMLTextAreaElement>('cfg-instructions')
  instructions.value = 'Unsaved words.'
  instructions.dispatchEvent(new window.Event('input', { bubbles: true }))
  link().click()
  await flush()
  expect(byId<HTMLDialogElement>('cfg-leave').open).toBe(true)
  expect(byId('bot-config').hidden).toBe(false)
  expect(screen().hidden).toBe(true)
  byId('cfg-leave-stay').click()
  await flush()
  expect(deletes()).toHaveLength(0)
  expect(byId('test-chat').querySelector('.tc-turns')?.textContent).toContain('Hi there.')
  link().click()
  byId('cfg-leave-discard').click()
  await flush()
  expect(screen().hidden).toBe(false)
  expect(byId('bot-config').hidden).toBe(true)
  expect(deletes()).toHaveLength(1)
})

test('admins set the Shikidan address and the Slack app people sign in through', async () => {
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'welcome' }))
  byId('open-connectors').click()
  await flush()
  expect(screen().querySelector('.ta-shared-label')?.textContent).toBe('Shared (server use and team mode off)')
  const dialog = byId<HTMLDialogElement>('ta-dialog')
  const field = (): HTMLInputElement[] => [...dialog.querySelectorAll<HTMLInputElement>('.ta-input')]
  const action = (label: string): HTMLElement => [...dialog.querySelectorAll<HTMLElement>('.cfg-confirm-actions button')].find(entry => entry.textContent === label)!
  byId('ta-signin-address').click()
  await flush()
  expect(dialog.querySelector('#ta-dialog-head')?.textContent).toBe('Shikidan address')
  field()[0]!.value = ' https://shiki.example.com '
  action('Save').click()
  await flush()
  expect(sent.at(-1)).toEqual({ method: 'PUT', url: '/api/connectors/address', body: { address: 'https://shiki.example.com' } })
  byId('ta-signin-slack').click()
  await flush()
  expect(dialog.querySelector('#ta-dialog-head')?.textContent).toBe('Slack app for personal sign-in')
  const [clientId, secret] = field()
  clientId!.value = 'slack-client-1'
  secret!.value = 'slack-secret-1'
  expect(secret!.type).toBe('password')
  action('Save').click()
  await flush()
  expect(sent.at(-1)).toEqual({ method: 'PUT', url: '/api/connectors/slack/app', body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-1' } })
})
