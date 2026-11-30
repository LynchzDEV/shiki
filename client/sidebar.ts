import Sortable from 'sortablejs'
import { getJson, isPhone, readArray } from './shared'
import { currentQueueItems, openQueueStream, QUEUE_KEY, queueGroup, queueRail } from './sidebar-queue'
import { blendColor, fold, glide, settleIn, still } from './morph'
import { historyDay, historyOpen, type HistoryItem } from './chat-view'
import { renameValue, sessionSlot, type Session } from './terminal-state'
import { confirmButton } from './confirm-button'
import { botMiniElement, botOf, botRowElement, droppedPinned, groupRowElement, groupRows, keepRowlessPins, presetBots, presetRowElement, railRows, readBots, readGroups, rosterRows, sectionHead, shortTime, terminalOrder, terminalPinKey, terminalRowElement, type BotRow, type GroupRow, type RosterBot, type RosterGroup, type TerminalItem } from './roster'
import { botCaption, chatPaneId, groupCaption, type PaneDrag, type PaneHeader } from './chat-split'
import { isAdmin, isPane } from './viewer'
import { knowOwners, me, people, seesEveryone, type Me, type Person } from './people'
import { everyoneElements, everyoneGroups, groupSignature, isMine, openGroups, ownerOfItem, readScope, saveGroupOpen, saveScope, type Scope } from './roster-everyone'

type PinField = 'pinned' | 'terminals'
type DragBox = PinField | 'groups'
type PaneSource = { id: string; header?: PaneHeader }
type PinRow = { key: string; pin: string; name: string; pinned: boolean; liveId?: string; unknown?: true }

const POLL_MS = 5000
const RECENT_DAYS = new Set(['Today', 'Yesterday'])
const SHORTCUT_SLOTS = 9
const HIDDEN_KEY = 'skd.sidebar.hidden'
const LONG_PRESS_MS = 400
const DROP_CLICK_MS = 500
const SAVE_FAILED = 'That change did not go through'
const keyOf = (item: HistoryItem): string => `${item.kind}:${item.id}`
const isLiveTerminal = (item: HistoryItem): boolean => item.kind === 'terminal' && item.live

const isActive = (item: HistoryItem): boolean => isLiveTerminal(item) || (item.kind === 'chat' && item.running)

export function clearableItems<T extends HistoryItem>(items: readonly T[]): T[] {
  return items.filter(item => !isActive(item))
}

export function recentTerminals(items: readonly HistoryItem[], now: number): TerminalItem[] {
  return items.filter((item): item is TerminalItem => item.kind !== 'chat' && (isActive(item) || RECENT_DAYS.has(historyDay(item.updatedAt, now))))
}

