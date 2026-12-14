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
const NOW = Date.now()
const LIMITS = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
const bot = (id: string, name: string, kind: string, look: [string, string], extra: Json = {}): Json => ({
  id, name, description: `${name} helps`, kind, ownerId: 'owner', presetId: null, look: { kind: look[0], palette: look[1] },
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: true }, apps: [], projects: [],
  roles: ['admin'], canAsk: [], limits: LIMITS, power: 'talk', usable: true, unavailable: null, ...extra,
})
const BOTS = [
  bot('biz-preset', 'Biz research', 'preset', ['kumo', 'mint'], { roles: ['admin', 'biz'], apps: ['slack', 'drive'] }),
  bot('grill', 'Biz grill bot', 'personal', ['kitsune', 'peach'], { presetId: 'biz-preset', apps: ['slack', 'drive'] }),
  bot('pricing', 'Pricing explainer', 'personal', ['mochi', 'sakura'], { presetId: 'biz-preset', apps: ['slack'] }),
  bot('super-dev', 'Super Dev', 'general', ['hoshi', 'lilac'], { roles: ['admin', 'po', 'dev'], apps: ['github', 'mcp:army-db'] }),
]
const START_POLICY = {
  biz: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], apps: { 'slack-read': 'allowed', 'slack-post': 'ask', drive: 'allowed' } },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], apps: { 'slack-read': 'allowed', 'slack-post': 'ask', drive: 'allowed', github: 'ask', 'mcp:figma': 'allowed' } },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], terminal: 'off', apps: { 'slack-read': 'allowed', github: 'allowed', 'mcp:army-db': 'allowed', 'mcp:sentry': 'allowed' } },
}
const look = (kind: string, palette: string): Json => ({ kind, palette })
const users = (count: number): Json[] => Array.from({ length: count }, (_, index) => ({ id: `b${index}`, look: look(['kumo', 'kitsune', 'ofuda', 'mochi', 'hoshi', 'tama'][index % 6]!, 'mint') }))
const DRIVE_FAILED = new Date('2026-11-24T09:00:00').getTime()
const row = (name: string, label: string, sub: string, access: Json): Json => ({ row: name, label, sub, access })
const START_CONNECTORS = (): Json[] => [
  { id: 'slack', name: 'Slack', mono: 'S', tone: 'sakura', status: 'connected', as: '@shikidan', what: 'kumo.slack.com', failedAt: null, failure: null, rows: [row('slack-read', 'Slack · read', 'Channels you’re in', { biz: 'allowed', po: 'allowed', dev: 'allowed' }), row('slack-post', 'Slack · post', 'Send messages', { biz: 'ask', po: 'ask', dev: 'off' })], bots: users(6) },
  { id: 'drive', name: 'Google Drive', mono: 'D', tone: 'mint', status: 'signed-out', as: 'aiko@kumo.co', what: 'Shared drives: Sales, Product', failedAt: DRIVE_FAILED, failure: 'Drive stopped accepting Shikidan’s sign-in', rows: [row('drive', 'Google Drive', 'Shared drives', { biz: 'allowed', po: 'allowed', dev: 'off' })], bots: users(3) },
  { id: 'clickup', name: 'ClickUp', mono: 'C', tone: 'lilac', status: 'not-connected', as: null, what: '', failedAt: null, failure: null, rows: [row('clickup', 'ClickUp', 'Tasks and docs', { biz: 'off', po: 'off', dev: 'off' })], bots: [] },
  { id: 'github', name: 'GitHub', mono: 'G', tone: 'paper', status: 'connected', as: 'kumo-bot', what: 'kumo-co org · 14 repos', failedAt: null, failure: null, rows: [row('github', 'GitHub', 'Issues and PRs', { biz: 'off', po: 'ask', dev: 'allowed' })], bots: users(4) },
]
const tool = (name: string): Json => ({ name, description: name, inputSchema: { type: 'object' }, readOnly: true })
const server = (id: string, line: string, tools: string[], extra: Json = {}): Json => ({ id, name: id, line, transport: 'stdio', tools: tools.map(tool), addedAt: 1, addedBy: 'u-1', lastOk: NOW - 60_000, lastError: null, secretNames: [], status: 'Running', ...extra })
const START_SERVERS = (): Json[] => [
  server('army-db', 'npx @kumo/army-db-mcp --read-only', ['query', 'list_tables', 'describe_table', 'sample_rows']),
  server('figma', 'https://mcp.figma.com/sse', ['read_frames', 'comments', 'export', 'search', 'list_files', 'get_node']),
  server('sentry', 'npx @sentry/mcp-server', [], { lastOk: NOW - 2 * 3_600_000, lastError: '401 token expired', status: 'Failing · 401 token expired' }),
]

