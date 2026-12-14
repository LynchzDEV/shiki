import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage, type Viewer } from '../server/views/shell'

const VIEWERS: Record<string, Viewer> = {
  biz: { teamMode: true, role: 'biz', user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' },
  dev: { teamMode: true, role: 'dev', user: { id: 'u-3', name: 'Ravi Patel', email: 'ravi@kumo.co' }, terminal: true, listen: '127.0.0.1:7777' },
  admin: { teamMode: true, role: 'admin', user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co' }, terminal: true, listen: '127.0.0.1:7777' },
}
const AS = process.env.MEMBER_VIEW_AS ?? 'biz'
const START = process.env.MEMBER_VIEW_URL ?? '/'
const isBiz = AS === 'biz' && START === '/'
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(ShellPage({ workspaceDir: '/work', viewer: VIEWERS[AS]! }), { url: `http://127.0.0.1:7777${START}`, pretendToBeVisual: true, virtualConsole })
const doc = window.document

const ADMIN_ONLY = ['/api/plugins/', '/api/quota', '/api/chat/home', '/api/attention', '/api/queue', '/api/studio', '/api/outcomes', '/api/meta', '/api/roles', '/api/secrets', '/api/flow-approval', '/api/users', '/api/auth/status']
const NOW = Date.now()
const chat = (id: string, title: string, bot: string, minutes: number) => ({ kind: 'chat', id, title, updatedAt: NOW - minutes * 60_000, project: null, running: false, agents: [], bot, owner: VIEWERS[AS]!.user!.id })
const history = [
  chat('c-grill', 'Grill my Q3 pitch', 'biz-grill', 1),
  chat('c-deal', 'Deal desk notes', 'deal-desk', 3),
  chat('c-old', 'An old chat', 'retired', 9),
  ...(AS === 'dev' ? [{ kind: 'terminal', id: 't1', title: 'kchat', updatedAt: NOW - 2 * 60_000, cwd: '/work/kchat', engine: 'claude', sessionId: null, live: true }] : []),
]
const bot = (id: string, name: string, kind: string, look: [string, string], unavailable = false) => ({ id, name, description: `${name} helps`, kind, look: { kind: look[0], palette: look[1] }, unavailable: unavailable ? 'This bot is no longer available' : null, usable: !unavailable, engine: 'claude', model: null, allowedModels: [], projects: [], presetId: null, roles: ['biz'] })
const bots = [bot('shikidan', 'Shiki', 'general', ['mochi', 'lilac']), bot('biz-grill', 'Biz grill bot', 'preset', ['kitsune', 'peach']), bot('deal-desk', 'Deal desk bot', 'personal', ['kumo', 'sky']), bot('retired', 'Retired bot', 'preset', ['tama', 'mint'], true)]

const memberPlugins = [{ id: 'computer', name: 'Computer', version: '0.1.0', description: 'A desktop.', runtime: 'trusted', commit: 'c1', screen: 'plugin/screen.ts', enabled: true, updatedAt: '2026-12-15T00:00:00Z', state: 'ok' }]
const requests: string[] = []
const streams: string[] = []
const toasts: string[] = []
const replaced: string[] = []
const jobs: Array<Record<string, unknown>> = []
let chatUsage: { contextPercent: number | null; costUsd: number | null } = { contextPercent: 62, costUsd: 0.42 }
let passwordReply: (body: { current: string; next: string }) => Response = () => Response.json({ user: VIEWERS[AS]!.user })
const signInFirst = (): Response => Response.json({ error: 'Sign in first.' }, { status: 401, headers: { 'x-skd-auth': 'signin' } })
let meReply: () => Response = signInFirst
const connection = (id: string, name: string, mono: string, tone: string) => ({ id, name, mono, tone, status: 'not-connected', as: null, what: '', source: 'none', personal: true })
let myConnections: Array<Record<string, unknown>> = [connection('slack', 'Slack', 'S', 'sakura'), connection('drive', 'Google Drive', 'D', 'mint'), connection('clickup', 'ClickUp', 'C', 'lilac'), connection('github', 'GitHub', 'G', 'paper')]
let staleReplies: Array<() => Promise<Response>> = []
const flush = async (times = 8): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const menuItems = (): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>('.acct-menu [role^="menuitem"]')]
const labels = (): string[] => menuItems().map(item => item.textContent!)
const forAdmins = (): number => toasts.filter(text => text === 'That page is for admins.').length
const real = window.location
const location = {
  get href() { return real.href }, get origin() { return real.origin }, get protocol() { return real.protocol }, get host() { return real.host }, get hostname() { return real.hostname }, get port() { return real.port }, get pathname() { return real.pathname }, get search() { return real.search }, get hash() { return real.hash },
  replace: (url: string) => { replaced.push(url) },
  assign: (url: string) => { replaced.push(url) },
  reload: () => { replaced.push('reload') },
  toString: () => real.href,
}

function closeMenu(): void {
  doc.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
}
function openMenu(): void {
  closeMenu()
  byId('open-account').click()
}
const item = (label: string): HTMLElement => menuItems().find(entry => entry.textContent === label)!
async function openChatWithUsage(): Promise<HTMLElement> {
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-grill' }))
  await flush(16)
  expect(requests).toContain('GET /api/jobs/c-grill/thread')
  return byId('ctx-meter')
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
    window, document: doc, customElements: window.customElements, HTMLCanvasElement: window.HTMLCanvasElement, Option: window.Option, HTMLSelectElement: window.HTMLSelectElement, HTMLDataListElement: window.HTMLDataListElement, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, HTMLInputElement: window.HTMLInputElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
    localStorage: window.localStorage, location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; constructor(url: string) { streams.push(url) } close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
    IntersectionObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
    MutationObserver: window.MutationObserver,
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    requests.push(`${method} ${url}`)
    if (method === 'POST' && url === '/api/jobs') jobs.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    const role = VIEWERS[AS]!.role
    if (url === '/test/signin') return signInFirst()
    if (url === '/test/stale') return staleReplies.shift()!()
    if (url === '/api/auth/me') return meReply()
    if (url === '/test/role') return Response.json({ error: 'Admins only.' }, { status: 403, headers: { 'x-skd-auth': 'role' } })
    if (role !== 'admin' && ADMIN_ONLY.some(prefix => url.startsWith(prefix))) return Response.json({ error: 'Admins only.' }, { status: 403, headers: { 'x-skd-auth': 'role' } })
    if (url === '/api/plugins') return Response.json({ plugins: memberPlugins })
    if (url === '/api/history') return Response.json({ items: history })
    if (url === '/api/bots') return Response.json({ bots, recent: ['biz-grill'], lastBotId: 'biz-grill' })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url === '/api/terminals') return Response.json({ sessions: [] })
    if (url === '/api/auth/logout') return Response.json({ ok: true })
    if (url === '/api/auth/password') return passwordReply(JSON.parse(String(init?.body)) as { current: string; next: string })
    if (url === '/api/jobs/c-grill/thread') return Response.json({ messages: [], usage: chatUsage })
    if (url === '/api/connectors/mine') return Response.json({ connectors: myConnections, address: null })
    if (url === '/api/connectors/mine/github' && method === 'POST') {
      myConnections = myConnections.map(entry => entry.id === 'github' ? { ...entry, status: 'connected', as: 'mai-tan', source: 'personal' } : entry)
      return Response.json({ connector: myConnections.find(entry => entry.id === 'github') })
    }
    if (url.startsWith('/api/jobs/')) return Response.json({ items: [], jobs: [], thread: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push(String((event as CustomEvent).detail)))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await import('../client/terminals')
  await import('../client/shell-activity')
  await import('../client/flow-drawer')
  await import('../client/usage-card')
  await import('../client/access')
  await import('../client/attention')
  await import('../client/plugins')
  await import('../client/queue')
  await flush(12)
})

