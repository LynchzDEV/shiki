import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { ClipboardAddon } from '@xterm/addon-clipboard'
import { errorText, isPhoneVersion, onPhoneVersionChange, getJson, pathsFromUriList, postJson, providerName, readArray, readRecord, store, stored, terminalEngineName } from './shared'
import { RECENT_CWD_KEY, launchChoice, readRecentDirectories, restoreRequested } from './shell-launch'
import { launchWorkflowOptions, launchWorkflowRequest } from './workflow-options'
import { writeOnlyClipboard, dragKind, dropCopy, findCount, findKeys, restoreTarget, nextActive, sessionSlot, sessionState, statusPill, terminalKeys, type Session, type TerminalKey, type SessionState } from './terminal-state'
import { createPanes, type PaneHeader } from './terminal-panes'
import { SPLIT_FULL, SPLIT_KEY, chatDropPlan, chatOfPane, chatPaneCount, chatPaneId, lostPanes, paneChips, readSplit, type ChatPaneHead, type OpenBeside, type OpenBesideResult, type PaneDrag, type PaneSource } from './chat-split'
import { createOutcomeStrip } from './outcome-strip'
import type { ResumeRequest } from './chat-view'
import { morph, reveal, rollText } from './morph'
import { TERMINAL_FONT, terminalTheme } from './terminal-theme'
import { attachTouchScroll } from './terminal-touch'
import { createLandscape } from './terminal-landscape'
import { typeFiles } from './terminal-files'
import { canOpenTerminal, isAdmin, isPane } from './viewer'

type Provider = { id: string; name: string; models: string[] }

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const canvas = document.querySelector('.canvas') as HTMLElement
const savedKey = 'skd.quiet.terminal', recentKey = RECENT_CWD_KEY, engineKey = 'skd.shell.engine', modelKey = 'skd.shell.model'
const POLL_MS = 5000, BUFFER_CHARS = 4000
const launch = $('live-launch') as HTMLDialogElement
const engineSelect = $('live-engine') as HTMLSelectElement
const modelInput = $('live-model') as HTMLInputElement
const cwdInput = $('live-cwd') as HTMLInputElement
const workflowSelect = $('live-workflow') as HTMLSelectElement
const submit = $('live-submit') as HTMLButtonElement
const stage = $('live-stage')
const park = $('term-park')
const dropStage = $('drop-stage')
const chatDrop = $('chat-drop')
const chips = $('split-chips')
const phone = { get matches(): boolean { return isPhoneVersion() } }
const chatHosts = new Map<string, HTMLElement>()
const panes = createPanes(stage, id => chatOfPane(id) === null ? views.get(id)?.host : chatHost(id))
const views = new Map<string, TerminalView>()
document.addEventListener('mc:theme', () => { for (const view of views.values()) view.terminal.options.theme = terminalTheme() })
let sessions: Session[] = []
let activeId: string | null = null
let opening = false
let models: Record<string, string[]> = {}
let workflowsReady = false
const landscape = createLandscape(() => activeId ? views.get(activeId) ?? null : null)
const ownsFocus = (id: string): boolean => activeId === id && (canvas.dataset.live !== 'true' || panes.active() === id)
const engineName = (engine: string | undefined): string => terminalEngineName(engine ?? '')
cwdInput.value = (window as { SKD_WORKSPACE_DIR?: string }).SKD_WORKSPACE_DIR ?? ''

const MAC = /Mac|iPhone|iPad/.test(navigator.platform)
const barTemplate = ($('term-bar') as HTMLTemplateElement).content
const findBar = barTemplate.querySelector('#find') as HTMLElement
findBar.remove()
const findPart = (id: string): HTMLElement => findBar.querySelector(`#${id}`) as HTMLElement
const findInput = findPart('find-input') as HTMLInputElement
const TERMINAL_BYTES: Record<Exclude<TerminalKey, 'clear' | null>, string> = { newline: '\x1b\r', 'send-now': '\x1b[13;5u', 'kill-line': '\x15', 'line-start': '\x01', 'line-end': '\x05' }


export class TerminalView {
  readonly host = document.createElement('div')
  readonly bar = (barTemplate.firstElementChild as HTMLElement).cloneNode(true) as HTMLElement
  readonly terminal: Terminal
  readonly fit = new FitAddon()
  readonly search = new SearchAddon()
  readonly screen = document.createElement('div')
  readonly outcomes = createOutcomeStrip()
  socket: WebSocket | null = null
  lastOutputAt: number | null = null
  ended = false
  buffer = ''
  private resizeFrame = 0
  private readonly observer: ResizeObserver
  private readonly decoder = new TextDecoder()

