import { plural, strings } from './bot-fields'
import { basename, icon, readFeed, spirit, tag, type PickerBot } from './bot-picker'
import { PHONE_QUERY, getJson, putJson, readRecord, reposIn, type ApiResult, type JsonRecord } from './shared'

type Access = 'allowed' | 'ask' | 'off'
type Member = 'biz' | 'po' | 'dev'
type Role = 'admin' | Member
type Tab = 'role' | 'connectors' | 'mcp'
type Tool = { id: string; name: string; tone: string; icon?: string; mono?: string; sub?: string }
type Cell = { kind: 'always' } | { kind: 'locked'; why: string } | { kind: 'projects' } | { kind: 'pick'; choices: Access[] }
type Open = { role: Member; tool: string }
type Status = 'loading' | 'ready' | 'failed'

const UNDO_MS = 8000
const NOT_YET = 'Not available yet.'
const COULD_NOT_SAVE = 'Couldn’t save. Nothing changed.'
const COULD_NOT_LOAD = 'Couldn’t load Tools and access.'
const NO_PROJECTS = 'None: the role can’t read any project.'
const MEMBERS: Member[] = ['biz', 'po', 'dev']
const ROLE_NAME: Record<Role, string> = { admin: 'Admin', biz: 'Biz', po: 'PO', dev: 'Dev' }
const PEOPLE: Record<Role, number> = { admin: 1, biz: 0, po: 0, dev: 0 }
const STATE: Record<Access | 'always', { label: string; icon: string }> = {
  allowed: { label: 'Allowed', icon: 'check-icon' },
  ask: { label: 'Asks first', icon: 'bell-icon' },
  off: { label: 'Off', icon: 'close-icon' },
  always: { label: 'Always', icon: 'lock-icon' },
}
const CONNECTOR_ICON = 'link-icon'
const GROUPS: Array<[string, Tool[]]> = [
  ['Files and commands', [
    { id: 'read', name: 'Read projects', tone: 'mint', icon: 'eye-icon' },
    { id: 'edit', name: 'Edit projects and run commands', tone: 'peach', icon: 'terminal-icon', sub: 'Shows as Full access' },
    { id: 'terminal', name: 'Terminal', tone: 'lilac', icon: 'terminal-icon', sub: 'Raw Claude Code or Codex' },
  ]],
  ['Research', [{ id: 'web', name: 'Web search and pages', tone: 'sky', icon: 'search-icon' }]],
  ['Connectors', [
    { id: 'slack-read', name: 'Slack · read', tone: 'sakura', icon: CONNECTOR_ICON, sub: 'Channels you’re in' },
    { id: 'slack-post', name: 'Slack · post', tone: 'sakura', icon: CONNECTOR_ICON, sub: 'Send messages' },
    { id: 'drive', name: 'Google Drive', tone: 'mint', icon: CONNECTOR_ICON, sub: 'Shared drives' },
    { id: 'clickup', name: 'ClickUp', tone: 'lilac', icon: CONNECTOR_ICON, sub: 'Tasks and docs' },
    { id: 'github', name: 'GitHub', tone: 'paper', icon: CONNECTOR_ICON, sub: 'Issues and PRs' },
  ]],
  ['MCP servers', [{ id: 'mcp', name: 'MCP servers', tone: 'peach', mono: 'M', sub: 'None added yet' }]],
]
const TOOLS = GROUPS.flatMap(([, tools]) => tools)
const CONNECTORS = ['Slack', 'Google Drive', 'ClickUp', 'GitHub']
const OWNER: Record<string, string> = { preset: 'Preset', general: 'General bot', personal: 'You' }

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const section = (): HTMLElement => $('tools-access')
const page = (): HTMLElement => section().querySelector<HTMLElement>('.ta-page')!
const phone = matchMedia(PHONE_QUERY)

let policy: JsonRecord = {}
let feed: PickerBot[] = []
let repos: string[] = []
let tab: Tab = 'role'
let landing: Tab | null = null
let phoneRole: Role = 'biz'
let open: Open | null = null
let shownProjects: string[] = []
let loading = 0
let status: Status = 'loading'
let scanning = false
let undoTimer = 0
let undoLeft = 0
let undoStarted = 0
const undoHolds = new Set<string>()
let writes: Promise<unknown> = Promise.resolve()
let confirmed: (() => void) | null = null