test.if(isBiz)('a biz viewer gets no toolbar buttons, destinations, Connectors, Marketplace, New terminal', () => {
  expect(doc.body.dataset.role).toBe('biz')
  expect(doc.body.dataset.team).toBe('on')
  expect(doc.querySelector<HTMLElement>('.toolbar nav')!.hidden).toBe(true)
  expect(byId('screen-actions').hidden).toBe(true)
  expect(doc.querySelector<HTMLElement>('.sb-destinations')!.hidden).toBe(true)
  for (const id of ['open-connectors', 'open-marketplace', 'bot-terminal']) expect(byId(id).hidden, id).toBe(true)
  expect(doc.querySelector<HTMLElement>('.sb-open [data-live]')!.hidden).toBe(true)
  const rail = [...doc.querySelectorAll<HTMLElement>('.sb-strip .sb-icon:not([hidden])')].map(icon => icon.dataset.click ?? (icon.hasAttribute('data-account') ? 'account' : icon.getAttribute('aria-label')))
  expect(rail.slice(-2)).toEqual(['open-bots', 'account'])
  expect([...doc.querySelectorAll<HTMLElement>('.sb-foot > :not([hidden])')].map(child => child.id)).toEqual(['open-bots', 'open-account'])
  expect([...doc.querySelectorAll<HTMLElement>('[data-admin]')].every(element => element.hidden)).toBe(true)
})

