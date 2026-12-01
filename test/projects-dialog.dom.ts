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
type Project = { id: string; name: string; description: string; repos: string[]; missing: string[]; bots: Array<{ id: string; name: string }>; roles: string[] }
const LIMITS = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
const bot = (id: string, name: string, kind: string, extra: Json = {}): Json => ({
  id, name, description: '', kind, ownerId: 'owner', presetId: null, look: { kind: 'kumo', palette: 'mint' },
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: false }, projects: [], projectNames: [], hasRepos: false,
  roles: ['admin'], canAsk: [], limits: LIMITS, power: 'read', usable: true, unavailable: null, missingProjects: [], ...extra,
})
const BOTS = [
  bot('shikidan', 'Shiki', 'general', { roles: ['admin', 'biz', 'po', 'dev'], model: null, power: 'full', ownerId: 'system', tools: { read: true, edit: true, web: true } }),
  bot('biz-preset', 'Biz research', 'preset', { roles: ['admin', 'biz'] }),
  bot('moni', 'moni bot', 'preset', { projects: ['proj-kt'], projectNames: ['KlangTech'], hasRepos: true }),
  bot('mine', 'My moni', 'personal', { presetId: 'moni', projects: ['proj-kt'], projectNames: ['KlangTech'], hasRepos: true, roles: [] }),
]
const KLANGTECH: Project = { id: 'proj-kt', name: 'KlangTech', description: 'Call center', repos: ['/h/kt/api', '/h/kt/klangtech-army'], missing: [], bots: [{ id: 'moni', name: 'moni bot' }], roles: [] }
const BACKOFFICE: Project = { id: 'proj-bo', name: 'backoffice', description: '', repos: ['/h/kt/backoffice'], missing: [], bots: [], roles: [] }
const REPOS = { home: '/h/kt', truncated: false, repos: [{ name: 'api', path: '/h/kt/api' }, { name: 'backoffice', path: '/h/kt/backoffice' }, { name: 'klangtech-army', path: '/h/kt/klangtech-army' }] }
const POLICY = {
  biz: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: ['proj-kt'] },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [] },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], terminal: 'off' },
}
const providers = [{ id: 'claude', name: 'Claude', models: ['sonnet', 'opus'], signedIn: true }]

type Sent = { method: string; url: string; body: Json }
let projects: Project[] = []
let repos: Json = REPOS
let projectReply: (sent: Json) => Response = (payload) => Response.json({ project: { id: 'proj-new', ...payload } })
let thread: Json[] = []
const sent: Sent[] = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const dialog = (): HTMLDialogElement => byId<HTMLDialogElement>('projects')
const confirmDialog = (): HTMLDialogElement => byId<HTMLDialogElement>('project-confirm')
const readRow = (): HTMLElement => doc.querySelector<HTMLElement>('#bot-config .cfg-card[data-section="tools"] .cfg-tool[data-tool="read"]')!
const chips = (): HTMLButtonElement[] => [...readRow().querySelectorAll<HTMLButtonElement>('.cfg-project')]
const chip = (id: string): HTMLButtonElement => readRow().querySelector<HTMLButtonElement>(`.cfg-project[data-project="${id}"]`)!
const link = (label: string): HTMLButtonElement => [...readRow().querySelectorAll<HTMLButtonElement>('.cfg-project-actions .cfg-link')].find(entry => entry.textContent === label)!
const repoChip = (label: string): HTMLButtonElement => [...byId('project-repos').querySelectorAll<HTMLButtonElement>('.cfg-project')].find(entry => entry.textContent!.startsWith(label))!
const rowLink = (project: string, label: string): HTMLButtonElement => {
  const row = [...byId('projects-list').querySelectorAll<HTMLElement>('.projects-row')].find(entry => entry.querySelector('strong')?.textContent === project)!
  return [...row.querySelectorAll<HTMLButtonElement>('.cfg-link')].find(entry => entry.textContent === label)!
}
const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
  input.value = text
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const of = (method: string, url: string): Sent[] => sent.filter(entry => entry.method === method && entry.url === url)
const titles = (root: Element): string[] => [...root.querySelectorAll<HTMLElement>('[title]')].map(entry => entry.title)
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
    if (url === '/api/projects' && method === 'POST') return projectReply(payload)
    if (url.startsWith('/api/projects/') && method === 'PUT') return projectReply(payload)
    if (url.startsWith('/api/projects/') && method === 'DELETE') {
      const gone = projects.find(entry => url.endsWith(entry.id))
      projects = projects.filter(entry => entry !== gone)
      return Response.json({ ok: true, removedFrom: gone?.bots ?? [] })
    }
    if (url === '/api/projects/repos') return Response.json(repos)
    if (url === '/api/projects') return Response.json({ projects })
    if (url === '/api/bots' && method === 'GET') return Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] })
    if (url.startsWith('/api/bots/') && method === 'PUT') return Response.json({ bot: { ...payload, id: url.slice('/api/bots/'.length), power: 'read', usable: true, unavailable: null } })
    if (url === '/api/bots/test') return Response.json({ id: 'test-1' })
    if (url === '/api/jobs/test-1/thread') return Response.json({ running: false, messages: thread })
    if (url === '/api/jobs?chat=test-1') return Response.json({ jobs: [{ id: 'test-1', threadRoot: 'test-1', status: 'done', startedAt: 1, endedAt: 2 }] })
    if (url.startsWith('/api/bots/')) return Response.json({ bot: BOTS.find(entry => entry.id === decodeURIComponent(url.slice('/api/bots/'.length))) })
    if (url === '/api/providers') return Response.json({ providers })
    if (url === '/api/policy') return Response.json({ policy: POLICY })
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/h/kt' })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

