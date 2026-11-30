import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage, type Viewer } from '../../server/views/shell'

export const ADMIN: Viewer = { teamMode: true, role: 'admin', user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co' }, terminal: true, listen: '127.0.0.1:7777' }
export const BIZ: Viewer = { teamMode: true, role: 'biz', user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' }

export type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined

export type PagesShell = { window: JSDOM['window']; doc: Document; errors: string[]; toasts: string[]; clipboard: string[]; flush(times?: number): Promise<void> }

export async function loadShell(viewer: Viewer, handler: Handler): Promise<PagesShell> {
  const errors: string[] = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', error => { if (!String(error).includes('Not implemented')) errors.push(String(error)) })
  const { window } = new JSDOM(ShellPage({ workspaceDir: '/work', viewer }), { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
  const doc = window.document
  window.addEventListener('error', event => errors.push(String(event.message)))
  const toasts: string[] = []
  const clipboard: string[] = []
  const dialogProto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>
  dialogProto.showModal = function (this: HTMLDialogElement): void { this.open = true }
  dialogProto.show = function (this: HTMLDialogElement): void { this.open = true }
  dialogProto.close = function (this: HTMLDialogElement): void {
    if (!this.open) return
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.HTMLElement.prototype.scrollTo = () => {}
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, HTMLCanvasElement: window.HTMLCanvasElement, Option: window.Option, HTMLSelectElement: window.HTMLSelectElement, HTMLDataListElement: window.HTMLDataListElement, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, HTMLInputElement: window.HTMLInputElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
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
    IntersectionObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
    MutationObserver: window.MutationObserver,
    Blob: window.Blob,
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async (value: string) => { clipboard.push(value) } }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const answered = await handler(url, init)
    if (answered !== undefined) return answered
    if (url === '/api/history') return Response.json({ items: [] })
    if (url === '/api/bots') return Response.json({ bots: [], recent: [], lastBotId: null })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url === '/api/terminals') return Response.json({ sessions: [] })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', event => toasts.push(String((event as CustomEvent).detail)))
  const flush = async (times = 8): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
  for (const module of ['shell', 'shell-composer', 'chat', 'terminals', 'shell-activity', 'flow-drawer', 'usage-card', 'access', 'attention', 'plugins', 'queue']) await import(`../../client/${module}`)
  await flush(12)
  return { window, doc, errors, toasts, clipboard, flush }
}
