import { CHARACTERS, COLOURS, DEFAULT_LIMITS, DESCRIPTION_MAX, INSTRUCTIONS_MAX, LIMIT_ROWS, MEMBER_ROLES, NAME_MAX, PERSONAL_FIELDS, REACHING, ROLE_NAMES, SECTIONS, STARTERS_MAX, STARTER_MAX, alwaysFull, offers, personalModels, changedKeys, clone, fieldsOf, listed, plural, roleNames, same, sectionLabel, sectionsOf, strings, text, type Fields, type Limits, type Provider, type RolePolicy, type Section, type Tool } from './bot-fields'
import { relativeTimeLong } from './outcome-strip'
import { POWER, icon, readFeed, spirit, tag, type PickerBot } from './bot-picker'
import { confirmRemoveBot, type BotConfigRequest, type BotConfigTarget } from './bots-screen'
import { toolsSummary } from './mcp-dialog'
import { openProjectsDialog, readProjectList, type ProjectInfo } from './projects-dialog'
import { PHONE_QUERY, deleteJson, getJson, postJson, providerIcon, providerName, putJson, readArray, readRecord, type ApiResult, type JsonRecord } from './shared'
import { baseEngine } from '../server/claude-account-name'
import { createTestChat } from './test-chat'
import { isAdmin, viewer } from './viewer'
import { openLookMaker, type MadeLook } from './look-maker'
import { readLook } from './spirit-shapes'

type App = { id: string; name: string; short: string; mono: string; tone: string; rows: string[]; writes: boolean; copy: [string, string] | null; why: string }

const SHIKIDAN_BOT_ID = 'shikidan'
const CONNECTOR_COPY: Record<string, [string, string]> = {
  slack: ['Read channels and post messages.', 'Read channels. Posting asks you first.'],
  drive: ['Read files in shared drives.', 'Read files shared with you.'],
  clickup: ['Read and create tasks.', 'Read tasks. Creating asks you first.'],
  github: ['Read issues and PRs, and comment.', 'Read issues and PRs. Commenting asks you first.'],
}
const WRITING_CONNECTORS = ['slack', 'clickup', 'github']
const MCP_TONES = ['sky', 'peach', 'lilac', 'mint', 'sakura']
const SIGNED_OUT = 'Signed out. Bots can’t use it until an admin signs in again.'
const PERSONAL_LOGIN = 'Each person uses their own login.'
const UNDO_MS = 8000
const SAVE_FAILED = 'Couldn’t save. Your changes are kept.'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

function el<K extends keyof HTMLElementTagNameMap>(name: K, className: string, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const element = tag(name, className)
  element.append(...children)
  return element
}

function button(className: string, label: string | Node, run: () => void): HTMLButtonElement {
  const element = el('button', className, label)
  element.type = 'button'
  element.onclick = run
  return element
}

function svg(id: string): HTMLElement {
  const holder = tag('span', '')
  holder.innerHTML = icon(id)
  return holder.firstElementChild as HTMLElement
}

function toggle(on: boolean, disabled: boolean, label: string, run: () => void): HTMLButtonElement {
  const element = button('cfg-switch', el('i', ''), run)
  element.setAttribute('role', 'switch')
  element.setAttribute('aria-checked', String(on))
  element.setAttribute('aria-label', label)
  element.disabled = disabled
  return element
}

function check(className: string, label: string, on: boolean, run: () => void): HTMLButtonElement {
  const box = el('span', 'cfg-box')
  if (on) box.innerHTML = icon('check-icon')
  const element = button(className, box, run)
  element.append(label)
  element.setAttribute('aria-pressed', String(on))
  return element
}


let feed: PickerBot[] = []
let providers: Provider[] = []
let policy: Record<string, RolePolicy> = {}
let apps: App[] = []
let home = ''
let projects: ProjectInfo[] = []
let chats = new Map<string, number>()
let loading = 0

let id: string | null = null
let presetId: string | null = null
let saved: Fields = fieldsOf({})
let goneProjects: string[] = []
let savedAt: string | null = null
let form: Fields = fieldsOf({})
let personal = false
let own = false
let readOnly = false
let myLooks: MadeLook[] = []
let loadFailed = false
let isNew = false
let saving = false
let nameError = ''
let notes: Partial<Record<keyof Limits, string>> = {}
let editing: number | null = null
let codexUndo: { fields: Fields; message: string } | null = null
let pendingLeave: (() => void) | null = null
let undoTimer = 0

const test = createTestChat($('test-chat'))
const phone = matchMedia(PHONE_QUERY)
const scroller = $('cfg-scroll')
const host = $<HTMLFieldSetElement>('cfg-form')
const failure = Object.assign(el('div', 'ta-card ta-failed cfg-failed'), { hidden: true })
scroller.prepend(failure)
const bots = (): PickerBot[] => feed.filter(bot => bot.usable)
const preset = (): PickerBot | undefined => feed.find(bot => bot.id === presetId)
const madeFrom = (): PickerBot[] => id === null ? [] : feed.filter(bot => bot.kind === 'personal' && bot.presetId === id)
const provider = (engine: string): Provider => {
  const listed = providers.find(entry => entry.id === engine) ?? providers.find(entry => entry.id === baseEngine(engine))
  return listed === undefined ? { id: engine, name: providerName(engine), models: [], live: false } : { ...listed, id: engine, name: providerName(engine) }
}
const sharedRoles = (): string[] => personal ? (preset()?.roles ?? []).filter(role => role !== 'admin') : own ? (isAdmin() ? [] : [viewer().role]) : form.roles.filter(role => role !== 'admin')
const chatsOf = (botId: string): number => chats.get(botId) ?? 0
const kindLabel = (): string => personal || own ? 'My bot' : form.kind === 'general' ? 'General bot' : 'Preset'
const saveLabel = (): string => personal || own ? 'Save bot' : form.kind === 'preset' ? 'Save preset' : 'Save'
const shown = (): boolean => !$('bot-config').hidden
const changes = (): Array<keyof Fields> => changedKeys(saved, form)
const dirty = (): boolean => changes().length > 0

function blockedBy(tool: Tool): string[] {
  return sharedRoles().filter(role => tool === 'edit' || policy[role]?.[tool] === 'off')
}

const appOff = (role: string, app: App): boolean => policy[role] !== undefined && app.rows.every(row => { const access = policy[role]!.apps?.[row]; return access !== 'allowed' && access !== 'ask' })
const appBlockedBy = (app: App): string[] => sharedRoles().filter(role => appOff(role, app))

function readApps(connectors: JsonRecord[], servers: JsonRecord[], plugins: JsonRecord[]): App[] {
  const fromConnectors = connectors.filter(card => card.personal === true || card.status === 'connected' || card.status === 'signed-out').map((card): App => {
    const appId = text(card.id)
    const known = CONNECTOR_COPY[appId]
    const copy = known === undefined || card.personal !== true ? known ?? null : [`${known[0]} ${PERSONAL_LOGIN}`, `${known[1]} ${PERSONAL_LOGIN}`] as [string, string]
    return { id: appId, name: text(card.name), short: text(card.name).replace(/^Google /, ''), mono: text(card.mono), tone: text(card.tone) || 'paper', rows: appId === 'slack' ? ['slack-read', 'slack-post'] : [appId], writes: WRITING_CONNECTORS.includes(appId), copy, why: card.personal !== true && card.status === 'signed-out' ? SIGNED_OUT : '' }
  })
  const fromServers = servers.map((server, index): App => {
    const tools = readArray(server.tools)
    const name = text(server.name)
    return { id: `mcp:${text(server.id)}`, name, short: name, mono: name.charAt(0).toUpperCase(), tone: MCP_TONES[index % MCP_TONES.length]!, rows: [`mcp:${text(server.id)}`], writes: tools.some(tool => tool.readOnly !== true), copy: [toolsSummary(tools.map(tool => text(tool.name))), toolsSummary(tools.map(tool => text(tool.name)))], why: typeof server.lastError === 'string' ? `Not responding: “${server.lastError}”` : '' }
  })
  const fromPlugins = plugins.filter(plugin => plugin.enabled === true && readArray(plugin.tools).length > 0).map((plugin, index): App => {
    const tools = readArray(plugin.tools)
    const name = text(plugin.name) || text(plugin.id)
    const summary = toolsSummary(tools.map(tool => text(tool.name)))
    return { id: `plugin:${text(plugin.id)}`, name, short: name, mono: name.charAt(0).toUpperCase(), tone: MCP_TONES[index % MCP_TONES.length]!, rows: [`plugin:${text(plugin.id)}`], writes: tools.some(tool => tool.readOnly !== true), copy: [summary, summary], why: '' }
  })
  return [...fromConnectors, ...fromServers, ...fromPlugins]
}