beforeEach(async () => {
  projects = [BACKOFFICE, KLANGTECH]
  repos = REPOS
  projectReply = (payload) => Response.json({ project: { id: 'proj-new', ...payload } })
  thread = []
  for (const id of ['project-confirm', 'projects', 'settings', 'cfg-leave']) if (byId<HTMLDialogElement>(id).open) byId<HTMLDialogElement>(id).close()
  if (!byId('bot-config').hidden && !byId('cfg-discard').hidden) byId('cfg-discard').click()
  sent.length = 0
})

test('the Read projects row shows project names, not folders', async () => {
  await open({ id: 'biz-preset' })
  expect(chips().map(entry => entry.textContent)).toEqual(['backoffice', 'KlangTech'])
  expect(chips().some(entry => entry.textContent!.includes('/h/') || entry.title.includes('/h/'))).toBe(false)
  expect(chip('proj-kt').title).toBe('Call center')
})

test('the project links sit under the chips, so the switch keeps its place', async () => {
  await open({ id: 'biz-preset' })
  const field = readRow().querySelector('.cfg-project-field')!
  expect([...field.children].map(child => child.className)).toEqual(['cfg-projects', 'cfg-project-actions'])
  expect(field.querySelector('.cfg-projects .cfg-project-actions')).toBeNull()
})

test("a dimmed chip's title names the role that can't read it", async () => {
  await open({ id: 'biz-preset' })
  expect(chip('proj-bo').hasAttribute('data-dim')).toBe(true)
  expect(chip('proj-bo').disabled).toBe(true)
  expect(chip('proj-bo').title).toBe('Biz can’t read backoffice')
})

test('ticking a project saves its id', async () => {
  await open({ id: 'biz-preset' })
  chip('proj-kt').click()
  expect(chip('proj-kt').getAttribute('aria-pressed')).toBe('true')
  byId('cfg-save').click()
  await flush()
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body).toMatchObject({ projects: ['proj-kt'] })
})

test('New project lists repos from Chat home and ticks the new project', async () => {
  projects = [BACKOFFICE]
  await open({ id: 'biz-preset' })
  link('New project').click()
  await flush()
  expect(dialog().open).toBe(true)
  expect(byId('projects-title').textContent).toBe('New project')
  expect(byId('projects-back').hidden).toBe(true)
  expect([...byId('project-repos').querySelectorAll('.cfg-project')].map(entry => entry.textContent)).toEqual(['api', 'backoffice', 'klangtech-army'])
  type(byId<HTMLInputElement>('project-name'), 'KlangTech')
  repoChip('api').click()
  repoChip('klangtech-army').click()
  byId('projects-save').click()
  await flush()
  expect(of('POST', '/api/projects').map(entry => entry.body)).toEqual([{ name: 'KlangTech', description: '', repos: ['/h/kt/api', '/h/kt/klangtech-army'] }])
  expect(dialog().open).toBe(false)
  expect(chip('proj-new').textContent).toBe('KlangTech')
  expect(chip('proj-new').getAttribute('aria-pressed')).toBe('true')
  expect(byId('cfg-unsaved').textContent).toBe('1 unsaved change')
})

