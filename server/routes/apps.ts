import { appendFile } from 'node:fs/promises'
import { Elysia } from 'elysia'
import { z } from 'zod'

import { TURN_STOPPED, redactedInput, type Approval, type Approvals } from '../app-approvals'
import { APPS_KEY_HEADER, APP_TOOL_PREFIX, approvalDoneLine, approvalLine } from '../apps-proxy'
import { bridgedEngine } from '../jobs-engine-iface'
import { ranOnOf } from '../turn-engine'
import { attentionKey, type AttentionStore } from '../attention'
import { SHIKIDAN_BOT, createBotStore } from '../bots'
import { actionOf, actionTitle, channelName, taskIdOf } from '../connectors/catalog'
import { askAgain, callerFor, turnActor, type Actor, type Caller, type TeamMode } from '../connectors/actor'
import { outputText, toolErrorText, type PreCheck, type RunAction } from '../connectors/run'
import { gate, principalOf, staleOpen } from '../gate'
import type { GroupStore } from '../groups'
import type { JobManager, JobRecord } from '../jobs'
import { canWriteChat, firstAdminNow, firstNameOf, ownerOf, requestReader } from '../ownership'
import { showHiddenChars } from '../hidden-chars'
import { redactProviderText } from '../log-redaction'
import { redactShownText } from '../redact-text'
import { groupAsker, groupRootOf, threadRootOf } from '../threads'
import { appsKeyMatches, turnPrincipal } from '../turn-tokens'
import { readApiToken } from '../secrets'

export type AppsDeps = {
  manager: Pick<JobManager, 'getJob' | 'logPath'>
  approvals: Approvals
  run: RunAction
  preCheck: PreCheck
  attention?: Pick<AttentionStore, 'raise'>
  groups: Pick<GroupStore, 'get'>
  mode: () => TeamMode
}

type Status = { status?: number | string }

const NO_LONGER_VALID = 'This turn token is no longer valid.'
const TURNS_ONLY = 'App tools run only inside a bot turn.'
const BRIDGE_ONLY = 'App tools run only through the chat bridge.'
const NOT_GRANTED = 'This bot can’t use that tool.'
const OWN_REQUEST = 'A bot can’t answer its own request.'
const TOO_MANY = 'Too many posts are waiting for an OK.'

const callBody = z.object({ tool: z.string().min(1).max(200), input: z.record(z.string(), z.unknown()).default({}) })
const answerBody = z.object({ decision: z.enum(['post', 'skip']), text: z.string().max(40_000).optional(), fields: z.record(z.string(), z.string().max(40_000)).optional() })

const failed = (set: Status, status: number, error: string) => {
  set.status = status
  return { error }
}

function target(action: string, input: Record<string, unknown>, extra: Record<string, string>): string {
  const text = (key: string) => String(input[key] ?? '')
  if (action.startsWith('slack_')) return `#${channelName(text('channel'))}`
  if (action === 'clickup_create_task') return extra.listName ?? text('list')
  if (action.startsWith('clickup_')) return taskIdOf(text('task')) ?? text('task')
  return `${text('repo')}#${text('number')}`
}

export const approvalOutcome = (approval: Approval) => ({
  state: approval.state,
  text: approval.text,
  fields: approval.fields,
  hasHidden: approval.hasHidden,
  ...(approval.result === undefined ? {} : { result: approval.result }),
  ...(approval.error === undefined ? {} : { error: approval.error }),
})

const botNameOf = async (job: JobRecord): Promise<string> =>
  job.bot === undefined ? SHIKIDAN_BOT.name : (await createBotStore().get(job.bot).catch(() => null))?.name ?? 'A bot'