function cannotRead(projectId: string): string[] {
  return sharedRoles().filter(role => !(policy[role]?.readProjects ?? []).includes(projectId))
}

function errors(): Partial<Record<Section, true>> {
  if (readOnly) return {}
  const name = form.name.trim()
  return {
    ...(name === '' || name.length > NAME_MAX || nameError !== '' || form.description.length > DESCRIPTION_MAX ? { identity: true as const } : {}),
    ...(form.instructions.length > INSTRUCTIONS_MAX || form.starters.some(starter => starter.length > STARTER_MAX) ? { instructions: true as const } : {}),
    ...(noProjects() || goneTicked() ? { tools: true as const } : {}),
    ...(retiredModel() === null ? {} : { ai: true as const }),
    ...(rolesMissing() ? { roles: true as const } : {}),
  }
}

const reads = (): boolean => form.tools.read || form.tools.edit
const noProjects = (): boolean => !personal && form.tools.read && !form.tools.edit && form.projects.length === 0
const goneTicked = (): boolean => !personal && form.projects.some(projectId => goneProjects.includes(projectId))
const projectOf = (projectId: string): ProjectInfo | undefined => projects.find(project => project.id === projectId)
const byName = (a: ProjectInfo, b: ProjectInfo): number => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

const rolesShown = (): boolean => rolesMissing() && !(isNew && !dirty())

function retiredModel(): string | null {
  const { models, live } = provider(form.engine)
  return form.model !== null && live && models.length > 0 && !offers(models, form.model) ? form.model : null
}

function rolesMissing(): boolean {
  return !personal && !own && !form.tools.edit && form.roles.every(role => role === 'admin') && !(form.kind === 'general' && form.botsCanAsk)
}

function power(): keyof typeof POWER {
  return form.tools.edit ? 'full' : form.tools.read ? 'read' : 'talk'
}

function draftForTest(): JsonRecord {
  return { ...form, name: form.name.trim() || saved.name || 'New bot', presetId }
}

function payload(): JsonRecord {
  if (!personal) {
    return { ...form, name: form.name.trim(), presetId: null }
  }
  const own: JsonRecord = Object.fromEntries(PERSONAL_FIELDS.map(key => [key, form[key]]))
  own.name = form.name.trim()
  return form.model === saved.model ? own : { ...own, model: form.model }
}

function card(section: Section | 'remove', iconId: string, tone: string, title: string, hint: string, ...body: Array<Node | string>): HTMLElement {
  const tile = el('span', 'cfg-icon', svg(iconId))
  tile.style.setProperty('--tone', `var(--tone-${tone})`)
  const element = el('section', 'cfg-card', el('div', 'cfg-card-head', tile, el('div', 'cfg-card-titles', el('strong', '', title), el('span', 'cfg-hint', hint))), ...body)
  element.dataset.section = section
  return element
}

const regions = {
  characters: el('div', 'cfg-characters'),
  mine: el('div', 'cfg-mine'),
  colours: el('div', 'cfg-colours'),
  preview: el('span', 'cfg-preview'),
  kind: el('div', 'cfg-kind'),
  starters: el('div', 'cfg-starters'),
  engines: el('div', 'cfg-engines'),
  modelField: el('span', 'cfg-select'),
  models: el('div', 'cfg-models'),
  tools: el('div', 'cfg-tools'),
  powerTag: el('span', 'cfg-picker'),
  roles: el('div', 'cfg-roles'),
  toggles: el('div', 'cfg-toggles'),
  generals: el('div', 'cfg-generals'),
  limits: el('div', 'cfg-limits'),
}

const inputs = {
  name: Object.assign(tag('input', 'cfg-input'), { id: 'cfg-name-input', maxLength: NAME_MAX, autocomplete: 'off', spellcheck: false }),
  description: Object.assign(tag('textarea', 'cfg-desc'), { id: 'cfg-desc', rows: 1, autocomplete: 'off' }),
  instructions: Object.assign(tag('textarea', 'cfg-text'), { id: 'cfg-instructions' }),
  model: Object.assign(tag('select', ''), { id: 'cfg-model' }),
}
const nameErrorLine = Object.assign(el('span', 'cfg-error'), { id: 'cfg-name-error', hidden: true })
const descCount = Object.assign(el('span', ''), { id: 'cfg-desc-count' })
const instructionsCount = Object.assign(el('span', ''), { id: 'cfg-instructions-count' })
const starterError = Object.assign(el('span', 'cfg-error', `Starter prompts can be up to ${STARTER_MAX} characters.`), { hidden: true })
const rolesError = Object.assign(el('span', 'cfg-error'), { id: 'cfg-roles-error', hidden: true })
const projectsError = Object.assign(el('span', 'cfg-error', 'Pick at least one project, or turn this off.'), { hidden: true })
const modelError = Object.assign(el('span', 'cfg-error'), { id: 'cfg-model-error', hidden: true })
const notice = Object.assign(el('div', 'cfg-notice', svg('terminal-icon'), el('span', ''), button('', 'Undo', () => undoCodex())), { hidden: true })
const aiNote = el('span', 'cfg-ai-note')
const otherAis = Object.assign(el('span', 'cfg-note', 'Other AIs use their own default model.'), { hidden: true })
const madeFromField = el('span', 'cfg-made')
inputs.name.setAttribute('aria-describedby', 'cfg-name-error')
inputs.model.setAttribute('aria-describedby', 'cfg-model-error')

function build(): void {
  const identity = card('identity', 'spark-icon', 'sakura', 'Identity', 'How it looks in the picker, the sidebar and every chat.',
    el('div', 'cfg-look', regions.preview, el('div', 'cfg-picks', el('div', 'cfg-pick', el('span', 'cfg-label', 'Character'), regions.characters), el('div', 'cfg-pick', el('span', 'cfg-label', 'My characters'), regions.mine), regions.colours)),
    el('div', 'cfg-pair', el('label', 'cfg-field', el('span', 'cfg-label', 'Name'), inputs.name, nameErrorLine), personal || own
      ? el('div', 'cfg-field', el('span', 'cfg-label', 'Made from'), madeFromField)
      : el('div', 'cfg-field', el('span', 'cfg-label', 'Kind'), regions.kind)),
    el('label', 'cfg-field', el('span', 'cfg-label cfg-label-row', el('span', '', 'Description'), descCount), el('span', 'cfg-input cfg-desc-box', inputs.description), el('span', 'cfg-note', 'Shown under the name in the picker and on the Bots screen.')))
  const instructions = card('instructions', 'pencil-icon', 'lilac', 'Instructions', personal ? `Started from ${preset()?.name ?? 'the preset'}. Yours to change.` : own ? 'What the bot is told before every chat.' : 'What the bot is told before every chat. Bots made from this preset start with this text.',
    el('div', 'cfg-field', inputs.instructions, el('span', 'cfg-note cfg-label-row', el('span', '', 'Plain sentences work best.'), instructionsCount)),
    el('div', 'cfg-field', el('span', 'cfg-starters-label', el('span', '', 'Starter prompts'), el('span', '', 'Shown on New chat when this bot is picked. Up to 4.')), regions.starters, starterError))
  const ai = card('ai', 'settings-icon', 'sky', 'AI and model', personal ? 'The AI is set by the preset. You can pick a model it allows.' : own ? 'The AI and model this bot runs on.' : 'The AI family is fixed for bots made from this preset. People can switch model within the list you allow.',
    ...(personal ? [] : [regions.engines, notice]),
    el('div', 'cfg-model-row', el('label', 'cfg-field', el('span', 'cfg-label', 'Model'), regions.modelField, modelError, otherAis), ...(own ? [] : [personal ? aiNote : el('div', 'cfg-field', el('span', 'cfg-label', 'People can switch to'), regions.models)])))
  const toolsLink = button('cfg-link', personal || (own && !isAdmin()) ? 'Why some tools are off' : 'Manage tools for each role in Tools and access →', () => dispatchEvent(new CustomEvent('quiet:show', { detail: 'tools-access' })))
  const tools = card('tools', 'key-icon', 'mint', 'Tools', personal ? `Your bot can use the tools the ${preset()?.name ?? 'preset'} allows. ${alwaysFull(form.engine) ? `${provider(form.engine).name} bots always have all of them on.` : 'You can turn any of them off.'}` : own ? 'Turn on what this bot needs. Only tools your role is allowed in Tools and access can be on.' : 'Turn on what this bot needs. Only tools that every ticked role is allowed in Tools and access can be on.', regions.tools, toolsLink)
  tools.querySelector('.cfg-card-head')!.append(regions.powerTag)
  const sharing = card('roles', 'users-icon', 'peach', 'Who can use it', 'Only these roles see it. Tools are limited to what every ticked role allows.', el('div', 'cfg-field', regions.roles, rolesError), regions.toggles)
  const ask = card('ask', 'mk-chat', 'lilac', 'Can ask', 'Bots it may ask mid-chat. They see only its questions, never this chat.', regions.generals)
  regions.limits.replaceChildren(...LIMIT_ROWS.map(limitRow))
  const limits = card('limits', 'history-icon', 'paper', 'Limits', form.kind === 'general' ? 'Apply to every chat with this bot.' : 'Apply to every chat with this preset and the bots made from it.', regions.limits)
  const remove = el('div', 'cfg-remove', el('span', 'cfg-remove-text', el('span', 'cfg-remove-title', personal ? 'Remove bot' : form.kind === 'preset' ? 'Remove preset' : 'Remove bot'), el('span', 'cfg-hint', removeText())), button('', el('span', ''), () => void remove_()))
  const removeButton = remove.querySelector('button')!
  removeButton.replaceChildren(svg('trash-icon'), 'Remove…')
  host.replaceChildren(identity, instructions, ai, tools, ...(personal || own ? [] : [sharing]), ask, ...(personal || own ? [] : [limits]), ...(isNew || readOnly ? [] : [remove]))
  regions.modelField.replaceChildren(Object.assign(tag('img', ''), { alt: '' }), inputs.model, svg('chevron-icon'))
  $('cfg-tabs').replaceChildren(...SECTIONS.filter(([section]) => host.querySelector(`[data-section="${section}"]`)).map(([section, label]) => {
    const tab = button('', label, () => jumpTo(section))
    tab.dataset.section = section
    return tab
  }))
}

