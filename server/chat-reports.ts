import { lastText, oneLine, reportedJobOutcome } from './activity'
import { SHIKIDAN_BOT, SHIKIDAN_BOT_ID } from './bots'
import type { ChatQueue, ChatQueueItem } from './chat-queue'
import { mostGuardedMode } from './chat-bridge-core'
import { createBotStore } from './bots'
import { queuedTextActor, type Actor } from './connectors/actor'
import { OWNER_SLOT } from './connectors/people-store'
import { flushGroup, type GroupFlushDeps } from './group-flush'
import { createGroupStore } from './groups'
import { hiddenThread, type CreateJobParams, type JobManager, type JobRecord, type TaskRun } from './jobs'
import { TASK_CHAT_GONE, TASK_GROUP_CHAT, TASK_NO_SESSION, type StartResult } from './tasks'
import { deepRedactor, logSecrets, redactAll, redactedHead } from './log-redaction'
import type { EngineResolver } from './jobs-engine-iface'
import { firstAdminNow, ownerOf, ownerReader, type Reader } from './ownership'
import { replySessionId, threadChain, threadIsRunning, threadRootOf } from './threads'
import { updateHeld } from './self-update'
import { buildTurnTree, nearestSessionId } from './thread-tree'
import { nextUntriedAi } from './limit-switch'
import { familyOf, ranOnOf } from './turn-engine'
import { LIVE_STATUSES, type WorkflowAttempt, type WorkflowRun } from './workflow-runner'

export const REPORT_TEXT_MAX = 1200
export const MEMORY_TEXT_MAX = 160
const LABEL_MAX = 160
export const RUN_LINE_MAX = 300
const MEMORY_ITEMS = 8
const DAY_MS = 86_400_000
export const REPORT_RETRY_MS = 3_000
export const REPORT_RETRY_LIMIT = 400
export const AGENT_ROUNDS_MAX = 12

export type AgentReport = { message: string; needsYou: boolean }

export type LogReader = (id: string) => Promise<string>

export const RESTART_CATCH_UP = '[Shikidan restarted — catching up]'

export type ChatRunSource = {
  list(): WorkflowRun[]
  get(id: string): WorkflowRun | undefined
  markReported(id: string, at: number): Promise<void>
  markSessionNotified(id: string, attempt: number, at: number): Promise<void>
}

export type ChatFlusherOptions = {
  queue: ChatQueue
  runs?: ChatRunSource
  logReader: () => Promise<LogReader>
  needsYou?: (root: JobRecord, detail: string) => Promise<void> | void
  retryMs?: number
  retryLimit?: number
  schedule?: (retry: () => Promise<void>, ms: number) => void
  bootAt?: number
  group?: Pick<GroupFlushDeps, 'groups' | 'bots' | 'knownDirectories' | 'name'>
  armAsk?: (turnId: string) => void
}

export type ChatFlusher = {
  kick(chatId: string): Promise<void>
  endRound(chatId: string): Promise<void>
  continueAfterLimit(record: JobRecord): Promise<void>
  onAgentSettled(record: JobRecord): Promise<void>
  onRunSettled(run: WorkflowRun): Promise<void>
  onSessionStep(run: WorkflowRun): Promise<void>
  recoverAll(): Promise<void>
  busy(chatId: string): boolean
  startTask(chatId: string, prompt: string, task: TaskRun): Promise<StartResult>
}

function outcome(job: JobRecord, failed: boolean): string {
  if (job.stoppedAt !== undefined) return 'stopped'
  if (!failed) return 'done'
  return job.exitCode !== null && job.exitCode !== 0 ? `failed (exit ${job.exitCode})` : 'failed'
}

export function agentReport(job: JobRecord, log: string, secrets: ReadonlyArray<string | null> = []): AgentReport {
  const text = redactAll(lastText(log), secrets)
  const failed = job.status === 'failed' || reportedJobOutcome(log) === 'failed'
  const head = `[agent ${oneLine(redactAll(job.label, secrets), LABEL_MAX)} · ${job.engine}] ${outcome(job, failed)}`
  const body = text.length > REPORT_TEXT_MAX ? `${text.slice(0, REPORT_TEXT_MAX - 1)}…` : text
  const diff = job.diffStat ? `\nDiff:${redactAll(job.diffStat, secrets)}` : ''
  return { message: `${head}\n${body}${diff}`.trim(), needsYou: job.stoppedAt === undefined && (failed || text.endsWith('?')) }
}

