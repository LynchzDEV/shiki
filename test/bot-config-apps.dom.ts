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
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, apps: [], projects: [],
  roles: ['admin'], canAsk: [], limits: LIMITS, power: 'talk', usable: true, unavailable: null, ...extra,
})
const BOTS = [
  bot('biz-preset', 'Biz research', 'preset', ['kumo', 'mint'], { roles: ['admin', 'biz'], tools: { read: false, edit: false, web: true }, apps: ['slack', 'drive'] }),
  bot('po-preset', 'PO preset', 'preset', ['ofuda', 'lilac'], { roles: ['admin', 'po'], tools: { read: false, edit: false, web: false }, apps: ['slack'] }),
  bot('codex-preset', 'Codex preset', 'preset', ['hoshi', 'sky'], { engine: 'codex', model: null, power: 'full', tools: { read: true, edit: true, web: true }, apps: ['slack'] }),
  bot('grill', 'Biz grill bot', 'personal', ['kitsune', 'peach'], { presetId: 'biz-preset', roles: [], tools: { read: false, edit: false, web: true }, apps: ['slack'] }),
]
const PLUGINS = [
  { id: 'computer', name: 'Computer', enabled: true, runtime: 'trusted', tools: [{ name: 'screenshot', readOnly: true }, { name: 'click', readOnly: false }] },
  { id: 'board', name: 'Board', enabled: true, runtime: 'isolated' },
]
const POLICY = {
  biz: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], apps: { 'slack-read': 'allowed', 'slack-post': 'ask', drive: 'allowed', clickup: 'off', 'mcp:figma': 'off' } },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], apps: { 'slack-read': 'allowed', 'slack-post': 'allowed', drive: 'off', clickup: 'ask', 'mcp:figma': 'allowed', 'mcp:army-db': 'allowed', 'plugin:computer': 'allowed' } },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], terminal: 'off', apps: {} },
}
const card_ = (id: string, name: string, mono: string, tone: string, status: string) => ({ id, name, mono, tone, status, as: status === 'connected' ? 'kumo' : null, what: '', failedAt: status === 'signed-out' ? 1 : null, failure: null, rows: [], bots: [] })
const START_CONNECTORS = (): Json[] => [card_('slack', 'Slack', 'S', 'sakura', 'connected'), card_('drive', 'Google Drive', 'D', 'mint', 'connected'), card_('clickup', 'ClickUp', 'C', 'lilac', 'connected'), card_('github', 'GitHub', 'G', 'paper', 'not-connected')]
const tool = (name: string, readOnly = true) => ({ name, description: '', inputSchema: {}, readOnly })
const SERVERS = [
  { id: 'figma', name: 'figma', line: 'https://mcp.figma.com/sse', tools: [tool('get_file'), tool('get_node'), tool('list_comments')], lastOk: 1, lastError: null, status: 'Running' },
  { id: 'army-db', name: 'army-db', line: 'npx army-db', tools: [tool('query'), tool('insert', false)], lastOk: 1, lastError: null, status: 'Running' },
]
const providers = [
  { id: 'claude', name: 'Claude', models: ['sonnet', 'opus', 'haiku'], signedIn: true },
  { id: 'codex', name: 'Codex', models: ['gpt-5.6-sol'], signedIn: true },
]

type Sent = { method: string; url: string; body: Json }
let connectors: Json[] = START_CONNECTORS()
const sent: Sent[] = []
const views: unknown[] = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const card = (section: string): HTMLElement => doc.querySelector<HTMLElement>(`#bot-config .cfg-card[data-section="${section}"]`)!
const switchOf = (row: Element): HTMLButtonElement => row.querySelector<HTMLButtonElement>('[role="switch"]')!
const row = (id: string): HTMLElement => card('tools').querySelector<HTMLElement>(`.cfg-tool[data-tool="${id}"]`)!
const groupRows = (label: string): string[] => [...card('tools').querySelectorAll<HTMLElement>('.cfg-group')].filter(group => group.querySelector('.cfg-group-label')?.textContent === label).flatMap(group => [...group.querySelectorAll<HTMLElement>('.cfg-tool')].map(entry => entry.dataset.tool!))
const nameOf = (id: string): string => row(id).querySelector('.cfg-tool-name')!.firstChild!.textContent!
const descOf = (id: string): string => row(id).querySelector('.cfg-hint')!.textContent!
const badgeOf = (id: string): string | null => row(id).querySelector('.cfg-ask')?.textContent ?? null
const whyOf = (id: string): string | null => row(id).querySelector('.cfg-why')?.textContent ?? null
const isOn = (id: string): boolean => switchOf(row(id)).getAttribute('aria-checked') === 'true'
const save = (): HTMLButtonElement => byId<HTMLButtonElement>('cfg-save')
const of = (method: string, url: string): Sent[] => sent.filter(entry => entry.method === method && entry.url === url)
const open = async (target: Json): Promise<void> => {
  const { openBotConfig } = await import('../client/bots-screen')
  openBotConfig(target as never)
  await flush()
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
    if (url.startsWith('/api/bots/') && method === 'PUT') return Response.json({ bot: { ...payload, id: 'saved', power: 'talk', usable: true, unavailable: null } })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] })
    if (url.startsWith('/api/bots/')) return Response.json({ bot: BOTS.find(entry => entry.id === decodeURIComponent(url.slice('/api/bots/'.length))) })
    if (url === '/api/providers') return Response.json({ providers })
    if (url === '/api/policy') return Response.json({ policy: POLICY })
    if (url === '/api/connectors') return Response.json({ connectors })
    if (url === '/api/mcp') return Response.json({ servers: SERVERS })
    if (url === '/api/plugins') return Response.json({ plugins: PLUGINS })
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    if (url === '/api/projects') return Response.json({ projects: [] })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:show', (event) => views.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

