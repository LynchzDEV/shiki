import type { ThreadMessage } from './chat-view'

export type ThreadTurn = { id: string; rev: string; settled: boolean }
export type HeldThread = { root: string; turns: ThreadTurn[]; messages: ThreadMessage[][] }
export type Taken = { held: HeldThread | null; messages: ThreadMessage[] }

export function haveParam(held: HeldThread | null, root: string): string | null {
  if (held?.root !== root) return null
  const unsettled = held.turns.findIndex(turn => !turn.settled)
  const count = unsettled === -1 ? held.turns.length : unsettled
  return count === 0 ? null : `${count}.${held.turns[count - 1]!.rev}`
}

export function takeThread(held: HeldThread | null, root: string, data: { messages: unknown; turns?: unknown; from?: unknown }): Taken | null {
  const messages = (Array.isArray(data.messages) ? data.messages : []) as ThreadMessage[]
  if (!Array.isArray(data.turns)) return { held: null, messages }
  const turns = data.turns as ThreadTurn[]
  const from = typeof data.from === 'number' ? data.from : 0
  if (from > 0 && (held?.root !== root || held.messages.length < from)) return null
  const byTurn = new Map<string, ThreadMessage[]>()
  for (const message of messages) {
    const turn = byTurn.get(message.jobId)
    if (turn === undefined) byTurn.set(message.jobId, [message])
    else turn.push(message)
  }
  const grouped = turns.slice(from).map(turn => byTurn.get(turn.id) ?? [])
  const kept = from > 0 && held !== null ? held.messages.slice(0, from) : []
  const next: HeldThread = { root, turns, messages: [...kept, ...grouped] }
  return { held: next, messages: next.messages.flat() }
}

export function heldChats(limit: number): { get: (root: string) => HeldThread | null; keep: (held: HeldThread) => void; drop: (root: string) => void } {
  const kept = new Map<string, HeldThread>()
  return {
    get: root => kept.get(root) ?? null,
    keep: held => {
      kept.delete(held.root)
      kept.set(held.root, held)
      if (kept.size > limit) kept.delete(kept.keys().next().value!)
    },
    drop: root => { kept.delete(root) },
  }
}
