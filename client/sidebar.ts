import { getJson, readArray } from './shared'
import { currentQueueItems, openQueueStream, QUEUE_KEY, queueGroup, queueRail } from './sidebar-queue'
import { blendColor, fold, glide, settleIn } from './morph'
import { historyDay, historyOpen, type HistoryItem } from './chat-view'
import { renameValue, sessionSlot, type Session } from './terminal-state'
import { confirmButton } from './confirm-button'
import { botMiniElement, botOf, botRowElement, presetBots, presetRowElement, railRows, readBots, rosterRows, sectionHead, shortTime, terminalRowElement, type BotRow, type RosterBot } from './roster'

type TerminalItem = Exclude<HistoryItem, { kind: 'chat' }>

const POLL_MS = 5000
const RECENT_DAYS = new Set(['Today', 'Yesterday'])
const SHORTCUT_SLOTS = 9
const HIDDEN_KEY = 'skd.sidebar.hidden'
const keyOf = (item: HistoryItem): string => `${item.kind}:${item.id}`
const isLiveTerminal = (item: HistoryItem): boolean => item.kind === 'terminal' && item.live

const isActive = (item: HistoryItem): boolean => isLiveTerminal(item) || (item.kind === 'chat' && item.running)

export function clearableItems(items: readonly HistoryItem[]): HistoryItem[] {
  return items.filter(item => !isActive(item))
}

export function recentTerminals(items: readonly HistoryItem[], now: number): TerminalItem[] {
  return items.filter((item): item is TerminalItem => item.kind !== 'chat' && (isActive(item) || RECENT_DAYS.has(historyDay(item.updatedAt, now))))
}

export function withLiveTerminals(items: HistoryItem[], sessions: Session[] | null, now: number): HistoryItem[] {
  if (!sessions) return items
  const known = new Map(items.flatMap(item => item.kind === 'terminal' ? [[item.id, item] as const] : []))
  const live = sessions.map((session): HistoryItem => ({ kind: 'terminal', id: session.id, title: session.title, updatedAt: known.get(session.id)?.updatedAt ?? now, cwd: session.cwd, engine: session.engine, sessionId: session.sessionId ?? known.get(session.id)?.sessionId ?? null, live: true }))
  const liveIds = new Set(sessions.map(session => session.id))
  const openSessions = new Set(sessions.flatMap(session => session.sessionId ? [session.sessionId] : []))
  const superseded = (item: HistoryItem): boolean => {
    if (item.kind === 'claude-history') return openSessions.has(item.id)
    if (item.kind !== 'terminal') return false
    return item.live || liveIds.has(item.id) || (item.sessionId !== null && openSessions.has(item.sessionId))
  }
  return [...items.filter(item => !superseded(item)), ...live].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function visibleItems<T extends HistoryItem>(items: readonly T[], hidden: Readonly<Record<string, number>>): T[] {
  return items.filter(item => { const at = hidden[keyOf(item)]; return at === undefined || item.updatedAt > at })
}

export function numberedKeys(items: readonly HistoryItem[]): string[] {
  return items.filter(item => historyOpen(item) !== null).slice(0, SHORTCUT_SLOTS).map(keyOf)
}

let openChatId: string | null = null
let screen: string | null = null
let signature = ''
let historyItems: HistoryItem[] = []
let liveTerminals: Session[] | null = null
let knownBots: RosterBot[] | null = null
let reconnecting = false
let historyLoaded = false
let numbered: HistoryItem[] = []
let hidden: Record<string, number> = readHidden()

type PluginLink = { id: string; name: string; icon?: string; queueSource?: true }
let pluginRows: PluginLink[] = []

async function loadPlugins(): Promise<void> {
  const feed = await getJson('/api/plugins')
  if (!feed.ok) return
  pluginRows = readArray(feed.data.plugins)
    .filter(plugin => plugin.enabled === true && typeof plugin.screen === 'string' && typeof plugin.id === 'string')
    .map(plugin => ({ id: String(plugin.id), name: typeof plugin.name === 'string' && plugin.name !== '' ? plugin.name : String(plugin.id), ...(typeof plugin.icon === 'string' ? { icon: plugin.icon } : {}), ...(plugin.queueSource === true ? { queueSource: true as const } : {}) }))
  signature = ''
  paint(historyItems)
}

function pluginIcon(plugin: PluginLink): string {
  return plugin.icon === undefined ? '<svg><use href="#auto-icon"/></svg>' : `<img src="/api/plugins/${encodeURIComponent(plugin.id)}/icon" alt="" width="16" height="16">`
}

function pluginRow(plugin: PluginLink, className: 'sb-row' | 'sb-mini'): HTMLElement {
  const element = document.createElement('a')
  element.className = className
  element.dataset.kind = 'plugin'
  element.dataset.key = `plugin:${plugin.id}`
  element.href = '#'
  element.onclick = (event) => { event.preventDefault(); dispatchEvent(new CustomEvent('quiet:show-plugin', { detail: plugin.id })) }
  const icon = document.createElement('span')
  icon.className = 'sb-ic'
  icon.innerHTML = pluginIcon(plugin)
  element.append(icon)
  if (className === 'sb-mini') {
    element.title = plugin.name
    return element
  }
  const text = document.createElement('span')
  text.className = 'sb-t'
  text.textContent = plugin.name
  element.append(text)
  const wrap = document.createElement('div')
  wrap.className = 'sb-item'
  wrap.append(element)
  return wrap
}

function readHidden(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}') as Record<string, number> } catch { return {} }
}