test.if(isBiz)('the account row names the person and tints their initials by role', () => {
  const row = byId('open-account')
  expect(row.querySelector('.sb-ini')!.textContent).toBe('MT')
  expect(row.querySelector('.sb-ini')!.getAttribute('data-role')).toBe('biz')
  expect(row.querySelector('strong')!.textContent).toBe('Mai Tanaka')
  expect(row.querySelector('small')!.textContent).toBe('Biz')
  expect(doc.querySelector('.sb-strip .sb-ini')!.textContent).toBe('MT')
})

test.if(isBiz)('quiet:show tools-access as biz is refused with the toast', () => {
  for (const screen of ['tools-access', 'studio', 'queue', 'queue-review', 'marketplace', 'users']) {
    const before = forAdmins()
    dispatchEvent(new window.CustomEvent('quiet:show', { detail: screen }))
    expect(forAdmins(), screen).toBe(before + 1)
    expect(doc.getElementById(screen)?.hidden ?? true, screen).toBe(true)
  }
  const before = forAdmins()
  dispatchEvent(new window.CustomEvent('quiet:open-terminal', { detail: { restore: false } }))
  expect(forAdmins()).toBe(before + 1)
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'bots' }))
  expect(byId('bots').hidden).toBe(false)
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'welcome' }))
})

test.if(isBiz)('the member account menu holds Dark theme, My connections, Change password and Sign out', () => {
  openMenu()
  expect(doc.querySelector('.acct-head')!.textContent).toBe('Signed in as mai@kumo.co')
  expect(labels()).toEqual(['Dark theme', 'My connections', 'Change password', 'Sign out'])
  expect(menuItems().map(entry => entry.querySelector('use')?.getAttribute('href'))).toEqual(['#moon-icon', '#link-icon', '#lock-icon', '#signout-icon'])
  expect(item('Dark theme').getAttribute('role')).toBe('menuitemcheckbox')
  expect(doc.querySelectorAll('.acct-menu .divider')).toHaveLength(1)
  expect(doc.querySelector('.acct-menu .divider')!.previousElementSibling).toBe(item('My connections'))
  doc.querySelector('.acct-menu')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(doc.querySelector('.acct-menu')).toBeNull()
})

test.if(isBiz)('My connections lists my own logins and connects GitHub with a pasted token', async () => {
  openMenu()
  item('My connections').click()
  await flush()
  const dialog = byId('ta-dialog')
  expect(dialog.querySelector('#ta-dialog-head')!.textContent).toBe('My connections')
  expect([...dialog.querySelectorAll<HTMLElement>('.my-conn-row')].map(row => row.dataset.id)).toEqual(['slack', 'drive', 'clickup', 'github'])
  expect(dialog.textContent).toContain('Sign-in for Slack and Google Drive works only on the computer running Shikidan')
  expect(dialog.querySelector('[data-id="clickup"]')!.textContent).not.toContain('Use the plugin’s token')
  const github = (): HTMLElement => dialog.querySelector<HTMLElement>('[data-id="github"]')!
  ;[...github().querySelectorAll('button')].find(entry => entry.textContent === 'Connect')!.click()
  await flush()
  expect(dialog.querySelector('#ta-dialog-head')!.textContent).toBe('Connect your GitHub')
  dialog.querySelector<HTMLInputElement>('input')!.value = 'github_pat_mai'
  ;[...dialog.querySelectorAll('button')].find(entry => entry.textContent === 'Connect')!.click()
  await flush()
  expect(requests).toContain('POST /api/connectors/mine/github')
  expect(github().textContent).toContain('Connected as mai-tan')
  expect([...github().querySelectorAll('button')].map(entry => entry.textContent)).toEqual(['Disconnect'])
  ;[...dialog.querySelectorAll('button')].find(entry => entry.textContent === 'Done')!.click()
  expect((dialog as HTMLDialogElement).open).toBe(false)
})