type Sent = { method: string; url: string; body: Json }
let policy: Json = structuredClone(START_POLICY)
let connectors: Json[] = START_CONNECTORS()
let servers: Json[] = START_SERVERS()
let plugins: Json[] = []
let mcpTest: (line: string) => Response = () => Response.json({ ok: true, tools: ['list_issues', 'get_issue', 'search', 'list_projects', 'resolve_issue'].map(tool) })
let slackReply: (payload: Json) => Response = () => Response.json({ connector: connectors[0] })
let sentryLog: string[] = []
let restartReply = (): Response => Response.json({ status: 'Running' })
let connectorReads = 0
const opened: string[] = []
const sent: Sent[] = []
const toasts: unknown[] = []
const flush = async (times = 14): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const screen = (): HTMLElement => byId('tools-access')
const cell = (role: string, name: string): HTMLElement => screen().querySelector<HTMLElement>(`.ta-matrix [data-cell="${role}:${name}"]`)!
const rowOf = (name: string): HTMLElement => screen().querySelector<HTMLElement>(`.ta-row[data-tool="${name}"]`)!
const menu = (): HTMLElement | null => screen().querySelector<HTMLElement>('.ta-menu')
const choice = (label: string): HTMLButtonElement => [...menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(entry => entry.querySelector('.ta-menu-label')?.textContent === label)!
const descOf = (label: string): string | null | undefined => choice(label).querySelector('.ta-menu-desc')?.textContent
const tab = (label: string): HTMLElement => [...screen().querySelectorAll<HTMLElement>('.ta-tabs [role="tab"]')].find(entry => entry.textContent!.startsWith(label))!
const dialog = (): HTMLDialogElement => byId<HTMLDialogElement>('ta-dialog')
const dialogText = (selector: string): string | null | undefined => dialog().querySelector(selector)?.textContent
const dialogButton = (label: string): HTMLButtonElement => [...dialog().querySelectorAll<HTMLButtonElement>('.cfg-confirm-actions button')].find(entry => entry.textContent === label)!
const dialogLabels = (): string[] => [...dialog().querySelectorAll<HTMLButtonElement>('.cfg-confirm-actions button')].map(entry => entry.textContent!)
const field = (label: string): HTMLInputElement => [...dialog().querySelectorAll<HTMLElement>('.ta-field')].find(entry => entry.querySelector('.ta-field-label')?.textContent === label)!.querySelector('input')!
const type = (input: HTMLInputElement, value: string): void => { input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })) }
const card = (name: string): HTMLElement => [...screen().querySelectorAll<HTMLElement>('.ta-connector')].find(entry => entry.querySelector('.ta-connector-name')?.textContent === name)!
const mcpRow = (name: string): HTMLElement => [...screen().querySelectorAll<HTMLElement>('.ta-mcp-row')].find(entry => entry.querySelector('.ta-mcp-name')?.textContent === name)!
const posts = (url: string, method = 'POST'): Json[] => sent.filter(entry => entry.method === method && entry.url === url).map(entry => entry.body)
const show = async (): Promise<void> => {
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'tools-access' }))
  await flush()
}
const seenDrive = (): void => window.localStorage.setItem('skd.ta.signedOut.drive', String(DRIVE_FAILED))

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
    open: (url: string) => { opened.push(url); return null },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const payload = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Json
    if (method !== 'GET') sent.push({ method, url, body: payload })
    if (url === '/api/policy' && method === 'PUT') {
      const role = String(payload.role)
      const current = policy[role] as Json
      policy = { ...policy, [role]: { ...current, apps: { ...(current.apps as Json), [String(payload.tool)]: payload.access } } }
      return Response.json({ policy })
    }
    if (url === '/api/policy') return Response.json({ policy })
    if (url === '/api/connectors') { connectorReads++; return Response.json({ connectors }) }
    if (url === '/api/connectors/drive/start') return Response.json({ url: 'https://accounts.google.com/o/oauth2/auth?x=1' })
    if (url === '/api/connectors/slack' && method === 'POST') return slackReply(payload)
    if (url.startsWith('/api/connectors/') && method === 'DELETE') return Response.json({ ok: true })
    if (url === '/api/mcp') return method === 'POST' ? Response.json({ server: server(String(payload.name), String(payload.line), ['list_issues']) }, { status: 201 }) : Response.json({ servers })
    if (url === '/api/mcp/test') return mcpTest(String(payload.line))
    if (url === '/api/mcp/sentry/log') return Response.json({ lines: sentryLog })
    if (url === '/api/mcp/sentry/restart') return restartReply()
    if (url.startsWith('/api/mcp/')) return Response.json({ server: servers[0] })
    if (url === '/api/plugins') return Response.json({ plugins })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] })
    if (url === '/api/projects') return Response.json({ projects: [] })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [], terminals: [] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await import('../client/plugins')
  await flush()
})

