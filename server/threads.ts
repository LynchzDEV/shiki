import { parseThread, type ActivityEvent, type ApprovalDetail, type PermissionState } from './activity'
import { shownDropName } from './drop-name'
import type { JobRecord } from './jobs'
import { failedBeforeOutput } from './thread-tree'

export type ThreadMessagePermission = {
  requestId: string
  toolName: string
  title: string
  description: string
  command: string | null
  target: string | null
  plan: string | null
  suppressAlways: boolean
  state: PermissionState
}

export type ThreadMessage =
  | { role: 'user'; kind: 'prompt'; jobId: string; ts: number; text: string; images?: string[]; web: boolean; by?: string | null }
  | { role: 'system'; kind: 'skipped'; jobId: string; bots: string[] }
  | { role: 'user'; kind: 'slipped'; jobId: string; text: string }
  | { role: 'assistant'; kind: 'thinking'; jobId: string; text: string; partial?: true }
  | { role: 'assistant'; kind: 'text'; jobId: string; text: string; partial?: true }
  | {
      role: 'assistant'
      kind: 'tool'
      jobId: string
      title: string
      detail: string
      input: string
      result: string
      resultIsError: boolean
      toolUseId: string
      undone: boolean
    }
  | { role: 'assistant'; kind: 'permission'; jobId: string } & ThreadMessagePermission
  | { role: 'assistant'; kind: 'approval'; jobId: string; approverName?: string } & ApprovalDetail
  | { role: 'result'; kind: 'result'; jobId: string; text: string; isError: boolean }

export function hiddenThread(job: Pick<JobRecord, 'ephemeral' | 'askChat'>): boolean {
  return job.ephemeral === true || job.askChat !== undefined
}

export function threadRootOf(job: JobRecord): string {
  return job.threadRoot === '' ? job.id : job.threadRoot
}

type GetJob = (id: string) => JobRecord | undefined

export function previewStrict(root: Pick<JobRecord, 'strictPreview' | 'group'> | undefined, turn: Pick<JobRecord, 'appGrant'> | undefined): boolean {
  return root?.strictPreview === true || root?.group !== undefined || (turn?.appGrant?.length ?? 0) > 0
}

export function endedNormally(job: Pick<JobRecord, 'status' | 'stoppedAt'>): boolean {
  return job.status === 'done' && job.stoppedAt === undefined
}

export function indexable(job: JobRecord, getJob: GetJob): boolean {
  if (job.purpose !== 'chat' || job.status === 'running' || job.deletedAt !== undefined) return false
  const root = getJob(threadRootOf(job))
  return root !== undefined && root.purpose === 'chat' && root.deletedAt === undefined && !hiddenThread(root)
}

export function groupRootOf(job: JobRecord, getJob: GetJob): JobRecord | undefined {
  const head = getJob(threadRootOf(job)) ?? job
  if (head.group !== undefined) return head
  const linkedId = head.askChat ?? (head.purpose === 'chat' ? undefined : head.chatId)
  const linked = linkedId === undefined ? undefined : getJob(linkedId)
  const chat = linked === undefined ? undefined : getJob(threadRootOf(linked)) ?? linked
  return chat?.group === undefined ? undefined : chat
}

export function groupAsker(turn: JobRecord, root: JobRecord, getJob: GetJob): string | null {
  if (turn.purpose !== 'chat') {
    const starter = turn.chatTurn === undefined ? undefined : getJob(turn.chatTurn)
    return starter?.purpose === 'chat' && groupRootOf(starter, getJob)?.id === root.id ? groupAsker(starter, root, getJob) : null
  }
  if (turn.askChat === undefined) return turn.said?.by ?? root.groupAsk?.by ?? null
  const asking = turn.askTurn === undefined ? undefined : getJob(turn.askTurn)
  return asking === undefined || asking.askChat !== undefined ? null : groupAsker(asking, root, getJob)
}

// Ordering by root + startedAt rather than walking parentJobId links keeps the chain total: a reply
// whose parent record is missing still renders, and sibling replies interleave chronologically.
export function threadChain(jobs: readonly JobRecord[], rootId: string): JobRecord[] {
  return jobs
    .filter((job) => threadRootOf(job) === rootId)
    .sort((left, right) => left.startedAt - right.startedAt)
}

