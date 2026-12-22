import { reveal } from './morph'
import { closeSheet, presentMenu } from './touch-sheet'
import { isPhoneVersion, errorText, getJson, postJson, providerName, putJson, readArray, terminalEngineName, type JsonRecord } from './shared'
import { readViewer, roleLabel } from './viewer'
import { initials } from './names'
import { defineShape, readLook, type SpiritLook } from './spirit-shapes'

export type Power = 'talk' | 'read' | 'full'
export type BotLook = SpiritLook
export type BotTools = { read: boolean; edit: boolean; web: boolean }
export type PickerBot = { id: string; name: string; description: string; kind: string; ownerId: string; presetId: string | null; look: BotLook; engine: string; engines: string[]; model: string | null; allowedModels: string[]; projects: string[]; projectNames: string[]; hasRepos: boolean; missingProjects?: string[]; tools: BotTools; web: boolean; apps: string[]; roles: string[]; canAsk: string[]; askable: string[]; botsCanAsk: boolean; instructions: string; power: Power; usable: boolean; unavailable: string | null; mine: boolean }
export type RemovedBot = { id: string; name: string; look: BotLook; removedAt?: string }
export type BotsFeed = { bots: PickerBot[]; recent: string[]; lastBotId: string | null; removed: RemovedBot[] }
export type BotGroup = { label: string; bots: PickerBot[] }
export type PickedBot = { id: string; engine: string; ownProject: boolean }
export type BotAsk = { bot: PickedBot | null; pending: boolean }
type Chip = { kind: 'pending' } | { kind: 'pick' } | { kind: 'bot'; bot: PickerBot } | { kind: 'locked'; name: string; look: BotLook; power: Power | null; asleep: boolean }

export const POWER: Record<Power, { label: string; icon: string; rule: string; long: string }> = {
  talk: { label: 'Talk only', icon: 'mk-chat', rule: 'It can’t open files or run commands.', long: 'Talk only. It can’t open files or run commands.' },
  read: { label: 'Reads files', icon: 'eye-icon', rule: 'Can read files in its projects. It can’t change them or run commands.', long: 'Can read files in its projects. It can’t change them or run commands.' },
  full: { label: 'Full access', icon: 'terminal-icon', rule: 'It can edit files and run commands.', long: 'Full access. It can edit files and run commands.' },
}

const SHIKIDAN_BOT_ID = 'shikidan'
const GROUP_MAX = 8
const GROUP_FULL = 'A group holds up to 8 bots.'
const SEARCH_FROM = 8
const RECENT_ROWS = 3
const RECENT_PILLS = 4
const REMOVED_BOT: RemovedBot = { id: '', name: 'Removed bot', look: { kind: 'mochi', palette: 'paper' } }

const text = (value: unknown): string => typeof value === 'string' ? value : ''
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
const lookOf = readLook
export const takesQuestions = (kind: string, botsCanAsk: unknown): boolean => (kind === 'general' || kind === 'preset') && botsCanAsk !== false

export const basename = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path

