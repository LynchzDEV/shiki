import { disconnectRefusal } from '../server/connectors/disconnect-rule'
import { plural, strings } from './bot-fields'
import { readFeed, spirit, type BotLook, type PickerBot } from './bot-picker'
import { MEMBERS, ROLE_NAME, button, el, openConnectDialog, openSignedOutDialog, shortName, svg, type Member } from './connect-dialog'
import { openFailingDialog, openServerDialog, toolsSummary, type McpServer } from './mcp-dialog'
import { me, people, seesEveryone, type Person } from './people'
import { readProjectList, type ProjectInfo } from './projects-dialog'
import { signInSettings } from './sign-in-settings'
import { PHONE_QUERY, deleteJson, errorText, getJson, putJson, readArray, readNumber, readRecord, stored, store, type ApiResult, type JsonRecord } from './shared'
import { createUndoToast, type UndoToast } from './undo-toast'

type Access = 'allowed' | 'ask' | 'off'
type Role = 'admin' | Member
type Tab = 'role' | 'connectors' | 'mcp'
type Tool = { id: string; name: string; tone: string; icon?: string; mono?: string; sub?: string; app?: string }
type ConnectorCard = { id: string; name: string; tone: string; status: 'connected' | 'signed-out' | 'not-connected'; as: string | null; what: string; failedAt: number | null; rows: Array<{ row: string; access: JsonRecord }>; bots: Array<{ id: string; look: BotLook }> }
type Cell = { kind: 'always' } | { kind: 'locked'; why: string } | { kind: 'projects' } | { kind: 'pick'; choices: Access[] }
type Open = { role: Member; tool: string }
type ToolPlugin = { id: string; name: string; tools: string[] }
type Status = 'loading' | 'ready' | 'failed'

const COULD_NOT_SAVE = 'Couldn’t save. Nothing changed.'
const COULD_NOT_LOAD = 'Couldn’t load Tools and access.'
const NO_PROJECTS = 'None: the role can’t read any project.'
const PEOPLE: Record<Role, number> = { admin: 1, biz: 0, po: 0, dev: 0 }
const STATE: Record<Access | 'always', { label: string; icon: string }> = {
  allowed: { label: 'Allowed', icon: 'check-icon' },
  ask: { label: 'Asks first', icon: 'bell-icon' },
  off: { label: 'Off', icon: 'close-icon' },
  always: { label: 'Always', icon: 'lock-icon' },
}
const CONNECTOR_ICON = 'link-icon'
const BASE_GROUPS: Array<[string, Tool[]]> = [
  ['Files and commands', [
    { id: 'read', name: 'Read projects', tone: 'mint', icon: 'eye-icon' },
    { id: 'edit', name: 'Edit projects and run commands', tone: 'peach', icon: 'terminal-icon', sub: 'Shows as Full access' },
    { id: 'terminal', name: 'Terminal', tone: 'lilac', icon: 'terminal-icon', sub: 'Raw Claude Code or Codex' },
  ]],
  ['Research', [{ id: 'web', name: 'Web search and pages', tone: 'sky', icon: 'search-icon' }]],
  ['Connectors', [
    { id: 'slack-read', name: 'Slack · read', tone: 'sakura', icon: CONNECTOR_ICON, sub: 'Channels you’re in', app: 'slack' },
    { id: 'slack-post', name: 'Slack · post', tone: 'sakura', icon: CONNECTOR_ICON, sub: 'Send messages', app: 'slack' },
    { id: 'drive', name: 'Google Drive', tone: 'mint', icon: CONNECTOR_ICON, sub: 'Shared drives', app: 'drive' },
    { id: 'clickup', name: 'ClickUp', tone: 'lilac', icon: CONNECTOR_ICON, sub: 'Tasks and docs', app: 'clickup' },
    { id: 'github', name: 'GitHub', tone: 'paper', icon: CONNECTOR_ICON, sub: 'Issues and PRs', app: 'github' },
  ]],
]
const TONES = ['sky', 'peach', 'lilac', 'mint', 'sakura']
const STATUS_LINE = { connected: 'Connected as', 'signed-out': 'Needs signing in again', 'not-connected': 'Not connected' }
const OWNER: Record<string, string> = { preset: 'Preset', general: 'General bot', personal: 'You' }

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const section = (): HTMLElement => $('tools-access')
const page = (): HTMLElement => section().querySelector<HTMLElement>('.ta-page')!
const phone = matchMedia(PHONE_QUERY)