  constructor(public session: Session) {
    this.host.className = 'term-host'
    this.host.dataset.id = session.id
    this.screen.className = 'term-screen'
    this.host.append(this.bar, this.screen, this.outcomes.element)
    this.paintBar()
    const find = this.bar.querySelector('.term-bar-find') as HTMLButtonElement
    find.title = `Find · ${MAC ? '⌘F' : 'Ctrl+F'}`
    find.onclick = () => { if (activeId !== this.session.id) activate(this.session.id); openFind() }
    ;(this.bar.querySelector('.term-bar-status') as HTMLButtonElement).onclick = () => void reconnect(this.session.id)
    this.terminal = new Terminal({ allowProposedApi: true, ...TERMINAL_FONT, cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches, scrollback: 10000, macOptionIsMeta: true, theme: terminalTheme() })
    this.terminal.loadAddon(this.fit)
    this.terminal.loadAddon(this.search)
    this.terminal.loadAddon(new WebLinksAddon())
    this.terminal.loadAddon(new ClipboardAddon(undefined, writeOnlyClipboard(navigator.clipboard)))
    this.terminal.attachCustomKeyEventHandler(event => {
      if (sessionSlot(event) !== null) return false
      const find = findKeys(event, false, MAC) === 'open'
      const action = terminalKeys(event)
      if (!find && action === null) return true
      if (event.type !== 'keydown') return false
      event.preventDefault()
      if (find) openFind()
      else if (action === 'clear') this.terminal.clear()
      else if (action !== null) this.send(TERMINAL_BYTES[action])
      return false
    })
    this.search.onDidChangeResults(({ resultIndex, resultCount }) => { if (activeId === session.id) rollText(findPart('find-count'), findCount(resultIndex, resultCount, findInput.value)) })
    this.terminal.open(this.screen)
    attachTouchScroll(this.terminal, this.screen)
    this.outcomes.setSource(`terminal=${encodeURIComponent(session.id)}`)
    this.terminal.onData(data => this.send(landscape.typed(data)))
    this.observer = new ResizeObserver(() => { cancelAnimationFrame(this.resizeFrame); this.resizeFrame = requestAnimationFrame(() => this.resize()) })
    this.observer.observe(this.screen)
  }

  send(data: string): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(new TextEncoder().encode(data))
  }

  paintBar(): void {
    const logo = this.bar.querySelector('.term-bar-logo') as HTMLElement
    logo.dataset.engine = this.session.engine
    ;(logo.firstElementChild as HTMLImageElement).src = `/providers/${this.session.engine}.svg`
    const name = this.bar.querySelector('.term-bar-name') as HTMLElement
    name.textContent = this.session.title
    name.title = this.session.cwd
    void this.paintAccount(name)
  }

  private async paintAccount(after: HTMLElement): Promise<void> {
    const { account, id } = this.session
    if (account === undefined || !isAdmin()) return
    const result = await getJson('/api/claude-accounts')
    const names = result.ok ? readArray(result.data.accounts).map(entry => String(readRecord(entry).name)) : []
    const select = this.bar.querySelector<HTMLSelectElement>('.term-bar-account') ?? after.insertAdjacentElement('afterend', Object.assign(document.createElement('select'), { className: 'term-bar-account', title: 'Switching restarts and resumes this session.', ariaLabel: 'Claude account' })) as HTMLSelectElement
    select.replaceChildren(...['main', ...names.filter(name => name !== 'main' || account === 'main')].map(name => new Option(`Account: ${name}`, name)))
    select.value = account ?? 'main'
    select.onchange = () => void switchAccount(id, select)
  }

  setStatus(text: string): void {
    const pill = statusPill(text)
    const button = this.bar.querySelector('.term-bar-status') as HTMLButtonElement
    button.disabled = pill.kind !== 'down'
    button.title = text
    const label = button.lastElementChild as HTMLElement
    if (button.dataset.kind === pill.kind && label.textContent === pill.text) return
    morph(button, () => { button.dataset.kind = pill.kind; label.textContent = pill.text })
  }

  get state(): SessionState { return sessionState(this.lastOutputAt, this.ended, Date.now()) }

  resize(): void {
    if (this.host.hidden || this.host.clientWidth === 0) return
    this.fit.fit()
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: 'resize', cols: this.terminal.cols, rows: this.terminal.rows }))
  }

  connect(): void {
    this.socket?.close()
    this.terminal.reset()
    this.terminal.options.disableStdin = true
    this.ended = false
    this.setStatus('Connecting…')
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const connection = new WebSocket(`${scheme}//${location.host}/ws/terminal/${encodeURIComponent(this.session.id)}`)
    this.socket = connection
    connection.binaryType = 'arraybuffer'
    connection.onopen = () => {
      if (this.socket !== connection) return
      this.terminal.options.disableStdin = false
      this.setStatus(`Connected · live ${engineName(this.session.engine)}`)
      if (activeId === this.session.id) { this.resize(); if (ownsFocus(this.session.id)) this.terminal.focus() }
    }
    connection.onmessage = (event) => {
      if (this.socket !== connection) return
      const text = typeof event.data === 'string' ? event.data : this.decoder.decode(new Uint8Array(event.data as ArrayBuffer), { stream: true })
      this.terminal.write(typeof event.data === 'string' ? event.data : new Uint8Array(event.data as ArrayBuffer))
      this.lastOutputAt = Date.now()
      this.buffer = (this.buffer + text).slice(-BUFFER_CHARS)
    }
    connection.onerror = () => { if (this.socket === connection) this.setStatus('Connection failed. Reconnect to try again.') }
    connection.onclose = (event) => {
      if (this.socket !== connection) return
      this.terminal.options.disableStdin = true
      this.ended = event.code === 4404 || event.code === 4410
      this.setStatus(this.ended ? 'Session ended.' : 'Disconnected. Reconnect to try again.')
    }
  }

  dispose(): void {
    this.observer.disconnect()
    this.socket?.close()
    this.socket = null
    this.terminal.dispose()
    this.outcomes.destroy()
    this.host.remove()
  }
}

