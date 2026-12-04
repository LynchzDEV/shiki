import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const viewer = '<script type="application/json" id="skd-viewer">{"teamMode":true,"role":"admin","listen":"127.0.0.1:7798"}</script>'
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${viewer}${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
type Sent = { method: string; url: string; body: Json }

const NOW = Date.now()
const MIN = 60_000
const person = (id: string, name: string, email: string, role: string, running: number, lastActive: number | null, extra: Json = {}): Json => ({ id, name, email, role, tempPassword: false, createdAt: '2026-11-28T00:00:00.000Z', epoch: 1, running, lastActive, ...extra })
const TEAM = [
  person('u-1', 'Aiko Sato', 'aiko@kumo.co', 'admin', 0, NOW - 5_000),
  person('u-2', 'Mai Tanaka', 'mai@kumo.co', 'biz', 2, NOW - 2 * MIN),
  person('u-3', 'Ravi Patel', 'ravi@kumo.co', 'dev', 0, NOW - 8 * MIN),
  person('u-4', 'Tom Reyes', 'tom.reyes@kumo.co', 'po', 0, NOW - 20 * MIN),
  person('u-5', 'Lena Weber', 'lena@kumo.co', 'biz', 0, NOW - 60 * MIN),
  person('u-6', 'Jun Mori', 'jun.mori@kumo.co', 'dev', 0, null, { tempPassword: true }),
]
const bot = (id: string, name: string, owner: string): Json => ({ id, name, description: '', kind: 'personal', presetId: 'p', look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: 'sonnet', tools: {}, roles: [], power: 'talk', usable: true, unavailable: null, owner, mine: owner === 'u-1' })
const BOTS = [bot('deal', 'Deal desk bot', 'u-5'), bot('research', 'Lena’s research', 'u-5'), bot('scribe', 'Sprint scribe', 'u-4')]

let users: Json[] = TEAM
let usersReply: (() => Response) | null = null
let roleReply: (() => Response) | null = null
let writeReply: (() => Response) | null = null
let status: Json = {}
let myId = 'u-1'
let myRole = 'admin'
let usersAsked = 0
let generated = 0
let mailOn = false
let addReply: ((payload: Json) => Response) | null = null
const sent: Sent[] = []
const toasts: unknown[] = []
const copied: string[] = []

const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const screen = (): HTMLElement => byId('users')
const rows = (): HTMLElement[] => [...screen().querySelectorAll<HTMLElement>('.users-row[data-user]')]
const row = (name: string): HTMLElement => rows().find(entry => entry.querySelector('.users-name')?.textContent === name)!
const names = (): string[] => rows().map(entry => entry.querySelector('.users-name')!.textContent!)
const menu = (): HTMLElement | null => screen().querySelector<HTMLElement>('.users-menu')
const option = (label: string): HTMLElement => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(entry => entry.querySelector('.users-menu-label')?.textContent === label)!
const dialog = (): HTMLDialogElement => byId<HTMLDialogElement>('users-dialog')
const head = (): string => dialog().querySelector('.cfg-confirm-head')!.textContent!
const dialogBody = (): string => dialog().querySelector('.cfg-confirm-body')?.textContent ?? ''
const field = (label: string): HTMLInputElement => [...dialog().querySelectorAll('.users-field')].find(entry => entry.querySelector('.users-field-label')?.textContent === label)!.querySelector('input')!
const help = (label: string): string => [...dialog().querySelectorAll('.users-field')].find(entry => entry.querySelector('.users-field-label')?.textContent === label)!.querySelector('.users-help')?.textContent ?? ''
const buttons = (): HTMLButtonElement[] => [...dialog().querySelectorAll<HTMLButtonElement>('.cfg-confirm-actions button')]
const button = (label: string): HTMLButtonElement => buttons().find(entry => entry.textContent === label)!
const type = (input: HTMLInputElement, value: string): void => { input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })) }
const toast = (): HTMLElement => byId('users-toast')
const show = async (): Promise<void> => {
  doc.getElementById('skd-viewer')!.textContent = JSON.stringify({ teamMode: status.on === true, role: myRole, user: { id: myId, name: '', email: '' }, terminal: true, listen: '127.0.0.1:7798' })
  dispatchEvent(new window.CustomEvent('quiet:show', { detail: 'users' }))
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
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async (value: string) => { copied.push(value) } }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const payload = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Json
    if (method !== 'GET') sent.push({ method, url, body: payload })
    if (writeReply !== null && method !== 'GET' && url.startsWith('/api/users')) return writeReply()
    if (url === '/api/auth/me') return Response.json({ teamMode: status.on === true, role: myRole, userId: myId, user: null })
    if (url === '/api/auth/status') return Response.json(status)
    if (url === '/api/users' && method === 'GET') usersAsked++
    if (url === '/api/users' && method === 'GET') return usersReply ? usersReply() : Response.json({ users, removed: [] })
    if (url === '/api/users/password') return Response.json({ password: generated++ % 2 === 0 ? 'plum-river-48' : 'cedar-lamp-17' })
    if (url === '/api/users/u-4/impact?role=dev') return Response.json({ stops: [{ id: 'scribe', name: 'Sprint scribe', preset: 'PO preset' }] })
    if (url === '/api/users/u-4/impact?role=biz') return Response.json({ stops: [{ id: 'notes', name: 'Notes bot', preset: 'Sprint scribe' }] })
    if (url.includes('/impact?role=')) return Response.json({ stops: [] })
    if (url.endsWith('/role') && method === 'PUT') return roleReply ? roleReply() : Response.json({ user: { ...users.find(entry => url.includes(`/${String(entry.id)}/`)), role: payload.role } })
    if (url === '/api/users/u-2/stop-turns') return Response.json({ stopped: 2 })
    if (url === '/api/users/u-2/reset') return Response.json({ user: users[1], password: 'cedar-lamp-17' })
    if (url === '/api/mail') return Response.json({ configured: mailOn })
    if (url === '/api/users' && method === 'POST') return addReply ? addReply(payload) : Response.json({ user: { id: 'u-7', ...payload } })
    if (url.startsWith('/api/users/') && method === 'DELETE') return Response.json({ ok: true, removedBots: ['deal', 'research'] })
    if (url === '/api/auth/on' || url === '/api/auth/off') return Response.json({ on: url.endsWith('/on') })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [], terminals: [] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

