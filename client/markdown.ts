import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { copyButton } from './shared'
import { askTokens, type Ask } from './ask-block'
import { questionCard, type QuestionCardOptions } from './ask-card'

const BLOCK_CLASSES: Record<string, string> = {
  P: 'md-para', UL: 'md-list', OL: 'md-list', PRE: 'md-code', BLOCKQUOTE: 'md-quote', TABLE: 'md-table',
  H1: 'md-heading md-h1', H2: 'md-heading md-h2', H3: 'md-heading md-h3', H4: 'md-heading md-h3', H5: 'md-heading md-h3', H6: 'md-heading md-h3',
}

export const HTML_PREVIEW_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">`

const HIGHLIGHT_URL = '/js/code-highlight.js'
type HighlightModule = { highlight(code: string, lang: string): Promise<string | null> }
let highlightModule: Promise<HighlightModule | null> | null = null

function loadHighlighter(): Promise<HighlightModule | null> {
  highlightModule ??= import(HIGHLIGHT_URL).then((module: HighlightModule) => module).catch(() => null)
  return highlightModule
}

export function applyHighlight(pre: HTMLElement, code: string, lang: string): void {
  void loadHighlighter().then(module => module?.highlight(code, lang) ?? null).then(html => {
    if (html === null) return
    const template = document.createElement('template')
    template.innerHTML = html
    const target = pre.querySelector('code') ?? pre
    const highlighted = template.content.querySelector('code')
    if (highlighted === null) return
    target.replaceChildren(...highlighted.childNodes)
  })
}

function wrapCodeCard(pre: HTMLElement, lang: string | undefined): HTMLElement {
  const card = document.createElement('div')
  card.className = 'code-card'
  const head = document.createElement('div')
  head.className = 'code-head'
  const label = document.createElement('span')
  label.className = 'code-lang'
  label.textContent = lang ?? 'text'
  head.append(label, copyButton(pre.querySelector('code')?.textContent ?? ''))
  pre.before(card)
  card.append(head, pre)
  if (lang !== undefined) applyHighlight(pre, pre.querySelector('code')?.textContent ?? '', lang)
  return card
}

export const STRICT_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:"
export const STRICT_PREVIEW_META = `<meta http-equiv="Content-Security-Policy" content="${STRICT_PREVIEW_CSP}">`

type HtmlPreview = 'auto' | 'click'

export const PAGE_FULL_EVENT = 'quiet:page-full'
export type PageFull = { html: string; strict: boolean; needsRun: boolean; startOn: 'preview' | 'code'; chatTitle: string; opener: HTMLElement }

export function previewFrame(html: string, strict: boolean): HTMLIFrameElement {
  const page = document.createElement('iframe')
  page.setAttribute('sandbox', strict ? '' : 'allow-scripts')
  page.setAttribute('referrerpolicy', 'no-referrer')
  page.setAttribute('loading', 'lazy')
  page.title = 'HTML preview'
  page.srcdoc = `<!doctype html>${strict ? STRICT_PREVIEW_META : HTML_PREVIEW_CSP}${html}`
  return page
}

function addFullScreen(card: HTMLElement, pre: HTMLElement, strict: boolean, chatTitle: () => string): void {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'text-button preview-full'
  button.setAttribute('aria-label', 'Full screen')
  button.title = 'Full screen'
  button.insertAdjacentHTML('afterbegin', '<svg><use href="#expand-icon"/></svg>')
  button.onclick = () => {
    const frame = card.querySelector<HTMLElement>('.html-frame')
    const detail: PageFull = { html: pre.querySelector('code')?.textContent ?? '', strict, needsRun: frame === null, startOn: frame !== null && !frame.hidden ? 'preview' : 'code', chatTitle: chatTitle(), opener: button }
    window.dispatchEvent(new CustomEvent(PAGE_FULL_EVENT, { detail }))
  }
  card.querySelector('.code-head')!.append(button)
}