function el<K extends keyof HTMLElementTagNameMap>(name: K, className: string, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const element = tag(name, className)
  element.append(...children)
  return element
}

function svg(id: string): Element {
  const holder = tag('span', '')
  holder.innerHTML = icon(id)
  return holder.firstElementChild!
}

function button(className: string, run: () => void, ...children: Array<Node | string>): HTMLButtonElement {
  const element = el('button', className, ...children)
  element.type = 'button'
  element.onclick = run
  return element
}

const toolOf = (id: string): Tool => TOOLS.find(tool => tool.id === id)!
const rolePolicy = (role: Member): JsonRecord => readRecord(policy[role])
const readProjects = (role: Member): string[] => strings(rolePolicy(role).readProjects)
const accessOf = (role: Member, tool: string): Access => {
  const value = rolePolicy(role)[tool]
  return value === 'allowed' || value === 'ask' ? value : 'off'
}
const uses = (bot: PickerBot, tool: string): boolean => bot.unavailable === null && (tool === 'read' ? bot.tools.read || bot.tools.edit : tool === 'web' && bot.tools.web)
const KIND_ORDER = Object.keys(OWNER)
const affected = (role: Member, tool: string): PickerBot[] => feed.filter(bot => bot.roles.includes(role) && uses(bot, tool)).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
const usedLine = (count: number): string => count === 0 ? 'No bots yet' : `Used by ${plural(count, 'bot')}`
const tile = (tool: Tool, className: string): HTMLElement => {
  const element = el('span', className, tool.icon ? svg(tool.icon) : tool.mono ?? '')
  element.style.setProperty('--tone', `var(--tone-${tool.tone})`)
  return element
}

function cellOf(role: Role, tool: string): Cell {
  if (role === 'admin') return { kind: 'always' }
  if (tool === 'read') return { kind: 'projects' }
  if (tool === 'edit') return { kind: 'locked', why: 'Edit projects and run commands is admin only.' }
  if (tool === 'terminal') return role === 'dev' ? { kind: 'pick', choices: ['allowed', 'off'] } : { kind: 'locked', why: 'Terminals are for Dev only.' }
  if (tool === 'web') return { kind: 'pick', choices: ['allowed', 'ask', 'off'] }
  return { kind: 'locked', why: NOT_YET }
}

const opens = (spec: Cell): boolean => spec.kind === 'projects' || spec.kind === 'pick'

function chip<K extends 'span' | 'button'>(name: K, state: Access | 'always', label = STATE[state].label, iconId = STATE[state].icon): HTMLElementTagNameMap[K] {
  const element = el(name, 'ta-chip', svg(iconId), label)
  element.dataset.state = state
  return element
}

function cellElement(role: Role, tool: Tool): HTMLElement {
  const spec = cellOf(role, tool.id)
  const key = `${role}:${tool.id}`
  let element: HTMLElement
  if (spec.kind === 'always') element = chip('span', 'always')
  else if (spec.kind === 'locked') {
    element = chip('span', 'off')
    element.title = spec.why
    element.setAttribute('aria-disabled', 'true')
  } else if (spec.kind === 'projects') {
    const projects = readProjects(role as Member)
    element = el('button', 'ta-projects', ...(projects.length === 0 ? [el('span', 'ta-chip', 'None')] : projects.map(path => el('span', 'ta-project', svg('folder-icon'), basename(path)))))
    if (projects.length === 0) element.title = NO_PROJECTS
  } else element = chip('button', accessOf(role as Member, tool.id))
  element.dataset.cell = key
  if (opens(spec)) {
    (element as HTMLButtonElement).type = 'button'
    element.setAttribute('aria-haspopup', 'menu')
    element.setAttribute('aria-expanded', 'false')
    element.setAttribute('aria-label', `${tool.name} for ${ROLE_NAME[role]}`)
    element.onclick = () => toggleMenu({ role: role as Member, tool: tool.id })
  }
  return element
}

