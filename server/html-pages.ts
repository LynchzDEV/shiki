import { Lexer, marked, type Tokens } from 'marked'

export type HtmlBlock = { n: number; html: string }
export type IndexedPage = { n: number; title: string | null }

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

function lexable(text: string): boolean {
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

export function htmlBlocks(text: string, complete: boolean): HtmlBlock[] {
  const normalized = text.replace(/\r\n|\r/g, '\n')
  if (!lexable(normalized)) return []
  const tokens = new Lexer({ gfm: true }).blockTokens(normalized, [])
  const blocks: HtmlBlock[] = []
  marked.walkTokens(tokens, (token) => {
    if (token.type !== 'code') return
    const code = token as Tokens.Code
    if (FENCE_LANGUAGE.exec(code.lang ?? '')?.[0] !== 'html' || code.text.trim() === '') return
    if (!complete && !closedFence(code.raw)) return
    blocks.push({ n: blocks.length + 1, html: `${code.text.replace(/\n$/, '')}\n` })
  })
  return blocks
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