test('the dialog shows no paths', async () => {
  projects = [{ ...KLANGTECH, repos: [...KLANGTECH.repos, '/elsewhere/web'], missing: ['/h/kt/klangtech-army'] }]
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  expect(byId('projects-title').textContent).toBe('Projects')
  expect(dialog().textContent).toContain('KlangTech')
  expect(dialog().textContent).toContain('Used by 1 bot')
  expect(dialog().textContent).not.toMatch(/\/h\/|\/elsewhere\//)
  rowLink('KlangTech', 'Edit').click()
  await flush()
  expect(byId('projects-title').textContent).toBe('Edit project')
  expect(byId('projects-back').hidden).toBe(false)
  expect([...byId('project-repos').querySelectorAll('.cfg-project')].map(entry => entry.firstChild!.nextSibling!.textContent)).toEqual(['api', 'backoffice', 'klangtech-army', 'web'])
  expect(dialog().textContent).not.toMatch(/\/h\/|\/elsewhere\//)
  expect(titles(dialog()).some(title => title.includes('/'))).toBe(false)
})

test('Save project stays off until there is a name and a ticked repo', async () => {
  await open({ id: 'biz-preset' })
  link('New project').click()
  await flush()
  const saveButton = byId<HTMLButtonElement>('projects-save')
  expect(saveButton.textContent).toBe('Save project')
  expect(saveButton.disabled).toBe(true)
  type(byId<HTMLInputElement>('project-name'), '  ')
  repoChip('api').click()
  expect(saveButton.disabled).toBe(true)
  type(byId<HTMLInputElement>('project-name'), 'MoNi')
  expect(saveButton.disabled).toBe(false)
  repoChip('api').click()
  expect(saveButton.disabled).toBe(true)
})

test("a taken name shows the server's message under Name", async () => {
  projectReply = () => Response.json({ error: 'A project with that name already exists.', field: 'name' }, { status: 400 })
  await open({ id: 'biz-preset' })
  link('New project').click()
  await flush()
  type(byId<HTMLInputElement>('project-name'), 'klangtech')
  repoChip('api').click()
  byId('projects-save').click()
  await flush()
  expect(dialog().open).toBe(true)
  expect(byId('project-name-error').hidden).toBe(false)
  expect(byId('project-name-error').textContent).toBe('A project with that name already exists.')
  expect(byId('project-name').getAttribute('aria-invalid')).toBe('true')
  type(byId<HTMLInputElement>('project-name'), 'MoNi')
  expect(byId('project-name-error').hidden).toBe(true)
})

test('a refusal without a field shows in the banner', async () => {
  projectReply = () => Response.json({ error: "api isn't a git repo." }, { status: 400 })
  await open({ id: 'biz-preset' })
  link('New project').click()
  await flush()
  type(byId<HTMLInputElement>('project-name'), 'MoNi')
  repoChip('api').click()
  byId('projects-save').click()
  await flush()
  expect(byId('projects-banner').hidden).toBe(false)
  expect(byId('projects-banner').textContent).toBe("api isn't a git repo.")
})

test('adding repos to a project in use asks first and names the bots', async () => {
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  rowLink('KlangTech', 'Edit').click()
  await flush()
  repoChip('backoffice').click()
  byId('projects-save').click()
  await flush()
  expect(confirmDialog().open).toBe(true)
  expect(byId('project-confirm-head').textContent).toBe('Give these bots the new repos?')
  expect(byId('project-confirm-body').textContent).toBe('They can read backoffice from their next message.')
  expect([...confirmDialog().querySelectorAll('.cfg-confirm-row')].map(row => row.textContent)).toEqual(['moni bot'])
  expect(byId('project-confirm-go').textContent).toBe('Save project')
  expect(byId('project-confirm-go').className).toBe('cfg-confirm-primary')
  byId('project-confirm-cancel').click()
  await flush()
  expect(of('PUT', '/api/projects/proj-kt')).toHaveLength(0)
  byId('projects-save').click()
  await flush()
  byId('project-confirm-go').click()
  await flush()
  expect(of('PUT', '/api/projects/proj-kt').map(entry => entry.body)).toEqual([{ name: 'KlangTech', description: 'Call center', repos: ['/h/kt/api', '/h/kt/backoffice', '/h/kt/klangtech-army'] }])
  expect(confirmDialog().open).toBe(false)
  expect(byId('projects-title').textContent).toBe('Projects')
})

test('adding repos to a project a role may read says so', async () => {
  projects = [{ ...KLANGTECH, bots: [], roles: ['biz'] }]
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  rowLink('KlangTech', 'Edit').click()
  await flush()
  repoChip('backoffice').click()
  byId('projects-save').click()
  await flush()
  expect(confirmDialog().open).toBe(true)
  expect(byId('project-confirm-body').textContent).toBe('They can read backoffice from their next message. Roles that can read them too: Biz.')
  expect(confirmDialog().querySelectorAll('.cfg-confirm-row')).toHaveLength(0)
})

test('renaming a project in use saves without asking', async () => {
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  rowLink('KlangTech', 'Edit').click()
  await flush()
  type(byId<HTMLInputElement>('project-name'), 'KT')
  byId('projects-save').click()
  await flush()
  expect(confirmDialog().open).toBe(false)
  expect(of('PUT', '/api/projects/proj-kt')[0]!.body).toMatchObject({ name: 'KT' })
})

test("removing a project in use names the bots, then takes it off this bot's form", async () => {
  await open({ id: 'moni' })
  expect(chip('proj-kt').getAttribute('aria-pressed')).toBe('true')
  link('Manage projects').click()
  await flush()
  rowLink('KlangTech', 'Remove').click()
  await flush()
  expect(confirmDialog().open).toBe(true)
  expect(byId('project-confirm-head').textContent).toBe('Remove KlangTech?')
  expect(byId('project-confirm-body').textContent).toBe('These bots stop reading its repos from their next message. Their past chats don’t change.')
  expect([...confirmDialog().querySelectorAll('.cfg-confirm-row')].map(row => row.textContent)).toEqual(['moni bot'])
  expect(byId('project-confirm-go').textContent).toBe('Remove project')
  expect(byId('project-confirm-go').className).toBe('cfg-confirm-danger')
  byId('project-confirm-go').click()
  await flush()
  expect(of('DELETE', '/api/projects/proj-kt')).toHaveLength(1)
  expect(chip('proj-kt')).toBeNull()
  expect(byId('cfg-unsaved').hidden).toBe(true)
  expect([...byId('projects-list').querySelectorAll('.projects-row strong')].map(entry => entry.textContent)).toEqual(['backoffice'])
})

test('removing a project only a role may read names the role', async () => {
  projects = [{ ...KLANGTECH, bots: [], roles: ['biz'] }]
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  rowLink('KlangTech', 'Remove').click()
  await flush()
  expect(byId('project-confirm-body').textContent).toBe('Biz can no longer read it.')
  expect(confirmDialog().querySelectorAll('.cfg-confirm-row')).toHaveLength(0)
})

test('removing a project nobody uses removes it at once', async () => {
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  rowLink('backoffice', 'Remove').click()
  await flush()
  expect(confirmDialog().open).toBe(false)
  expect(of('DELETE', '/api/projects/proj-bo')).toHaveLength(1)
  expect(chip('proj-bo')).toBeNull()
})

test('with no projects the list says so', async () => {
  projects = []
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  expect(byId('projects-list').textContent).toBe('No projects yet.')
  expect(byId('projects-save').textContent).toBe('New project')
  byId('projects-save').click()
  await flush()
  expect(byId('projects-title').textContent).toBe('New project')
  expect(byId('projects-back').hidden).toBe(false)
  byId('projects-back').click()
  expect(byId('projects-title').textContent).toBe('Projects')
})

test('a missing repo shows struck with No longer exists, and saving keeps it', async () => {
  projects = [{ ...KLANGTECH, missing: ['/h/kt/klangtech-army'] }]
  repos = { ...REPOS, repos: REPOS.repos.filter(repo => repo.name !== 'klangtech-army') }
  await open({ id: 'biz-preset' })
  link('Manage projects').click()
  await flush()
  rowLink('KlangTech', 'Edit').click()
  await flush()
  const gone = repoChip('klangtech-army')
  expect(gone.querySelector('s')?.textContent).toBe('klangtech-army')
  expect(gone.querySelector('.cfg-gone')?.textContent).toBe('No longer exists')
  expect(gone.getAttribute('aria-pressed')).toBe('true')
  type(byId<HTMLTextAreaElement>('project-description'), 'Calls')
  byId('projects-save').click()
  await flush()
  expect(of('PUT', '/api/projects/proj-kt')[0]!.body).toMatchObject({ description: 'Calls', repos: ['/h/kt/api', '/h/kt/klangtech-army'] })
})

test("a personal bot shows its preset's project names, locked, with no project links", async () => {
  await open({ id: 'mine' })
  expect(chips().map(entry => entry.textContent)).toEqual(['KlangTech'])
  expect(chip('proj-kt').disabled).toBe(true)
  expect(chip('proj-kt').getAttribute('aria-pressed')).toBe('true')
  expect(readRow().querySelector('.cfg-project-actions')).toBeNull()
})

test('with no Chat home the form says to set it and Open Chat home opens Settings', async () => {
  repos = { home: null, repos: [], truncated: false }
  await open({ id: 'biz-preset' })
  link('New project').click()
  await flush()
  expect(byId('project-repos-note').textContent).toBe('Set Chat home in Settings to find your repos. Open Chat home')
  byId('project-repos-note').querySelector<HTMLButtonElement>('.text-button')!.click()
  expect(dialog().open).toBe(false)
  expect(byId<HTMLDialogElement>('settings').open).toBe(true)
  expect(doc.activeElement?.id).toBe('access-home')
})

test('the repos note says when nothing was found and when the search stopped early', async () => {
  repos = { home: '/h/kt', repos: [], truncated: false }
  await open({ id: 'biz-preset' })
  link('New project').click()
  await flush()
  expect(byId('project-repos-note').textContent).toBe('No repos found in Chat home.')
  byId('projects-close').click()
  repos = { ...REPOS, truncated: true }
  link('New project').click()
  await flush()
  expect(byId('project-repos-note').textContent).toBe('Showing the repos found so far.')
})

test('the description shows its count and keeps to one line', async () => {
  await open({ id: 'biz-preset' })
  link('New project').click()
  await flush()
  type(byId<HTMLTextAreaElement>('project-description'), 'Calls\nand chats')
  expect(byId<HTMLTextAreaElement>('project-description').value).toBe('Calls and chats')
  expect(byId('project-description-count').textContent).toBe('Bots read this to tell projects apart. 15/200')
})

test('Test chat names the project of a file it read', async () => {
  thread = [
    { role: 'user', kind: 'prompt', jobId: 'test-1', ts: 1, text: 'hello' },
    { role: 'assistant', kind: 'tool', jobId: 'test-1', title: 'Read', detail: '/h/kt/api/README.md', input: JSON.stringify({ file_path: '/h/kt/api/README.md' }), result: 'text', resultIsError: false, toolUseId: 't1' },
    { role: 'assistant', kind: 'text', jobId: 'test-1', text: 'Done.' },
  ]
  await open({ id: 'moni' })
  const testChat = byId('test-chat')
  type(byId<HTMLTextAreaElement>('tc-input'), 'hello')
  testChat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
  await flush()
  expect(testChat.querySelector('.tc-event-title')?.textContent).toBe('Read 1 file')
  expect(testChat.querySelector('.tc-event-meta')?.textContent).toBe('KlangTech')
  testChat.querySelector<HTMLButtonElement>('.tc-restart')!.click()
  await flush()
})