function toolText(tool: Tool): HTMLElement {
  const count = status === 'ready' && (tool.id === 'read' || tool.id === 'web') ? feed.filter(bot => uses(bot, tool.id)).length : null
  return el('span', 'ta-tool-text', el('span', 'ta-tool-name', tool.name), el('span', 'ta-tool-sub', count === null ? tool.sub ?? '' : usedLine(count)))
}

function matrix(): HTMLElement {
  const roles: Role[] = ['admin', ...MEMBERS]
  const head = el('div', 'ta-grid ta-head', el('span', 'ta-col', 'Tool'), ...roles.map(role => {
    const name = el('span', 'ta-role', ROLE_NAME[role], ...(PEOPLE[role] > 0 ? [el('span', '', String(PEOPLE[role]))] : []))
    name.dataset.role = role
    return name
  }))
  const groups = GROUPS.flatMap(([label, tools]) => [el('div', 'ta-group-label', label), ...tools.map(tool => {
    const row = el('div', 'ta-grid ta-row', el('span', 'ta-tool', tile(tool, 'ta-tile'), toolText(tool)), ...roles.map(role => el('span', 'ta-cell', ...(status === 'ready' ? [cellElement(role, tool)] : []))))
    row.dataset.tool = tool.id
    return row
  })])
  return busy(el('div', 'ta-card ta-matrix', head, ...groups, el('div', 'ta-foot', 'Changes apply from each bot’s next message. A bot that loses a tool shows it off, with the reason, on its settings page.')))
}

function busy(card: HTMLElement): HTMLElement {
  if (status === 'loading') card.setAttribute('aria-busy', 'true')
  return card
}

function failure(): HTMLElement {
  const note = el('div', 'bot-note', el('span', 'bot-note-icon', svg('mk-refresh')), el('span', '', el('span', 'bot-note-head', COULD_NOT_LOAD)), button('bot-note-action', () => void load(), svg('mk-refresh'), 'Try again'))
  note.dataset.tone = 'error'
  note.setAttribute('role', 'alert')
  return el('div', 'ta-card ta-failed', note)
}

function phoneMatrix(): HTMLElement[] {
  const picker = el('div', 'ta-pick-role', ...(['admin', ...MEMBERS] as Role[]).map(role => {
    const pick = button('', () => { phoneRole = role; closeMenu(false); render() }, ROLE_NAME[role])
    pick.dataset.role = role
    pick.setAttribute('aria-pressed', String(role === phoneRole))
    return pick
  }))
  picker.setAttribute('role', 'group')
  picker.setAttribute('aria-label', 'Role')
  const rows = TOOLS.map(tool => {
    if (status !== 'ready') return el('div', 'ta-prow', tile(tool, 'ta-tile'), el('span', 'ta-prow-name', tool.name))
    const desk = cellElement(phoneRole, tool)
    const tappable = opens(cellOf(phoneRole, tool.id))
    const row = tappable ? desk : el('div', '')
    row.className = 'ta-prow'
    row.replaceChildren(tile(tool, 'ta-tile'), el('span', 'ta-prow-name', tool.name), phoneChip(phoneRole, tool, desk))
    row.dataset.tool = tool.id
    if (!tappable) { row.title = desk.title; if (desk.hasAttribute('aria-disabled')) row.setAttribute('aria-disabled', 'true') }
    return row
  })
  return [picker, busy(el('div', 'ta-card ta-prows', ...rows))]
}

function phoneChip(role: Role, tool: Tool, desk: HTMLElement): HTMLElement {
  if (role === 'admin' || tool.id !== 'read') return chip('span', (desk.dataset.state ?? 'off') as Access | 'always')
  const projects = readProjects(role)
  return projects.length === 0 ? chip('span', 'off', 'None') : chip('span', 'allowed', projects.map(basename).join(', '), 'folder-icon')
}