beforeEach(async () => {
  policy = structuredClone(START_POLICY)
  connectors = START_CONNECTORS()
  servers = START_SERVERS()
  plugins = []
  mcpTest = () => Response.json({ ok: true, tools: ['list_issues', 'get_issue', 'search', 'list_projects', 'resolve_issue'].map(tool) })
  slackReply = () => Response.json({ connector: connectors[0] })
  sentryLog = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
  restartReply = () => Response.json({ status: 'Running' })
  seenDrive()
  for (const id of ['ta-confirm', 'ta-dialog']) if (byId<HTMLDialogElement>(id).open) byId<HTMLDialogElement>(id).close()
  if (menu()) menu()!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await show()
  sent.length = 0
  toasts.length = 0
})

test('connector rows are live cells with the link icon, and Admin reads Always', () => {
  expect([...screen().querySelectorAll('.ta-group-label')].map(label => label.textContent)).toEqual(['Files and commands', 'Research', 'Connectors', 'MCP servers'])
  expect([...screen().querySelectorAll('.ta-row')].map(entry => (entry as HTMLElement).dataset.tool)).toEqual(['read', 'edit', 'terminal', 'web', 'slack-read', 'slack-post', 'drive', 'clickup', 'github', 'mcp:army-db', 'mcp:figma', 'mcp:sentry'])
  expect(rowOf('slack-read').querySelector('.ta-tool-name')?.textContent).toBe('Slack · read')
  expect(rowOf('slack-read').querySelector('.ta-tool-sub')?.textContent).toBe('Channels you’re in')
  expect(rowOf('github').querySelector('.ta-tile use')?.getAttribute('href')).toBe('#link-icon')
  expect(cell('biz', 'slack-read').tagName).toBe('BUTTON')
  expect(cell('biz', 'slack-read').textContent).toBe('Allowed')
  expect(cell('biz', 'slack-post').textContent).toBe('Asks first')
  expect(cell('biz', 'github').textContent).toBe('Off')
  expect(cell('admin', 'slack-post').textContent).toBe('Always')
  expect(cell('admin', 'mcp:army-db').textContent).toBe('Always')
  expect(screen().textContent).not.toContain('Not available yet')
})

test('the Slack posting menu disables Allowed', () => {
  cell('biz', 'slack-post').click()
  expect(choice('Allowed').disabled).toBe(true)
  expect(descOf('Allowed')).toBe('Posting always asks first.')
  expect(choice('Asks first').getAttribute('aria-checked')).toBe('true')
  expect(menu()!.querySelector('.ta-menu-note')?.textContent).toBe('Used by 3 Biz bots, including Biz research.')
})