function removeText(): string {
  const made = form.kind === 'preset' && !personal ? madeFrom() : []
  const count = (id === null ? 0 : chatsOf(id)) + made.reduce((sum, bot) => sum + chatsOf(bot.id), 0)
  if (made.length > 0) return `${plural(made.length, 'bot')} made from it stop${made.length === 1 ? 's' : ''} working. Their ${plural(count, 'chat')} stay readable.`
  if (count > 0) return `Its ${plural(count, 'chat')} stay${count === 1 ? 's' : ''} in your history, read-only.`
  return 'This can’t be undone.'
}

function fillInputs(): void {
  inputs.name.value = form.name
  inputs.description.value = form.description
  inputs.instructions.value = form.instructions
}

const painted = new WeakMap<Element, string>()
function paintOnce(element: Element, key: unknown, render: () => void): void {
  const next = JSON.stringify(key)
  if (painted.get(element) === next) return
  painted.set(element, next)
  render()
}

async function loadMyLooks(): Promise<void> {
  const result = await getJson('/api/looks')
  if (!result.ok) return
  myLooks = readArray(result.data.looks).flatMap(entry => {
    const look = readLook({ kind: entry.kind, palette: 'lilac', shape: entry.shape })
    return look?.shape && typeof entry.prompt === 'string' ? [{ kind: look.kind, shape: look.shape, prompt: entry.prompt }] : []
  })
  paint()
}

async function forget(kind: string): Promise<void> {
  const result = await deleteJson(`/api/looks/${encodeURIComponent(kind)}`)
  if (result.ok || result.status === 404) myLooks = myLooks.filter(entry => entry.kind !== kind)
  paint()
}

const canMake = (): boolean => !readOnly

const madeFor = (session: number, botId: string | null) => (made: MadeLook, bot: JsonRecord | null): void => {
  myLooks = [made, ...myLooks.filter(entry => entry.kind !== made.kind)]
  const sameForm = session === loading || (botId !== null && botId === id)
  if (sameForm) useMade(made, bot)
  else paint()
}

function useMade(made: MadeLook, bot: JsonRecord | null): void {
  form.look = { kind: made.kind, palette: form.look.palette, shape: made.shape }
  if (bot !== null) {
    saved = { ...saved, look: fieldsOf(bot).look }
    savedAt = typeof bot.updatedAt === 'string' ? bot.updatedAt : savedAt
    void getJson('/api/bots').then(fresh => { if (fresh.ok) dispatchEvent(new CustomEvent('quiet:bots', { detail: fresh.data })) })
  }
  paint()
}

function paintMine(): void {
  const size = phone.matches ? 28 : 32
  const current = form.look.shape && !myLooks.some(entry => entry.kind === form.look.kind) ? [{ kind: form.look.kind, shape: form.look.shape, prompt: '' }] : []
  const tiles = [...current, ...myLooks].map(entry => {
    const label = entry.prompt || 'Custom character'
    const pick = button('cfg-character', spirit({ kind: entry.kind, palette: form.look.palette, shape: entry.shape }, size, { still: '1' }), () => { form.look = { kind: entry.kind, palette: form.look.palette, shape: entry.shape }; paint() })
    pick.title = label
    pick.setAttribute('aria-label', label)
    pick.setAttribute('aria-pressed', String(entry.kind === form.look.kind))
    const remove = button('cfg-mine-remove', '×', () => void forget(entry.kind))
    remove.setAttribute('aria-label', `Remove ${label} from My characters`)
    remove.title = 'Remove from My characters'
    return el('span', 'cfg-mine-tile', pick, ...(entry.prompt && !readOnly ? [remove] : []))
  })
  const make = button('cfg-mine-make', 'Make one with AI', () => openLookMaker({ botId: id, palette: form.look.palette, onUse: madeFor(loading, id) }))
  const empty = tiles.length === 0 && !canMake() ? [el('span', 'cfg-mine-note', 'None yet.')] : []
  regions.mine.replaceChildren(...tiles, ...empty, ...(canMake() ? [make] : []))
}

function paintLook(): void {
  paintOnce(regions.preview, [form.look, phone.matches], () => regions.preview.replaceChildren(spirit(form.look, phone.matches ? 64 : 88, { state: 'listening', track: '1' })))
  paintOnce(regions.characters, [form.look, phone.matches], () => regions.characters.replaceChildren(...CHARACTERS.map(kind => {
    const pick = button('cfg-character', spirit({ kind, palette: form.look.palette }, phone.matches ? 28 : 32, { still: '1' }), () => { form.look = { kind, palette: form.look.palette }; paint() })
    pick.title = kind
    pick.setAttribute('aria-label', kind)
    pick.setAttribute('aria-pressed', String(kind === form.look.kind))
    return pick
  })))
  paintOnce(regions.mine, [form.look, myLooks, phone.matches, readOnly], paintMine)
  paintOnce(regions.colours, form.look.palette, () => regions.colours.replaceChildren(el('span', 'cfg-label', 'Colour'), ...COLOURS.map(palette => {
    const pick = button('cfg-colour', '', () => { form.look = { ...form.look, palette }; paint() })
    pick.dataset.value = palette
    pick.title = palette
    pick.setAttribute('aria-label', palette)
    pick.setAttribute('aria-pressed', String(palette === form.look.palette))
    return pick
  })))
  const kinds: Array<[string, string]> = [['preset', 'Preset'], ['general', 'General bot']]
  const locked = form.kind === 'preset' && madeFrom().length > 0
  regions.kind.replaceChildren(...kinds.map(([value, label]) => {
    const pick = button('', label, () => { if (form.kind === value) return; form.kind = value; form.botsCanAsk = value === saved.kind ? saved.botsCanAsk : value !== 'personal'; paint() })
    pick.dataset.value = value
    pick.setAttribute('aria-pressed', String(form.kind === value))
    pick.disabled = locked && value !== 'preset'
    if (pick.disabled) pick.title = `${plural(madeFrom().length, 'bot')} ${madeFrom().length === 1 ? 'was' : 'were'} made from it`
    return pick
  }))
  const from = preset()
  madeFromField.replaceChildren(...(from ? [spirit(from.look, 22)] : []), el('span', 'cfg-made-from', own ? 'Blank' : from?.name ?? ''), svg('lock-icon'))
}

