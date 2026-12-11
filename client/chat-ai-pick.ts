import { getJson, readArray } from './shared'

export type ChatAi = { engine: string; name: string; isDefault: boolean }
type Shown = { chat: string; bot: string; ranOn: string | undefined }

const lists = new Map<string, Promise<ChatAi[]>>()
const picks = new Map<string, string>()
const box = document.getElementById('chat-ai') as HTMLElement
const select = box.querySelector('select') as HTMLSelectElement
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

function draw(view: Shown, ais: ChatAi[]): void {
  box.hidden = ais.length < 2
  if (drawn !== ais) select.replaceChildren(...ais.map(ai => Object.assign(document.createElement('option'), { value: ai.engine, textContent: ai.isDefault ? `${ai.name} (default)` : ai.name })))
  drawn = ais
  const wanted = pickedAi(view.chat) ?? view.ranOn
  const value = ais.some(ai => ai.engine === wanted) ? wanted! : ais[0]?.engine ?? ''
  if (select.value !== value) select.value = value
}

export function paintAiPick(chat: string | null, bot: string | null, ranOn: string | undefined): void {
  const view = chat === null || bot === null ? null : { chat, bot, ranOn }
  if (view === null || view.bot !== shown?.bot) box.hidden = true
  shown = view
  if (view !== null) void aisFor(view.bot).then(ais => { if (shown === view) draw(view, ais) })
}