test('ClickUp and GitHub say that writing still asks', () => {
  cell('po', 'github').click()
  expect(descOf('Allowed')).toBe('Bots read without asking. Writing still asks.')
  expect(choice('Allowed').disabled).toBe(false)
  cell('dev', 'clickup').click()
  expect(descOf('Allowed')).toBe('Bots read without asking. Writing still asks.')
  cell('biz', 'drive').click()
  expect(descOf('Allowed')).toBe('Bots can use it without asking.')
})

test('turning Slack posting off for Biz asks first with the design copy', async () => {
  cell('biz', 'slack-post').click()
  choice('Off').click()
  await flush()
  const confirm = byId<HTMLDialogElement>('ta-confirm')
  expect(confirm.open).toBe(true)
  expect(byId('ta-confirm-head').textContent).toBe('Turn off Slack posting for Biz?')
  expect(byId('ta-confirm-body').textContent).toBe('These bots stop posting from their next message. They can still read Slack.')
  expect([...confirm.querySelectorAll('.cfg-confirm-row > span:nth-child(2)')].map(entry => entry.textContent)).toEqual(['Biz research', 'Biz grill bot', 'Pricing explainer'])
  expect(byId('ta-confirm-go').textContent).toBe('Turn off')
  byId('ta-confirm-go').click()
  await flush()
  expect(posts('/api/policy', 'PUT')).toEqual([{ role: 'biz', tool: 'slack-post', access: 'off' }])
  expect(cell('biz', 'slack-post').textContent).toBe('Off')
})

test('Cancel on an MCP server’s Turn off puts focus back on that cell', async () => {
  cell('dev', 'mcp:army-db').click()
  choice('Off').click()
  await flush()
  expect(byId<HTMLDialogElement>('ta-confirm').open).toBe(true)
  byId('ta-confirm-cancel').click()
  await flush()
  expect(posts('/api/policy', 'PUT')).toEqual([])
  expect(doc.activeElement).toBe(cell('dev', 'mcp:army-db'))
})

test('another connector row keeps the phase 1 confirm copy', async () => {
  cell('biz', 'drive').click()
  choice('Off').click()
  await flush()
  expect(byId('ta-confirm-head').textContent).toBe('Turn off Google Drive for Biz?')
  expect(byId('ta-confirm-body').textContent).toBe('These bots lose it from their next message. Their chats keep working without it.')
  byId('ta-confirm-cancel').click()
})

test('the MCP group has one row per server, in added order and tones', () => {
  expect(rowOf('mcp:army-db').querySelector('.ta-tool-name')?.textContent).toBe('army-db')
  expect(rowOf('mcp:army-db').querySelector('.ta-tool-sub')?.textContent).toBe('4 tools · query, list tables')
  expect(rowOf('mcp:army-db').querySelector('.ta-tile')?.textContent).toBe('A')
  expect(rowOf('mcp:sentry').querySelector('.ta-tool-sub')?.textContent).toBe('0 tools')
  expect(['army-db', 'figma', 'sentry'].map(id => rowOf(`mcp:${id}`).querySelector<HTMLElement>('.ta-tile')!.style.getPropertyValue('--tone'))).toEqual(['var(--tone-sky)', 'var(--tone-peach)', 'var(--tone-lilac)'])
  expect(cell('dev', 'mcp:army-db').textContent).toBe('Allowed')
  cell('dev', 'mcp:army-db').click()
  expect(menu()!.querySelector('.ta-menu-note')?.textContent).toBe('Used by 1 Dev bot, including Super Dev.')
})