function paintStarters(): void {
  const chips = form.starters.map((starter, index) => {
    if (index === editing) {
      const field = Object.assign(tag('input', 'cfg-starter-edit'), { value: starter })
      field.setAttribute('aria-label', 'Starter prompt')
      field.oninput = () => { form.starters = form.starters.map((entry, at) => at === index ? field.value : entry); refresh() }
      field.onkeydown = (event) => { if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); field.blur() } }
      field.onblur = () => { editing = null; form.starters = form.starters.filter(entry => entry.trim() !== ''); paint() }
      queueMicrotask(() => field.focus())
      return field
    }
    const chip = el('span', 'cfg-starter', button('cfg-starter-text', starter, () => { editing = index; paint() }), button('cfg-starter-remove', svg('close-icon'), () => { form.starters = form.starters.filter((_, at) => at !== index); paint() }))
    chip.querySelector('.cfg-starter-remove')!.setAttribute('aria-label', `Remove ${starter}`)
    return chip
  })
  const add = button('cfg-starter-add', svg('plus-icon'), () => { form.starters = [...form.starters, '']; editing = form.starters.length - 1; paint() })
  add.append('Add')
  regions.starters.replaceChildren(...chips, ...(form.starters.length < STARTERS_MAX ? [add] : []))
}

function setEngines(engines: string[]): void {
  const before = clone(form)
  const defaultChanged = engines[0] !== form.engine
  form.engines = engines
  form.engine = engines[0]!
  if (defaultChanged) {
    form.model = provider(form.engine).models[0] ?? null
    form.allowedModels = []
  }
  codexUndo = null
  const full = engines.filter(alwaysFull)
  if (full.length > 0) {
    const removed = form.roles.filter(role => role !== 'admin')
    form.tools = { read: true, edit: true, web: true }
    form.roles = ['admin']
    if (removed.length > 0) codexUndo = { fields: before, message: `${provider(full[0]!).name} bots always edit projects and run commands, which is off for ${roleNames(removed)} in Tools and access. ${roleNames(removed)} ${removed.length === 1 ? 'was' : 'were'} removed from Who can use it.` }
  }
  paint()
}

const toggleEngine = (engine: string): void =>
  setEngines(form.engines.includes(engine) ? form.engines.filter(entry => entry !== engine) : [...form.engines, engine])

const makeDefault = (engine: string): void => setEngines([engine, ...form.engines.filter(entry => entry !== engine)])

function undoCodex(): void {
  if (!codexUndo) return
  const { engine, engines, model, allowedModels, tools, roles } = codexUndo.fields
  form = { ...form, engine, engines, model, allowedModels, tools, roles }
  turnOffBlocked(roles)
  codexUndo = null
  fillInputs()
  paint()
}

function paintAi(): void {
  const shared = form.roles.filter(role => role !== 'admin')
  const pickable = providers.filter(entry => !own || isAdmin() || !alwaysFull(entry.id))
  const ordered = [...form.engines.flatMap(id => pickable.filter(entry => entry.id === id)), ...pickable.filter(entry => !form.engines.includes(entry.id))]
  regions.engines.replaceChildren(...ordered.map(entry => {
    const full = alwaysFull(entry.id)
    const on = form.engines.includes(entry.id)
    const option = button('cfg-engine', '', () => toggleEngine(entry.id))
    option.dataset.engine = entry.id
    option.setAttribute('role', 'checkbox')
    option.setAttribute('aria-checked', String(on))
    option.disabled = on && form.engines.length === 1
    option.toggleAttribute('data-dim', full && shared.length > 0 && !on)
    option.title = full && shared.length > 0 ? `${entry.name} bots always edit projects and run commands, which is off for ${roleNames(shared)}.` : ''
    option.replaceChildren(Object.assign(tag('img', ''), { src: providerIcon(entry.id), alt: '' }), el('span', 'cfg-engine-text', el('span', 'cfg-engine-name', entry.name), el('span', 'cfg-engine-sub', full ? 'Always edits and runs' : 'Any tools')), el('span', 'cfg-radio'))
    const make = button('cfg-engine-make', 'Make default', () => makeDefault(entry.id))
    make.dataset.makeDefault = entry.id
    const mark = !on ? [] : [entry.id === form.engine ? el('span', 'cfg-engine-default', 'default') : make]
    return el('div', 'cfg-engine-row', option, ...mark)
  }))
  regions.engines.setAttribute('role', 'group')
  regions.engines.setAttribute('aria-label', 'AIs this bot can use')
  otherAis.hidden = form.engines.length < 2
  notice.hidden = codexUndo === null
  notice.querySelector('span')!.textContent = codexUndo?.message ?? ''
  const from = preset()
  const known = provider(form.engine).models
  const retired = retiredModel()
  const offered = (personal ? (from ? personalModels(from, known) : []) : known).filter(model => model !== retired)
  const unlisted = form.model === null ? [''] : retired === null && !offered.includes(form.model) ? [form.model] : []
  const models = unlisted.length + offered.length > 0 ? [...unlisted, ...offered] : ['']
  inputs.model.replaceChildren(...models.map(model => Object.assign(tag('option', '', model || 'Default'), { value: model })))
  inputs.model.value = form.model ?? ''
  inputs.model.disabled = personal && models.length < 2 && retired === null
  modelError.hidden = retired === null
  modelError.textContent = retired === null ? '' : `${retired} was retired. Pick another model.`
  regions.modelField.toggleAttribute('data-locked', inputs.model.disabled)
  regions.modelField.querySelector('img')!.setAttribute('src', providerIcon(form.engine))
  aiNote.textContent = from && from.allowedModels.length > 0 ? `The ${from.name} allows ${listed(from.allowedModels)}.` : `Set by ${from?.name ?? 'the preset'}.`
  regions.models.replaceChildren(...provider(form.engine).models.map(model => {
    const isDefault = model === form.model
    const chip = check('cfg-check', model, isDefault || form.allowedModels.includes(model), () => {
      const next = form.allowedModels.includes(model) ? form.allowedModels.filter(entry => entry !== model) : [...form.allowedModels, model]
      form.allowedModels = [...new Set([...(form.model ? [form.model] : []), ...next])]
      paint()
    })
    chip.dataset.model = model
    chip.disabled = isDefault
    return chip
  }))
}

type ToolRow = { id: string; name: string; desc: string; iconId?: string; mono?: string; tone: string; on: boolean; disabled: boolean; why: string; whyLink?: HTMLElement; ask: boolean; run?: () => void; projects?: HTMLElement[]; projectActions?: HTMLElement[] }

function toolRow(row: ToolRow): HTMLElement {
  const tile = el('span', 'cfg-tool-tile', row.iconId ? svg(row.iconId) : row.mono ?? '')
  tile.style.setProperty('--tone', `var(--tone-${row.tone})`)
  const name = el('span', 'cfg-tool-name', row.name, ...(row.ask ? [el('span', 'cfg-ask', 'Asks first')] : []))
  const element = el('div', 'cfg-tool', tile, el('span', 'cfg-tool-text', name, el('span', 'cfg-hint', row.desc)), ...(row.projects ? [el('span', 'cfg-project-field', el('span', 'cfg-projects', ...row.projects), ...(row.projectActions ?? []))] : []), toggle(row.on, row.disabled, row.name, row.run ?? (() => {})))
  if (row.why) element.append(el('span', 'cfg-why', svg('lock-icon'), row.why, ...(row.whyLink ? [row.whyLink] : [])))
  element.dataset.tool = row.id
  element.toggleAttribute('data-dim', row.why !== '' && !row.on)
  return element
}

