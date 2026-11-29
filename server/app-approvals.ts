import { randomBytes } from 'node:crypto'

import { CATALOG, actionOf, actionTitle } from './connectors/catalog'
import { toolErrorText, type RunAction } from './connectors/run'

export type ApprovalState = 'pending' | 'running' | 'posted' | 'skipped' | 'failed' | 'expired' | 'test'

export type Approval = {
  id: string
  jobId: string
  chatId: string
  app: string
  action: string
  input: Record<string, unknown>
  fields: Record<string, string>
  editFields: string[]
  extra: Record<string, string>
  title: string
  target: string
  text: string
  approver: string | null
  test: boolean
  state: ApprovalState
  result?: string
  error?: string
  createdAt: number
}

export type ApprovalInput = Omit<Approval, 'id' | 'state' | 'createdAt' | 'result' | 'error' | 'fields' | 'editFields' | 'text'>
export type ApprovalEdit = { text?: string; fields?: Record<string, string> }
export type Refused = { refused: 400 | 404 | 409; error: string }

export type Approvals = {
  open(input: ApprovalInput): Approval | null
  get(id: string): Approval | null
  decide(id: string, decision: 'post' | 'skip', edit?: ApprovalEdit): Promise<Approval | Refused>
  endJob(jobId: string): void
  pendingChats(viewer: string | null, canWrite: (chatId: string) => boolean): Set<string>
}

export type ApprovalOptions = {
  run: RunAction
  connected: (app: string) => Promise<boolean>
  clock?: () => number
  ttlMs?: number
  onLeave?: (approval: Approval) => void
}

export const MAX_PENDING_PER_JOB = 5
export const ALREADY_ANSWERED = 'This request was already answered.'
const TTL_MS = 10 * 60_000

const appName = (app: string) => CATALOG.find(entry => entry.id === app)?.name ?? app
const publishedFields = (input: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))

export function createApprovals(options: ApprovalOptions): Approvals {
  const clock = options.clock ?? Date.now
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
    const parsed = actionOf(approval.action)?.input.safeParse(input)
    if (parsed !== undefined && !parsed.success) return refuse(approval, parsed.error.issues[0]?.message ?? 'That edit doesn’t fit this request.')
    const sent = parsed === undefined ? input : parsed.data as Record<string, unknown>
    Object.assign(approval, { fields: publishedFields(sent), text: main === undefined ? '' : String(sent[main] ?? ''), title: actionTitle(approval.action, sent, approval.extra) })
    if (approval.test) return leave(approval, 'test')
    if (!(await options.connected(approval.app))) return leave(approval, 'failed', { error: `${appName(approval.app)} is signed out.` })
    try {
      return leave(approval, 'posted', { result: await options.run(approval.app, approval.action, sent) })
    } catch (error) {
      return leave(approval, 'failed', { error: toolErrorText(error) })
    }
  }

  return {
    open(input) {
      sweep()
      if (pendingOf(input.jobId).length >= MAX_PENDING_PER_JOB) return null
      const editFields = actionOf(input.action)?.editFields ?? []
      const text = editFields[0] === undefined ? '' : String(input.input[editFields[0]] ?? '')
      const approval: Approval = { ...input, fields: publishedFields(input.input), editFields, text, id: `ap-${randomBytes(8).toString('hex')}`, state: 'pending', createdAt: clock() }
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
      if (approval.state !== 'pending') return { refused: 409, error: ALREADY_ANSWERED }
      approval.state = 'running'
      if (decision === 'skip') return leave(approval, 'skipped')
      return post(approval, edit)
    },
    endJob(jobId) {
      for (const approval of pendingOf(jobId)) leave(approval, 'expired')
    },
    pendingChats(viewer, canWrite) {
      sweep()
      const waiting = [...all.values()].filter(approval => approval.state === 'pending' && (approval.approver === null || approval.approver === viewer) && canWrite(approval.chatId))
      return new Set(waiting.map(approval => approval.chatId))
    },
  }
}
