import { appendFile, chmod, mkdir, readFile, stat } from 'node:fs/promises'
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { uptime } from 'node:os'

import {
  ACTIVITY_THROTTLE_MS,
  createActivityThrottle,
  currentActivity,
  parseActivity,
  parseJobProgress,
  parseSessionId,
  reportedJobOutcome,
} from './activity'
import { DIR_MODE, FILE_MODE, configDir, listenTarget, readApiToken, readConfig } from './secrets'
import { chatRules } from './chat-profile'
import { workspaceDiffStat, workspaceRepos } from './repo-workspace'
import { plainFolderError, validateWorkspaceCwd } from './workspace'
import { git, prepareWorktree, worktreeBranch } from './job-worktrees'
import { BRIDGE_ENGINES, type EngineResolver, type EngineResolverParams, type EngineSpawn } from './jobs-engine-iface'
import { ActiveAccountMissingError, CONFLICTING_CLAUDE_CREDENTIALS, baseEngine, createClaudeAccounts, engineAccount } from './claude-accounts'
import { claudeLimit } from './claude-limit'
import { envNames, exportEnv } from './env'
import { SHIKIDAN_BOT_ID, recordRecentBot, type Role } from './bots'
import { firstAdminNow, recentsKey } from './ownership'
import type { AppsAvailable, GrantedUse } from './app-grant'
import { BOT_UNAVAILABLE, askRules, botRules, groupRules, resolveBotTurn, type BotTurn, type ChatPerson } from './bot-turn'
import { isLogEvent, mentionsLogEvent } from './log-events'
import { cardEligible, unguarded } from './card-eligible'
import { appsKey, turnToken } from './turn-tokens'
import { askableBots } from './bot-asks'
import type { BridgeAsk } from './ask-bot-tool'
import type { BridgeApps } from './apps-proxy'
import { groupAsker, hiddenThread, threadRootOf } from './threads'
import { actorAtCreation, type Actor } from './connectors/actor'
import { modeNow } from './connectors/run'
import { rememberedSecrets } from './remembered-secrets'
import { createGroupStore, type Group, type GroupStore } from './groups'
import { buildTurnTree } from './thread-tree'
import { limitedAis } from './limit-switch'
import { chatEngines, familyOf, ranOnOf, sessionFor, turnEngine } from './turn-engine'
import { signedInEngines } from './bot-validation'
import { CUT_OFF_NOTE, handoverPrompt } from './handover'
import { MIN_REDACTED_SECRET_LENGTH, createLogRedactor } from './redact-text'

export const JOBS_FILE = 'jobs.jsonl'
export const LOGS_DIR = 'logs'
export const KILL_ESCALATION_MS = 5_000
export const LOG_TAIL_POLL_MS = 150
export const ADOPT_POLL_MS = 2_000
const BOOT_SLACK_MS = 5_000
const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'
const STAT_START_TIME_INDEX = 19
export const ACTIVITY_TAIL_CHARS = 16_384
export const SESSION_SCAN_MAX_CHARS = 65_536

export type JobStatus = 'running' | 'done' | 'failed'

export type TaskRun = { id: string; name: string; late?: true }

export type JobRecord = {
  id: string
  engine: string
  cwd: string
  worktree: string | null
  baseRepo: string | null
  baseBranch: string | null
  label: string
  prompt: string
  pid: number
  bootId?: string
  procStart?: number
  status: JobStatus
  limit?: { resetsAt?: number }
  ranOn?: string
  startedAt: number
  turns: number
  subAgents?: number
  slowAt: number | null
  lastTool: string | null
  endedAt: number | null
  exitCode: number | null
  diffStat: string | null
  reviewedAt: number | null
  sessionId: string | null
  parentJobId: string | null
  threadRoot: string
  terminalId: string | null
  reviewOf: string | null
  model: string | null
  workflowRunId?: string
  workflowNodeId?: string
  workflowAttempt?: number
  sourceChat?: string
  purpose?: JobPurpose
  resumeSupported?: boolean
  chatId?: string
  chatTurn?: string
  reason?: string
  project?: string | null
  titleLocked?: boolean
  source?: 'user' | 'agent'
  task?: TaskRun
  edit?: boolean
  web?: boolean
  stoppedAt?: number
  landedAt?: number
  reportedAt?: number | null
  images?: import('./chat-bridge-core').BridgeImage[]
  permissionMode?: import('./chat-bridge-core').ChatPermissionMode
  allowRules?: string[]
  pinned?: boolean
  deletedAt?: number
  undone?: string[]
  prevTurnId?: string | null
  cutOff?: string
  versionOf?: string
  branchFrom?: string
  bot?: string
  ephemeral?: true
  owner?: string
  chatRole?: Role
  askChat?: string
  askedBy?: string
  askTurn?: string
  askDeadline?: number
  askEnded?: string
  group?: string
  speaker?: string
  said?: GroupSaid
  actor?: import('./connectors/actor').Actor
  appGrant?: GrantedUse[]
  strictPreview?: true
  queueBots?: string[]
  groupAsk?: GroupAsk
  skipped?: string[]
}

export type GroupSaid = { by: string | null; text: string }
export type GroupAsk = GroupSaid & { at: number; mode?: import('./chat-bridge-core').PromptingMode; actor?: import('./connectors/actor').Actor }

export const GROUP_REMOVED = 'This group was deleted.'
export const NOT_IN_GROUP = 'That bot isn’t in this group.'

export type JobPurpose = 'workflow-design' | 'look-design' | 'chat'
export const toolOnlyPurpose = (purpose: JobPurpose | undefined): boolean => purpose === 'workflow-design' || purpose === 'look-design'

export { hiddenThread } from './threads'

export type ChatJobPatch = Partial<Pick<JobRecord, 'label' | 'project' | 'titleLocked' | 'landedAt' | 'stoppedAt' | 'reportedAt' | 'allowRules' | 'pinned' | 'deletedAt' | 'undone' | 'askEnded' | 'queueBots' | 'groupAsk'>>

export type CreateJobParams = {
  worktree?: boolean
  baseRepo?: string
  engine: string
  ai?: string
  cwd: string
  prompt: string
  handover?: string
  cutOff?: string
  label: string
  parentJobId?: string
  threadRoot?: string
  resumeSessionId?: string
  terminalId?: string
  reviewOf?: string
  model?: string
  workflowRunId?: string
  workflowNodeId?: string
  workflowAttempt?: number
  sourceChat?: string
  connection?: import('./agent-connections').AgentConnection
  coreRules?: string
  mcpServers?: import('./workflows').WorkflowNode['mcpServers']
  disallowedTools?: string[]
  toolless?: true
  purpose?: JobPurpose
  chatId?: string
  chatTurn?: string
  reason?: string
  project?: string | null
  source?: 'user' | 'agent'
  task?: TaskRun
  edit?: boolean
  memory?: string
  images?: import('./chat-bridge-core').BridgeImage[]
  permissionMode?: import('./chat-bridge-core').ChatPermissionMode
  askedMode?: import('./chat-bridge-core').ChatPermissionMode
  forkSession?: boolean
  resumeSessionAt?: string
  prevTurnId?: string | null
  versionOf?: string
  branchFrom?: string
  bot?: string
  draftBot?: import('./bots').Bot
  testRole?: import('./bots').Role
  ephemeral?: true
  owner?: string
  askChat?: string
  askedBy?: string
  askTurn?: string
  askDeadline?: number
  askerName?: string
  group?: string
  speaker?: string
  said?: GroupSaid
  sender?: string | null
  actor?: import('./connectors/actor').Actor
  admittedTeamOn?: boolean
  skipped?: string[]
  queueBots?: string[]
  groupAsk?: GroupAsk
}

export const CHAT_STEP_ATTEMPTS = 3
export const TEAM_MODE_CHANGED = 'Team mode changed while this message was sent. Send it again.'

export type CreateJobResult =
  | { ok: true; job: JobRecord }
  | { ok: false; status: number; error: string; code?: 'active-account-missing' }

export type KillJobResult = { ok: true } | { ok: false; status: number; error: string }

export type MarkReviewedResult =
  | { ok: true; job: JobRecord }
  | { ok: false; status: number; error: string }

export type LandJobResult =
  | { ok: true; landed: string[]; base: string }
  | { ok: false; status: number; error: string; files?: string[] }

export type JobManager = {
  claimWorkspace(cwd: string, owner: string): boolean
  releaseWorkspace(cwd: string, owner: string): void
  landJob(id: string): Promise<LandJobResult>
  createJob(params: CreateJobParams, resolver: EngineResolver): Promise<CreateJobResult>
  starting(): number
  killJob(id: string): Promise<KillJobResult>
  sendControl(id: string, line: object): boolean
  markReviewed(id: string, at?: number): Promise<MarkReviewedResult>
  updateJob(id: string, patch: ChatJobPatch): Promise<JobRecord | undefined>
  listJobs(): JobRecord[]
  getJob(id: string): JobRecord | undefined
  currentActivity(id: string): string | null
  logPath(id: string): string
  chatAis(rootId: string): Promise<string[]>
}

function readString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