function paintTools(): void {
  const from = preset()
  const flip = (tool: Tool) => () => { form.tools = { ...form.tools, [tool]: !form.tools[tool], ...(tool === 'edit' && !form.tools.edit ? { read: true } : {}) }; paint() }
  const dimmedOff = (tool: Tool): boolean => blockedBy(tool).length > 0 && !form.tools[tool]
  const asks = (tool: Tool): boolean => !dimmedOff(tool) && sharedRoles().some(role => policy[role]?.[tool] === 'ask')
  const policyWhy = (tool: Tool): string => blockedBy(tool).length > 0 ? `Off for ${roleNames(blockedBy(tool))} in Tools and access` : ''
  const inPreset = (tool: Tool): boolean => from?.tools[tool] === true
  const presetWhy = (tool: Tool): string => inPreset(tool) ? '' : `Not in the ${from?.name ?? 'preset'}`
  const fullOnly = (): boolean => form.engines.some(alwaysFull) && form.tools.edit
  const allOn = form.engines.some(alwaysFull)
  const fullName = provider(form.engines.find(alwaysFull) ?? form.engine).name
  const allOnWhy = `Always on for ${fullName} bots`
  const candidates = [...new Set([...projects.map(project => project.id), ...saved.projects, ...form.projects])]
  const chips = candidates.filter(projectId => !personal || form.projects.includes(projectId)).map(projectId => {
    const project = projectOf(projectId)
    const label = project?.name ?? projectId
    const blocked = personal ? [] : cannotRead(projectId)
    const on = form.projects.includes(projectId)
    const chip = check('cfg-project', label, on, () => { form.projects = on ? form.projects.filter(entry => entry !== projectId) : [...form.projects, projectId]; paint() })
    const gone = goneProjects.includes(projectId)
    chip.dataset.project = projectId
    chip.disabled = personal || ((blocked.length > 0 || gone) && !on)
    if (gone) chip.replaceChildren(chip.firstChild!, el('s', '', label), el('span', 'cfg-gone', 'No longer exists'))
    chip.toggleAttribute('data-dim', blocked.length > 0)
    chip.title = blocked.length > 0 ? `${roleNames(blocked)} can’t read ${label}` : project?.description ?? ''
    return chip
  })
  const actions = personal || (own && !isAdmin()) ? [] : [el('span', 'cfg-project-actions', button('cfg-link', 'New project', () => manageProjects({ view: 'form', project: null })), button('cfg-link', 'Manage projects', () => manageProjects({ view: 'list' })))]
  const shown = reads() || goneTicked()
  const projectChips = shown ? chips : []
  const projectActions = shown ? actions : []
  const rows: ToolRow[] = personal ? [
    { id: 'read', name: 'Read projects', iconId: 'eye-icon', tone: 'mint', desc: form.projects.length > 0 ? 'Read files in the ticked projects.' : `The ${from?.name ?? 'preset'} gives this bot no projects.`, on: reads(), disabled: !inPreset('read') || form.tools.edit, why: form.tools.edit ? '' : presetWhy('read'), ask: false, run: flip('read'), projects: projectChips, projectActions },
    { id: 'edit', name: 'Edit projects and run commands', iconId: 'terminal-icon', tone: 'peach', desc: 'Change files and run commands. Shows as Full access.', on: form.tools.edit, disabled: !inPreset('edit') || fullOnly(), why: allOn ? allOnWhy : presetWhy('edit'), ask: false, run: flip('edit') },
  ] : [
    { id: 'read', name: 'Read projects', iconId: 'eye-icon', tone: 'mint', desc: 'Read files in the ticked projects.', on: reads(), disabled: form.tools.edit || dimmedOff('read'), why: policyWhy('read'), ask: asks('read'), run: flip('read'), projects: projectChips, projectActions },
    { id: 'edit', name: 'Edit projects and run commands', iconId: 'terminal-icon', tone: 'peach', desc: 'Change files and run commands. Shows as Full access.', on: form.tools.edit, disabled: (blockedBy('edit').length > 0 && !form.tools.edit) || fullOnly(), why: allOn ? allOnWhy : policyWhy('edit'), ask: false, run: flip('edit') },
  ]
  const web: ToolRow = { id: 'web', name: 'Web search and pages', iconId: 'search-icon', tone: 'sky', desc: 'Search the web and read pages it finds.', on: allOn || form.tools.web, disabled: allOn || (personal ? !inPreset('web') : dimmedOff('web')), why: allOn ? allOnWhy : personal ? presetWhy('web') : policyWhy('web'), ask: !allOn && !personal && asks('web'), run: flip('web') }
  const appOn = (app: App): boolean => !allOn && form.apps.includes(app.id)
  const appRow = (app: App): ToolRow => {
    const blocked = appBlockedBy(app)
    const notInPreset = personal && !from?.apps.includes(app.id)
    const why = allOn ? `${fullName} bots can’t use connectors yet.` : notInPreset ? `Not in the ${from?.name ?? 'preset'}` : blocked.length > 0 ? `Off for ${roleNames(blocked)} in Tools and access` : app.why
    const signInLink = why === SIGNED_OUT && isAdmin() ? button('cfg-link', 'Sign in again', () => $('open-connectors').click()) : undefined
    const asks = appOn(app) && app.writes || sharedRoles().some(role => app.rows.some(row => policy[role]?.apps?.[row] === 'ask'))
    const disabled = allOn || notInPreset || (blocked.length > 0 && !appOn(app))
    return { id: app.id, name: app.name, mono: app.mono, tone: app.tone, desc: app.copy?.[personal ? 1 : 0] ?? '', on: appOn(app), disabled, why, ...(signInLink ? { whyLink: signInLink } : {}), ask: !disabled && asks, run: () => { form.apps = form.apps.includes(app.id) ? form.apps.filter(entry => entry !== app.id) : [...form.apps, app.id]; paint() } }
  }
  const group = (label: string, list: ToolRow[]): HTMLElement[] => list.length === 0 ? [] : [el('div', 'cfg-group', el('span', 'cfg-group-label', label), ...list.map(toolRow))]
  const connectorApps = apps.filter(app => !app.id.startsWith('mcp:') && !app.id.startsWith('plugin:'))
  const serverApps = personal ? [] : apps.filter(app => app.id.startsWith('mcp:'))
  const pluginApps = personal ? [] : apps.filter(app => app.id.startsWith('plugin:'))
  regions.tools.replaceChildren(
    ...group('Files and commands', rows),
    ...group('Research', [web]),
    ...group('Connectors', connectorApps.map(appRow)),
    ...group('MCP servers', serverApps.map(appRow)),
    ...group('Plugins', pluginApps.map(appRow)),
  )
  const projectRow = regions.tools.querySelector('.cfg-tool[data-tool="read"]')!
  projectsError.hidden = !noProjects()
  projectRow.append(projectsError)
  const tagElement = el('span', 'cfg-picker-tag', svg(POWER[power()].icon))
  tagElement.id = 'cfg-power'
  tagElement.append(POWER[power()].label)
  const extras = [...(allOn || form.tools.web ? ['Web'] : []), ...[...connectorApps, ...serverApps, ...pluginApps].filter(appOn).map(app => app.short)]
  regions.powerTag.replaceChildren('In the picker:', tagElement, ...(extras.length > 0 ? [`· ${extras.join(', ')}`] : []))
}

function manageProjects(start: Parameters<typeof openProjectsDialog>[0]): void {
  const tickNew = start.view === 'form' && start.project === null
  openProjectsDialog(start, (change) => {
    if ('removed' in change) {
      projects = projects.filter(project => project.id !== change.removed)
      saved = { ...saved, projects: saved.projects.filter(projectId => projectId !== change.removed) }
      form = { ...form, projects: form.projects.filter(projectId => projectId !== change.removed) }
    } else {
      const made = projectOf(change.saved.id) === undefined
      projects = [...projects.filter(project => project.id !== change.saved.id), change.saved].sort(byName)
      if (tickNew && made) form = { ...form, projects: [...form.projects, change.saved.id] }
    }
    void getJson('/api/bots').then(fresh => { if (fresh.ok) dispatchEvent(new CustomEvent('quiet:bots', { detail: fresh.data })) })
    paint()
  })
}

function botsChip(): HTMLButtonElement {
  const chip = check('cfg-role', 'Bots', form.botsCanAsk, () => { form.botsCanAsk = !form.botsCanAsk; paint() })
  chip.dataset.role = 'bots'
  chip.title = 'Other bots may ask this bot'
  chip.querySelector('.cfg-box')!.insertAdjacentHTML('afterend', icon('bot-icon', 'cfg-role-icon'))
  return chip
}