export function appsRoutes(deps: AppsDeps) {
  const { manager, approvals } = deps
  const shownDone = new Set<string>()
  const writesItsOwnCards = (job: JobRecord): boolean => bridgedEngine(ranOnOf(job))
  const note = (job: JobRecord, line: object) => appendFile(manager.logPath(job.id), `${JSON.stringify(line)}\n`).catch(() => {})

  function approverOf(turn: JobRecord, root: JobRecord): string | null {
    if (root.group !== undefined) return groupAsker(turn, root, manager.getJob)
    return deps.mode().on ? ownerOf(root, firstAdminNow()) : null
  }

  async function openApproval(turn: JobRecord, app: string, action: string, input: Record<string, unknown>, set: Status, actor: Actor | undefined, caller: Caller) {
    const prechecked = await deps.preCheck(app, action, input, caller)
    if ('error' in prechecked) return { text: redactProviderText(prechecked.error), isError: true }
    const checked = { ...prechecked, extra: Object.fromEntries(Object.entries(prechecked.extra).map(([key, value]) => [key, redactShownText(value)])) }
    if (manager.getJob(turn.id)?.stoppedAt !== undefined) return failed(set, 409, TURN_STOPPED)
    const root = groupRootOf(turn, manager.getJob) ?? manager.getJob(threadRootOf(turn)) ?? turn
    const shownInput = redactedInput(checked.input)
    const title = actionTitle(app, action, shownInput, checked.extra)
    const approval = approvals.open({
      jobId: turn.id, chatId: root.id, app, action, input: checked.input, extra: checked.extra, title,
      target: redactShownText(target(action, shownInput, checked.extra)), approver: approverOf(turn, root), test: root.ephemeral === true,
      ...(actor === undefined ? {} : { actor }),
    })
    if (approval === null) return { text: TOO_MANY, isError: true }
    await deps.attention?.raise({
      key: attentionKey.approval(turn.id, approval.id), kind: 'approval', title: showHiddenChars(redactShownText(`${await botNameOf(turn)} wants to: ${title}`)), detail: showHiddenChars(approval.text),
      command: `shiki apps approve ${approval.id}`, chatId: root.id, jobId: turn.id, requestId: approval.id, fields: approval.fields,
    })
    return { approval: { id: approval.id, app, title, target: approval.target, text: approval.text, editable: approval.editFields.length > 0, editFields: approval.editFields, fields: approval.fields, hasHidden: approval.hasHidden, approver: approval.approver } }
  }

  return new Elysia()
    .onBeforeHandle(gate)
    .post('/api/apps/call', async ({ body, request, set }) => {
      const turn = await turnPrincipal(request, manager.getJob)
      if (turn === 'invalid') return failed(set, 401, NO_LONGER_VALID)
      if (turn === null) return failed(set, 403, TURNS_ONLY)
      if (!appsKeyMatches(turn.turn, request.headers.get(APPS_KEY_HEADER), await readApiToken())) return failed(set, 403, BRIDGE_ONLY)
      const job = manager.getJob(turn.turn)!
      const parsed = callBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, parsed.error.issues[0]?.message ?? 'tool and input are required')
      const granted = job.appGrant?.find(entry => entry.name === `${APP_TOOL_PREFIX}${parsed.data.tool}`)
      if (granted === undefined) return failed(set, 403, NOT_GRANTED)
      const shape = actionOf(granted.app, granted.action)?.input.safeParse(parsed.data.input)
      if (shape !== undefined && !shape.success) return failed(set, 400, shape.error.issues[0]?.message ?? 'That input doesn’t fit this tool.')
      const input = shape === undefined ? parsed.data.input : shape.data as Record<string, unknown>
      const mode = deps.mode()
      const actor = turnActor(job, manager.getJob, mode.firstAdmin)
      const caller = callerFor(granted.app, actor, mode)
      if (caller === null) return { text: askAgain(granted.app), isError: true }
      if (granted.decision === 'approve') {
        const opened = await openApproval(job, granted.app, granted.action, input, set, actor, caller)
        const shown = 'approval' in opened ? opened.approval : undefined
        if (shown === undefined) return opened
        set.status = 202
        if (!writesItsOwnCards(job)) await note(job, approvalLine(shown, { tool: granted.name, input: parsed.data.input }, approvals.get(shown.id)?.test === true))
        return opened
      }
      try {
        const output = await deps.run(granted.app, granted.action, input, caller)
        const images = typeof output === 'string' ? [] : output.images
        return { text: redactProviderText(outputText(output)), isError: false, ...(images.length === 0 ? {} : { images }) }
      } catch (error) {
        return { text: redactProviderText(toolErrorText(error)), isError: true }
      }
    })
    .get('/api/apps/approvals/:id', async ({ params, request, set }) => {
      const turn = await turnPrincipal(request, manager.getJob)
      if (turn === 'invalid') return failed(set, 401, NO_LONGER_VALID)
      const approval = approvals.get(params.id)
      if (turn === null || approval === null || approval.jobId !== turn.turn) return failed(set, 404, 'There’s no request with that id.')
      const outcome = approvalOutcome(approval)
      const job = manager.getJob(approval.jobId)
      if (job !== undefined && !writesItsOwnCards(job) && outcome.state !== 'pending' && outcome.state !== 'sending' && !shownDone.has(approval.id)) {
        shownDone.add(approval.id)
        await note(job, approvalDoneLine(approval, outcome.state, outcome))
      }
      return outcome
    })
    .post('/api/apps/approvals/:id', async ({ params, body, request, set }) => {
      if ((await turnPrincipal(request, manager.getJob)) !== null) return failed(set, 403, OWN_REQUEST)
      const parsed = answerBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, 'decision must be post or skip, and text and fields at most 40000 characters each')
      const approval = approvals.get(params.id)
      const root = approval === null ? undefined : manager.getJob(approval.chatId)
      if (approval === null || root === undefined) return failed(set, 404, 'There’s no request with that id.')
      const principal = principalOf(request)
      const group = root.group === undefined ? null : await deps.groups.get(root.group)
      const reader = await requestReader(request)
      const reads = (job: JobRecord | undefined) => reader === null || (job !== undefined && reader.job(job))
      if (!reads(root) || !reads(manager.getJob(approval.jobId)) || !canWriteChat(principal, root, group)) return failed(set, 404, 'There’s no request with that id.')
      if (approval.approver !== null && principal.userId !== approval.approver) return failed(set, 403, `Only ${await firstNameOf(approval.approver) ?? 'the person who asked'} can answer this.`)
      const decided = await approvals.decide(approval.id, parsed.data.decision, { ...(parsed.data.text === undefined ? {} : { text: parsed.data.text }), ...(parsed.data.fields === undefined ? {} : { fields: parsed.data.fields }) })
      if ('refused' in decided) return failed(set, decided.refused, decided.error)
      if (staleOpen(request)) return failed(set, 404, 'There’s no request with that id.')
      return { state: decided.state, ...(decided.result === undefined ? {} : { result: decided.result }), ...(decided.error === undefined ? {} : { error: decided.error }) }
    })
}