function hide(keys: readonly string[]): void {
  const at = Date.now()
  hidden = { ...readHidden(), ...Object.fromEntries(keys.map(key => [key, at])) }
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden)) } catch {}
  const repaint = (): void => { signature = ''; paint(historyItems) }
  const rows = keys.flatMap(key => document.querySelector<HTMLElement>(`#sidebar-list .sb-row[data-key="${CSS.escape(key)}"]`)?.closest<HTMLElement>('.sb-item') ?? [])
  if (rows.length === 0) { repaint(); return }
  let folding = rows.length
  for (const row of rows) fold(row, () => { folding -= 1; if (folding === 0) repaint() })
}

async function removeTerminal(id: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/terminals/${encodeURIComponent(id)}`, { method: 'DELETE' })
    return response.ok || response.status === 404
  } catch {
    return false
  }
}

async function clearGroup(items: readonly HistoryItem[]): Promise<void> {
  const targets = clearableItems(items)
  const removed = await Promise.all(targets.map(item => item.kind === 'terminal' ? removeTerminal(item.id) : Promise.resolve(true)))
  hide(targets.filter((_, index) => removed[index]).map(keyOf))
  const failed = removed.filter(ok => !ok).length
  if (failed > 0) dispatchEvent(new CustomEvent('quiet:toast', { detail: `${failed} terminal${failed === 1 ? '' : 's'} could not be removed. Try again.` }))
}

function terminalsHeader(items: readonly TerminalItem[]): HTMLElement {
  const header = sectionHead('Terminals', items.length)
  if (clearableItems(items).length === 0) return header
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'sb-clear', title: 'Remove every finished terminal' })
  button.setAttribute('aria-label', 'Clear finished terminals')
  button.innerHTML = '<svg aria-hidden="true"><use href="#close-icon"/></svg><span>Clear all</span>'
  header.append(button)
  confirmButton(button, 'Clear all', () => void clearGroup(items))
  return header
}
let renaming = false

export function currentChatId(): string | null {
  return openChatId && !document.getElementById('conversation')?.hidden ? openChatId : null
}

function selectedKey(): string | null {
  if (document.body.dataset.live === 'true') { const id = new URL(location.href).searchParams.get('terminal'); return id ? `terminal:${id}` : null }
  if (screen === 'queue' || screen === 'queue-review') return QUEUE_KEY
  const chat = historyItems.find(item => item.kind === 'chat' && item.id === currentChatId())
  return chat?.kind === 'chat' ? `bot:${botOf(chat)}` : null
}

function open(item: HistoryItem): void {
  const target = historyOpen(item)
  if (target === null) return
  if ('chat' in target) dispatchEvent(new CustomEvent('quiet:open-chat', { detail: target.chat }))
  else dispatchEvent(new CustomEvent('quiet:open-terminal', { detail: target.terminal }))
}

function startRename(item: HistoryItem, text: HTMLElement, onSettled?: () => void): void {
  if (renaming) return
  renaming = true
  const input = Object.assign(document.createElement('input'), { className: 'sb-rename', value: item.title, maxLength: 60 })
  input.setAttribute('aria-label', 'Terminal name')
  text.replaceWith(input)
  settleIn(input)
  let settled = false
  const finish = (save: boolean): void => {
    if (settled) return
    settled = true
    renaming = false
    const title = save ? renameValue(item.title, input.value) : null
    input.replaceWith(text)
    settleIn(text)
    if (title !== null) dispatchEvent(new CustomEvent('quiet:terminal-rename', { detail: { id: item.id, title } }))
    signature = ''
    paint(historyItems)
    onSettled?.()
  }
  input.onkeydown = (event) => {
    event.stopPropagation()
    if (event.key === 'Enter') { event.preventDefault(); finish(true) }
    else if (event.key === 'Escape') { event.preventDefault(); finish(false) }
  }
  input.onblur = () => finish(false)
  input.onclick = (event) => { event.stopPropagation(); event.preventDefault() }
  input.focus()
  input.select()
}

function liveTerminalActions(item: HistoryItem, element: HTMLElement, text: HTMLElement | null): void {
  element.draggable = true
  element.ondragstart = (event) => { event.dataTransfer?.setData('text/x-skd-terminal', item.id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move' }
  if (text) text.ondblclick = (event) => { event.preventDefault(); event.stopPropagation(); startRename(item, text) }
}

async function patchChat(id: string, body: Record<string, unknown>, onDone?: () => void): Promise<void> {
  const response = await fetch(`/api/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string }
    dispatchEvent(new CustomEvent('quiet:toast', { detail: payload.error ?? 'That change did not go through' }))
    return
  }
  onDone?.()
  void poll()
}