test('a plugin that offers bot tools gets its own row, off for every member role until an admin turns it on', async () => {
  plugins = [
    { id: 'computer', name: 'Computer', enabled: true, runtime: 'trusted', tools: ['screenshot', 'click', 'type'].map(tool) },
    { id: 'board', name: 'Board', enabled: true, runtime: 'isolated' },
    { id: 'quiet', name: 'Quiet', enabled: false, runtime: 'trusted', tools: [tool('x')] },
  ]
  await show()
  expect([...screen().querySelectorAll('.ta-group-label')].map(label => label.textContent)).toEqual(['Files and commands', 'Research', 'Connectors', 'MCP servers', 'Plugins'])
  expect(rowOf('plugin:computer').querySelector('.ta-tool-name')?.textContent).toBe('Computer')
  expect(rowOf('plugin:computer').querySelector('.ta-tool-sub')?.textContent).toBe('3 tools · screenshot, click')
  expect(screen().querySelector('.ta-row[data-tool="plugin:board"]')).toBeNull()
  expect(screen().querySelector('.ta-row[data-tool="plugin:quiet"]')).toBeNull()
  expect(['biz', 'po', 'dev'].map(role => cell(role, 'plugin:computer').textContent)).toEqual(['Off', 'Off', 'Off'])
  expect(cell('admin', 'plugin:computer').textContent).toBe('Always')
  cell('dev', 'plugin:computer').click()
  choice('Allowed').click()
  await flush()
  expect(posts('/api/policy', 'PUT')).toEqual([{ role: 'dev', tool: 'plugin:computer', access: 'allowed' }])
  expect(cell('dev', 'plugin:computer').textContent).toBe('Allowed')
  plugins = []
  await show()
})

test('the tabs count connectors and MCP servers', () => {
  expect([...screen().querySelectorAll('.ta-tabs [role="tab"]')].map(entry => entry.textContent)).toEqual(['By role', 'Connectors 4', 'MCP servers 3'])
})

test('the Connectors tab has four cards with the three statuses and no Notion', () => {
  tab('Connectors').click()
  const cards = [...screen().querySelectorAll<HTMLElement>('.ta-connector')]
  expect(cards.map(entry => entry.querySelector('.ta-connector-name')?.textContent)).toEqual(['Slack', 'Google Drive', 'ClickUp', 'GitHub'])
  expect(screen().textContent).not.toContain('Notion')
  expect(screen().querySelector('.ta-browse')?.textContent).toBe('Browse marketplaceMore connectors and MCP servers, ready to add.')
  for (const entry of cards) expect(entry.querySelector('.ta-connector-tile use')?.getAttribute('href')).toBe('#link-icon')
  expect(card('Slack').querySelector('.ta-connector-what')?.textContent).toBe('kumo.slack.com')
  expect(card('ClickUp').querySelector('.ta-connector-what')?.textContent).toBe('Not connected')
  expect(cards.map(entry => entry.querySelector('.ta-status')?.textContent)).toEqual(['Connected as @shikidan', 'Needs signing in again', 'Not connected', 'Connected as kumo-bot'])
  expect(cards.map(entry => entry.querySelector<HTMLElement>('.ta-status')!.dataset.status)).toEqual(['connected', 'signed-out', 'not-connected', 'connected'])
  expect(cards.map(entry => [...entry.querySelectorAll('.ta-allowed [data-role]')].map(chip => chip.textContent))).toEqual([['Biz', 'PO', 'Dev'], ['Biz', 'PO'], [], ['PO', 'Dev']])
  expect(cards.map(entry => entry.querySelector('.ta-used')?.textContent)).toEqual(['Used by 6 bots', '3 bots can’t read Drive', 'No bots yet', 'Used by 4 bots'])
  expect(cards.map(entry => entry.querySelectorAll('.ta-spirits shiki-spirit').length)).toEqual([3, 3, 0, 3])
  expect(cards.map(entry => entry.querySelector('.ta-connect')?.textContent ?? null)).toEqual([null, 'Sign in', 'Connect', null])
})

test('the MCP table lists each server with its line, status and roles', () => {
  tab('Connectors').click()
  expect(screen().querySelector('.ta-mcp > strong')?.textContent).toBe('MCP servers')
  expect(mcpRow('army-db').querySelector('.ta-mcp-tools')?.textContent).toBe('4 tools · query, list tables')
  expect(mcpRow('army-db').querySelector('code')?.textContent).toBe('npx @kumo/army-db-mcp --read-only')
  expect(mcpRow('army-db').querySelector('.ta-status')?.textContent).toBe('Running')
  expect(mcpRow('sentry').querySelector('.ta-status')?.textContent).toBe('Failing · 401 token expired')
  expect(mcpRow('sentry').querySelector<HTMLElement>('.ta-status')!.dataset.status).toBe('failing')
  expect([...mcpRow('figma').querySelectorAll('[data-role]')].map(chip => chip.textContent)).toEqual(['PO'])
  tab('MCP servers').click()
  expect(screen().querySelectorAll('.ta-connector')).toHaveLength(0)
  expect(screen().querySelectorAll('.ta-mcp-row')).toHaveLength(3)
})

