import { Elysia } from 'elysia'
import { z } from 'zod'

import { gate, openNow, principalOf, staleOpen, type Principal } from '../gate'
import type { JobRecord } from '../jobs'
import { firstAdminNow, firstNameOf, ownerOf, requestReader } from '../ownership'
import { NO_SUCH_APPROVAL, type SettingsApproval, type SettingsApprovals } from '../settings-approvals'
import { sentTurnToken, turnPrincipal } from '../turn-tokens'

export type SettingsApprovalDeps = { approvals: SettingsApprovals; getJob: (id: string) => JobRecord | undefined }

export const OWN_REQUEST = 'A bot can’t answer a change it asked for. The owner clicks Approve or Skip in the chat.'
const OWNER_ONLY = 'Only the chat’s owner can answer this.'
const ADMIN_ONLY = 'Only an admin can approve this.'

type Status = { status?: number | string }
const decideBody = z.object({ decision: z.enum(['approve', 'skip']) })

const failed = (set: Status, status: number, error: string) => {
  set.status = status
  return { error }
}

export async function approvalView(approval: SettingsApproval) {
  const { change: _change, before: _before, shown: _shown, ...view } = approval
  const decidedBy = approval.decidedBy === undefined || approval.decidedBy === null ? null : await firstNameOf(approval.decidedBy) ?? approval.decidedBy
  return { ...view, deciderName: decidedBy }
}

const isOwner = (principal: Principal, root: JobRecord): boolean => principal.via === 'open' ? openNow(principal) : ownerOf(root, firstAdminNow()) === principal.userId

export function settingsApprovalsRoutes(deps: SettingsApprovalDeps) {
  const { approvals } = deps

  async function personFor(request: Request, set: Status, approval: SettingsApproval | null): Promise<{ error: string } | null> {
    if (sentTurnToken(request)) return failed(set, 403, OWN_REQUEST)
    const root = approval === null ? undefined : deps.getJob(approval.chatId)
    const principal = principalOf(request)
    const reader = await requestReader(request)
    if (approval === null || root === undefined || (reader !== null && !reader.job(root))) return failed(set, 404, NO_SUCH_APPROVAL)
    if (principal.role !== 'admin') return failed(set, 403, ADMIN_ONLY)
    if (!isOwner(principal, root)) return failed(set, 403, OWNER_ONLY)
    return null
  }

  async function readableChat(request: Request): Promise<(chatId: string) => boolean> {
    const reader = await requestReader(request)
    return chatId => {
      const root = deps.getJob(chatId)
      return root !== undefined && (reader === null || reader.job(root))
    }
  }

  async function ownChat(request: Request): Promise<string | null | 'refused'> {
    const turn = await turnPrincipal(request, deps.getJob)
    if (turn === null) return null
    return turn === 'invalid' ? 'refused' : turn.chatId
  }

  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/settings-approvals', async ({ query, request, set }) => {
      const chat = await ownChat(request)
      if (chat === 'refused') return failed(set, 401, 'This turn token is no longer valid.')
      const wanted = chat ?? (typeof query.chat === 'string' ? query.chat : null)
      const reads = await readableChat(request)
      const listed = (await approvals.list()).filter(approval => reads(approval.chatId) && (wanted === null || approval.chatId === wanted) && (query.state === undefined || approval.state === query.state))
      const views = await Promise.all(listed.map(approvalView))
      return { approvals: staleOpen(request) ? [] : views }
    })
    .get('/api/settings-approvals/:id', async ({ params, request, set }) => {
      const chat = await ownChat(request)
      const approval = await approvals.get(params.id)
      if (approval === null || chat === 'refused' || (chat !== null && approval.chatId !== chat) || !(await readableChat(request))(approval.chatId)) return failed(set, 404, NO_SUCH_APPROVAL)
      const view = await approvalView(approval)
      return staleOpen(request) ? failed(set, 404, NO_SUCH_APPROVAL) : view
    })
    .post('/api/settings-approvals/:id', async ({ params, body, request, set }) => {
      const parsed = decideBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, 'decision must be approve or skip')
      const refusal = await personFor(request, set, await approvals.get(params.id))
      if (refusal !== null) return refusal
      const decided = await approvals.decide(params.id, parsed.data.decision, principalOf(request).userId)
      if ('refused' in decided) return failed(set, decided.refused, decided.error)
      const view = await approvalView(decided)
      return staleOpen(request) ? failed(set, 404, NO_SUCH_APPROVAL) : view
    })
    .post('/api/settings-approvals/:id/retry', async ({ params, request, set }) => {
      const refusal = await personFor(request, set, await approvals.get(params.id))
      if (refusal !== null) return refusal
      const retried = await approvals.retry(params.id)
      if ('refused' in retried) return failed(set, retried.refused, retried.error)
      const view = await approvalView(retried)
      return staleOpen(request) ? failed(set, 404, NO_SUCH_APPROVAL) : view
    })
}