export function withLiveTerminals(items: HistoryItem[], sessions: Session[] | null, now: number): HistoryItem[] {
  if (!sessions) return items
  const known = new Map(items.flatMap(item => item.kind === 'terminal' ? [[item.id, item] as const] : []))
  const ownerOf = (session: Session): string | undefined => { const owner = (session as { owner?: unknown }).owner ?? known.get(session.id)?.owner; return typeof owner === 'string' ? owner : undefined }
  const live = sessions.map((session): HistoryItem => { const owner = ownerOf(session); return { kind: 'terminal', id: session.id, title: session.title, updatedAt: known.get(session.id)?.updatedAt ?? now, cwd: session.cwd, engine: session.engine, sessionId: session.sessionId ?? known.get(session.id)?.sessionId ?? null, live: true, ...(owner === undefined ? {} : { owner }) } })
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
let knownGroups: RosterGroup[] | null = null
let openGroupId: string | null = null
let reconnecting = false
let historyLoaded = false
let numbered: Array<() => void> = []
const pins: Record<PinField, string[]> = { pinned: [], terminals: [] }
const shownPins: Record<PinField, PinRow[]> = { pinned: [], terminals: [] }
const sortableBoxes: Partial<Record<DragBox, HTMLElement>> = {}
const paneSources = new Map<string, PaneSource>()
let pinVersion = 0
let pinSaves = 0
let menuKey: string | null = null
let dragging = false
let dragStarted = false
let pressed = false
let chosenByTouch = false
let swallowClickUntil = 0
let draggedPane: { source: PaneSource; box: HTMLElement } | null = null
let dragPoint = { x: 0, y: 0 }
let hidden: Record<string, number> = readHidden()
let viewer: Me = { teamMode: false, role: 'admin', userId: null }
let names: ReadonlyMap<string, Person> = new Map()
let scope: Scope = 'mine'
const expanded = new Set<string>()
const rankedOpen = new Map<string, boolean>()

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

async function clearGroup(targets: readonly HistoryItem[]): Promise<void> {
  const removed = await Promise.all(targets.map(item => item.kind === 'terminal' ? removeTerminal(item.id) : Promise.resolve(true)))
  hide(targets.filter((_, index) => removed[index]).map(keyOf))
  const failed = removed.filter(ok => !ok).length
  if (failed > 0) dispatchEvent(new CustomEvent('quiet:toast', { detail: `${failed} terminal${failed === 1 ? '' : 's'} could not be removed. Try again.` }))
}

function terminalsHeader(items: readonly TerminalItem[], clearable: readonly TerminalItem[]): HTMLElement {
  const header = sectionHead('Terminals', items.length)
  if (clearable.length === 0) return header
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'sb-clear', title: 'Remove every finished terminal' })
  button.setAttribute('aria-label', 'Clear finished terminals')
  button.innerHTML = '<svg aria-hidden="true"><use href="#close-icon"/></svg><span>Clear all</span>'
  header.append(button)
  confirmButton(button, 'Clear all', () => void clearGroup(clearable))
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
  if (chat?.kind !== 'chat') return openGroupId === null || showingEveryone() ? null : `group:${openGroupId}`
  if (chat.group !== undefined) return showingEveryone() ? `${ownerOfItem(chat) ?? ''}/group:${chat.group.id}` : `group:${chat.group.id}`
  if (showingEveryone()) return `${ownerOfItem(chat) ?? ''}/bot:${botOf(chat)}`
  return seesEveryone(viewer) && !isMine(chat, viewer) ? null : `bot:${botOf(chat)}`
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

function renameOnDoubleClick(item: HistoryItem, text: HTMLElement | null): void {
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

function removeButton(item: TerminalItem, wrap: HTMLElement, pinned: boolean): void {
  const live = isLiveTerminal(item)
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'sb-morph', title: live ? 'End and remove this terminal' : 'Remove from sidebar' })
  button.setAttribute('aria-label', `Remove ${item.title}`)
  button.innerHTML = '<svg aria-hidden="true"><use href="#close-icon"/></svg><span>Remove</span>'
  wrap.append(button)
  confirmButton(button, 'Remove', () => {
    if (item.kind === 'terminal') {
      dispatchEvent(new CustomEvent('quiet:terminal-end', { detail: item.id }))
      return
    }
    if (pinned) unpinTerminal(terminalPinKey(item))
    hide([keyOf(item)])
  })
}

function moreButton(key: string, name: string): HTMLButtonElement {
  const more = Object.assign(document.createElement('button'), { type: 'button', className: 'sb-menu', title: 'More' })
  more.setAttribute('aria-label', `More for ${name}`)
  more.setAttribute('aria-haspopup', 'menu')
  more.setAttribute('aria-expanded', 'false')
  more.innerHTML = '<svg aria-hidden="true"><use href="#more-icon"/></svg>'
  more.onclick = () => { if (menuKey === key) closeMenu(true); else openMenu(key) }
  return more
}