export function readFeed(payload: unknown): BotsFeed | null {
  const data = payload as JsonRecord | null
  if (!Array.isArray(data?.bots)) return null
  const bots = readArray(data.bots).flatMap((bot): PickerBot[] => {
    const look = lookOf(bot.look)
    if (typeof bot.id !== 'string' || typeof bot.name !== 'string' || look === null) return []
    const power = bot.power === 'full' || bot.power === 'read' ? bot.power : 'talk'
    const tools = bot.tools as JsonRecord | undefined
    return [{ id: bot.id, name: bot.name, description: text(bot.description), kind: text(bot.kind), ownerId: text(bot.ownerId), presetId: typeof bot.presetId === 'string' ? bot.presetId : null, look, engine: text(bot.engine), engines: strings(bot.engines).length > 0 ? strings(bot.engines) : [text(bot.engine)], model: typeof bot.model === 'string' ? bot.model : null, allowedModels: strings(bot.allowedModels), projects: strings(bot.projects), projectNames: strings(bot.projectNames), hasRepos: bot.hasRepos === true, missingProjects: strings(bot.missingProjects), tools: { read: tools?.read === true, edit: tools?.edit === true, web: tools?.web === true }, web: tools?.web === true, apps: strings(bot.apps), roles: strings(bot.roles), canAsk: strings(bot.canAsk), askable: strings(bot.askable), botsCanAsk: takesQuestions(text(bot.kind), bot.botsCanAsk), instructions: text(bot.instructions), power, usable: bot.usable === true, unavailable: typeof bot.unavailable === 'string' ? bot.unavailable : null, mine: bot.mine !== false }]
  })
  const removed = readArray(data.removed).flatMap((bot): RemovedBot[] => {
    const look = lookOf(bot.look)
    return typeof bot.id === 'string' && typeof bot.name === 'string' && look !== null ? [{ id: bot.id, name: bot.name, look, ...(typeof bot.removedAt === 'string' ? { removedAt: bot.removedAt } : {}) }] : []
  })
  return { bots, recent: strings(data.recent), lastBotId: typeof data.lastBotId === 'string' ? data.lastBotId : null, removed }
}

export const isTheirs = (bot: PickerBot): boolean => bot.kind === 'personal' && !bot.mine
const listedOf = (feed: BotsFeed | null): PickerBot[] => feed?.bots.filter(bot => bot.usable && !isTheirs(bot)) ?? []

export function pickerGroups(feed: BotsFeed, query: string): BotGroup[] {
  const listed = listedOf(feed)
  const needle = query.trim().toLowerCase()
  const matches = (bot: PickerBot): boolean => `${bot.name}\n${bot.description}`.toLowerCase().includes(needle)
  return [
    { label: 'Recent', bots: listed.length < SEARCH_FROM ? [] : feed.recent.slice(0, RECENT_ROWS).flatMap(id => listed.filter(bot => bot.id === id)) },
    { label: 'My bots', bots: listed.filter(bot => bot.kind === 'personal') },
    { label: `Presets for ${roleLabel()}`, bots: listed.filter(bot => bot.kind === 'preset') },
    { label: 'General bots', bots: listed.filter(bot => bot.kind === 'general') },
  ].map(group => ({ ...group, bots: group.bots.filter(matches) })).filter(group => group.bots.length > 0)
}

const presetOf = (bot: PickerBot, feed: BotsFeed): PickerBot | undefined => bot.kind === 'personal' ? feed.bots.find(entry => entry.id === bot.presetId) : undefined

export const readableProjects = (bot: PickerBot): string[] => bot.power === 'talk' ? [] : bot.projectNames

export function botLine(bot: PickerBot, feed: BotsFeed, provider: (engine: string) => string): string {
  const builtIn = bot.id === SHIKIDAN_BOT_ID
  const ai = builtIn ? '' : [provider(bot.engine), bot.model].filter(Boolean).join(' ')
  const preset = presetOf(bot, feed)
  const projects = readableProjects(bot)
  const where = projects.length > 0 ? projects.join(', ') : preset ? `from ${preset.name}` : ''
  if (builtIn && where === '') return bot.description
  return [ai, where, bot.web ? 'web' : ''].filter(part => part !== '').join(' · ')
}

export const tag = <K extends keyof HTMLElementTagNameMap>(name: K, className: string, content?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(content === undefined ? {} : { textContent: content }) })
export const icon = (id: string, className = ''): string => `<svg${className ? ` class="${className}"` : ''} aria-hidden="true"><use href="#${id}"/></svg>`

export function spirit(look: BotLook, size: number, extra: Record<string, string> = { calm: '1' }): HTMLElement {
  const element = document.createElement('shiki-spirit')
  if (look.shape) defineShape(look.kind, look.shape)
  for (const [name, value] of Object.entries({ kind: look.kind, palette: look.palette, size: String(size), ...extra })) element.setAttribute(name, value)
  element.setAttribute('aria-hidden', 'true')
  return element
}

