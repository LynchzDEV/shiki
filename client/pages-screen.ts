import { historyDay } from './chat-view'
import { downloadHtml, copyLater, openPageViewer } from './page-viewer'
import { actionRow, closeMenu, openMenu } from './screen-actions'
import { getJson, readArray, readRecord, type ApiResult, type JsonRecord } from './shared'
import { icon, tag } from './bot-picker'

export const PAGES_LIMIT = 50
export const MAX_LIMIT = 200
export const INDEXING_POLL_MS = 2000
export const PAGE_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M3 7.5h14M5.5 5.8h.1M7.5 5.8h.1"/></svg>'

const SEARCH_DEBOUNCE_MS = 200
const EMPTY = 'No pages yet. When a bot writes an HTML page in a chat, it shows here.'
const INDEXING_NOTE = 'Still looking through older chats…'

type Version = { id: string; v: number; turn: string; at: number; title: string | null; mode: 'auto' | 'click'; strict: boolean }
type Row = { id: string; title: string; chat: { id: string; title: string }; updatedAt: number; versions: Version[] }
type Listing = { rows: Row[]; total: number; indexing: boolean }
type Loaded = { version: Version; html: string }

const toast = (detail: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail })) }
const serverError = (result: ApiResult): string | null => typeof result.data.error === 'string' && result.data.error !== '' ? result.data.error : null

function readVersion(entry: JsonRecord): Version | null {
  if (typeof entry.id !== 'string' || typeof entry.turn !== 'string' || typeof entry.v !== 'number') return null
  return { id: entry.id, v: entry.v, turn: entry.turn, at: typeof entry.at === 'number' ? entry.at : 0, title: typeof entry.title === 'string' ? entry.title : null, mode: entry.mode === 'auto' ? 'auto' : 'click', strict: entry.strict === true }
}

function readRow(entry: JsonRecord): Row | null {
  const chat = readRecord(entry.chat)
  const versions = readArray(entry.versions).flatMap(version => readVersion(version) ?? [])
  if (typeof entry.id !== 'string' || typeof entry.title !== 'string' || typeof chat.id !== 'string' || versions.length === 0) return null
  return { id: entry.id, title: entry.title, chat: { id: chat.id, title: typeof chat.title === 'string' ? chat.title : '' }, updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0, versions }
}

const readListing = (data: JsonRecord): Listing => ({ rows: readArray(data.pages).flatMap(entry => readRow(entry) ?? []), total: typeof data.total === 'number' ? data.total : 0, indexing: data.indexing === true })

async function fetchPage(row: Row, version: Version): Promise<Loaded | { error: string | null }> {
  const result = await getJson(`/api/pages/${encodeURIComponent(row.id)}?v=${version.v}`)
  const html = result.data.html
  if (!result.ok || typeof html !== 'string') return { error: serverError(result) }
  return { version: readVersion(readRecord(result.data.version)) ?? version, html }
}

let section: HTMLElement
let card: HTMLElement
let count: HTMLElement
let note: HTMLElement
let more: HTMLButtonElement
let search: HTMLInputElement
let rows: Row[] = []
let total = 0
let indexing = false
let failure: string | null = null
let loading = true
let shown = false
let generation = 0
let signature = ''
let pollTimer = 0
let searchTimer = 0
const picked = new Map<string, number>()
const busy = new Set<string>()

const queryText = (): string => search.value.trim()
const queryParam = (): string => queryText() === '' ? '' : `&q=${encodeURIComponent(queryText())}`
const versionOf = (row: Row): Version => row.versions.find(version => version.v === picked.get(row.id)) ?? row.versions.at(-1)!
const plural = (value: number): string => `${value} ${value === 1 ? 'page' : 'pages'}`

function emptyLine(): string | null {
  if (failure !== null) return `Could not load pages: ${failure}`
  if (loading) return 'Loading pages…'
  if (rows.length > 0) return null
  if (indexing) return null
  return queryText() === '' ? EMPTY : `No pages match “${queryText()}”.`
}

const signatureOf = (list: Row[]): string => JSON.stringify(list.map(row => [row.id, row.title, row.chat, row.updatedAt, row.versions.length]))

function menuFor(row: Row, anchor: HTMLElement): void {
  const version = versionOf(row)
  const load = (): Promise<Loaded | { error: string | null }> => fetchPage(row, version)
  openMenu(anchor, [
    actionRow('Go to chat', 'session-icon', () => dispatchEvent(new CustomEvent('quiet:open-turn', { detail: { chat: row.chat.id, turn: version.turn } }))),
    actionRow('Copy', 'copy-icon', () => void copyLater(async () => {
      const loaded = await load()
      if ('error' in loaded) throw new Error(loaded.error ?? 'copy failed')
      return loaded.html
    }).then(ok => toast(ok ? 'Copied' : 'Copy failed'))),
    actionRow('Download', 'export-icon', () => void load().then(loaded => {
      if ('error' in loaded) toast(loaded.error ?? 'Download failed.')
      else downloadHtml(loaded.html, loaded.version.title ?? row.title, loaded.version.strict)
    })),
  ])
}