function scopeActivity(id: string | null): void {
  const chat = id === null ? null : chatOfPane(id)
  if (chat !== null) dispatchEvent(new CustomEvent('quiet:pane-chat', { detail: chat }))
  else dispatchEvent(new CustomEvent('quiet:activity-scope', { detail: id === null ? null : views.get(id)?.session ?? null }))
}

function visible(on: boolean): void {
  const changed = (canvas.dataset.live === 'true') !== on
  canvas.dataset.live = String(on)
  document.body.dataset.live = String(on)
  if (on) reveal($('live'), true)
  else $('live').hidden = true
  if (changed) scopeActivity(on ? panes.active() ?? activeId : null)
  history.replaceState(null, '', liveUrl(on))
  if (on) requestAnimationFrame(() => {
    const active = panes.active()
    if (canvas.dataset.live !== 'true' || active === null || chatOfPane(active) !== null) return
    const view = views.get(active)
    view?.resize()
    if (!(document.activeElement instanceof HTMLInputElement)) view?.terminal.focus()
  })
  else { const newChat = $('new-chat'); (newChat.offsetParent !== null ? newChat : $('message')).focus() }
}

function liveUrl(on: boolean): URL {
  const url = new URL(location.href)
  const split = on && hasChats()
  url.hash = split ? 'split' : on ? 'terminal' : ''
  for (const name of split ? ['terminal', 'chat', 'group'] : on ? [] : ['terminal']) url.searchParams.delete(name)
  if (on && !split && activeId) url.searchParams.set('terminal', activeId)
  return url
}

function ensureView(session: Session): TerminalView {
  let view = views.get(session.id)
  if (!view) {
    view = new TerminalView(session)
    views.set(session.id, view)
    landscape.attach(view)
    park.append(view.host)
    view.connect()
  } else if (view.session.title !== session.title || view.session.model !== session.model || view.session.account !== session.account) {
    view.session = session
    panes.retitle(session.id, paneHeader(session))
    view.paintBar()
  } else view.session = session
  return view
}

function paneHeader(session: Session): PaneHeader {
  return { logo: `/providers/${session.engine}.svg`, title: session.title, caption: `${providerName(session.engine)}${session.model ? ` · ${session.model}` : ''}` }
}

function setActiveState(id: string): void {
  const view = views.get(id)
  if (!view) return
  if (!findBar.hidden && activeId !== null && activeId !== id) views.get(activeId)?.search.clearDecorations()
  activeId = id
  store(savedKey, id)
  if (!findBar.hidden) { view.bar.append(findBar); findStep('next') }
  if (canvas.dataset.live === 'true') {
    history.replaceState(null, '', liveUrl(true))
    dispatchEvent(new CustomEvent('quiet:activity-scope', { detail: view.session }))
  }
  $('live').setAttribute('aria-label', `Live ${engineName(view.session.engine)} terminal`)
  landscape.refresh()
  publishSessions()
}

export function activate(id: string): void {
  const view = views.get(id)
  if (!view) return
  panes.show(id, view.host, paneHeader(view.session))
  setActiveState(id)
  visible(true)
  view.outcomes.refresh()
}

const hasChats = (): boolean => chatPaneCount(panes.shown()) > 0
let shownChat: ChatPaneHead | null = null
let restoring = false
let pendingFocus: string | null = null
const readyPanes = new Set<string>()

function deliverPaneFocus(id: string): void {
  if (pendingFocus !== id || !readyPanes.has(id) || panes.active() !== id || canvas.dataset.live !== 'true') return
  const frame = chatHosts.get(id)?.querySelector('iframe')
  if (!frame) return
  pendingFocus = null
  frame.focus()
  frame.contentWindow?.postMessage({ type: 'skd:pane-focus', chat: chatOfPane(id) }, location.origin)
}
addEventListener('quiet:chat-head', (event) => { shownChat = (event as CustomEvent<ChatPaneHead | null>).detail })

function chatHost(id: string): HTMLElement {
  const made = chatHosts.get(id)
  if (made) return made
  const host = Object.assign(document.createElement('div'), { className: 'chat-pane' })
  host.dataset.id = id
  const frame = Object.assign(document.createElement('iframe'), { src: `/?chat=${encodeURIComponent(chatOfPane(id) ?? '')}&pane=1`, title: 'Chat' })
  frame.addEventListener('load', () => { for (const type of ['pointerdown', 'focusin']) frame.contentWindow?.addEventListener(type, () => panes.focus(id), true) })
  host.append(frame)
  chatHosts.set(id, host)
  return host
}

addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source === null) return
  const message = event.data as { type?: unknown; head?: ChatPaneHead; chat?: unknown; header?: PaneHeader } | null
  if (!message || !['skd:pane-head', 'skd:pane-open', 'skd:pane-ready'].includes(String(message.type))) return
  const sender = [...chatHosts].find(([, host]) => host.querySelector('iframe')?.contentWindow === event.source)
  if (!sender || !panes.shown().includes(sender[0])) return
  const [id, host] = sender
  if (message.type === 'skd:pane-ready' && message.chat === chatOfPane(id)) {
    readyPanes.add(id)
    deliverPaneFocus(id)
  }
  if (message.type === 'skd:pane-head' && message.head?.chat === chatOfPane(id) && typeof message.head.title === 'string') {
    const { chat: _chat, ...header } = message.head
    panes.retitle(id, header)
    paintChips()
    saveSplit()
  }
  if (message.type === 'skd:pane-open' && typeof message.chat === 'string' && message.chat !== '') {
    const header = typeof message.header?.title === 'string' && typeof message.header.caption === 'string' ? message.header : undefined
    const result = openBeside({ id: chatPaneId(message.chat), header }, id)
    host.querySelector('iframe')?.contentWindow?.postMessage({ type: 'skd:pane-open-result', chat: message.chat, result }, location.origin)
  }
})

const headerOf = (id: string, given?: PaneHeader): PaneHeader => given ?? panes.header(id) ?? (views.get(id) ? paneHeader(views.get(id)!.session) : { title: 'Chat', caption: '' })

function paintActive(): void {
  const active = panes.active()
  for (const [id, host] of chatHosts) host.dataset.active = String(id === active)
  $('live').dataset.active = active !== null && chatOfPane(active) !== null ? 'chat' : 'terminal'
  paintChips()
}

function paintChips(): void {
  const shown = panes.shown()
  const list = phone.matches ? paneChips(shown, Object.fromEntries(shown.flatMap(id => { const header = panes.header(id); return header ? [[id, header]] : [] })), panes.active()) : []
  chips.hidden = list.length === 0
  chips.replaceChildren(...list.map(chip => {
    const button = Object.assign(document.createElement('button'), { type: 'button' })
    button.setAttribute('aria-pressed', String(chip.active))
    const face = chip.header.face ? document.createElement('shiki-spirit') : Object.assign(document.createElement('img'), { src: chip.header.logo ?? '', alt: '' })
    if (chip.header.face) for (const [name, value] of Object.entries({ kind: chip.header.face.kind, palette: chip.header.face.palette, size: '18', calm: '1' })) face.setAttribute(name, value)
    button.append(face, chip.header.title)
    button.onclick = () => focusPane(chip.id)
    return button
  }))
  panes.maximize(list.length > 0 ? panes.active() : null)
}
onPhoneVersionChange(paintChips)

function saveSplit(): void {
  if (restoring || isPane()) return
  store(SPLIT_KEY, hasChats() && panes.shown().length > 1 ? JSON.stringify(panes.save()) : null)
}
panes.onLayout(saveSplit)

function afterClose(): void {
  const shown = panes.shown()
  const single = shown.length === 1 ? chatOfPane(shown[0]!) : null
  if (single === null) { saveSplit(); paintActive(); if (canvas.dataset.live === 'true') history.replaceState(null, '', liveUrl(true)); return }
  panes.clear()
  store(SPLIT_KEY, null)
  visible(false)
  dispatchEvent(new CustomEvent('quiet:open-chat', { detail: single }))
}

function focusPane(id: string): void {
  panes.focus(id)
  if (views.has(id)) setActiveState(id)
  if (canvas.dataset.live !== 'true') visible(true)
  pendingFocus = chatOfPane(id) === null ? null : id
  deliverPaneFocus(id)
}

panes.onActive(id => {
  if (id !== activeId && views.has(id)) setActiveState(id)
  else if (canvas.dataset.live === 'true') scopeActivity(id)
  paintActive()
})
panes.onHide(id => {
  readyPanes.delete(id)
  if (pendingFocus === id) pendingFocus = null
  const host = chatHosts.get(id)
  if (host) { host.remove(); chatHosts.delete(id) }
  const view = views.get(id)
  if (view) park.append(view.host)
  if (id === activeId) { const next = [panes.active(), ...panes.shown()].find(candidate => candidate !== null && views.has(candidate)); if (next) setActiveState(next) }
  queueMicrotask(afterClose)
})

type Zone = 'right' | 'bottom' | null

function paintZones(target: HTMLElement, zone: Zone, show: boolean): void {
  target.dataset.dragging = String(show)
  for (const name of ['right', 'bottom'] as const) (target.querySelector(`.drop-zone.${name}`) as HTMLElement).dataset.hot = String(show && zone === name)
}

const zoneIn = (box: DOMRect, x: number, y: number): Zone => x > box.left + box.width * 0.52 ? 'right' : y > box.top + box.height * 0.6 ? 'bottom' : null

function stageZone(x: number, y: number): Zone | undefined {
  if (phone.matches || !dropStage.contains(document.elementFromPoint(x, y))) return undefined
  return zoneIn(dropStage.getBoundingClientRect(), x, y)
}

function chatZone(x: number, y: number): Zone | undefined {
  if (phone.matches || canvas.dataset.live === 'true' || canvas.dataset.screen !== 'conversation' || shownChat === null) return undefined
  const box = chatDrop.getBoundingClientRect()
  if (x < box.left || x > box.right || y < box.top || y > box.bottom || !chatDrop.parentElement!.contains(document.elementFromPoint(x, y))) return undefined
  return zoneIn(box, x, y)
}

function previewPaneDrop(x: number, y: number): boolean {
  document.body.dataset.paneDrag = ''
  const live = stageZone(x, y)
  const chat = live === undefined ? chatZone(x, y) : undefined
  paintZones(dropStage, live ?? null, live !== undefined)
  paintZones(chatDrop, chat ?? null, chat !== undefined)
  return live !== undefined || chat !== undefined
}