beforeEach(async () => {
  connectors = START_CONNECTORS()
  for (const id of ['cfg-save-confirm', 'cfg-leave', 'bot-remove']) if (byId<HTMLDialogElement>(id).open) byId<HTMLDialogElement>(id).close()
  if (!byId('bot-config').hidden && !byId('cfg-discard').hidden) byId('cfg-discard').click()
  sent.length = 0
  views.length = 0
})

test('admin rows show connected connectors with the design copy', async () => {
  await open({ id: 'biz-preset' })
  expect(groupRows('Connectors')).toEqual(['slack', 'drive', 'clickup'])
  expect(nameOf('slack')).toBe('Slack')
  expect(row('slack').querySelector('.cfg-tool-tile')?.textContent).toBe('S')
  expect(descOf('slack')).toBe('Read channels and post messages.')
  expect(badgeOf('slack')).toBe('Asks first')
  expect(isOn('slack')).toBe(true)
  expect(nameOf('drive')).toBe('Google Drive')
  expect(descOf('drive')).toBe('Read files in shared drives.')
  expect(badgeOf('drive')).toBeNull()
  expect(isOn('drive')).toBe(true)
  expect(descOf('clickup')).toBe('Read and create tasks.')
})

test('a row off for the role is disabled with the why', async () => {
  await open({ id: 'biz-preset' })
  expect(switchOf(row('clickup')).disabled).toBe(true)
  expect(isOn('clickup')).toBe(false)
  expect(whyOf('clickup')).toBe('Off for Biz in Tools and access')
  expect(row('clickup').hasAttribute('data-dim')).toBe(true)
  expect(switchOf(row('mcp:figma')).disabled).toBe(true)
  expect(whyOf('mcp:figma')).toBe('Off for Biz in Tools and access')
  expect(switchOf(row('slack')).disabled).toBe(false)
  expect(whyOf('slack')).toBeNull()
})

test('a row that asks for a ticked role shows Asks first even when it never writes', async () => {
  await open({ id: 'po-preset' })
  expect(badgeOf('clickup')).toBe('Asks first')
  expect(isOn('clickup')).toBe(false)
  expect(badgeOf('drive')).toBeNull()
  expect(whyOf('drive')).toBe('Off for PO in Tools and access')
})

test('ticking a role that has the app off turns it off', async () => {
  await open({ id: 'po-preset' })
  switchOf(row('clickup')).click()
  expect(isOn('clickup')).toBe(true)
  card('roles').querySelector<HTMLButtonElement>('.cfg-roles button[data-role="biz"]')!.click()
  await flush()
  expect(isOn('clickup')).toBe(false)
  expect(switchOf(row('clickup')).disabled).toBe(true)
  expect(whyOf('clickup')).toBe('Off for Biz in Tools and access')
  expect(badgeOf('clickup')).toBeNull()
})

test('member rows use the member copy and the preset limits', async () => {
  await open({ id: 'grill' })
  expect(groupRows('Connectors')).toEqual(['slack', 'drive', 'clickup'])
  expect(descOf('slack')).toBe('Read channels. Posting asks you first.')
  expect(badgeOf('slack')).toBe('Asks first')
  expect(descOf('drive')).toBe('Read files shared with you.')
  expect(isOn('drive')).toBe(false)
  expect(switchOf(row('drive')).disabled).toBe(false)
  expect(descOf('clickup')).toBe('Read tasks. Creating asks you first.')
  expect(switchOf(row('clickup')).disabled).toBe(true)
  expect(whyOf('clickup')).toBe('Not in the Biz research')
  expect(groupRows('MCP servers')).toEqual([])
})