function terminalRow(item: TerminalItem, now: number, pinned: boolean): HTMLElement {
  const element = terminalRowElement(item, isLiveTerminal(item) ? `?terminal=${encodeURIComponent(item.id)}#terminal` : '#', now, pinned)
  element.onclick = (event) => { event.preventDefault(); open(item) }
  const wrap = document.createElement('div')
  wrap.className = 'sb-item'
  wrap.append(element, moreButton(keyOf(item), item.title))
  if (isLiveTerminal(item)) renameOnDoubleClick(item, element.querySelector<HTMLElement>('.sb-t'))
  removeButton(item, wrap, pinned)
  return wrap
}

export function startChat(botId: string): void {
  document.getElementById('new-chat')!.click()
  dispatchEvent(new CustomEvent('quiet:pick-bot', { detail: { botId } }))
}

function openRow(row: BotRow): void {
  if (row.latest) open(row.latest)
  else startChat(row.id)
}

function opensRow<T extends HTMLAnchorElement>(element: T, row: BotRow): T {
  element.onclick = (event) => { event.preventDefault(); openRow(row) }
  return element
}

function groupItem(row: GroupRow, now: number): HTMLElement {
  const element = groupRowElement(row, now)
  element.onclick = (event) => {
    event.preventDefault()
    if (row.latest) open(row.latest)
    else dispatchEvent(new CustomEvent('quiet:open-group', { detail: row.id }))
  }
  return element
}

function groupBox(rows: readonly GroupRow[], now: number): HTMLElement {
  const box = sortableBox('groups')
  box.replaceChildren(...rows.map(row => wrapItem(groupItem(row, now))))
  return box
}

const wrapItem = (row: HTMLElement): HTMLElement => { const wrap = Object.assign(document.createElement('div'), { className: 'sb-item' }); wrap.append(row); return wrap }

function botItem(row: BotRow, now: number): HTMLElement {
  const wrap = Object.assign(document.createElement('div'), { className: 'sb-item' })
  wrap.append(opensRow(botRowElement(row, now), row), ...(row.known ? [moreButton(row.key, row.name)] : []))
  return wrap
}

const pinnedKeys = (field: PinField): string[] => shownPins[field].filter(row => row.pinned).map(row => row.pin)
const withRowlessPins = (field: PinField, next: string[]): string[] => field === 'terminals' ? keepRowlessPins(pins.terminals, new Set(shownPins.terminals.map(row => row.pin)), next) : next
const unpinTerminal = (key: string): void => void savePins('terminals', pins.terminals.filter(pinned => pinned !== key))
const pinFieldOf = (key: string): PinField | undefined => (['pinned', 'terminals'] as const).find(field => shownPins[field].some(row => row.key === key))
const swapped = (ids: readonly string[], at: number, to: number): string[] => ids.map((id, index) => index === at ? ids[to]! : index === to ? ids[at]! : id)

function menuRow(label: string, iconId: string, action: () => void): HTMLButtonElement {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'row' })
  button.setAttribute('role', 'menuitem')
  button.innerHTML = `<svg aria-hidden="true"><use href="#${iconId}"/></svg>`
  button.append(Object.assign(document.createElement('span'), { textContent: label }))
  button.onclick = () => { closeMenu(false); action() }
  return button
}

function openMenu(key: string): void {
  if (menuKey === key) return
  closeMenu(false)
  const field = pinFieldOf(key)
  const row = field && shownPins[field].find(entry => entry.key === key)
  const wrap = sessionRow(key)?.closest<HTMLElement>('.sb-item')
  if (!field || !row || !wrap || row.unknown) return
  menuKey = key
  wrap.classList.add('menu-open')
  wrap.querySelector('.sb-menu')?.setAttribute('aria-expanded', 'true')
  const ids = pinnedKeys(field)
  const at = ids.indexOf(row.pin)
  const save = (next: string[]) => () => void savePins(field, withRowlessPins(field, next), key)
  const menu = document.createElement('div')
  menu.className = 'popover row-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', row.name)
  menu.append(
    at < 0 ? menuRow('Pin to top', 'pin-icon', save([row.pin, ...ids])) : menuRow('Unpin', 'pin-icon', save(ids.filter(id => id !== row.pin))),
    ...(at > 0 ? [menuRow('Move up', 'up-icon', save(swapped(ids, at, at - 1)))] : []),
    ...(at >= 0 && at < ids.length - 1 ? [menuRow('Move down', 'down-icon', save(swapped(ids, at, at + 1)))] : []),
  )
  wrap.append(menu)
  menu.querySelector<HTMLButtonElement>('.row')?.focus()
  menu.scrollIntoView({ block: 'nearest' })
}