function dropPane(drag: PaneDrag): boolean {
  delete document.body.dataset.paneDrag
  const live = stageZone(drag.x, drag.y)
  const chat = live === undefined ? chatZone(drag.x, drag.y) : undefined
  paintZones(dropStage, null, false)
  paintZones(chatDrop, null, false)
  if (live) return intoSplit(drag, live)
  if (chat) return splitFromChat(drag, chat)
  return false
}

function intoSplit(drag: PaneDrag, zone: Zone): true {
  const plan = chatDropPlan(drag.id, panes.shown(), zone)
  if (plan === 'full') { toast(SPLIT_FULL, 4000); return true }
  if (!plan) { if (panes.shown().includes(drag.id)) focusPane(drag.id); return true }
  const host = chatOfPane(drag.id) === null ? views.get(drag.id)?.host : chatHost(drag.id)
  if (!host) return true
  panes.split(drag.id, host, headerOf(drag.id, drag.header), plan.direction)
  visible(true)
  focusPane(drag.id)
  saveSplit()
  return true
}

function splitFromChat(drag: PaneDrag, zone: Zone): true {
  if (shownChat === null) return true
  const { chat, ...header } = shownChat
  const first = chatPaneId(chat)
  if (drag.id === first) return true
  if (chatOfPane(drag.id) === null && !views.has(drag.id)) return true
  panes.clear()
  panes.show(first, chatHost(first), header)
  dispatchEvent(new Event('quiet:new-chat'))
  return intoSplit(drag, zone)
}

function leavePageChat(): void {
  if (canvas.dataset.live !== 'true') dispatchEvent(new Event('quiet:new-chat'))
}

function openBeside(source: PaneSource, sender: string | null): OpenBesideResult | undefined {
  if (isPane() || phone.matches || chatOfPane(source.id) === null) return
  const shown = panes.shown()
  if (shown.includes(source.id)) {
    leavePageChat()
    focusPane(source.id)
    return 'focused'
  }
  const plan = chatDropPlan(source.id, shown, 'right')
  if (plan === 'full') {
    toast(SPLIT_FULL, 4000)
    return 'full'
  }
  if (!plan) return
  const current = shownChat === null ? null : chatPaneId(shownChat.chat)
  let reference = sender ?? panes.active() ?? undefined
  if (shown.length < 2 && shownChat !== null && current !== null) {
    if (current === source.id) return
    const { chat: _chat, ...header } = shownChat
    panes.clear()
    panes.show(current, chatHost(current), header)
    reference = current
  } else if (sender === null && canvas.dataset.live === 'true' && current !== null && shown.includes(current)) {
    reference = current
  }
  panes.split(source.id, chatHost(source.id), headerOf(source.id, source.header), 'right', reference)
  leavePageChat()
  focusPane(source.id)
  saveSplit()
  return 'added'
}

addEventListener('quiet:open-beside', (event) => {
  const request = (event as CustomEvent<OpenBeside>).detail
  request.result = openBeside(request.source, null)
})

async function restoreSplit(): Promise<void> {
  if (isPane() || location.hash !== '#split') return
  const saved = readSplit(stored(SPLIT_KEY))
  const ids = saved === null ? [] : Object.keys(saved.panels)
  const feed = ids.length === 0 ? null : await getJson('/api/history')
  const chats = feed?.ok === true ? readArray(feed.data.items).flatMap(item => item.kind === 'chat' && typeof item.id === 'string' ? [item.id] : []) : null
  const lost = lostPanes(ids, [...views.keys()], chats)
  const kept = ids.filter(id => !lost.includes(id))
  if (saved === null || kept.length < 2) {
    store(SPLIT_KEY, null)
    const single = kept.length === 1 ? chatOfPane(kept[0]!) : null
    if (single !== null) dispatchEvent(new CustomEvent('quiet:open-chat', { detail: single }))
    else if (kept.length === 1) activate(kept[0]!)
    else history.replaceState(null, '', liveUrl(false))
    return
  }
  restoring = true
  try { panes.load(saved as unknown as Parameters<typeof panes.load>[0]); for (const id of lost) panes.hide(id) } finally { restoring = false }
  activeId = [panes.active(), ...panes.shown()].find(id => id !== null && views.has(id)) ?? activeId
  visible(true)
  paintActive()
  saveSplit()
}