function connectorCard(name: string): HTMLElement {
  const more = button('ta-more', () => {}, svg('more-icon'))
  more.disabled = true
  more.title = NOT_YET
  more.setAttribute('aria-label', `${name} options`)
  const connect = button('ta-connect', () => {}, 'Connect')
  connect.disabled = true
  connect.title = NOT_YET
  return el('div', 'ta-connector',
    el('div', 'ta-connector-top', el('span', 'ta-connector-tile', svg(CONNECTOR_ICON)), el('span', 'ta-connector-text', el('strong', 'ta-connector-name', name), el('span', 'ta-connector-what', 'Not connected')), more),
    el('span', 'ta-status', el('i', ''), 'Not connected'),
    el('div', 'ta-allowed', el('span', '', 'Allowed for')),
    el('div', 'ta-connector-foot', el('span', 'ta-used', 'No bots yet'), connect))
}

function mcpSection(): HTMLElement {
  return el('div', 'ta-mcp', el('strong', '', 'MCP servers'), el('p', 'ta-mcp-empty', 'No MCP servers yet.'))
}

function connectors(): HTMLElement[] {
  const browse = button('ta-browse', () => dispatchEvent(new CustomEvent('quiet:show', { detail: 'marketplace' })), svg('store-icon'), el('span', 'ta-browse-name', 'Browse marketplace'), el('span', 'ta-browse-desc', 'More connectors and MCP servers, ready to add.'))
  return [el('div', 'ta-connectors', ...CONNECTORS.map(connectorCard), browse), mcpSection()]
}

function head(): HTMLElement {
  const add = (id: string, iconId: string, label: string): HTMLButtonElement => {
    const element = button('ta-add', () => {}, svg(iconId), label)
    element.id = id
    element.disabled = true
    element.title = NOT_YET
    return element
  }
  return el('div', 'ta-top', el('h1', '', 'Tools and access'), add('ta-add-connector', 'link-icon', 'Add connector'), add('ta-add-mcp', 'plus-icon', 'Add MCP server'))
}

function tabs(): HTMLElement {
  const list = el('div', 'ta-tabs', ...([['role', 'By role'], ['connectors', 'Connectors'], ['mcp', 'MCP servers']] as Array<[Tab, string]>).map(([id, label]) => {
    const element = button('', () => { tab = id; closeMenu(false); render() }, label)
    element.setAttribute('role', 'tab')
    element.setAttribute('aria-selected', String(id === tab))
    return element
  }))
  list.setAttribute('role', 'tablist')
  list.setAttribute('aria-label', 'Tools and access')
  return list
}

function render(): void {
  const body = tab === 'role' ? (status === 'failed' ? [failure()] : phone.matches ? phoneMatrix() : [matrix()]) : tab === 'connectors' ? connectors() : [mcpSection()]
  page().replaceChildren(head(), tabs(), ...body)
  page().dataset.tab = tab
  markFooter()
  if (open) attachMenu(open)
}

function markFooter(): void {
  const current = !section().hidden && tab === 'connectors'
  if (current) $('open-connectors').setAttribute('aria-current', 'page')
  else $('open-connectors').removeAttribute('aria-current')
}

const cellNode = (at: Open): HTMLElement | null => page().querySelector<HTMLElement>(`[data-cell="${at.role}:${at.tool}"]`)
const menuItems = (menu: Element): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')]

function menuKeys(menu: HTMLElement): void {
  menu.addEventListener('keydown', (event) => {
    const list = menuItems(menu)
    const at = list.indexOf(document.activeElement as HTMLElement)
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step !== 0) list[(at + step + list.length) % list.length]?.focus()
    else if (event.key === 'Home') list[0]?.focus()
    else if (event.key === 'End') list.at(-1)?.focus()
    else if (event.key === 'Escape') closeMenu(true)
    else if (event.key === 'Tab') { closeMenu(false); return }
    else return
    event.preventDefault()
  })
}