async function openFull(row: Row, trigger: HTMLButtonElement): Promise<void> {
  if (busy.has(row.id)) return
  busy.add(row.id)
  const buttons = [...section.querySelectorAll<HTMLButtonElement>(`[data-page="${CSS.escape(row.id)}"] .pages-full, [data-page="${CSS.escape(row.id)}"] .pages-open`)]
  for (const button of buttons) { button.setAttribute('aria-busy', 'true'); button.disabled = true }
  const loaded = await fetchPage(row, versionOf(row))
  busy.delete(row.id)
  for (const button of buttons) { button.removeAttribute('aria-busy'); button.disabled = false }
  if ('error' in loaded) { toast(loaded.error ?? 'Could not open this page.'); return }
  const { version, html } = loaded
  const clickMode = version.mode === 'click' && !version.strict
  openPageViewer({ title: version.title ?? row.title, html, strict: version.strict, needsRun: clickMode, startOn: version.strict || version.mode === 'click' ? 'code' : 'preview' }, trigger, () => section.querySelector<HTMLElement>(`[data-page="${CSS.escape(row.id)}"] .pages-full`))
}

function buildRow(row: Row): HTMLElement {
  const element = tag('div', 'pages-row')
  element.dataset.page = row.id
  const tile = tag('span', 'pages-tile')
  tile.insertAdjacentHTML('afterbegin', PAGE_ICON)
  const text = tag('span', 'pages-text')
  const open = tag('button', 'pages-open', row.title)
  open.type = 'button'
  const sub = tag('span', 'pages-sub')
  const paintSub = (): void => { sub.textContent = `${row.chat.title} · ${historyDay(versionOf(row).at, Date.now())}` }
  paintSub()
  text.append(open, sub)
  const full = tag('button', 'text-button pages-full')
  full.type = 'button'
  full.setAttribute('aria-label', 'Full screen')
  full.insertAdjacentHTML('afterbegin', icon('expand-icon'))
  full.append(tag('span', '', 'Full screen'))
  const menu = tag('button', 'round pages-menu')
  menu.type = 'button'
  menu.setAttribute('aria-label', `More for ${row.title}`)
  menu.setAttribute('aria-haspopup', 'menu')
  menu.setAttribute('aria-expanded', 'false')
  menu.insertAdjacentHTML('afterbegin', icon('more-icon'))
  menu.onclick = (event) => {
    event.stopPropagation()
    const wasOpen = menu.getAttribute('aria-expanded') === 'true'
    closeMenu()
    if (!wasOpen) menuFor(row, menu)
  }
  open.onclick = () => void openFull(row, open)
  full.onclick = () => void openFull(row, full)
  element.append(tile, text)
  if (row.versions.length > 1) {
    const select = tag('select', 'pages-version')
    select.setAttribute('aria-label', `Version of ${row.title}`)
    for (const version of row.versions) select.append(new Option(`v${version.v}`, String(version.v)))
    select.value = String(versionOf(row).v)
    select.onchange = () => { picked.set(row.id, Number(select.value)); paintSub() }
    element.append(select)
  }
  element.append(full, menu)
  return element
}

function render(): void {
  count.textContent = plural(total)
  note.hidden = !indexing
  note.textContent = INDEXING_NOTE
  const line = emptyLine()
  const children: HTMLElement[] = failure === null && !loading ? rows.map(buildRow) : []
  if (line !== null) children.push(tag('p', 'users-empty', line))
  card.replaceChildren(...children)
  more.hidden = failure !== null || rows.length >= total
  signature = signatureOf(rows)
}

function schedulePoll(): void {
  window.clearTimeout(pollTimer)
  if (!indexing || !shown) return
  pollTimer = window.setTimeout(() => void load('poll'), INDEXING_POLL_MS)
}

async function fetchListing(wanted: number, mine: number): Promise<{ failed: ApiResult } | { listing: Listing }> {
  const collected: Row[] = []
  const seen = new Set<string>()
  let fetched = 0
  let listing: Listing = { rows: [], total: 0, indexing: false }
  while (fetched < Math.max(wanted, 1)) {
    const limit = Math.min(MAX_LIMIT, Math.max(wanted, 1) - fetched)
    const result = await getJson(`/api/pages?limit=${limit}${fetched > 0 ? `&offset=${fetched}` : ''}${queryParam()}`)
    if (mine !== generation || !result.ok) return { failed: result }
    listing = readListing(result.data)
    fetched += listing.rows.length
    for (const row of listing.rows) if (!seen.has(row.id)) { seen.add(row.id); collected.push(row) }
    if (listing.rows.length < limit) break
  }
  return { listing: { ...listing, rows: collected } }
}

