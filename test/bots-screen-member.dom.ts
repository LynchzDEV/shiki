import { beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const AS = (process.env.BOTS_SCREEN_AS ?? 'biz') as 'biz' | 'po' | 'dev'
const page = ShellPage({ workspaceDir: '/work', viewer: { teamMode: true, role: AS, user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' } })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const bot = (id: string, name: string, kind: string, extra: Json = {}): Json => ({
  id, name, description: `${name} helps`, kind, ownerId: 'u-1', presetId: null, look: { kind: 'mochi', palette: 'sky' },
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [],
  roles: [AS], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, power: 'talk', usable: true, unavailable: null, owner: 'u-1', mine: false, ...extra,
})
const BOTS = [
  bot('shikidan', 'Shiki', 'general', { roles: ['admin', 'biz', 'po', 'dev'], ownerId: 'system' }),
  bot('writer', 'Writer preset', 'preset'),
  bot('market', 'Market research', 'general'),
  bot('mine', 'My helper', 'personal', { presetId: 'writer', roles: [], ownerId: 'u-2', owner: 'u-2', mine: true }),
]

let bots: Json[] = BOTS
const flush = async (times = 10): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const screen = (): HTMLElement => byId('bots')
const rowOf = (name: string): HTMLElement => [...screen().querySelectorAll<HTMLElement>('.bots-row')].find(row => row.querySelector('.bots-name')?.textContent === name)!
const actions = (name: string): string[] => [...rowOf(name).querySelectorAll<HTMLButtonElement>('.bots-actions button')].map(button => button.getAttribute('aria-label') ?? button.textContent!)
const menuItems = (): string[] => [...(doc.querySelector('.bots-menu')?.querySelectorAll('.row') ?? [])].map(item => item.textContent!)
const openBots = async (): Promise<void> => { byId('open-bots').click(); await flush() }

beforeAll(async () => {
  const dialogProto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>
  dialogProto.showModal = function (this: HTMLDialogElement): void { this.open = true }
  dialogProto.close = function (this: HTMLDialogElement): void { this.open = false }
  window.HTMLElement.prototype.scrollIntoView = () => {}
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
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
  globalThis.fetch = (async (input: string) => {
    const url = String(input)
    if (url === '/api/bots') return Response.json({ bots, recent: [], lastBotId: null, removed: [] })
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url === '/api/auth/me') return Response.json({ teamMode: true, role: AS, user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' } })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await flush()
})

beforeEach(async () => {
  bots = BOTS
  await openBots()
})

test(`a ${AS} gets no role filter: it only narrows presets they can't change`, () => {
  expect(screen().querySelector<HTMLElement>('.bots-filter')!.hidden).toBe(true)
})

test(`a ${AS} can use a preset or chat with it, with no menu of admin actions`, () => {
  expect(actions('Writer preset')).toEqual(['Use preset', 'Chat'])
  expect(actions('Market research')).toEqual(['Chat'])
  expect(rowOf('Writer preset').querySelector('.bots-more')).toBeNull()
  rowOf('Writer preset').querySelector<HTMLButtonElement>('.bots-tap')!.click()
  expect(menuItems()).toEqual(['Chat', 'Use preset'])
})

test(`a ${AS} keeps Edit, Duplicate and Remove on their own bot`, () => {
  rowOf('My helper').querySelector<HTMLButtonElement>('.bots-more')!.click()
  expect(menuItems()).toEqual(['Edit', 'Duplicate', 'Remove…'])
})

test(`New bot offers a ${AS} the presets and a Blank start`, () => {
  byId('bots-new').click()
  const starts = byId('bot-new').querySelector('.bot-new-starts')!
  expect([...starts.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Writer preset', 'Blank'])
  byId<HTMLDialogElement>('bot-new').close()
})

test(`with no presets a ${AS} still gets New bot, and My bots says to make one`, async () => {
  bots = BOTS.filter(entry => entry.kind !== 'preset' && entry.kind !== 'personal')
  await openBots()
  expect(byId('bots-new').hidden).toBe(false)
  expect(screen().querySelector('.bots-empty p')?.textContent).toBe('Make one with New bot, or start a chat with a bot below.')
})
