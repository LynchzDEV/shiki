import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import { ADMIN, BIZ, loadShell, type PagesShell } from './support/pages-shell'

const AS_BIZ = process.env.PAGES_AS === 'biz'

type Json = Record<string, unknown>
const NOW = Date.now()
const version = (id: string, v: number, turn: string, title: string | null, mode: 'auto' | 'click' = 'click', strict = false): Json => ({ id, v, turn, at: NOW - v * 1000, title, mode, strict })
const SALES = { id: 'c1.1', title: 'Sales board', chat: { id: 'c1', title: 'Q3 planning' }, updatedAt: NOW, versions: [version('c1.1', 1, 'c1', 'Sales board'), version('t2.1', 2, 't2', 'sales BOARD', 'auto'), version('t3.1', 3, 't3', 'Sales board')] }
const UNTITLED = { id: 't2.2', title: 'Q3 planning', chat: { id: 'c1', title: 'Q3 planning' }, updatedAt: NOW - 5000, versions: [version('t2.2', 1, 't2', null)] }
const row = (id: string, title = id): Json => ({ id, title, chat: { id: 'c9', title: 'Many' }, updatedAt: NOW - 9000, versions: [version(id, 1, id, title)] })

let probe: () => Response = () => Response.json({ pages: [], total: 0, indexing: false })
let list: (url: string) => Response = () => Response.json({ pages: [SALES, UNTITLED], total: 2, indexing: false })
const defaultReply = (url: string): Response => {
  const v = Number(/v=(\d+)/.exec(url)?.[1])
  const picked = (SALES.versions as Json[])[v - 1]!
  return Response.json({ page: SALES, version: picked, html: `<p>v${v}</p>\n` })
}
let pageReply: (url: string) => Response = defaultReply
const requests: string[] = []
const flush = (times = 8) => shell.flush(times)
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

let shell: PagesShell
const blobs: Blob[] = []
let anchors: string[] = []
let clicked: string[] = []

const rows = (): HTMLElement[] => [...shell.doc.querySelectorAll<HTMLElement>('#pages .pages-row')]
const titles = (): string[] => rows().map(entry => entry.querySelector('.pages-open')!.textContent!)
const empties = (): string[] => [...shell.doc.querySelectorAll('#pages .users-empty')].map(entry => entry.textContent!)
const show = async (): Promise<void> => { dispatchEvent(new shell.window.CustomEvent('quiet:screen', { detail: 'pages' })); await flush() }
const pick = (n: number): void => { const select = rows()[0]!.querySelector<HTMLSelectElement>('.pages-version')!; select.value = String(n); select.dispatchEvent(new shell.window.Event('change')) }
const dialog = (): HTMLDialogElement => shell.doc.getElementById('page-viewer') as HTMLDialogElement
const menus = (): HTMLElement[] => [...shell.doc.querySelectorAll<HTMLElement>('.row-menu.anchored')]
const typeInto = (value: string): void => { const input = shell.doc.getElementById('pages-search') as HTMLInputElement; input.value = value; input.dispatchEvent(new shell.window.Event('input', { bubbles: true })) }

beforeAll(async () => {
  shell = await loadShell(AS_BIZ ? BIZ : ADMIN, (url, init) => {
    if (!url.startsWith('/api/pages')) return undefined
    requests.push(url)
    if (url === '/api/pages?limit=1') return probe()
    if (/^\/api\/pages\/[^?]+\?v=/.test(url)) return pageReply(url)
    return list(url)
  })
  Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return 'blob:x' }, revokeObjectURL: () => {} })
  shell.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement): void { anchors.push(this.download) }
  addEventListener('quiet:open-turn', (event) => clicked.push(JSON.stringify((event as CustomEvent).detail)))
})

beforeEach(() => {
  const input = shell.doc.getElementById('pages-search') as HTMLInputElement | null
  if (input) input.value = ''
  anchors = []
  clicked = []
  requests.length = 0
  shell.toasts.length = 0
  shell.clipboard.length = 0
  list = () => Response.json({ pages: [SALES, UNTITLED], total: 2, indexing: false })
})