export const renameChat = (id: string, title: string): Promise<void> => patchChat(id, { label: title, titleLocked: true })
export const deleteChat = (id: string): Promise<void> => patchChat(id, { deleted: true }, () => { if (currentChatId() === id) dispatchEvent(new Event('quiet:new-chat')) })

function sessionRow(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#sidebar-list .sb-row[data-key="${CSS.escape(key)}"]`)
}

function renameInOpenDrawer(item: HistoryItem): boolean {
  if (sessionRow(keyOf(item)) === null) return false
  dispatchEvent(new CustomEvent('quiet:sidebar-open', { detail: true }))
  const closeDrawer = (): void => { dispatchEvent(new CustomEvent('quiet:sidebar-open', { detail: false })) }
  const text = sessionRow(keyOf(item))?.querySelector<HTMLElement>('.sb-t')
  if (!text) { closeDrawer(); return false }
  text.scrollIntoView?.({ block: 'nearest' })
  startRename(item, text, closeDrawer)
  return true
}

export function renameCurrentSession(): boolean {
  const key = selectedKey()
  const item = key === null ? null : withLiveTerminals(historyItems, liveTerminals, Date.now()).find(entry => keyOf(entry) === key) ?? null
  return item !== null && renameInOpenDrawer(item)
}

function removeButton(item: HistoryItem, wrap: HTMLElement): void {
  const live = isLiveTerminal(item)
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'sb-morph', title: live ? 'End and remove this terminal' : 'Remove from sidebar' })
  button.setAttribute('aria-label', `Remove ${item.title}`)
  button.innerHTML = '<svg aria-hidden="true"><use href="#close-icon"/></svg><span>Remove</span>'
  wrap.append(button)
  confirmButton(button, 'Remove', () => {
    if (item.kind === 'terminal') dispatchEvent(new CustomEvent('quiet:terminal-end', { detail: item.id }))
    else hide([keyOf(item)])
  })
}