function paintRoles(): void {
  const full = form.tools.edit
  regions.roles.replaceChildren(...(form.kind === 'general' || form.kind === 'preset' ? [botsChip()] : []), ...['admin', ...MEMBER_ROLES].map(role => {
    const admin = role === 'admin'
    const chip = check('cfg-role', ROLE_NAMES[role]!, admin || form.roles.includes(role), () => toggleRole(role))
    chip.dataset.role = role
    chip.disabled = admin || full
    if (admin) { chip.title = 'Admins can always use every bot'; chip.append(el('span', 'cfg-always', 'always')) }
    else if (full) chip.title = 'Full access bots can only be shared with Admin.'
    return chip
  }))
  const shared = form.roles.filter(role => role !== 'admin')
  const made = madeFrom().length
  const rows: Array<[string, string]> = [
    ...(form.kind === 'preset' ? [['People can make their own bot from it', made > 0 ? `${plural(made, 'bot')} made so far, by you.` : 'No bots made from it yet.'] as [string, string]] : []),
    [`Start new ${shared.length > 0 ? `${roleNames(shared)} ` : ''}people here`, 'Picked in the composer for anyone who hasn’t used a bot yet.'],
  ]
  regions.toggles.replaceChildren(...rows.map(([name, desc]) => el('div', 'cfg-toggle', el('span', 'cfg-toggle-text', el('span', 'cfg-toggle-name', name), el('span', 'cfg-hint', desc)), toggle(false, true, name, () => {}))))
}

function toggleRole(role: string): void {
  if (form.roles.includes(role)) form.roles = form.roles.filter(entry => entry !== role)
  else {
    form.roles = [...form.roles, role]
    turnOffBlocked([role])
  }
  paint()
}

function turnOffBlocked(roles: string[]): void {
  const off = (tool: 'read' | 'web'): boolean => roles.some(role => policy[role]?.[tool] === 'off')
  form.tools = { ...form.tools, ...(off('read') ? { read: false } : {}), ...(off('web') ? { web: false } : {}) }
  form.apps = form.apps.filter(appId => !apps.some(app => app.id === appId && roles.some(role => appOff(role, app))))
}

function aiLine(bot: PickerBot): string {
  const reach = bot.power === 'full' ? POWER.full.label : bot.power === 'read' ? `Reads ${bot.projectNames.join(', ')}` : bot.tools.web ? 'Web search' : POWER.talk.label
  return [provider(bot.engine).name, bot.model, reach].filter(Boolean).join(' · ')
}

function paintGenerals(): void {
  const askable = bots().filter(bot => (bot.kind === 'general' || bot.kind === 'preset') && bot.id !== id)
  if (!askable.some(bot => bot.botsCanAsk || form.canAsk.includes(bot.id))) { regions.generals.replaceChildren(el('span', 'cfg-empty', "No bots take questions yet. Turn on Bots in a bot's settings.")); return }
  const roles = sharedRoles()
  regions.generals.replaceChildren(...askable.map(bot => {
    const missing = roles.filter(role => !bot.roles.includes(role))
    const off = !bot.botsCanAsk || (roles.length > 0 && missing.length === roles.length)
    const on = form.canAsk.includes(bot.id)
    const tile = el('span', 'cfg-general-tile', spirit(bot.look, 30))
    tile.style.setProperty('--tone', `var(--tone-${bot.look.palette})`)
    const sub = !bot.botsCanAsk ? "Doesn't take questions from bots" : off ? `Not shared with ${roleNames(roles)}` : aiLine(bot)
    const row = el('div', 'cfg-general', tile, el('span', 'cfg-general-text', el('span', 'cfg-general-name', bot.name), el('span', 'cfg-general-sub', sub)),
      toggle(on, off && !on, `Can ask ${bot.name}`, () => { form.canAsk = on ? form.canAsk.filter(entry => entry !== bot.id) : [...form.canAsk, bot.id]; paint() }))
    row.dataset.bot = bot.id
    row.toggleAttribute('data-dim', off)
    return row
  }))
}

type LimitRow = typeof LIMIT_ROWS[number]
type LimitControls = { field: HTMLInputElement; minus: HTMLButtonElement; plus: HTMLButtonElement; note: HTMLElement }
const limitControls = new Map<keyof Limits, LimitControls>()

function setLimit(row: LimitRow, value: number): void {
  const clamped = Math.min(row.max, Math.max(row.min, Math.round(value)))
  const lowest = row.min === 0 && row.key === 'answersPerDay' ? 'Set to 0, which means no limit.' : `Set to ${clamped}, the least allowed.`
  notes = { ...notes, [row.key]: clamped === value ? '' : clamped === row.max ? `Set to ${clamped}, the most allowed.` : lowest }
  form.limits = { ...form.limits, [row.key]: clamped }
  paint()
}

function limitRow(row: LimitRow): HTMLElement {
  const field = Object.assign(tag('input', ''), { inputMode: 'numeric' })
  field.setAttribute('aria-label', row.name)
  field.onchange = () => {
    const typed = Number(field.value.trim())
    if (field.value.trim() === '' || !Number.isFinite(typed)) { field.value = String(form.limits[row.key]); return }
    setLimit(row, typed)
  }
  const minus = button('cfg-minus', '−', () => setLimit(row, form.limits[row.key] - 1))
  const plus = button('cfg-plus', '+', () => setLimit(row, form.limits[row.key] + 1))
  minus.setAttribute('aria-label', `Less ${row.name.toLowerCase()}`)
  plus.setAttribute('aria-label', `More ${row.name.toLowerCase()}`)
  const note = el('span', 'cfg-limit-note')
  limitControls.set(row.key, { field, minus, plus, note })
  const element = el('div', 'cfg-limit', el('span', 'cfg-limit-text', el('span', 'cfg-limit-name', row.name), el('span', 'cfg-hint', row.desc), note), el('span', 'cfg-stepper', minus, el('span', 'cfg-step-value', field, ...(row.unit ? [el('span', '', row.unit)] : [])), plus))
  element.dataset.limit = row.key
  return element
}

function paintLimits(): void {
  for (const row of LIMIT_ROWS) {
    const controls = limitControls.get(row.key)!
    const value = form.limits[row.key]
    controls.field.value = String(value)
    controls.minus.disabled = value <= row.min
    controls.plus.disabled = value >= row.max
    controls.note.textContent = notes[row.key] ?? ''
    controls.note.hidden = !notes[row.key]
  }
}

function paintHeader(): void {
  if (loadFailed) return
  $('bot-config').style.setProperty('--bot-tone', `var(--tone-${form.look.palette})`)
  paintOnce($('cfg-face'), [form.look, phone.matches], () => $('cfg-face').replaceChildren(spirit(form.look, phone.matches ? 34 : 44, { state: phone.matches ? 'idle' : 'listening', track: '1' })))
  $('cfg-title').textContent = form.name.trim() || saved.name || (form.kind === 'general' ? 'New general bot' : own ? 'New bot' : 'New preset')
  const shared = personal || own ? [] : form.roles.filter(role => role !== 'admin')
  const roleChips = personal || own ? [] : shared.length > 0 ? shared : ['admin']
  $('cfg-chips').replaceChildren(el('span', 'cfg-chip', kindLabel()), ...roleChips.map(role => { const chip = el('span', 'cfg-chip', ROLE_NAMES[role]!); chip.dataset.role = role; return chip }))
  $('cfg-used').textContent = usedLine()
  const count = changes().length
  const unsaved = count === 0 ? '' : `${count} unsaved change${count === 1 ? '' : 's'}`
  $('cfg-unsaved').hidden = count === 0
  $('cfg-unsaved').replaceChildren(el('i', ''), unsaved)
  $('cfg-phone-sub').textContent = [kindLabel(), ...shared.map(role => ROLE_NAMES[role]), unsaved].filter(Boolean).join(' · ')
  const discard = $<HTMLButtonElement>('cfg-discard')
  const save = $<HTMLButtonElement>('cfg-save')
  discard.hidden = readOnly
  save.hidden = readOnly
  discard.disabled = count === 0 || saving
  save.disabled = saving || readOnly || (!dirty() && !isNew) || Object.keys(errors()).length > 0
  save.textContent = saving ? 'Saving…' : saveLabel()
}

