import { POWER, icon, isTheirs, readFeed, readableProjects, spirit, tag, type BotLook, type BotsFeed, type PickerBot } from './bot-picker'
import { personalModels } from './bot-fields'
import { PHONE_QUERY, getJson, providerIcon, providerName, readArray } from './shared'
import { baseEngine } from '../server/claude-account-name'
import { startChat } from './sidebar'
import { me, people, seesEveryone, type Me, type Person } from './people'
import { isAdmin } from './viewer'

export type BotConfigTarget = { id: string } | { draftFrom: string } | { blank: true }
export type BotConfigRequest = { target: BotConfigTarget; section?: 'roles' }

type Section = { kind: string; title: string; hint: string; noun: string }
type MenuEntry = { label: string; icon: string; run: () => void; danger?: boolean } | 'divider'
type Draft = { preset: PickerBot; copy: PickerBot | null; look: BotLook }

const SHIKIDAN_BOT_ID = 'shikidan'
const ROLES: Array<[string, string]> = [['admin', 'Admin'], ['biz', 'Biz'], ['po', 'PO'], ['dev', 'Dev']]
const SECTIONS: Section[] = [
  { kind: 'personal', title: 'My bots', hint: 'Only you can see these', noun: 'bots of your own' },
  { kind: 'preset', title: 'Presets', hint: 'Starting points for each role. People make their own bots from these.', noun: 'presets' },
  { kind: 'general', title: 'General bots', hint: 'Any bot can ask these. Each chat keeps its own thread with them.', noun: 'general bots' },
]
const DEFAULT_LIMITS = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
const INSTRUCTIONS_MAX = 4000
const COUNT_FROM = 3500
const FRESH_MS = 2000
const MENU_GAP = 7
const MENU_PAST_TRIGGER = 44
const VIEWPORT_MARGIN = 8
const PEOPLE_HINT = 'Bots each person made for themselves. Only they can chat with them.'
const UNDOABLE = 'This can’t be undone.'
const SAVE_FAILED = 'Couldn’t save. Your changes are kept.'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`
const toast = (detail: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail })) }

let feed: BotsFeed | null = null
let chats = new Map<string, number>()
let providers = new Map<string, { name: string; models: string[] }>()
let removing: { bot: PickerBot; settle: (removed: boolean) => void } | null = null
let owners = new Map<string, string>()
let viewer: Me = { teamMode: false, role: 'admin', userId: null }
let names: ReadonlyMap<string, Person> = new Map()

const listed = (): PickerBot[] => feed?.bots.filter(bot => bot.usable) ?? []
const botById = (id: string | null | undefined): PickerBot | undefined => feed?.bots.find(bot => bot.id === id)
const engineName = (engine: string): string => engine === baseEngine(engine) ? providers.get(engine)?.name ?? providerName(engine) : providerName(engine)
const chatsOf = (id: string): number => chats.get(id) ?? 0
const madeFrom = (id: string): PickerBot[] => feed?.bots.filter(bot => bot.kind === 'personal' && bot.presetId === id) ?? []
const copyable = (): PickerBot[] => listed().filter(bot => bot.kind === 'preset' && bot.id !== SHIKIDAN_BOT_ID)

export function openBotConfig(target: BotConfigTarget, section?: 'roles'): void {
  dispatchEvent(new CustomEvent<BotConfigRequest>('quiet:bot-config', { detail: section === undefined ? { target } : { target, section } }))
  dispatchEvent(new CustomEvent('quiet:show', { detail: 'bot-config' }))
}

async function reload(): Promise<void> {
  const result = await getJson('/api/bots')
  if (result.ok) dispatchEvent(new CustomEvent('quiet:bots', { detail: result.data }))
}

function removeCopy(bot: PickerBot): { body: string; action: string } {
  const action = bot.kind === 'preset' ? 'Remove preset' : 'Remove bot'
  const made = bot.kind === 'preset' ? madeFrom(bot.id) : []
  const count = [bot, ...made].reduce((sum, entry) => sum + chatsOf(entry.id), 0)
  if (made.length > 0) {
    const one = made.length === 1
    const reach = `${one ? '1 bot was' : `${made.length} bots were`} made from it, by you. ${one ? 'It stops' : 'They stop'} working`
    return { action, body: count === 0 ? `${reach}.` : `${reach} and ${one ? 'its' : 'their'} ${count === 1 ? '1 chat becomes' : `${count} chats become`} read-only.` }
  }
  if (count === 0) return { action, body: UNDOABLE }
  return { action, body: count === 1 ? `Its 1 chat stays in your history but becomes read-only. ${UNDOABLE}` : `Its ${count} chats stay in your history but become read-only. ${UNDOABLE}` }
}

export function confirmRemoveBot(id: string): Promise<boolean> {
  const bot = botById(id)
  if (!bot || bot.id === SHIKIDAN_BOT_ID) return Promise.resolve(false)
  removing?.settle(false)
  const dialog = $<HTMLDialogElement>('bot-remove')
  const { body, action } = removeCopy(bot)
  $('bot-remove-head').textContent = `Remove ${bot.name}?`
  $('bot-remove-body').textContent = body
  $('bot-remove-confirm').textContent = action
  $('bot-remove-error').hidden = true
  dialog.querySelector('.bot-remove-face')!.replaceChildren(spirit(bot.look, 44, { state: 'blocked' }))
  if (!dialog.open) dialog.showModal()
  $('bot-remove-cancel').focus()
  return new Promise(settle => { removing = { bot, settle } })
}

async function removeConfirmed(): Promise<void> {
  if (!removing) return
  const { bot, settle } = removing
  const button = $<HTMLButtonElement>('bot-remove-confirm')
  button.disabled = true
  const ok = await fetch(`/api/bots/${encodeURIComponent(bot.id)}`, { method: 'DELETE' }).then(response => response.ok || response.status === 404, () => false)
  button.disabled = false
  if (!ok) { $('bot-remove-error').hidden = false; return }
  removing = null
  $<HTMLDialogElement>('bot-remove').close()
  await reload()
  settle(true)
}

function newBotDialog(onCreated: (id: string) => void) {
  const dialog = $<HTMLDialogElement>('bot-new')
  const name = $<HTMLInputElement>('bot-new-name')
  const nameError = $('bot-new-name-error')
  const instructions = $<HTMLTextAreaElement>('bot-new-instructions')
  const counter = $('bot-new-count')
  const model = $<HTMLSelectElement>('bot-new-model')
  const fixedModel = $('bot-new-model-fixed')
  const create = $<HTMLButtonElement>('bot-new-create')
  const banner = $('bot-new-banner')
  const start = $('bot-new-start')
  const preview = $('bot-new-preview')
  const characters = [...dialog.querySelectorAll<HTMLButtonElement>('.bot-new-kind')]
  const colours = [...dialog.querySelectorAll<HTMLButtonElement>('.bot-new-swatch')]
  const hint = counter.textContent ?? ''
  let draft: Draft | null = null
  let saving = false

  function suggestedLook(preset: PickerBot): BotLook {
    const taken = new Set([preset.look.kind, ...listed().filter(bot => bot.kind === 'personal').map(bot => bot.look.kind)])
    const choices = characters.map(button => ({ kind: button.dataset.value!, palette: button.dataset.palette! }))
    return choices.find(choice => !taken.has(choice.kind)) ?? choices.find(choice => choice.kind !== preset.look.kind) ?? choices[0]!
  }

  function paintLook(): void {
    if (!draft) return
    preview.setAttribute('kind', draft.look.kind)
    preview.setAttribute('palette', draft.look.palette)
    for (const button of characters) button.setAttribute('aria-pressed', String(button.dataset.value === draft.look.kind))
    for (const button of colours) button.setAttribute('aria-pressed', String(button.dataset.value === draft.look.palette))
  }

  function check(): void {
    const length = instructions.value.length
    counter.toggleAttribute('data-count', length >= COUNT_FROM)
    counter.toggleAttribute('data-over', length > INSTRUCTIONS_MAX)
    counter.textContent = length >= COUNT_FROM ? `${length.toLocaleString('en-US')} / ${INSTRUCTIONS_MAX.toLocaleString('en-US')}` : hint
    create.disabled = saving || name.value.trim() === '' || length > INSTRUCTIONS_MAX
    create.textContent = saving ? 'Saving…' : 'Create bot'
  }

  function clearNameError(): void {
    nameError.hidden = true
    name.removeAttribute('aria-invalid')
  }

  function fill(preset: PickerBot, copy: PickerBot | null): void {
    draft = { preset, copy, look: copy?.look ?? suggestedLook(preset) }
    dialog.querySelector('.bot-new-from')!.textContent = `from ${preset.name}`
    name.value = ''
    instructions.value = copy?.instructions ?? preset.instructions
    const offered = personalModels(preset, providers.get(baseEngine(preset.engine))?.models ?? [])
    const models = offered.length > 0 ? offered : ['']
    const label = (entry: string | null): string => entry ? `${engineName(preset.engine)} · ${entry}` : engineName(preset.engine)
    model.replaceChildren(...models.map(entry => Object.assign(tag('option', '', label(entry || preset.model)), { value: entry })))
    const wanted = copy?.model ?? preset.model ?? ''
    model.value = models.includes(wanted) ? wanted : models[0]!
    const locked = models.length === 1
    model.hidden = locked
    fixedModel.hidden = !locked
    fixedModel.textContent = locked ? model.options[0]!.textContent : ''
    model.parentElement!.toggleAttribute('data-locked', locked)
    $<HTMLImageElement>('bot-new-engine').src = providerIcon(preset.engine)
    const asks = (copy ?? preset).canAsk.flatMap(id => listed().filter(bot => bot.id === id))
    $('bot-new-ask').replaceChildren(...(asks.length === 0 ? ['None'] : asks.flatMap(bot => [spirit(bot.look, 20), bot.name])))
    const tools = [POWER[preset.power].label, ...(preset.tools.web ? ['Web'] : [])].join(', ')
    const projects = preset.projectNames.join(', ')
    const facts: Array<[string, string]> = [['Tools', tools], ['Projects', projects || 'None'], ['AI family', engineName(preset.engine)], ['Visible to', 'Only you']]
    dialog.querySelector('.bot-new-why')!.textContent = `Set by ${preset.name}`
    dialog.querySelector('.bot-new-locked dl')!.replaceChildren(...facts.flatMap(([term, value]) => [tag('dt', '', term), tag('dd', '', value)]))
    dialog.querySelector('.bot-new-summary')!.textContent = [tools, projects || 'No projects', engineName(preset.engine)].join(' · ')
    banner.hidden = true
    clearNameError()
    paintLook()
    check()
  }

  function startFrom(preset: PickerBot): void {
    const typed = name.value
    fill(preset, null)
    name.value = typed
    check()
    for (const pill of start.querySelectorAll<HTMLElement>('[data-preset]')) pill.setAttribute('aria-pressed', String(pill.dataset.preset === preset.id))
  }

  function show(onlyBlank = false): void {
    $('bot-new-form').toggleAttribute('data-only-blank', onlyBlank)
    if (!dialog.open) dialog.showModal()
    if (onlyBlank) start.querySelector<HTMLElement>('[data-blank]')?.focus()
    else name.focus()
  }

  async function save(): Promise<void> {
    if (!draft || create.disabled) return
    const { preset, copy, look } = draft
    const body = {
      name: name.value.trim(), description: '', kind: 'personal', presetId: preset.id, look, engine: preset.engine, model: model.value || null,
      allowedModels: [], instructions: instructions.value, starters: [], tools: preset.tools, projects: [], roles: [], canAsk: (copy ?? preset).canAsk, limits: DEFAULT_LIMITS,
    }
    saving = true
    banner.hidden = true
    check()
    const response = await fetch('/api/bots', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const payload = (await response?.json().catch(() => null) ?? {}) as { bot?: { id?: unknown }; error?: unknown; field?: unknown }
    saving = false
    check()
    if (response?.ok && typeof payload.bot?.id === 'string') {
      dialog.close()
      onCreated(payload.bot.id)
      return
    }
    if (payload.field === 'name' && typeof payload.error === 'string') {
      nameError.textContent = payload.error
      nameError.hidden = false
      name.setAttribute('aria-invalid', 'true')
      name.focus()
      return
    }
    banner.querySelector('span')!.textContent = response?.status === 400 && typeof payload.error === 'string' ? payload.error : SAVE_FAILED
    banner.hidden = false
  }

  for (const button of characters) button.onclick = () => { if (draft) { draft.look = { ...draft.look, kind: button.dataset.value! }; paintLook() } }
  for (const button of colours) button.onclick = () => { if (draft) { draft.look = { ...draft.look, palette: button.dataset.value! }; paintLook() } }
  name.addEventListener('input', () => { clearNameError(); check() })
  instructions.addEventListener('input', check)
  create.onclick = () => void save()
  banner.querySelector('button')!.onclick = () => void save()
  $('bot-new-form').addEventListener('submit', (event) => { event.preventDefault(); void save() })
  for (const id of ['bot-new-cancel', 'bot-new-close']) $(id).onclick = () => dialog.close()

  return {
    usePreset(preset: PickerBot): void { start.hidden = true; fill(preset, null); show() },
    duplicate(bot: PickerBot): void {
      const preset = botById(bot.presetId)
      if (!preset) { toast(`${bot.name} is no longer available`); return }
      start.hidden = true
      fill(preset, bot)
      show()
    },
    startNew(): void {
      const presets = copyable()
      const pills = presets.map(preset => {
        const pill = tag('button', 'recent-pill')
        pill.type = 'button'
        pill.dataset.preset = preset.id
        pill.append(spirit(preset.look, 24), preset.name)
        pill.onclick = () => startFrom(preset)
        return pill
      })
      const blank = tag('button', 'recent-pill')
      blank.type = 'button'
      blank.dataset.blank = ''
      blank.innerHTML = `${icon('plus-icon')}Blank`
      blank.onclick = () => { dialog.close(); openBotConfig({ blank: true }) }
      start.querySelector('.bot-new-starts')!.replaceChildren(...pills, ...(isAdmin() ? [blank] : []))
      start.hidden = false
      name.value = ''
      if (presets[0]) startFrom(presets[0])
      else { draft = null; dialog.querySelector('.bot-new-from')!.textContent = ''; check() }
      show(presets.length === 0)
    },
  }
}

export function initBotsScreen(): void {
  const screen = $('bots')
  const host = screen.querySelector<HTMLElement>('.bots-sections')!
  const filters = screen.querySelector<HTMLElement>('.bots-filter')!
  const search = $<HTMLInputElement>('bots-search')
  const newBot = $<HTMLButtonElement>('bots-new')
  const phone = matchMedia(PHONE_QUERY)
  const created: string[] = []
  let fresh: string | null = null
  let role: string | null = null
  let signature = ''
  let opened: HTMLElement | null = null
  let origin: { id: string; next: string | null; kind: string } | null = null

  const dialog = newBotDialog((id) => {
    created.unshift(id)
    fresh = id
    setTimeout(() => { fresh = null; host.querySelector('.bots-row.fresh')?.classList.remove('fresh') }, FRESH_MS)
    void reload()
  })

  const rolesOf = (bot: PickerBot): string[] => {
    if (bot.kind === 'personal') return []
    const shared = bot.roles.filter(entry => entry !== 'admin')
    return shared.length > 0 ? shared : ['admin']
  }
  const roleName = (id: string): string => ROLES.find(([key]) => key === id)?.[1] ?? id

  function meta(bot: PickerBot): string {
    const projects = readableProjects(bot).join(', ')
    if (bot.kind === 'personal') return [projects, chatsOf(bot.id) > 0 ? plural(chatsOf(bot.id), 'chat') : ''].filter(Boolean).join(' · ')
    if (bot.kind !== 'preset') return ''
    const made = madeFrom(bot.id).length
    return made > 0 ? `${plural(made, 'bot')} made` : projects
  }

  function matches(bot: PickerBot, needle: string): boolean {
    if (needle === '') return true
    return [bot.name, bot.description, botById(bot.presetId)?.name ?? '', ...bot.roles.map(roleName), bot.model ?? ''].join('\n').toLowerCase().includes(needle.toLowerCase())
  }

  const rowFor = (id: string | null): HTMLElement | undefined => [...host.querySelectorAll<HTMLElement>('.bots-row')].find(row => id !== null && row.dataset.bot === id)
  const handleOf = (row: HTMLElement | undefined): HTMLElement | null =>
    row === undefined ? null : phone.matches ? row.querySelector('.bots-tap') : row.querySelector<HTMLElement>('.bots-more') ?? row.querySelector('.bots-chat')

  function remember(bot: PickerBot): void {
    origin = { id: bot.id, next: rowFor(bot.id)?.nextElementSibling?.getAttribute('data-bot') ?? null, kind: bot.kind }
  }

  function returnFocus(): void {
    if (!origin) return
    const { id, next, kind } = origin
    origin = null
    const section = host.querySelector(`.bots-section[data-kind="${kind}"]`)
    const first = section?.querySelector<HTMLElement>(phone.matches ? '.bots-tap, .bots-empty button' : '.bots-actions button, .bots-empty button') ?? null
    ;(handleOf(rowFor(id)) ?? handleOf(rowFor(next)) ?? first)?.focus()
  }

  function closeMenu(refocus: boolean): void {
    document.querySelector('.bots-menu')?.remove()
    if (!opened) return
    const trigger = opened
    opened = null
    trigger.setAttribute('aria-expanded', 'false')
    trigger.closest('.bots-row')?.classList.remove('menu-open')
    if (refocus) trigger.focus()
  }

  function openMenu(trigger: HTMLElement, label: string, entries: MenuEntry[]): void {
    const wasOpen = opened === trigger
    closeMenu(false)
    if (wasOpen) return
    const menu = tag('div', 'popover row-menu anchored bots-menu')
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', label)
    for (const entry of entries) {
      if (entry === 'divider') { menu.append(tag('div', 'divider')); continue }
      const item = tag('button', `row${entry.danger ? ' danger' : ''}`)
      item.type = 'button'
      item.setAttribute('role', 'menuitem')
      item.innerHTML = icon(entry.icon)
      item.append(tag('span', '', entry.label))
      item.onclick = () => { closeMenu(false); entry.run() }
      menu.append(item)
    }
    document.body.append(menu)
    const box = trigger.getBoundingClientRect()
    const above = box.top - MENU_GAP - menu.offsetHeight
    menu.style.top = `${Math.round(above >= VIEWPORT_MARGIN ? above : box.bottom + MENU_GAP)}px`
    menu.style.right = `${Math.max(VIEWPORT_MARGIN, Math.round(document.documentElement.clientWidth - box.right - MENU_PAST_TRIGGER))}px`
    opened = trigger
    trigger.setAttribute('aria-expanded', 'true')
    trigger.closest('.bots-row')?.classList.add('menu-open')
    menu.querySelector<HTMLElement>('.row')?.focus()
  }

  function menuEntries(bot: PickerBot): MenuEntry[] {
    const duplicate = { label: 'Duplicate', icon: 'duplicate-icon', run: () => { if (bot.kind !== 'personal') return openBotConfig({ draftFrom: bot.id }); remember(bot); dialog.duplicate(bot) } }
    const remove = { label: 'Remove…', icon: 'trash-icon', danger: true, run: () => { remember(bot); void confirmRemoveBot(bot.id).then(returnFocus) } }
    if (bot.kind === 'personal') return [{ label: 'Edit', icon: 'pencil-icon', run: () => openBotConfig({ id: bot.id }) }, duplicate, 'divider', remove]
    if (!isAdmin()) return []
    return [{ label: 'Configure and test', icon: 'pencil-icon', run: () => openBotConfig({ id: bot.id }) }, { label: 'Share with roles…', icon: 'users-icon', run: () => openBotConfig({ id: bot.id }, 'roles') }, duplicate, 'divider', remove]
  }

  async function chat(bot: PickerBot): Promise<void> {
    await reload()
    if (botById(bot.id)?.usable !== true) { toast(`${bot.name} is no longer available`); return }
    startChat(bot.id)
  }

  function button(className: string, iconId: string, label: string, run: () => void): HTMLButtonElement {
    const element = tag('button', className)
    element.type = 'button'
    element.innerHTML = icon(iconId)
    element.append(label)
    element.onclick = run
    return element
  }

  function rowElement(bot: PickerBot): HTMLElement {
    const row = tag('div', `bots-row${bot.id === fresh ? ' fresh' : ''}`)
    row.dataset.bot = bot.id
    const tile = tag('span', 'bots-tile')
    tile.style.setProperty('--tone', `var(--tone-${bot.look.palette})`)
    tile.append(spirit(bot.look, phone.matches ? 36 : 34, { calm: '1', track: '1' }))
    const ai = tag('span', 'bots-ai')
    ai.append(Object.assign(tag('img', 'bots-logo'), { src: providerIcon(bot.engine), alt: '' }), [engineName(bot.engine), bot.model].filter(Boolean).join(' · '))
    const who = tag('span', 'bots-who')
    who.append(tag('strong', 'bots-name', bot.name), ai)
    const power = tag('span', 'bot-tag')
    power.dataset.power = bot.power
    power.innerHTML = `${icon(POWER[bot.power].icon)}${POWER[bot.power].label}`
    const can = tag('span', 'bots-power')
    can.append(power, ...(bot.tools.web ? [Object.assign(tag('span', 'bots-tool', 'W'), { title: 'Web search' })] : []))
    const roles = tag('span', 'bots-roles')
    roles.append(...rolesOf(bot).map(id => { const chip = tag('span', 'bots-role', roleName(id)); chip.dataset.role = id; return chip }), tag('span', 'bots-meta', meta(bot)))
    const builtIn = bot.id === SHIKIDAN_BOT_ID
    const usePreset = (): void => { remember(bot); dialog.usePreset(bot) }
    const actions = tag('span', 'bots-actions')
    if (bot.kind === 'personal') actions.append(button('bots-alt', 'pencil-icon', 'Edit', () => openBotConfig({ id: bot.id })))
    if (bot.kind === 'preset' && !builtIn) actions.append(button('bots-alt', 'plus-icon', 'Use preset', usePreset))
    if (!isTheirs(bot)) actions.append(button('bots-chat', 'mk-chat', 'Chat', () => void chat(bot)))
    if (!builtIn && menuEntries(bot).length > 0) {
      const more = button('bots-more', 'more-icon', '', () => openMenu(more, bot.name, menuEntries(bot)))
      for (const [name, value] of [['aria-label', `More for ${bot.name}`], ['title', 'More'], ['aria-haspopup', 'menu'], ['aria-expanded', 'false']]) more.setAttribute(name, value)
      actions.append(more)
    } else {
      const gap = tag('span', 'bots-more-gap')
      gap.setAttribute('aria-hidden', 'true')
      actions.append(gap)
    }
    const tap = tag('button', 'bots-tap')
    tap.type = 'button'
    tap.setAttribute('aria-label', builtIn ? `Chat with ${bot.name}` : bot.name)
    if (!builtIn) tap.setAttribute('aria-haspopup', 'menu')
    tap.onclick = builtIn ? () => void chat(bot) : () => openMenu(tap, bot.name, [
      ...(isTheirs(bot) ? [] : [{ label: 'Chat', icon: 'mk-chat', run: () => void chat(bot) }]),
      ...(bot.kind === 'preset' ? [{ label: 'Use preset', icon: 'plus-icon', run: usePreset }] : []),
      ...menuEntries(bot),
    ])
    row.append(tile, who, can, roles, actions, tap)
    return row
  }

  function sectionElement(section: Section, bots: PickerBot[], query: string): HTMLElement[] {
    const all = bots.filter(bot => bot.kind === section.kind && !isTheirs(bot))
    if (all.length === 0 && section.kind !== 'personal') return []
    if (section.kind === 'personal') all.sort((a, b) => (created.indexOf(a.id) + 1 || Infinity) - (created.indexOf(b.id) + 1 || Infinity))
    const allowed = role !== null && section.kind !== 'personal' ? all.filter(bot => bot.roles.includes(role!)) : all
    const rows = allowed.filter(bot => matches(bot, query))
    const empty = section.kind === 'personal' && all.length === 0 && query === ''
    const line = rows.length > 0 || empty ? section.hint : query !== '' ? `No ${section.noun} match ‘${query}’.` : allowed.length < all.length ? `No ${section.noun} for ${roleName(role!)}.` : null
    if (line === null) return []
    const element = tag('section', 'bots-section')
    element.dataset.kind = section.kind
    element.setAttribute('aria-label', section.title)
    element.toggleAttribute('data-empty', rows.length === 0 && !empty)
    const head = tag('div', 'bots-section-head')
    const count = tag('span', 'bots-n', String(rows.length))
    count.hidden = rows.length === 0
    head.append(tag('strong', '', section.title), count, tag('span', 'bots-hint', line))
    element.append(head)
    if (rows.length > 0) {
      const card = tag('div', 'bots-card')
      card.append(...rows.map(rowElement))
      element.append(card)
    } else if (empty) {
      const card = tag('div', 'bots-empty')
      const words = tag('span', '')
      const presets = bots.some(bot => bot.kind === 'preset')
      words.append(tag('strong', '', 'No bots of your own yet'), tag('p', '', presets ? 'Pick a preset below and make it yours, or start a chat with one directly.' : isAdmin() ? 'Make one with New bot, or start a chat with a bot below.' : 'Start a chat with a bot below.'))
      const browse = button('', 'search-icon', 'Browse presets', () => {
        const presets = host.querySelector<HTMLElement>('.bots-section[data-kind="preset"]')
        presets?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        presets?.querySelector<HTMLElement>(phone.matches ? '.bots-tap' : '.bots-actions button')?.focus({ preventScroll: true })
      })
      browse.querySelector('svg')?.remove()
      card.append(spirit({ kind: 'mochi', palette: 'sakura' }, 44, {}), words, ...(presets ? [browse] : []))
      element.append(card)
    }
    return [element]
  }

  function peopleSection(bots: PickerBot[], query: string): HTMLElement[] {
    if (!seesEveryone(viewer)) return []
    const ownerOf = (bot: PickerBot): string => owners.get(bot.id) ?? ''
    const theirs = bots.filter(isTheirs)
    if (theirs.length === 0) return []
    const allowed = role === null ? theirs : theirs.filter(bot => names.get(ownerOf(bot))?.role === role)
    const rows = allowed.filter(bot => matches(bot, query))
    const element = tag('section', 'bots-section')
    element.dataset.kind = 'people'
    element.setAttribute('aria-label', 'People’s bots')
    element.toggleAttribute('data-empty', rows.length === 0)
    const head = tag('div', 'bots-section-head')
    const count = tag('span', 'bots-n', String(rows.length))
    count.hidden = rows.length === 0
    head.append(tag('strong', '', 'People’s bots'), count, tag('span', 'bots-hint', rows.length > 0 ? PEOPLE_HINT : query !== '' ? `No people’s bots match ‘${query}’.` : `No people’s bots for ${roleName(role ?? '')}.`))
    element.append(head)
    const byOwner = new Map<string, PickerBot[]>()
    for (const bot of rows) byOwner.set(ownerOf(bot), [...byOwner.get(ownerOf(bot)) ?? [], bot])
    const nameOf = (id: string): string => names.get(id)?.name ?? 'Removed person'
    for (const id of [...byOwner.keys()].sort((a, b) => nameOf(a).localeCompare(nameOf(b)))) {
      const group = tag('div', 'bots-owner-group')
      group.dataset.owner = id
      const card = tag('div', 'bots-card')
      card.append(...byOwner.get(id)!.map(rowElement))
      group.append(tag('p', 'bots-owner', nameOf(id)), card)
      element.append(group)
    }
    return [element]
  }

  function paintFilter(bots: PickerBot[]): void {
    const focused = filters.contains(document.activeElement) ? [...filters.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement) : -1
    const shared = bots.filter(bot => bot.kind !== 'personal')
    const chip = (id: string | null, label: string, count: number): HTMLButtonElement => {
      const element = tag('button', 'bots-chip')
      element.type = 'button'
      element.setAttribute('aria-pressed', String(id === role))
      element.append(label, tag('span', '', String(count)))
      element.onclick = () => { role = id; paint() }
      return element
    }
    filters.replaceChildren(chip(null, 'All roles', bots.length), ...ROLES.map(([id, label]) => chip(id, label, shared.filter(bot => bot.roles.includes(id)).length)), tag('span', 'bots-filter-note', 'Filter applies to presets, general bots and people’s bots'))
    if (focused >= 0) filters.querySelectorAll('button')[focused]?.focus()
  }

  function paint(): void {
    closeMenu(false)
    const bots = listed()
    screen.querySelector('.bots-count')!.textContent = `${plural(bots.length, 'bot')} · ${ROLES.length} roles`
    filters.hidden = !isAdmin()
    if (isAdmin()) paintFilter(bots)
    newBot.hidden = !isAdmin() && copyable().length === 0
    const query = search.value.trim()
    const active = document.activeElement instanceof HTMLElement && host.contains(document.activeElement) ? document.activeElement : null
    const kept = active ? { bot: active.closest<HTMLElement>('.bots-row')?.dataset.bot ?? null, part: active.classList[0] } : null
    host.replaceChildren(...SECTIONS.flatMap(section => sectionElement(section, bots, query)), ...peopleSection(bots, query))
    if (kept?.part) rowFor(kept.bot)?.querySelector<HTMLElement>(`.${kept.part}`)?.focus()
  }

  function repaint(): void {
    const next = JSON.stringify([feed, [...chats], [...providers], [...owners], viewer, [...names]])
    if (next === signature) return
    signature = next
    paint()
  }

  search.addEventListener('input', paint)
  newBot.onclick = () => { origin = null; dialog.startNew() }
  $('bot-new').addEventListener('close', returnFocus)
  phone.addEventListener('change', paint)
  $('bot-remove-confirm').onclick = () => void removeConfirmed()
  $('bot-remove-cancel').onclick = () => $<HTMLDialogElement>('bot-remove').close()
  $('bot-remove').addEventListener('close', () => { removing?.settle(false); removing = null })
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && opened) { event.preventDefault(); closeMenu(true) } })
  document.addEventListener('click', (event) => {
    if (opened && event.target instanceof Node && !opened.contains(event.target) && !(event.target as Element).closest?.('.bots-menu')) closeMenu(false)
  })
  addEventListener('quiet:bots', (event) => {
    const detail = (event as CustomEvent<unknown>).detail
    const next = readFeed(detail)
    if (next === null) return
    feed = next
    owners = new Map(readArray((detail as { bots?: unknown } | null)?.bots).flatMap(entry => typeof entry.id === 'string' && typeof entry.owner === 'string' ? [[entry.id, entry.owner] as const] : []))
    repaint()
  })
  addEventListener('quiet:history', (event) => {
    const counts = new Map<string, number>()
    for (const item of readArray((event as CustomEvent<unknown>).detail)) if (item.kind === 'chat' && typeof item.bot === 'string') counts.set(item.bot, (counts.get(item.bot) ?? 0) + 1)
    chats = counts
    repaint()
  })
  addEventListener('quiet:screen', (event) => {
    closeMenu(false)
    if ((event as CustomEvent<string>).detail === 'bots') void reload()
  })
  async function learnViewer(): Promise<void> {
    viewer = await me()
    if (seesEveryone(viewer)) names = await people()
    repaint()
  }
  void learnViewer()
  addEventListener('quiet:people', () => void learnViewer())
  void getJson('/api/providers').then(result => {
    if (!result.ok) return
    const models = (value: unknown): string[] => Array.isArray(value) ? value.filter((model): model is string => typeof model === 'string') : []
    providers = new Map(readArray(result.data.providers).flatMap(entry => typeof entry.id === 'string' && typeof entry.name === 'string' ? [[entry.id, { name: entry.name, models: models(entry.models) }] as const] : []))
    repaint()
  })
}