const reportTitle = (text: string, secrets: ReadonlyArray<string | null>): string => redactedHead(text.replace(/\s+/gu, ' ').trim(), LABEL_MAX, secrets)

export function workflowReport(run: WorkflowRun, secrets: ReadonlyArray<string | null> = []): AgentReport {
  const title = (nodeId: string) => reportTitle(run.workflow.nodes.find((node) => node.id === nodeId)?.title ?? nodeId, secrets)
  const path = (pathId: string | undefined) => pathId && pathId !== 'main' ? pathId : ''
  const lines = run.attempts.map((attempt) => [path(attempt.pathId), title(attempt.nodeId), attempt.result?.outcome ?? 'unfinished', attempt.result ? oneLine(attempt.result.summary, RUN_LINE_MAX) : ''].filter((part) => part !== '').join(' · '))
  const reason = run.error ? [`Reason: ${oneLine(run.error, RUN_LINE_MAX)}`] : []
  const message = [`[workflow ${reportTitle(run.workflow.name, secrets)} · ${run.status}]`, ...lines, ...reason].join('\n')
  return { message, needsYou: run.status === 'failed' || run.status === 'blocked' }
}

export function sessionStepNudge(run: WorkflowRun, attempt: WorkflowAttempt, secrets: ReadonlyArray<string | null> = []): AgentReport {
  const title = reportTitle(run.workflow.nodes.find((node) => node.id === attempt.nodeId)?.title ?? attempt.nodeId, secrets)
  const step = `/api/studio/runs/${run.id}/steps/${attempt.nodeId}`
  const message = `[workflow ${reportTitle(run.workflow.name, secrets)} · your turn] ${title} is In Session. Read it with GET ${step}, do it here with the user, then report it: POST ${step}.`
  return { message, needsYou: false }
}

const waitsForSession = (run: WorkflowRun, attempt: WorkflowAttempt | undefined): attempt is WorkflowAttempt =>
  Boolean(run.chatId) && LIVE_STATUSES.has(run.status) && attempt?.inSession === true && attempt.status === 'running'

export function sessionStepsToNudge(run: WorkflowRun): WorkflowAttempt[] {
  return run.attempts.filter((attempt) => waitsForSession(run, attempt) && attempt.sessionNotifiedAt == null)
}

export function runNeedsReport(run: WorkflowRun): boolean {
  return Boolean(run.chatId) && !LIVE_STATUSES.has(run.status) && run.reportedAt === null
}

function relativeDay(at: number, now: number): string {
  const days = Math.floor((now - at) / DAY_MS)
  if (days <= 0) return 'today'
  return days === 1 ? 'yesterday' : `${days} days ago`
}

function agentRoundsSinceUser(chain: readonly JobRecord[]): number {
  let rounds = 0
  for (let index = chain.length - 1; index >= 0 && chain[index]?.source === 'agent'; index -= 1) rounds += 1
  return rounds
}

const newestFirst = (left: JobRecord, right: JobRecord): number => right.startedAt - left.startedAt

export async function projectMemory(jobs: readonly JobRecord[], project: string, exceptRoot: string, readLog: (id: string) => Promise<string>, bot: string, owner: string | null = null, firstAdmin: string | null = null, reads: (job: JobRecord) => boolean = () => true): Promise<string> {
  const now = Date.now()
  const secrets = await logSecrets()
  const mine = (job: JobRecord): boolean => ownerOf(job, firstAdmin) === owner
  const roots = jobs
    .filter((job) => job.purpose === 'chat' && threadRootOf(job) === job.id && job.group === undefined && job.project === project && job.id !== exceptRoot && !hiddenThread(job) && (job.bot ?? SHIKIDAN_BOT_ID) === bot && mine(job) && reads(job))
    .sort(newestFirst)
    .slice(0, MEMORY_ITEMS)
  const lines: string[] = []
  for (const root of roots) {
    const latest = threadChain(jobs, root.id).sort(newestFirst)[0] ?? root
    lines.push(`- ${root.label} (${relativeDay(root.startedAt, now)}): ${oneLine(redactAll(lastText(await readLog(latest.id)), secrets), MEMORY_TEXT_MAX)}`)
  }
  const agents = jobs
    .filter((job) => job.purpose !== 'chat' && (job.baseRepo ?? job.cwd) === project && job.chatId !== exceptRoot && reads(job))
    .sort(newestFirst)
    .slice(0, MEMORY_ITEMS)
  for (const agent of agents) lines.push(`- agent ${agent.label} (${agent.status})`)
  return lines.join('\n')
}

