import { Lexer, marked, type Tokens } from 'marked'

export type HtmlBlock = { n: number; html: string }
export type IndexedPage = { n: number; title: string | null; closed?: boolean; complete?: boolean; spans?: number[] | null; textLength?: number }
export type ReadPage = Required<IndexedPage> & { html: string }

export const UNTITLED_PAGE = 'Untitled page'

const TITLE_SCAN_LENGTH = 65536
const TITLE_MAX_LENGTH = 120
const FILE_NAME_MAX_LENGTH = 60
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,}) *$/
const FENCE_LANGUAGE = /^[\w+-]+/
const HTML_FENCE_HINT = /[`~]{3}[^\S\n]*html/
const LEX_MAX_LENGTH = 256 * 1024
const LEX_MAX_LINES = 4096
const LEX_MAX_LINE_DEPTH = 64
const LEX_MAX_MARKERS = 4096
const NESTING_MARKER = /[ \t]*(?:>|[-*+](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$))/y
const LEADING_SPACE = /^[ \t]*/
const CONTAINER_PREFIX = /^[ \t>]*$/
const TITLE_TAGS = [
  { open: /<title\b[^>]{0,500}>/i, close: /<\/title\s*>/gi },
  { open: /<h1\b[^>]{0,500}>/i, close: /<\/h1\s*>/gi },
]
const ENTITY = /&(?:#[xX]([0-9a-fA-F]{1,6})|#(\d{1,7})|(lt|gt|quot|nbsp|amp));/g
const NAMED_ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', nbsp: ' ', amp: '&' }

function closedFence(raw: string): boolean {
  const lines = raw.replace(/\n+$/, '').split('\n')
  if (lines.length < 2) return false
  const open = FENCE_OPEN.exec(lines[0]!)?.[1]
  const close = FENCE_CLOSE.exec(lines.at(-1)!)?.[1]
  return open !== undefined && close !== undefined && close[0] === open[0] && close.length >= open.length
}

function markerCount(line: string): number {
  let markers = 0
  NESTING_MARKER.lastIndex = 0
  while (NESTING_MARKER.exec(line) !== null) markers += 1
  return markers
}

export const normalizedText = (text: string): string => text.replace(/\r\n|\r/g, '\n')

export function lexable(text: string): boolean {
  if (text.length > LEX_MAX_LENGTH || !HTML_FENCE_HINT.test(text)) return false
  const lines = text.split('\n')
  if (lines.length > LEX_MAX_LINES) return false
  let total = 0
  for (const line of lines) {
    const markers = markerCount(line)
    if (markers === 0) continue
    total += markers
    const indent = LEADING_SPACE.exec(line)![0].replace(/\t/g, '    ').length
    if (markers + Math.floor(indent / 2) > LEX_MAX_LINE_DEPTH || total > LEX_MAX_MARKERS) return false
  }
  return true
}

function fencedHtml(text: string, complete: boolean): { html: string; closed: boolean }[] {
  const normalized = normalizedText(text)
  if (!lexable(normalized)) return []
  const tokens = new Lexer({ gfm: true }).blockTokens(normalized, [])
  const blocks: { html: string; closed: boolean }[] = []
  marked.walkTokens(tokens, (token) => {
    if (token.type !== 'code') return
    const code = token as Tokens.Code
    if (FENCE_LANGUAGE.exec(code.lang ?? '')?.[0] !== 'html' || code.text.trim() === '') return
    const closed = closedFence(code.raw)
    if (!complete && !closed) return
    blocks.push({ html: `${code.text.replace(/\n$/, '')}\n`, closed })
  })
  return blocks
}

export function htmlBlocks(text: string, complete: boolean): HtmlBlock[] {
  return fencedHtml(text, complete).map(({ html }, index) => ({ n: index + 1, html }))
}

function spansOf(lines: string[], starts: number[], html: string, from: number): { spans: number[]; next: number } | null {
  const wanted = html.slice(0, -1).split('\n')
  for (let open = from; open + wanted.length < lines.length; open += 1) {
    if (!HTML_FENCE_HINT.test(lines[open]!)) continue
    const spans: number[] = []
    const fits = wanted.every((want, offset) => {
      const line = lines[open + 1 + offset]!
      const cut = line.length - want.length
      if (cut < 0 || !line.endsWith(want) || !CONTAINER_PREFIX.test(line.slice(0, cut))) return false
      const start = starts[open + 1 + offset]! + cut
      if (spans.at(-1) === start - 1) spans[spans.length - 1] = start + want.length
      else spans.push(start, start + want.length)
      return true
    })
    if (fits) return { spans, next: open + 1 + wanted.length }
  }
  return null
}

export function readPages(text: string, complete: boolean): ReadPage[] {
  const normalized = normalizedText(text)
  const blocks = fencedHtml(normalized, complete)
  if (blocks.length === 0) return []
  const lines = normalized.split('\n')
  let at = 0
  const starts = lines.map((line) => { const start = at; at += line.length + 1; return start })
  let from = 0
  return blocks.map(({ html, closed }, index) => {
    const placed = spansOf(lines, starts, html, from)
    if (placed !== null) from = placed.next
    return { n: index + 1, title: pageTitle(html), closed, complete, spans: placed?.spans ?? null, textLength: normalized.length, html }
  })
}

export function sliceHtml(normalized: string, spans: readonly number[]): string {
  const parts: string[] = []
  for (let at = 0; at < spans.length; at += 2) parts.push(normalized.slice(spans[at], spans[at + 1]))
  return `${parts.join('\n')}\n`
}

function innerText(html: string, tag: (typeof TITLE_TAGS)[number]): string | null {
  const open = tag.open.exec(html)
  if (open === null) return null
  const start = open.index + open[0].length
  tag.close.lastIndex = start
  const end = tag.close.exec(html)
  return end === null ? null : html.slice(start, end.index)
}

function decodeEntity(match: string, hex: string | undefined, decimal: string | undefined, name: string | undefined): string {
  if (name !== undefined) return NAMED_ENTITIES[name]!
  const codePoint = hex !== undefined ? parseInt(hex, 16) : Number(decimal)
  return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match
}

function cleanTitle(raw: string): string | null {
  const text = raw
    .replace(/<[^<>]*>/g, '')
    .replace(ENTITY, decodeEntity)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const title = [...text].slice(0, TITLE_MAX_LENGTH).join('')
  return title === '' ? null : title
}

export function pageTitle(html: string): string | null {
  const head = html.slice(0, TITLE_SCAN_LENGTH)
  for (const tag of TITLE_TAGS) {
    const raw = innerText(head, tag)
    const title = raw === null ? null : cleanTitle(raw)
    if (title !== null) return title
  }
  return null
}

export function titleKey(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

export function pageFileName(title: string): string {
  const slug = [...title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')]
    .slice(0, FILE_NAME_MAX_LENGTH)
    .join('')
    .replace(/-+$/, '')
  return `${slug || 'page'}.html`
}