test('the Drive signed-out dialog opens once per failure', async () => {
  window.localStorage.removeItem('skd.ta.signedOut.drive')
  await show()
  expect(dialog().open).toBe(true)
  expect(dialogText('#ta-dialog-head')).toBe('Google Drive signed out')
  expect(dialogText('.cfg-confirm-body')).toBe('Drive stopped accepting Shikidan’s sign-in on Nov 24. 3 bots can’t read Drive until an admin signs in again.')
  expect(dialogLabels()).toEqual(['Later', 'Sign in again'])
  dialogButton('Later').click()
  expect(dialog().open).toBe(false)
  await show()
  expect(dialog().open).toBe(false)
  tab('Connectors').click()
  card('Google Drive').querySelector<HTMLElement>('.ta-status')!.click()
  expect(dialog().open).toBe(true)
  dialogButton('Sign in again').click()
  expect(dialogText('#ta-dialog-head')).toBe('Connect Google Drive')
})

test('Add an MCP server tests before it adds', async () => {
  byId('ta-add-mcp').click()
  expect(dialog().open).toBe(true)
  expect(dialogText('#ta-dialog-head')).toBe('Add an MCP server')
  expect(dialogText('.ta-confirm-tile')).toBe('+')
  expect(dialogLabels()).toEqual(['Cancel', 'Test connection'])
  type(field('Name'), 'sentry two')
  type(field('Command or URL'), 'npx @sentry/mcp-server')
  dialogButton('Test connection').click()
  await flush()
  expect(posts('/api/mcp/test')).toEqual([{ line: 'npx @sentry/mcp-server' }])
  expect(dialogText('.ta-result')).toBe('Connected. Offers 5 tools: list issues, get issue, search, list projects, resolve issue.')
  expect(dialog().querySelector<HTMLElement>('.ta-result')!.dataset.tone).toBe('ok')
  expect(dialogLabels()).toEqual(['Cancel', 'Add server'])
  type(field('Command or URL'), 'npx @sentry/mcp-server --x')
  expect(dialogLabels()).toEqual(['Cancel', 'Test connection'])
  expect(dialog().querySelector('.ta-result')).toBeNull()
  dialogButton('Test connection').click()
  await flush()
  dialogButton('Add server').click()
  await flush()
  expect(posts('/api/mcp')).toEqual([{ name: 'sentry two', line: 'npx @sentry/mcp-server --x' }])
  expect(dialog().open).toBe(false)
})

test('a failed test shows the error and offers no Add', async () => {
  mcpTest = () => Response.json({ ok: false, error: 'spawn npx ENOENT' })
  byId('ta-add-mcp').click()
  type(field('Name'), 'x')
  type(field('Command or URL'), 'npx nope')
  dialogButton('Test connection').click()
  await flush()
  expect(dialogText('.ta-result')).toBe('Can’t start or reach it: spawn npx ENOENT')
  expect(dialog().querySelector<HTMLElement>('.ta-result')!.dataset.tone).toBe('danger')
  expect(dialogLabels()).toEqual(['Cancel', 'Test connection'])
  mcpTest = () => Response.json({ error: 'Enter a command or a URL.' }, { status: 400 })
  dialogButton('Test connection').click()
  await flush()
  expect(dialogText('.ta-result')).toBe('Enter a command or a URL.')
})