addEventListener('quiet:open-chat', (event) => {
  const id = chatPaneId(String((event as CustomEvent<string>).detail))
  if (panes.shown().length < 2 || !panes.shown().includes(id)) return
  event.stopImmediatePropagation()
  focusPane(id)
}, true)
const MATCH_DECORATIONS = { matchBackground: '#8062bd33', activeMatchBackground: '#8062bd88', matchOverviewRuler: '#8062bd88', activeMatchColorOverviewRuler: '#8062bd' }
function findStep(direction: 'next' | 'prev'): void {
  const view = activeId ? views.get(activeId) : null
  if (!view) return
  if (findInput.value === '') { view.search.clearDecorations(); findPart('find-count').textContent = ''; return }
  const options = { decorations: MATCH_DECORATIONS, incremental: direction === 'next' }
  if (direction === 'next') view.search.findNext(findInput.value, options)
  else view.search.findPrevious(findInput.value, options)
}
function openFind(): boolean {
  const view = activeId ? views.get(activeId) : null
  if (!view || document.querySelector('dialog[open]')) return false
  const opened = findBar.hidden
  morph(view.bar, () => { view.bar.append(findBar); findBar.hidden = false })
  findInput.focus()
  findInput.select()
  if (opened) findStep('next')
  return true
}
function closeFind(): void {
  const view = activeId ? views.get(activeId) : null
  view?.search.clearDecorations()
  if (view) morph(view.bar, () => { findBar.hidden = true })
  else findBar.hidden = true
  findPart('find-count').textContent = ''
  view?.terminal.focus()
}
findPart('find-prev').onclick = () => findStep('prev')
findPart('find-next').onclick = () => findStep('next')
findPart('find-close').onclick = closeFind
findInput.oninput = () => findStep('next')
findInput.onkeydown = (event) => {
  event.stopPropagation()
  const action = findKeys(event, true, MAC)
  if (action === null) return
  event.preventDefault()
  if (action === 'close') closeFind()
  else if (action === 'prev') findStep('prev')
  else findStep('next')
}
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return
  if (canvas.dataset.live !== 'true') return
  if (findKeys(event, false, MAC) === 'open' && openFind()) event.preventDefault()
  else if (terminalKeys(event) === 'clear') { event.preventDefault(); void openTerminal() }
})
for (const type of ['dragover', 'drop'] as const) document.addEventListener(type, (event) => { if (dragKind(event.dataTransfer?.types ?? []) === 'files' && !dropStage.contains(event.target as Node | null)) event.preventDefault() })

const dropOver = $('drop-over')
function paintDropOver(transfer: DataTransfer | null, show: boolean): void {
  if (show) $('drop-over-title').textContent = dropCopy(Array.from(transfer?.items ?? []).filter(item => item.kind === 'file').length).title
  reveal(dropOver, show)
}
let toastTimer = 0
function toast(text: string, ms = 2000): void {
  const box = $('toast')
  if (box.hidden) { box.textContent = text; reveal(box, true, 'center bottom', 'translateX(-50%)') } else rollText(box, text)
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => reveal(box, false, 'center bottom', 'translateX(-50%)'), ms)
}
addEventListener('quiet:toast', (event) => toast(String((event as CustomEvent<string>).detail), 4000))
function dropTarget(event: DragEvent): TerminalView | null {
  const id = (event.target as Element | null)?.closest<HTMLElement>('.term-host')?.dataset.id ?? activeId
  return id ? views.get(id) ?? null : null
}
async function addFiles(files: File[], localPaths: string[], view: TerminalView): Promise<void> {
  if (view.socket?.readyState !== WebSocket.OPEN) { toast('That terminal is not connected'); return }
  let delivered = false
  const typed = await typeFiles(files, localPaths, {
    toast,
    send: (text) => {
      if (view.socket?.readyState !== WebSocket.OPEN) { toast('That terminal disconnected before the files were added'); return }
      view.socket.send(new TextEncoder().encode(text))
      activate(view.session.id)
      delivered = true
    },
  })
  if (delivered && typed === (localPaths.length || files.length)) toast(dropCopy(typed).toast)
}
const dropFiles = (transfer: DataTransfer | null, view: TerminalView): Promise<void> =>
  addFiles(Array.from(transfer?.files ?? []), pathsFromUriList(transfer?.getData('text/uri-list') ?? ''), view)
const attachInput = document.getElementById('term-attach-input') as HTMLInputElement | null
document.getElementById('live')?.addEventListener('click', (event) => {
  if ((event.target as Element).closest('[data-attach]')) attachInput?.click()
})
attachInput?.addEventListener('change', () => {
  const files = Array.from(attachInput.files ?? [])
  attachInput.value = ''
  const view = activeId ? views.get(activeId) : undefined
  if (view) void addFiles(files, [], view)
  else toast('Open a terminal first')
})
dropStage.addEventListener('dragover', (event) => {
  if (dragKind(event.dataTransfer?.types ?? []) === 'none') return
  event.preventDefault()
  paintDropOver(event.dataTransfer, true)
})
dropStage.addEventListener('dragleave', (event) => { if (!dropStage.contains(event.relatedTarget as Node | null)) paintDropOver(null, false) })
dropStage.addEventListener('drop', (event) => {
  if (dragKind(event.dataTransfer?.types ?? []) === 'none') return
  event.preventDefault()
  paintDropOver(null, false)
  const view = dropTarget(event)
  if (view) void dropFiles(event.dataTransfer, view)
})
addEventListener('quiet:pane-drag', (event) => {
  const drag = (event as CustomEvent<PaneDrag>).detail
  if (drag.cancel) {
    delete document.body.dataset.paneDrag
    paintZones(dropStage, null, false)
    paintZones(chatDrop, null, false)
    return
  }
  if (drag.drop ? dropPane(drag) : previewPaneDrop(drag.x, drag.y)) event.preventDefault()
})