function closeMenu(refocus: boolean): void {
  const key = menuKey
  if (key === null) return
  menuKey = null
  const wrap = sessionRow(key)?.closest<HTMLElement>('.sb-item')
  wrap?.querySelector('.row-menu')?.remove()
  wrap?.classList.remove('menu-open')
  wrap?.querySelector('.sb-menu')?.setAttribute('aria-expanded', 'false')
  if (refocus) sessionRow(key)?.focus()
  paint(historyItems)
}

async function putPins(field: PinField, next: readonly string[]): Promise<string | null> {
  try {
    const response = await fetch('/api/roster', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [field]: next }) })
    if (response.ok) return null
    const payload = await response.json().catch(() => ({})) as { error?: string }
    return payload.error ?? SAVE_FAILED
  } catch {
    return SAVE_FAILED
  }
}

function showPins(field: PinField, next: string[], focusKey?: string): void {
  const following = focusKey === undefined ? null : sessionRow(focusKey)?.closest('.sb-item')?.nextElementSibling?.querySelector<HTMLElement>('.sb-row') ?? null
  pins[field] = next
  pinVersion += 1
  signature = ''
  paint(historyItems)
  if (focusKey === undefined) return
  const head = sortableBoxes[field]?.isConnected ? sortableBoxes[field].previousElementSibling as HTMLElement | null : null
  head?.setAttribute('tabindex', '-1')
  ;(sessionRow(focusKey) ?? (following?.dataset.key === undefined ? null : sessionRow(following.dataset.key)) ?? head)?.focus()
}

async function savePins(field: PinField, next: string[], focusKey?: string): Promise<void> {
  const before = pins[field]
  showPins(field, next, focusKey)
  pinSaves += 1
  const failure = await putPins(field, next)
  pinSaves -= 1
  pinVersion += 1
  if (failure === null) return
  if (pins[field] === next) showPins(field, before)
  dispatchEvent(new CustomEvent('quiet:toast', { detail: failure }))
}

function repaint(): void {
  signature = ''
  paint(historyItems)
}

function dropRow(field: PinField, from: number | undefined, to: number | undefined): void {
  const next = from === undefined || to === undefined ? null : droppedPinned(shownPins[field].map(row => row.pin), pinnedKeys(field).length, from, to)
  if (next !== null) void savePins(field, withRowlessPins(field, next))
  else repaint()
}

const rowKeyAt = (target: EventTarget | null): string | null => target instanceof Element ? target.closest<HTMLElement>('.sb-bots .sb-row, .sb-terms .sb-row, .sb-groups .sb-row')?.dataset.key ?? null : null
const isTouch = (event: Event | undefined): boolean => event?.type.startsWith('touch') === true || (event as PointerEvent | undefined)?.pointerType === 'touch'
const pointerAt = (event: Event | undefined): { x: number; y: number } => {
  const point = event !== undefined && 'touches' in event ? (event as TouchEvent).touches[0] : event as MouseEvent | undefined
  return { x: point?.clientX ?? 0, y: point?.clientY ?? 0 }
}

const handToStage = (drop: boolean): boolean => draggedPane !== null && !dispatchEvent(new CustomEvent<PaneDrag>('quiet:pane-drag', { cancelable: true, detail: { ...draggedPane.source, ...dragPoint, drop } }))

function followPaneDrag(event: Event): void {
  dragPoint = pointerAt(event)
  draggedPane?.box.classList.toggle('sb-on-stage', handToStage(false))
}