test('a failing server opens the not-responding dialog', async () => {
  tab('Connectors').click()
  mcpRow('sentry').click()
  expect(dialog().open).toBe(true)
  expect(dialogText('#ta-dialog-head')).toBe('sentry isn’t responding')
  expect(dialogText('.ta-confirm-tile')).toBe('S')
  expect(dialogText('.cfg-confirm-body')).toBe('It started, then stopped: “401 token expired”. Dev bots that use it answer without sentry data until it’s fixed.')
  expect(dialogText('.ta-result')).toBe('Last worked 2 hours ago')
  expect(dialog().querySelector<HTMLElement>('.ta-result')!.dataset.tone).toBe('danger')
  expect(dialogLabels()).toEqual(['View log', 'Restart'])
  dialogButton('View log').click()
  await flush()
  expect(dialog().querySelector('.ta-result')).toBeNull()
  expect(dialog().querySelector('pre.ta-log')?.textContent?.split('\n')).toHaveLength(12)
  expect(dialog().querySelector('pre.ta-log')?.textContent?.split('\n').at(-1)).toBe('line 30')
  const restart = dialogButton('Restart')
  restart.click()
  expect(restart.disabled).toBe(true)
  restart.click()
  await flush()
  expect(posts('/api/mcp/sentry/restart')).toEqual([{}])
  expect(dialog().open).toBe(false)
})

test('a failed Restart shows why and can be tried again', async () => {
  restartReply = () => Response.json({ error: 'sentry won’t start: npx not found' }, { status: 500 })
  tab('Connectors').click()
  mcpRow('sentry').click()
  dialogButton('Restart').click()
  await flush()
  expect(dialogText('.ta-result')).toBe('sentry won’t start: npx not found')
  expect(dialogButton('Restart').disabled).toBe(false)
})

test('an empty log says so instead of showing a blank box', async () => {
  sentryLog = []
  tab('Connectors').click()
  mcpRow('sentry').click()
  dialogButton('View log').click()
  await flush()
  expect(dialog().querySelector('pre.ta-log')).toBeNull()
  expect(dialogText('.ta-log-empty')).toBe('Nothing in the log yet.')
})

test('a healthy server opens the edit dialog with Remove', async () => {
  tab('Connectors').click()
  mcpRow('army-db').click()
  expect(dialogText('#ta-dialog-head')).toBe('Edit army-db')
  expect(field('Name').value).toBe('army-db')
  expect(field('Command or URL').value).toBe('npx @kumo/army-db-mcp --read-only')
  expect(dialogLabels()).toEqual(['Remove', 'Cancel', 'Save'])
  expect(dialogButton('Remove').className).toBe('cfg-confirm-danger')
  type(field('Name'), 'army')
  dialogButton('Save').click()
  await flush()
  expect(posts('/api/mcp/army-db', 'PUT')).toEqual([{ name: 'army' }])
  mcpRow('army-db').click()
  type(field('Command or URL'), 'npx @kumo/army-db-mcp')
  expect(dialogLabels()).toEqual(['Remove', 'Cancel', 'Test connection'])
  dialogButton('Remove').click()
  expect(sent.filter(entry => entry.method === 'DELETE')).toEqual([])
  dialogButton('Remove').click()
  await flush()
  expect(sent.filter(entry => entry.method === 'DELETE').map(entry => entry.url)).toEqual(['/api/mcp/army-db'])
})

test('connect dialogs send the token and roles, and show a refusal with Try again', async () => {
  tab('Connectors').click()
  slackReply = () => Response.json({ error: 'Sign-in failed: Slack said invalid_auth.' }, { status: 400 })
  card('Google Drive').querySelector<HTMLElement>('.ta-more')!.click()
  expect([...screen().querySelectorAll('.ta-card-menu [role="menuitem"]')].map(item => item.textContent)).toEqual(['Sign in again', 'Disconnect'])
  connectors = connectors.map(entry => entry.id === 'slack' ? { ...entry, status: 'not-connected', as: null, what: '' } : entry)
  await show()
  tab('Connectors').click()
  card('Slack').querySelector<HTMLElement>('.ta-connect')!.click()
  expect(dialogText('#ta-dialog-head')).toBe('Connect Slack')
  expect([...dialog().querySelectorAll('.cfg-role')].map(chip => chip.textContent)).toEqual(['Biz', 'PO', 'Dev'])
  expect(field('Token').type).toBe('password')
  type(field('Token'), 'xoxb-t')
  dialog().querySelector<HTMLElement>('.cfg-role[data-role="biz"]')!.click()
  dialogButton('Connect').click()
  await flush()
  expect(posts('/api/connectors/slack')).toEqual([{ token: 'xoxb-t', roles: ['biz'] }])
  expect(dialogText('.ta-result')).toBe('Sign-in failed: Slack said invalid_auth.')
  expect(dialogLabels()).toEqual(['Cancel', 'Try again'])
  slackReply = () => Response.json({ connector: { ...connectors[0], status: 'connected' } })
  dialogButton('Try again').click()
  await flush()
  expect(dialog().open).toBe(false)
})