test.if(isBiz)('Dark theme flips the theme and remembers it', () => {
  openMenu()
  expect(item('Dark theme').getAttribute('aria-checked')).toBe('false')
  item('Dark theme').click()
  expect(doc.documentElement.dataset.theme).toBe('dark')
  expect(window.localStorage.getItem('skd.theme')).toBe('dark')
  expect(item('Dark theme').getAttribute('aria-checked')).toBe('true')
  expect(doc.querySelector('.acct-menu')).not.toBeNull()
  item('Dark theme').click()
  expect(doc.documentElement.dataset.theme).toBeUndefined()
  expect(window.localStorage.getItem('skd.theme')).toBe('light')
  closeMenu()
})

test.if(isBiz)('Change password checks the fields, keeps you signed in and says when the current password is wrong', async () => {
  openMenu()
  item('Change password').click()
  const dialog = byId<HTMLDialogElement>('change-password')
  expect(dialog.open).toBe(true)
  expect(doc.querySelector('.acct-menu')).toBeNull()
  expect(dialog.querySelector('#pw-head')!.textContent).toBe('Change password')
  expect([...dialog.querySelectorAll('.pw-label')].map(label => label.textContent)).toEqual(['Current password', 'New password', 'Confirm new password'])
  expect([...dialog.querySelectorAll<HTMLInputElement>('input')].map(input => [input.type, input.autocomplete, input.maxLength])).toEqual([['password', 'current-password', 200], ['password', 'new-password', 200], ['password', 'new-password', 200]])
  expect(doc.activeElement).toBe(byId('pw-current'))
  const save = dialog.querySelector<HTMLButtonElement>('.cfg-confirm-primary')!
  const type = (id: string, value: string): void => { const input = byId<HTMLInputElement>(id); input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })) }
  expect(save.disabled).toBe(true)
  expect(byId('pw-next-help').textContent).toBe('At least 10 characters.')
  type('pw-current', 'long-password-2')
  type('pw-next', 'short')
  type('pw-confirm', 'short')
  expect(save.disabled).toBe(true)
  type('pw-next', 'a-much-longer-password')
  type('pw-confirm', 'a-much-longer-passwurd')
  expect(byId('pw-confirm-help').textContent).toBe('The passwords don’t match.')
  expect(byId('pw-confirm').getAttribute('aria-invalid')).toBe('true')
  expect(save.disabled).toBe(true)
  type('pw-confirm', 'a-much-longer-password')
  expect(byId('pw-confirm-help').hidden).toBe(true)
  expect(byId('pw-confirm').hasAttribute('aria-invalid')).toBe(false)
  expect(save.disabled).toBe(false)

  passwordReply = () => Response.json({ error: 'That email and password don’t match.' }, { status: 401 })
  save.click()
  await flush()
  expect(requests.filter(request => request === 'POST /api/auth/password')).toHaveLength(1)
  expect(byId('pw-current-help').textContent).toBe('That isn’t your current password.')
  expect(byId<HTMLInputElement>('pw-current').value).toBe('')
  expect(byId('pw-current').getAttribute('aria-invalid')).toBe('true')
  expect(doc.activeElement).toBe(byId('pw-current'))
  expect(dialog.open).toBe(true)
  expect(replaced).toEqual([])

  passwordReply = () => Response.json({ error: 'too many tries', retryAfter: 48 }, { status: 429 })
  type('pw-current', 'long-password-2')
  save.click()
  await flush()
  expect(dialog.querySelector('.pw-error')!.textContent).toBe('Too many tries. Try again in 0:48.')

  passwordReply = () => Response.json({ error: 'Sign-in is unavailable.' }, { status: 503 })
  save.click()
  await flush()
  expect(dialog.querySelector('.pw-error')!.textContent).toBe('Sign-in isn’t available right now. Ask your admin to check Shikidan.')

  let sent: unknown = null
  passwordReply = (body) => { sent = body; return Response.json({ user: VIEWERS.biz!.user }) }
  save.click()
  await flush()
  expect(sent).toEqual({ current: 'long-password-2', next: 'a-much-longer-password' })
  expect(dialog.open).toBe(false)
  expect(toasts.at(-1)).toBe('Password changed.')
  expect(replaced).toEqual([])
  openMenu()
  item('Change password').click()
  expect(byId<HTMLInputElement>('pw-current').value).toBe('')
  expect(dialog.querySelector<HTMLElement>('.pw-error')!.hidden).toBe(true)
  dialog.close()
})