function choiceMenu(at: Open, choices: Access[]): HTMLElement {
  const current = accessOf(at.role, at.tool)
  const role = ROLE_NAME[at.role]
  const desc: Record<Access, string> = { allowed: 'Bots can use it without asking.', ask: 'The person approves each use in the chat.', off: `${role} bots can’t use it.` }
  const items = choices.map(access => {
    const item = button('ta-choice', () => void pick(at, access), el('span', 'ta-choice-tile', svg(STATE[access].icon)), el('span', 'ta-choice-text', el('span', 'ta-menu-label', STATE[access].label), el('span', 'ta-menu-desc', desc[access])), el('span', 'ta-choice-check', ...(access === current ? [svg('check-icon')] : [])))
    item.dataset.state = access
    item.setAttribute('role', 'menuitemradio')
    item.setAttribute('aria-checked', String(access === current))
    return item
  })
  const using = affected(at.role, at.tool)
  const note = at.tool === 'terminal' ? [] : [el('div', 'ta-menu-note', ...(using.length > 0 ? [spirit(using[0]!.look, 22)] : []), el('span', '', using.length > 0 ? `Used by ${plural(using.length, `${role} bot`)}, including ${using[0]!.name}.` : `No ${role} bots use it yet.`))]
  return el('div', 'popover ta-menu', ...items, ...note)
}

function projectPicker(at: Open): HTMLElement {
  const chosen = readProjects(at.role)
  const candidates = [...new Set([...repos, ...shownProjects, ...chosen])].sort((a, b) => basename(a).localeCompare(basename(b)))
  const items = candidates.map(path => {
    const on = chosen.includes(path)
    const item = button('ta-check', () => void toggleProject(at.role, path), el('span', 'cfg-box', ...(on ? [svg('check-icon')] : [])), basename(path))
    item.dataset.path = path
    item.title = path
    item.setAttribute('role', 'menuitemcheckbox')
    item.setAttribute('aria-checked', String(on))
    return item
  })
  return el('div', 'popover ta-menu ta-picker', el('span', 'ta-picker-title', 'Pick which projects the role may read.'), ...(items.length > 0 || scanning ? items : [el('span', 'ta-picker-empty', 'No projects found.')]))
}

function attachMenu(at: Open): HTMLElement | null {
  section().querySelector('.ta-menu')?.remove()
  const cell = cellNode(at)
  if (cell === null) { open = null; return null }
  const spec = cellOf(at.role, at.tool)
  const menu = spec.kind === 'projects' ? projectPicker(at) : spec.kind === 'pick' ? choiceMenu(at, spec.choices) : null
  if (menu === null) { open = null; return null }
  const label = `${toolOf(at.tool).name} for ${ROLE_NAME[at.role]}`
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', label)
  menuKeys(menu)
  if (phone.matches) showSheet(menu, label)
  else cell.parentElement!.append(menu)
  cell.setAttribute('aria-expanded', 'true')
  return menu
}

function openMenu(at: Open): void {
  closeMenu(false)
  open = at
  shownProjects = readProjects(at.role)
  const menu = attachMenu(at)
  if (menu === null) return
  const items = menuItems(menu)
  ;(items.find(item => item.getAttribute('aria-checked') === 'true' && item.getAttribute('role') === 'menuitemradio') ?? items[0])?.focus()
}

const sheet = (): HTMLDialogElement => $<HTMLDialogElement>('ta-sheet')

function showSheet(menu: HTMLElement, label: string): void {
  sheet().setAttribute('aria-label', label)
  sheet().replaceChildren(menu)
  if (!sheet().open) sheet().showModal()
}

function closeMenu(refocus: boolean): void {
  const was = open
  open = null
  section().querySelector('.ta-menu')?.remove()
  if (sheet().open) sheet().close()
  if (was === null) return
  const cell = cellNode(was)
  cell?.setAttribute('aria-expanded', 'false')
  if (refocus) cell?.focus()
}

function toggleMenu(at: Open): void {
  if (open?.role === at.role && open.tool === at.tool) closeMenu(true)
  else openMenu(at)
}

function focusKey(element: HTMLElement | null): string | null {
  if (element?.closest('.ta-menu')) return element.dataset.path ? `.ta-menu [data-path="${CSS.escape(element.dataset.path)}"]` : element.dataset.state ? `.ta-menu [data-state="${element.dataset.state}"]` : null
  return element?.dataset.cell ? `[data-cell="${element.dataset.cell}"]` : null
}

