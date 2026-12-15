import { UNTITLED_PAGE, pageFileName, pageTitle } from '../server/html-pages'
import { PAGE_FULL_EVENT, STRICT_PREVIEW_META, applyHighlight, previewFrame, type PageFull } from './markdown'
import { copyButton } from './shared'

export type PageView = { title: string; html: string; strict: boolean; needsRun: boolean; startOn: 'preview' | 'code' }

const REVOKE_MS = 1000
const ICON = (name: string): string => `<svg><use href="#${name}-icon"/></svg>`

function button(className: string, text: string, label?: string): HTMLButtonElement {
  const element = document.createElement('button')
  element.type = 'button'
  element.className = className
  element.textContent = text
  if (label !== undefined) element.setAttribute('aria-label', label)
  return element
}

type Parts = { dialog: HTMLDialogElement; title: HTMLElement; run: HTMLButtonElement; toggle: HTMLButtonElement; copy: HTMLElement; download: HTMLButtonElement; body: HTMLElement }
let parts: Parts | null = null
let opener: HTMLElement | null = null
let refocus: (() => HTMLElement | null) | undefined
let wentFullscreen = false

function build(): Parts {
  const dialog = document.createElement('dialog')
  dialog.id = 'page-viewer'
  dialog.className = 'page-viewer'
  dialog.setAttribute('aria-labelledby', 'page-viewer-title')
  const bar = document.createElement('header')
  bar.className = 'page-viewer-bar'
  const chip = document.createElement('span')
  chip.className = 'code-lang page-viewer-chip'
  chip.textContent = 'HTML preview'
  const title = document.createElement('strong')
  title.id = 'page-viewer-title'
  title.className = 'page-viewer-title'
  const run = button('text-button preview-run', 'Run preview')
  run.hidden = true
  const toggle = button('text-button code-toggle', 'Code')
  const copy = document.createElement('span')
  copy.className = 'page-viewer-copy'
  const download = button('text-button page-download', '', 'Download')
  download.insertAdjacentHTML('afterbegin', ICON('export'))
  const downloadLabel = document.createElement('span')
  downloadLabel.textContent = 'Download'
  download.append(downloadLabel)
  const close = button('round page-viewer-close', '', 'Close')
  close.title = 'Close'
  close.insertAdjacentHTML('afterbegin', ICON('close'))
  bar.append(chip, title, run, toggle, copy, download, close)
  const body = document.createElement('div')
  body.className = 'page-viewer-body'
  dialog.append(bar, body)
  document.body.append(dialog)
  close.onclick = () => dialog.close()
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); dialog.close() })
  dialog.addEventListener('close', () => {
    if (wentFullscreen && document.fullscreenElement === document.documentElement) void document.exitFullscreen()
    wentFullscreen = false
    body.replaceChildren()
    const back = opener?.isConnected === true ? opener : refocus?.() ?? document.getElementById('message')
    back?.focus()
  })
  return { dialog, title, run, toggle, copy, download, body }
}

export function downloadHtml(html: string, title: string, strict = false): void {
  const file = strict ? `<!doctype html>${STRICT_PREVIEW_META}${html}` : html
  const url = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.download = pageFileName(title)
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_MS)
}

export async function copyLater(text: () => Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem === 'undefined') await navigator.clipboard.writeText(await text())
    else await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text().then(value => new Blob([value], { type: 'text/plain' })) })])
    return true
  } catch {
    return false
  }
}

export function openPageViewer(view: PageView, from: HTMLElement, back?: () => HTMLElement | null): void {
  const viewer = parts ??= build()
  opener = from
  refocus = back
  viewer.title.textContent = view.title
  viewer.copy.replaceChildren(copyButton(view.html))
  viewer.download.onclick = () => downloadHtml(view.html, view.title, view.strict)
  const pre = document.createElement('pre')
  pre.className = 'md-code'
  const code = document.createElement('code')
  code.className = 'language-html'
  code.textContent = view.html
  pre.append(code)
  const source = document.createElement('div')
  source.className = 'md page-viewer-code'
  source.append(pre)
  applyHighlight(pre, view.html, 'html')
  viewer.body.replaceChildren(source)
  let frame: HTMLElement | null = null
  const show = (showCode: boolean): void => {
    viewer.toggle.setAttribute('aria-pressed', String(showCode))
    viewer.toggle.textContent = showCode ? 'Preview' : 'Code'
    source.hidden = !showCode
    if (frame !== null) frame.hidden = showCode
  }
  const addFrame = (strict: boolean): void => {
    frame = document.createElement('div')
    frame.className = 'page-viewer-frame'
    frame.append(previewFrame(view.html, strict))
    source.before(frame)
  }
  viewer.toggle.onclick = () => show(viewer.toggle.getAttribute('aria-pressed') !== 'true')
  viewer.run.onclick = () => {
    viewer.run.hidden = true
    addFrame(false)
    viewer.toggle.hidden = false
    show(false)
    viewer.toggle.focus()
  }
  if (view.needsRun) {
    viewer.run.hidden = false
    viewer.toggle.hidden = true
    show(true)
  } else {
    viewer.run.hidden = true
    viewer.toggle.hidden = false
    addFrame(view.strict)
    show(view.startOn === 'code')
  }
  if (!viewer.dialog.open) viewer.dialog.showModal()
  if (document.fullscreenElement === null) void document.documentElement.requestFullscreen?.().then(() => { wentFullscreen = viewer.dialog.open }, () => {})
  ;(view.needsRun ? viewer.run : viewer.toggle).focus()
}

export function initPageViewer(): void {
  document.documentElement.dataset.pageViewer = ''
  addEventListener(PAGE_FULL_EVENT, (event) => {
    const { html, strict, needsRun, startOn, chatTitle, opener: from } = (event as CustomEvent<PageFull>).detail
    openPageViewer({ title: pageTitle(html) ?? (chatTitle.trim() || UNTITLED_PAGE), html, strict, needsRun, startOn }, from)
  })
}