test.if(isBiz)('Sign out posts logout and goes to /', async () => {
  openMenu()
  item('Sign out').click()
  await flush()
  expect(requests.at(-1)).toBe('POST /api/auth/logout')
  expect(replaced).toEqual(['/'])
  replaced.length = 0
})

test.if(isBiz)('⌘1–5 never opens an admin screen for a member', async () => {
  const opened: unknown[] = []
  const listener = (event: Event): void => { opened.push((event as CustomEvent).detail) }
  addEventListener('quiet:open-chat', listener)
  const before = forAdmins()
  for (const key of ['1', '2', '3', '4', '5']) {
    doc.dispatchEvent(new window.KeyboardEvent('keydown', { key, metaKey: true, bubbles: true }))
    await flush()
    for (const screen of ['studio', 'queue', 'plugin', 'marketplace', 'tools-access', 'queue-review']) expect(byId(screen).hidden, `${key} ${screen}`).toBe(true)
  }
  removeEventListener('quiet:open-chat', listener)
  expect(opened.length).toBeGreaterThan(0)
  expect(forAdmins()).toBe(before)
})

test.if(isBiz)('a member sees the plugins open to members in the sidebar, and one that is not open says so', async () => {
  expect(requests).toContain('GET /api/plugins')
  const row = doc.querySelector<HTMLElement>('[data-kind="plugin"][data-key="plugin:computer"]')
  expect(row?.textContent).toContain('Computer')
  const before = forAdmins()
  dispatchEvent(new window.CustomEvent('quiet:show-plugin', { detail: 'clickup-board' }))
  await flush(4)
  expect(toasts.at(-1)).toBe('That plugin is not available')
  expect(forAdmins()).toBe(before)
  expect(byId('plugin').hidden).toBe(true)
})

test.if(isBiz)('a member’s composer shows the bot chip, not the AI and model chips', () => {
  expect([...doc.querySelectorAll('#composer .chip')].map(chip => chip.id)).toEqual(['bot-chip'])
})

test.if(isBiz)('a bot not shared with the member’s role shows the lock', () => {
  const row = byId('sidebar-list').querySelector<HTMLElement>('.sb-row[data-key="bot:retired"]')!
  expect(row.querySelector('use[href="#lock-icon"]')).not.toBeNull()
})

test.if(isBiz)('All history opens from the search button for a member', () => {
  byId('search').click()
  expect(byId('history').hidden).toBe(false)
  byId('search').click()
  expect(byId('history').hidden).toBe(true)
})

test.if(isBiz)('the bot picker lists presets for the member’s role', async () => {
  const { pickerGroups, readFeed } = await import('../client/bot-picker')
  expect(pickerGroups(readFeed({ bots, recent: [], lastBotId: null }), '').map(group => group.label)).toContain('Presets for Biz')
})

test.if(isBiz)('a member’s new chat starts without asking for Chat home', async () => {
  dispatchEvent(new window.CustomEvent('quiet:new-chat'))
  await flush()
  const message = byId<HTMLTextAreaElement>('message')
  message.value = 'Hello from Mai'
  message.dispatchEvent(new window.Event('input', { bubbles: true }))
  message.form!.requestSubmit()
  await flush(16)
  expect(jobs.at(-1)).toMatchObject({ purpose: 'chat', cwd: '', prompt: 'Hello from Mai' })
  expect(requests.some(request => request.includes('/api/chat/home'))).toBe(false)
})

test.if(isBiz)('a member’s phone ⋯ stays hidden on every screen', () => {
  for (const screen of ['conversation', 'welcome', 'bots', 'history']) {
    dispatchEvent(new window.CustomEvent('quiet:screen', { detail: screen }))
    expect(byId('screen-actions').hidden, screen).toBe(true)
  }
})

test.if(isBiz)('a member’s composer hides the usage ring', async () => {
  expect((await openChatWithUsage()).hidden).toBe(true)
})