let policy: JsonRecord = {}
let feed: PickerBot[] = []
let connectors: ConnectorCard[] = []
let servers: McpServer[] = []
let plugins: ToolPlugin[] = []
let names = new Map<string, Person>()
let projects: ProjectInfo[] = []
let tab: Tab = 'role'
let landing: Tab | null = null
let phoneRole: Role = 'biz'
let open: Open | null = null
let shownProjects: string[] = []
let loading = 0
let status: Status = 'loading'
let undo: UndoToast | null = null
let writes: Promise<unknown> = Promise.resolve()
let confirmed: (() => void) | null = null

const serverTool = (server: McpServer, index: number): Tool => ({ id: `mcp:${server.id}`, name: server.name, tone: TONES[index % TONES.length]!, mono: server.name.charAt(0).toUpperCase(), sub: toolsSummary(server.tools), app: `mcp:${server.id}` })
const pluginTool = (plugin: ToolPlugin, index: number): Tool => ({ id: `plugin:${plugin.id}`, name: plugin.name, tone: TONES[index % TONES.length]!, mono: plugin.name.charAt(0).toUpperCase(), sub: toolsSummary(plugin.tools), app: `plugin:${plugin.id}` })
const groups = (): Array<[string, Tool[]]> => [
  ...BASE_GROUPS,
  ...(servers.length > 0 ? [['MCP servers', servers.map(serverTool)] as [string, Tool[]]] : []),
  ...(plugins.length > 0 ? [['Plugins', plugins.map(pluginTool)] as [string, Tool[]]] : []),
]
const allTools = (): Tool[] => groups().flatMap(([, tools]) => tools)
const toolOf = (id: string): Tool => allTools().find(tool => tool.id === id)!
const rolePolicy = (role: Member): JsonRecord => readRecord(policy[role])
const readProjects = (role: Member): string[] => strings(rolePolicy(role).readProjects)
const projectName = (id: string): string => projects.find(project => project.id === id)?.name ?? id
const accessOf = (role: Member, tool: string): Access => {
  const value = toolOf(tool)?.app === undefined ? rolePolicy(role)[tool] : readRecord(rolePolicy(role).apps)[tool]
  return value === 'allowed' || value === 'ask' ? value : 'off'
}
const uses = (bot: PickerBot, tool: string): boolean => bot.unavailable === null && (tool === 'read' ? bot.tools.read || bot.tools.edit : tool === 'web' ? bot.tools.web : bot.apps.includes(toolOf(tool)?.app ?? ''))
const KIND_ORDER = Object.keys(OWNER)
const ownerLabel = (bot: PickerBot): string => bot.kind === 'personal' && !bot.mine ? names.get(bot.ownerId)?.name ?? 'Removed person' : OWNER[bot.kind] ?? 'Preset'
const rolesOf = (bot: PickerBot): string[] => bot.kind === 'personal' ? feed.find(entry => entry.id === bot.presetId)?.roles ?? [] : bot.roles
const affected = (role: Member, tool: string): PickerBot[] => feed.filter(bot => rolesOf(bot).includes(role) && uses(bot, tool)).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
const rolesWith = (rows: string[]): Member[] => MEMBERS.filter(role => rows.some(row => accessOf(role, row) !== 'off'))
const marked = (element: HTMLElement, key: string, value: string): HTMLElement => { element.dataset[key] = value; return element }
const roleChips = (roles: Member[]): HTMLElement[] => roles.map(role => marked(el('span', 'ta-rchip', ROLE_NAME[role]), 'role', role))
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
  return { kind: 'pick', choices: ['allowed', 'ask', 'off'] }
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
    const granted = readProjects(role as Member)
    element = el('button', 'ta-projects', ...(granted.length === 0 ? [el('span', 'ta-chip', 'None')] : granted.map(id => el('span', 'ta-project', svg('folder-icon'), projectName(id)))))
    if (granted.length === 0) element.title = NO_PROJECTS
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
  const rows = groups().flatMap(([label, tools]) => [el('div', 'ta-group-label', label), ...tools.map(tool => {
    const row = el('div', 'ta-grid ta-row', el('span', 'ta-tool', tile(tool, 'ta-tile'), toolText(tool)), ...roles.map(role => el('span', 'ta-cell', ...(status === 'ready' ? [cellElement(role, tool)] : []))))
    row.dataset.tool = tool.id
    return row
  })])
  return busy(el('div', 'ta-card ta-matrix', head, ...rows, el('div', 'ta-foot', 'Changes apply from each bot’s next message. A bot that loses a tool shows it off, with the reason, on its settings page.')))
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
  const rows = allTools().map(tool => {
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
  const granted = readProjects(role)
  return granted.length === 0 ? chip('span', 'off', 'None') : chip('span', 'allowed', granted.map(projectName).join(', '), 'folder-icon')
}

function connectorCard(card: ConnectorCard): HTMLElement {
  const more = button('ta-more', () => openCardMenu(more, cardActions(card)), svg('more-icon'))
  more.setAttribute('aria-label', `${card.name} options`)
  more.setAttribute('aria-haspopup', 'menu')
  const tile = el('span', 'ta-connector-tile', svg(CONNECTOR_ICON))
  tile.style.setProperty('--tone', `var(--tone-${card.tone})`)
  const chip = el(card.status === 'signed-out' ? 'button' : 'span', 'ta-status', el('i', ''), card.status === 'connected' ? `${STATUS_LINE.connected} ${card.as ?? ''}`.trim() : STATUS_LINE[card.status])
  chip.dataset.status = card.status
  if (card.status === 'signed-out') Object.assign(chip, { type: 'button', onclick: () => openSignedOutDialog(card, () => startConnect(card)) })
  const count = card.bots.length
  const used = count === 0 ? 'No bots yet' : card.status === 'signed-out' ? `${plural(count, 'bot')} can’t ${card.id === 'drive' ? 'read' : 'use'} ${shortName(card.name)}` : usedLine(count)
  const action = card.status === 'connected' ? [] : [button('ta-connect', () => startConnect(card), card.status === 'signed-out' ? 'Sign in' : 'Connect')]
  const element = el('div', 'ta-connector',
    el('div', 'ta-connector-top', tile, el('span', 'ta-connector-text', el('strong', 'ta-connector-name', card.name), el('span', 'ta-connector-what', card.what || 'Not connected')), more),
    chip,
    el('div', 'ta-allowed', el('span', '', 'Allowed for'), ...roleChips(rolesWith(card.rows.map(row => row.row)))),
    el('div', 'ta-connector-foot', el('span', 'ta-spirits', ...card.bots.slice(0, 3).map(bot => el('span', '', spirit(bot.look, 24)))), el('span', 'ta-used', used), ...action))
  element.dataset.connector = card.id
  element.dataset.status = card.status
  return element
}

function cardActions(card: ConnectorCard): HTMLElement[] {
  if (card.status === 'not-connected') return [button('', () => startConnect(card), 'Connect')]
  const refusal = disconnectRefusal(card.id)
  return [button('', () => startConnect(card), 'Sign in again'), refusal === null ? button('', () => confirmDisconnect(card), 'Disconnect') : el('p', 'ta-card-note', refusal)]
}

function openCardMenu(anchor: HTMLElement, items: HTMLElement[]): void {
  closeCardMenu()
  const menu = el('div', 'popover ta-card-menu', ...(items.length > 0 ? items : [el('span', 'ta-picker-empty', 'Every connector is connected.')]))
  menu.setAttribute('role', 'menu')
  for (const item of items.filter(entry => entry.tagName === 'BUTTON')) {
    item.classList.add('row')
    item.setAttribute('role', 'menuitem')
    item.addEventListener('click', closeCardMenu)
  }
  menu.addEventListener('keydown', (event) => { if (event.key === 'Escape') { closeCardMenu(); anchor.focus() } })
  anchor.parentElement!.append(menu)
  anchor.setAttribute('aria-expanded', 'true')
  items[0]?.focus()
}

function closeCardMenu(): void {
  section().querySelector('.ta-card-menu')?.remove()
  section().querySelector('[aria-haspopup="menu"][aria-expanded="true"]:is(.ta-more, .ta-add)')?.setAttribute('aria-expanded', 'false')
}

function startConnect(card: ConnectorCard): void {
  if (card.id === 'clickup') dispatchEvent(new CustomEvent('quiet:show', { detail: 'marketplace' }))
  else openConnectDialog(card, () => void load())
}

function confirmDisconnect(card: ConnectorCard): void {
  const github = card.id === 'github' ? ' Delete the token on GitHub too: Settings → Developer settings → Fine-grained tokens.' : ''
  const bots = card.bots.flatMap(entry => feed.filter(bot => bot.id === entry.id))
  ask({ id: card.id, name: card.name, tone: card.tone, icon: CONNECTOR_ICON }, `Disconnect ${card.name}?`, `Bots that use it lose it from their next message.${github}`, bots, 'Disconnect', null, () => void disconnect(card))
}

async function disconnect(card: ConnectorCard): Promise<void> {
  const result = await deleteJson(`/api/connectors/${encodeURIComponent(card.id)}`)
  if (!result.ok) dispatchEvent(new CustomEvent('quiet:toast', { detail: errorText(result) }))
  await load()
}

function mcpRow(server: McpServer, index: number): HTMLElement {
  const tool = serverTool(server, index)
  const failing = server.lastError !== null
  const row = button('ta-mcp-row', () => failing ? openFailingDialog(server, tileOf(tool), failingRole(tool.id), () => void load()) : openServerDialog(server, tileOf(tool), () => void load()),
    tile(tool, 'ta-tile'),
    el('span', 'ta-tool-text', el('span', 'ta-mcp-name', server.name), el('span', 'ta-mcp-tools', toolsSummary(server.tools))),
    el('code', '', server.line),
    marked(el('span', 'ta-status', el('i', ''), server.status), 'status', failing ? 'failing' : 'running'),
    el('span', 'ta-rchips', ...roleChips(rolesWith([tool.id]))))
  row.dataset.server = server.id
  return row
}

const tileOf = (tool: Tool) => ({ tone: tool.tone, mono: tool.mono ?? '' })
const failingRole = (row: string): string => {
  const first = rolesWith([row])[0]
  return first === undefined ? 'Bots' : ROLE_NAME[first]
}

function mcpSection(): HTMLElement {
  return el('div', 'ta-mcp', el('strong', '', 'MCP servers'), servers.length === 0 ? el('p', 'ta-mcp-empty', 'No MCP servers yet.') : el('div', 'ta-card ta-mcp-table', ...servers.map(mcpRow)))
}

function connectorsTab(): HTMLElement[] {
  const browse = button('ta-browse', () => dispatchEvent(new CustomEvent('quiet:show', { detail: 'marketplace' })), svg('store-icon'), el('span', 'ta-browse-name', 'Browse marketplace'), el('span', 'ta-browse-desc', 'More connectors and MCP servers, ready to add.'))
  return [el('p', 'ta-shared-label', 'Shared (server use and team mode off)'), el('div', 'ta-connectors', ...connectors.map(connectorCard), browse), signInSettings(), mcpSection()]
}

function head(): HTMLElement {
  const add = (id: string, iconId: string, label: string, run: (self: HTMLButtonElement) => void): HTMLButtonElement => {
    const element = button('ta-add', () => run(element), svg(iconId), label)
    element.id = id
    element.disabled = status !== 'ready'
    return element
  }
  const chooser = add('ta-add-connector', 'link-icon', 'Add connector', (self) => openCardMenu(self, connectors.filter(card => card.status === 'not-connected').map(card => {
    const face = el('span', 'ta-tile', svg(CONNECTOR_ICON))
    face.style.setProperty('--tone', `var(--tone-${card.tone})`)
    return button('', () => startConnect(card), face, card.name)
  })))
  chooser.setAttribute('aria-haspopup', 'menu')
  return el('div', 'ta-top', el('h1', '', 'Tools and access'), chooser, add('ta-add-mcp', 'plus-icon', 'Add MCP server', () => openServerDialog(null, { tone: 'lilac', mono: '+' }, () => void load())))
}

function tabs(): HTMLElement {
  const counts: Record<Tab, number | null> = { role: null, connectors: connectors.length, mcp: servers.length }
  const list = el('div', 'ta-tabs', ...([['role', 'By role'], ['connectors', 'Connectors'], ['mcp', 'MCP servers']] as Array<[Tab, string]>).map(([id, label]) => {
    const count = status === 'ready' ? counts[id] : null
    const element = button('', () => { tab = id; closeMenu(false); render() }, label, ...(count === null ? [] : [' ', el('span', '', String(count))]))
    element.setAttribute('role', 'tab')
    element.setAttribute('aria-selected', String(id === tab))
    return element
  }))
  list.setAttribute('role', 'tablist')
  list.setAttribute('aria-label', 'Tools and access')
  return list
}

function render(): void {
  const body = status === 'failed' ? [failure()] : tab === 'role' ? (phone.matches ? phoneMatrix() : [matrix()]) : tab === 'connectors' ? connectorsTab() : [mcpSection()]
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
  const allowed = at.tool === 'slack-post' ? 'Posting always asks first.' : at.tool === 'clickup' || at.tool === 'github' ? 'Bots read without asking. Writing still asks.' : 'Bots can use it without asking.'
  const desc: Record<Access, string> = { allowed, ask: 'The person approves each use in the chat.', off: `${role} bots can’t use it.` }
  const items = choices.map(access => {
    const item = button('ta-choice', () => void pick(at, access), el('span', 'ta-choice-tile', svg(STATE[access].icon)), el('span', 'ta-choice-text', el('span', 'ta-menu-label', STATE[access].label), el('span', 'ta-menu-desc', desc[access])), el('span', 'ta-choice-check', ...(access === current ? [svg('check-icon')] : [])))
    item.dataset.state = access
    item.disabled = at.tool === 'slack-post' && access === 'allowed'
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
  const candidates = [...new Set([...projects.map(project => project.id), ...shownProjects, ...chosen])]
  const items = candidates.map(id => {
    const on = chosen.includes(id)
    const item = button('ta-check', () => void toggleProject(at.role, id), el('span', 'cfg-box', ...(on ? [svg('check-icon')] : [])), projectName(id))
    item.dataset.project = id
    item.title = projects.find(project => project.id === id)?.description ?? ''
    item.setAttribute('role', 'menuitemcheckbox')
    item.setAttribute('aria-checked', String(on))
    return item
  })
  return el('div', 'popover ta-menu ta-picker', el('span', 'ta-picker-title', 'Pick which projects the role may read.'), ...(items.length > 0 ? items : [el('span', 'ta-picker-empty', 'No projects yet. Make them in a bot’s settings.')]))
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

function showUndo(at: Open, access: Access, before: Access): void {
  undo?.show(`${toolOf(at.tool).name} set to ${STATE[access].label} for ${ROLE_NAME[at.role]}.`, () => {
    focusCell(at)
    if (turnsOnTerminal(at, before)) confirmTerminal(at, () => void save(at, before, null))
    else void save(at, before, null)
  })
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
    const [title, text] = at.tool === 'slack-post'
      ? [`Turn off Slack posting for ${ROLE_NAME[at.role]}?`, 'These bots stop posting from their next message. They can still read Slack.']
      : [`Turn off ${tool.name} for ${ROLE_NAME[at.role]}?`, 'These bots lose it from their next message. Their chats keep working without it.']
    ask(tool, title, text, using, 'Turn off', at, () => void save(at, access, before))
    return
  }
  await save(at, access, before)
}

const turnsOnTerminal = (at: Open, access: Access): boolean => at.tool === 'terminal' && access === 'allowed'

function confirmTerminal(at: Open, run: () => void): void {
  ask(toolOf('terminal'), 'Turn on terminals for Dev?', 'A Dev terminal can read everything on this machine, including other people’s chats, saved secrets and the API token.', [], 'Turn on', at, run)
}

function ask(tool: Tool, title: string, text: string, bots: PickerBot[], go: string, at: Open | null, run: () => void): void {
  const dialog = $<HTMLDialogElement>('ta-confirm')
  const face = dialog.querySelector<HTMLElement>('.ta-confirm-tile')!
  face.replaceChildren(tool.icon ? svg(tool.icon) : tool.mono ?? '')
  face.style.setProperty('--tone', `var(--tone-${tool.tone})`)
  $('ta-confirm-head').textContent = title
  $('ta-confirm-body').textContent = text
  dialog.querySelector('.cfg-confirm-list')!.replaceChildren(...bots.map(bot => el('div', 'cfg-confirm-row', spirit(bot.look, 26), el('span', '', bot.name), el('span', 'cfg-confirm-owner', ownerLabel(bot)))))
  $('ta-confirm-go').textContent = go
  confirmed = run
  dialog.dataset.cell = at === null ? '' : `${at.role}:${at.tool}`
  dialog.showModal()
  $('ta-confirm-cancel').focus()
}

async function toggleProject(role: Member, id: string): Promise<void> {
  const on = !readProjects(role).includes(id)
  const landed = await write(accepted => {
    const chosen = strings(readRecord(accepted[role]).readProjects)
    return { role, readProjects: on ? (chosen.includes(id) ? chosen : [...chosen, id]) : chosen.filter(entry => entry !== id) }
  })
  if (landed) keepFocus(render)
}

async function load(): Promise<void> {
  const mine = ++loading
  status = 'loading'
  render()
  const [policy_, bots_, projects_, connectors_, servers_, plugins_] = await Promise.all([writes.then(() => getJson('/api/policy')), getJson('/api/bots'), getJson('/api/projects'), getJson('/api/connectors'), getJson('/api/mcp'), getJson('/api/plugins')])
  if (mine !== loading) return
  if (seesEveryone(await me())) names = await people()
  if (mine !== loading) return
  const bots = bots_.ok ? readFeed(bots_.data) : null
  if (hasPolicy(policy_) && bots !== null && projects_.ok && connectors_.ok && servers_.ok) {
    policy = readRecord(policy_.data.policy)
    feed = bots.bots
    projects = readProjectList(projects_.data)
    connectors = readArray(connectors_.data.connectors).map(readConnector)
    servers = readArray(servers_.data.servers).map(readServer)
    plugins = plugins_.ok ? readToolPlugins(readArray(plugins_.data.plugins)) : []
    status = 'ready'
  } else status = 'failed'
  render()
  if (status === 'ready') showNewFailure()
}

const text = (value: unknown): string => typeof value === 'string' ? value : ''
const readConnector = (raw: JsonRecord): ConnectorCard => ({
  id: text(raw.id), name: text(raw.name), tone: text(raw.tone) || 'paper',
  status: raw.status === 'connected' || raw.status === 'signed-out' ? raw.status : 'not-connected',
  as: typeof raw.as === 'string' ? raw.as : null, what: text(raw.what), failedAt: readNumber(raw.failedAt),
  rows: readArray(raw.rows).map(row => ({ row: text(row.row), access: readRecord(row.access) })),
  bots: readArray(raw.bots).map(bot => ({ id: text(bot.id), look: { kind: text(readRecord(bot.look).kind) || 'mochi', palette: text(readRecord(bot.look).palette) || 'paper' } })),
})
const readServer = (raw: JsonRecord): McpServer => ({
  id: text(raw.id), name: text(raw.name), line: text(raw.line), tools: readArray(raw.tools).map(tool => text(tool.name)),
  lastOk: readNumber(raw.lastOk), lastError: typeof raw.lastError === 'string' ? raw.lastError : null, status: text(raw.status),
})
const readToolPlugins = (raw: JsonRecord[]): ToolPlugin[] => raw
  .filter(plugin => plugin.enabled === true && readArray(plugin.tools).length > 0)
  .map(plugin => ({ id: text(plugin.id), name: text(plugin.name) || text(plugin.id), tools: readArray(plugin.tools).map(tool => text(tool.name)) }))
const seenKey = (card: ConnectorCard): string => `skd.ta.signedOut.${card.id}`

function showNewFailure(): void {
  const fresh = connectors.find(card => card.status === 'signed-out' && card.failedAt !== null && stored(seenKey(card)) !== String(card.failedAt))
  if (fresh === undefined) return
  store(seenKey(fresh), String(fresh.failedAt))
  openSignedOutDialog(fresh, () => startConnect(fresh))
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
    undo?.hide()
    if ((event as CustomEvent<string>).detail !== 'tools-access') { $('open-connectors').removeAttribute('aria-current'); return }
    tab = wanted ?? 'role'
    phoneRole = 'biz'
    queueMicrotask(() => void load())
  })
  document.addEventListener('pointerdown', (event) => {
    if (!(event.target as Element).closest('.ta-card-menu, .ta-more, .ta-add')) closeCardMenu()
    if (open === null) return
    const target = event.target as Element
    if (!target.closest('.ta-menu, #ta-sheet') && target.closest('[data-cell]') !== cellNode(open)) closeMenu(false)
  })
  undo = createUndoToast($('ta-toast'))
  sheet().addEventListener('click', (event) => { if (event.target === sheet()) closeMenu(true) })
  sheet().addEventListener('close', () => { if (open !== null) closeMenu(true) })
  phone.addEventListener('change', () => { closeMenu(false); if (!section().hidden) render() })
  const dialog = $<HTMLDialogElement>('ta-confirm')
  $('ta-confirm-cancel').onclick = () => dialog.close()
  $('ta-confirm-go').onclick = () => { const run = confirmed; confirmed = null; dialog.close(); run?.() }
  dialog.addEventListener('close', () => {
    confirmed = null
    const [role, tool] = (dialog.dataset.cell ?? '').split(/:(.*)/)
    if (role && tool) focusCell({ role: role as Member, tool })
  })
}