function usedLine(): string {
  if (isNew) return ''
  const chatCount = id === null ? 0 : chatsOf(id)
  if (personal || own) return [personal ? `From ${preset()?.name ?? 'a preset'}` : 'Made from Blank', plural(chatCount, 'chat'), 'Only you can see it'].join(' · ')
  const made = madeFrom()
  const used = form.kind === 'general'
    ? `Used by ${plural(bots().filter(bot => bot.canAsk.includes(id!)).length, 'bot')} and ${plural(chatCount, 'chat')}`
    : `Used by ${plural(made.length, 'bot')} and ${plural(chatCount + made.reduce((sum, bot) => sum + chatsOf(bot.id), 0), 'chat')}`
  const at = savedAt === null ? NaN : Date.parse(savedAt)
  return Number.isNaN(at) ? used : `${used} · Last saved by you, ${relativeTimeLong(at, Date.now())}`
}

function paintTabs(): void {
  const keys = changes()
  const wrong = errors()
  const unsaved = sectionsOf(keys)
  for (const tab of $('cfg-tabs').querySelectorAll<HTMLElement>('button')) {
    const section = tab.dataset.section as Section
    tab.querySelector('.cfg-dot')?.remove()
    const quiet = section === 'identity' ? isNew && nameError === '' && form.name.trim() === '' : section === 'roles' && !rolesShown()
    const marked = unsaved.includes(section) || (wrong[section] === true && !quiet)
    if (!marked) continue
    const dot = el('i', 'cfg-dot')
    dot.toggleAttribute('data-error', wrong[section] === true)
    tab.append(dot)
  }
}

function refresh(): void {
  const length = form.instructions.length
  instructionsCount.textContent = `${length.toLocaleString('en-US')} / ${INSTRUCTIONS_MAX.toLocaleString('en-US')}`
  instructionsCount.toggleAttribute('data-over', length > INSTRUCTIONS_MAX)
  descCount.textContent = `${form.description.length} / ${DESCRIPTION_MAX}`
  descCount.toggleAttribute('data-over', form.description.length > DESCRIPTION_MAX)
  nameErrorLine.hidden = nameError === ''
  nameErrorLine.textContent = nameError
  if (nameError === '') inputs.name.removeAttribute('aria-invalid')
  else inputs.name.setAttribute('aria-invalid', 'true')
  starterError.hidden = !form.starters.some(starter => starter.length > STARTER_MAX)
  rolesError.hidden = !rolesShown()
  rolesError.textContent = form.kind === 'preset' ? 'Pick Biz, PO or Dev. A preset only admins can use has no one to make bots from it.' : 'Pick at least one.'
  regions.roles.toggleAttribute('data-error', rolesShown())
  if (dirty()) $('cfg-toast').hidden = true
  paintHeader()
  paintTabs()
  const changedTest = test.show({
    draft: draftForTest(), name: draftForTest().name as string, look: form.look, engineName: provider(form.engine).name, starters: form.starters,
    roles: personal || own ? null : form.roles.filter(role => role !== 'admin'), dirty: dirty() || isNew, cwd: home,
    projects: projects.filter(project => form.projects.includes(project.id)).map(({ name, repos }) => ({ name, repos })),
    changes: (since) => sectionsOf(changedKeys(fieldsOf(since), fieldsOf(draftForTest()))).map(sectionLabel),
  })
  $('bot-config').querySelector('.cfg-phone-tabs [data-pane="test"] .cfg-dot')!.toggleAttribute('hidden', !changedTest)
}

function paint(): void {
  if (loadFailed) return
  paintLook()
  paintStarters()
  paintAi()
  paintTools()
  if (!personal && !own) { paintRoles(); paintLimits() }
  paintGenerals()
  refresh()
}

function jumpTo(section: Section): void {
  const target = host.querySelector<HTMLElement>(`[data-section="${section}"]`)
  if (!target) return
  scroller.scrollTo({ top: target.offsetTop - (host.firstElementChild as HTMLElement).offsetTop, behavior: 'smooth' })
  markTab(section)
}

function markTab(section: Section): void {
  for (const tab of $('cfg-tabs').querySelectorAll<HTMLElement>('button')) tab.setAttribute('aria-current', String(tab.dataset.section === section))
}

function followScroll(): void {
  const cards = [...host.querySelectorAll<HTMLElement>('.cfg-card')]
  const top = scroller.scrollTop + ((host.firstElementChild as HTMLElement | null)?.offsetTop ?? 0)
  const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
  const current = atEnd && scroller.scrollTop > 0 ? cards.at(-1) : [...cards].reverse().find(entry => entry.offsetTop <= top + 40) ?? cards[0]
  if (current) markTab(current.dataset.section as Section)
  scroller.toggleAttribute('data-scrolled', scroller.scrollTop > 0)
}

async function chatHomePath(): Promise<string> {
  const result = await getJson('/api/chat/home')
  return result.data.ok === true ? text(result.data.path) : ''
}

function withAccounts(listed: Provider[], engines: string[]): Provider[] {
  const at = listed.findIndex(entry => entry.id === 'claude')
  if (at === -1) return listed
  const accounts = engines.map(engine => ({ ...listed[at]!, id: engine, name: providerName(engine) }))
  return [...listed.slice(0, at + 1), ...accounts, ...listed.slice(at + 1)]
}

async function loadContext(): Promise<void> {
  const [bots_, providers_, policy_, home_, projects_, connectors_, servers_, accounts_, plugins_] = await Promise.all([getJson('/api/bots'), getJson('/api/providers'), getJson('/api/policy'), isAdmin() ? chatHomePath() : '', getJson('/api/projects'), getJson('/api/connectors'), isAdmin() ? getJson('/api/mcp') : null, isAdmin() ? getJson('/api/claude-accounts') : null, isAdmin() ? getJson('/api/plugins') : null])
  feed = readFeed(bots_.data)?.bots ?? feed
  providers = withAccounts(readArray(providers_.data.providers).filter(entry => entry.signedIn === true && typeof entry.id === 'string').map(entry => ({ id: String(entry.id), name: text(entry.name) || providerName(String(entry.id)), models: strings(entry.models), live: entry.modelsLive !== false })), accounts_?.ok ? readArray(accounts_.data.accounts).map(entry => text(entry.engine)).filter(engine => engine !== '') : [])
  policy = readRecord(policy_.data.policy) as unknown as Record<string, RolePolicy>
  home = home_
  projects = readProjectList(projects_.data)
  apps = readApps(readArray(connectors_.data.connectors), servers_?.ok ? readArray(servers_.data.servers) : [], plugins_?.ok ? readArray(plugins_.data.plugins) : [])
}

function blankFields(): Fields {
  const choices = isAdmin() ? providers : providers.filter(entry => !alwaysFull(entry.id))
  const engine = choices.some(entry => entry.id === 'claude') || choices.length === 0 ? 'claude' : choices[0]!.id
  const blank = { ...fieldsOf({}), engine, engines: [engine], model: provider(engine).models[0] ?? null, limits: { ...DEFAULT_LIMITS } }
  if (!isAdmin()) return { ...blank, kind: 'personal', roles: [], botsCanAsk: false }
  return { ...blank, ...(alwaysFull(engine) ? { tools: { read: true, edit: true, web: true } } : {}), roles: ['admin'] }
}

async function load(request: BotConfigRequest): Promise<void> {
  const mine = ++loading
  void test.reset()
  await loadContext()
  const target: BotConfigTarget = request.target
  const fromId = 'id' in target ? target.id : 'draftFrom' in target ? target.draftFrom : null
  const raw = fromId === null ? null : await getJson(`/api/bots/${encodeURIComponent(fromId)}`)
  if (mine !== loading) return
  const bot = raw?.ok ? readRecord(raw.data.bot) : null
  if (fromId !== null && bot?.id !== fromId) { showLoadFailure(request, fromId); return }
  loadFailed = false
  failure.hidden = true
  isNew = !('id' in target)
  id = 'id' in target ? target.id : null
  presetId = bot && typeof bot.presetId === 'string' ? bot.presetId : null
  saved = bot ? fieldsOf(bot) : blankFields()
  goneProjects = bot ? strings(bot.missingProjects) : []
  savedAt = 'id' in target && typeof bot?.updatedAt === 'string' ? bot.updatedAt : null
  if ('draftFrom' in target) saved = { ...saved, name: '' }
  personal = saved.kind === 'personal' && presetId !== null
  own = saved.kind === 'personal' && presetId === null
  readOnly = id === SHIKIDAN_BOT_ID
  form = clone(saved)
  nameError = ''
  notes = {}
  editing = null
  codexUndo = null
  saving = false
  $('cfg-banner').hidden = true
  $('cfg-toast').hidden = true
  showPane('settings')
  host.disabled = readOnly
  build()
  fillInputs()
  paint()
  void loadMyLooks()
  scroller.scrollTop = 0
  markTab('identity')
  if (isNew) inputs.name.focus()
  if (request.section === 'roles') requestAnimationFrame(() => jumpTo('roles'))
}