test.if(isBiz)('bot settings and an @ in a new chat ask nothing a member is refused', async () => {
  dispatchEvent(new window.CustomEvent('quiet:new-chat'))
  dispatchEvent(new window.CustomEvent('quiet:bot-config', { detail: { target: { blank: true } } }))
  await flush()
  const message = byId<HTMLTextAreaElement>('message')
  message.value = '@rea'
  message.selectionStart = message.selectionEnd = 4
  message.dispatchEvent(new window.Event('input', { bubbles: true }))
  await Bun.sleep(200)
  await flush()
  expect(requests.filter(request => request.startsWith('GET /api/chat/home') || request.startsWith('GET /api/chat/files?root=&'))).toEqual([])
  message.value = ''
  message.dispatchEvent(new window.Event('input', { bubbles: true }))
})

test.if(isBiz)('members open no admin feeds', () => {
  expect(streams.filter(url => ['/api/attention/stream', '/api/queue/stream'].includes(url) || url.startsWith('/api/studio/events'))).toEqual([])
  expect(requests.filter(request => ADMIN_ONLY.some(prefix => request.split(' ')[1]!.startsWith(prefix)))).toEqual([])
  expect(requests.filter(request => request.endsWith('/api/terminals'))).toEqual([])
})

test.if(isBiz)('a stale 401 that lands after a password change keeps the person signed in', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  staleReplies = [async () => { await held; return signInFirst() }, async () => Response.json({ items: [] })]
  const stale = fetch('/test/stale')
  openMenu()
  item('Change password').click()
  const dialog = byId<HTMLDialogElement>('change-password')
  for (const [id, value] of [['pw-current', 'long-password-2'], ['pw-next', 'a-much-longer-password'], ['pw-confirm', 'a-much-longer-password']] as const) {
    byId<HTMLInputElement>(id).value = value
    byId(id).dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  passwordReply = () => Response.json({ user: VIEWERS.biz!.user })
  meReply = () => Response.json({ teamMode: true, via: 'session', role: 'biz', user: VIEWERS.biz!.user })
  dialog.querySelector<HTMLButtonElement>('.cfg-confirm-primary')!.click()
  await flush()
  expect(dialog.open).toBe(false)
  release()
  const response = await stale
  expect(response.status).toBe(200)
  expect(replaced).toEqual([])
  expect(requests.filter(request => request === 'GET /test/stale')).toHaveLength(2)
  expect(requests.filter(request => request === 'GET /api/auth/me')).toHaveLength(1)
  meReply = signInFirst
})

test.if(isBiz)('a member’s page reloads into the new view once their role or team mode changed, checked on a 403 for a role and on focus', async () => {
  const meAs = (extra: Record<string, unknown>) => () => Response.json({ teamMode: true, via: 'session', role: 'biz', user: VIEWERS.biz!.user, terminal: false, ...extra })
  const asked = () => requests.filter(request => request === 'GET /api/auth/me').length
  const before = asked()
  meReply = meAs({})
  await fetch('/test/role')
  await flush()
  expect(asked()).toBe(before + 1)
  window.dispatchEvent(new window.Event('focus'))
  await flush()
  expect(asked()).toBe(before + 2)
  expect(replaced).toEqual([])
  meReply = meAs({ teamMode: false, via: 'open', role: 'admin', user: null, terminal: true })
  window.dispatchEvent(new window.Event('focus'))
  await flush()
  expect(replaced).toEqual(['reload'])
  replaced.length = 0
  meReply = signInFirst
})

test.if(isBiz)('a 403 for a role keeps a member on the page, and a 401 with x-skd-auth signin goes to /', async () => {
  await fetch('/test/role')
  expect(replaced).toEqual([])
  await fetch('/test/signin')
  expect(replaced).toEqual(['/'])
  await fetch('/test/signin')
  expect(replaced).toEqual(['/'])
})

test.if(AS === 'biz' && START !== '/')(`opening ${START} as biz lands on New chat with the toast`, async () => {
  await flush()
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/')
  expect(byId('studio').hidden).toBe(true)
  expect(byId('users').hidden).toBe(true)
  expect(byId('welcome').hidden).toBe(false)
  expect(forAdmins()).toBe(1)
})