function keepFocus(run: () => void): void {
  const key = focusKey(document.activeElement as HTMLElement | null)
  run()
  if (key) section().querySelector<HTMLElement>(key)?.focus()
}

function focusCell(at: Open): void {
  cellNode(at)?.focus()
}

const hasPolicy = (result: ApiResult): boolean => result.ok && typeof result.data.policy === 'object' && result.data.policy !== null

function failed(result: ApiResult): boolean {
  if (hasPolicy(result)) return false
  const message = result.status === 400 && typeof result.data.error === 'string' && result.data.error !== '' ? result.data.error : COULD_NOT_SAVE
  dispatchEvent(new CustomEvent('quiet:toast', { detail: message }))
  return true
}

function write(change: (accepted: JsonRecord) => JsonRecord): Promise<boolean> {
  const done = writes.then(async () => {
    const result = await putJson('/api/policy', change(policy))
    if (failed(result)) return false
    policy = readRecord(result.data.policy)
    return true
  })
  writes = done
  return done
}

async function save(at: Open, access: Access, before: Access | null): Promise<void> {
  if (!(await write(() => ({ role: at.role, tool: at.tool, access })))) return
  keepFocus(render)
  if (before !== null && status === 'ready') showUndo(at, access, before)
}

function hideUndo(): void {
  clearTimeout(undoTimer)
  undoHolds.clear()
  $('ta-toast').hidden = true
}

function runUndoTimer(ms: number): void {
  clearTimeout(undoTimer)
  undoLeft = ms
  undoStarted = Date.now()
  if (undoHolds.size === 0) undoTimer = window.setTimeout(hideUndo, ms)
}

function holdUndo(reason: 'hover' | 'focus', held: boolean): void {
  if ($('ta-toast').hidden) return
  if (held && undoHolds.size === 0) {
    clearTimeout(undoTimer)
    undoLeft = Math.max(0, undoLeft - (Date.now() - undoStarted))
  }
  if (held) undoHolds.add(reason)
  else if (undoHolds.delete(reason) && undoHolds.size === 0) runUndoTimer(undoLeft)
}

function showUndo(at: Open, access: Access, before: Access): void {
  const toast = $('ta-toast')
  toast.querySelector('span')!.textContent = `${toolOf(at.tool).name} set to ${STATE[access].label} for ${ROLE_NAME[at.role]}.`
  toast.hidden = false
  runUndoTimer(UNDO_MS)
  toast.querySelector('button')!.onclick = () => {
    hideUndo()
    focusCell(at)
    if (turnsOnTerminal(at, before)) confirmTerminal(at, () => void save(at, before, null))
    else void save(at, before, null)
  }
}

async function pick(at: Open, access: Access): Promise<void> {
  const before = accessOf(at.role, at.tool)
  closeMenu(true)
  if (access === before) return
  if (turnsOnTerminal(at, access)) {
    confirmTerminal(at, () => void save(at, access, before))
    return
  }
  const using = affected(at.role, at.tool)
  if (access === 'off' && using.length > 0) {
    const tool = toolOf(at.tool)
    ask(tool, `Turn off ${tool.name} for ${ROLE_NAME[at.role]}?`, 'These bots lose it from their next message. Their chats keep working without it.', using, 'Turn off', at, () => void save(at, access, before))
    return
  }
  await save(at, access, before)
}

const turnsOnTerminal = (at: Open, access: Access): boolean => at.tool === 'terminal' && access === 'allowed'

function confirmTerminal(at: Open, run: () => void): void {
  ask(toolOf('terminal'), 'Turn on terminals for Dev?', 'A Dev terminal can read everything on this machine, including other people’s chats, saved secrets and the API token.', [], 'Turn on', at, run)
}