export function normalizeJobRecord({ replyPreview: _unversionedPreview, ...raw }: Record<string, unknown>): JobRecord {
  const id = readString(raw.id, '')
  return {
    ...(raw as unknown as JobRecord),
    turns: typeof raw.turns === 'number' && Number.isSafeInteger(raw.turns) && raw.turns >= 0 ? raw.turns : 0,
    slowAt: typeof raw.slowAt === 'number' && Number.isFinite(raw.slowAt) ? raw.slowAt : null,
    lastTool: typeof raw.lastTool === 'string' && raw.lastTool !== '' ? raw.lastTool : null,
    reviewedAt: typeof raw.reviewedAt === 'number' ? raw.reviewedAt : null,
    prompt: readString(raw.prompt, ''),
    worktree: readString(raw.worktree, '') || null,
    baseRepo: readString(raw.baseRepo, '') || null,
    baseBranch: readString(raw.baseBranch, '') || null,
    sessionId: typeof raw.sessionId === 'string' && raw.sessionId !== '' ? raw.sessionId : null,
    parentJobId: typeof raw.parentJobId === 'string' && raw.parentJobId !== '' ? raw.parentJobId : null,
    threadRoot: readString(raw.threadRoot, '') === '' ? id : readString(raw.threadRoot, id),
    terminalId: typeof raw.terminalId === 'string' && raw.terminalId !== '' ? raw.terminalId : null,
    reviewOf: typeof raw.reviewOf === 'string' && raw.reviewOf !== '' ? raw.reviewOf : null,
    model: typeof raw.model === 'string' && raw.model !== '' ? raw.model : null,
  }
}

function loadJobs(path: string): { jobs: Map<string, JobRecord>; lineCount: number } {
  const jobs = new Map<string, JobRecord>()
  let lineCount = 0
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    return { jobs, lineCount }
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    lineCount++
    try {
      const record = normalizeJobRecord(JSON.parse(trimmed) as Record<string, unknown>)
      jobs.set(record.id, record)
    } catch {
      continue
    }
  }
  return { jobs, lineCount }
}

function compactJobs(path: string, jobs: Map<string, JobRecord>, lineCount: number): number {
  const temporaryPath = `${path}.tmp`
  const content = [...jobs.values()].map((record) => `${JSON.stringify(record)}\n`).join('')
  writeFileSync(temporaryPath, content, { mode: FILE_MODE })
  chmodSync(temporaryPath, FILE_MODE)
  renameSync(temporaryPath, path)
  console.log(`jobs: compacted ${lineCount} lines → ${jobs.size}`)
  return jobs.size
}

async function appendJsonl(path: string, record: JobRecord): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: DIR_MODE })
  await appendFile(path, `${JSON.stringify(record)}\n`, { mode: FILE_MODE })
  await chmod(path, FILE_MODE)
}

export type ProcessIdentity = { bootId: string; procStart: number }
export type ProcFileReader = (path: string) => string
export type ProcessPresence = 'alive' | 'gone' | 'unknown'

const readProcFileSync: ProcFileReader = (path) => readFileSync(path, 'utf8')
const PID_GONE_CODES = new Set(['ENOENT', 'ESRCH'])
const LEGACY_GONE_CODES = new Set(['ESRCH', 'EPERM'])
const UNCONFIRMED_PROCESS: KillJobResult = { ok: false, status: 409, error: "can't confirm the job's process yet; try again" }

// Field 22 of /proc/<pid>/stat; the command name before the last ')' may hold spaces and parens.
export function statStartTime(stat: string): number | null {
  const end = stat.lastIndexOf(')')
  if (end < 0) return null
  const start = Number(stat.slice(end + 2).split(' ')[STAT_START_TIME_INDEX])
  return Number.isSafeInteger(start) ? start : null
}

export function readProcessIdentity(pid: number, read: ProcFileReader = readProcFileSync): ProcessIdentity | null {
  try {
    const procStart = statStartTime(read(`/proc/${pid}/stat`))
    const bootId = read(BOOT_ID_PATH).trim()
    return procStart === null || bootId === '' ? null : { bootId, procStart }
  } catch {
    return null
  }
}

export function processPresence(pid: number, identity: ProcessIdentity, read: ProcFileReader = readProcFileSync): ProcessPresence {
  let bootId: string
  let stat: string
  try {
    bootId = read(BOOT_ID_PATH).trim()
  } catch {
    return 'unknown'
  }
  if (bootId === '') return 'unknown'
  if (bootId !== identity.bootId) return 'gone'
  try {
    stat = read(`/proc/${pid}/stat`)
  } catch (error) {
    return PID_GONE_CODES.has((error as NodeJS.ErrnoException).code ?? '') ? 'gone' : 'unknown'
  }
  const procStart = statStartTime(stat)
  if (procStart === null) return 'unknown'
  return procStart === identity.procStart ? 'alive' : 'gone'
}

function savedIdentity(value: { bootId?: unknown; procStart?: unknown }): ProcessIdentity | null {
  return typeof value.bootId === 'string' && value.bootId !== '' && typeof value.procStart === 'number' && Number.isSafeInteger(value.procStart)
    ? { bootId: value.bootId, procStart: value.procStart }
    : null
}

type LoggedChild = { pid: number; identity: ProcessIdentity }

function ensureDirsSync(dir: string, logsDir: string): void {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE })
  chmodSync(dir, DIR_MODE)
  mkdirSync(logsDir, { recursive: true, mode: DIR_MODE })
  chmodSync(logsDir, DIR_MODE)
}

export type { CwdCheck } from './workspace'
export { validateWorkspaceCwd as validateJobCwd } from './workspace'

async function workspaceDiffStatOf(cwd: string): Promise<string | null> {
  const repos = await workspaceRepos(cwd)
  return repos === null ? null : workspaceDiffStat(cwd, repos).catch(() => null)
}

export async function captureDiffStat(cwd: string): Promise<string | null> {
  const stat = await gitDiffStat(cwd)
  if (stat === null) return null
  // dynamic: log-redaction imports this module
  const { logSecrets, redactAll } = await import('./log-redaction')
  return redactAll(stat, await logSecrets())
}

async function gitDiffStat(cwd: string): Promise<string | null> {
  try {
    const proc = Bun.spawn(['git', '-C', cwd, 'diff', '--stat=10000', '--stat-graph-width=40', 'HEAD'], {
      stdout: 'pipe',
      stderr: 'ignore',
    })
    const [output, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ])
    if (exitCode !== 0) return workspaceDiffStatOf(cwd)
    const trimmed = output.trim()
    return trimmed === '' ? null : trimmed
  } catch {
    return null
  }
}

export { MIN_REDACTED_SECRET_LENGTH, createLogRedactor, suffixPrefixOverlap } from './redact-text'
export type { LogRedactor } from './redact-text'

export function redactSecrets(content: string, secret: string | null): string {
  const redactor = createLogRedactor(secret)
  return redactor.redact(content) + redactor.flush()
}

export type JobManagerOptions = {
  botStepEngine?: (runId: string, nodeId: string, engine: string) => boolean
  home?: string
  activityIntervalMs?: number
  now?: () => number
  onJobSlow?: (record: JobRecord) => void
  onJobSettled?: (record: JobRecord) => void
  onJobStopping?: (record: JobRecord) => void
  onJobStarted?: (record: JobRecord) => void
  onJobProgress?: (record: JobRecord) => void
  onPermissionRequest?: (record: JobRecord, request: { requestId: string; title: string; body: string }) => void
  onUserMessageRead?: (record: JobRecord, id: string) => void
  bootTime?: number
  signalProcess?: (pid: number, signal: NodeJS.Signals | 0) => void
  readProcFile?: ProcFileReader
  ownerRole?: OwnerRole
  ownerName?: (owner: string | undefined) => Promise<string | null>
  recentsKey?: (owner: string | undefined) => string
  groups?: GroupStore
  appsAvailable?: (actor: Actor | undefined) => Promise<AppsAvailable>
  liveContext?: (input: { chatId: string; home: string; since: number | null }) => Promise<string>
}

export type OwnerRole = (owner: string | undefined) => Promise<Role | { refused: string }>

const SERVER_CREDENTIAL_ENV = [...envNames('TOKEN'), ...envNames('URL'), ...envNames('CONFIG_DIR')]

function withoutServerCredentials(env: Record<string, string | undefined>, also: readonly string[] = []): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SERVER_CREDENTIAL_ENV.includes(name) && !also.includes(name)))
}

function withoutConflictingCredentials(env: Record<string, string | undefined>, spawn: EngineSpawn): Record<string, string | undefined> {
  if (spawn.accountSelected !== true) return env
  return Object.fromEntries(Object.entries(env).filter(([name]) => !CONFLICTING_CLAUDE_CREDENTIALS.includes(name)))
}

