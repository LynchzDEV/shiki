import { opensScreen } from '../server/views/screen-link'
import { chatSignal, PRIVATE_TERMINAL, type HistoryItem } from './chat-view'
import { firstName } from './names'
import { readArray, terminalEngineName, type JsonRecord } from './shared'
import { readLook as lookOf, type SpiritLook } from './spirit-shapes'

type ChatItem = Extract<HistoryItem, { kind: 'chat' }>
export type TerminalItem = Exclude<HistoryItem, ChatItem>
export type PinnableTerminal = { kind: TerminalItem['kind']; id: string; sessionId?: string | null }
export type BotLook = SpiritLook
export type RosterBot = { id: string; name: string; description: string; kind: string; look: BotLook; unavailable: boolean; usable: boolean; mine: boolean }
export type SpiritState = 'thinking' | 'talking' | 'sleep' | 'idle'
export type GroupBot = { id: string; name: string; look: BotLook; awake: boolean }
export type RosterGroup = { id: string; name: string; bots: GroupBot[]; people: string[]; names: Record<string, string> }
export type GroupRow = { key: string; id: string; name: string; looks: BotLook[]; state: SpiritState; latest: ChatItem | null; preview: string; busy: boolean; needs: boolean }
export type BotRow = { key: string; id: string; name: string; description: string; look: BotLook; general: boolean; unavailable: boolean; needs: boolean; state: SpiritState; latest: ChatItem | null; pinned: boolean; known: boolean; asking: string | null }

const SHIKIDAN_BOT_ID = 'shikidan'
const MAX_MINIS = 5
const REMOVED_BOT: RosterBot = { id: '', name: 'Removed bot', description: '', kind: 'personal', look: { kind: 'mochi', palette: 'paper' }, unavailable: true, usable: false, mine: false }
const UNAVAILABLE = 'No longer available'
const PINNED = 'Pinned to top'

export const botOf = (chat: ChatItem): string => chat.bot ?? SHIKIDAN_BOT_ID

export function readBots(payload: Record<string, unknown>): RosterBot[] | null {
  if (!Array.isArray(payload.bots)) return null
  const removed = readArray(payload.removed).map((bot): JsonRecord => ({ ...bot, kind: 'personal', unavailable: UNAVAILABLE, usable: false, mine: false }))
  return [...readArray(payload.bots), ...removed].flatMap(bot => {
    const look = lookOf(bot.look)
    if (typeof bot.id !== 'string' || typeof bot.name !== 'string' || look === null) return []
    return [{ id: bot.id, name: bot.name, description: typeof bot.description === 'string' ? bot.description : '', kind: String(bot.kind), look, unavailable: typeof bot.unavailable === 'string', usable: bot.usable === true, mine: bot.mine === true }]
  })
}