export function eventToMessage(event: ActivityEvent, jobId: string): ThreadMessage | null {
  if (event.kind === 'tool') {
    return {
      role: 'assistant',
      kind: 'tool',
      jobId,
      title: event.title,
      detail: event.detail,
      input: event.input ?? '',
      result: event.result ?? '',
      resultIsError: event.resultIsError === true,
      toolUseId: event.toolUseId ?? '',
      undone: false,
    }
  }
  if (event.kind === 'permission') {
    return {
      role: 'assistant',
      kind: 'permission',
      jobId,
      requestId: event.requestId ?? '',
      toolName: event.toolName ?? '',
      title: event.title,
      description: event.detail,
      command: event.command ?? null,
      target: event.target ?? null,
      plan: event.plan ?? null,
      suppressAlways: event.suppressAlways === true,
      state: event.state ?? 'pending',
    }
  }
  if (event.kind === 'approval' && event.approval !== undefined) return { role: 'assistant', kind: 'approval', jobId, ...event.approval }
  if (event.kind === 'user') return { role: 'user', kind: 'slipped', jobId, text: event.detail }
  if (event.kind === 'thinking') return { role: 'assistant', kind: 'thinking', jobId, text: event.detail, ...(event.partial ? { partial: true } : {}) }
  if (event.kind === 'text') return { role: 'assistant', kind: 'text', jobId, text: event.detail, ...(event.partial ? { partial: true } : {}) }
  if (event.kind === 'result') {
    return { role: 'result', kind: 'result', jobId, text: event.detail, isError: false }
  }
  if (event.kind === 'error') {
    return { role: 'result', kind: 'result', jobId, text: event.detail, isError: true }
  }
  return null
}

function opening(job: JobRecord): ThreadMessage[] {
  const skipped: ThreadMessage[] = job.skipped !== undefined && job.skipped.length > 0 ? [{ role: 'system', kind: 'skipped', jobId: job.id, bots: job.skipped }] : []
  if (job.speaker !== undefined) return job.said === undefined ? skipped : [...skipped, { role: 'user', kind: 'prompt', jobId: job.id, ts: job.startedAt, text: job.said.text, by: job.said.by, web: job.web === true }]
  return [{ role: 'user', kind: 'prompt', jobId: job.id, ts: job.startedAt, text: job.prompt, ...(job.images && job.images.length > 0 ? { images: job.images.map((image) => shownDropName(image.path)) } : {}), web: job.web === true }]
}

export function logMessages(jobId: string, log: string): ThreadMessage[] {
  return parseThread(log).flatMap((event) => eventToMessage(event, jobId) ?? [])
}

export function jobMessages(job: JobRecord, log: string): ThreadMessage[] {
  return turnMessages(job, logMessages(job.id, log))
}

export function turnMessages(job: JobRecord, fromLog: readonly ThreadMessage[]): ThreadMessage[] {
  const turn = [...opening(job), ...fromLog]
  if (job.status === 'running') return turn
  return turn.map((message) => {
    if (message.kind === 'permission' && message.state === 'pending') return { ...message, state: 'cancelled' as const }
    if (message.kind === 'approval' && message.state === 'pending') return { ...message, state: 'expired' as const }
    if (message.kind === 'tool' && message.toolUseId !== '' && (job.undone ?? []).includes(message.toolUseId)) return { ...message, undone: true }
    return message
  })
}

export function turnText(job: JobRecord, log: string): string {
  return jobMessages(job, log).flatMap((message) => message.kind === 'text' ? [message.text] : []).join('\n\n')
}

export async function assembleThread(
  chain: readonly JobRecord[],
  readLog: (jobId: string) => Promise<string>,
): Promise<ThreadMessage[]> {
  const messages: ThreadMessage[] = []
  for (const job of chain) {
    messages.push(...jobMessages(job, await readLog(job.id)))
  }
  return messages
}

export function threadIsRunning(chain: readonly JobRecord[]): boolean {
  return chain.some((job) => job.status === 'running')
}

export function replySessionId(chain: readonly JobRecord[]): string | null {
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const turn = chain[index]
    if (turn === undefined || failedBeforeOutput(turn)) continue
    if (turn.sessionId !== null && turn.sessionId !== '') return turn.sessionId
  }
  return null
}

export type ThreadTurn = { id: string; rev: string; settled: boolean }

const serialized = new WeakMap<ThreadMessage, string>()

function messageJson(message: ThreadMessage): string {
  let json = serialized.get(message)
  if (json === undefined) {
    json = JSON.stringify(message)
    serialized.set(message, json)
  }
  return json
}

export function threadTurns(chain: readonly JobRecord[], messages: readonly ThreadMessage[]): ThreadTurn[] {
  const byTurn = new Map<string, ThreadMessage[]>()
  for (const message of messages) {
    const turn = byTurn.get(message.jobId)
    if (turn === undefined) byTurn.set(message.jobId, [message])
    else turn.push(message)
  }
  let rev = ''
  return chain.map((job) => {
    rev = Bun.hash(`${rev}[${(byTurn.get(job.id) ?? []).map(messageJson).join(',')}]`).toString(36)
    return { id: job.id, rev, settled: job.status !== 'running' }
  })
}

export function heldTurnCount(have: string | undefined, turns: readonly ThreadTurn[]): number {
  const match = /^(\d+)\.([0-9a-z]+)$/.exec(have ?? '')
  if (match === null) return 0
  const count = Number(match[1])
  return count >= 1 && count <= turns.length && turns[count - 1]!.rev === match[2] ? count : 0
}

export function messagesFrom(messages: readonly ThreadMessage[], turns: readonly ThreadTurn[], from: number): ThreadMessage[] {
  if (from === 0) return [...messages]
  const wanted = new Set(turns.slice(from).map((turn) => turn.id))
  return messages.filter((message) => wanted.has(message.jobId))
}