describe.skipIf(AS_BIZ)('detecting Pages', () => {
  test('with the routes, the link, the icon and the section appear after Bots', async () => {
    expect(shell.doc.getElementById('pages')).not.toBeNull()
    expect([...shell.doc.querySelectorAll('.sb-foot > *')].map(entry => entry.id)).toEqual(['open-bots', 'open-pages', 'open-connectors', 'open-marketplace', 'open-account'])
    const strip = [...shell.doc.querySelectorAll<HTMLElement>('.sb-strip .sb-icon')].map(icon => icon.dataset.click ?? (icon.hasAttribute('data-account') ? 'account' : icon.getAttribute('aria-label')))
    expect(strip.slice(-5)).toEqual(['open-bots', 'open-pages', 'open-connectors', 'open-marketplace', 'account'])
    expect(shell.doc.getElementById('open-pages')!.dataset.show).toBe('pages')
  })

  test('the strip icon asks for the screen, and the link follows the current screen', async () => {
    let shown = ''
    addEventListener('quiet:show', (event) => { shown = String((event as CustomEvent).detail) }, { once: true })
    shell.doc.querySelector<HTMLElement>('.sb-strip [data-click="open-pages"]')!.click()
    expect(shown).toBe('pages')
    dispatchEvent(new shell.window.CustomEvent('quiet:screen', { detail: 'pages' }))
    expect(shell.doc.getElementById('open-pages')!.getAttribute('aria-current')).toBe('page')
    dispatchEvent(new shell.window.CustomEvent('quiet:screen', { detail: 'bots' }))
    expect(shell.doc.getElementById('open-pages')!.hasAttribute('aria-current')).toBe(false)
  })
})

describe.skipIf(AS_BIZ)('the list', () => {
  test('it loads the rows, the count and the sub line', async () => {
    await show()
    expect(titles()).toEqual(['Sales board', 'Q3 planning'])
    expect(shell.doc.querySelector('#pages .pages-count')!.textContent).toBe('2 pages')
    expect(rows()[0]!.querySelector('.pages-sub')!.textContent!.startsWith('Q3 planning · ')).toBe(true)
    expect(requests).toContain('/api/pages?limit=50')
  })

  test('it says Loading pages… while it waits', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>(done => { release = done })
    const real = globalThis.fetch
    globalThis.fetch = (async (input: string, init?: RequestInit) => { if (String(input) === '/api/pages?limit=50') await held; return real(input, init) }) as typeof fetch
    dispatchEvent(new shell.window.CustomEvent('quiet:screen', { detail: 'pages' }))
    await flush(2)
    expect(empties()).toEqual(['Loading pages…'])
    release()
    await flush()
    globalThis.fetch = real
    expect(rows()).toHaveLength(2)
  })

  test('a bot title never becomes markup', async () => {
    const evil = '<img src=x onerror="window.pwned=1">'
    list = () => Response.json({ pages: [row('e1', evil)], total: 1, indexing: false })
    await show()
    expect(titles()).toEqual([evil])
    expect(shell.doc.querySelector('#pages img')).toBeNull()
    expect((shell.window as unknown as { pwned?: number }).pwned).toBeUndefined()
  })

  test('only a row with several versions has a picker, newest selected', async () => {
    await show()
    const select = rows()[0]!.querySelector<HTMLSelectElement>('.pages-version')!
    expect([...select.options].map(option => option.textContent)).toEqual(['v1', 'v2', 'v3'])
    expect(select.value).toBe('3')
    expect(rows()[1]!.querySelector('.pages-version')).toBeNull()
  })
})

describe.skipIf(AS_BIZ)('full screen', () => {
  test('it opens the newest version, and a picked one', async () => {
    await show()
    pick(3)
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-full')!.click()
    await flush()
    expect(requests.at(-1)).toBe('/api/pages/c1.1?v=3')
    expect(dialog().open).toBe(true)
    expect(dialog().querySelector('.page-viewer-title')!.textContent).toBe('Sales board')
    const select = rows()[0]!.querySelector<HTMLSelectElement>('.pages-version')!
    select.value = '1'
    select.dispatchEvent(new shell.window.Event('change'))
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-open')!.click()
    await flush()
    expect(requests.at(-1)).toBe('/api/pages/c1.1?v=1')
  })

  test('a double click asks once', async () => {
    await show()
    requests.length = 0
    const button = rows()[0]!.querySelector<HTMLButtonElement>('.pages-full')!
    button.click()
    button.click()
    await flush()
    expect(requests.filter(url => url.startsWith('/api/pages/c1.1'))).toHaveLength(1)
  })

  test('a click version waits for Run preview, and a strict one opens locked', async () => {
    await show()
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-full')!.click()
    await flush()
    expect(dialog().querySelector<HTMLElement>('.preview-run')!.hidden).toBe(false)
    dialog().close()
    pageReply = () => Response.json({ page: SALES, version: version('c1.1', 3, 't3', 'Sales board', 'click', true), html: '<p>s</p>\n' })
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-full')!.click()
    await flush()
    expect(dialog().querySelector('iframe')!.getAttribute('sandbox')).toBe('')
    dialog().close()
    pageReply = defaultReply
  })

  test('a failed open toasts the server error', async () => {
    await show()
    const real = pageReply
    pageReply = () => Response.json({ error: 'This page is no longer in its chat.' }, { status: 404 })
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-full')!.click()
    await flush()
    pageReply = real
    expect(shell.toasts).toEqual(['This page is no longer in its chat.'])
  })
})