export function readGroups(payload: Record<string, unknown>): RosterGroup[] {
  return readArray(payload.groups).flatMap(group => {
    if (typeof group.id !== 'string' || typeof group.name !== 'string') return []
    const bots = readArray(group.botViews).flatMap((bot): GroupBot[] => {
      const look = lookOf(bot.look)
      return typeof bot.id === 'string' && typeof bot.name === 'string' && look !== null ? [{ id: bot.id, name: bot.name, look, awake: bot.awake === true }] : []
    })
    const people = Array.isArray(group.people) ? group.people.filter((id): id is string => typeof id === 'string') : []
    const names = Object.fromEntries(Object.entries((group.peopleNames ?? {}) as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    return [{ id: group.id, name: group.name, bots, people, names }]
  })
}

const groupChats = (items: readonly HistoryItem[]): ChatItem[] => items.filter((item): item is ChatItem => item.kind === 'chat' && item.group !== undefined).sort((a, b) => b.updatedAt - a.updatedAt)

function groupPreview(group: RosterGroup, latest: ChatItem | null, viewer: string | null, names: Readonly<Record<string, string>>, everyone: boolean, now: number): string {
  if (latest === null) return ''
  if (everyone) return `Group · ${shortTime(latest.updatedAt, now)}`
  if (latest.running && latest.waitingFor !== undefined) return `Waiting for ${latest.waitingFor}`
  const answering = latest.running ? latest.group?.answering ?? null : null
  if (answering !== null) return `${group.bots.find(bot => bot.id === answering)?.name ?? answering} is answering…`
  const last = latest.group?.last ?? null
  if (last === null) return latest.title
  const from = last.from === viewer ? 'You' : firstName(names[last.from ?? ''] ?? group.names[last.from ?? ''] ?? 'Someone')
  return `${from}: ${last.text}`
}

export function groupRows(items: readonly HistoryItem[], groups: readonly RosterGroup[], viewer: string | null, names: Readonly<Record<string, string>>, everyone: boolean, now = Date.now()): GroupRow[] {
  const chats = groupChats(items)
  const shown = groups.filter(group => everyone || viewer === null || group.people.includes(viewer))
  const rows = shown.map((group): GroupRow => {
    const latest = chats.find(chat => chat.group?.id === group.id) ?? null
    const busy = latest?.running === true && (latest.group?.answering ?? null) !== null
    const speaker = group.bots.find(bot => bot.id === (latest?.group?.answering ?? latest?.group?.spoke))
    const stacked = speaker === undefined ? group.bots.slice(0, 3) : [...group.bots.filter(bot => bot !== speaker).slice(0, 2), speaker]
    return {
      key: `group:${group.id}`, id: group.id, name: group.name, looks: stacked.map(bot => bot.look),
      state: busy ? 'thinking' : group.bots.every(bot => !bot.awake) ? 'sleep' : 'idle',
      latest, preview: groupPreview(group, latest, viewer, names, everyone, now), busy, needs: latest?.waiting === true,
    }
  })
  return [...rows.filter(row => row.latest !== null).sort((a, b) => b.latest!.updatedAt - a.latest!.updatedAt), ...rows.filter(row => row.latest === null)]
}

export function rosterRows(items: readonly HistoryItem[], bots: readonly RosterBot[], pinned: readonly string[] = []): BotRow[] {
  const chats = items.filter((item): item is ChatItem => item.kind === 'chat' && item.group === undefined).sort((a, b) => b.updatedAt - a.updatedAt)
  const newest = new Map<string, ChatItem>()
  for (const chat of chats) if (!newest.has(botOf(chat))) newest.set(botOf(chat), chat)
  const shownPins = pinned.filter(id => newest.has(id) || bots.some(entry => entry.id === id))
  const chatless = bots.filter(entry => entry.mine && entry.id !== SHIKIDAN_BOT_ID && entry.kind !== 'preset' && !entry.unavailable && !newest.has(entry.id) && !shownPins.includes(entry.id)).map(entry => entry.id)
  return [...shownPins, ...[...newest.keys()].filter(id => !shownPins.includes(id)), ...chatless].map(id => {
    const found = bots.find(entry => entry.id === id)
    const bot = found ?? REMOVED_BOT
    const latest = newest.get(id) ?? null
    const asked = latest?.running === true && latest.asking !== undefined ? latest.asking : null
    const asking = asked === null ? null : bots.find(entry => entry.id === asked)?.name ?? asked
    return {
      key: `bot:${id}`, id, name: bot.name, description: bot.description, look: bot.unavailable ? { ...bot.look, palette: 'paper' } : bot.look, general: bot.kind === 'general', unavailable: bot.unavailable,
      needs: latest !== null && (latest.waiting === true || chatSignal(latest.running, latest.agents).state === 'needs-you'), state: bot.unavailable ? 'sleep' : asking !== null ? 'talking' : latest?.running ? 'thinking' : 'idle', latest, pinned: shownPins.includes(id), known: found !== undefined, asking,
    }
  })
}

export function droppedPinned(order: readonly string[], pinnedCount: number, from: number, to: number): string[] | null {
  const moved = order[from]
  if (moved === undefined || from === to) return null
  if (pinnedCount === 0) return to === 0 ? [moved] : null
  const next = order.filter((_, index) => index !== from)
  next.splice(to, 0, moved)
  const wasPinned = from < pinnedCount
  if (to >= pinnedCount) return wasPinned ? next.slice(0, pinnedCount - 1) : null
  return next.slice(0, wasPinned ? pinnedCount : pinnedCount + 1)
}

export function terminalPinKey(item: PinnableTerminal): string {
  if (item.kind === 'claude-history') return `session:${item.id}`
  return item.sessionId ? `session:${item.sessionId}` : `terminal:${item.id}`
}

export function keepRowlessPins(stored: readonly string[], visible: ReadonlySet<string>, next: readonly string[]): string[] {
  const before = new Map<string, string[]>()
  let waiting: string[] = []
  for (const key of stored) {
    if (!visible.has(key)) waiting.push(key)
    else if (next.includes(key)) { before.set(key, waiting); waiting = [] }
  }
  return [...next.flatMap(key => [...before.get(key) ?? [], key]), ...waiting]
}

export function terminalOrder<T extends TerminalItem>(all: readonly T[], recent: readonly T[], pinned: readonly string[]): { pinned: T[]; rest: T[] } {
  const shown = pinned.flatMap(key => all.find(item => terminalPinKey(item) === key) ?? [])
  return { pinned: shown, rest: recent.filter(item => !shown.includes(item)) }
}

export const railRows = (rows: readonly BotRow[]): BotRow[] => rows.slice(0, MAX_MINIS)

export const presetBots = (bots: readonly RosterBot[]): RosterBot[] => bots.filter(bot => bot.kind === 'preset' && bot.usable)

export function shortTime(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return days < 7 ? `${days}d` : new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export function rosterStartsOpen(phone: boolean, url: URL, mobile = false): boolean {
  return !phone || (!mobile && !opensScreen(url))
}

const tag = <K extends keyof HTMLElementTagNameMap>(name: K, className: string, text?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(text === undefined ? {} : { textContent: text }) })

function spiritOf(look: BotLook, state: SpiritState, size: number): HTMLElement {
  const element = document.createElement('shiki-spirit')
  element.setAttribute('kind', look.kind)
  element.setAttribute('palette', look.palette)
  element.setAttribute('size', String(size))
  element.setAttribute('state', state)
  if (state === 'idle') element.setAttribute('calm', '1')
  return element
}

type RowParts = { key: string; kind: string; name: string; time?: string; pinned?: boolean; preview: string; tone?: 'busy' | 'live'; badge?: string; needs?: boolean; off?: boolean; palette?: string; tile: HTMLElement | string }

function rosterRow<E extends HTMLElement>(element: E, parts: RowParts): E {
  element.classList.add('sb-row', 'sb-roster')
  element.dataset.kind = parts.kind
  element.dataset.key = parts.key
  if (parts.palette) element.style.setProperty('--tone', `var(--tone-${parts.palette})`)
  if (parts.off) element.dataset.off = ''
  const tile = tag('span', 'sb-tile')
  if (typeof parts.tile === 'string') tile.innerHTML = parts.tile
  else tile.append(parts.tile)
  const top = tag('span', 'sb-l1')
  top.append(tag('strong', 'sb-t', parts.name))
  if (parts.pinned) top.insertAdjacentHTML('beforeend', `<span class="sb-pin" role="img" title="${PINNED}" aria-label="${PINNED}"><svg aria-hidden="true"><use href="#pin-icon"/></svg></span>`)
  if (parts.time !== undefined) top.append(tag('time', '', parts.time))
  const bottom = tag('span', 'sb-l2')
  if (parts.badge) {
    const badge = tag('span', 'sb-badge', parts.badge)
    if (parts.needs) badge.dataset.needs = ''
    bottom.append(badge)
  }
  if (parts.off) bottom.insertAdjacentHTML('beforeend', '<svg aria-hidden="true"><use href="#lock-icon"/></svg>')
  const preview = tag('span', 'sb-pv', parts.preview)
  if (parts.tone) preview.dataset.tone = parts.tone
  bottom.append(preview)
  const text = tag('span', 'sb-txt')
  text.append(top, bottom)
  element.append(tile, text)
  return element
}

const link = (href: string): HTMLAnchorElement => Object.assign(document.createElement('a'), { href })
const rowLink = (row: BotRow): HTMLAnchorElement => link(row.latest ? `?chat=${encodeURIComponent(row.latest.id)}` : '#')

export function botSubtitle(row: BotRow): Pick<RowParts, 'preview' | 'tone'> {
  const fallback = row.latest?.title ?? row.description
  if (row.unavailable) return { preview: UNAVAILABLE }
  if (row.asking !== null) return { preview: `Asking ${row.asking}…`, tone: 'live' }
  if (row.latest?.waiting === true) return { preview: fallback, tone: row.latest.running ? 'busy' : undefined }
  if (row.latest?.running === true) return { preview: 'Working…', tone: 'busy' }
  return { preview: row.latest?.reply ?? fallback }
}

export function botRowElement(row: BotRow, now: number): HTMLAnchorElement {
  const asking = row.unavailable ? null : row.asking
  const element = rosterRow(rowLink(row), {
    key: row.key, kind: 'bot', name: row.name, ...(row.latest ? { time: shortTime(row.latest.updatedAt, now) } : {}), pinned: row.pinned,
    ...botSubtitle(row),
    ...(row.unavailable ? {} : row.needs ? { badge: row.latest?.waiting === true ? 'Needs your OK' : 'Needs you', needs: true } : row.general ? { badge: 'General' } : {}), off: row.unavailable, palette: row.look.palette, tile: spiritOf(row.look, row.state, 34),
  })
  if (asking !== null) element.title = `Waiting for ${asking}’s answer`
  return element
}

function stackedSpirits(looks: readonly BotLook[], state: SpiritState): HTMLElement {
  const stack = tag('span', 'sb-stack')
  const slots = looks.length >= 3 ? ['sb-g1', 'sb-g2', 'sb-g3'] : ['sb-g1', 'sb-g3']
  looks.slice(0, slots.length).forEach((look, index) => {
    const last = index === slots.length - 1
    const element = document.createElement('shiki-spirit')
    for (const [name, value] of Object.entries({ kind: look.kind, palette: look.palette, size: slots[index] === 'sb-g2' ? '20' : '22', ...(last ? { state } : { calm: '1' }) })) element.setAttribute(name, value)
    const slot = tag('span', `sb-g ${slots[index]}`)
    slot.append(element)
    stack.append(slot)
  })
  return stack
}

export function groupRowElement(row: GroupRow, now: number): HTMLAnchorElement {
  const href = row.latest === null ? `?group=${encodeURIComponent(row.id)}` : `?chat=${encodeURIComponent(row.latest.id)}`
  return rosterRow(link(href), {
    key: row.key, kind: 'group', name: row.name, ...(row.latest ? { time: shortTime(row.latest.updatedAt, now) } : {}),
    preview: row.preview, ...(row.busy ? { tone: 'busy' as const } : {}), ...(row.needs ? { badge: 'Needs your OK', needs: true } : {}),
    palette: row.looks[0]?.palette ?? 'lilac', tile: stackedSpirits(row.looks, row.state),
  })
}

export function terminalRowElement(item: TerminalItem, href: string, now: number, pinned = false): HTMLAnchorElement {
  const live = item.kind === 'terminal' && item.live
  return rosterRow(link(href), {
    key: `${item.kind}:${item.id}`, kind: item.kind, name: item.title ?? PRIVATE_TERMINAL, time: shortTime(item.updatedAt, now), pinned,
    preview: `${terminalEngineName(item.kind === 'terminal' ? item.engine : 'claude')} · ${live ? 'live' : 'ended'}`, ...(live ? { tone: 'live' as const } : {}),
    tile: '<svg aria-hidden="true"><use href="#terminal-icon"/></svg>',
  })
}

export function privateTerminalRowElement(item: TerminalItem, now: number): HTMLDivElement {
  const row = tag('div', 'sb-row sb-person-row')
  row.dataset.private = 'true'
  row.dataset.key = `${item.kind}:${item.id}`
  const tile = tag('span', 'sb-person-tile')
  tile.innerHTML = '<svg aria-hidden="true"><use href="#terminal-icon"/></svg>'
  const text = tag('span', 'sb-person-text')
  text.append(tag('span', 'sb-person-row-name', PRIVATE_TERMINAL), tag('small', 'sb-person-row-preview', `Terminal · ${shortTime(item.updatedAt, now)}`))
  row.append(tile, text)
  if (item.kind === 'terminal' && item.live) {
    const stop = tag('button', 'text-button sb-person-stop', 'Stop')
    stop.type = 'button'
    stop.setAttribute('aria-label', `Stop ${PRIVATE_TERMINAL.toLowerCase()}`)
    stop.onclick = (event) => { event.preventDefault(); event.stopPropagation(); dispatchEvent(new CustomEvent('quiet:terminal-end', { detail: item.id })) }
    row.append(stop)
  }
  return row
}

export function presetRowElement(bot: RosterBot): HTMLDivElement {
  const element = rosterRow(document.createElement('div'), { key: `preset:${bot.id}`, kind: 'preset', name: bot.name, preview: bot.description, palette: bot.look.palette, tile: spiritOf(bot.look, 'idle', 34) })
  element.title = `${bot.name}\n${bot.description}`
  const chat = tag('button', 'sb-chat')
  chat.type = 'button'
  chat.dataset.bot = bot.id
  chat.innerHTML = '<svg aria-hidden="true"><use href="#mk-chat"/></svg>Chat'
  chat.setAttribute('aria-label', `Chat with ${bot.name}`)
  element.append(chat)
  return element
}

export function botMiniElement(row: BotRow): HTMLAnchorElement {
  const element = rowLink(row)
  element.className = 'sb-mini sb-bot-mini'
  element.dataset.kind = 'bot'
  element.dataset.key = row.key
  element.title = row.name
  element.setAttribute('aria-label', row.name)
  element.style.setProperty('--tone', `var(--tone-${row.look.palette})`)
  if (row.unavailable) element.dataset.off = ''
  const mini = spiritOf(row.look, row.state, 32)
  mini.setAttribute('calm', '1')
  element.append(mini)
  return element
}

export function sectionHead(label: string, count: number): HTMLElement {
  const head = tag('p', 'sb-day', label)
  head.append(tag('span', '', String(count)))
  return head
}