async function load(kind: 'fresh' | 'poll'): Promise<void> {
  const mine = ++generation
  window.clearTimeout(pollTimer)
  if (kind === 'fresh') { loading = true; failure = null; render() }
  const fetched = await fetchListing(kind === 'poll' ? Math.max(PAGES_LIMIT, rows.length) : PAGES_LIMIT, mine)
  if (mine !== generation) return
  loading = false
  if ('failed' in fetched) {
    if (kind === 'fresh') { failure = errorText(fetched.failed); render() }
    schedulePoll()
    return
  }
  const { listing } = fetched
  const changed = kind === 'fresh' || signatureOf(listing.rows) !== signature || listing.indexing === note.hidden
  rows = listing.rows
  total = listing.total
  indexing = listing.indexing
  if (changed) render()
  schedulePoll()
}

async function loadMore(): Promise<void> {
  const mine = ++generation
  more.disabled = true
  const result = await getJson(`/api/pages?limit=${PAGES_LIMIT}&offset=${rows.length}${queryParam()}`)
  more.disabled = false
  if (mine !== generation) return
  if (!result.ok) { toast(serverError(result) ?? 'Could not load more pages.'); return }
  const listing = readListing(result.data)
  const known = new Set(rows.map(row => row.id))
  rows = [...rows, ...listing.rows.filter(row => !known.has(row.id))]
  total = listing.total
  indexing = listing.indexing
  render()
  schedulePoll()
}

const errorText = (result: ApiResult): string => serverError(result) ?? (result.status === 0 ? 'server unreachable' : `request failed (${result.status})`)

function build(): void {
  const stage = document.querySelector('.stage')
  section = tag('section', 'studio pages')
  section.id = 'pages'
  section.setAttribute('aria-label', 'Pages')
  section.hidden = true
  const head = tag('header', 'bots-head')
  count = tag('span', 'bots-count pages-count')
  const label = tag('label', 'bots-search pages-search')
  label.insertAdjacentHTML('afterbegin', icon('search-icon'))
  search = tag('input', '')
  search.id = 'pages-search'
  search.type = 'search'
  search.placeholder = 'Find a page'
  search.setAttribute('aria-label', 'Find a page')
  search.autocomplete = 'off'
  search.spellcheck = false
  label.append(search)
  head.append(tag('h1', '', 'Pages'), count, label)
  note = tag('p', 'pages-note')
  note.hidden = true
  card = tag('div', 'users-card pages-card')
  more = tag('button', 'text-button pages-more', 'Show more')
  more.type = 'button'
  more.hidden = true
  more.onclick = () => void loadMore()
  search.addEventListener('input', () => { window.clearTimeout(searchTimer); searchTimer = window.setTimeout(() => void load('fresh'), SEARCH_DEBOUNCE_MS) })
  section.append(head, note, card, more)
  stage?.append(section)

  const link = tag('button', 'sb-link')
  link.type = 'button'
  link.id = 'open-pages'
  link.dataset.show = 'pages'
  link.insertAdjacentHTML('afterbegin', PAGE_ICON)
  link.append('Pages')
  document.getElementById('open-bots')?.after(link)
  const strip = tag('button', 'sb-icon')
  strip.type = 'button'
  strip.dataset.click = 'open-pages'
  strip.setAttribute('aria-label', 'Pages')
  strip.title = 'Pages'
  strip.insertAdjacentHTML('afterbegin', PAGE_ICON)
  strip.onclick = () => dispatchEvent(new CustomEvent('quiet:show', { detail: 'pages' }))
  document.querySelector('.sb-strip [data-click="open-bots"]')?.after(strip)
}

type Detection = 'unknown' | 'building' | 'built' | 'absent'
let detection: Detection = 'unknown'

async function detect(): Promise<void> {
  if (detection !== 'unknown') return
  detection = 'building'
  const result = await getJson('/api/pages?limit=1')
  if (result.ok && Array.isArray(result.data.pages)) {
    build()
    detection = 'built'
    return
  }
  detection = result.status === 0 || result.status >= 500 ? 'unknown' : 'absent'
}

export function initPagesScreen(): void {
  void detect()
  addEventListener('quiet:screen', (event) => {
    const name = String((event as CustomEvent<string>).detail)
    if (detection === 'unknown') void detect()
    if (detection !== 'built') return
    const link = document.getElementById('open-pages')
    if (name === 'pages') link?.setAttribute('aria-current', 'page')
    else link?.removeAttribute('aria-current')
    shown = name === 'pages'
    if (shown) void load('fresh')
    else { window.clearTimeout(pollTimer); generation++ }
  })
}
