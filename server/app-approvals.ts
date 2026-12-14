import { randomBytes } from 'node:crypto'

import { CATALOG, actionOf, actionTitle } from './connectors/catalog'
import { askAgain, type Actor, type Caller } from './connectors/actor'
import { outputText, toolErrorText, type Connected, type RunAction } from './connectors/run'
import { NoAnswerError } from './connectors/catalog'
import { SEND_TIMEOUT_MS } from './apps-proxy'
import { hasHiddenChars } from './hidden-chars'
import { redactProviderText } from './log-redaction'
import { redactShownText } from './redact-text'

export type ApprovalState = 'pending' | 'sending' | 'posted' | 'skipped' | 'failed' | 'unknown' | 'expired' | 'test'

export type Approval = {
  id: string
  jobId: string
  chatId: string
  app: string
  action: string
  input: Record<string, unknown>
  fields: Record<string, string>
  hasHidden: Record<string, true>
  editFields: string[]
  extra: Record<string, string>
  title: string
  target: string
  text: string
  approver: string | null
  actor?: Actor
  test: boolean
  state: ApprovalState
  result?: string
  error?: string
  stopped?: true
  createdAt: number
}

export type ApprovalInput = Omit<Approval, 'id' | 'state' | 'createdAt' | 'result' | 'error' | 'stopped' | 'fields' | 'hasHidden' | 'editFields' | 'text'>
export type ApprovalEdit = { text?: string; fields?: Record<string, string> }
export type Refused = { refused: 400 | 404 | 409; error: string }

export type Approvals = {
  open(input: ApprovalInput): Approval | null
  get(id: string): Approval | null
  decide(id: string, decision: 'post' | 'skip', edit?: ApprovalEdit): Promise<Approval | Refused>
  endJob(jobId: string): void
  stopJob(jobId: string): void
  pendingChats(viewer: string | null, canWrite: (chatId: string) => boolean): Set<string>
  awaitingOthers(viewer: string | null): Map<string, string>
}

export type ApprovalOptions = {
  run: RunAction
  connected: Connected
  whose: (approval: Approval) => Caller | null
  clock?: () => number
  ttlMs?: number
  timer?: (ms: number) => Promise<void>
  onLeave?: (approval: Approval) => void
}

export const MAX_PENDING_PER_JOB = 5
export const ALREADY_ANSWERED = 'This request was already answered.'
export const TURN_STOPPED = 'This turn was stopped.'
const TTL_MS = 10 * 60_000

const appName = (app: string) => CATALOG.find(entry => entry.id === app)?.name ?? app
const realTimer = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref() })
const noAnswer = (error: unknown) => error instanceof NoAnswerError || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
type Settled = { state: ApprovalState; result?: string; error?: string }
export const redactedInput = (input: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'string' ? redactShownText(value) : value]))
const publishedFields = (input: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined).map(([key, value]) => [key, redactShownText(String(value))]))
const mainText = (input: Record<string, unknown>, main: string | undefined): string => main === undefined ? '' : redactShownText(String(input[main] ?? ''))
const shown = (input: Record<string, unknown>) => {
  const fields = publishedFields(input)
  return { fields, hasHidden: Object.fromEntries(Object.entries(fields).filter(([, value]) => hasHiddenChars(value)).map(([key]) => [key, true as const])) }
}

