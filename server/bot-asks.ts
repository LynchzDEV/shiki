import { GROUP_REMOVED, type CreateJobParams, type CreateJobResult, type JobManager, type JobRecord, type OwnerRole } from './jobs'
import { createGroupStore, type GroupStore } from './groups'
import { bridgedEngine, type EngineResolver } from './jobs-engine-iface'
import type { EngineName } from './engines'
import { BUILTIN_NAMES } from './providers'
import { baseEngine } from './claude-accounts'
import { ROLE_NAMES, SHIKIDAN_BOT_ID, botUsableBy, createBotStore, resolveBot, takesBotQuestions, type Bot, type ResolvedBot, type Role } from './bots'
import { BOT_UNAVAILABLE } from './bot-turn'
import { botStartFolder } from './tool-policy'
import { buildTurnTree, nearestSessionId } from './thread-tree'
import { hiddenThread, jobMessages, type ThreadMessage, type ThreadMessagePermission } from './threads'
import { isLogEvent, mentionsLogEvent } from './log-events'
import { ASK_PAUSE_CAP_MS } from './ask-bot-tool'
import { SWITCH_GRACE_MS, nextUntriedAi, triedAis } from './limit-switch'
import { ranOnOf } from './turn-engine'

export type AskTarget = { id: string; name: string; description: string }
export type AskDeps = {
  dir: string
  manager: JobManager
  resolver: EngineResolver
  knownDirectories: () => string[]
  ownerRole: OwnerRole
  readLog: (id: string) => Promise<string>
  groups?: GroupStore
  schedule?: (run: () => void, ms: number) => void
  now?: () => number
}
export type AskStatus = { status: 'running' | 'done' | 'failed' | 'stopped'; name: string; answer: string; error: string; limit: boolean }
export type AskTurnView = { thread: string; turn: string; askedIn: string | null; bot: string; question: string; status: AskStatus['status']; permissions: ThreadMessagePermission[]; cwd: string }
export type StartAskInput = { chatId: string; askTurn: string | null; targetId: string; question: string; actor?: import('./connectors/actor').Actor; admittedTeamOn?: boolean }
export type StartAskResult = { ok: true; thread: string; turn: string } | { ok: false; status: number; error: string }

const MAX_QUESTION = 4000
export const GROUP_ASK_NEEDS_TURN = "Ask from a bot's turn in a group chat."

const PERMISSION_RECHECK_MS = 60_000
const MIN_RECHECK_MS = 1_000
const fail = (status: number, error: string): StartAskResult => ({ ok: false, status, error })

function refusal(asker: ResolvedBot, role: Role, target: Bot | null, targetId: string): string | null {
  if (target === null || target.kind === 'personal') return `There's no bot called ${targetId}.`
  if (!takesBotQuestions(target)) return `${target.name} doesn't take questions from other bots.`
  if (!bridgedEngine(target.engine) && (!target.tools.edit || role !== 'admin')) return `${target.name} runs on ${BUILTIN_NAMES[target.engine as EngineName] ?? target.engine}, which can't limit its tools, so other bots can't ask it.`
  if (!botUsableBy({ ...target, preset: null, projectDetails: [] }, role)) return `${target.name} is no longer shared with ${ROLE_NAMES[role]}.`
  const listed = asker.id === SHIKIDAN_BOT_ID || asker.canAsk.includes(target.id)
  if (!listed || target.id === asker.id) return `${target.name} isn't in ${asker.name}'s Can ask list. Only a person can add it, in ${asker.name}'s settings.`
  return null
}

export const askableAmong = (bots: readonly Bot[], asker: ResolvedBot, role: Role): AskTarget[] =>
  bots.filter(bot => refusal(asker, role, bot, bot.id) === null).map(({ id, name, description }) => ({ id, name, description }))

export async function askableBots(dir: string, asker: ResolvedBot, role: Role): Promise<AskTarget[]> {
  return askableAmong(await createBotStore(dir).list(), asker, role)
}

export async function askRefusal(dir: string, asker: ResolvedBot, role: Role, targetId: string): Promise<string | null> {
  return refusal(asker, role, await createBotStore(dir).get(targetId), targetId)
}

