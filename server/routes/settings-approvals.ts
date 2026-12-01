import { Elysia } from 'elysia'
import { z } from 'zod'

import { gate, principalOf, type Principal } from '../gate'
import type { JobRecord } from '../jobs'
import { firstAdminNow, firstNameOf, ownerOf } from '../ownership'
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

const isOwner = (principal: Principal, root: JobRecord): boolean => principal.via === 'open' || ownerOf(root, firstAdminNow()) === principal.userId

export function settingsApprovalsRoutes(deps: SettingsApprovalDeps) {
  const { approvals } = deps

  async function personFor(request: Request, set: Status, approval: SettingsApproval | null): Promise<{ error: string } | null> {
    if (sentTurnToken(request)) return failed(set, 403, OWN_REQUEST)
    const root = approval === null ? undefined : deps.getJob(approval.chatId)
    if (approval === null || root === undefined) return failed(set, 404, NO_SUCH_APPROVAL)
    const principal = principalOf(request)
    if (principal.role !== 'admin') return failed(set, 403, ADMIN_ONLY)
    if (!isOwner(principal, root)) return failed(set, 403, OWNER_ONLY)
    return null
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
      const listed = (await approvals.list()).filter(approval => (wanted === null || approval.chatId === wanted) && (query.state === undefined || approval.state === query.state))
      return { approvals: await Promise.all(listed.map(approvalView)) }
    })
    .get('/api/settings-approvals/:id', async ({ params, request, set }) => {
      const chat = await ownChat(request)
      const approval = await approvals.get(params.id)
      if (approval === null || chat === 'refused' || (chat !== null && approval.chatId !== chat)) return failed(set, 404, NO_SUCH_APPROVAL)
      return approvalView(approval)
    })
    .post('/api/settings-approvals/:id', async ({ params, body, request, set }) => {
      const parsed = decideBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, 'decision must be approve or skip')
      const refusal = await personFor(request, set, await approvals.get(params.id))
      if (refusal !== null) return refusal
      const decided = await approvals.decide(params.id, parsed.data.decision, principalOf(request).userId)
      if ('refused' in decided) return failed(set, decided.refused, decided.error)
      return approvalView(decided)
    })
    .post('/api/settings-approvals/:id/retry', async ({ params, request, set }) => {
      const refusal = await personFor(request, set, await approvals.get(params.id))
      if (refusal !== null) return refusal
      const retried = await approvals.retry(params.id)
      if ('refused' in retried) return failed(set, retried.refused, retried.error)
      return approvalView(retried)
    })
}