function startPaneDrag(box: HTMLElement, item: HTMLElement | undefined, start?: Event): void {
  const key = rowKeyAt(item?.querySelector('.sb-row') ?? null)
  const source = key === null ? undefined : paneSources.get(key)
  if (source === undefined) return
  draggedPane = { source, box }
  dragPoint = pointerAt(start)
  for (const type of ['pointermove', 'touchmove']) addEventListener(type, followPaneDrag, true)
}

function endPaneDrag(): boolean {
  if (draggedPane === null) return false
  for (const type of ['pointermove', 'touchmove']) removeEventListener(type, followPaneDrag, true)
  draggedPane.box.classList.remove('sb-on-stage')
  const handed = handToStage(true)
  draggedPane = null
  return handed
}

function clearSortableClick(): void {
  const click = new Event('click', { bubbles: true })
  const stop = (event: Event): void => { if (event === click) event.stopImmediatePropagation() }
  document.addEventListener('click', stop, true)
  document.documentElement.dispatchEvent(click)
  document.removeEventListener('click', stop, true)
}

function release(): void {
  if (!pressed) return
  pressed = false
  setTimeout(() => paint(historyItems))
}

const BOX_CLASSES: Record<DragBox, string> = { pinned: 'sb-bots', terminals: 'sb-terms', groups: 'sb-groups' }

