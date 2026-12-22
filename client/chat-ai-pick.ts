import { getJson, isMobileLayout, onMobileLayoutChange, providerIcon, readArray } from './shared'
import { baseEngine } from '../server/claude-account-name'
import { closeSheet, presentMenu } from './touch-sheet'

export type ChatAi = { engine: string; name: string; isDefault: boolean }
type Shown = { chat: string; bot: string; ranOn: string | undefined }

const lists = new Map<string, Promise<ChatAi[]>>()
const picks = new Map<string, string>()
const box = document.getElementById('chat-ai') as HTMLElement
const select = box.querySelector('select') as HTMLSelectElement
const chip = document.getElementById('chat-ai-chip') as HTMLButtonElement | null
let shown: Shown | null = null
let drawn: ChatAi[] | null = null

export function aisFor(botId: string): Promise<ChatAi[]> {
  const cached = lists.get(botId)
  if (cached !== undefined) return cached
  const loading = getJson(`/api/bots/${encodeURIComponent(botId)}/ais`).then(result => {
    if (!result.ok) lists.delete(botId)
    return readArray(result.ok ? result.data.ais : []).flatMap(ai => typeof ai.engine === 'string' && typeof ai.name === 'string' ? [{ engine: ai.engine, name: ai.name, isDefault: ai.isDefault === true }] : [])
  })
  lists.set(botId, loading)
  return loading
}

export const pickedAi = (chat: string): string | undefined => picks.get(chat)

export function pickAi(chat: string, engine: string | null): void {
  if (engine === null) picks.delete(chat)
  else picks.set(chat, engine)
}

select.addEventListener('change', () => { if (shown !== null) pickAi(shown.chat, select.value) })

function syncChip(): void {
  if (chip === null) return
  chip.hidden = box.hidden || !isMobileLayout()
  if (chip.hidden) return
  chip.querySelector('span')!.textContent = select.selectedOptions[0]?.textContent ?? ''
  chip.querySelector('img')?.setAttribute('src', providerIcon(select.value))
}

onMobileLayoutChange(syncChip)

const SWITCH_NOTE = 'Another Claude account carries on the same session. Other AIs get the conversation as text.'

function aiDetail(option: HTMLOptionElement): string {
  const effect = option.selected ? 'In use' : baseEngine(option.value) === baseEngine(select.value) ? 'Carries on this session' : 'Gets the conversation as text'
  return option.title === 'Default' ? `Default · ${effect}` : effect
}

function aiRow(option: HTMLOptionElement): HTMLButtonElement {
  const row = Object.assign(document.createElement('button'), { type: 'button', className: 'row ai-row' })
  const name = Object.assign(document.createElement('span'), { className: 'ai-name', textContent: option.textContent })
  name.append(Object.assign(document.createElement('small'), { className: 'ai-detail', textContent: aiDetail(option) }))
  row.append(Object.assign(document.createElement('img'), { src: providerIcon(option.value), alt: '' }), name)
  row.setAttribute('role', 'menuitemradio')
  row.setAttribute('aria-checked', String(option.selected))
  row.onclick = () => {
    select.value = option.value
    select.dispatchEvent(new Event('change'))
    syncChip()
    closeSheet()
    chip?.focus()
  }
  return row
}

function openAiSheet(anchor: HTMLButtonElement): void {
  const menu = Object.assign(document.createElement('div'), { className: 'popover row-menu' })
  menu.setAttribute('role', 'menu')
  menu.append(...[...select.options].map(aiRow))
  anchor.setAttribute('aria-expanded', 'true')
  syncChip()
  const bot = document.getElementById('chat-head-name')?.textContent || 'This bot'
  presentMenu(menu, { title: 'AI for this chat', subtitle: `${bot} can use ${select.options.length}`, note: SWITCH_NOTE, anchor, onClose: () => anchor.setAttribute('aria-expanded', 'false') })
  menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
}

chip?.addEventListener('click', () => openAiSheet(chip))

function draw(view: Shown, ais: ChatAi[]): void {
  box.hidden = ais.length < 2
  if (drawn !== ais) select.replaceChildren(...ais.map(ai => Object.assign(document.createElement('option'), { value: ai.engine, textContent: ai.name, title: ai.isDefault ? 'Default' : '' })))
  drawn = ais
  const wanted = pickedAi(view.chat) ?? view.ranOn
  const value = ais.some(ai => ai.engine === wanted) ? wanted! : ais[0]?.engine ?? ''
  if (select.value !== value) select.value = value
  syncChip()
}

export function paintAiPick(chat: string | null, bot: string | null, ranOn: string | undefined): void {
  const view = chat === null || bot === null ? null : { chat, bot, ranOn }
  if (view === null || view.bot !== shown?.bot) box.hidden = true
  syncChip()
  shown = view
  if (view !== null) void aisFor(view.bot).then(ais => { if (shown === view) draw(view, ais) })
}