export function createJobManager(options: JobManagerOptions = {}): JobManager {
  const dir = configDir()
  const jsonlPath = join(dir, JOBS_FILE)
  const logsDir = join(dir, LOGS_DIR)
  let { jobs, lineCount } = loadJobs(jsonlPath)
  if (lineCount > jobs.size) lineCount = compactJobs(jsonlPath, jobs, lineCount)
  const persistedJobs = new Map(jobs)
  const creationOrder = new Map([...jobs.keys()].map((id, index) => [id, index]))
  const createdAs = (id: string): number => creationOrder.get(id) ?? -1
  let newestFirst: JobRecord[] | null = null
  const home = options.home
  const activityIntervalMs = options.activityIntervalMs ?? ACTIVITY_THROTTLE_MS
  const clock = options.now ?? Date.now
  let lastStart = 0
  const nextStart = (): number => (lastStart = Math.max(clock(), lastStart + 1))
  const bootTime = options.bootTime ?? Date.now() - uptime() * 1000
  const signalProcess = options.signalProcess ?? ((pid, signal) => { process.kill(pid, signal) })
  const readProcFile = options.readProcFile ?? readProcFileSync
  const ownerRole: OwnerRole = options.ownerRole ?? (async () => 'admin')
  const ownerName = options.ownerName ?? (async () => null)
  const recentsKeyOf = options.recentsKey ?? (() => 'admin')
  const groups = options.groups ?? createGroupStore(dir)
  let persistence = Promise.resolve()
  const processes = new Map<string, Bun.Subprocess>()
  const controls = new Map<string, Bun.FileSink>()
  const workspaceOwners = new Map([...jobs.values()].filter(job => job.status === 'running' && job.workflowRunId).map(job => [job.cwd, job.workflowRunId!]))
  const activities = new Map<string, string>()
  const tails = new Map<string, string>()
  const sessionScans = new Map<string, string>()
  const pendingActivityTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const subAgentCalls = new Map<string, Set<string>>()
  const notifiedPermissions = new Set<string>()
  const readMessages = new Map<string, Set<string>>()

  function notifyReadMessages(id: string, chunk: string): void {
    const record = jobs.get(id)
    if (record === undefined || options.onUserMessageRead === undefined) return
    for (const line of chunk.split('\n')) {
      if (!mentionsLogEvent(line, 'user_message')) continue
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (!isLogEvent(parsed.type, 'user_message') || typeof parsed.id !== 'string' || parsed.id === '') continue
      const seen = readMessages.get(id) ?? readMessages.set(id, new Set()).get(id)!
      if (seen.has(parsed.id)) continue
      seen.add(parsed.id)
      options.onUserMessageRead(record, parsed.id)
    }
  }

  function notifyPendingPermissions(id: string, chunk: string): void {
    const record = jobs.get(id)
    if (record === undefined || record.ephemeral === true || options.onPermissionRequest === undefined) return
    for (const line of chunk.split('\n')) {
      if (!mentionsLogEvent(line, 'permission_request')) continue
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (!isLogEvent(parsed.type, 'permission_request') || typeof parsed.requestId !== 'string' || parsed.requestId === '') continue
      if (withoutKnownSecrets(parsed.requestId) !== parsed.requestId) continue
      const key = `${id}:${parsed.requestId}`
      if (notifiedPermissions.has(key)) continue
      notifiedPermissions.add(key)
      const input = typeof parsed.input === 'object' && parsed.input !== null ? (parsed.input as Record<string, unknown>) : {}
      const body = typeof input.command === 'string' && input.command !== ''
        ? input.command
        : typeof input.file_path === 'string' && input.file_path !== ''
          ? input.file_path
          : typeof parsed.toolName === 'string'
            ? parsed.toolName
            : ''
      options.onPermissionRequest(record, { requestId: parsed.requestId, title: typeof parsed.title === 'string' && parsed.title !== '' ? withoutKnownSecrets(parsed.title) : 'Permission needed', body: withoutKnownSecrets(body) })
    }
  }

  function logPath(id: string): string {
    return join(logsDir, `${id}.log`)
  }

  const withoutKnownSecrets = (text: string): string => rememberedSecrets(dir).reduce((out, secret) => redactSecrets(out, secret), text)
  const learnSecrets = async (): Promise<void> => { await (await import('./log-redaction')).logSecrets().catch(() => []) }
  const engineTextRedactor = async (): Promise<(text: string) => string> => {
    const { logSecrets, redactAll } = await import('./log-redaction')
    const secrets = await logSecrets().catch(() => [])
    return text => redactAll(text, secrets)
  }

  function refreshActivity(id: string): void {
    const line = currentActivity(parseActivity(tails.get(id) ?? ''))
    if (line !== null) activities.set(id, line)
  }

  // The activity tail drops the head of a long log, but the session id is in the first line —
  // so it gets its own bounded head buffer, dropped as soon as an id is found.
  function scanSessionId(id: string, text: string): void {
    const pending = sessionScans.get(id)
    if (pending === undefined) return
    const combined = pending + text
    const found = parseSessionId(combined)
    if (found === null) {
      if (combined.length > SESSION_SCAN_MAX_CHARS) sessionScans.delete(id)
      else sessionScans.set(id, combined)
      return
    }
    sessionScans.delete(id)
    const record = jobs.get(id)
    if (record === undefined || record.sessionId === found || withoutKnownSecrets(found) !== found) return
    const capability = combined.split('\n').flatMap(line => { try { const value = JSON.parse(line); return value?.type === 'system' && typeof value.resumeSupported === 'boolean' ? [value.resumeSupported] : [] } catch { return [] } }).at(-1)
    void persist({ ...record, sessionId: found, ...(capability === undefined ? {} : { resumeSupported: capability }) }).catch(() => {})
  }

  function clearPendingActivityTimer(id: string): void {
    const pending = pendingActivityTimers.get(id)
    if (pending === undefined) return
    clearTimeout(pending)
    pendingActivityTimers.delete(id)
  }

  // A throttled chunk still holds the newest activity line — it just can't be shown yet — so a
  // single coalesced timer revisits it once the throttle window passes, even if no further chunk
  // ever arrives (a long tool call with no interim output would otherwise leave the ticker stale).
  function scheduleTrailingRefresh(id: string, throttle: ReturnType<typeof createActivityThrottle>): void {
    if (pendingActivityTimers.has(id)) return
    const timer = setTimeout(() => {
      pendingActivityTimers.delete(id)
      refreshActivity(id)
    }, throttle.remainingMs())
    pendingActivityTimers.set(id, timer)
  }

  function collectActivity(id: string, throttle: ReturnType<typeof createActivityThrottle>) {
    let pending = ''
    let turns = 0
    return (text: string): void => {
      pending += text
      const end = pending.lastIndexOf('\n')
      if (end >= 0) {
        const progress = parseJobProgress(pending.slice(0, end))
        notifyPendingPermissions(id, pending.slice(0, end))
        notifyReadMessages(id, pending.slice(0, end))
        pending = pending.slice(end + 1)
        turns += progress.turns
        const calls = subAgentCalls.get(id) ?? subAgentCalls.set(id, new Set()).get(id)!
        for (const callId of progress.subAgentIds) calls.add(callId)
        const record = jobs.get(id)
        if (record !== undefined) {
          const nextTurns = Math.max(record.turns, turns)
          const lastTool = progress.lastTool === null ? record.lastTool : withoutKnownSecrets(progress.lastTool)
          const subAgents = Math.max(record.subAgents ?? 0, calls.size)
          const subAgentsChanged = subAgents !== (record.subAgents ?? 0)
          if (nextTurns !== record.turns || lastTool !== record.lastTool || subAgentsChanged) {
            const next = { ...record, turns: nextTurns, lastTool, ...(subAgents > 0 ? { subAgents } : {}) }
            void persist(next).catch(() => {})
            if (subAgentsChanged) options.onJobProgress?.(next)
          }
        }
      }
      scanSessionId(id, text)
      const combined = (tails.get(id) ?? '') + text
      tails.set(id, combined.slice(Math.max(0, combined.length - ACTIVITY_TAIL_CHARS)))
      if (throttle.ready()) {
        refreshActivity(id)
        return
      }
      scheduleTrailingRefresh(id, throttle)
    }
  }

  function remember(record: JobRecord): void {
    if (!creationOrder.has(record.id)) creationOrder.set(record.id, creationOrder.size)
    jobs.set(record.id, record)
    newestFirst = null
  }

  async function persist(record: JobRecord): Promise<void> {
    remember(record)
    const write = persistence.then(async () => {
      await appendJsonl(jsonlPath, record)
      persistedJobs.set(record.id, record)
      lineCount++
      if (lineCount > 5000) lineCount = compactJobs(jsonlPath, persistedJobs, lineCount)
    })
    persistence = write.catch(() => {})
    await write
  }

  async function checkSlowJob(id: string): Promise<void> {
    const record = jobs.get(id)
    if (record === undefined || record.status !== 'running' || record.slowAt !== null) return
    const now = clock()
    if (record.turns <= 80 && now - record.startedAt <= 15 * 60_000) return
    const slow = { ...record, slowAt: now }
    await persist(slow)
    if (slow.ephemeral !== true) options.onJobSlow?.(slow)
  }

  function closeControl(id: string): void {
    const sink = controls.get(id)
    if (sink === undefined) return
    controls.delete(id)
    try {
      sink.end()
    } catch {
      // bridge already closed its stdin
    }
  }

  function sendControl(id: string, line: object): boolean {
    const sink = controls.get(id)
    const proc = processes.get(id)
    if (sink === undefined || proc === undefined || proc.exitCode !== null) return false
    try {
      sink.write(`${JSON.stringify(line)}\n`)
      sink.flush()
      return true
    } catch {
      return false
    }
  }

  async function logChildren(id: string): Promise<LoggedChild[]> {
    const log = await readLogFile(logPath(id))
    const children: LoggedChild[] = []
    for (const line of log.split('\n')) {
      if (!mentionsLogEvent(line, 'child')) continue
      try {
        const parsed = JSON.parse(line) as { type?: string; pid?: unknown; bootId?: unknown; procStart?: unknown }
        const identity = savedIdentity(parsed)
        if (isLogEvent(parsed.type, 'child') && typeof parsed.pid === 'number' && parsed.pid > 0 && identity !== null) {
          children.push({ pid: parsed.pid, identity })
        }
      } catch {
        // a torn line mid-write is skipped
      }
    }
    return children
  }

  function signalChildren(children: readonly LoggedChild[], signal: 'SIGTERM' | 'SIGKILL'): void {
    for (const child of children) {
      if (processPresence(child.pid, child.identity, readProcFile) !== 'alive') continue
      try {
        process.kill(child.pid, signal)
      } catch {
        // already gone
      }
    }
  }

  async function stopChildren(id: string): Promise<void> {
    const children = await logChildren(id)
    if (children.length === 0) return
    signalChildren(children, 'SIGTERM')
    setTimeout(() => signalChildren(children, 'SIGKILL'), KILL_ESCALATION_MS)
  }

  // The escalation must not depend on the bridge surviving: the CLI child is killed from the log too.
  function killOrphanChildren(id: string): void {
    void stopChildren(id).catch(() => {})
  }

  async function mergeChatAllowRules(record: JobRecord, log: string): Promise<void> {
    const rootId = record.threadRoot === '' ? record.id : record.threadRoot
    if (!jobs.has(rootId)) return
    const found: string[] = []
    for (const line of log.split('\n')) {
      if (!mentionsLogEvent(line, 'permission_resolved')) continue
      try {
        const parsed = JSON.parse(line) as { type?: string; decision?: unknown; rules?: unknown }
        if (isLogEvent(parsed.type, 'permission_resolved') && parsed.decision === 'allow_always' && Array.isArray(parsed.rules)) {
          for (const rule of parsed.rules) if (typeof rule === 'string' && rule !== '') found.push(rule)
        }
      } catch {
        // a torn line mid-write is skipped
      }
    }
    const root = jobs.get(rootId)
    if (found.length === 0 || root === undefined) return
    // dynamic: log-redaction imports this module
    const secrets = (await (await import('./log-redaction')).logSecrets()).filter((secret): secret is string => secret !== null && secret.length >= MIN_REDACTED_SECRET_LENGTH)
    const kept = found.filter(rule => !secrets.some(secret => rule.includes(secret)))
    const merged = [...new Set([...(root.allowRules ?? []), ...kept])].slice(0, 200)
    if (merged.length === (root.allowRules ?? []).length) return
    await persist({ ...root, allowRules: merged })
  }

  // Children write straight to the log file (no pipes), so they survive a server restart;
  // activity comes from tailing that file instead of pumping stdio.
  function startLogTail(id: string, collect: (text: string) => void, startOffset = 0): () => Promise<void> {
    const path = logPath(id)
    let offset = startOffset
    let active: Promise<void> | null = null
    const read = async (): Promise<void> => {
      try {
        const chunk = await readLogSince(path, offset)
        if (chunk.content !== '') {
          offset = chunk.offset
          collect(chunk.content)
        }
        await checkSlowJob(id)
      } catch {
        // log file may not exist yet; the next tick retries
      }
    }
    const tick = (): Promise<void> => {
      if (active !== null) return active
      active = read().finally(() => { active = null })
      return active
    }
    const timer = setInterval(() => void tick(), LOG_TAIL_POLL_MS)
    return async () => {
      clearInterval(timer)
      await active
      await tick()
      collect('\n')
    }
  }

  async function settleJob(id: string, record: JobRecord, exitCode: number | null, status: JobStatus, orphan?: { log: string; progress: Partial<JobRecord> }): Promise<void> {
    const current = jobs.get(id) ?? record
    if (current.status !== 'running') return
    processes.delete(id)
    closeControl(id)
    sessionScans.delete(id)
    subAgentCalls.delete(id)
    readMessages.delete(id)
    clearPendingActivityTimer(id)
    tails.delete(id)
    const diffStat = status === 'done' ? await captureDiffStat(current.cwd) : null
    const chatLog = current.purpose === 'chat' ? orphan?.log ?? await readLogFile(logPath(id)) : undefined
    const limit = status === 'failed' && chatLog !== undefined && current.engine === 'claude' ? claudeLimit(chatLog) : { limited: false as const }
    const before = jobs.get(id) ?? current
    const settled = { ...before, ...orphan?.progress, status, endedAt: Date.now(), exitCode, diffStat, ...(limit.limited ? { limit: limit.resetsAt === undefined ? {} : { resetsAt: limit.resetsAt } } : {}) }
    let saved = false
    try {
      await persist(settled)
      saved = true
      if (chatLog !== undefined) await mergeChatAllowRules(settled, chatLog).catch(() => {})
    } finally {
      if (saved || orphan === undefined) {
        killOrphanChildren(id)
        options.onJobSettled?.(settled)
      } else {
        remember(before)
      }
    }
  }

  async function finalizeJob(id: string, proc: Bun.Subprocess, record: JobRecord): Promise<void> {
    const throttle = createActivityThrottle(activityIntervalMs, clock)
    const stopTail = startLogTail(id, collectActivity(id, throttle))
    try {
      const exitCode = await proc.exited
      await stopTail()
      refreshActivity(id)
      const reported = reportedJobOutcome((await readLogTail(logPath(id), SESSION_SCAN_MAX_CHARS)).content)
      await settleJob(id, record, exitCode, exitCode === 0 && reported !== 'failed' ? 'done' : 'failed')
    } catch {
      await stopTail().catch(() => {})
      await settleJob(id, record, null, 'failed')
    }
  }

  function jobProcess(record: JobRecord): ProcessPresence {
    const identity = savedIdentity(record)
    if (identity !== null) return processPresence(record.pid, identity, readProcFile)
    if (record.startedAt < bootTime - BOOT_SLACK_MS) return 'gone'
    try {
      signalProcess(record.pid, 0)
      return 'alive'
    } catch (error) {
      // Our jobs run as our own user, so EPERM means the pid was reused by someone else's process.
      return LEGACY_GONE_CODES.has((error as NodeJS.ErrnoException).code ?? '') ? 'gone' : 'unknown'
    }
  }

  function signalOwnJob(record: JobRecord, signal: NodeJS.Signals): ProcessPresence {
    const presence = jobProcess(record)
    if (presence === 'alive') signalProcess(record.pid, signal)
    return presence
  }

  // ponytail: an orphan's exit code is unknowable — a result marker in the log is the best done-signal.
  async function settleAdopted(record: JobRecord): Promise<void> {
    const log = await readLogFile(logPath(record.id)).catch(() => '')
    await learnSecrets()
    const progress = parseJobProgress(log)
    const current = jobs.get(record.id) ?? record
    const subAgents = Math.max(current.subAgents ?? 0, new Set(progress.subAgentIds).size)
    const done = reportedJobOutcome(log) === 'done'
    await settleJob(record.id, record, null, done ? 'done' : 'failed', { log, progress: { turns: Math.max(current.turns, progress.turns), lastTool: progress.lastTool === null ? current.lastTool : withoutKnownSecrets(progress.lastTool), ...(subAgents > 0 ? { subAgents } : {}) } })
  }

  const orphanSettles = new Map<string, Promise<void>>()
  function settleOrphan(record: JobRecord): Promise<void> {
    const pending = orphanSettles.get(record.id)
    if (pending !== undefined) return pending
    const settle = settleAdopted(jobs.get(record.id) ?? record)
    orphanSettles.set(record.id, settle)
    settle.catch(() => orphanSettles.delete(record.id))
    return settle
  }

  function adoptOrphan(record: JobRecord): void {
    if (jobProcess(record) === 'gone') {
      void settleOrphan(record).catch(() => {})
      return
    }
    const throttle = createActivityThrottle(activityIntervalMs, clock)
    const stopTail = learnSecrets().then(() => startLogTail(record.id, collectActivity(record.id, throttle)))
    const watcher = setInterval(() => {
      if (jobProcess(record) !== 'gone') return
      clearInterval(watcher)
      void stopTail.then(stop => stop())
        .catch(() => {})
        .then(() => settleOrphan(record))
        .catch(() => {})
    }, ADOPT_POLL_MS)
  }

  for (const record of jobs.values()) {
    if (record.status === 'running') adoptOrphan(record)
  }

  function stepAttempts(chatId: string, label: string): number {
    return [...jobs.values()].filter(job => job.chatId === chatId && job.label === label && !job.reviewOf && !job.workflowRunId && job.threadRoot === job.id).length
  }

  function askChatOf(params: CreateJobParams): string | undefined {
    return params.askChat ?? jobs.get(params.threadRoot ?? '')?.askChat
  }

  type GroupScope = { group: Group; speaking: boolean; asker: string | null }

  async function groupScope(input: CreateJobParams, root: JobRecord | undefined): Promise<GroupScope | { error: string } | null> {
    const groupId = root?.group ?? input.group
    if (groupId !== undefined) {
      const group = await groups.get(groupId)
      if (group === null) return { error: GROUP_REMOVED }
      if (input.speaker === undefined || !group.bots.includes(input.speaker)) return { error: NOT_IN_GROUP }
      return { group, speaking: true, asker: input.said?.by ?? root?.groupAsk?.by ?? input.groupAsk?.by ?? null }
    }
    const askRoot = jobs.get(askChatOf(input) ?? '')
    if (askRoot?.group === undefined) return null
    const group = await groups.get(askRoot.group)
    if (group === null) return { error: GROUP_REMOVED }
    const asking = input.askTurn === undefined ? undefined : jobs.get(input.askTurn)
    return { group, speaking: false, asker: asking === undefined ? null : groupAsker(asking, askRoot, getJob) }
  }

  async function chatAsk(params: CreateJobParams, id: string, turn: BotTurn | null, role: Role | null): Promise<BridgeAsk | undefined> {
    if (params.purpose !== 'chat' || role === null) return undefined
    const root = params.threadRoot === undefined ? undefined : jobs.get(params.threadRoot)
    if (hiddenThread({ ephemeral: params.ephemeral === true || root?.ephemeral === true ? true : undefined, askChat: askChatOf(params) })) return undefined
    const bots = turn === null ? [] : await askableBots(dir, turn.bot, role)
    const tasks = params.task === undefined && params.group === undefined && root?.group === undefined && BRIDGE_ENGINES.some(engine => engine === params.engine)
    return bots.length === 0 && !tasks ? undefined : { url: `http://127.0.0.1:${listenTarget().port}`, token: turnToken(id, await readApiToken()), bots, ...(tasks ? { tasks: true as const } : {}) }
  }

  function strictChat(params: CreateJobParams, turn: BotTurn | null): boolean {
    if (params.purpose !== 'chat') return false
    const root = params.threadRoot === undefined ? undefined : jobs.get(params.threadRoot)
    return (turn?.grant.tools.length ?? 0) > 0 || params.group !== undefined || root?.group !== undefined
  }

  async function markStrict(chatIds: Array<string | undefined>): Promise<void> {
    for (const chatId of chatIds) {
      const chat = chatId === undefined ? undefined : jobs.get(chatId)
      const root = chat === undefined ? undefined : jobs.get(threadRootOf(chat)) ?? chat
      if (root !== undefined && root.strictPreview !== true) await persist({ ...root, strictPreview: true })
    }
  }

  async function chatApps(params: CreateJobParams, id: string, turn: BotTurn | null): Promise<{ apps?: BridgeApps }> {
    if (params.purpose !== 'chat' || turn === null || turn.grant.tools.length === 0) return {}
    const root = params.threadRoot === undefined ? undefined : jobs.get(params.threadRoot)
    const tools = turn.grant.tools.map(({ short, title, description, inputSchema, kind, decision }) => ({ short, title, description, inputSchema, write: kind === 'write', decision }))
    const apiToken = await readApiToken()
    return { apps: { url: `http://127.0.0.1:${listenTarget().port}`, token: turnToken(id, apiToken), key: appsKey(id, apiToken), test: params.ephemeral === true || root?.ephemeral === true, tools } }
  }

  function chatCoreRules(params: CreateJobParams, id: string, chatHomePath: string, turn: BotTurn | null, askable: BridgeAsk['bots'], person: ChatPerson | null, speaking: boolean, edit: boolean, project: string | null, live: string): string {
    if (turn !== null && speaking) return groupRules(turn, turn.guard?.tools ?? turn.tools, askable)
    if (turn !== null && askChatOf(params) !== undefined) return askRules(turn, params.askerName ?? '')
    return botRules(chatRules({ chatId: params.threadRoot ?? id, home: chatHomePath, project, repos: turn?.projects.flatMap(project => project.repos) ?? [], edit, memory: params.memory ?? '', engine: params.engine, model: typeof params.model === 'string' && params.model !== '' ? params.model : null, askable, live }), turn, askable, person)
  }

  async function liveFor(params: CreateJobParams, id: string, chatHomePath: string, turn: BotTurn | null, role: Role | null, speaking: boolean): Promise<string> {
    if (params.purpose !== 'chat' || turn === null || options.liveContext === undefined) return ''
    const root = params.threadRoot === undefined ? undefined : jobs.get(params.threadRoot)
    const eligible = cardEligible({
      chat: true, ephemeral: params.ephemeral === true || root?.ephemeral === true, askThread: askChatOf(params) !== undefined, group: speaking || params.group !== undefined || root?.group !== undefined,
      deleted: root?.deletedAt !== undefined, ownerAdmin: role === 'admin', draft: params.draftBot !== undefined, fullAccess: unguarded(turn.guard),
    })
    if (!eligible) return ''
    const chatId = params.threadRoot ?? id
    const earlier = [...jobs.values()].filter(job => job.threadRoot === chatId && job.id !== id).map(job => job.startedAt)
    return options.liveContext({ chatId, home: chatHomePath, since: earlier.length === 0 ? null : Math.max(...earlier) })
  }

  const savedAllowRules = (root: JobRecord | undefined): string[] => (root?.allowRules ?? []).filter(rule => withoutKnownSecrets(rule) === rule)

  function chatSpawnContext(params: CreateJobParams, id: string, chatHomePath: string, turn: BotTurn | null, ask: BridgeAsk | undefined, role: Role | null, person: ChatPerson | null, speaking: boolean, live = ''): Partial<EngineResolverParams> {
    if (params.purpose !== 'chat') return {}
    const root = params.threadRoot === undefined ? undefined : jobs.get(params.threadRoot)
    const edit = params.edit ?? root?.edit ?? false
    const project = params.project ?? root?.project ?? null
    const allowRules = savedAllowRules(root)
    return {
      purpose: 'chat',
      edit,
      coreRules: chatCoreRules(params, id, chatHomePath, turn, ask?.bots ?? [], person, speaking, edit, project, live),
      ...(turn?.guard ? { toolGuard: turn.guard } : {}),
      ...(turn === null ? {} : { botName: turn.bot.name }),
      ...(turn?.claudeAccount === undefined ? {} : { claudeAccount: turn.claudeAccount }),
      ...(ask === undefined ? {} : { ask }),
      ...(askChatOf(params) === undefined && !speaking ? {} : { neverAlways: true }),
      ...(role === null || role === 'admin' ? {} : { settingSources: [] }),
      ...(params.permissionMode === undefined ? {} : { permissionMode: params.permissionMode }),
      ...(params.forkSession === undefined ? {} : { forkSession: params.forkSession }),
      ...(params.resumeSessionAt === undefined ? {} : { resumeSessionAt: params.resumeSessionAt }),
      ...(!speaking && (!turn?.guard || turn.guard.webOnly) && allowRules.length > 0 ? { allowedTools: allowRules } : {}),
    }
  }

  async function chatSpawnEnv(params: CreateJobParams, id: string, turn: BotTurn | null, speaking: boolean): Promise<Record<string, string>> {
    if (params.purpose !== 'chat') return {}
    if (askChatOf(params) !== undefined) return exportEnv({ URL: `http://127.0.0.1:${listenTarget().port}`, TOKEN: turnToken(id, await readApiToken()) })
    if (speaking || (turn?.guard && !turn.guard.webOnly)) return exportEnv({ CHAT_ID: params.threadRoot ?? id })
    return exportEnv({
      URL: `http://127.0.0.1:${listenTarget().port}`,
      TOKEN: turnToken(id, await readApiToken()),
      CHAT_ID: params.threadRoot ?? id,
      CONFIG_DIR: dir,
    })
  }

  function chatRecordFields(params: CreateJobParams, edit: boolean | undefined, web: boolean, role: Role | null): Partial<JobRecord> {
    const isChat = params.purpose === 'chat'
    return {
      ...(isChat && params.owner !== undefined ? { owner: params.owner } : {}),
      ...(isChat && role !== null ? { chatRole: role } : {}),
      ...(isChat && askChatOf(params) !== undefined ? { askChat: askChatOf(params) } : {}),
      ...(isChat && params.askTurn !== undefined ? { askTurn: params.askTurn } : {}),
      ...(isChat && params.askDeadline !== undefined ? { askDeadline: params.askDeadline } : {}),
      ...(isChat && params.threadRoot === undefined && params.askedBy !== undefined ? { askedBy: params.askedBy } : {}),
      ...(params.chatId ? { chatId: params.chatId } : {}),
      ...(params.chatId && !params.workflowRunId ? { reportedAt: null } : {}),
      ...(params.chatTurn ? { chatTurn: params.chatTurn } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
      ...(isChat ? { edit: edit ?? false, web, source: params.source ?? 'user' } : {}),
      ...(isChat && params.cutOff !== undefined ? { cutOff: params.cutOff } : {}),
      ...(isChat && params.task !== undefined ? { task: params.task } : {}),
      ...(isChat && params.threadRoot === undefined ? { project: params.project ?? null, titleLocked: false, bot: params.bot ?? SHIKIDAN_BOT_ID } : {}),
      ...(isChat && params.speaker !== undefined ? { speaker: params.speaker } : {}),
      ...(isChat && params.said !== undefined ? { said: params.said } : {}),
      ...(isChat && params.actor !== undefined ? { actor: params.actor } : {}),
      ...(isChat && params.skipped !== undefined && params.skipped.length > 0 ? { skipped: params.skipped } : {}),
      ...(isChat && params.threadRoot === undefined && params.group !== undefined ? { group: params.group, queueBots: params.queueBots ?? [], ...(params.groupAsk === undefined ? {} : { groupAsk: params.groupAsk }) } : {}),
      ...(params.ephemeral || jobs.get(params.threadRoot ?? params.chatId ?? '')?.ephemeral ? { ephemeral: true as const } : {}),
    }
  }

  async function accountKept(engine: string): Promise<boolean> {
    const account = engineAccount(engine)
    return account === null || (await createClaudeAccounts(dir).list()).some(entry => entry.name === account)
  }

  async function pickEngine(input: CreateJobParams, turn: BotTurn, role: Role): Promise<{ engine: string } | { status: 409; error: string }> {
    const parent = input.prevTurnId == null ? undefined : jobs.get(input.prevTurnId)
    if (input.ai === undefined && turn.builtIn && role === 'admin') return { engine: parent?.ranOn !== undefined && await accountKept(parent.ranOn) ? parent.ranOn : input.engine }
    const allowed = chatEngines(turn.bot, role, turn.builtIn ? await signedInEngines() : [])
    if (input.ai === undefined && allowed.length === 0) return { engine: turn.bot.engine }
    return turnEngine({ allowed, limited: limitedAis(jobs.values(), Date.now()), ...(input.ai === undefined ? {} : { asked: input.ai }), ...(parent === undefined ? {} : { parent: ranOnOf(parent) }) })
  }

  async function chatAis(rootId: string): Promise<string[]> {
    const root = jobs.get(rootId)
    if (root === undefined || root.purpose !== 'chat') return []
    const role = await ownerRole(root.owner)
    if (typeof role === 'object') return []
    const turn = await resolveBotTurn(dir, root.bot ?? SHIKIDAN_BOT_ID, root.cwd, undefined, role)
    return turn === null ? [] : chatEngines(turn.bot, role, turn.builtIn ? await signedInEngines() : [])
  }

  async function carryOver(input: CreateJobParams, engine: string, botName: string): Promise<Partial<CreateJobParams>> {
    if (input.threadRoot === undefined || input.prevTurnId == null) return {}
    const root = input.threadRoot
    const path = buildTurnTree(root, [...jobs.values()]).pathToLeaf(input.prevTurnId)
    const ownFamily = (turn: JobRecord) => familyOf(ranOnOf(turn)) === familyOf(engine)
    const cutOff = path.find(turn => turn.id === input.cutOff)
    const resumesCutOff = cutOff !== undefined && ownFamily(cutOff)
    const handover = async (turns: JobRecord[]) => {
      const told = turns.length === 0 ? [] : [await handoverPrompt(turns, turnId => readLogFile(logPath(turnId)), { botName, ...(cutOff === undefined || resumesCutOff ? {} : { cutOff }) })]
      const parts = resumesCutOff ? [...told, CUT_OFF_NOTE] : told
      return parts.length === 0 ? {} : { handover: parts.join('\n\n') }
    }
    if (path.every(ownFamily)) return handover([])
    const { sessionId, missed } = sessionFor(path, engine)
    if (sessionId !== null && sessionId === input.resumeSessionId) return handover(missed)
    const onPath = new Set(path.map(turn => turn.id))
    const editing = input.versionOf !== undefined || input.branchFrom !== undefined
    const continuedElsewhere = [...jobs.values()].some(job => threadRootOf(job) === root && job.sessionId === sessionId && !onPath.has(job.id))
    const fresh = { resumeSessionId: undefined, forkSession: undefined, resumeSessionAt: undefined }
    if (sessionId !== null && !editing && !continuedElsewhere) return { ...fresh, resumeSessionId: sessionId, ...await handover(missed) }
    return { ...fresh, ...await handover(path) }
  }

  async function createJob(asked: CreateJobParams, resolver: EngineResolver): Promise<CreateJobResult> {
    const account = engineAccount(asked.engine)
    const botStep = account !== null && asked.workflowRunId !== undefined && asked.workflowNodeId !== undefined && options.botStepEngine?.(asked.workflowRunId, asked.workflowNodeId, asked.engine) === true
    if (account !== null && asked.purpose !== 'chat' && !botStep) return { ok: false, status: 400, error: `Claude accounts are for bots. Pick claude:${account} as a bot’s AI and chat with that bot.` }
    const input = { ...asked, engine: baseEngine(asked.engine) }
    const cwdCheck = await validateWorkspaceCwd(input.cwd, home, { requireGit: input.purpose !== 'chat' })
    if (!cwdCheck.ok) return { ok: false, status: 400, error: input.purpose === 'chat' ? plainFolderError(cwdCheck.error) : cwdCheck.error }
    let params = input
    let turn: BotTurn | null = null
    let role: Role | null = null
    let person: ChatPerson | null = null
    let speaking = false
    let launchPermissionMode: CreateJobParams['permissionMode']
    let ranOn: string | undefined = botStep ? asked.engine : undefined
    if (input.purpose === 'chat') {
      const root = input.threadRoot === undefined ? undefined : jobs.get(input.threadRoot)
      if (input.threadRoot !== undefined && root === undefined) return { ok: false, status: 409, error: BOT_UNAVAILABLE }
      const ephemeralTurn = input.ephemeral === true || root?.ephemeral === true
      if (input.draftBot !== undefined && !ephemeralTurn) return { ok: false, status: 400, error: 'draft bots only run in test chats' }
      const chatOwner = root?.owner ?? input.owner
      const scope = await groupScope(input, root)
      if (scope !== null && 'error' in scope) return { ok: false, status: 409, error: scope.error }
      const ownerAnswer = await ownerRole(scope === null ? chatOwner : scope.asker ?? undefined)
      if (typeof ownerAnswer === 'object') return { ok: false, status: 409, error: ownerAnswer.refused }
      speaking = scope?.speaking === true
      role = scope !== null ? scope.group.role : ephemeralTurn && ownerAnswer === 'admin' ? input.testRole ?? 'admin' : ownerAnswer
      const botId = speaking ? input.speaker! : root === undefined ? input.bot ?? SHIKIDAN_BOT_ID : root.bot ?? SHIKIDAN_BOT_ID
      const drops = scope === null ? join(dir, 'drops', recentsKey(chatOwner ?? null, firstAdminNow())) : undefined
      const mode = modeNow()
      if (input.admittedTeamOn !== undefined && input.admittedTeamOn !== mode.on) return { ok: false, status: 409, error: TEAM_MODE_CHANGED }
      const sender = scope?.speaking === true ? input.sender ?? input.said?.by : chatOwner
      const actor = input.admittedTeamOn !== undefined ? input.actor : input.actor ?? (scope?.speaking === true && sender == null && mode.on ? undefined : actorAtCreation(sender, mode))
      const appsFor = options.appsAvailable
      const apps = appsFor === undefined ? undefined : { available: () => appsFor(actor), askTurn: askChatOf(input) !== undefined, groupChat: scope !== null }
      turn = await resolveBotTurn(dir, botId, cwdCheck.path, scope === null ? input.draftBot : undefined, role, apps, drops)
      if (turn === null) return { ok: false, status: 409, error: BOT_UNAVAILABLE }
      if (scope === null) {
        const picked = await pickEngine(input, turn, role)
        if ('error' in picked) return { ok: false, status: picked.status, error: picked.error }
        ranOn = picked.engine
        if (ranOn !== turn.bot.engine) turn = await resolveBotTurn(dir, botId, cwdCheck.path, input.draftBot, role, apps, drops, ranOn)
        if (turn === null) return { ok: false, status: 409, error: BOT_UNAVAILABLE }
      }
      const name = await ownerName(chatOwner)
      person = name === null ? null : { name, role }
      const guarded = turn.guard !== null && !turn.guard.webOnly
      const asking = (root?.askChat ?? input.askChat) !== undefined
      const runsOn = turn.builtIn && scope !== null ? input.engine : turn.overrides.engine
      const neverAsk = !guarded && role === 'admin' && ownerAnswer === 'admin'
        && BRIDGE_ENGINES.some(engine => engine === runsOn)
        && (await readConfig()).chatCommandPrompts === 'never-ask'
        && (scope === null || chatOwner === scope.asker || await ownerRole(chatOwner) === 'admin')
      if (!turn.builtIn || guarded || asking) {
        const { permissionMode: _mode, model: _model, ...rest } = input
        params = { ...rest, ...turn.overrides, ...(guarded ? { permissionMode: 'ask' as const } : {}) }
      }
      if (neverAsk) {
        const explicit = input.askedMode ?? input.permissionMode
        const chosen = explicit === 'settings' || explicit === 'bypass' ? undefined : explicit
        const { permissionMode: _mode, ...rest } = params
        params = { ...rest, ...(chosen === undefined ? {} : { permissionMode: chosen }) }
        launchPermissionMode = chosen ?? 'bypass'
      }
      params = { ...params, ...(chatOwner === undefined ? {} : { owner: chatOwner }), ...(actor === undefined ? {} : { actor }) }
      if (ranOn !== undefined) params = { ...params, engine: turn.overrides.engine, ...await carryOver(input, ranOn, turn.bot.name) }
    }
    const scrub = await engineTextRedactor()
    params = { ...params, label: scrub(params.label) }
    if (params.chatId && !params.reviewOf && !params.workflowRunId && params.threadRoot === undefined && stepAttempts(params.chatId, params.label) >= CHAT_STEP_ATTEMPTS) {
      return { ok: false, status: 409, error: 'retry cap reached for this step' }
    }
    const owner = params.purpose === 'chat' ? undefined : workspaceOwners.get(cwdCheck.path)
    if (owner && owner !== params.workflowRunId) return { ok: false, status: 409, error: 'Workspace is reserved by a running workflow' }

    ensureDirsSync(dir, logsDir)
    const id = crypto.randomUUID()
    const live = await liveFor(params, id, cwdCheck.path, turn, role, speaking).catch((error: unknown) => { console.error(`live context failed: ${error instanceof Error ? error.message : String(error)}`); return '' })
    params = { ...params, prompt: scrub(params.prompt), ...(params.coreRules === undefined ? {} : { coreRules: scrub(params.coreRules) }), ...(params.handover === undefined ? {} : { handover: scrub(params.handover) }) }
    const spawnContext = chatSpawnContext(params, id, cwdCheck.path, turn, await chatAsk(params, id, turn, role), role, person, speaking, live)
    const chatContext = { ...spawnContext, ...(spawnContext.coreRules === undefined ? {} : { coreRules: scrub(spawnContext.coreRules) }), ...await chatApps(params, id, turn) }
    let spawnSpec: EngineSpawn
    try {
      const claudeAccount = chatContext.claudeAccount ?? (botStep ? account : null) ?? undefined
      const active = params.engine === 'claude' && claudeAccount === undefined ? await createClaudeAccounts(dir).active() : null
      spawnSpec = await resolver({
        engine: params.engine,
        ...(toolOnlyPurpose(params.purpose) || params.toolless ? { readOnly: true } : {}),
        prompt: params.handover === undefined ? params.prompt : `${params.handover}\n\n${params.prompt}`,
        connection: params.connection,
        coreRules: params.coreRules,
        mcpServers: params.mcpServers,
        ...(params.disallowedTools === undefined ? {} : { disallowedTools: params.disallowedTools }),
        ...(params.resumeSessionId === undefined ? {} : { resumeSessionId: params.resumeSessionId }),
        ...(params.workflowRunId ? { step: true } : {}),
        ...(typeof params.model === 'string' && params.model !== '' ? { model: params.model } : {}),
        ...(params.images === undefined ? {} : { images: params.images }),
        ...chatContext,
        ...(claudeAccount === undefined ? {} : { claudeAccount }),
        ...(launchPermissionMode === undefined ? {} : { permissionMode: launchPermissionMode }),
        ...(active === null ? {} : { activeClaudeAccount: active }),
      })
    } catch (error) {
      if (error instanceof ActiveAccountMissingError) return { ok: false, status: 409, error: error.message, code: 'active-account-missing' }
      return { ok: false, status: 400, error: `engine resolver failed: ${error instanceof Error ? error.message : String(error)}` }
    }

    let workspace: Pick<JobRecord, 'worktree' | 'baseRepo' | 'baseBranch'> = { worktree: null, baseRepo: params.baseRepo ?? null, baseBranch: null }
    if (params.worktree) {
      try {
        workspace = await prepareWorktree(cwdCheck.path, params.label)
      } catch (error) {
        return { ok: false, status: 400, error: String(error instanceof Error ? error.message : error) }
      }
    }
    const cwd = workspace.worktree ?? cwdCheck.path
    const activeOwner = params.purpose === 'chat' ? undefined : workspaceOwners.get(cwdCheck.path) ?? workspaceOwners.get(cwd)
    if (activeOwner && activeOwner !== params.workflowRunId) return { ok: false, status: 409, error: 'Workspace is reserved by a running workflow' }
    const path = logPath(id)
    const chatEnv = await chatSpawnEnv(params, id, turn, speaking)

    let proc: Bun.Subprocess
    try {
      const logFd = openSync(path, 'a', FILE_MODE)
      try {
        proc = Bun.spawn([spawnSpec.cmd, ...spawnSpec.args], {
          cwd,
          env: { ...withoutConflictingCredentials(askChatOf(params) !== undefined ? withoutServerCredentials({ ...process.env, ...spawnSpec.env }, envNames('CHAT_ID')) : turn?.guard || speaking ? withoutServerCredentials({ ...process.env, ...spawnSpec.env }) : { ...process.env, ...spawnSpec.env }, spawnSpec), ...exportEnv({ JOB_ID: id }), ...chatEnv },
          stdin: spawnSpec.control === true || spawnSpec.stdin !== undefined ? 'pipe' : 'ignore',
          stdout: logFd,
          stderr: logFd,
        })
        if (proc.stdin && typeof proc.stdin !== 'number') {
          if (spawnSpec.control === true) {
            const sink = proc.stdin
            try {
              sink.write(`${spawnSpec.stdin ?? ''}\n`)
              sink.flush()
              controls.set(id, sink)
            } catch {
              // the bridge closed its stdin before the launch line landed
            }
          } else if (spawnSpec.stdin !== undefined) {
            proc.stdin.write(spawnSpec.stdin)
            proc.stdin.end()
          }
        }
      } finally {
        closeSync(logFd)
      }
    } catch {
      return { ok: false, status: 500, error: 'failed to spawn engine process' }
    }
    processes.set(id, proc)

    const record: JobRecord = {
      id,
      engine: params.engine,
      cwd,
      ...workspace,
      label: params.label,
      prompt: params.prompt,
      pid: proc.pid,
      ...readProcessIdentity(proc.pid, readProcFile),
      status: 'running',
      startedAt: nextStart(),
      turns: 0,
      slowAt: null,
      lastTool: null,
      endedAt: null,
      exitCode: null,
      diffStat: null,
      reviewedAt: null,
      sessionId: null,
      parentJobId: params.parentJobId ?? null,
      threadRoot: params.threadRoot ?? id,
      terminalId: typeof params.terminalId === 'string' && params.terminalId !== '' ? params.terminalId : null,
      reviewOf: typeof params.reviewOf === 'string' && params.reviewOf !== '' ? params.reviewOf : null,
      model: typeof params.model === 'string' && params.model !== '' ? params.model : null,
      ...(params.purpose ? { purpose: params.purpose } : {}),
      ...(params.images === undefined ? {} : { images: params.images }),
      ...(params.permissionMode === undefined ? {} : { permissionMode: params.permissionMode }),
      ...(params.prevTurnId === undefined ? {} : { prevTurnId: params.prevTurnId }),
      ...(params.versionOf === undefined ? {} : { versionOf: params.versionOf }),
      ...(params.branchFrom === undefined ? {} : { branchFrom: params.branchFrom }),
      ...(ranOn === undefined ? {} : { ranOn }),
      ...chatRecordFields(params, chatContext.edit, turn?.web === true, role),
      ...(turn === null || turn.grant.tools.length === 0 ? {} : { appGrant: turn.grant.tools.map(({ name, app, action, kind, decision }) => ({ name, app, action, kind, decision })) }),
      ...(params.threadRoot === undefined && strictChat(params, turn) ? { strictPreview: true as const } : {}),
      ...(params.workflowRunId ? { workflowRunId: params.workflowRunId, workflowNodeId: params.workflowNodeId, workflowAttempt: params.workflowAttempt } : {}),
      ...(params.sourceChat === undefined ? {} : { sourceChat: params.sourceChat }),
    }
    sessionScans.set(id, '')
    await persist(record)
    if (strictChat(params, turn)) await markStrict([params.threadRoot, askChatOf(params)])
    options.onJobStarted?.(record)

    void finalizeJob(id, proc, record).catch(() => settleJob(id, record, null, 'failed').catch(() => {}))

    if (turn !== null && params.threadRoot === undefined && !params.ephemeral && params.askChat === undefined && params.group === undefined) {
      await recordRecentBot(recentsKeyOf(params.owner), turn.id, dir).catch((error: unknown) => console.error(`recent bots not saved: ${error instanceof Error ? error.message : String(error)}`))
    }
    return { ok: true, job: record }
  }

  async function markStopped(id: string): Promise<void> {
    const record = jobs.get(id)
    if (record === undefined) return
    const stopping = { ...record, stoppedAt: clock() }
    const saved = persist(stopping)
    options.onJobStopping?.(stopping)
    await saved
  }

  async function settleStoppedOrphan(record: JobRecord): Promise<KillJobResult> {
    try {
      await settleOrphan(record)
      return { ok: true }
    } catch {
      return { ok: false, status: 500, error: 'could not save the stopped job; try again' }
    }
  }

  async function killJob(id: string): Promise<KillJobResult> {
    const proc = processes.get(id)
    if (proc !== undefined) {
      await markStopped(id)
      proc.kill('SIGTERM')
      setTimeout(() => {
        if (proc.exitCode === null) proc.kill('SIGKILL')
      }, KILL_ESCALATION_MS)
      await stopChildren(id)
      return { ok: true }
    }
    const record = jobs.get(id)
    if (record === undefined || record.status !== 'running') {
      return { ok: false, status: 404, error: 'job is not running' }
    }
    const presence = jobProcess(record)
    if (presence === 'unknown') return UNCONFIRMED_PROCESS
    if (presence === 'gone') return settleStoppedOrphan(record)
    await markStopped(id)
    let signalled: ProcessPresence
    try {
      signalled = signalOwnJob(record, 'SIGTERM')
    } catch {
      return { ok: false, status: 404, error: 'job is not running' }
    }
    if (signalled === 'unknown') return UNCONFIRMED_PROCESS
    if (signalled === 'gone') return settleStoppedOrphan(record)
    setTimeout(() => {
      try {
        signalOwnJob(record, 'SIGKILL')
      } catch {
        // already gone
      }
    }, KILL_ESCALATION_MS)
    await stopChildren(id)
    return { ok: true }
  }

  async function markReviewed(id: string, at: number = Date.now()): Promise<MarkReviewedResult> {
    const record = jobs.get(id)
    if (record === undefined) return { ok: false, status: 404, error: 'job not found' }
    if (record.reviewedAt !== null) return { ok: true, job: record }
    const reviewed: JobRecord = { ...record, reviewedAt: at }
    await persist(reviewed)
    return { ok: true, job: reviewed }
  }

  async function updateJob(id: string, patch: ChatJobPatch): Promise<JobRecord | undefined> {
    const record = jobs.get(id)
    if (record === undefined) return undefined
    const next = { ...record, ...patch }
    await persist(next)
    return next
  }

  const landingRepos = new Set<string>()

  async function landJob(id: string): Promise<LandJobResult> {
    const record = jobs.get(id)
    if (record === undefined) return { ok: false, status: 404, error: 'job not found' }
    const { worktree, baseRepo, baseBranch } = record
    if (worktree === null || baseRepo === null || baseBranch === null) {
      return { ok: false, status: 400, error: 'job has no worktree' }
    }
    if (workspaceOwners.has(baseRepo) || workspaceOwners.has(worktree) || landingRepos.has(baseRepo) || [...jobs.values()].some((job) => job.cwd === worktree && job.status === 'running')) {
      return { ok: false, status: 409, error: 'worktree or base repository is busy' }
    }
    landingRepos.add(baseRepo)
    try {
      const branch = worktreeBranch(record.label)
      if (await git(baseRepo, 'rev-parse', '--abbrev-ref', 'HEAD') !== baseBranch) {
        return { ok: false, status: 409, error: `base repository must have ${baseBranch} checked out` }
      }
      if (await git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD') !== branch) {
        return { ok: false, status: 409, error: 'worktree branch has changed' }
      }
      if (await git(worktree, 'status', '--porcelain') !== '') {
        await git(worktree, 'add', '-A')
        await git(worktree, 'commit', '-m', `${(await engineTextRedactor())(record.label)}: landed from cockpit`)
      }
      const revisions = await git(baseRepo, 'rev-list', '--reverse', `refs/heads/${baseBranch}..refs/heads/${branch}`)
      const landed = revisions === '' ? [] : revisions.split('\n')
      if (landed.length > 0) {
        try {
          await git(baseRepo, 'cherry-pick', ...landed)
        } catch (error) {
          const conflicts = await git(baseRepo, 'diff', '--name-only', '--diff-filter=U')
          if (conflicts === '') throw error
          await git(baseRepo, 'cherry-pick', '--abort')
          return { ok: false, status: 409, error: 'cherry-pick conflict', files: conflicts.split('\n') }
        }
      }
      await git(baseRepo, 'worktree', 'remove', worktree, '--force')
      await git(baseRepo, 'branch', '-D', branch)
      await markReviewed(id)
      return { ok: true, landed, base: baseBranch }
    } catch (error) {
      return { ok: false, status: 400, error: String(error instanceof Error ? error.message : error) }
    } finally {
      landingRepos.delete(baseRepo)
    }
  }

  function listJobs(): JobRecord[] {
    newestFirst ??= [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt || createdAs(b.id) - createdAs(a.id))
    return newestFirst.slice()
  }

  function getJob(id: string): JobRecord | undefined {
    return jobs.get(id)
  }

  function jobActivity(id: string): string | null {
    return activities.get(id) ?? null
  }

  function claimWorkspace(cwd: string, owner: string): boolean {
    const current = workspaceOwners.get(cwd)
    if ((current && current !== owner) || [...jobs.values()].some(job => job.cwd === cwd && job.status === 'running' && job.purpose !== 'chat' && job.workflowRunId !== owner)) return false
    workspaceOwners.set(cwd, owner)
    return true
  }
  function releaseWorkspace(cwd: string, owner: string): void {
    if (workspaceOwners.get(cwd) === owner) workspaceOwners.delete(cwd)
  }
  let starting = 0
  const counted = <A extends unknown[], R>(work: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    starting += 1
    try { return await work(...args) } finally { starting -= 1 }
  }
  return { createJob: counted(createJob), starting: () => starting, killJob, sendControl, landJob: counted(landJob), markReviewed, updateJob, listJobs, getJob, currentActivity: jobActivity, logPath, chatAis, claimWorkspace, releaseWorkspace }
}

export async function readLogFile(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return ''
  }
}

