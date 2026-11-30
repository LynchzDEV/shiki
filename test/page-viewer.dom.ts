import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import { ADMIN, loadShell, type PagesShell } from './support/pages-shell'

const html = '<!doctype html><title>Sales board</title><p>x</p>\n'
const STRICT_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:">`

let shell: PagesShell
let markdown: typeof import('../client/markdown')
let viewer: typeof import('../client/page-viewer')
let opener: HTMLButtonElement
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => shell.doc.getElementById(id) as T
const dialog = (): HTMLDialogElement => byId<HTMLDialogElement>('page-viewer')
const q = <T extends HTMLElement = HTMLElement>(selector: string): T => dialog().querySelector<T>(selector)!
const frames = (): HTMLIFrameElement[] => [...dialog().querySelectorAll('iframe')]
const view = (extra: Partial<import('../client/page-viewer').PageView> = {}) => ({ title: 'Sales board', html, strict: false, needsRun: false, startOn: 'preview' as const, ...extra })
const open = (extra: Partial<import('../client/page-viewer').PageView> = {}, refocus?: () => HTMLElement | null): void => viewer.openPageViewer(view(extra), opener, refocus)

beforeAll(async () => {
  shell = await loadShell(ADMIN, () => undefined)
  markdown = await import('../client/markdown')
  viewer = await import('../client/page-viewer')
})

beforeEach(() => {
  if (shell.doc.getElementById('page-viewer')?.hasAttribute('open')) dialog().close()
  opener = shell.doc.createElement('button')
  shell.doc.body.append(opener)
  shell.clipboard.length = 0
  shell.toasts.length = 0
})

