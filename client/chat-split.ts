import { splitPlan, type SplitPlan } from './terminal-state'

export type PaneFace = { kind: string; palette: string }
export type PaneHeader = { title: string; caption: string; logo?: string; face?: PaneFace }
export type ChatPaneHead = PaneHeader & { chat: string }
export type PaneChip = { id: string; header: PaneHeader; active: boolean }
export type PaneSource = { id: string; header?: PaneHeader }
export type PaneDrag = PaneSource & { x: number; y: number; drop: boolean; cancel?: true }
export type OpenBesideResult = 'full' | 'focused' | 'added'
export type OpenBeside = { source: PaneSource; result?: OpenBesideResult }

export const CHAT_PANE_LIMIT = 3
export const SPLIT_FULL = 'Up to 3 chats can share the screen. Close one to add another.'
export const SPLIT_KEY = 'skd.split'
const CHAT_PREFIX = 'chat:'
export const chatPaneId = (chat: string): string => `${CHAT_PREFIX}${chat}`
export const chatOfPane = (id: string): string | null => id.startsWith(CHAT_PREFIX) ? id.slice(CHAT_PREFIX.length) : null
export const chatPaneCount = (shown: readonly string[]): number => shown.filter(id => chatOfPane(id) !== null).length

export function chatDropPlan(dragged: string, shown: string[], zone: 'right' | 'bottom' | null): SplitPlan | 'full' {
  const plan = splitPlan(dragged, shown, zone)
  if (plan !== null && chatOfPane(dragged) !== null && chatPaneCount(shown) >= CHAT_PANE_LIMIT) return 'full'
  return plan
}

export const chatDragSource = (chat: { id: string; title: string }, caption: string) => ({
  id: chatPaneId(chat.id), header: { title: chat.title || 'Chat', caption },
})

export function paneChips(shown: readonly string[], headers: Readonly<Record<string, PaneHeader>>, active: string | null): PaneChip[] {
  if (shown.length < 2) return []
  return shown.flatMap(id => headers[id] === undefined ? [] : [{ id, header: headers[id], active: id === active }])
}

type SavedPanel = { id: string; params?: { header?: PaneHeader } }
export type SavedSplit = { panels: Record<string, SavedPanel>; [key: string]: unknown }

export function readSplit(raw: string | null): SavedSplit | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as Partial<SavedSplit> | null
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.panels !== 'object' || parsed.panels === null || typeof parsed.grid !== 'object') return null
    const ids = Object.keys(parsed.panels)
    return ids.length >= 2 && ids.some(id => chatOfPane(id) !== null) ? parsed as SavedSplit : null
  } catch {
    return null
  }
}

export function lostPanes(ids: readonly string[], terminals: readonly string[], chats: readonly string[] | null): string[] {
  return ids.filter(id => {
    const chat = chatOfPane(id)
    if (chat === null) return !terminals.includes(id)
    return chats !== null && !chats.includes(chat)
  })
}