export function needsReport(job: JobRecord): boolean {
  return Boolean(job.chatId) && job.status !== 'running' && !job.workflowRunId && job.reportedAt === null
}

type Pending = { id: string; label: string; startedAt: number; readBy: (reader: Reader) => boolean; report: (readLog: LogReader) => Promise<AgentReport | null>; mark: (at: number) => Promise<void>; nudge?: true }
type Reported = { pending: Pending; report: AgentReport }

function turnPrompt(users: readonly ChatQueueItem[], reports: readonly Reported[], catchingUp: boolean): string {
  const block = reports.length === 0 ? '' : `${catchingUp ? `${RESTART_CATCH_UP}\n` : ''}${reports.map(({ report }) => report.message).join('\n\n')}`
  return [users.map((item) => item.text).join('\n\n'), block].filter((part) => part !== '').join('\n\n')
}

type TurnFields = Pick<CreateJobParams, 'prompt' | 'source' | 'askedMode' | 'actor' | 'task' | 'images' | 'cutOff' | 'askChat' | 'askerName' | 'askTurn' | 'askDeadline'>

function turnParams(root: JobRecord, last: JobRecord, sessionId: string | null, memory: string, fields: TurnFields, pick?: string): CreateJobParams {
  return {
    engine: root.engine,
    cwd: root.cwd,
    label: root.label,
    parentJobId: last.id,
    threadRoot: root.id,
    ...(sessionId === null ? {} : { resumeSessionId: sessionId }),
    prevTurnId: last.id,
    purpose: 'chat',
    edit: root.edit ?? false,
    project: root.project ?? null,
    memory,
    ...fields,
    ...(last.model === null || last.model === undefined || (pick !== undefined && familyOf(pick) !== familyOf(ranOnOf(last))) ? {} : { model: last.model }),
    ...(last.permissionMode === null || last.permissionMode === undefined ? {} : { permissionMode: last.permissionMode }),
    ...(pick === undefined ? {} : { ai: pick }),
  }
}