describe('the full-screen viewer', () => {
  test('it is built on first open and reused', () => {
    expect(shell.doc.getElementById('page-viewer')).toBeNull()
    open()
    open()
    expect(shell.doc.querySelectorAll('#page-viewer')).toHaveLength(1)
  })

  test('an auto page shows the preview, with a fixed label and the title', () => {
    open()
    expect(dialog().open).toBe(true)
    expect(q('.page-viewer-chip').textContent).toBe('HTML preview')
    expect(q('.page-viewer-title').textContent).toBe('Sales board')
    expect(frames()).toHaveLength(1)
    expect(frames()[0]!.outerHTML).toBe(markdown.previewFrame(html, false).outerHTML)
    expect(q('.code-toggle').getAttribute('aria-pressed')).toBe('false')
    expect(q('.page-viewer-code').hidden).toBe(true)
    expect(q('.preview-run').hidden).toBe(true)
    expect(shell.doc.activeElement).toBe(q('.code-toggle'))
  })

  test('the Code toggle swaps the preview and the source', () => {
    open()
    q<HTMLButtonElement>('.code-toggle').click()
    expect(q('.code-toggle').getAttribute('aria-pressed')).toBe('true')
    expect(q('.page-viewer-frame').hidden).toBe(true)
    expect(q('.page-viewer-code').hidden).toBe(false)
    expect(q('.page-viewer-code code').textContent).toBe(html)
  })

  test('a click page needs Run preview, which builds the frame once', () => {
    open({ needsRun: true, startOn: 'code' })
    expect(frames()).toHaveLength(0)
    expect(q('.preview-run').hidden).toBe(false)
    expect(q('.code-toggle').hidden).toBe(true)
    expect(q('.page-viewer-code').hidden).toBe(false)
    expect(shell.doc.activeElement).toBe(q('.preview-run'))
    q<HTMLButtonElement>('.preview-run').click()
    expect(frames()).toHaveLength(1)
    expect(frames()[0]!.getAttribute('sandbox')).toBe('allow-scripts')
    expect(q('.preview-run').hidden).toBe(true)
    expect(q('.code-toggle').hidden).toBe(false)
    expect(q('.code-toggle').getAttribute('aria-pressed')).toBe('false')
    expect(shell.doc.activeElement).toBe(q('.code-toggle'))
  })

  test('the toggle names where it goes: Code over the page, Preview over the code', () => {
    open()
    expect(q('.code-toggle').textContent).toBe('Code')
    q<HTMLButtonElement>('.code-toggle').click()
    expect(q('.code-toggle').textContent).toBe('Preview')
    q<HTMLButtonElement>('.code-toggle').click()
    expect(q('.code-toggle').textContent).toBe('Code')
    open({ startOn: 'code' })
    expect(q('.code-toggle').textContent).toBe('Preview')
  })

  test('a strict page asked to open on Code does, in a frame with no scripts and no network', () => {
    open({ strict: true, startOn: 'code' })
    expect(frames()[0]!.getAttribute('sandbox')).toBe('')
    expect(frames()[0]!.srcdoc.startsWith(`<!doctype html>${STRICT_META}`)).toBe(true)
    expect(q('.code-toggle').getAttribute('aria-pressed')).toBe('true')
  })

  test('a bot title stays text', () => {
    const title = '<img src=x onerror="window.pwned=1">'
    open({ title })
    expect(q('.page-viewer-title').textContent).toBe(title)
    expect(dialog().querySelector('.page-viewer-bar img')).toBeNull()
    expect((shell.window as unknown as { pwned?: number }).pwned).toBeUndefined()
  })

  test('Copy copies the page', async () => {
    open()
    q<HTMLButtonElement>('.copy-button').click()
    await shell.flush()
    expect(shell.clipboard).toEqual([html])
  })

  test('Download saves an octet-stream blob named after the title, then revokes it', async () => {
    const created: unknown[] = []
    const revoked: string[] = []
    const clicks: string[] = []
    Object.assign(URL, { createObjectURL: (blob: unknown) => { created.push(blob); return 'blob:page' }, revokeObjectURL: (url: string) => { revoked.push(url) } })
    shell.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement): void { clicks.push(this.download) }
    open()
    q<HTMLButtonElement>('.page-download').click()
    expect(created).toHaveLength(1)
    expect((created[0] as Blob).type).toBe('application/octet-stream')
    expect(await (created[0] as Blob).text()).toBe(html)
    expect(clicks).toEqual(['sales-board.html'])
    expect(revoked).toEqual([])
    await new Promise(resolve => setTimeout(resolve, 1100))
    expect(revoked).toEqual(['blob:page'])
  })

  test('a strict page downloads with the strict CSP it ran under, while Copy stays raw', async () => {
    const created: Blob[] = []
    Object.assign(URL, { createObjectURL: (blob: Blob) => { created.push(blob); return 'blob:strict' }, revokeObjectURL: () => {} })
    shell.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement): void {}
    open({ strict: true, startOn: 'code' })
    q<HTMLButtonElement>('.page-download').click()
    expect(await created[0]!.text()).toBe(`<!doctype html>${markdown.STRICT_PREVIEW_META}${html}`)
    q<HTMLButtonElement>('.copy-button').click()
    await shell.flush()
    expect(shell.clipboard).toEqual([html])
  })

  test('cancel and Close both close it, empty the body and focus the opener', () => {
    for (const close of [() => dialog().dispatchEvent(new shell.window.Event('cancel', { cancelable: true })), () => q<HTMLButtonElement>('.page-viewer-close').click()]) {
      open()
      close()
      expect(dialog().open).toBe(false)
      expect(q('.page-viewer-body').childElementCount).toBe(0)
      expect(shell.doc.activeElement).toBe(opener)
    }
  })

  test('a detached opener falls back to refocus(), then to the message box', () => {
    const target = shell.doc.createElement('button')
    shell.doc.body.append(target)
    open({}, () => target)
    opener.remove()
    dialog().close()
    expect(shell.doc.activeElement).toBe(target)
    opener = shell.doc.createElement('button')
    shell.doc.body.append(opener)
    open()
    opener.remove()
    dialog().close()
    expect(shell.doc.activeElement).toBe(byId('message'))
  })

  test('opening while open replaces the content and opens once', () => {
    let calls = 0
    const original = shell.window.HTMLDialogElement.prototype.showModal
    shell.window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement): void { calls++; original.call(this) }
    open()
    open({ title: 'Second' })
    shell.window.HTMLDialogElement.prototype.showModal = original
    expect(calls).toBe(1)
    expect(frames()).toHaveLength(1)
    expect(dialog().querySelectorAll('.copy-button')).toHaveLength(1)
    expect(q('.page-viewer-title').textContent).toBe('Second')
  })

  test('a Full screen click in chat opens it, titled from the page, the chat or neither', () => {
    const fire = (page: string, chatTitle: string): string => {
      window.dispatchEvent(new CustomEvent(markdown.PAGE_FULL_EVENT, { detail: { html: page, strict: false, needsRun: false, startOn: 'preview', chatTitle, opener } }))
      return q('.page-viewer-title').textContent!
    }
    expect(fire('<p>no title</p>\n', 'Q3 planning')).toBe('Q3 planning')
    expect(fire('<p>no title</p>\n', '')).toBe('Untitled page')
    expect(fire(html, 'Q3 planning')).toBe('Sales board')
  })

  test('a strict card’s Full screen button opens the viewer on the page, still locked', () => {
    const host = shell.doc.createElement('div')
    host.append(markdown.renderMarkdown('```html\n<p>strict</p>\n```', { htmlPreview: 'click', strict: true }))
    shell.doc.body.append(host)
    host.querySelector<HTMLButtonElement>('.preview-full')!.click()
    expect(q('.code-toggle').getAttribute('aria-pressed')).toBe('false')
    expect(q('.page-viewer-frame').hidden).toBe(false)
    expect(frames()[0]!.getAttribute('sandbox')).toBe('')
    expect(frames()[0]!.srcdoc.startsWith(`<!doctype html>${STRICT_META}`)).toBe(true)
    host.remove()
  })

  test('the full-screen button is visible once the viewer is wired', () => {
    expect(shell.doc.documentElement.hasAttribute('data-page-viewer')).toBe(true)
  })
})

describe('copyLater', () => {
  test('without ClipboardItem it writes the resolved text', async () => {
    expect(await viewer.copyLater(async () => 'later')).toBe(true)
    expect(shell.clipboard).toEqual(['later'])
  })

  test('it reports a failed write', async () => {
    const real = navigator.clipboard.writeText
    Object.assign(navigator.clipboard, { writeText: async () => { throw new Error('no') } })
    expect(await viewer.copyLater(async () => 'x')).toBe(false)
    Object.assign(navigator.clipboard, { writeText: real })
  })
})