function ask(tool: Tool, title: string, text: string, bots: PickerBot[], go: string, at: Open, run: () => void): void {
  const dialog = $<HTMLDialogElement>('ta-confirm')
  const face = dialog.querySelector<HTMLElement>('.ta-confirm-tile')!
  face.replaceChildren(tool.icon ? svg(tool.icon) : tool.mono ?? '')
  face.style.setProperty('--tone', `var(--tone-${tool.tone})`)
  $('ta-confirm-head').textContent = title
  $('ta-confirm-body').textContent = text
  dialog.querySelector('.cfg-confirm-list')!.replaceChildren(...bots.map(bot => el('div', 'cfg-confirm-row', spirit(bot.look, 26), el('span', '', bot.name), el('span', 'cfg-confirm-owner', OWNER[bot.kind] ?? 'Preset'))))
  $('ta-confirm-go').textContent = go
  confirmed = run
  dialog.dataset.cell = `${at.role}:${at.tool}`
  dialog.showModal()
  $('ta-confirm-cancel').focus()
}

async function toggleProject(role: Member, path: string): Promise<void> {
  const on = !readProjects(role).includes(path)
  const landed = await write(accepted => {
    const chosen = strings(readRecord(accepted[role]).readProjects)
    return { role, readProjects: on ? (chosen.includes(path) ? chosen : [...chosen, path]) : chosen.filter(entry => entry !== path) }
  })
  if (landed) keepFocus(render)
}

async function load(): Promise<void> {
  const mine = ++loading
  status = 'loading'
  repos = []
  scanning = true
  render()
  const folders = getJson('/api/chat/home').then(home => reposIn(home.ok && home.data.ok === true && typeof home.data.path === 'string' ? home.data.path : ''))
  const [policy_, bots_] = await Promise.all([writes.then(() => getJson('/api/policy')), getJson('/api/bots')])
  if (mine !== loading) return
  const bots = bots_.ok ? readFeed(bots_.data) : null
  if (hasPolicy(policy_) && bots !== null) {
    policy = readRecord(policy_.data.policy)
    feed = bots.bots
    status = 'ready'
  } else status = 'failed'
  render()
  const found = await folders
  if (mine !== loading || status !== 'ready') return
  repos = found
  scanning = false
  if (open !== null) keepFocus(() => attachMenu(open!))
}

export function initToolsAccess(): void {
  $('open-connectors').onclick = () => {
    landing = 'connectors'
    dispatchEvent(new CustomEvent('quiet:show', { detail: 'tools-access' }))
  }
  $('cfg-leave').addEventListener('close', () => queueMicrotask(() => { if (section().hidden) landing = null }))
  addEventListener('quiet:screen', (event) => {
    const wanted = landing
    landing = null
    closeMenu(false)
    hideUndo()
    if ((event as CustomEvent<string>).detail !== 'tools-access') { $('open-connectors').removeAttribute('aria-current'); return }
    tab = wanted ?? 'role'
    phoneRole = 'biz'
    queueMicrotask(() => void load())
  })
  document.addEventListener('pointerdown', (event) => {
    if (open === null) return
    const target = event.target as Element
    if (!target.closest('.ta-menu, #ta-sheet') && target.closest('[data-cell]') !== cellNode(open)) closeMenu(false)
  })
  const toast = $('ta-toast')
  toast.addEventListener('pointerenter', () => holdUndo('hover', true))
  toast.addEventListener('pointerleave', () => holdUndo('hover', false))
  toast.addEventListener('focusin', () => holdUndo('focus', true))
  toast.addEventListener('focusout', () => holdUndo('focus', false))
  sheet().addEventListener('click', (event) => { if (event.target === sheet()) closeMenu(true) })
  sheet().addEventListener('close', () => { if (open !== null) closeMenu(true) })
  phone.addEventListener('change', () => { closeMenu(false); if (!section().hidden) render() })
  const dialog = $<HTMLDialogElement>('ta-confirm')
  $('ta-confirm-cancel').onclick = () => dialog.close()
  $('ta-confirm-go').onclick = () => { const run = confirmed; confirmed = null; dialog.close(); run?.() }
  dialog.addEventListener('close', () => {
    confirmed = null
    const [role, tool] = (dialog.dataset.cell ?? '').split(':')
    if (role && tool) focusCell({ role: role as Member, tool })
  })
}