function wrapHtmlPreview(pre: HTMLElement, mode: HtmlPreview, strict: boolean, chatTitle: () => string): void {
  const card = wrapCodeCard(pre, 'html')
  card.querySelector('.code-lang')!.textContent = 'HTML'
  addFullScreen(card, pre, strict, chatTitle)
  if (strict) return addPreview(card, pre, true)
  if (mode === 'auto') return addPreview(card, pre)
  const run = document.createElement('button')
  run.type = 'button'
  run.className = 'text-button preview-run'
  run.textContent = 'Run preview'
  run.onclick = () => { run.remove(); addPreview(card, pre); card.querySelector<HTMLButtonElement>('.code-toggle')!.focus() }
  card.querySelector('.copy-button')!.before(run)
}

function addPreview(card: HTMLElement, pre: HTMLElement, strict = false): void {
  const frame = document.createElement('div')
  frame.className = 'html-frame'
  const page = previewFrame(pre.querySelector('code')?.textContent ?? '', strict)
  frame.append(page)
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'text-button code-toggle'
  toggle.textContent = 'Code'
  const show = (code: boolean): void => {
    toggle.setAttribute('aria-pressed', String(code))
    toggle.textContent = code ? 'Preview' : 'Code'
    pre.hidden = !code
    frame.hidden = code
  }
  toggle.onclick = () => show(toggle.getAttribute('aria-pressed') !== 'true')
  card.classList.add('html-card')
  card.querySelector('.copy-button')!.before(toggle)
  pre.before(frame)
  show(false)
}

export type MarkdownOptions = { htmlPreview?: HtmlPreview; strict?: boolean; chatTitle?: () => string; ask?: QuestionCardOptions }
type PlacedAsk = { placeholder: string; ask: Ask; last: boolean }

const randomNonce = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')

function askHtml(source: string): { html: string; asks: PlacedAsk[] } {
  const { tokens, asks } = askTokens(source)
  if (asks.length === 0) return { html: marked.parse(source, { gfm: true, async: false }), asks: [] }
  const nonce = randomNonce()
  const placed = asks.map((entry, index) => {
    const placeholder = `skd-ask-${nonce}-${index}`
    tokens[entry.index] = marked.lexer(placeholder)[0]!
    return { placeholder, ask: entry.ask, last: index === asks.length - 1 }
  })
  return { html: marked.parser(tokens), asks: placed }
}

const EARLIER_QUESTION: QuestionCardOptions = { picked: '', send: async () => false, canSend: () => false, onSettled: () => {}, register: () => {} }

function placeQuestionCards(fragment: DocumentFragment, asks: PlacedAsk[], options: QuestionCardOptions): void {
  const paragraphs = [...fragment.querySelectorAll<HTMLElement>('p')]
  for (const { placeholder, ask, last } of asks) {
    const spot = paragraphs.find(paragraph => paragraph.textContent === placeholder)
    if (spot === undefined) continue
    const handle = questionCard(ask, last ? options : EARLIER_QUESTION)
    spot.replaceWith(handle.element)
    if (last) options.register(handle)
  }
}

export function renderMarkdown(source: string, options: MarkdownOptions = {}): DocumentFragment {
  const { html, asks } = options.ask === undefined ? { html: marked.parse(source, { gfm: true, async: false }), asks: [] } : askHtml(source)
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_ATTR: ['id', 'name', 'style'],
    FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'img', 'iframe', 'object', 'embed', 'style'],
    SANITIZE_NAMED_PROPS: true,
  })
  for (const node of fragment.querySelectorAll<HTMLElement>(Object.keys(BLOCK_CLASSES).join(','))) node.className = BLOCK_CLASSES[node.tagName]!
  for (const pre of fragment.querySelectorAll<HTMLElement>('pre')) {
    const lang = /language-([\w+-]+)/.exec(pre.querySelector('code')?.className ?? '')?.[1]
    if (lang) pre.dataset.lang = lang
    if (options.htmlPreview !== undefined && lang === 'html') wrapHtmlPreview(pre, options.htmlPreview, options.strict === true, options.chatTitle ?? (() => ''))
    else wrapCodeCard(pre, lang)
  }
  for (const link of fragment.querySelectorAll('a')) {
    link.className = 'md-link'
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  if (options.ask !== undefined) placeQuestionCards(fragment, asks, options.ask)
  return fragment
}