test('Codex bots can turn connectors and MCP servers on like any other bot', async () => {
  await open({ id: 'codex-preset' })
  for (const id of ['slack', 'drive', 'clickup', 'mcp:figma', 'mcp:army-db']) {
    expect(switchOf(row(id)).disabled, id).toBe(false)
    expect(whyOf(id), id).not.toBe('Codex bots can’t use connectors yet.')
  }
  expect(byId('cfg-power').parentElement!.textContent).toMatch(/· Web, Slack$/)
})

test('connectors that aren’t connected are hidden', async () => {
  await open({ id: 'biz-preset' })
  expect(row('github')).toBeNull()
  expect(card('tools').textContent).not.toContain('GitHub')
  expect(card('tools').textContent).not.toContain('Not available yet')
})

test('personal connectors show without a shared login and say each person uses their own', async () => {
  connectors = START_CONNECTORS().map(entry => ({ ...entry, status: 'not-connected', personal: true }))
  await open({ id: 'biz-preset' })
  expect(groupRows('Connectors')).toEqual(['slack', 'drive', 'clickup', 'github'])
  expect(descOf('github')).toBe('Read issues and PRs, and comment. Each person uses their own login.')
  expect(whyOf('drive')).toBeNull()
  expect(isOn('drive')).toBe(true)
  switchOf(row('slack')).click()
  save().click()
  await flush()
  byId('cfg-save-go').click()
  await flush()
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body.apps).toEqual(['drive'])
})

test('a signed-out connector says so, with a sign-in link for admins', async () => {
  connectors = START_CONNECTORS().map(entry => entry.id === 'drive' ? { ...entry, status: 'signed-out' } : entry)
  await open({ id: 'biz-preset' })
  expect(whyOf('drive')).toBe('Signed out. Bots can’t use it until an admin signs in again.Sign in again')
  row('drive').querySelector<HTMLButtonElement>('.cfg-why button')!.click()
  await flush()
  expect(views).toContain('tools-access')
})

test('MCP rows show the tools summary, in added order and tones', async () => {
  await open({ id: 'biz-preset' })
  expect(groupRows('MCP servers')).toEqual(['mcp:figma', 'mcp:army-db'])
  expect(nameOf('mcp:figma')).toBe('figma')
  expect(descOf('mcp:figma')).toBe('3 tools · get file, get node')
  expect(row('mcp:figma').querySelector('.cfg-tool-tile')?.textContent).toBe('F')
  expect(row('mcp:figma').querySelector<HTMLElement>('.cfg-tool-tile')!.style.getPropertyValue('--tone')).toBe('var(--tone-sky)')
  expect(row('mcp:army-db').querySelector<HTMLElement>('.cfg-tool-tile')!.style.getPropertyValue('--tone')).toBe('var(--tone-peach)')
})

test('an MCP server with a write tool asks first once switched on', async () => {
  await open({ id: 'po-preset' })
  expect(badgeOf('mcp:army-db')).toBeNull()
  switchOf(row('mcp:army-db')).click()
  expect(badgeOf('mcp:army-db')).toBe('Asks first')
})

test('a plugin that offers bot tools gets a switch under Plugins; a role with its row off says why', async () => {
  await open({ id: 'biz-preset' })
  expect(groupRows('Plugins')).toEqual(['plugin:computer'])
  expect(groupRows('Connectors')).not.toContain('plugin:computer')
  expect(nameOf('plugin:computer')).toBe('Computer')
  expect(descOf('plugin:computer')).toBe('2 tools · screenshot, click')
  expect(whyOf('plugin:computer')).toBe('Off for Biz in Tools and access')
  expect(switchOf(row('plugin:computer')).disabled).toBe(true)
  await open({ id: 'po-preset' })
  expect(switchOf(row('plugin:computer')).disabled).toBe(false)
  switchOf(row('plugin:computer')).click()
  expect(isOn('plugin:computer')).toBe(true)
  expect(badgeOf('plugin:computer')).toBe('Asks first')
  await open({ id: 'grill' })
  expect(groupRows('Plugins')).toEqual([])
})

test('the picker line lists switched-on apps', async () => {
  await open({ id: 'biz-preset' })
  expect(byId('cfg-power').parentElement!.textContent).toMatch(/· Web, Slack, Drive$/)
  switchOf(row('drive')).click()
  expect(byId('cfg-power').parentElement!.textContent).toMatch(/· Web, Slack$/)
})

test('saving sends apps', async () => {
  await open({ id: 'po-preset' })
  switchOf(row('mcp:figma')).click()
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/po-preset')[0]!.body.apps).toEqual(['slack', 'mcp:figma'])
})

test('a personal bot sends its switched-on apps', async () => {
  await open({ id: 'grill' })
  switchOf(row('drive')).click()
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/grill')[0]!.body.apps).toEqual(['slack', 'drive'])
})