function sortableBox(field: DragBox): HTMLElement {
  const made = sortableBoxes[field]
  if (made) return made
  const box = Object.assign(document.createElement('div'), { className: BOX_CLASSES[field] })
  Sortable.create(box, {
    draggable: '.sb-item', filter: '.sb-menu, .row-menu, .sb-morph, .sb-rename', preventOnFilter: false,
    forceFallback: true, fallbackTolerance: 4, delay: LONG_PRESS_MS, delayOnTouchOnly: true, touchStartThreshold: 6,
    fallbackOnBody: true, sort: field !== 'groups',
    animation: still() ? 0 : 150,
    ghostClass: 'sb-drop', chosenClass: 'sb-chosen', fallbackClass: 'sb-dragging',
    onChoose: (event: Sortable.SortableEvent & { originalEvent?: Event }) => {
      dragging = true
      dragStarted = false
      chosenByTouch = isTouch(event.originalEvent)
      event.item.style.setProperty('--grab-y', `${pointerAt(event.originalEvent).y - event.item.getBoundingClientRect().top}px`)
    },
    onStart: (event: Sortable.SortableEvent & { originalEvent?: Event }) => {
      dragStarted = true
      closeMenu(false)
      startPaneDrag(box, event.item, event.originalEvent)
    },
    onUnchoose: (event) => {
      // Sortable eats the next click after a fallback drag that moved nothing; hand it this one
      clearSortableClick()
      if (dragStarted) return
      dragging = false
      const key = rowKeyAt(event.item?.querySelector('.sb-row') ?? null)
      if (chosenByTouch && key !== null) { swallowClickUntil = performance.now() + DROP_CLICK_MS; openMenu(key) }
      setTimeout(() => paint(historyItems))
    },
    onEnd: (event) => {
      dragging = false
      dragStarted = false
      swallowClickUntil = performance.now() + DROP_CLICK_MS
      if (endPaneDrag() || field === 'groups') repaint()
      else dropRow(field, event.oldDraggableIndex, event.newDraggableIndex)
    },
  })
  box.addEventListener('pointerdown', () => { pressed = true }, true)
  sortableBoxes[field] = box
  if (field === 'groups') return box
  box.addEventListener('contextmenu', (event) => {
    const key = rowKeyAt(event.target)
    if (key === null) return
    event.preventDefault()
    openMenu(key)
  })
  box.addEventListener('keydown', (event) => {
    const key = rowKeyAt(event.target)
    if (key === null || !((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')) return
    event.preventDefault()
    openMenu(key)
  })
  return box
}

function guardDragClicks(): void {
  addEventListener('pointerdown', () => { swallowClickUntil = 0 }, true)
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, release, true)
  addEventListener('click', (event) => {
    if (performance.now() >= swallowClickUntil) return
    swallowClickUntil = 0
    event.preventDefault()
    event.stopPropagation()
  }, true)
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

const showingEveryone = (): boolean => seesEveryone(viewer) && scope === 'everyone'

function setScope(next: Scope): void {
  scope = next
  saveScope(viewer, next)
  repaint()
}

function paintScope(count: number): void {
  const control = document.getElementById('sb-scope')
  if (control === null) return
  control.hidden = !seesEveryone(viewer)
  for (const button of control.querySelectorAll<HTMLButtonElement>('[data-scope]')) button.setAttribute('aria-pressed', String(button.dataset.scope === scope))
  control.querySelector('[data-scope="everyone"] span')!.textContent = String(count)
}

const groupActions = {
  toggle: (id: string, open: boolean) => { saveGroupOpen(viewer, id, open); repaint() },
  expand: (id: string) => { expanded.add(id); repaint() },
  open,
}

function paint(items: HistoryItem[]): void {
  historyItems = items
  if (renaming || menuKey !== null || dragging || pressed) return
  const now = Date.now()
  const everyoneOn = seesEveryone(viewer)
  const own = everyoneOn ? items.filter(item => isMine(item, viewer)) : items
  const bots = knownBots === null ? [] : rosterRows(own, knownBots, pins.pinned)
  const presets = historyLoaded && bots.length === 0 && knownBots !== null ? presetBots(knownBots) : []
  const minis = railRows(bots)
  const everyTerminal = withLiveTerminals(items, liveTerminals, now).filter((item): item is TerminalItem => item.kind !== 'chat')
  const allTerminals = everyoneOn ? everyTerminal.filter(item => isMine(item, viewer)) : everyTerminal
  const groups = everyoneOn && knownBots !== null ? everyoneGroups(items, recentTerminals(everyTerminal, now), knownBots, names, viewer, now, knownGroups ?? []) : []
  const teams = knownGroups === null ? [] : groupRows(items, knownGroups, viewer.userId, personNames(), false, now)
  const openChat = items.find(item => item.kind === 'chat' && item.id === openChatId)
  const openIds = openGroups(groups, rankedOpen, viewer, openChat === undefined ? null : ownerOfItem(openChat) ?? null, isPhone())
  const order = terminalOrder(allTerminals, recentTerminals(visibleItems(allTerminals, hidden), now), pins.terminals)
  const terminals = [...order.pinned, ...order.rest]
  const clearable = clearableItems(order.rest)
  const collapsed = document.getElementById('sb-shell')?.classList.contains('collapsed') === true
  const openable = new Set(numberedKeys(collapsed ? [] : terminals))
  const slots: Array<[string, () => void]> = [...(collapsed ? minis : bots).map((row): [string, () => void] => [row.key, () => openRow(row)]), ...terminals.filter(item => openable.has(keyOf(item))).map((item): [string, () => void] => [keyOf(item), () => open(item)])].slice(0, SHORTCUT_SLOTS)
  const keys = slots.map(([key]) => key)
  numbered = slots.map(([, run]) => run)
  shownPins.pinned = bots.map(row => ({ key: row.key, pin: row.id, name: row.name, pinned: row.pinned, ...(row.known ? {} : { unknown: true as const }) }))
  shownPins.terminals = terminals.map(item => ({ key: keyOf(item), pin: terminalPinKey(item), name: item.title, pinned: order.pinned.includes(item), ...(isLiveTerminal(item) ? { liveId: item.id } : {}) }))
  paneSources.clear()
  for (const row of bots) if (row.latest) paneSources.set(row.key, { id: chatPaneId(row.latest.id), header: { title: row.name, caption: botCaption(knownBots?.find(bot => bot.id === row.id)?.kind), face: row.look } })
  for (const row of teams) if (row.latest) paneSources.set(row.key, { id: chatPaneId(row.latest.id), header: { title: row.name, caption: groupCaption(row.looks.length), ...(row.looks[0] ? { face: row.looks[0] } : {}) } })
  for (const row of shownPins.terminals) if (row.liveId !== undefined) paneSources.set(row.key, { id: row.liveId })
  const next = JSON.stringify([pluginRows.map(plugin => [plugin.id, plugin.name, plugin.icon ?? null, plugin.queueSource === true]), currentQueueItems().map(item => [item.source, item.id, item.title, item.state]), bots.map(row => [row.key, row.name, row.look, row.general, row.unavailable, row.needs, row.state, row.latest?.id ?? null, row.latest?.title ?? row.description, row.pinned]), teams.map(row => [row.key, row.name, row.looks, row.state, row.latest?.id ?? null, row.preview, row.needs]), terminals.map(item => [item.kind, item.id, item.title, isLiveTerminal(item), order.pinned.includes(item)]), clearable.length, keys, presets.map(bot => [bot.id, bot.name, bot.look, bot.description]), reconnecting, everyoneOn, scope, groupSignature(groups, expanded, openIds)])
  const list = document.getElementById('sidebar-list')!
  if (next === signature) { patchTimes(list, new Map([...[...bots, ...teams].flatMap(row => row.latest ? [[row.key, shortTime(row.latest.updatedAt, now)] as const] : []), ...terminals.map(item => [`${item.kind}:${item.id}`, shortTime(item.updatedAt, now)] as const)])); return }
  signature = next
  paintScope(groups.length)
  const dots = dotColors()
  const box = sortableBox('pinned')
  box.replaceChildren(...bots.map(row => botItem(row, now)))
  const terminalBox = sortableBox('terminals')
  terminalBox.replaceChildren(...terminals.map(item => terminalRow(item, now, order.pinned.includes(item))))
  if (showingEveryone()) list.replaceChildren(...(reconnecting ? [Object.assign(document.createElement('p'), { className: 'sb-reconnecting', textContent: 'Reconnecting…' })] : []), ...everyoneElements(groups, expanded, openIds, groupActions))
  else list.replaceChildren(
    ...(pluginRows.length > 0 ? [Object.assign(document.createElement('p'), { className: 'sb-day', textContent: 'Plugins' })] : []),
    ...pluginRows.flatMap(plugin => [pluginRow(plugin, 'sb-row'), ...queueGroup(currentQueueItems().filter(item => item.source === plugin.id), plugin.queueSource === true, plugin.id)]),
    sectionHead('Bots', bots.length + presets.length),
    ...(reconnecting ? [Object.assign(document.createElement('p'), { className: 'sb-reconnecting', textContent: 'Reconnecting…' })] : []),
    box,
    ...presets.map(bot => startsChat(presetRowElement(bot), bot.id)),
    ...(teams.length > 0 ? [sectionHead('Groups', teams.length), groupBox(teams, now)] : []),
    ...(terminals.length > 0 ? [terminalsHeader(terminals, clearable), terminalBox] : []),
  )
  const sourced = currentQueueItems().filter(item => pluginRows.some(plugin => plugin.id === item.source))
  document.getElementById('sidebar-mini')!.replaceChildren(...pluginRows.map(plugin => pluginRow(plugin, 'sb-mini')), ...queueRail(sourced, pluginRows.some(plugin => plugin.queueSource === true)), ...minis.map(row => opensRow(botMiniElement(row), row)))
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
  element.querySelector<HTMLButtonElement>('.sb-chat')!.onclick = () => startChat(botId)
  return element
}

const personNames = (): Record<string, string> => Object.fromEntries([...names].map(([id, person]) => [id, person.name]))

const readStrings = (value: unknown): string[] | null => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : null

let timer = 0
async function poll(): Promise<void> {
  clearTimeout(timer)
  if (document.visibilityState === 'visible') {
    const seen = pinVersion
    const [feed, botFeed, rosterFeed, groupFeed, who] = await Promise.all([getJson('/api/history'), getJson('/api/bots'), getJson('/api/roster'), getJson('/api/groups'), me()])
    if (viewer.userId !== who.userId) scope = readScope(who)
    viewer = who
    if (seesEveryone(who)) {
      names = await people()
      if (feed.ok) knowOwners((readArray(feed.data.items) as unknown as HistoryItem[]).map(ownerOfItem), names)
    }
    knownBots = (botFeed.ok ? readBots(botFeed.data) : null) ?? knownBots
    if (groupFeed.ok) knownGroups = readGroups(groupFeed.data)
    dispatchEvent(new CustomEvent('quiet:bots', { detail: botFeed.ok ? botFeed.data : null }))
    if (groupFeed.ok) dispatchEvent(new CustomEvent('quiet:groups', { detail: groupFeed.data }))
    if (feed.ok) dispatchEvent(new CustomEvent('quiet:history', { detail: feed.data.items }))
    if (rosterFeed.ok && seen === pinVersion && pinSaves === 0) for (const field of ['pinned', 'terminals'] as const) pins[field] = readStrings(rosterFeed.data[field]) ?? pins[field]
    reconnecting = !feed.ok || !botFeed.ok
    historyLoaded ||= feed.ok
    paint(feed.ok ? readArray(feed.data.items) as unknown as HistoryItem[] : historyItems)
  }
  timer = window.setTimeout(() => void poll(), POLL_MS)
}

if (typeof document !== 'undefined') {
  addEventListener('quiet:chat-open', (event) => { openChatId = (event as CustomEvent<string>).detail; openGroupId = null; markSelected(); void poll() })
  addEventListener('quiet:group-open', (event) => { openGroupId = (event as CustomEvent<string>).detail; openChatId = null; markSelected(); void poll() })
  addEventListener('quiet:groups-changed', () => void poll())
  addEventListener('quiet:terminals', (event) => { liveTerminals = (event as CustomEvent<Session[]>).detail; paint(historyItems); markSelected() })
  addEventListener('quiet:new-chat', () => { openChatId = null; openGroupId = null; markSelected() })
  addEventListener('quiet:sidebar-toggle', () => paint(historyItems))
  addEventListener('quiet:terminal-ended', (event) => {
    const id = (event as CustomEvent<string>).detail
    const pin = shownPins.terminals.find(row => row.key === `terminal:${id}`)?.pin
    if (pin !== undefined && pins.terminals.includes(pin)) unpinTerminal(pin)
    hide([`terminal:${id}`])
  })
  addEventListener('storage', (event) => { if ((event as StorageEvent).key === HIDDEN_KEY) { hidden = readHidden(); signature = ''; paint(historyItems) } })
  addEventListener('quiet:screen', (event) => { screen = String((event as CustomEvent<string>).detail); markSelected() })
  addEventListener('quiet:activity-scope', markSelected)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void poll() })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menuKey !== null) { event.preventDefault(); closeMenu(true); return }
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return
    const run = numbered[sessionSlot(event) ?? -1]
    if (!run) return
    event.preventDefault()
    run()
  })
  document.addEventListener('click', (event) => {
    if (menuKey !== null && !(event.target instanceof Element && event.target.closest('.row-menu, .sb-menu'))) closeMenu(false)
  })
  guardDragClicks()
  void poll()
  if (isAdmin() && !isPane()) {
    void loadPlugins()
    openQueueStream(() => paint(historyItems))
    addEventListener('quiet:plugins-changed', () => void loadPlugins())
  }
  addEventListener('quiet:people', () => void poll())
  document.getElementById('sb-scope')?.addEventListener('click', (event) => {
    const picked = (event.target as Element).closest<HTMLElement>('[data-scope]')?.dataset.scope
    if (picked === 'mine' || picked === 'everyone') { setScope(picked); markSelected() }
  })
}