function kindLine(bot: PickerBot, feed: BotsFeed): string {
  if (bot.kind === 'general') return 'General bot'
  if (bot.kind !== 'personal') return `Preset for ${roleLabel()}`
  const preset = presetOf(bot, feed)
  return preset ? `My bot · from ${preset.name}` : 'My bot'
}

export function botCardParts(bot: PickerBot, feed: BotsFeed, provider: (engine: string) => string): HTMLElement[] {
  const head = tag('div', 'bot-card-head')
  const names = tag('span', '')
  names.append(tag('strong', 'bot-card-name', bot.name), tag('span', 'bot-card-kind', kindLine(bot, feed)))
  head.append(spirit(bot.look, 44, { track: '1' }), names)
  const power = tag('div', 'bot-card-power')
  power.innerHTML = icon(POWER[bot.power].icon)
  power.append(tag('strong', '', POWER[bot.power].label), tag('span', '', POWER[bot.power].rule))
  const facts = tag('dl', 'bot-card-facts')
  const asks = bot.canAsk.flatMap(id => feed.bots.filter(entry => entry.id === id).map(entry => entry.name))
  const rows: Array<[string, string]> = [['AI', [provider(bot.engine), bot.model].filter(Boolean).join(' · ')], ['Projects', readableProjects(bot).join(', ') || 'None'], ['Can ask', asks.join(', ') || 'None']]
  for (const [label, value] of rows) if (label !== 'Projects' || bot.id !== SHIKIDAN_BOT_ID) facts.append(tag('dt', '', label), tag('dd', '', value))
  const said = bot.instructions.trim()
  return [head, power, facts, ...(said === '' ? [] : [tag('p', 'bot-card-said', `“${said}”`)])]
}