describe.skipIf(AS_BIZ)('the more menu', () => {
  test('it lists Go to chat, Copy and Download, and toggles', async () => {
    await show()
    const first = rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!
    first.click()
    expect(menus().map(menu => [...menu.querySelectorAll('.row')].map(item => item.textContent))).toEqual([['Go to chat', 'Copy', 'Download']])
    first.click()
    expect(menus()).toHaveLength(0)
    expect(first.getAttribute('aria-expanded')).toBe('false')
    first.click()
    rows()[1]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    expect(menus()).toHaveLength(1)
  })

  test('Go to chat names the turn of the chosen version', async () => {
    await show()
    pick(3)
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    ;[...menus()[0]!.querySelectorAll<HTMLElement>('.row')][0]!.click()
    const select = rows()[0]!.querySelector<HTMLSelectElement>('.pages-version')!
    select.value = '1'
    select.dispatchEvent(new shell.window.Event('change'))
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    ;[...menus()[0]!.querySelectorAll<HTMLElement>('.row')][0]!.click()
    expect(clicked).toEqual([JSON.stringify({ chat: 'c1', turn: 't3' }), JSON.stringify({ chat: 'c1', turn: 'c1' })])
  })

  test('Copy and Download use the fetched page', async () => {
    await show()
    pick(3)
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    ;[...menus()[0]!.querySelectorAll<HTMLElement>('.row')][1]!.click()
    await flush()
    expect(shell.clipboard.at(-1)).toBe('<p>v3</p>\n')
    expect(shell.toasts.at(-1)).toBe('Copied')
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    ;[...menus()[0]!.querySelectorAll<HTMLElement>('.row')][2]!.click()
    await flush()
    expect(anchors).toEqual(['sales-board.html'])
  })

  test('a strict version downloads with the strict CSP, and Copy stays raw', async () => {
    await show()
    const real = pageReply
    pageReply = () => Response.json({ page: SALES, version: version('c1.1', 3, 't3', 'Sales board', 'click', true), html: '<p>s</p>\n' })
    blobs.length = 0
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    ;[...menus()[0]!.querySelectorAll<HTMLElement>('.row')][2]!.click()
    await flush()
    expect(await blobs[0]!.text()).toBe(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:"><p>s</p>\n`)
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    ;[...menus()[0]!.querySelectorAll<HTMLElement>('.row')][1]!.click()
    await flush()
    pageReply = real
    expect(shell.clipboard.at(-1)).toBe('<p>s</p>\n')
  })

  test('a Download that cannot fetch toasts the reason and saves nothing', async () => {
    await show()
    const real = pageReply
    pageReply = () => Response.json({ error: 'This page is no longer in its chat.' }, { status: 404 })
    rows()[0]!.querySelector<HTMLButtonElement>('.pages-menu')!.click()
    ;[...menus()[0]!.querySelectorAll<HTMLElement>('.row')][2]!.click()
    await flush()
    pageReply = real
    expect(shell.toasts).toEqual(['This page is no longer in its chat.'])
    expect(anchors).toEqual([])
  })
})

describe.skipIf(AS_BIZ)('search, more and empty states', () => {
  test('typing searches once after the pause', async () => {
    await show()
    requests.length = 0
    typeInto('sales')
    await sleep(250)
    await flush()
    expect(requests).toEqual(['/api/pages?limit=50&q=sales'])
  })

  test('Show more appends new rows only, and a failure toasts', async () => {
    const fifty = Array.from({ length: 50 }, (_, index) => row(`p${index}`))
    list = (url) => url.includes('offset=50') ? Response.json({ pages: [fifty[49], row('extra')], total: 51, indexing: false }) : Response.json({ pages: fifty, total: 51, indexing: false })
    await show()
    expect(rows()).toHaveLength(50)
    shell.doc.querySelector<HTMLButtonElement>('#pages .pages-more')!.click()
    await flush()
    expect(requests.at(-1)).toBe('/api/pages?limit=50&offset=50')
    expect(titles().filter(title => title === 'p49')).toHaveLength(1)
    expect(rows()).toHaveLength(51)
    list = () => Response.json({ error: 'boom' }, { status: 500 })
    await show()
    list = (url) => url.includes('offset=') ? Response.json({ error: 'boom' }, { status: 500 }) : Response.json({ pages: fifty, total: 51, indexing: false })
    await show()
    shell.doc.querySelector<HTMLButtonElement>('#pages .pages-more')!.click()
    await flush()
    expect(shell.toasts.at(-1)).toBe('boom')
  })

  test('each empty state has its own line', async () => {
    list = () => Response.json({ pages: [], total: 0, indexing: false })
    await show()
    expect(empties()).toEqual(['No pages yet. When a bot writes an HTML page in a chat, it shows here.'])
    typeInto('zzz')
    await sleep(250)
    await flush()
    expect(empties()).toEqual(['No pages match “zzz”.'])
    typeInto('')
    list = () => Response.json({ error: 'boom' }, { status: 500 })
    await sleep(250)
    await flush()
    expect(empties()).toEqual(['Could not load pages: boom'])
  })
})

describe.skipIf(AS_BIZ)('indexing', () => {
  test('the poll keeps every row already shown, even past 200', async () => {
    const all = Array.from({ length: 260 }, (_, index) => row(`r${index}`))
    list = (url) => {
      const params = new URL(url, 'http://x').searchParams
      const offset = Number(params.get('offset') ?? 0)
      return Response.json({ pages: all.slice(offset, offset + Number(params.get('limit'))), total: 260, indexing: true })
    }
    await show()
    while (rows().length < 260) {
      shell.doc.querySelector<HTMLButtonElement>('#pages .pages-more')!.click()
      await flush()
    }
    requests.length = 0
    await sleep(2100)
    await flush(16)
    expect(requests.length).toBeGreaterThan(0)
    expect(rows()).toHaveLength(260)
    expect(titles().at(-1)).toBe('r259')
    dispatchEvent(new shell.window.CustomEvent('quiet:screen', { detail: 'bots' }))
  }, 15000)

  test('a row that shifts between poll chunks shows once, in order', async () => {
    const all = Array.from({ length: 260 }, (_, index) => row(`s${index}`))
    let shifted = false
    list = (url) => {
      const params = new URL(url, 'http://x').searchParams
      const offset = Number(params.get('offset') ?? 0)
      const from = shifted && offset >= 200 ? offset - 1 : offset
      return Response.json({ pages: all.slice(from, from + Number(params.get('limit'))), total: 260, indexing: true })
    }
    await show()
    while (rows().length < 260) {
      shell.doc.querySelector<HTMLButtonElement>('#pages .pages-more')!.click()
      await flush()
    }
    shifted = true
    await sleep(2100)
    await flush(16)
    const shown = titles()
    expect(new Set(shown).size).toBe(shown.length)
    expect(shown.slice(0, 3)).toEqual(['s0', 's1', 's2'])
    expect(shown.indexOf('s199')).toBe(199)
    dispatchEvent(new shell.window.CustomEvent('quiet:screen', { detail: 'bots' }))
  }, 15000)

  test('with nothing yet, only the note shows; the poll widens the limit; the note leaves when done', async () => {
    list = () => Response.json({ pages: [], total: 0, indexing: true })
    await show()
    const note = shell.doc.querySelector<HTMLElement>('#pages .pages-note')!
    expect([note.hidden, note.textContent, empties()]).toEqual([false, 'Still looking through older chats…', []])
    const sixty = Array.from({ length: 60 }, (_, index) => row(`q${index}`))
    list = () => Response.json({ pages: sixty, total: 60, indexing: true })
    requests.length = 0
    await sleep(2100)
    await flush()
    list = () => Response.json({ pages: sixty, total: 60, indexing: true })
    requests.length = 0
    await sleep(2100)
    await flush()
    expect(requests).toEqual(['/api/pages?limit=60'])
    list = () => Response.json({ pages: sixty, total: 60, indexing: false })
    await sleep(2100)
    await flush()
    expect(note.hidden).toBe(true)
    dispatchEvent(new shell.window.CustomEvent('quiet:screen', { detail: 'bots' }))
  }, 15000)
})

test.if(AS_BIZ)('a biz member gets the link too', () => {
  const visible = [...shell.doc.querySelectorAll<HTMLElement>('.sb-foot > :not([hidden])')].map(child => child.id)
  expect(visible).toEqual(['open-bots', 'open-pages', 'open-account'])
  const strip = [...shell.doc.querySelectorAll<HTMLElement>('.sb-strip .sb-icon:not([hidden])')].map(icon => icon.dataset.click ?? (icon.hasAttribute('data-account') ? 'account' : icon.getAttribute('aria-label')))
  expect(strip.slice(-3)).toEqual(['open-bots', 'open-pages', 'account'])
})