export function createChatFlusher(manager: JobManager, resolver: EngineResolver, opts: ChatFlusherOptions): ChatFlusher {
  const retryMs = opts.retryMs ?? REPORT_RETRY_MS
  const retryLimit = opts.retryLimit ?? REPORT_RETRY_LIMIT
  const schedule = opts.schedule ?? ((retry, ms) => { setTimeout(() => void retry().catch(() => {}), ms) })
  const bootAt = opts.bootAt ?? Date.now()
  const attempts = new Map<string, number>()
  const scheduled = new Set<string>()
  const chains = new Map<string, Promise<void>>()

  const chatRootFor = (chatId: string): JobRecord | undefined => {
    const root = manager.getJob(chatId)
    return root && root.purpose === 'chat' && threadRootOf(root) === root.id && root.deletedAt === undefined ? root : undefined
  }

  const agentPending = (job: JobRecord): Pending => ({
    id: job.id,
    label: job.label,
    startedAt: job.startedAt,
    readBy: (reader) => reader.job(job),
    report: async (readLog) => agentReport(job, await readLog(job.id), await logSecrets()),
    mark: async (at) => { await manager.updateJob(job.id, { reportedAt: at }) },
  })
  const runPending = (run: WorkflowRun): Pending => ({
    id: run.id,
    label: `workflow ${run.workflow.name}`,
    startedAt: run.createdAt,
    readBy: (reader) => reader.run(run),
    report: async () => { const secrets = await logSecrets(); return workflowReport(deepRedactor(secrets)(run), secrets) },
    mark: async (at) => { await opts.runs?.markReported(run.id, at) },
  })
  const sessionPending = (run: WorkflowRun, attempt: WorkflowAttempt): Pending => ({
    id: `${run.id}:${attempt.number}`,
    label: `workflow ${run.workflow.name}`,
    startedAt: attempt.startedAt,
    readBy: (reader) => reader.run(run),
    report: async () => {
      const current = opts.runs?.get(run.id)
      const waiting = current?.attempts[attempt.number]
      return current && waitsForSession(current, waiting) ? sessionStepNudge(current, waiting, await logSecrets()) : null
    },
    mark: async (at) => { await opts.runs?.markSessionNotified(run.id, attempt.number, at) },
    nudge: true,
  })
  const unreportedRuns = (): WorkflowRun[] => (opts.runs?.list() ?? []).filter(runNeedsReport)
  const runsWithSessionSteps = (): WorkflowRun[] => (opts.runs?.list() ?? []).filter((run) => sessionStepsToNudge(run).length > 0)
  const unreported = (chatId: string): Pending[] => [
    ...manager.listJobs().filter((job) => job.chatId === chatId && needsReport(job)).map(agentPending),
    ...unreportedRuns().filter((run) => run.chatId === chatId).map(runPending),
    ...runsWithSessionSteps().filter((run) => run.chatId === chatId).flatMap((run) => sessionStepsToNudge(run).map((attempt) => sessionPending(run, attempt))),
  ]
  const settledBeforeBoot = (pending: Pending): boolean => pending.startedAt < bootAt
  const labels = (items: readonly Pending[]): string => items.map((item) => item.label).join(', ')

  const inChain = (chatId: string, work: () => Promise<void>): Promise<void> => {
    const next = (chains.get(chatId) ?? Promise.resolve()).then(work).catch((error) => console.error(`chat queue for ${chatId} failed`, error))
    chains.set(chatId, next)
    return next
  }
  const kick = (chatId: string): Promise<void> => inChain(chatId, () => flush(chatId))
  const endRound = (chatId: string): Promise<void> => inChain(chatId, async () => {
    await manager.updateJob(chatId, { queueBots: [] })
    await flush(chatId)
  })

  const needsYouNotice = async (root: JobRecord, reports: readonly Reported[]): Promise<void> => {
    const needing = reports.filter(({ report }) => report.needsYou).map(({ pending }) => pending.label)
    if (needing.length > 0) await opts.needsYou?.(root, `Needs you: ${needing.join(', ')}`)
  }

  const markReported = async (reports: readonly Reported[]): Promise<void> => {
    const at = Date.now()
    for (const { pending } of reports) await pending.mark(at)
  }

  const dropUnreadable = async (root: JobRecord, hidden: readonly Pending[]): Promise<void> => {
    const at = Date.now()
    for (const pending of hidden) {
      await pending.mark(at)
      console.error(`chat report dropped: chat ${root.id} ${pending.label} (it comes from a chat or terminal the chat's owner can't read)`)
    }
  }

  const noSession = async (root: JobRecord, reports: readonly Reported[]): Promise<void> => {
    await markReported(reports.filter(({ pending }) => !pending.nudge))
    for (const { pending } of reports) console.error(`chat report dropped: chat ${root.id} ${pending.label} (chat has no session to resume)`)
    await needsYouNotice(root, reports)
  }

  const holdForUser = async (root: JobRecord, agents: readonly Pending[]): Promise<void> => {
    console.error(`chat report held: chat ${root.id} reached ${AGENT_ROUNDS_MAX} agent rounds without a user turn (${labels(agents)})`)
    await opts.needsYou?.(root, `Needs you: waiting after ${AGENT_ROUNDS_MAX} agent rounds`)
  }

  const wait = (root: JobRecord, agents: readonly Pending[], hasUserMessages: boolean): void => {
    if (scheduled.has(root.id)) return
    const attempt = attempts.get(root.id) ?? 0
    if (!hasUserMessages && attempt >= retryLimit) {
      if (attempt === retryLimit) console.error(`chat report still waiting: chat ${root.id} stayed busy after ${retryLimit} retries (${labels(agents)}); it goes out when the chat is next idle`)
      attempts.set(root.id, attempt + 1)
      return
    }
    attempts.set(root.id, attempt + 1)
    scheduled.add(root.id)
    schedule(() => {
      scheduled.delete(root.id)
      return kick(root.id)
    }, retryMs)
  }

  const memoryOf = async (root: JobRecord, readLog: LogReader): Promise<string> => {
    if (!root.project) return ''
    const firstAdmin = firstAdminNow()
    const owner = ownerOf(root, firstAdmin)
    const reader = await ownerReader(owner)
    return projectMemory(manager.listJobs(), root.project, root.id, readLog, root.bot ?? SHIKIDAN_BOT_ID, owner, firstAdmin, reader?.job ?? (() => false))
  }

  const groupDeps = opts.group ?? { groups: createGroupStore(), bots: createBotStore(), knownDirectories: () => [], name: async (userId: string | null) => userId ?? 'Owner' }

  const flush = async (chatId: string): Promise<void> => {
    const root = chatRootFor(chatId)
    if (root === undefined || updateHeld()) return
    if (root.group !== undefined) {
      await flushGroup(root, { ...groupDeps, manager, resolver, queue: opts.queue, readLog: await opts.logReader(), wait: (waiting) => wait(waiting, [], true), needsYou: async (waiting, text) => { await opts.needsYou?.(waiting, text) } })
      return
    }
    const firstAdmin = firstAdminNow()
    const owner = ownerOf(root, firstAdmin)
    const reader = await ownerReader(owner)
    const pending = unreported(chatId)
    const hasUserMessages = opts.queue.list(chatId).length > 0
    if (reader === null && pending.length > 0) {
      wait(root, pending, hasUserMessages)
      if (!hasUserMessages) return
    }
    if (reader !== null) await dropUnreadable(root, pending.filter((item) => !item.readBy(reader)))
    const agents = reader === null ? [] : pending.filter((item) => item.readBy(reader))
    if (agents.length === 0 && !hasUserMessages) {
      attempts.delete(chatId)
      return
    }
    if (threadIsRunning(threadChain(manager.listJobs(), chatId))) return wait(root, agents, hasUserMessages)
    const readLog = await opts.logReader()
    const reports = (await Promise.all(agents.map(async (pending) => ({ pending, report: await pending.report(readLog) }))))
      .filter((reported): reported is Reported => reported.report !== null)
    if (reports.length === 0 && !hasUserMessages) {
      attempts.delete(chatId)
      return
    }
    const memory = await memoryOf(root, readLog)
    const chain = threadChain(manager.listJobs(), chatId)
    if (threadIsRunning(chain)) return wait(root, agents, hasUserMessages)
    const tree = buildTurnTree(chatId, manager.listJobs())
    const last = tree.turns[tree.turns.length - 1]
    const sessionId = last === undefined ? null : nearestSessionId(tree, last.id)
    if (sessionId === null || last === undefined) return noSession(root, reports)
    const users = await opts.queue.take(chatId)
    if (users.length === 0 && agentRoundsSinceUser(chain) >= AGENT_ROUNDS_MAX) return holdForUser(root, agents)
    const sentMode = mostGuardedMode(users.map(item => item.mode))
    const chatOwner = ownerOf(root, firstAdmin) ?? OWNER_SLOT
    const actor: Actor | undefined = users.length === 0 ? { kind: 'person', id: chatOwner } : queuedTextActor(users.map(item => item.by), chatOwner)
    const ai = users.findLast(item => item.ai !== undefined)?.ai
    const start = (pick: string | undefined) => manager.createJob(turnParams(root, last, sessionId, memory, {
      prompt: turnPrompt(users, reports, reports.some(({ pending }) => settledBeforeBoot(pending))),
      source: users.length > 0 ? 'user' : 'agent',
      ...(sentMode === undefined ? {} : { askedMode: sentMode }),
      ...(actor === undefined ? {} : { actor }),
    }, pick), resolver)
    const picked = await start(ai)
    const created = picked.ok || ai === undefined ? picked : await start(undefined)
    if (!created.ok) {
      await opts.queue.restore(chatId, users)
      console.error(`chat turn not started: chat ${chatId} (${created.error}); ${users.length} message(s) and ${reports.length} report(s) stay queued`)
      return
    }
    attempts.delete(chatId)
    await markReported(reports)
    await needsYouNotice(root, reports)
  }

  const triedAis = (failed: JobRecord): string[] => {
    const tried: string[] = []
    const seen = new Set<string>()
    for (let turn: JobRecord | undefined = failed; turn !== undefined && !seen.has(turn.id); turn = turn.cutOff === undefined ? undefined : manager.getJob(turn.cutOff)) {
      seen.add(turn.id)
      tried.push(ranOnOf(turn))
    }
    return tried
  }

  const continuable = (failed: JobRecord, root: JobRecord | undefined): root is JobRecord =>
    failed.purpose === 'chat' && failed.status === 'failed' && failed.limit !== undefined && failed.stoppedAt === undefined && failed.askEnded === undefined
    && root !== undefined && root.group === undefined && root.ephemeral !== true && failed.ephemeral !== true
    && !manager.listJobs().some(job => job.prevTurnId === failed.id)

  const askerNameOf = async (root: JobRecord): Promise<string> => root.askedBy === undefined ? '' : root.askedBy === SHIKIDAN_BOT_ID ? SHIKIDAN_BOT.name : (await createBotStore().get(root.askedBy))?.name ?? root.askedBy

  const continueOnNextAi = async (record: JobRecord): Promise<void> => {
    const failed = manager.getJob(record.id) ?? record
    const root = manager.getJob(threadRootOf(failed))
    if (!continuable(failed, root)) return
    const allowed = await manager.chatAis(root.id)
    const sessionId = nearestSessionId(buildTurnTree(root.id, manager.listJobs()), failed.id)
    const memory = await memoryOf(root, await opts.logReader())
    const asking = root.askChat === undefined ? {} : { askChat: root.askChat, askerName: await askerNameOf(root), ...(failed.askTurn === undefined ? {} : { askTurn: failed.askTurn }), ...(failed.askDeadline === undefined ? {} : { askDeadline: failed.askDeadline }) }
    const tried = triedAis(failed)
    for (let next = nextUntriedAi(allowed, tried, ranOnOf(failed)); next !== null; next = nextUntriedAi(allowed, tried, ranOnOf(failed))) {
      const created = await manager.createJob(turnParams(root, failed, sessionId, memory, {
        prompt: failed.prompt,
        source: failed.source ?? 'user',
        cutOff: failed.id,
        ...(failed.images === undefined ? {} : { images: failed.images }),
        ...(failed.actor === undefined ? {} : { actor: failed.actor }),
        ...asking,
      }, next), resolver)
      if (created.ok) {
        if (created.job.askDeadline !== undefined) opts.armAsk?.(created.job.id)
        return
      }
      tried.push(next)
    }
  }

  const startTask = async (chatId: string, prompt: string, task: TaskRun): Promise<StartResult> => {
    const root = chatRootFor(chatId)
    if (root === undefined || root.deletedAt !== undefined) return { ok: false, error: TASK_CHAT_GONE }
    if (root.group !== undefined) return { ok: false, error: TASK_GROUP_CHAT }
    const owner = ownerOf(root, firstAdminNow())
    const memory = await memoryOf(root, await opts.logReader())
    const tree = buildTurnTree(chatId, manager.listJobs())
    const last = tree.turns[tree.turns.length - 1]
    const sessionId = last === undefined ? null : nearestSessionId(tree, last.id)
    if (sessionId === null || last === undefined) return { ok: false, error: TASK_NO_SESSION }
    const created = await manager.createJob(turnParams(root, last, sessionId, memory, { prompt, source: 'user', task, actor: { kind: 'person', id: owner ?? OWNER_SLOT } }), resolver)
    return created.ok ? { ok: true, jobId: created.job.id } : { ok: false, error: created.error }
  }

  return {
    kick,
    endRound,
    continueAfterLimit: (record) => inChain(threadRootOf(record), async () => {
      await continueOnNextAi(record)
      await flush(threadRootOf(record))
    }),
    startTask,
    busy: (chatId) => updateHeld() || threadIsRunning(threadChain(manager.listJobs(), chatId)),
    onAgentSettled(record) {
      if (!record.chatId || record.workflowRunId) return Promise.resolve()
      return kick(record.chatId)
    },
    onRunSettled(run) {
      return run.chatId ? kick(run.chatId) : Promise.resolve()
    },
    onSessionStep(run) {
      return run.chatId && sessionStepsToNudge(run).length > 0 ? kick(run.chatId) : Promise.resolve()
    },
    async recoverAll() {
      const rounds = manager.listJobs().filter((job) => job.group !== undefined && (job.queueBots?.length ?? 0) > 0).map((job) => job.id)
      const chats = new Set([...opts.queue.chats(), ...rounds, ...manager.listJobs().filter(needsReport).map((job) => job.chatId as string), ...unreportedRuns().map((run) => run.chatId as string), ...runsWithSessionSteps().map((run) => run.chatId as string)])
      await Promise.all([...chats].map(kick))
    },
  }
}