function showLoadFailure(request: BotConfigRequest, botId: string): void {
  const name = feed.find(entry => entry.id === botId)?.name
  loadFailed = true
  id = null
  saved = fieldsOf({})
  form = clone(saved)
  host.disabled = true
  host.replaceChildren()
  $('cfg-tabs').replaceChildren()
  $('cfg-banner').hidden = true
  $('cfg-toast').hidden = true
  $('cfg-unsaved').hidden = true
  painted.delete($('cfg-face'))
  for (const part of ['cfg-face', 'cfg-chips']) $(part).replaceChildren()
  for (const part of ['cfg-used', 'cfg-phone-sub']) $(part).textContent = ''
  $('cfg-title').textContent = name ?? ''
  $<HTMLButtonElement>('cfg-discard').disabled = true
  $<HTMLButtonElement>('cfg-save').disabled = true
  test.show(null)
  $('bot-config').querySelector<HTMLElement>('.cfg-phone-tabs [data-pane="test"] .cfg-dot')!.hidden = true
  showPane('settings')
  const retry = button('bot-note-action', svg('mk-refresh'), () => void load(request))
  retry.append('Try again')
  const note = el('div', 'bot-note', el('span', 'bot-note-icon', svg('mk-refresh')), el('span', '', el('span', 'bot-note-head', `Couldn’t load ${name ?? 'this bot'}.`)), retry)
  note.dataset.tone = 'error'
  failure.replaceChildren(note)
  failure.setAttribute('role', 'alert')
  failure.hidden = false
}

async function save(): Promise<void> {
  if (loadFailed) return
  saving = true
  $('cfg-banner').hidden = true
  $<HTMLDialogElement>('cfg-save-confirm').close()
  paint()
  const body = payload()
  const result: ApiResult = id === null ? await postJson('/api/bots', body) : await putJson(`/api/bots/${encodeURIComponent(id)}`, body)
  saving = false
  const bot = readRecord(result.data.bot)
  if (result.ok && typeof bot.id === 'string') {
    id = bot.id
    isNew = false
    savedAt = typeof bot.updatedAt === 'string' ? bot.updatedAt : null
    saved = personal ? { ...fieldsOf(bot), model: form.model } : fieldsOf(bot)
    form = clone(saved)
    void getJson('/api/bots').then(fresh => { if (fresh.ok) dispatchEvent(new CustomEvent('quiet:bots', { detail: fresh.data })) })
    build()
    fillInputs()
    paint()
    return
  }
  if (result.data.field === 'name' && typeof result.data.error === 'string') {
    nameError = result.data.error
    paint()
    inputs.name.focus()
    return
  }
  $('cfg-banner').querySelector('span')!.textContent = result.status === 400 && typeof result.data.error === 'string' ? result.data.error : SAVE_FAILED
  $('cfg-banner').hidden = false
  paint()
}

function requestSave(): void {
  if ($<HTMLButtonElement>('cfg-save').disabled) return
  const reaching = form.kind === 'preset' && !personal && madeFrom().length > 0 && REACHING.some(key => changes().includes(key))
  if (!reaching) { void save(); return }
  const dialog = $<HTMLDialogElement>('cfg-save-confirm')
  $('cfg-save-head').textContent = `Save ${form.name.trim()}?`
  $('cfg-save-go').textContent = saveLabel()
  dialog.querySelector('.cfg-confirm-list')!.replaceChildren(...madeFrom().map(bot => el('div', 'cfg-confirm-row', spirit(bot.look, 26), el('span', '', bot.name), el('span', 'cfg-confirm-owner', 'You'))))
  dialog.showModal()
  $('cfg-save-go').focus()
}

function showPane(pane: string): void {
  $('bot-config').dataset.pane = pane
  for (const tab of $('bot-config').querySelectorAll<HTMLElement>('.cfg-phone-tabs [role="tab"]')) tab.setAttribute('aria-selected', String(tab.dataset.pane === pane))
}

function resetForm(): void {
  form = clone(saved)
  nameError = ''
  notes = {}
  codexUndo = null
  editing = null
  fillInputs()
  paint()
}

function discard(): void {
  const before = clone(form)
  resetForm()
  const toast = $('cfg-toast')
  toast.querySelector('span')!.textContent = 'Changes discarded.'
  toast.hidden = false
  clearTimeout(undoTimer)
  undoTimer = window.setTimeout(() => { toast.hidden = true }, UNDO_MS)
  toast.querySelector('button')!.onclick = () => { form = before; toast.hidden = true; fillInputs(); paint() }
}

async function remove_(): Promise<void> {
  if (id === null) return
  if (!(await confirmRemoveBot(id))) return
  form = clone(saved)
  dispatchEvent(new CustomEvent('quiet:show', { detail: 'bots' }))
}

export function leaveGuard(next: () => void): boolean {
  if (!dirty() || readOnly) { void test.reset(); return false }
  const dialog = $<HTMLDialogElement>('cfg-leave')
  const earlier = dialog.open ? pendingLeave : null
  pendingLeave = earlier ? () => { earlier(); next() } : next
  if (dialog.open) return true
  $('cfg-leave-body').textContent = `Your changes to ${listed(sectionsOf(changes()).map(sectionLabel))} will be lost. The test chat is cleared either way.`
  dialog.showModal()
  $('cfg-leave-stay').focus()
  return true
}

export function initBotConfig(): void {
  inputs.name.addEventListener('input', () => { form.name = inputs.name.value; nameError = ''; refresh() })
  inputs.description.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) event.preventDefault() })
  inputs.description.addEventListener('input', () => {
    if (inputs.description.value.includes('\n')) inputs.description.value = inputs.description.value.replace(/\s*\n\s*/g, ' ')
    form.description = inputs.description.value
    refresh()
  })
  inputs.instructions.addEventListener('input', () => { form.instructions = inputs.instructions.value; refresh() })
  inputs.model.addEventListener('change', () => {
    form.model = inputs.model.value || null
    if (form.allowedModels.length > 0 && form.model) form.allowedModels = [...new Set([form.model, ...form.allowedModels])]
    paint()
  })
  $('cfg-back').onclick = () => dispatchEvent(new CustomEvent('quiet:show', { detail: 'bots' }))
  $('cfg-save').onclick = requestSave
  $('cfg-discard').onclick = discard
  $('cfg-banner').querySelector('button')!.onclick = requestSave
  $('cfg-save-go').onclick = () => void save()
  $('cfg-save-cancel').onclick = () => $<HTMLDialogElement>('cfg-save-confirm').close()
  $('cfg-leave-stay').onclick = () => $<HTMLDialogElement>('cfg-leave').close()
  $('cfg-leave').addEventListener('close', () => { pendingLeave = null })
  $('cfg-leave-discard').onclick = () => {
    const next = pendingLeave
    pendingLeave = null
    resetForm()
    $<HTMLDialogElement>('cfg-leave').close()
    next?.()
  }
  for (const tab of $('bot-config').querySelectorAll<HTMLElement>('.cfg-phone-tabs [role="tab"]')) tab.onclick = () => showPane(tab.dataset.pane!)
  scroller.addEventListener('scroll', followScroll, { passive: true })
  phone.addEventListener('change', () => { if (shown()) paint() })
  addEventListener('beforeunload', (event) => { if (shown() && dirty() && !readOnly) event.preventDefault() })
  addEventListener('quiet:bot-config', (event) => void load((event as CustomEvent<BotConfigRequest>).detail))
  addEventListener('quiet:bots', (event) => {
    const next = readFeed((event as CustomEvent<unknown>).detail)
    if (next === null || same(next.bots, feed)) return
    feed = next.bots
    if (shown()) paint()
  })
  addEventListener('quiet:history', (event) => {
    const counts = new Map<string, number>()
    for (const item of readArray((event as CustomEvent<unknown>).detail)) if (item.kind === 'chat' && typeof item.bot === 'string') counts.set(item.bot, (counts.get(item.bot) ?? 0) + 1)
    chats = counts
    if (shown()) paintHeader()
  })
}