export function askingByChat(jobs: readonly JobRecord[]): Map<string, string> {
  const byId = new Map(jobs.map(job => [job.id, job]))
  return new Map(jobs.flatMap(job => {
    const bot = byId.get(job.threadRoot)?.bot
    return job.askChat !== undefined && job.status === 'running' && bot !== undefined ? [[job.askChat, bot] as const] : []
  }))
}

function statusOf(job: JobRecord): AskStatus['status'] {
  if (job.status === 'running') return 'running'
  if (job.askEnded !== undefined && job.askEnded !== 'limit') return 'failed'
  return job.stoppedAt !== undefined ? 'stopped' : job.status
}

function followed(jobs: readonly JobRecord[], job: JobRecord): JobRecord {
  const next = job.status === 'failed' && job.limit !== undefined ? jobs.find(other => other.cutOff === job.id) : undefined
  return next === undefined ? job : followed(jobs, next)
}

function resultText(log: string): string | null {
  let found: string | null = null
  for (const line of log.split('\n')) {
    if (!line.includes('"result"')) continue
    try {
      const parsed = JSON.parse(line) as { type?: unknown; result?: unknown }
      if (parsed.type === 'result' && typeof parsed.result === 'string' && parsed.result !== '') found = parsed.result
    } catch {
      continue
    }
  }
  return found
}

function textAfterLastTool(messages: readonly ThreadMessage[]): string {
  const lastTool = messages.map(message => message.kind).lastIndexOf('tool')
  return messages.slice(lastTool + 1).flatMap(message => message.kind === 'text' && message.partial !== true ? [message.text] : []).join('\n\n')
}

function pausedMs(log: string, at: number): number {
  const opened = new Map<string, number>()
  let total = 0
  for (const line of log.split('\n')) {
    if (!mentionsLogEvent(line, 'permission_request') && !mentionsLogEvent(line, 'permission_resolved')) continue
    try {
      const event = JSON.parse(line) as { type?: unknown; requestId?: unknown; at?: unknown }
      if (typeof event.requestId !== 'string' || typeof event.at !== 'number') continue
      const started = opened.get(event.requestId)
      if (isLogEvent(event.type, 'permission_request')) opened.set(event.requestId, event.at)
      else if (started !== undefined) {
        total += event.at - started
        opened.delete(event.requestId)
      }
    } catch {
      continue
    }
  }
  for (const started of opened.values()) total += at - started
  return Math.min(Math.max(0, total), ASK_PAUSE_CAP_MS)
}

function pendingOf(messages: readonly ThreadMessage[]): ThreadMessagePermission[] {
  return messages.flatMap(message => {
    if (message.kind !== 'permission' || message.state !== 'pending') return []
    const { role: _role, kind: _kind, jobId: _jobId, ...permission } = message
    return [permission]
  })
}

