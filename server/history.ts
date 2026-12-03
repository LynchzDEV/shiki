import { SHIKIDAN_BOT_ID } from './bots'
import type { Group } from './groups'
import type { JobRecord } from './jobs'
import { type Clock, createQuotaCache, type ExternalSession, fetchExternalSessions, type QuotaCache } from './quota'
import type { PastTerminal } from './terminal-log'
import type { TerminalRecord } from './terminals'
import type { UserSession } from './transcripts'

export type HistoryAgent = { id: string; label: string; status: string; chatId: string; startedAt: number; landedAt: number | null; stoppedAt: number | null; reviewOf: string | null }

export type HistoryGroup = { id: string; name: string; bots: string[]; people: string[]; answering: string | null; spoke: string | null; last: { from: string | null; text: string } | null }

export type HistoryItem =
  | { kind: 'chat'; id: string; title: string; reply?: string; updatedAt: number; project: string | null; bot: string; pinned?: boolean; waiting?: true; waitingFor?: string; asking?: string; running: boolean; agents: HistoryAgent[]; owner?: string; group?: HistoryGroup }
  | { kind: 'terminal'; id: string; title: string; updatedAt: number; cwd: string; engine: string; sessionId: string | null; live: boolean; owner?: string }
  | { kind: 'terminal'; id: string; updatedAt: number; engine: string; live: boolean; owner?: string; private: true }
  | { kind: 'claude-history'; id: string; title: string; updatedAt: number; cwd: string; bytes: number }

export type HistoryInput = {
  jobs: readonly JobRecord[]
  terminals: readonly TerminalRecord[]
  ended: readonly PastTerminal[]
  sessions: readonly UserSession[]
  waiting?: ReadonlySet<string>
  waitingFor?: ReadonlyMap<string, string>
  asking?: ReadonlyMap<string, string>
  groups?: readonly Group[]
  replies?: ReadonlyMap<string, string>
  sessionOwners?: readonly JobRecord[]
}

export function ownedPids(jobs: readonly JobRecord[], terminals: readonly TerminalRecord[]): Set<number> {
  return new Set([...jobs.map(job => job.pid), ...terminals.map(terminal => terminal.pid)])
}

function groupSummary(groupId: string, turns: readonly JobRecord[], groups: readonly Group[]): HistoryGroup {
  const group = groups.find(entry => entry.id === groupId)
  const ordered = [...turns].sort((left, right) => left.startedAt - right.startedAt)
  const said = ordered.findLast(turn => turn.said !== undefined)?.said
  return {
    id: groupId,
    name: group?.name ?? 'Removed group',
    bots: group?.bots ?? [...new Set(ordered.flatMap(turn => turn.speaker === undefined ? [] : [turn.speaker]))],
    people: group?.people ?? [],
    answering: ordered.find(turn => turn.status === 'running' && turn.speaker !== undefined)?.speaker ?? null,
    spoke: ordered.findLast(turn => turn.speaker !== undefined)?.speaker ?? null,
    last: said === undefined ? null : { from: said.by, text: said.text },
  }
}

function chatItems(jobs: readonly JobRecord[], waiting: ReadonlySet<string>, waitingFor: ReadonlyMap<string, string>, asking: ReadonlyMap<string, string>, groups: readonly Group[], replies: ReadonlyMap<string, string>): HistoryItem[] {
  const roots = jobs.filter(job => job.purpose === 'chat' && job.threadRoot === job.id && job.deletedAt === undefined)
  return roots.map(root => {
    const turns = jobs.filter(job => job.purpose === 'chat' && job.threadRoot === root.id)
    const agents = jobs.filter(job => job.chatId === root.id)
    const reply = replies.get(root.id)
    return {
      kind: 'chat',
      id: root.id,
      title: root.label,
      updatedAt: Math.max(...turns.map(turn => turn.startedAt)),
      project: root.project ?? null,
      bot: root.bot ?? SHIKIDAN_BOT_ID,
      ...(root.pinned === true ? { pinned: true } : {}),
      ...(waiting.has(root.id) ? { waiting: true as const } : {}),
      ...(!waiting.has(root.id) && waitingFor.has(root.id) ? { waitingFor: waitingFor.get(root.id) } : {}),
      ...(asking.has(root.id) ? { asking: asking.get(root.id) } : {}),
      running: [...turns, ...agents].some(job => job.status === 'running'),
      agents: agents.map(agent => ({ id: agent.id, label: agent.label, status: agent.status, chatId: root.id, startedAt: agent.startedAt, landedAt: agent.landedAt ?? null, stoppedAt: agent.stoppedAt ?? null, reviewOf: agent.reviewOf ?? null })),
      ...(root.group === undefined ? {} : { group: groupSummary(root.group, turns, groups) }),
      ...(reply === undefined ? {} : { reply }),
    }
  })
}

function terminalItem(terminal: TerminalRecord): HistoryItem {
  return { kind: 'terminal', id: terminal.id, title: terminal.title, updatedAt: terminal.createdAt, cwd: terminal.cwd, engine: terminal.engine, sessionId: terminal.sessionId, live: true }
}

function endedTerminalItem(terminal: PastTerminal): HistoryItem {
  return { kind: 'terminal', id: terminal.id, title: terminal.title, updatedAt: terminal.endedAt ?? terminal.createdAt, cwd: terminal.cwd, engine: terminal.engine, sessionId: terminal.sessionId, live: false }
}

function endedTerminalItems(input: HistoryInput): HistoryItem[] {
  const open = new Set(input.terminals.map(terminal => terminal.sessionId))
  const endedAt = (entry: PastTerminal): number => entry.endedAt ?? entry.createdAt
  const latest = new Map<string, PastTerminal>()
  const unresumable: PastTerminal[] = []
  for (const entry of input.ended) {
    if (entry.sessionId === null) { unresumable.push(entry); continue }
    if (open.has(entry.sessionId)) continue
    const kept = latest.get(entry.sessionId)
    if (kept === undefined || endedAt(entry) > endedAt(kept)) latest.set(entry.sessionId, entry)
  }
  return [...latest.values(), ...unresumable].filter(entry => entry.dismissedAt === undefined).map(endedTerminalItem)
}

function sessionItems(input: HistoryInput): HistoryItem[] {
  const owned = new Set([...(input.sessionOwners ?? input.jobs), ...input.terminals, ...input.ended].map(owner => owner.sessionId).filter((id): id is string => id !== null))
  return input.sessions.filter(session => !owned.has(session.id)).map(session => ({ kind: 'claude-history', id: session.id, title: session.title, updatedAt: session.updatedAt, cwd: session.cwd, bytes: session.bytes }))
}

export function buildHistory(input: HistoryInput): HistoryItem[] {
  return [
    ...chatItems(input.jobs, input.waiting ?? new Set(), input.waitingFor ?? new Map(), input.asking ?? new Map(), input.groups ?? [], input.replies ?? new Map()),
    ...input.terminals.map(terminalItem),
    ...endedTerminalItems(input),
    ...sessionItems(input),
  ].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function createExternalSessionsCache(
  currentOwnedPids: () => ReadonlySet<number>,
  fetch: (owned: ReadonlySet<number>) => Promise<ExternalSession[]> = fetchExternalSessions,
  ttlMs = 60_000,
  clock: Clock = Date.now,
): QuotaCache<ExternalSession[]> {
  return createQuotaCache(() => fetch(currentOwnedPids()), ttlMs, clock)
}