export function initBotPicker(): void {
  const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
  const chip = $('bot-chip') as HTMLButtonElement
  const menu = $('bot-menu')
  const list = $('bot-list')
  const searchField = $('bot-search-field')
  const search = $('bot-search') as HTMLInputElement
  const card = $('bot-card')
  const pills = $('recent-bots')
  const message = $('message') as HTMLTextAreaElement
  const send = $('composer').querySelector('.send') as HTMLButtonElement
  const typedPlaceholder = message.placeholder
  let feed: BotsFeed | null = null
  let failed = false
  let signature = ''
  let picked: string | null = null
  let held: string | null = null
  let inChat = false
  let chatBot: string | null = null
  let chatGroup: Extract<Chip, { kind: 'locked' }> | null = null
  let forBot = false
  let names = new Map<string, string>()
  let groupFeed: { groups: Array<{ id: string; bots: string[]; addable: string[] }>; people: Array<{ id: string; name: string }> } = { groups: [], people: [] }
  let addTo: { id: string; bots: string[]; addable: string[] } | null = null
  let checked: string[] = []
  let joining: string[] = []
  let footNote = ''
  const foot = Object.assign(tag('div', 'pick-foot'), { id: 'pick-foot', hidden: true })
  const footNoteLine = Object.assign(tag('span', 'pick-note'), { id: 'pick-note' })
  footNoteLine.setAttribute('role', 'status')
  const startButton = Object.assign(tag('button', 'pick-start'), { id: 'pick-start', type: 'button' })
  foot.append(footNoteLine, startButton)
  list.after(foot)

  const provider = (engine: string): string => names.get(engine) ?? providerName(engine)
  const listed = (): PickerBot[] => listedOf(feed)
  const isListed = (id: string | null): id is string => id !== null && listed().some(bot => bot.id === id)
  const pickedBot = (): PickerBot | undefined => listed().find(bot => bot.id === picked)
  const isOpen = (): boolean => chip.getAttribute('aria-expanded') === 'true' || (addTo !== null && !menu.hidden)
  const many = (): boolean => !inChat && addTo === null
  const toast = (detail: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail })) }
  const goneToast = (id: string): void => toast(`${[...feed?.bots ?? [], ...feed?.removed ?? []].find(bot => bot.id === id)?.name ?? 'This bot'} is no longer available`)
  const defaultPick = (): string | null => [feed?.lastBotId ?? null, ...(feed?.recent ?? []), SHIKIDAN_BOT_ID, listed()[0]?.id ?? null].find(isListed) ?? null

  function chipState(): Chip {
    if (!inChat) {
      const bot = pickedBot()
      if (bot) return { kind: 'bot', bot }
      return feed === null && !failed ? { kind: 'pending' } : { kind: 'pick' }
    }
    if (chatGroup !== null) return chatGroup
    if (chatBot === null || feed === null) return { kind: 'pending' }
    const bot = feed.bots.find(entry => entry.id === chatBot)
    if (bot?.usable) return { kind: 'locked', name: bot.name, look: bot.look, power: bot.power, asleep: false }
    const gone = bot ?? feed.removed.find(entry => entry.id === chatBot) ?? REMOVED_BOT
    return { kind: 'locked', name: gone.name, look: { ...gone.look, palette: 'paper' }, power: null, asleep: true }
  }

  function paintChip(): void {
    const state = chipState()
    chip.dataset.kind = state.kind
    const summary = document.getElementById('toolbar-sub')
    if (summary !== null) summary.textContent = state.kind === 'bot' ? `${state.bot.name} · ${provider(state.bot.engine)}` : ''
    chip.hidden = state.kind === 'locked' && !state.asleep
    const opens = state.kind === 'bot' || state.kind === 'pick'
    chip.tabIndex = opens ? 0 : -1
    for (const [name, value] of [['aria-haspopup', 'true'], ['aria-controls', 'bot-menu'], ['aria-expanded', String(isOpen())]]) {
      if (opens) chip.setAttribute(name, value)
      else chip.removeAttribute(name)
    }
    chip.replaceChildren()
    chip.style.removeProperty('--tone')
    if (state.kind === 'pick') chip.innerHTML = `${icon('bot-icon')}<span class="bot-chip-name">Pick a bot</span>${icon('chevron-icon', 'caret-sm')}`
    if (state.kind === 'bot' || state.kind === 'locked') {
      const [name, look, power, asleep] = state.kind === 'bot' ? [state.bot.name, state.bot.look, state.bot.power, false] : [state.name, state.look, state.power, state.asleep]
      chip.style.setProperty('--tone', `var(--tone-${look.palette})`)
      chip.append(spirit(look, 20, asleep ? { state: 'sleep' } : { calm: '1' }), tag('span', 'bot-chip-name', name))
      if (power) chip.insertAdjacentHTML('beforeend', icon(POWER[power].icon, 'bot-power'))
      if (state.kind === 'bot') chip.insertAdjacentHTML('beforeend', icon('chevron-icon', 'caret-sm'))
      chip.title = state.kind === 'bot' ? POWER[state.bot.power].long : `This chat stays with ${name}. Start a new chat to use another bot.`
    } else chip.title = ''
    const choosing = state.kind === 'pick'
    send.disabled = choosing
    message.placeholder = choosing ? 'Pick a bot to start' : typedPlaceholder
  }

  function paintPills(): void {
    const bots = listed()
    const recent = (feed?.recent ?? []).slice(0, RECENT_PILLS).flatMap(id => bots.filter(bot => bot.id === id))
    pills.hidden = forBot || bots.length < 2 || recent.length === 0
    const all = tag('button', 'recent-all')
    all.type = 'button'
    all.innerHTML = `All bots${icon('chevron-icon')}`
    all.onclick = () => open()
    pills.replaceChildren(...recent.map(bot => {
      const pill = tag('button', 'recent-pill')
      pill.type = 'button'
      pill.setAttribute('aria-pressed', String(bot.id === picked))
      pill.append(spirit(bot.look, 24), bot.name)
      pill.onclick = () => pick(bot.id)
      return pill
    }), all)
    fitPills()
  }

  function fitPills(): void {
    const shown = [...pills.querySelectorAll<HTMLElement>('.recent-pill')]
    for (const pill of shown) pill.hidden = false
    const all = pills.querySelector<HTMLElement>('.recent-all')
    if (!isPhoneVersion() || all === null) return
    while (shown.length > 0 && all.offsetTop > shown[0]!.offsetTop) shown.pop()!.hidden = true
  }

  function note(iconId: string, tone: string, head: string, body: string, action?: { label: string; run: () => void }): HTMLElement {
    const block = tag('div', 'bot-note')
    block.dataset.tone = tone
    block.innerHTML = `<span class="bot-note-icon">${icon(iconId)}</span>`
    const words = tag('span', '')
    words.append(tag('span', 'bot-note-head', head))
    if (body !== '') words.append(tag('span', 'bot-note-body', body))
    block.append(words)
    if (action) {
      const button = tag('button', 'bot-note-action')
      button.type = 'button'
      button.innerHTML = `${icon('mk-refresh')}${action.label}`
      button.onclick = action.run
      block.append(button)
    }
    return block
  }

  function rowElement(bot: PickerBot, current: boolean): HTMLButtonElement {
    const row = tag('button', `bot-row${current ? ' current' : ''}`)
    row.type = 'button'
    row.dataset.bot = bot.id
    const face = tag('span', 'bot-face')
    face.append(spirit(bot.look, isPhoneVersion() ? 30 : 28))
    const words = tag('span', 'bot-text')
    words.append(tag('span', 'bot-name', bot.name), tag('small', 'bot-line', botLine(bot, feed!, provider)))
    const power = tag('span', 'bot-tag')
    power.dataset.power = bot.power
    power.innerHTML = `${icon(POWER[bot.power].icon)}${POWER[bot.power].label}`
    const check = tag('span', 'bot-check')
    if (current) check.innerHTML = icon('check-icon')
    row.append(face, words, power, check)
    row.onclick = () => { if (addTo === null) pick(bot.id); else void addBot(bot.id) }
    return row
  }

  function checkBox(): HTMLElement {
    const box = tag('span', 'cfg-box')
    box.innerHTML = icon('check-icon')
    return box
  }

  function pickRow(row: HTMLButtonElement, bot: PickerBot): HTMLElement {
    const wrap = tag('div', 'pick-row')
    if (bot.kind === 'personal') { wrap.append(row, tag('span', 'pick-gap')); return wrap }
    const box = tag('button', 'pick-check')
    box.type = 'button'
    box.dataset.bot = bot.id
    box.setAttribute('role', 'checkbox')
    box.setAttribute('aria-checked', String(checked.includes(bot.id)))
    box.setAttribute('aria-label', `Add ${bot.name} to a group`)
    box.append(checkBox())
    box.onclick = () => toggleBot(bot.id)
    wrap.append(row, box)
    return wrap
  }

  function personRow(person: { id: string; name: string }): HTMLButtonElement {
    const row = tag('button', 'bot-row pick-person')
    row.type = 'button'
    row.dataset.person = person.id
    row.setAttribute('role', 'checkbox')
    row.setAttribute('aria-checked', String(joining.includes(person.id)))
    const face = tag('span', 'bot-face pick-ini', initials(person.name))
    const words = tag('span', 'bot-text')
    words.append(tag('span', 'bot-name', person.name))
    row.append(face, words, checkBox())
    row.onclick = () => {
      joining = joining.includes(person.id) ? joining.filter(id => id !== person.id) : [...joining, person.id]
      row.setAttribute('aria-checked', String(joining.includes(person.id)))
    }
    return row
  }

  function paintFoot(): void {
    foot.hidden = !many() || (checked.length === 0 && footNote === '')
    startButton.hidden = checked.length === 0
    startButton.textContent = checked.length >= 2 ? 'Start group' : 'Start chat'
    footNoteLine.textContent = footNote
  }

  function toggleBot(id: string): void {
    const showedPeople = checked.length >= 2
    footNote = ''
    if (checked.includes(id)) checked = checked.filter(entry => entry !== id)
    else if (checked.length >= GROUP_MAX) footNote = GROUP_FULL
    else checked = [...checked, id]
    for (const box of list.querySelectorAll<HTMLElement>('.pick-check')) box.setAttribute('aria-checked', String(checked.includes(box.dataset.bot ?? '')))
    if (showedPeople !== checked.length >= 2 && groupFeed.people.length > 0) {
      paintList()
      list.querySelector<HTMLElement>(`.pick-check[data-bot="${CSS.escape(id)}"]`)?.focus()
    }
    paintFoot()
  }

  async function startGroup(): Promise<void> {
    if (checked.length === 1) { pick(checked[0]!); return }
    const result = await postJson('/api/groups', { bots: checked, people: readViewer().teamMode ? joining : [] })
    if (!result.ok) { footNote = errorText(result); paintFoot(); return }
    close(false)
    dispatchEvent(new CustomEvent('quiet:open-group', { detail: String(result.data.id) }))
  }

  async function addBot(id: string): Promise<void> {
    const group = addTo
    if (group === null) return
    const result = await putJson(`/api/groups/${encodeURIComponent(group.id)}`, { bots: [...group.bots, id] })
    if (!result.ok) { toast(errorText(result)); return }
    close(false)
    dispatchEvent(new CustomEvent('quiet:groups-changed', { detail: group.id }))
  }

  function openAdd(groupId: string): void {
    const group = groupFeed.groups.find(entry => entry.id === groupId)
    if (group === undefined) return
    close(false)
    addTo = group
    menu.toggleAttribute('data-add', true)
    search.value = ''
    paintList()
    reveal(menu, true, 'left bottom')
    list.querySelector<HTMLElement>('.bot-row')?.focus()
  }

  function paintList(): void {
    const bots = addTo === null ? listed() : listed().filter(bot => addTo!.addable.includes(bot.id))
    const query = search.value
    searchField.hidden = failed || bots.length < SEARCH_FROM
    $('bot-count').textContent = `${bots.length} you can ${addTo === null ? 'start' : 'add'}`
    $('bot-count').hidden = query !== ''
    $('bot-clear').hidden = query === ''
    $('bot-all').textContent = searchField.hidden ? '' : `All ${bots.length}`
    const focused = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.bot-row')?.dataset.bot
    if (failed) {
      const last = pickedBot()
      list.replaceChildren(note('mk-refresh', 'error', 'Couldn’t load your bots', last ? `Your last bot, ${last.name}, is still picked.` : '', { label: 'Try again', run: () => void reload() }))
    } else if (bots.length === 0) {
      list.replaceChildren(note('lock-icon', 'muted', `No bots for ${roleLabel()} yet`, `An admin shares presets and general bots with each role. Ask them to share one with ${roleLabel()}.`))
    } else {
      const groups = addTo === null ? pickerGroups(feed!, query) : [{ label: '', bots: bots.filter(bot => bot.name.toLowerCase().includes(query.trim().toLowerCase())) }].filter(group => group.bots.length > 0)
      let marked = false
      const row = (bot: PickerBot): HTMLElement => {
        const current = addTo === null && !marked && bot.id === picked
        marked ||= current
        const element = rowElement(bot, current)
        return many() ? pickRow(element, bot) : element
      }
      const people = many() && checked.length >= 2 && readViewer().teamMode && groupFeed.people.length > 0 ? [tag('div', 'group-label', 'People'), ...groupFeed.people.map(personRow)] : []
      list.replaceChildren(...(groups.length === 0
        ? [note('search-icon', 'muted', `No bot matches ‘${query.trim()}’`, `Clear the search to see all ${bots.length}.`)]
        : [...groups.flatMap(group => [...(group.label === '' ? [] : [tag('div', 'group-label', group.label)]), ...group.bots.map(row)]), ...people]))
    }
    paintFoot()
    if (focused) list.querySelector<HTMLElement>(`.bot-row[data-bot="${CSS.escape(focused)}"]`)?.focus()
    fadeList()
  }

  function fadeList(): void {
    list.toggleAttribute('data-more', list.scrollTop + list.clientHeight < list.scrollHeight - 1)
  }

  function showCard(row: Element | null): void {
    const bot = listed().find(entry => entry.id === (row as HTMLElement | null)?.dataset.bot)
    card.hidden = !bot || !isOpen()
    if (bot && card.dataset.bot !== bot.id) {
      card.dataset.bot = bot.id
      card.replaceChildren(...botCardParts(bot, feed!, provider))
    }
  }

  function setQuery(query: string): void {
    search.value = query
    paintList()
  }

  function open(): void {
    if (isOpen() || (chip.dataset.kind !== 'bot' && chip.dataset.kind !== 'pick')) return
    search.value = ''
    checked = []
    joining = []
    footNote = ''
    paintList()
    reveal(menu, true, 'left bottom')
    chip.setAttribute('aria-expanded', 'true')
    presentMenu(menu, { title: 'Start a chat with', anchor: chip, onClose: () => close(false) })
    fadeList()
    if (!searchField.hidden) search.focus()
    else (list.querySelector<HTMLElement>('.bot-row.current') ?? list.querySelector<HTMLElement>('.bot-row, button'))?.focus()
    showCard(document.activeElement?.closest('.bot-row') ?? null)
  }

  function close(refocus: boolean): void {
    if (!isOpen()) return
    reveal(menu, false, 'left bottom')
    if (addTo === null) chip.setAttribute('aria-expanded', 'false')
    addTo = null
    menu.removeAttribute('data-add')
    card.hidden = true
    if (menu.closest('.touch-sheet') !== null) closeSheet()
    if (refocus) chip.focus()
  }

  function pick(id: string): void {
    picked = id
    close(false)
    paintChip()
    paintPills()
    message.focus()
  }

  function take(payload: unknown): void {
    const next = payload === null ? null : readFeed(payload)
    if (next === null) {
      failed = true
      signature = ''
      if (isOpen()) paintList()
      paintChip()
      return
    }
    const nextSignature = JSON.stringify(next)
    if (!failed && nextSignature === signature) return
    failed = false
    signature = nextSignature
    const before = listed()
    feed = next
    if (isOpen()) for (const bot of before) if (!isListed(bot.id)) toast(`${bot.name} is no longer available`)
    if (isListed(held)) picked = held
    else if (held !== null) { goneToast(held); forBot = false }
    held = null
    if (!isListed(picked)) picked = defaultPick()
    paintChip()
    paintPills()
    if (isOpen()) paintList()
    card.dataset.bot = ''
  }

  async function reload(): Promise<void> {
    const result = await getJson('/api/bots')
    take(result.ok ? result.data : null)
  }

  function onKey(event: KeyboardEvent): void {
    if (!isOpen()) return
    const rows = [...list.querySelectorAll<HTMLElement>('.bot-row')]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    const move = (row: HTMLElement | undefined): void => { event.preventDefault(); row?.focus(); showCard(row ?? null) }
    if (event.key === 'Escape') {
      event.preventDefault()
      if (search.value !== '') { setQuery(''); search.focus() } else close(true)
    } else if (event.key === 'ArrowDown') move(rows[at < 0 ? 0 : Math.min(at + 1, rows.length - 1)])
    else if (event.key === 'ArrowUp') {
      if (at > 0) move(rows[at - 1])
      else if (!searchField.hidden) { event.preventDefault(); search.focus() }
    } else if (event.key === 'Enter' && event.target === search) { event.preventDefault(); rows[0]?.click() }
    else if (event.target !== search && !searchField.hidden && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      search.focus()
      setQuery(search.value + event.key)
    }
  }

  chip.onclick = () => { if (isOpen()) close(true); else open() }
  chip.addEventListener('keydown', onKey)
  menu.addEventListener('keydown', onKey)
  search.addEventListener('input', () => paintList())
  $('bot-clear').onclick = () => { setQuery(''); search.focus() }
  startButton.onclick = () => void startGroup()
  $('bot-manage').onclick = () => { close(false); dispatchEvent(new CustomEvent('quiet:show', { detail: 'bots' })) }
  $('bot-terminal').onclick = () => { close(false); dispatchEvent(new CustomEvent('quiet:open-terminal', { detail: { restore: false } })) }
  if (typeof ResizeObserver === 'function') {
    let fitFrame = 0
    new ResizeObserver(() => { cancelAnimationFrame(fitFrame); fitFrame = requestAnimationFrame(fitPills) }).observe(pills)
  }
  list.addEventListener('scroll', fadeList, { passive: true })
  list.addEventListener('mouseover', (event) => { const row = (event.target as Element).closest('.bot-row'); if (row) showCard(row) })
  list.addEventListener('focusin', (event) => showCard((event.target as Element).closest('.bot-row')))
  menu.addEventListener('mouseleave', () => showCard(document.activeElement?.closest('.bot-row') ?? null))
  document.addEventListener('click', (event) => {
    if (isOpen() && event.target instanceof Element && event.target.isConnected && event.target.closest('.cast-add') === null && ![menu, chip, card, pills].some(host => host.contains(event.target as Node))) close(false)
  })

  addEventListener('quiet:bots', (event) => take((event as CustomEvent<unknown>).detail))
  addEventListener('quiet:groups', (event) => {
    const data = ((event as CustomEvent<unknown>).detail ?? {}) as JsonRecord
    groupFeed = {
      groups: readArray(data.groups).flatMap(group => typeof group.id === 'string' ? [{ id: group.id, bots: strings(group.bots), addable: strings(group.addable) }] : []),
      people: readArray(data.peopleChoices).flatMap(person => typeof person.id === 'string' && typeof person.name === 'string' ? [{ id: person.id, name: person.name }] : []),
    }
  })
  addEventListener('quiet:group-add-bot', (event) => openAdd((event as CustomEvent<string>).detail))
  addEventListener('quiet:collect-bot', (event) => {
    const ask = (event as CustomEvent<BotAsk>).detail
    const bot = inChat ? undefined : pickedBot()
    if (bot) ask.bot = { id: bot.id, engine: bot.engine, ownProject: bot.id !== SHIKIDAN_BOT_ID && bot.hasRepos }
    ask.pending = !inChat && feed === null && !failed
  })
  addEventListener('quiet:new-chat', () => {
    inChat = false
    chatBot = null
    chatGroup = null
    forBot = false
    close(false)
    if (feed !== null) picked = defaultPick()
    paintChip()
    paintPills()
  })
  addEventListener('quiet:pick-bot', (event) => {
    const id = (event as CustomEvent<{ botId?: unknown }>).detail?.botId
    if (typeof id !== 'string') return
    forBot = feed === null || isListed(id)
    if (feed === null) held = id
    else if (isListed(id)) pick(id)
    else goneToast(id)
    message.focus()
  })
  addEventListener('quiet:chat-open', () => {
    inChat = true
    chatBot = document.body.dataset.chatBot ?? null
    chatGroup = null
    close(false)
    paintChip()
  })
  addEventListener('quiet:group-open', () => {
    inChat = true
    chatBot = null
    chatGroup = null
    close(false)
    paintChip()
  })
  addEventListener('quiet:chat-group', (event) => {
    const detail = (event as CustomEvent<{ name: string; look: BotLook; power: string | null; asleep: boolean } | null>).detail
    chatGroup = detail === null ? null : { kind: 'locked', name: detail.name, look: detail.asleep ? { ...detail.look, palette: 'paper' } : detail.look, power: detail.power === 'talk' || detail.power === 'read' || detail.power === 'full' ? detail.power : null, asleep: detail.asleep }
    if (inChat) paintChip()
  })
  addEventListener('quiet:chat-bot', (event) => {
    chatBot = (event as CustomEvent<string>).detail
    if (inChat) paintChip()
  })

  void getJson('/api/providers').then(result => {
    if (!result.ok) return
    const known = readArray(result.data.providers).filter(entry => typeof entry.id === 'string' && typeof entry.name === 'string') as Array<{ id: string; name: string; signedIn?: unknown }>
    names = new Map(known.map(entry => [entry.id, entry.name]))
    $('bot-terminal-ais').textContent = known.filter(entry => entry.signedIn === true).map(entry => entry.id === 'claude' ? terminalEngineName(entry.id) : entry.name).join(', ')
    if (isOpen()) paintList()
  })
  paintChip()
}