test('Drive opens Google in a new tab and reloads the card when the window gets focus back', async () => {
  tab('Connectors').click()
  card('Google Drive').querySelector<HTMLElement>('.ta-connect')!.click()
  expect(dialogText('#ta-dialog-head')).toBe('Connect Google Drive')
  type(field('Client ID'), 'cid')
  type(field('Client secret'), 'secret')
  dialogButton('Connect').click()
  await flush()
  expect(posts('/api/connectors/drive/start')).toEqual([{ clientId: 'cid', clientSecret: 'secret', roles: [] }])
  expect(opened.at(-1)).toBe('https://accounts.google.com/o/oauth2/auth?x=1')
  expect(dialog().open).toBe(false)
  const before = connectorReads
  dispatchEvent(new window.Event('focus'))
  await flush()
  expect(connectorReads).toBe(before + 1)
  dispatchEvent(new window.Event('focus'))
  await flush()
  expect(connectorReads).toBe(before + 1)
})

test('Add connector lists the connectors that aren’t connected', () => {
  byId('ta-add-connector').click()
  expect([...screen().querySelectorAll('.ta-card-menu [role="menuitem"]')].map(item => item.textContent)).toEqual(['ClickUp'])
})

test('a card that isn’t connected keeps its ⋯ menu, which offers Connect', async () => {
  const shows: unknown[] = []
  const onShow = (event: Event) => { shows.push((event as CustomEvent).detail) }
  addEventListener('quiet:show', onShow)
  tab('Connectors').click()
  const more = card('ClickUp').querySelector<HTMLButtonElement>('.ta-more')!
  expect(more.disabled).toBe(false)
  more.click()
  expect([...screen().querySelectorAll('.ta-card-menu [role="menuitem"]')].map(item => item.textContent)).toEqual(['Connect'])
  screen().querySelector<HTMLElement>('.ta-card-menu [role="menuitem"]')!.click()
  removeEventListener('quiet:show', onShow)
  expect(shows).toEqual(['marketplace'])
  expect(menu()).toBeNull()
})

test('a connected ClickUp card offers no Disconnect, only the server’s reason', async () => {
  connectors = connectors.map(entry => entry.id === 'clickup' ? { ...entry, status: 'connected', as: 'aiko@kumo.co', what: 'Kumo workspace' } : entry)
  await show()
  tab('Connectors').click()
  card('ClickUp').querySelector<HTMLElement>('.ta-more')!.click()
  expect([...screen().querySelectorAll('.ta-card-menu [role="menuitem"]')].map(item => item.textContent)).toEqual(['Sign in again'])
  expect(screen().querySelector('.ta-card-menu .ta-card-note')?.textContent).toBe('ClickUp is connected through its plugin. Remove the token in the plugin’s Settings.')
})

test('Disconnect asks first and then forgets the token', async () => {
  tab('Connectors').click()
  card('GitHub').querySelector<HTMLElement>('.ta-more')!.click()
  ;[...screen().querySelectorAll<HTMLElement>('.ta-card-menu [role="menuitem"]')].find(item => item.textContent === 'Disconnect')!.click()
  expect(byId<HTMLDialogElement>('ta-confirm').open).toBe(true)
  expect(byId('ta-confirm-head').textContent).toBe('Disconnect GitHub?')
  expect(byId('ta-confirm-body').textContent).toContain('Delete the token on GitHub too: Settings → Developer settings → Fine-grained tokens.')
  byId('ta-confirm-go').click()
  await flush()
  expect(sent.filter(entry => entry.method === 'DELETE').map(entry => entry.url)).toEqual(['/api/connectors/github'])
})