function terminalRow(item: TerminalItem, now: number): HTMLElement {
  const element = terminalRowElement(item, isLiveTerminal(item) ? `?terminal=${encodeURIComponent(item.id)}#terminal` : '#', now)
  element.onclick = (event) => { event.preventDefault(); open(item) }
  const wrap = document.createElement('div')
  wrap.className = 'sb-item'
  wrap.append(element)
  if (isLiveTerminal(item)) liveTerminalActions(item, element, element.querySelector<HTMLElement>('.sb-t'))
  removeButton(item, wrap)
  return wrap
}

function opensLatest<T extends HTMLAnchorElement>(element: T, row: BotRow): T {
  element.onclick = (event) => { event.preventDefault(); open(row.latest) }
  return element
}

function dotElements(): Array<[string, HTMLElement]> {
  return [...document.querySelectorAll<HTMLElement>('#sidebar-mini .sb-dot')].map((dot): [string, HTMLElement] => [`rail:${(dot.parentElement as HTMLElement).dataset.key}`, dot])
}

function dotColors(): Map<string, string> {
  return new Map(dotElements().map(([key, dot]) => [key, getComputedStyle(dot).backgroundColor]))
}

let lastSelected: HTMLElement | null = null

function markSelected(): void {
  const key = selectedKey()
  const list = document.getElementById('sidebar-list')
  const from = list?.querySelector<HTMLElement>('.sb-row.sel') ?? (lastSelected?.isConnected ? lastSelected : null)
  document.querySelectorAll<HTMLElement>('#sidebar .sb-row, #sidebar .sb-mini').forEach(element => {
    const selected = element.dataset.key === key
    element.classList.toggle('sel', selected)
    if (selected) element.setAttribute('aria-current', 'page'); else element.removeAttribute('aria-current')
  })
  const to = list?.querySelector<HTMLElement>('.sb-row.sel') ?? null
  if (list && from && to && from !== to) glide(list, from, to, 'sb-glide')
  if (to) lastSelected = to
}

function paint(items: HistoryItem[]): void {
  historyItems = items
  if (renaming) return
  const now = Date.now()
  const bots = knownBots === null ? [] : rosterRows(items, knownBots)
  const presets = historyLoaded && bots.length === 0 && knownBots !== null ? presetBots(knownBots) : []
  const minis = railRows(bots)
  const terminals = recentTerminals(visibleItems(withLiveTerminals(items, liveTerminals, now), hidden), now)
  const collapsed = document.getElementById('sb-shell')?.classList.contains('collapsed') === true
  const order = collapsed ? minis.map(row => row.latest) : [...bots.map(row => row.latest), ...terminals]
  const keys = numberedKeys(order)
  numbered = keys.flatMap(key => order.filter(item => keyOf(item) === key))
  const next = JSON.stringify([pluginRows.map(plugin => [plugin.id, plugin.name, plugin.icon ?? null, plugin.queueSource === true]), currentQueueItems().map(item => [item.source, item.id, item.title, item.state]), bots.map(row => [row.key, row.name, row.look, row.general, row.unavailable, row.needs, row.state, row.latest.id, row.latest.title]), terminals.map(item => [item.kind, item.id, item.title, isLiveTerminal(item)]), clearableItems(terminals).length, keys, presets.map(bot => [bot.id, bot.name, bot.look, bot.description]), reconnecting])
  const list = document.getElementById('sidebar-list')!
  if (next === signature) { patchTimes(list, new Map([...bots.map(row => [row.key, shortTime(row.latest.updatedAt, now)] as const), ...terminals.map(item => [`${item.kind}:${item.id}`, shortTime(item.updatedAt, now)] as const)])); return }
  signature = next
  const dots = dotColors()
  list.replaceChildren(
    ...(pluginRows.length > 0 ? [Object.assign(document.createElement('p'), { className: 'sb-day', textContent: 'Plugins' })] : []),
    ...pluginRows.flatMap(plugin => [pluginRow(plugin, 'sb-row'), ...queueGroup(currentQueueItems().filter(item => item.source === plugin.id), plugin.queueSource === true, plugin.id)]),
    sectionHead('Bots', bots.length + presets.length),
    ...(reconnecting ? [Object.assign(document.createElement('p'), { className: 'sb-reconnecting', textContent: 'Reconnecting…' })] : []),
    ...bots.map(row => opensLatest(botRowElement(row, now), row)),
    ...presets.map(bot => startsChat(presetRowElement(bot), bot.id)),
    sectionHead('Groups', 0),
    ...(terminals.length > 0 ? [terminalsHeader(terminals), ...terminals.map(item => terminalRow(item, now))] : []),
  )
  const sourced = currentQueueItems().filter(item => pluginRows.some(plugin => plugin.id === item.source))
  document.getElementById('sidebar-mini')!.replaceChildren(...pluginRows.map(plugin => pluginRow(plugin, 'sb-mini')), ...queueRail(sourced, pluginRows.some(plugin => plugin.queueSource === true)), ...minis.map(row => opensLatest(botMiniElement(row), row)))
  for (const [key, dot] of dotElements()) blendColor(dot, dots.get(key))
  markSelected()
}