export function createBotAsks(deps: AskDeps) {
  const { manager } = deps
  const schedule = deps.schedule ?? ((run: () => void, ms: number) => { setTimeout(run, ms).unref() })
  const now = deps.now ?? Date.now
  const chains = new Map<string, Promise<unknown>>()
  const store = () => createBotStore(deps.dir)
  const groups = deps.groups ?? createGroupStore(deps.dir)

  async function askerAndRole(root: JobRecord, askTurn: string | null): Promise<{ askerId: string; role: Role } | { refused: string; status: number }> {
    if (root.group === undefined) {
      const role = await deps.ownerRole(root.owner)
      return typeof role === 'object' ? { refused: role.refused, status: 409 } : { askerId: root.bot ?? SHIKIDAN_BOT_ID, role }
    }
    const group = await groups.get(root.group)
    if (group === null) return { refused: GROUP_REMOVED, status: 409 }
    if (askTurn === null) return { refused: GROUP_ASK_NEEDS_TURN, status: 409 }
    return { askerId: manager.getJob(askTurn)?.speaker ?? root.bot ?? SHIKIDAN_BOT_ID, role: group.role }
  }

  const threadRunning = (threadId: string) => manager.listJobs().some(job => job.threadRoot === threadId && job.status === 'running')
  const botOf = (job: JobRecord) => manager.getJob(job.threadRoot)?.bot ?? SHIKIDAN_BOT_ID
  const nameOf = async (botId: string) => (await store().get(botId))?.name ?? botId

  async function pending(job: JobRecord): Promise<ThreadMessagePermission[]> {
    return job.status === 'running' ? pendingOf(jobMessages(job, await deps.readLog(job.id))) : []
  }

  async function expire(turnId: string): Promise<void> {
    const job = manager.getJob(turnId)
    if (job === undefined || job.status !== 'running' || job.askDeadline === undefined) return
    const later = (ms: number) => schedule(() => void expire(turnId).catch(reportExpiry), ms)
    const due = job.askDeadline + pausedMs(await deps.readLog(turnId), now())
    if (now() < due) return later(Math.max(due - now(), MIN_RECHECK_MS))
    const cap = job.askDeadline + ASK_PAUSE_CAP_MS
    if (now() < cap && (await pending(job)).length > 0) return later(Math.min(PERMISSION_RECHECK_MS, cap - now()))
    await manager.updateJob(turnId, { askEnded: 'limit' })
    await manager.killJob(turnId)
  }

  function arm(turnId: string): void {
    const deadline = manager.getJob(turnId)?.askDeadline
    if (deadline === undefined) return
    schedule(() => void expire(turnId).catch(reportExpiry), Math.max(0, deadline - now()))
  }

  async function startInChain(root: JobRecord, asker: ResolvedBot, role: Role, question: string, input: StartAskInput): Promise<StartAskResult> {
    if (input.askTurn !== null) {
      const cap = asker.limits.generalAsks
      if (cap === 0) return fail(429, `${asker.name} can't ask other bots: its limit is 0.`)
      const count = manager.listJobs().filter(job => job.askTurn === input.askTurn).length
      if (count >= cap) return fail(429, `${asker.name} already asked ${cap} question${cap === 1 ? '' : 's'} in this answer, its limit.`)
    }
    const asked = await resolveBot(store(), input.targetId)
    if ('unavailable' in asked) return fail(409, BOT_UNAVAILABLE)
    const thread = manager.listJobs().find(job => job.askChat === input.chatId && job.threadRoot === job.id && job.bot === input.targetId && job.deletedAt === undefined && job.engine === baseEngine(asked.engine))
    if (thread !== undefined && threadRunning(thread.id)) return fail(409, `Wait for ${asked.name}'s answer first.`)
    const common: Omit<CreateJobParams, 'cwd' | 'label'> = {
      purpose: 'chat', engine: baseEngine(asked.engine), prompt: question, askChat: input.chatId, askerName: asker.name,
      askDeadline: now() + asked.limits.maxRunMinutes * 60_000,
      ...(input.askTurn === null ? {} : { askTurn: input.askTurn }),
      ...(root.owner === undefined ? {} : { owner: root.owner }),
      ...(input.actor === undefined ? {} : { actor: input.actor }),
      ...(input.admittedTeamOn === undefined ? {} : { admittedTeamOn: input.admittedTeamOn }),
    }
    let created: CreateJobResult
    if (thread !== undefined) {
      const tree = buildTurnTree(thread.id, manager.listJobs())
      const last = tree.turns[tree.turns.length - 1] ?? thread
      const resumeSessionId = nearestSessionId(tree, last.id)
      created = await manager.createJob({ ...common, cwd: thread.cwd, label: thread.label, parentJobId: last.id, threadRoot: thread.id, prevTurnId: last.id, ...(resumeSessionId === null ? {} : { resumeSessionId }) }, deps.resolver)
    } else {
      const start = await botStartFolder(asked, role, deps.knownDirectories)
      if (!start.ok) return fail(409, start.error)
      created = await manager.createJob({ ...common, bot: input.targetId, cwd: start.path, label: `Asked ${asked.name}`, askedBy: asker.id }, deps.resolver)
    }
    if (!created.ok) return created
    if (root.group !== undefined && await groups.get(root.group) === null) {
      await manager.killJob(created.job.id)
      return fail(409, GROUP_REMOVED)
    }
    arm(created.job.id)
    return { ok: true, thread: created.job.threadRoot, turn: created.job.id }
  }

  async function startAsk(input: StartAskInput): Promise<StartAskResult> {
    const root = manager.getJob(input.chatId)
    if (root === undefined || root.purpose !== 'chat' || root.threadRoot !== root.id || hiddenThread(root) || root.deletedAt !== undefined) return fail(404, 'chat not found')
    const question = input.question.trim()
    if (question === '' || question.length > MAX_QUESTION) return fail(400, `Ask a question of up to ${MAX_QUESTION} characters.`)
    const who = await askerAndRole(root, input.askTurn)
    if ('refused' in who) return fail(who.status, who.refused)
    const { role } = who
    const asker = await resolveBot(store(), who.askerId)
    if ('unavailable' in asker) return fail(409, BOT_UNAVAILABLE)
    const refused = await askRefusal(deps.dir, asker, role, input.targetId)
    if (refused !== null) return fail(403, refused)
    const run = (chains.get(input.chatId) ?? Promise.resolve()).then(() => startInChain(root, asker, role, question, input))
    const queued = run.then(() => {}, () => {})
    chains.set(input.chatId, queued)
    void queued.then(() => { if (chains.get(input.chatId) === queued) chains.delete(input.chatId) })
    return run
  }

  async function switching(job: JobRecord): Promise<boolean> {
    if (job.status !== 'failed' || job.limit === undefined || job.stoppedAt !== undefined || job.askEnded !== undefined) return false
    if (now() - (job.endedAt ?? 0) >= SWITCH_GRACE_MS) return false
    return nextUntriedAi(await manager.chatAis(job.threadRoot ?? job.id), triedAis(job, manager.getJob), ranOnOf(job)) !== null
  }

  async function askStatus(turnId: string): Promise<AskStatus | null> {
    const asked = manager.getJob(turnId)
    if (asked === undefined || asked.askChat === undefined) return null
    const job = followed(manager.listJobs(), asked)
    const status = await switching(job) ? 'running' : statusOf(job)
    const name = await nameOf(botOf(job))
    const refusalText = job.askEnded !== undefined && job.askEnded !== 'limit' ? job.askEnded : null
    if (status === 'running') return { status, name, answer: '', error: '', limit: false }
    const log = await deps.readLog(job.id)
    const messages = jobMessages(job, log)
    const failedResult = messages.find(message => message.kind === 'result' && message.isError)
    return {
      status,
      name,
      answer: status === 'done' ? resultText(log) ?? textAfterLastTool(messages) : '',
      error: refusalText ?? (status === 'failed' && failedResult?.kind === 'result' ? failedResult.text.split('\n')[0] ?? '' : ''),
      limit: job.askEnded === 'limit',
    }
  }

  async function asksOfChat(chatId: string): Promise<AskTurnView[]> {
    const turns = manager.listJobs().filter(job => job.askChat === chatId && job.deletedAt === undefined).sort((left, right) => left.startedAt - right.startedAt)
    return Promise.all(turns.map(async job => ({
      thread: job.threadRoot, turn: job.id, askedIn: job.askTurn ?? null, bot: botOf(job), question: job.prompt, status: statusOf(job), permissions: await pending(job), cwd: job.cwd,
    })))
  }

  async function stopAsksOf(askTurn: string): Promise<void> {
    for (const job of manager.listJobs()) {
      if (job.askTurn === askTurn && job.status === 'running') await manager.killJob(job.id)
    }
  }

  async function endAsksTo(botId: string): Promise<void> {
    for (const job of manager.listJobs()) {
      if (job.askChat === undefined || job.status !== 'running' || botOf(job) !== botId) continue
      const askRoot = manager.getJob(job.askChat)
      const who = askRoot === undefined ? { refused: BOT_UNAVAILABLE, status: 409 } : await askerAndRole(askRoot, job.askTurn ?? null)
      const asker = 'refused' in who ? null : await resolveBot(store(), who.askerId)
      const reason = 'refused' in who ? who.refused : asker === null || 'unavailable' in asker ? BOT_UNAVAILABLE : await askRefusal(deps.dir, asker, who.role, botId)
      if (reason === null) continue
      await manager.updateJob(job.id, { askEnded: reason })
      await manager.killJob(job.id)
    }
  }

  function rearm(): void {
    for (const job of manager.listJobs()) {
      if (job.askChat !== undefined && job.askDeadline !== undefined && job.status === 'running') arm(job.id)
    }
  }

  return { startAsk, askStatus, asksOfChat, stopAsksOf, endAsksTo, rearm, arm }
}

export type BotAsks = ReturnType<typeof createBotAsks>

function reportExpiry(error: unknown): void {
  console.error(`ask answer time check failed: ${error instanceof Error ? error.message : String(error)}`)
}