export function createApprovals(options: ApprovalOptions): Approvals {
  const clock = options.clock ?? Date.now
  const timer = options.timer ?? realTimer
  const ttlMs = options.ttlMs ?? TTL_MS
  const all = new Map<string, Approval>()

  const leave = (approval: Approval, state: ApprovalState, extra: { result?: string; error?: string } = {}): Approval => {
    Object.assign(approval, { state }, extra)
    options.onLeave?.(approval)
    return approval
  }
  const sweep = () => {
    for (const approval of all.values()) if (approval.state === 'pending' && clock() - approval.createdAt >= ttlMs) leave(approval, 'expired')
  }
  const pendingOf = (jobId: string) => [...all.values()].filter(approval => approval.jobId === jobId && approval.state === 'pending')

  const refuse = (approval: Approval, error: string): Refused => {
    approval.state = 'pending'
    return { refused: 400, error }
  }

  async function post(approval: Approval, edit: ApprovalEdit): Promise<Approval | Refused> {
    const main = approval.editFields[0]
    const edits = { ...edit.fields, ...(edit.text === undefined || main === undefined ? {} : { [main]: edit.text }) }
    const locked = Object.keys(edits).find(key => !approval.editFields.includes(key))
    if (locked !== undefined) return refuse(approval, `${locked} can’t be edited.`)
    const input = { ...approval.input, ...edits }
    const parsed = actionOf(approval.app, approval.action)?.input.safeParse(input)
    if (parsed !== undefined && !parsed.success) return refuse(approval, parsed.error.issues[0]?.message ?? 'That edit doesn’t fit this request.')
    const sent = parsed === undefined ? input : parsed.data as Record<string, unknown>
    Object.assign(approval, { ...shown(sent), text: mainText(sent, main), title: actionTitle(approval.app, approval.action, redactedInput(sent), approval.extra) })
    if (approval.test) return leave(approval, 'test')
    const caller = options.whose(approval)
    if (caller === null) return leave(approval, 'failed', { error: askAgain(approval.app) })
    const send = async (): Promise<Settled> => (await options.connected(approval.app, caller))
      ? { state: 'posted', result: outputText(await options.run(approval.app, approval.action, sent, caller)) }
      : { state: 'failed', error: `${appName(approval.app)} is signed out.` }
    const settled = await Promise.race([
      send().catch((error: unknown): Settled => ({ state: noAnswer(error) ? 'unknown' : 'failed', error: toolErrorText(error) })),
      timer(SEND_TIMEOUT_MS).then((): Settled => ({ state: 'unknown', error: `${appName(approval.app)} didn’t answer within a minute.` })),
    ])
    const { state, result, error } = settled
    return leave(approval, state, { ...(result === undefined ? {} : { result: redactProviderText(result) }), ...(error === undefined ? {} : { error: redactProviderText(error) }) })
  }

  return {
    open(input) {
      sweep()
      if (pendingOf(input.jobId).length >= MAX_PENDING_PER_JOB) return null
      const editFields = actionOf(input.app, input.action)?.editFields ?? []
      const approval: Approval = { ...input, ...shown(input.input), editFields, text: mainText(input.input, editFields[0]), id: `ap-${randomBytes(8).toString('hex')}`, state: 'pending', createdAt: clock() }
      all.set(approval.id, approval)
      return approval
    },
    get(id) {
      sweep()
      return all.get(id) ?? null
    },
    async decide(id, decision, edit = {}) {
      sweep()
      const approval = all.get(id)
      if (approval === undefined) return { refused: 404, error: 'There’s no request with that id.' }
      if (approval.state !== 'pending') return { refused: 409, error: approval.stopped ? TURN_STOPPED : ALREADY_ANSWERED }
      approval.state = 'sending'
      if (decision === 'skip') return leave(approval, 'skipped')
      return post(approval, edit)
    },
    endJob(jobId) {
      for (const approval of pendingOf(jobId)) leave(approval, 'expired')
    },
    stopJob(jobId) {
      for (const approval of pendingOf(jobId)) leave(Object.assign(approval, { stopped: true as const }), 'expired')
    },
    pendingChats(viewer, canWrite) {
      sweep()
      const waiting = [...all.values()].filter(approval => approval.state === 'pending' && (approval.approver === null || approval.approver === viewer) && canWrite(approval.chatId))
      return new Set(waiting.map(approval => approval.chatId))
    },
    awaitingOthers(viewer) {
      sweep()
      return new Map([...all.values()].flatMap(approval => approval.state === 'pending' && approval.approver !== null && approval.approver !== viewer ? [[approval.chatId, approval.approver] as const] : []))
    },
  }
}
