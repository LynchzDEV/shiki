import type { Turn } from './chat-view'
import type { CastBot } from './group-cast'
import { firstName } from './names'
import { readGroups } from './roster'
import { readArray, type JsonRecord } from './shared'

export type GroupHead = { id: string; name: string; removed: boolean; owner: string | null; bots: CastBot[]; people: Array<{ id: string; name: string }>; speakers: Record<string, string>; chats: number }
export type GroupChoice = { id: string; name: string; owner: string | null; bots: CastBot[]; people: Array<{ id: string; name: string }>; chats: number; canEdit: boolean; addable: string[] }

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
const people = (value: unknown): Array<{ id: string; name: string }> => readArray(value).flatMap(entry => typeof entry.id === 'string' && typeof entry.name === 'string' ? [{ id: entry.id, name: entry.name }] : [])

export function readGroupHead(value: unknown): GroupHead | null {
  const data = value as JsonRecord | null | undefined
  if (typeof data?.id !== 'string' || typeof data.name !== 'string') return null
  const bots = readGroups({ groups: [{ id: data.id, name: data.name, botViews: data.bots }] })[0]?.bots ?? []
  const speakers = Object.fromEntries(Object.entries((data.speakers ?? {}) as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  return { id: data.id, name: data.name, removed: data.removed === true, owner: typeof data.owner === 'string' ? data.owner : null, bots, people: people(data.people), speakers, chats: typeof data.chats === 'number' ? data.chats : 0 }
}

export function readGroupChoices(payload: unknown): GroupChoice[] {
  const data = (payload ?? {}) as JsonRecord
  const shown = readGroups(data)
  return readArray(data.groups).flatMap(view => {
    const group = shown.find(entry => entry.id === view.id)
    if (group === undefined) return []
    return [{ id: group.id, name: group.name, owner: typeof view.owner === 'string' ? view.owner : null, bots: group.bots, people: group.people.map(id => ({ id, name: group.names[id] ?? id })), chats: typeof view.chats === 'number' ? view.chats : 0, canEdit: view.canEdit === true, addable: strings(view.addable) }]
  })
}

export const headOfChoice = (choice: GroupChoice): GroupHead => ({ id: choice.id, name: choice.name, removed: false, owner: choice.owner, bots: choice.bots, people: choice.people, speakers: {}, chats: choice.chats })

export const writesInGroup = (group: GroupHead, viewer: { teamMode: boolean; userId: string | null }): boolean =>
  !group.removed && (!viewer.teamMode || group.people.some(person => person.id === viewer.userId))

export const newestAnswer = (turns: readonly Turn[]): Turn | undefined => turns.findLast(turn => !turn.running && !turn.failed && !turn.stopped && turn.speaker !== undefined)

export function speakerState(turn: Turn, bot: CastBot, newest: Turn | undefined): string {
  if (turn.running) return 'talking'
  if (!bot.awake) return 'sleep'
  if (turn.cards.some(card => card.blocked !== null)) return 'blocked'
  return turn.id === newest?.id ? 'happy' : 'idle'
}

export function skippedRow(turn: Turn, bots: readonly CastBot[]): HTMLElement {
  const row = Object.assign(document.createElement('div'), { className: 'chat-skips' })
  for (const id of turn.skipped ?? []) row.append(Object.assign(document.createElement('p'), { className: 'chat-skipped', textContent: `${bots.find(bot => bot.id === id)?.name ?? 'A bot'} isn’t available, so it was skipped.` }))
  return row
}

export function senderOf(by: string | null | undefined, group: GroupHead | null, viewer: string | null): string | null {
  if (group === null || typeof by !== 'string' || by === viewer) return null
  return firstName(group.people.find(person => person.id === by)?.name ?? 'Someone')
}