test.if(AS === 'dev')('a dev viewer with terminals keeps New terminal and Terminals', async () => {
  expect(doc.body.dataset.role).toBe('dev')
  expect(doc.querySelector<HTMLElement>('.sb-open [data-live]')!.hidden).toBe(false)
  expect(byId('bot-terminal').hidden).toBe(false)
  expect(byId('open-connectors').hidden).toBe(true)
  expect(doc.querySelector<HTMLElement>('.toolbar nav')!.hidden).toBe(true)
  expect(requests).toContain('GET /api/terminals')
  dispatchEvent(new window.CustomEvent('quiet:terminals', { detail: [{ id: 't2', engine: 'claude', cwd: '/work/kchat', title: 'Fix the login' }] }))
  expect([...byId('sidebar-list').querySelectorAll<HTMLElement>('.sb-terms .sb-row')].map(row => row.dataset.key)).toContain('terminal:t2')
  expect(window.location.search).toBe('?terminal=t1')
  expect(forAdmins()).toBe(0)
  openMenu()
  expect(labels()).toEqual(['Dark theme', 'My connections', 'Change password', 'Sign out'])
  const { pickerGroups, readFeed } = await import('../client/bot-picker')
  expect(pickerGroups(readFeed({ bots, recent: [], lastBotId: null }), '').map(group => group.label)).toContain('Presets for Dev')
})

test.if(AS === 'admin')('the admin account menu in team mode', () => {
  openMenu()
  expect(doc.querySelector('.acct-head')!.textContent).toBe('Signed in as aiko@kumo.co')
  expect(labels()).toEqual(['Users', 'Tools and access', 'My connections', 'Settings', 'Update Shikidan', 'Change password', 'Sign out'])
  expect(menuItems().map(entry => entry.querySelector('use')?.getAttribute('href'))).toEqual(['#users-icon', '#key-icon', '#link-icon', '#settings-icon', '#down-icon', '#lock-icon', '#signout-icon'])
  expect(doc.querySelector('.acct-menu .divider')!.previousElementSibling).toBe(item('Update Shikidan'))
  closeMenu()
  expect([...doc.querySelectorAll<HTMLElement>('[data-admin]')].some(element => element.hidden)).toBe(false)
  expect(byId('settings-team').textContent).toBe('Team mode · On · Manage in Users')
  expect(byId('open-account').querySelector('.sb-ini')!.textContent).toBe('AS')
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'tools-access' }))
  expect(byId('tools-access').hidden).toBe(false)
  expect(forAdmins()).toBe(0)
})

test.if(AS === 'admin')('an admin’s composer shows the percentage in the ring and the full usage in its label', async () => {
  const meter = await openChatWithUsage()
  expect(meter.hidden).toBe(false)
  expect(byId('ctx-text').textContent).toBe('62%')
  expect(meter.getAttribute('aria-label')).toBe('62% of context used · $0.42 so far · Excludes stopped replies')
  expect(byId('ctx-tooltip').textContent).toBe(meter.getAttribute('aria-label'))
  expect(meter.tabIndex).toBe(0)
})

test.if(AS === 'admin')('the usage ring warns at 80 percent, shows cost alone, and hides without usage', async () => {
  const meter = byId('ctx-meter')
  const fill = meter.querySelector<SVGElement>('circle.fill')!
  try {
    chatUsage = { contextPercent: 80, costUsd: null }
    await openChatWithUsage()
    expect(meter.getAttribute('aria-label')).toBe('80% of context used · compacts soon · Excludes stopped replies')
    expect(fill.style.stroke).toBe('var(--danger)')
    chatUsage = { contextPercent: null, costUsd: 21.62 }
    await openChatWithUsage()
    expect(meter.hidden).toBe(false)
    expect(byId('ctx-text').textContent).toBe('$')
    expect(meter.getAttribute('aria-label')).toBe('$21.62 so far · Excludes stopped replies')
    expect(fill.style.visibility).toBe('hidden')
    chatUsage = { contextPercent: null, costUsd: null }
    await openChatWithUsage()
    expect(meter.hidden).toBe(true)
  } finally {
    chatUsage = { contextPercent: 62, costUsd: 0.42 }
  }
})

test.if(AS === 'admin')('a demoted admin’s page reloads once', async () => {
  await fetch('/test/role')
  expect(replaced).toEqual(['/'])
  await fetch('/test/role')
  expect(replaced).toEqual(['/'])
})