export type LogChunk = { content: string; offset: number }

export async function readLogTail(path: string, maxBytes = 4096): Promise<LogChunk> {
  let info
  try {
    info = await stat(path)
  } catch {
    return { content: '', offset: 0 }
  }
  const size = info.size
  const start = Math.max(0, size - maxBytes)
  const content = await readLogRange(path, start, size)
  return { content, offset: size }
}

const LINE_SCAN_BYTES = 65_536

export async function lineStartBefore(path: string, offset: number): Promise<number> {
  const file = Bun.file(path)
  for (let end = offset; end > 0; end -= LINE_SCAN_BYTES) {
    const start = Math.max(0, end - LINE_SCAN_BYTES)
    const at = new Uint8Array(await file.slice(start, end).arrayBuffer()).lastIndexOf(NEWLINE_BYTE)
    if (at !== -1) return start + at + 1
  }
  return 0
}

export async function readLogTailLines(path: string, maxBytes: number): Promise<LogChunk> {
  const tail = await readLogTail(path, maxBytes + 1)
  if (tail.offset <= maxBytes) return tail
  const newline = tail.content.indexOf('\n')
  return { ...tail, content: newline === -1 ? '' : tail.content.slice(newline + 1) }
}

export async function readCompleteTailLines(path: string, maxBytes: number): Promise<LogChunk> {
  let size
  try {
    size = (await stat(path)).size
  } catch {
    return { content: '', offset: 0 }
  }
  const end = await lineStartBefore(path, size)
  const from = Math.max(0, size - maxBytes)
  if (end <= from) return { content: '', offset: end }
  const bytes = new Uint8Array(await Bun.file(path).slice(Math.max(0, from - 1), end).arrayBuffer())
  const first = from === 0 ? 0 : bytes.indexOf(NEWLINE_BYTE) + 1
  return { content: new TextDecoder().decode(bytes.subarray(first)), offset: end }
}

export async function readLogSince(path: string, offset: number): Promise<LogChunk> {
  let info
  try {
    info = await stat(path)
  } catch {
    return { content: '', offset }
  }
  if (info.size <= offset) return { content: '', offset }
  const content = await readLogRange(path, offset, info.size)
  return { content, offset: info.size }
}

const NEWLINE_BYTE = 0x0a

export function completeLinesPrefix(bytes: Uint8Array): { content: string; byteLength: number } {
  const byteLength = bytes.lastIndexOf(NEWLINE_BYTE) + 1
  return { content: new TextDecoder().decode(bytes.subarray(0, byteLength)), byteLength }
}

export async function readCompleteLinesSince(path: string, offset: number): Promise<LogChunk> {
  let info
  try {
    info = await stat(path)
  } catch {
    return { content: '', offset }
  }
  if (info.size <= offset) return { content: '', offset }
  const { content, byteLength } = completeLinesPrefix(new Uint8Array(await Bun.file(path).slice(offset, info.size).arrayBuffer()))
  return { content, offset: offset + byteLength }
}

async function readLogRange(path: string, start: number, end: number): Promise<string> {
  if (end <= start) return ''
  const file = Bun.file(path)
  const slice = file.slice(start, end)
  return slice.text()
}