async function endSession(id: string): Promise<void> {
  let ok = false
  try { const response = await fetch(`/api/terminals/${encodeURIComponent(id)}`, { method: 'DELETE' }); ok = response.ok || response.status === 404 } catch {}
  if (!ok) { toast('Could not remove this terminal. Try again.'); return }
  dispatchEvent(new CustomEvent('quiet:terminal-ended', { detail: id }))
  await refreshSessions()
  if (canvas.dataset.live === 'true' && activeId && ownsFocus(activeId)) views.get(activeId)?.terminal.focus()
}

async function switchAccount(id: string, select: HTMLSelectElement): Promise<void> {
  const before = views.get(id)?.session.account ?? null
  select.disabled = true
  const result = await postJson(`/api/terminals/${encodeURIComponent(id)}/account`, { account: select.value })
  select.disabled = false
  if (!result.ok) { select.value = before ?? 'main'; toast(errorText(result)); return }
  await refreshSessions()
}

async function rename(id: string, title: string): Promise<void> {
  refreshGeneration += 1
  let ok = false
  try {
    const response = await fetch(`/api/terminals/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) })
    ok = response.ok
  } catch {}
  if (!ok) { toast('Could not rename this terminal'); return }
  sessions = sessions.map(session => session.id === id ? { ...session, title } : session)
  const view = views.get(id)
  if (view) { view.session = { ...view.session, title }; panes.retitle(id, paneHeader(view.session)); view.paintBar() }
  publishSessions()
}

function publishSessions(): void { dispatchEvent(new CustomEvent('quiet:terminals', { detail: sessions })) }

let refreshGeneration = 0
async function refreshSessions(): Promise<void> {
  if (!canOpenTerminal() || isPane()) return
  const generation = ++refreshGeneration
  const result = await getJson('/api/terminals')
  if (!result.ok || generation !== refreshGeneration) return
  sessions = (readArray(result.data.sessions) as Session[]).filter(item => typeof item.id === 'string')
  const readable = sessions.filter(session => session.private !== true)
  for (const session of readable) ensureView(session)
  const order = [...views.keys()]
  const removed = order.filter(id => !readable.some(session => session.id === id))
  for (const id of removed) { panes.hide(id); views.get(id)?.dispose(); views.delete(id) }
  if (activeId !== null && removed.includes(activeId)) {
    const survivors = order.filter(id => !removed.includes(id) || id === activeId)
    const next = nextActive(survivors, activeId, activeId)
    if (next) { if (canvas.dataset.live === 'true') activate(next); else setActiveState(next) }
    else { activeId = null; store(savedKey, null); if (canvas.dataset.live === 'true') visible(false) }
  }
  publishSessions()
}

function updateModelChoices(): void {
  ;($('live-models') as HTMLDataListElement).replaceChildren(...(models[engineSelect.value] ?? []).map(model => new Option(model, model)))
  morph(submit, () => { submit.textContent = `Open ${engineName(engineSelect.value)}` })
}

async function load(restore = false): Promise<void> {
  rollText($('live-error'), 'Checking your workspace…')
  $('live-create').hidden = true
  workflowsReady = false
  await refreshSessions()
  if (restore) {
    const target = restoreTarget(new URLSearchParams(location.search).get('terminal'), stored(savedKey), [...views.keys()])
    if (target) { launch.close(); activate(target); return }
  }
  if (!launch.open) return
  const [providerResult, workflowResult] = await Promise.all([getJson('/api/providers'), isAdmin() ? getJson('/api/studio/workflows') : Promise.resolve(null)])
  const failed = [providerResult, workflowResult].find(item => item !== null && !item.ok)
  if (failed) { rollText($('live-error'), `Could not load launch options: ${errorText(failed)}. Close and reopen to retry.`); return }
  const selected = workflowResult?.ok === true ? readRecord(workflowResult.data.selected) : {}
  if (workflowResult !== null && (!selected.id || !selected.revision || !selected.name)) { rollText($('live-error'), 'Default workflow unavailable. Close and reopen to retry.'); return }
  const providers = readArray(providerResult.data.providers) as Provider[]
  models = Object.fromEntries(providers.map(provider => [provider.id, provider.models]))
  engineSelect.replaceChildren(...providers.map(provider => new Option(provider.name, provider.id)))
  const choice = launchChoice(providers, stored(engineKey), stored(modelKey))
  engineSelect.value = choice.engine
  modelInput.value = choice.model
  if (workflowResult?.ok === true) {
    const workflows = (readArray(workflowResult.data.workflows) as Array<{ id: string; revision: string; name: string }>).filter(item => item.id && item.revision && item.name)
    const base = { id: String(selected.id), revision: String(selected.revision), name: String(selected.name) }
    workflowSelect.replaceChildren(...launchWorkflowOptions(workflows, base, workflowResult.data.design === true).map(([label, value]) => new Option(label, value)))
  } else workflowSelect.replaceChildren(new Option('Default', ''))
  workflowSelect.disabled = workflowResult === null
  workflowsReady = true
  updateModelChoices()
  $('live-create').hidden = false
  rollText($('live-error'), 'Choose how and where to start.')
}

export async function openTerminal(restore = false, cwd?: string): Promise<void> {
  if (opening) return
  opening = true
  ;($('live-cwd-recents') as HTMLDataListElement).replaceChildren(...readRecentDirectories(stored(recentKey)).map(cwd => new Option(cwd, cwd)))
  if (!launch.open) launch.showModal()
  try { await load(restore); if (cwd) cwdInput.value = cwd } finally { opening = false }
}

async function createTerminal(): Promise<void> {
  if (opening || !workflowsReady) return
  const cwd = cwdInput.value.trim()
  if (!cwd) { rollText($('live-error'), 'Choose a working directory.'); return }
  opening = true
  submit.disabled = true
  const engine = engineSelect.value
  const model = modelInput.value.trim()
  rollText($('live-error'), `Opening ${engineName(engine)}…`)
  try {
    const result = await postJson('/api/terminals', { engine, cwd, cols: 100, rows: 30, ...(model ? { model } : {}), ...launchWorkflowRequest(workflowSelect.value) })
    if (!result.ok) { rollText($('live-error'), `Could not open ${engineName(engine)}: ${errorText(result)}`); return }
    store(recentKey, JSON.stringify([cwd, ...readRecentDirectories(stored(recentKey)).filter(item => item !== cwd)].slice(0, 12)))
    store(engineKey, engine)
    store(modelKey, model || null)
    const session = result.data as unknown as Session
    sessions = [...sessions.filter(item => item.id !== session.id), session]
    ensureView(session)
    launch.close()
    activate(session.id)
  } finally { opening = false; submit.disabled = false }
}

async function resumeSession(resume: ResumeRequest): Promise<void> {
  if (opening) return
  opening = true
  try {
    const result = await postJson('/api/terminals', { engine: resume.engine, cwd: resume.cwd, cols: 100, rows: 30, resumeSessionId: resume.sessionId, title: resume.title.slice(0, 60) })
    if (!result.ok) { toast(`Could not resume: ${errorText(result)}`, 4000); return }
    const session = result.data as unknown as Session
    sessions = [...sessions.filter(item => item.id !== session.id), session]
    ensureView(session)
    launch.close()
    activate(session.id)
  } finally { opening = false }
}

export type TerminalLaunch = { engine: string; model?: string; cwd: string; title?: string; initialPrompt?: string }

const DROPPED_PREFIX = "The first message was not sent: this AI's terminal arguments have no {{prompt}} slot."

export function notifyDroppedFirstMessage(prompt: string, clipboard: { writeText(text: string): Promise<void> } = navigator.clipboard): void {
  void clipboard.writeText(prompt).then(
    () => toast(`${DROPPED_PREFIX} It is on your clipboard.`, 6000),
    () => toast(`${DROPPED_PREFIX} Add one in Studio, Manage AIs.`, 6000),
  )
}

async function launchTerminal(options: TerminalLaunch): Promise<void> {
  const cwd = options.cwd.trim()
  if (cwd === '') { toast('Choose a working directory.', 4000); return }
  const model = options.model?.trim() ?? ''
  const result = await postJson('/api/terminals', { engine: options.engine, cwd, cols: 100, rows: 30, ...(model === '' ? {} : { model }), ...(options.title === undefined ? {} : { title: options.title.slice(0, 60) }), ...(options.initialPrompt === undefined ? {} : { initialPrompt: options.initialPrompt }) })
  if (!result.ok) { toast(`Could not open ${engineName(options.engine)}: ${errorText(result)}`, 4000); return }
  store(recentKey, JSON.stringify([cwd, ...readRecentDirectories(stored(recentKey)).filter(item => item !== cwd)].slice(0, 12)))
  const session = result.data as unknown as Session & { firstMessageDropped?: boolean }
  if (session.firstMessageDropped === true && options.initialPrompt !== undefined) notifyDroppedFirstMessage(options.initialPrompt)
  sessions = [...sessions.filter(item => item.id !== session.id), session]
  ensureView(session)
  activate(session.id)
}

;($('live-create') as HTMLFormElement).onsubmit = (event) => { event.preventDefault(); void createTerminal() }
engineSelect.onchange = () => { modelInput.value = ''; updateModelChoices() }
addEventListener('quiet:terminal-end', (event) => void endSession((event as CustomEvent<string>).detail))
addEventListener('quiet:terminal-rename', (event) => { const { id, title } = (event as CustomEvent<{ id: string; title: string }>).detail; void rename(id, title) })
addEventListener('quiet:design', () => { if (canvas.dataset.live === 'true') visible(false) })
addEventListener('quiet:open-terminal', (event) => {
  const detail = (event as CustomEvent<{ restore?: boolean; id?: string; cwd?: string; resume?: ResumeRequest; launch?: TerminalLaunch }>).detail
  if (detail.id) { void refreshSessions().then(() => { if (views.has(detail.id!)) activate(detail.id!); else toast('That terminal has ended.', 4000) }); return }
  if (detail.resume) { void resumeSession(detail.resume); return }
  if (detail.launch) { void launchTerminal(detail.launch); return }
  void openTerminal(detail.restore === true, detail.cwd)
})
async function reconnect(id: string): Promise<void> {
  if (opening) return
  opening = true
  views.get(id)?.setStatus('Reconnecting…')
  await refreshSessions()
  opening = false
  const view = views.get(id)
  if (view && !view.ended) view.connect()
  else view?.setStatus('Session ended.')
}
setInterval(() => { if (!document.hidden) void refreshSessions() }, POLL_MS)
if (restoreRequested(location)) void openTerminal(true)
else void refreshSessions().then(restoreSplit)
