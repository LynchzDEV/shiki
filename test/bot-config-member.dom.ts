import { beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work', viewer: { teamMode: true, role: 'biz', user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' } })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const bot = (id: string, name: string, kind: string, extra: Json = {}): Json => ({
  id, name, description: '', kind, ownerId: 'u-2', presetId: null, look: { kind: 'mochi', palette: 'sky' },
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], apps: [],
  roles: [], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, power: 'talk', usable: true, unavailable: null, ...extra,
})
const BOTS = [
  bot('shikidan', 'Shiki', 'general', { roles: ['admin', 'biz', 'po', 'dev'], ownerId: 'system' }),
  bot('mine', 'My notes', 'personal', { instructions: 'Keep it short.', tools: { read: true, edit: false, web: false }, projects: ['proj-eiz'], projectNames: ['eiz'], power: 'read' }),
]
const POLICY = { biz: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: ['proj-eiz'] } }
const PROJECTS = [{ id: 'proj-eiz', name: 'eiz', description: '' }]
const providers = [
  { id: 'claude', name: 'Claude', models: ['sonnet', 'opus'], signedIn: true },
  { id: 'codex', name: 'Codex', models: ['gpt-5.6-sol'], signedIn: true },
]

type Sent = { method: string; url: string; body: Json }
const sent: Sent[] = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const card = (section: string): HTMLElement | null => doc.querySelector<HTMLElement>(`#bot-config .cfg-card[data-section="${section}"]`)
const tool = (id: string): HTMLElement => card('tools')!.querySelector<HTMLElement>(`.cfg-tool[data-tool="${id}"]`)!
const switchOf = (row: Element): HTMLButtonElement => row.querySelector<HTMLButtonElement>('[role="switch"]')!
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
    matchMedia: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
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
    if (url === '/api/bots' && method === 'POST') return Response.json({ bot: { ...payload, id: 'saved', power: 'talk', usable: true, unavailable: null } })
    if (url.startsWith('/api/bots/') && method === 'PUT') return Response.json({ bot: { ...payload, id: 'mine', power: 'read', usable: true, unavailable: null } })
    if (url === '/api/bots') return Response.json({ bots: BOTS, recent: [], lastBotId: null, removed: [] })
    if (url.startsWith('/api/bots/')) return Response.json({ bot: BOTS.find(entry => entry.id === decodeURIComponent(url.slice('/api/bots/'.length))) })
    if (url === '/api/providers') return Response.json({ providers })
    if (url === '/api/policy') return Response.json({ policy: POLICY })
    if (url === '/api/projects') return Response.json({ projects: PROJECTS })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url === '/api/looks') return Response.json({ looks: [] })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

beforeEach(() => {
  for (const id of ['cfg-save-confirm', 'cfg-leave', 'bot-remove']) if (byId<HTMLDialogElement>(id).open) byId<HTMLDialogElement>(id).close()
  if (!byId('bot-config').hidden && !byId('cfg-discard').hidden) byId('cfg-discard').click()
  sent.length = 0
})

test('Blank opens a My bot form for a biz, held to the role and with no sharing or limits', async () => {
  await open({ blank: true })
  expect(byId('bot-config').hidden).toBe(false)
  expect([...doc.querySelectorAll('#bot-config .cfg-card')].map(entry => entry.getAttribute('data-section'))).toEqual(['identity', 'instructions', 'ai', 'tools', 'ask'])
  expect(byId('cfg-title').textContent).toBe('New bot')
  expect(byId('cfg-save').textContent).toBe('Save bot')
  expect(card('identity')!.querySelector('.cfg-made-from')?.textContent).toBe('Blank')
  expect([...card('ai')!.querySelectorAll<HTMLElement>('.cfg-engine')].map(entry => entry.dataset.engine)).toEqual(['claude'])
  expect(card('ai')!.textContent).not.toContain('People can switch to')
  expect(switchOf(tool('edit')).disabled).toBe(true)
  expect(tool('edit').querySelector('.cfg-why')?.textContent).toBe('Off for Biz in Tools and access')
  expect(switchOf(tool('web')).disabled).toBe(false)
  expect(card('tools')!.querySelector('.cfg-project-actions')).toBeNull()
})

test('saving a Blank bot sends a personal bot with no preset', async () => {
  await open({ blank: true })
  const name = byId<HTMLInputElement>('cfg-name-input')
  name.value = 'Pitch helper'
  name.dispatchEvent(new window.Event('input', { bubbles: true }))
  switchOf(tool('web')).click()
  byId('cfg-save').click()
  await flush()
  const post = of('POST', '/api/bots')
  expect(post).toHaveLength(1)
  expect(post[0]!.body).toMatchObject({ name: 'Pitch helper', kind: 'personal', presetId: null, engine: 'claude', roles: [], tools: { read: false, edit: false, web: true } })
})

test('a bot made from Blank edits all its own settings', async () => {
  await open({ id: 'mine' })
  expect(byId('cfg-used').textContent).toBe('Made from Blank · 0 chats · Only you can see it')
  expect(card('roles')).toBeNull()
  expect(card('limits')).toBeNull()
  expect(card('ai')!.querySelectorAll('.cfg-engine')).toHaveLength(1)
  const instructions = byId<HTMLTextAreaElement>('cfg-instructions')
  instructions.value = 'Keep it shorter.'
  instructions.dispatchEvent(new window.Event('input', { bubbles: true }))
  byId('cfg-save').click()
  await flush()
  const put = of('PUT', '/api/bots/mine')
  expect(put).toHaveLength(1)
  expect(put[0]!.body).toMatchObject({ instructions: 'Keep it shorter.', kind: 'personal', presetId: null, projects: ['proj-eiz'] })
})