beforeEach(async () => {
  users = TEAM
  usersReply = null
  roleReply = null
  writeReply = null
  status = { on: true, plugin: 'auth', pluginState: 'ok', users: 6, admins: 1, sessions: 3, firstAdmin: 'u-1' }
  myId = 'u-1'
  myRole = 'admin'
  generated = 0
  mailOn = false
  addReply = null
  sent.length = 0
  toasts.length = 0
  copied.length = 0
  if (dialog().open) dialog().close()
  toast().hidden = true
  await show()
})

describe('Users list', () => {
  test('rows are sorted by last active and never signed in comes last', () => {
    expect(names()).toEqual(['Aiko Sato', 'Mai Tanaka', 'Ravi Patel', 'Tom Reyes', 'Lena Weber', 'Jun Mori'])
    expect(rows().map(entry => entry.querySelector('.users-seen')!.textContent)).toEqual(['Now', '2 min ago', '8 min ago', '20 min ago', '1 hour ago', 'Never signed in'])
    expect(row('Jun Mori').querySelector('.users-note')!.textContent).toBe('Temporary password')
    expect(row('Mai Tanaka').querySelector('.users-ini')!.textContent).toBe('MT')
    expect(row('Mai Tanaka').querySelector('.users-chats')!.textContent).toBe('2 running · Stop')
    expect(row('Ravi Patel').querySelector('.users-chats')!.textContent).toBe('—')
    expect(row('Mai Tanaka').querySelector('.users-sub')!.textContent).toBe('Biz · mai@kumo.co · 2 min ago')
  })

  test('Stop asks for a second click, then ends someone’s running work and says how many, never which chats', async () => {
    const stop = row('Mai Tanaka').querySelector<HTMLButtonElement>('.users-stop')!
    stop.click()
    await flush()
    expect(sent).toEqual([])
    expect({ armed: stop.dataset.armed, label: stop.getAttribute('aria-label') }).toEqual({ armed: 'true', label: 'Stop all of Mai’s running work and terminals: click again to confirm' })
    stop.click()
    await flush()
    expect(sent).toEqual([{ method: 'POST', url: '/api/users/u-2/stop-turns', body: {} }])
    expect(toasts).toEqual(['Stopped 2.'])
  })

  test('search filters by name and email', async () => {
    const search = byId<HTMLInputElement>('users-search')
    type(search, 'lena')
    expect(names()).toEqual(['Lena Weber'])
    type(search, 'TOM.REYES@')
    expect(names()).toEqual(['Tom Reyes'])
    type(search, 'nobody')
    expect(names()).toEqual([])
    expect(screen().querySelector('.users-empty')!.textContent).toBe('No one matches ‘nobody’.')
    type(search, '')
    expect(names()).toHaveLength(6)
  })

  test('the header counts people and admins', () => {
    expect(screen().querySelector('.users-count')!.textContent).toBe('6 people · 1 admin')
  })

  test('your own row says You · the only admin and cannot be removed', () => {
    const own = row('Aiko Sato')
    expect(own.querySelector('.users-note')!.textContent).toBe('You · the only admin')
    const remove = own.querySelector<HTMLButtonElement>('.users-remove')!
    expect(remove.disabled).toBe(true)
    expect(remove.title).toBe('You can’t remove yourself')
    const chip = own.querySelector<HTMLButtonElement>('.users-role')!
    expect(chip.disabled).toBe(true)
    expect(chip.title).toBe('Make someone else admin first')
    expect(row('Mai Tanaka').querySelector<HTMLButtonElement>('.users-remove')!.disabled).toBe(false)
    expect(row('Mai Tanaka').querySelector<HTMLButtonElement>('.users-reset')!.title).toBe('Reset password')
  })

  test('your own row offers no reset and points to the account menu instead', () => {
    const reset = row('Aiko Sato').querySelector<HTMLButtonElement>('.users-reset')!
    expect(reset.disabled).toBe(true)
    expect(reset.title).toBe('Change your own password from your account menu.')
    row('Aiko Sato').querySelector<HTMLButtonElement>('.users-more')!.click()
    const entry = [...screen().querySelectorAll<HTMLButtonElement>('.users-row-menu [role="menuitem"]')].find(item => item.textContent === 'Reset password')!
    expect(entry.disabled).toBe(true)
    expect(entry.title).toBe('Change your own password from your account menu.')
    row('Aiko Sato').querySelector<HTMLButtonElement>('.users-more')!.click()
    expect(row('Mai Tanaka').querySelector<HTMLButtonElement>('.users-reset')!.disabled).toBe(false)
  })

  test('on another admin’s screen the owner’s row is locked', async () => {
    users = [...TEAM, person('u-7', 'Kenji Ito', 'kenji@kumo.co', 'admin', 0, NOW)]
    status = { ...status, admins: 2 }
    myId = 'u-7'
    await show()
    const owner = row('Aiko Sato')
    expect(owner.querySelector('.users-note')).toBeNull()
    for (const part of ['.users-role', '.users-remove']) {
      const element = owner.querySelector<HTMLButtonElement>(part)!
      expect(element.disabled).toBe(true)
      expect(element.title).toBe('The owner stays admin.')
    }
    expect(row('Kenji Ito').querySelector('.users-note')!.textContent).toBe('You')
    expect(row('Kenji Ito').querySelector<HTMLButtonElement>('.users-role')!.disabled).toBe(false)
  })

  test('only you shows the empty line', async () => {
    users = [TEAM[0]!]
    await show()
    expect(names()).toEqual(['Aiko Sato'])
    expect(screen().querySelector('.users-empty')!.textContent).toBe('Just you so far. Add the first person.')
  })

  test('a member who reaches the screen is told only admins can see people', async () => {
    myRole = 'biz'
    myId = 'u-2'
    usersReply = () => Response.json({ error: 'Admins only.' }, { status: 403 })
    usersAsked = 0
    await show()
    expect(screen().querySelector('.users-empty')!.textContent).toBe('Only admins can see people.')
    expect(screen().querySelector('.users-error')).toBeNull()
    expect(rows()).toEqual([])
    expect(usersAsked).toBe(0)
    expect(screen().querySelector('.users-count')!.textContent).toBe('')
    for (const part of ['.users-team', '#users-add', '.users-search']) expect(screen().querySelector<HTMLElement>(part)!.hidden, part).toBe(true)
    myRole = 'admin'
    myId = 'u-1'
    usersReply = null
    await show()
    for (const part of ['.users-team', '#users-add', '.users-search']) expect(screen().querySelector<HTMLElement>(part)!.hidden, part).toBe(false)
    expect(names()).toContain('Aiko Sato')
  })

  test('a failed load offers Try again', async () => {
    usersReply = () => new Response('down', { status: 500 })
    await show()
    expect(screen().querySelector('.users-error')!.textContent).toBe('Couldn’t load users · Try again')
    usersReply = null
    screen().querySelector<HTMLButtonElement>('.users-error button')!.click()
    await flush()
    expect(names()).toHaveLength(6)
  })

  test('without the sign-in plugin the list says so and the switch is off, with no refused request for people', async () => {
    usersReply = () => Response.json({ error: 'Install and turn on the sign-in plugin first.' }, { status: 409 })
    status = { on: false, plugin: 'auth', pluginState: 'not-installed', users: null, admins: null, sessions: 0, firstAdmin: null }
    const asked = usersAsked
    await show()
    expect(usersAsked).toBe(asked)
    expect(screen().querySelector('.users-error')!.textContent).toBe('Install and turn on the sign-in plugin first.')
    const toggle = byId<HTMLButtonElement>('users-team-switch')
    expect(toggle.disabled).toBe(true)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  test('a name with markup renders as text', async () => {
    users = [...TEAM, person('u-8', '<img src=x onerror=alert(1)>', 'x@kumo.co', 'biz', 0, null)]
    await show()
    expect(screen().querySelector('img')).toBeNull()
    expect(names()).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('role menu', () => {
  const openMenu = async (name: string): Promise<void> => {
    row(name).querySelector<HTMLButtonElement>('.users-role')!.click()
    await flush()
  }

  test('the role menu shows the impact before applying', async () => {
    await openMenu('Tom Reyes')
    expect([...menu()!.querySelectorAll('.users-menu-label')].map(entry => entry.textContent)).toEqual(['Admin', 'Biz', 'PO', 'Dev'])
    expect(option('PO').getAttribute('aria-checked')).toBe('true')
    expect(option('Dev').querySelector('.users-menu-desc')!.textContent).toBe('Chats and bots shared with Dev.')
    option('Dev').dispatchEvent(new window.Event('focus'))
    await flush()
    const note = menu()!.querySelector('.users-impact')!
    expect(note.textContent).toBe('Moving Tom to Dev: Sprint scribe uses the PO preset and will stop working.')
    expect(note.querySelector('b')!.textContent).toBe('Sprint scribe')
    option('Biz').dispatchEvent(new window.Event('pointerenter'))
    await flush()
    expect(menu()!.querySelector('.users-impact')!.textContent).toBe('Moving Tom to Biz: Notes bot uses the Sprint scribe preset and will stop working.')
    option('Admin').dispatchEvent(new window.Event('pointerenter'))
    await flush()
    expect(menu()!.querySelector('.users-impact')!.textContent).toBe('Moving Tom to Admin: no bots stop working.')
    expect(sent).toEqual([])
  })

  test('a role pick applies at once with an 8-second Undo', async () => {
    await openMenu('Tom Reyes')
    option('Dev').click()
    await flush()
    expect(sent).toEqual([{ method: 'PUT', url: '/api/users/u-4/role', body: { role: 'dev' } }])
    expect(menu()).toBeNull()
    expect(toast().hidden).toBe(false)
    expect(toast().querySelector('span')!.textContent).toBe('Tom Reyes is now Dev.')
    toast().querySelector('button')!.click()
    await flush()
    expect(sent.at(-1)).toEqual({ method: 'PUT', url: '/api/users/u-4/role', body: { role: 'po' } })
    expect(toast().hidden).toBe(true)
  })

  test('a refused role change reopens the menu on the old role', async () => {
    roleReply = () => new Response('down', { status: 500 })
    await openMenu('Tom Reyes')
    option('Dev').click()
    await flush()
    expect(toasts).toEqual(['Couldn’t change Tom’s role.'])
    expect(menu()).not.toBeNull()
    expect(option('PO').getAttribute('aria-checked')).toBe('true')
  })

  test('picking the current role changes nothing', async () => {
    await openMenu('Tom Reyes')
    option('PO').click()
    await flush()
    expect(sent).toEqual([])
    expect(menu()).toBeNull()
  })

  test('Escape closes the menu and returns focus to the chip', async () => {
    await openMenu('Tom Reyes')
    menu()!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(menu()).toBeNull()
    expect(doc.activeElement).toBe(row('Tom Reyes').querySelector('.users-role'))
  })

  test('the phone row menu holds Change role, Reset password and Remove', async () => {
    row('Mai Tanaka').querySelector<HTMLButtonElement>('.users-more')!.click()
    const entries = [...screen().querySelectorAll('.users-row-menu [role="menuitem"]')].map(entry => entry.textContent)
    expect(entries).toEqual(['Change role', 'Reset password', 'Remove'])
    ;[...screen().querySelectorAll<HTMLElement>('.users-row-menu [role="menuitem"]')][0]!.click()
    await flush()
    expect(option('Biz').getAttribute('aria-checked')).toBe('true')
  })
})

describe('dialogs', () => {
  test('Add user fills a generated password and refuses a used email', async () => {
    byId('users-add').click()
    await flush()
    expect(dialog().open).toBe(true)
    expect(head()).toBe('Add a person')
    expect(field('Temporary password').value).toBe('plum-river-48')
    expect(field('Temporary password').readOnly).toBe(true)
    expect(help('Email')).toBe('Used to sign in. Shikidan sends no email.')
    expect(dialog().querySelector('.users-seg [aria-pressed="true"]')!.textContent).toBe('Biz')
    expect(button('Add user').disabled).toBe(true)
    type(field('Name'), 'Mai Tanaka')
    type(field('Email'), 'Mai@kumo.co')
    expect(help('Email')).toBe('mai@kumo.co already has an account.')
    expect(field('Email').closest('.users-field')!.hasAttribute('data-error')).toBe(true)
    expect(button('Add user').disabled).toBe(true)
    type(field('Name'), 'Kenji Ito')
    type(field('Email'), 'kenji@kumo.co')
    expect(help('Temporary password')).toBe('Share it with Kenji directly. You can reset it any time.')
    expect(button('Add user').disabled).toBe(false)
    dialog().querySelector<HTMLButtonElement>('.users-copy')!.click()
    await flush()
    expect(copied).toEqual(['plum-river-48'])
    ;[...dialog().querySelectorAll<HTMLButtonElement>('.users-seg button')].find(entry => entry.textContent === 'PO')!.click()
    button('Add user').click()
    await flush()
    expect(sent).toEqual([{ method: 'POST', url: '/api/users', body: { name: 'Kenji Ito', email: 'kenji@kumo.co', role: 'po', password: 'plum-river-48' } }])
    expect(dialog().open).toBe(false)
  })

  test('with email set up, Add user says an invite goes out and confirms it was sent', async () => {
    mailOn = true
    addReply = payload => Response.json({ user: { id: 'u-7', ...payload }, invite: 'sent' })
    byId('users-add').click()
    await flush()
    expect(help('Email')).toBe('Used to sign in. They’ll get an email with a link to choose a password.')
    type(field('Name'), 'Kenji Ito')
    type(field('Email'), 'kenji@kumo.co')
    expect(help('Temporary password')).toBe('Kenji can also sign in with this. You can reset it any time.')
    button('Add user').click()
    await flush()
    expect(toasts).toContain('Emailed an invite to kenji@kumo.co.')
  })

  test('a failed invite says why and to share the password', async () => {
    mailOn = true
    addReply = payload => Response.json({ user: { id: 'u-7', ...payload }, invite: 'failed', inviteError: 'Resend refused the mail (403): The shikidan.com domain is not verified.' })
    byId('users-add').click()
    await flush()
    type(field('Name'), 'Kenji Ito')
    type(field('Email'), 'kenji@kumo.co')
    button('Add user').click()
    await flush()
    expect(toasts).toContain('Couldn’t email the invite: Resend refused the mail (403): The shikidan.com domain is not verified. Share the temporary password with Kenji yourself.')
  })

  test('a refused add shows the reason on its field', async () => {
    byId('users-add').click()
    await flush()
    type(field('Name'), 'Kenji Ito')
    type(field('Email'), 'kenji@kumo')
    expect(button('Add user').disabled).toBe(true)
    field('Email').dispatchEvent(new window.Event('blur'))
    expect(help('Email')).toBe('That email doesn’t look right.')
  })

  test('Reset shows the new password once', async () => {
    row('Mai Tanaka').querySelector<HTMLButtonElement>('.users-reset')!.click()
    await flush()
    expect(sent).toEqual([{ method: 'POST', url: '/api/users/u-2/reset', body: {} }])
    expect(head()).toBe('New password for Mai')
    expect(dialogBody()).toBe('Mai is signed out on every device. Share this with them; it won’t be shown again.')
    expect(field('Password').value).toBe('cedar-lamp-17')
    expect(buttons().map(entry => entry.textContent)).toEqual(['Done'])
    button('Done').click()
    expect(dialog().open).toBe(false)
  })

  test('Remove names what goes and what stays', async () => {
    row('Lena Weber').querySelector<HTMLButtonElement>('.users-remove')!.click()
    await flush()
    expect(head()).toBe('Remove Lena Weber?')
    expect(dialogBody()).toBe('Lena can’t sign in any more and their 2 bots are removed. Their chats stay on this computer, and nobody can open them in Shikidan.')
    expect(buttons().map(entry => entry.textContent)).toEqual(['Cancel', 'Remove Lena'])
    expect(sent).toEqual([])
    button('Remove Lena').click()
    await flush()
    expect(sent).toEqual([{ method: 'DELETE', url: '/api/users/u-5', body: {} }])
    expect(dialog().open).toBe(false)
  })

  test('a removal or reset that was not confirmed shows a muted line, and Remove sends it again', async () => {
    users = [...TEAM.slice(0, 4), person('u-5', 'Lena Weber', 'lena@kumo.co', 'biz', 6, NOW - 60 * MIN, { removalUnconfirmed: true }), person('u-6', 'Jun Mori', 'jun.mori@kumo.co', 'dev', 0, null, { tempPassword: true, resetUnconfirmed: true })]
    await show()
    expect(row('Lena Weber').querySelector('.users-pending')!.textContent).toBe('Removal not confirmed. Remove again.')
    expect(row('Jun Mori').querySelector('.users-pending')!.textContent).toBe('Reset not confirmed. Reset again.')
    expect(row('Mai Tanaka').querySelector('.users-pending')).toBeNull()
    row('Lena Weber').querySelector<HTMLButtonElement>('.users-remove')!.click()
    await flush()
    button('Remove Lena').click()
    await flush()
    expect(sent).toEqual([{ method: 'DELETE', url: '/api/users/u-5', body: {} }])
  })

  test('a row whose removal was not confirmed offers only Remove again', async () => {
    users = [...TEAM.slice(0, 4), person('u-5', 'Lena Weber', 'lena@kumo.co', 'biz', 6, NOW - 60 * MIN, { removalUnconfirmed: true }), TEAM[5]!]
    await show()
    const lena = row('Lena Weber')
    expect(lena.querySelector<HTMLButtonElement>('.users-role')!.disabled).toBe(true)
    expect(lena.querySelector<HTMLButtonElement>('.users-reset')!.disabled).toBe(true)
    expect(lena.querySelector<HTMLButtonElement>('.users-remove')!.disabled).toBe(false)
    expect(lena.querySelector<HTMLButtonElement>('.users-remove')!.getAttribute('aria-label')).toBe('Remove again')
    lena.querySelector<HTMLButtonElement>('.users-more')!.click()
    const offered = [...screen().querySelectorAll<HTMLButtonElement>('.users-row-menu [role="menuitem"]')].filter(entry => !entry.disabled)
    expect(offered.map(entry => entry.textContent)).toEqual(['Remove again'])
  })

  test('a failed remove, reset, role change or add reloads the list, so a not-confirmed mark shows at once', async () => {
    const lena = (extra: Json) => person('u-5', 'Lena Weber', 'lena@kumo.co', 'biz', 6, NOW - 60 * MIN, extra)
    writeReply = () => Response.json({ error: 'The change may still have gone through. Check the list.' }, { status: 503 })
    row('Lena Weber').querySelector<HTMLButtonElement>('.users-remove')!.click()
    await flush()
    users = [...TEAM.slice(0, 4), lena({ removalUnconfirmed: true }), TEAM[5]!]
    button('Remove Lena').click()
    await flush()
    expect(dialog().querySelector('.users-dialog-error')!.textContent).toBe('The change may still have gone through. Check the list.')
    expect(row('Lena Weber').querySelector('.users-pending')!.textContent).toBe('Removal not confirmed. Remove again.')
    dialog().close()
    users = [TEAM[0]!, { ...TEAM[1]!, resetUnconfirmed: true }, ...TEAM.slice(2)]
    row('Mai Tanaka').querySelector<HTMLButtonElement>('.users-reset')!.click()
    await flush()
    expect(row('Mai Tanaka').querySelector('.users-pending')!.textContent).toBe('Reset not confirmed. Reset again.')
    const beforeRole = usersAsked
    row('Tom Reyes').querySelector<HTMLButtonElement>('.users-role')!.click()
    await flush()
    option('Dev').click()
    await flush()
    expect(usersAsked).toBe(beforeRole + 1)
    byId('users-add').click()
    await flush()
    const beforeAdd = usersAsked
    type(field('Name'), 'Nia Tan')
    type(field('Email'), 'nia@kumo.co')
    button('Add user').click()
    await flush()
    expect(usersAsked).toBe(beforeAdd + 1)
  })

  test('turning team mode on asks for your sign-in the first time', async () => {
    status = { on: false, plugin: 'auth', pluginState: 'ok', users: 0, admins: 0, sessions: 0, firstAdmin: null }
    users = []
    await show()
    expect(byId('users-team-title').textContent).toBe('Team mode is off')
    expect(screen().querySelector('.users-team-line')!.textContent).toBe('Anyone who can reach this address gets full access. Turn it on to make people sign in.')
    expect(screen().querySelector('.users-count')!.textContent).toBe('')
    expect(screen().querySelector('.users-empty')!.textContent).toBe('No one here yet. Turn on team mode to become the first admin.')
    byId('users-team-switch').click()
    await flush()
    expect(head()).toBe('Turn on team mode')
    expect(dialogBody()).toBe('People will need to sign in. You become the first admin; set your own sign-in first.')
    expect([...dialog().querySelectorAll('.users-field-label')].map(entry => entry.textContent)).toEqual(['Your email', 'Your password'])
    expect(help('Your password')).toBe('At least 10 characters.')
    expect(field('Your password').type).toBe('password')
    type(field('Your email'), 'aiko@kumo.co')
    type(field('Your password'), 'long-password-1')
    button('Turn on').click()
    await flush()
    expect(sent).toEqual([{ method: 'POST', url: '/api/auth/on', body: { email: 'aiko@kumo.co', password: 'long-password-1' } }])
  })

  test('turning team mode back on asks an admin to sign in', async () => {
    status = { on: false, plugin: 'auth', pluginState: 'ok', users: 6, admins: 1, sessions: 0, firstAdmin: 'u-1' }
    await show()
    byId('users-team-switch').click()
    await flush()
    expect(dialogBody()).toBe('People will need to sign in. Sign in with an admin account to turn it on.')
  })

  test('a wrong sign-in keeps the dialog open with the reason', async () => {
    status = { on: false, plugin: 'auth', pluginState: 'ok', users: 6, admins: 1, sessions: 0, firstAdmin: 'u-1' }
    await show()
    const real = globalThis.fetch
    globalThis.fetch = (async (input: string, init?: RequestInit) => String(input) === '/api/auth/on' ? Response.json({ error: 'That email and password don’t match.' }, { status: 401 }) : real(input, init)) as typeof fetch
    byId('users-team-switch').click()
    await flush()
    type(field('Your email'), 'aiko@kumo.co')
    type(field('Your password'), 'wrong-password')
    button('Turn on').click()
    await flush()
    globalThis.fetch = real
    expect(dialog().open).toBe(true)
    expect(dialog().querySelector('.users-dialog-error')!.textContent).toBe('That email and password don’t match.')
  })

  test('turning team mode off spells out the access change', async () => {
    expect(byId('users-team-title').textContent).toBe('Team mode is on')
    expect(byId('users-team-switch').getAttribute('aria-checked')).toBe('true')
    byId('users-team-switch').click()
    await flush()
    expect(head()).toBe('Turn off team mode?')
    expect(dialogBody()).toBe('Everyone is signed out. Shikidan opens without sign-in, and anyone who can reach 127.0.0.1:7798 gets full access, as before. Users, roles and owners are kept for when you turn it back on.')
    expect(buttons().map(entry => entry.textContent)).toEqual(['Cancel', 'Turn off'])
    button('Turn off').click()
    await flush()
    expect(sent).toEqual([{ method: 'POST', url: '/api/auth/off', body: {} }])
  })
})