function patchTimes(list: HTMLElement, labels: ReadonlyMap<string, string>): void {
  for (const time of list.querySelectorAll<HTMLElement>('.sb-roster[data-key] time')) {
    const label = labels.get(time.closest<HTMLElement>('[data-key]')!.dataset.key!)
    if (label !== undefined && time.textContent !== label) time.textContent = label
  }
}

function startsChat(element: HTMLElement, botId: string): HTMLElement {
  element.querySelector<HTMLButtonElement>('.sb-chat')!.onclick = () => {
    document.getElementById('new-chat')!.click()
    dispatchEvent(new CustomEvent('quiet:pick-bot', { detail: { botId } }))
  }
  return element
}

let timer = 0
async function poll(): Promise<void> {
  clearTimeout(timer)
  if (document.visibilityState === 'visible') {
    const [feed, botFeed] = await Promise.all([getJson('/api/history'), getJson('/api/bots')])
    knownBots = (botFeed.ok ? readBots(botFeed.data) : null) ?? knownBots
    reconnecting = !feed.ok || !botFeed.ok
    historyLoaded ||= feed.ok
    paint(feed.ok ? readArray(feed.data.items) as unknown as HistoryItem[] : historyItems)
  }
  timer = window.setTimeout(() => void poll(), POLL_MS)
}

if (typeof document !== 'undefined') {
  addEventListener('quiet:chat-open', (event) => { openChatId = (event as CustomEvent<string>).detail; markSelected(); void poll() })
  addEventListener('quiet:terminals', (event) => { liveTerminals = (event as CustomEvent<Session[]>).detail; paint(historyItems); markSelected() })
  addEventListener('quiet:new-chat', () => { openChatId = null; markSelected() })
  addEventListener('quiet:sidebar-toggle', () => paint(historyItems))
  addEventListener('quiet:terminal-ended', (event) => hide([`terminal:${(event as CustomEvent<string>).detail}`]))
  addEventListener('storage', (event) => { if ((event as StorageEvent).key === HIDDEN_KEY) { hidden = readHidden(); signature = ''; paint(historyItems) } })
  addEventListener('quiet:screen', (event) => { screen = String((event as CustomEvent<string>).detail); markSelected() })
  addEventListener('quiet:activity-scope', markSelected)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void poll() })
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return
    const item = numbered[sessionSlot(event) ?? -1]
    if (!item) return
    event.preventDefault()
    open(item)
  })
  void poll()
  void loadPlugins()
  openQueueStream(() => paint(historyItems))
  addEventListener('quiet:plugins-changed', () => void loadPlugins())
}
