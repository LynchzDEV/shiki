import { statSync, watch } from 'node:fs'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { SettingsApprovals } from '../settings-approvals'
import { approvalView } from './settings-approvals'

import { Elysia } from 'elysia'

import { ADMINS_ONLY, gate, openNow, principalOf, staleOpen, type Principal } from '../gate'
import { CHAT_OWNER_ONLY, GROUP_NO_AGENTS, GROUP_PEOPLE_ONLY, botOwnerOf, canDeleteGroupChat, canStopGroupChat, canUseGroup, canWrite, canWriteChat, firstAdminNow, firstNameOf, groupPeople, isMember, jobOwnership, groupLookup, onlyOwnerCanReply, readerFor, readsJob, requestReader, stopsUnseen, terminalLinkOf, onlyOwnerChangesGroup, ownerOf, ownerReader, recentsKey, type GroupOf, type JobOwnership } from '../ownership'
import { createGroupStore, type Group, type GroupStore } from '../groups'
import { groupCast, lastSpeaker, NO_BOT_AWAKE } from '../group-flush'
import { GROUP_MESSAGE_TOO_LONG, ITEM_MAX, speakersFor } from '../group-route'
import { threadGroup } from '../group-view'
import { personalBotRefusal } from './bots'
import { liveSignal } from '../live-connections'
import { oneLine, parseActivity, parseThread } from '../activity'
import { GROUP_REMOVED, type ChatJobPatch, type CreateJobParams, type JobManager, type JobRecord } from '../jobs'
import { hiddenThread, toolOnlyPurpose, completeLinesPrefix, readCompleteLinesSince, lineStartBefore, readLogSince, readCompleteTailLines } from '../jobs'
import { configDir, readConfig } from '../secrets'
import { activityRedactor, holdsSecret, logSecrets, messageRedactor, parsedLogRedactor, readRedactedLog, redactAll, redactedHead, redactedTailReader, redactLogText, refreshSecretsIfChanged, replayLogBefore, streamRedactor, type StreamRedactor } from '../log-redaction'
import { projectMemory } from '../chat-reports'
import type { ChatQueue } from '../chat-queue'
import { chatQueuePath, createChatQueue } from '../chat-queue'
import { admittedActor, queuedTextActor } from '../connectors/actor'
import { slipsIn } from '../chat-slip'
import { attentionKey, type AttentionStore } from '../attention'
import { returnedOriginals } from '../drops'
import { UPDATING, updateHeld } from '../self-update'
import { shellQuote, shownDropName } from '../drop-name'
import { plainFolderError, validateWorkspaceCwd } from '../workspace'
import { APP_TOOL_PREFIX } from '../apps-proxy'
import { CHAT_PERMISSION_MODES, isChatPermissionMode, mostGuardedMode, promptingMode, type BridgeImage, type BridgeImageMedia, type ChatPermissionMode, type PromptingMode } from '../chat-bridge-core'
import type { EngineResolver } from '../jobs-engine-iface'
import { chatUsesBridge, engineSupportsResume } from '../jobs-engine-iface'
import { chatClaudeConfigDir } from '../chat-profile'
import { claudeTranscriptPath } from '../session-transcript'
import { MAX_MODEL_LENGTH } from '../engines'
import { baseEngine } from '../claude-accounts'
import { lintSpec } from '../spec-lint'
import { findEditCall, serializeTurnUndo, UNDO_ALREADY, UNDO_CHANGED, UNDO_UNSUPPORTED, undoEditContent } from '../chat-undo'
import { readRoles } from './roles'
import { SHIKIDAN_BOT_ID, SHIKI_ALIAS, botUsableBy, createBotStore, readRemovedBots, resolveBot, type ResolvedBot, type Role } from '../bots'
import { BOT_UNAVAILABLE } from '../bot-turn'
import { NOT_SHARED_ROLE, isFailure as botInputFailed, testRoleOf, validateBotInput } from '../bot-validation'
import { NO_CHAT_HOME, botStartFolder } from '../tool-policy'
import { chatHome, realHome } from '../chat-home'
import { groupAsker, groupRootOf, heldTurnCount, messagesFrom, previewStrict, replySessionId, threadChain, threadIsRunning, threadRootOf, threadTurns, type ThreadMessage } from '../threads'
import { assembleCachedThread } from '../thread-cache'
import { buildTurnTree, forkPointUuid, nearestSessionId, newestLeaf, type TurnTree } from '../thread-tree'
import { familyOf, ranOnOf, sessionFor } from '../turn-engine'
import { chatUsageOf, type ChatUsage } from '../chat-usage'
import { isLogEvent, mentionsLogEvent } from '../log-events'
import type { BotAsks } from '../bot-asks'
import { ASKED_NO_JOBS, BOTS_ASK_ONLY, OWN_CHAT_ONLY, PEOPLE_ONLY, turnPrincipal, type TurnPrincipal } from '../turn-tokens'

export const SSE_TAIL_BYTES = 4096
export const HEARTBEAT_MS = 15_000
const SETTLE_CHECK_MS = 1_000
export const ACTIVITY_FEED_MAX = 50
export const CHAT_TITLE_MAX = 60
export const SPAWN_REASON_MAX = 200
export const IMAGE_MAX_BYTES = 3_932_160
export const IMAGE_MAX_COUNT = 8

const previewed = new WeakMap<object, { strict: boolean; message: ThreadMessage }>()

function withStrictPreview(message: ThreadMessage, strict: boolean): ThreadMessage {
  const kept = previewed.get(message)
  if (kept?.strict === strict) return kept.message
  const next = { ...message, strictPreview: strict }
  previewed.set(message, { strict, message: next })
  return next
}

type SlashCommand = { name: string; description: string; argumentHint: string }

async function newestCommandsOfTurn(path: string, ended: boolean): Promise<SlashCommand[] | null> {
  const log = await readRedactedLog(path, { ended })
  if (!mentionsLogEvent(log, 'commands')) return null
  const lines = log.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!mentionsLogEvent(lines[index]!, 'commands')) continue
    try {
      const parsed = JSON.parse(lines[index]!) as { type?: string; commands?: unknown }
      if (isLogEvent(parsed.type, 'commands') && Array.isArray(parsed.commands)) {
        return parsed.commands.filter((command): command is SlashCommand => {
          const candidate = command as { name?: unknown; description?: unknown; argumentHint?: unknown }
          return typeof candidate.name === 'string' && candidate.name !== '' && typeof candidate.description === 'string' && typeof candidate.argumentHint === 'string'
        })
      }
    } catch {
      // a torn line mid-write is skipped
    }
  }
  return null
}

export function imageMediaType(bytes: Uint8Array): BridgeImageMedia | null {
  const at = (index: number): number => bytes[index] ?? 0
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png'
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif'
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'image/webp'
  return null
}

async function dropsRoot(folder?: string): Promise<string | null> {
  try {
    return await realpath(join(configDir(), 'drops', ...(folder === undefined ? [] : [folder])))
  } catch {
    return null
  }
}

export const memberDropsFolder = (request: Request): string | undefined => {
  const principal = principalOf(request)
  return isMember(principal) ? recentsKey(principal.userId, firstAdminNow()) : undefined
}

export type ChatImages = { images: BridgeImage[]; tokens: string[] } | Failure

type DropPath = { path: string; real: string }

const imageRefusal = (path: string, reason: string): Failure => ({ status: 400, error: `Image ${path === '' ? 'file' : shownDropName(path)} cannot be sent: ${reason}` })

async function imageEntries(payload: Record<string, unknown> | null, folder?: string): Promise<{ entries: unknown[]; root: string | null } | Failure> {
  const raw = payload?.images
  if (raw === undefined) return { entries: [], root: null }
  if (!Array.isArray(raw)) return { status: 400, error: 'images must be a list of paths' }
  if (raw.length > IMAGE_MAX_COUNT) return { status: 400, error: `An image list may hold at most ${IMAGE_MAX_COUNT} files` }
  return { entries: raw, root: await dropsRoot(folder) }
}

async function checkDropPath(entry: unknown, root: string | null, folder?: string): Promise<DropPath | Failure> {
  const path = typeof entry === 'object' && entry !== null && typeof (entry as { path?: unknown }).path === 'string' ? (entry as { path: string }).path : ''
  if (path === '') return imageRefusal(path, 'a path is required')
  const real = await realpath(path).catch(() => null)
  if (real === null) return imageRefusal(path, 'attach it again')
  if (root === null || (real !== root && !real.startsWith(`${root}/`))) {
    if (folder !== undefined || !returnedOriginals.has(real)) return imageRefusal(path, 'attach it again')
  }
  return { path, real }
}

export async function resolveChatImages(payload: Record<string, unknown>, folder?: string): Promise<ChatImages> {
  const listed = await imageEntries(payload, folder)
  if (isFailure(listed)) return listed
  const images: BridgeImage[] = []
  const tokens: string[] = []
  for (const entry of listed.entries) {
    const checked = await checkDropPath(entry, listed.root, folder)
    if (isFailure(checked)) return checked
    const { path, real } = checked
    const info = await stat(real).catch(() => null)
    if (info === null || !info.isFile()) return imageRefusal(path, 'attach it again')
    if (info.size > IMAGE_MAX_BYTES) return imageRefusal(path, 'it is larger than 3.75 MB')
    const mediaType = imageMediaType(new Uint8Array(await readFile(real).catch(() => new ArrayBuffer(0))))
    if (mediaType === null) return imageRefusal(path, 'it is not a PNG, JPEG, GIF or WebP image')
    images.push({ path: real, mediaType })
    for (const token of new Set([path, real])) tokens.push(token)
  }
  return { images, tokens }
}

export function stripImageTokens(text: string, tokens: readonly string[]): string {
  let next = text
  for (const token of tokens) {
    for (const form of [token, `'${token}'`, `"${token}"`]) {
      next = next.split(form).join('')
    }
  }
  return next.replace(/[ \t]{2,}/g, ' ').trim()
}

const hasWholeToken = (text: string, token: string): boolean => new RegExp(`(?:^|\\s)${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`).test(text)

async function imagePathsAsText(prompt: string, payload: Record<string, unknown> | null, folder?: string): Promise<string | Failure> {
  const listed = await imageEntries(payload, folder)
  if (isFailure(listed)) return listed
  const quoted = new Set<string>()
  for (const entry of listed.entries) {
    const checked = await checkDropPath(entry, listed.root, folder)
    if (isFailure(checked)) return checked
    quoted.add(shellQuote(checked.real))
  }
  return [prompt, ...[...quoted].filter(token => !hasWholeToken(prompt, token))].filter(Boolean).join(' ')
}

type Placement = { prevTurnId: string | null; versionOf?: string; branchFrom?: string; rootless?: boolean } | Failure

function placeReply(tree: TurnTree, body: Record<string, unknown>): Placement {
  const from = body.from as { turnId?: unknown; mode?: unknown } | undefined
  if (from !== undefined) {
    const turnId = typeof from.turnId === 'string' ? from.turnId : ''
    if ((from.mode !== 'replace' && from.mode !== 'after') || turnId === '' || !tree.byId.has(turnId)) {
      return { status: 409, error: 'That message is not part of this chat' }
    }
    if (from.mode === 'after') return { prevTurnId: turnId, branchFrom: turnId }
    const kept = tree.prev.get(turnId) ?? null
    const target = tree.byId.get(turnId)
    const original = target !== undefined && typeof target.versionOf === 'string' && target.versionOf !== '' ? target.versionOf : turnId
    return { prevTurnId: kept, versionOf: original, rootless: kept === null }
  }
  const parentTurnId = typeof body.parentTurnId === 'string' && body.parentTurnId !== '' ? body.parentTurnId : null
  if (parentTurnId === null) return { prevTurnId: newestLeaf(tree) }
  if (!tree.byId.has(parentTurnId)) return { status: 409, error: 'parentTurnId must name a turn of this chat' }
  return { prevTurnId: tree.newestLeafUnder(parentTurnId) }
}

function activeLeaf(tree: TurnTree, requested: unknown): string | null {
  if (typeof requested !== 'string' || !tree.byId.has(requested)) return null
  return tree.newestLeafUnder(requested)
}

async function savedMessageUuids(turn: JobRecord | undefined, sessionId: string): Promise<Set<string> | undefined> {
  if (turn === undefined || (turn.engine !== 'claude' && turn.engine !== 'glm')) return undefined
  try {
    const transcript = await readFile(claudeTranscriptPath(chatClaudeConfigDir(turn.engine), turn.cwd, sessionId), 'utf-8')
    return new Set(transcript.split('\n').flatMap(savedUuid))
  } catch {
    return new Set()
  }
}

function savedUuid(line: string): string[] {
  try {
    const record = JSON.parse(line) as { uuid?: unknown }
    return typeof record.uuid === 'string' && record.uuid !== '' ? [record.uuid] : []
  } catch {
    return []
  }
}

async function resumeForPlacement(manager: JobManager, tree: TurnTree, placement: Placement): Promise<{ sessionId: string | null; forkSession?: boolean; resumeSessionAt?: string } | Failure> {
  const prevId = placement.prevTurnId
  if (prevId === null) return { sessionId: null }
  const sessionId = nearestSessionId(tree, prevId)
  if (placement.versionOf === undefined && placement.branchFrom === undefined) return { sessionId }
  if (sessionId === null) return { sessionId: null }
  const uuid = forkPointUuid(await readRedactedLog(manager.logPath(prevId), { ended: manager.getJob(prevId)?.status !== 'running' }), await savedMessageUuids(tree.byId.get(prevId), sessionId))
  if (uuid === null) return { status: 409, error: 'This reply is too old to branch from' }
  return { sessionId, forkSession: true, resumeSessionAt: uuid }
}

function switchesFamily(tree: TurnTree, prevTurnId: string | null | undefined, ai: string): boolean {
  if (prevTurnId == null) return false
  const path = tree.pathToLeaf(prevTurnId)
  const nearest = nearestSessionId(tree, prevTurnId)
  if (nearest === null) return path.some(turn => familyOf(ranOnOf(turn)) !== familyOf(ai))
  return sessionFor(path, ai).sessionId !== nearest
}

const askedAi = (body: unknown): string | undefined => {
  const ai = (body as { ai?: unknown } | null)?.ai
  return typeof ai === 'string' && ai !== '' ? ai : undefined
}

function continuedReply(manager: JobManager, chatTurnId: string, body: unknown): { cutOff: string; body: Record<string, unknown> } | Failure | null {
  const fields = (body ?? {}) as Record<string, unknown>
  if (typeof fields.continueFrom !== 'string' || fields.continueFrom === '') return null
  const job = manager.getJob(chatTurnId)
  const failed = manager.getJob(fields.continueFrom)
  if (job !== undefined && manager.getJob(threadRootOf(job))?.group !== undefined) return { status: 409, error: GROUP_NO_CONTINUE }
  if (job === undefined || failed === undefined || failed.status !== 'failed' || threadRootOf(failed) !== threadRootOf(job)) return { status: 409, error: 'Only a failed reply can be continued.' }
  if (askedAi(fields) === undefined) return { status: 400, error: 'Pick the AI to continue on.' }
  return { cutOff: failed.id, body: { ...fields, message: failed.prompt, parentTurnId: failed.id, from: undefined, images: (failed.images ?? []).map(image => ({ path: image.path })) } }
}

export type LiveTurn = { jobId: string; offset: number; partial: boolean }

async function chatUsage(chain: readonly JobRecord[], manager: JobManager, engine: string): Promise<ChatUsage> {
  return chatUsageOf.usage(chain.map(turn => manager.logPath(turn.id)), engine)
}

type LiveSnapshot = { live: LiveTurn; log: string }

export type LogBytesReader = (path: string) => Promise<Uint8Array>

const readWholeLog: LogBytesReader = async (path) => new Uint8Array(await Bun.file(path).arrayBuffer())

async function liveSnapshots(chain: readonly JobRecord[], manager: JobManager, readLogBytes: LogBytesReader): Promise<LiveSnapshot[]> {
  const snapshots = await Promise.all(chain.filter((turn) => turn.status === 'running').map((turn) => liveSnapshot(turn, manager, readLogBytes)))
  return snapshots.filter((snapshot): snapshot is LiveSnapshot => snapshot !== null)
}

async function liveSnapshot(running: JobRecord, manager: JobManager, readLogBytes: LogBytesReader): Promise<LiveSnapshot | null> {
  const bytes = await readLogBytes(manager.logPath(running.id)).catch(() => null)
  if (bytes === null) return null
  const { content, byteLength } = completeLinesPrefix(bytes)
  const log = redactLogText(content, await logSecrets(), { ended: false })
  const lastText = [...parseThread(log)].reverse().find((event) => event.kind === 'text' || event.kind === 'thinking')
  return { live: { jobId: running.id, offset: byteLength, partial: lastText?.partial === true }, log }
}

type Failure = { status: number; error: string }

function isFailure(value: unknown): value is Failure {
  return typeof value === 'object' && value !== null && 'error' in value && 'status' in value
}

const WORKER_OUTPUT_FIELDS = new Set(['sessionId', 'lastTool', 'diffStat'])

function publicJob(job: JobRecord, secrets: ReadonlyArray<string | null>): Partial<JobRecord> {
  const kept: Partial<JobRecord> = Object.fromEntries(Object.entries(job).filter(([key, value]) => !(WORKER_OUTPUT_FIELDS.has(key) && typeof value === 'string' && redactAll(value, secrets) !== value)))
  const labelled = { ...kept, label: redactAll(job.label, secrets) }
  return job.allowRules === undefined ? labelled : { ...labelled, allowRules: job.allowRules.filter(rule => redactAll(rule, secrets) === rule) }
}

function isChatRoot(job: JobRecord | undefined): job is JobRecord {
  return job !== undefined && job.purpose === 'chat' && threadRootOf(job) === job.id
}

async function chatMemory(manager: JobManager, project: string | null | undefined, rootId: string, bot: string, owner: string | undefined): Promise<Pick<CreateJobParams, 'memory'>> {
  if (!project) return {}
  const read = await redactedTailReader()
  const firstAdmin = firstAdminNow()
  const reader = await ownerReader(ownerOf({ owner }, firstAdmin))
  return { memory: await projectMemory(manager.listJobs(), project, rootId, (id) => read(manager.logPath(id), manager.getJob(id)?.status !== 'running'), bot, ownerOf({ owner }, firstAdmin), firstAdmin, reader?.job ?? (() => false)) }
}

function chatTitle(prompt: string, secrets: ReadonlyArray<string | null>, skipBlankLines: boolean): string {
  const lines = prompt.split('\n').map(line => line.trim())
  return redactedHead((skipBlankLines ? lines.find(Boolean) : lines[0]) ?? '', CHAT_TITLE_MAX, secrets)
}

async function projectInChatHome(path: string, root: JobRecord): Promise<string | Failure> {
  const home = await realHome()
  const check = await validateWorkspaceCwd(path, home, { requireGit: false })
  if (!check.ok) return { status: 400, error: check.error }
  const chat = chatHome(await readConfig(), [root.cwd], home)
  if (!chat.ok) return { status: 400, error: NO_CHAT_HOME }
  if (check.path !== chat.path && !check.path.startsWith(`${chat.path}/`)) {
    return { status: 400, error: 'project must be inside Chat home' }
  }
  return check.path
}

function chatSpawnFields(payload: Record<string, unknown>, manager: JobManager): Pick<CreateJobParams, 'chatId' | 'chatTurn' | 'reason' | 'reviewOf'> | Failure {
  const { chat, chatTurn, reason, reviewOf } = payload
  const chatRoot = typeof chat === 'string' ? manager.getJob(chat) : undefined
  if (chat !== undefined && (!isChatRoot(chatRoot) || hiddenThread(chatRoot))) return { status: 400, error: 'chat not found' }
  if (reviewOf !== undefined && (typeof reviewOf !== 'string' || manager.getJob(reviewOf) === undefined)) return { status: 400, error: 'reviewOf must name an existing job' }
  if (reason !== undefined && (typeof reason !== 'string' || reason.length > SPAWN_REASON_MAX)) return { status: 400, error: `reason must be at most ${SPAWN_REASON_MAX} characters` }
  return {
    ...(typeof chat === 'string' ? { chatId: chat } : {}),
    ...(typeof chatTurn === 'string' && chatTurn !== '' ? { chatTurn } : {}),
    ...(typeof reason === 'string' && reason !== '' ? { reason } : {}),
    ...(typeof reviewOf === 'string' ? { reviewOf } : {}),
  }
}

async function botChatFields(payload: Record<string, unknown>, knownDirectories: () => string[], principal: Principal): Promise<Pick<CreateJobParams, 'engine' | 'cwd'> & { project?: string } | Failure> {
  if (typeof payload.bot !== 'string') return { status: 400, error: 'bot must be a bot id' }
  const { role } = principal
  const resolved = await resolveBot(createBotStore(), payload.bot)
  if ('unavailable' in resolved || !botUsableBy(resolved, role)) return { status: 409, error: BOT_UNAVAILABLE }
  if (resolved.kind === 'personal' && !openNow(principal) && botOwnerOf(resolved, firstAdminNow()) !== principal.userId) return { status: 409, error: BOT_UNAVAILABLE }
  const start = await botChatStart(resolved, role, payload.cwd, knownDirectories)
  return 'error' in start ? start : { engine: baseEngine(resolved.engine), ...start }
}

async function chatHomeStart(sentCwd: unknown, knownDirectories: () => string[], home: string): Promise<{ cwd: string } | Failure> {
  if (typeof sentCwd === 'string' && sentCwd !== '') return { cwd: sentCwd }
  const chat = chatHome(await readConfig(), knownDirectories(), home)
  return chat.ok ? { cwd: chat.path } : { status: 400, error: NO_CHAT_HOME }
}

export async function botChatStart(bot: ResolvedBot, role: Role, sentCwd: unknown, knownDirectories: () => string[]): Promise<{ cwd: string; project?: string } | Failure> {
  const start = await botStartFolder(bot, role, knownDirectories, typeof sentCwd === 'string' ? sentCwd : undefined)
  if (!start.ok) return { status: 400, error: start.error }
  return start.project === undefined ? { cwd: start.path } : { cwd: start.path, project: start.project }
}

async function chatRootFields(payload: Record<string, unknown>): Promise<Pick<CreateJobParams, 'purpose' | 'edit' | 'project'> | Failure> {
  if (payload.purpose !== 'chat') return {}
  if (!engineSupportsResume(payload.engine as string)) return { status: 400, error: 'chat needs an AI that can resume a conversation' }
  if (typeof payload.project !== 'string') return { purpose: 'chat', edit: payload.edit === true }
  const check = await validateWorkspaceCwd(payload.project, await realHome(), { requireGit: false })
  if (!check.ok) return { status: 400, error: plainFolderError(check.error) }
  return { purpose: 'chat', edit: payload.edit === true, project: check.path }
}

function chatPatch(body: Record<string, unknown>, root: JobRecord, secrets: ReadonlyArray<string | null>): ChatJobPatch | Failure {
  const patch: ChatJobPatch = {}
  if (body.titleLocked !== undefined) {
    if (body.titleLocked !== true) return { status: 400, error: 'titleLocked can only be set to true' }
    patch.titleLocked = true
  }
  if (body.label !== undefined) {
    const label = typeof body.label === 'string' ? body.label.trim() : ''
    if (label === '' || label.length > CHAT_TITLE_MAX) return { status: 400, error: `label must be 1-${CHAT_TITLE_MAX} characters` }
    if (body.titleLocked !== undefined || root.titleLocked !== true) patch.label = redactAll(label, secrets)
  }
  if (body.pinned !== undefined) {
    if (typeof body.pinned !== 'boolean') return { status: 400, error: 'pinned must be true or false' }
    patch.pinned = body.pinned
  }
  if (body.deleted !== undefined) {
    if (body.deleted !== true) return { status: 400, error: 'deleted can only be set to true' }
    patch.deletedAt = Date.now()
  }
  return patch
}

function pendingPermission(log: string, requestId: string): { toolName: string } | null {
  let pending: { toolName: string } | null = null
  for (const line of log.split('\n')) {
    if (!mentionsLogEvent(line, 'permission_request') && !mentionsLogEvent(line, 'permission_resolved')) continue
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (isLogEvent(parsed.type, 'permission_request') && parsed.requestId === requestId) pending = { toolName: typeof parsed.toolName === 'string' ? parsed.toolName : '' }
    if (isLogEvent(parsed.type, 'permission_resolved') && parsed.requestId === requestId) pending = null
  }
  return pending
}

function formatSSEData(content: string): string {
  return `${content
    .split('\n')
    .map((line) => `data: ${line}`)
    .join('\n')}\n\n`
}

export function safeEnqueue<T>(
  controller: { enqueue(chunk: T): void },
  isClosed: () => boolean,
  chunk: T,
): void {
  if (isClosed()) return
  try {
    controller.enqueue(chunk)
  } catch {
    // controller was torn down between the guard check and this call
  }
}

function sseHeaders(): HeadersInit {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  }
}

export type StreamAccess = () => Promise<boolean>
const ALWAYS: StreamAccess = async () => true
export type LogReads = { tail: typeof readCompleteTailLines; since: typeof readLogSince; lines: typeof readCompleteLinesSince }
const DISK_READS: LogReads = { tail: (...args) => readCompleteTailLines(...args), since: (...args) => readLogSince(...args), lines: (...args) => readCompleteLinesSince(...args) }

export function createLogStreamResponse(path: string, signal: AbortSignal, redact: StreamRedactor = streamRedactor([]), startOffset?: number, isRunning: () => boolean = () => true, allowed: StreamAccess = ALWAYS, reads: LogReads = DISK_READS): Response {
  const encoder = new TextEncoder()
  let watcher: ReturnType<typeof watch> | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let settleCheck: (() => void) | null = null
  let offset = 0
  let closed = false

  function cleanup(): void {
    if (closed) return
    closed = true
    watcher?.close()
    if (heartbeat !== null) clearInterval(heartbeat)
    settleCheck?.()
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const stop = () => {
        cleanup()
        try {
          controller.close()
        } catch {
          // stream already closed by the client disconnecting first
        }
      }
      signal.addEventListener('abort', stop, { once: true })
      if (signal.aborted) {
        stop()
        return
      }
      const open = (): boolean => !closed && !signal.aborted
      const stillAllowed = async (): Promise<boolean> => {
        if (open() && await allowed() && open()) return true
        stop()
        return false
      }
      const emit = async (content: string, end = false): Promise<void> => {
        const text = await redact(content, end)
        if (text === '') return
        safeEnqueue(controller, () => closed, encoder.encode(formatSSEData(text)))
      }

      const tailMode = startOffset === undefined
      let pushing = Promise.resolve()
      const push = (rest = false, end = false): Promise<void> => {
        pushing = pushing.then(async () => {
          if (!(await stillAllowed())) return
          const whole = rest || (tailMode && !isRunning())
          const chunk = await (whole ? reads.since : reads.lines)(path, offset)
          if ((chunk.content === '' && !end) || !(await stillAllowed())) return
          await refreshSecretsIfChanged()
          if (closed) return
          offset = chunk.offset
          await emit(chunk.content, end)
        }).catch(() => {})
        return pushing
      }

      if (!(await stillAllowed())) return
      if (tailMode) {
        const initial = await reads.tail(path, SSE_TAIL_BYTES)
        if (!(await stillAllowed())) return
        await replayLogBefore(redact, path, initial.offset - Buffer.byteLength(initial.content))
        const rest = isRunning() ? { content: '', offset: initial.offset } : await reads.since(path, initial.offset)
        if (!(await stillAllowed())) return
        await refreshSecretsIfChanged()
        offset = rest.offset
        await emit(initial.content + rest.content)
      } else {
        await replayLogBefore(redact, path, startOffset)
        offset = startOffset
      }

      try {
        watcher = watch(path, { persistent: false }, () => void push())
      } catch {
        watcher = null
      }
      heartbeat = setInterval(() => {
        void stillAllowed().then(ok => { if (ok) safeEnqueue(controller, () => closed, encoder.encode(': heartbeat\n\n')) })
      }, HEARTBEAT_MS)
      await push()
      if (!closed && !isRunning()) await push(true)
      if (!closed) settleCheck = whenStopped(path, () => closed || isRunning(), quiet => void push(true, quiet))
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(stream, { headers: sseHeaders() })
}

function followLines(path: string, from: number, emit: (content: string, end: boolean) => Promise<void>, isClosed: () => boolean, isRunning: () => boolean, replay: () => Promise<void>, allowed: () => Promise<boolean>, reads: LogReads): () => void {
  let offset = from
  let pushing = replay().catch(() => {})
  const push = (end = false): void => {
    pushing = pushing.then(async () => {
      if (isClosed() || !(await allowed())) return
      const chunk = await (end ? reads.since : reads.lines)(path, offset)
      if ((chunk.content === '' && !end) || isClosed() || !(await allowed())) return
      await refreshSecretsIfChanged()
      if (isClosed()) return
      offset = chunk.offset
      await emit(chunk.content, end)
    }).catch(() => {})
  }
  let watcher: ReturnType<typeof watch> | null = null
  try {
    watcher = watch(path, { persistent: false }, () => push())
  } catch {
    watcher = null
  }
  push()
  const settleCheck = whenStopped(path, () => isClosed() || isRunning(), push)
  return () => {
    watcher?.close()
    settleCheck()
  }
}

const logSize = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0

// A stopped job's log can still grow, so held text is released only once its log stays the same size for a whole check.
function whenStopped(path: string, isRunning: () => boolean, push: (quiet: boolean) => void): () => void {
  let seen = logSize(path)
  const timer = setInterval(() => {
    const size = logSize(path)
    const quiet = size === seen
    seen = size
    if (isRunning()) return
    if (quiet) clearInterval(timer)
    push(quiet)
  }, SETTLE_CHECK_MS)
  return () => clearInterval(timer)
}

export type LiveTurnSource = { id: string; path: string; offset: number; isRunning: () => boolean }

export function createLiveStreamResponse(turns: readonly LiveTurnSource[], signal: AbortSignal, redactorFor: () => StreamRedactor, allowed: StreamAccess = ALWAYS, reads: LogReads = DISK_READS): Response {
  const encoder = new TextEncoder()
  const closers: Array<() => void> = []
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let closed = false
  const cleanup = (): void => {
    if (closed) return
    closed = true
    for (const close of closers) close()
    if (heartbeat !== null) clearInterval(heartbeat)
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const stop = (): void => {
        cleanup()
        try {
          controller.close()
        } catch {
          // the client closed the stream first
        }
      }
      signal.addEventListener('abort', stop, { once: true })
      if (signal.aborted) {
        stop()
        return
      }
      const open = (): boolean => !closed && !signal.aborted
      const stillAllowed = async (): Promise<boolean> => {
        if (open() && await allowed() && open()) return true
        stop()
        return false
      }
      for (const turn of turns) {
        const redact = redactorFor()
        closers.push(followLines(turn.path, turn.offset, async (content, end) => {
          const text = await redact(content, end)
          if (text !== '') safeEnqueue(controller, () => closed, encoder.encode(`event: ${turn.id}\n${formatSSEData(text)}`))
        }, () => closed, turn.isRunning, () => replayLogBefore(redact, turn.path, turn.offset), stillAllowed, reads))
      }
      heartbeat = setInterval(() => {
        void stillAllowed().then(ok => { if (ok) safeEnqueue(controller, () => closed, encoder.encode(': heartbeat\n\n')) })
      }, HEARTBEAT_MS)
    },
    cancel() {
      cleanup()
    },
  })
  return new Response(stream, { headers: sseHeaders() })
}

const LIVE_TURNS_MAX = 8
export const LIVE_TURNS_INVALID = `turns must list up to ${LIVE_TURNS_MAX} replies of this chat as id:offset, each offset within its log`

async function liveTurns(manager: JobManager, rootId: string, spec: string): Promise<LiveTurnSource[] | null> {
  const entries = spec.split(',').filter((entry) => entry !== '')
  if (entries.length === 0 || entries.length > LIVE_TURNS_MAX) return null
  const turns: LiveTurnSource[] = []
  for (const entry of entries) {
    const at = entry.lastIndexOf(':')
    const id = entry.slice(0, at)
    const offset = Number(entry.slice(at + 1))
    const job = at < 1 ? undefined : manager.getJob(id)
    if (job === undefined || threadRootOf(job) !== rootId || turns.some((turn) => turn.id === id) || !Number.isInteger(offset) || offset < 0) return null
    const size = (await stat(manager.logPath(id)).catch(() => null))?.size
    if (size === undefined || offset > size) return null
    turns.push({ id, path: manager.logPath(id), offset: await lineStartBefore(manager.logPath(id), offset), isRunning: () => manager.getJob(id)?.status === 'running' })
  }
  return turns
}

type TerminalSessions = { list(): Array<{ id: string; sessionId: string | null }>; ended(): Array<{ id: string; sessionId: string | null }> }
export type JobsRoutesOptions = { settingsApprovals?: Pick<SettingsApprovals, 'list'>; attention?: AttentionStore; queue?: ChatQueue; terminals?: TerminalSessions; readLogBytes?: LogBytesReader; knownDirectories?: () => string[]; asks?: Pick<BotAsks, 'asksOfChat'>; groups?: GroupStore; onQueued?: (rootId: string) => void; onRoundEnded?: (rootId: string) => Promise<void> }

export const GROUP_NO_EDITS = 'Group chats can’t edit or regenerate messages.'
export const GROUP_NO_IMAGES = 'Group chats can’t take images yet.'
export const GROUP_NO_CONTINUE = 'Group chats can’t continue a reply on another AI.'
export const SENDER_ONLY = 'Only the person who sent it can remove it.'

async function botName(id: string): Promise<string> {
  return (await createBotStore().get(id))?.name ?? (await readRemovedBots())[id]?.name ?? id
}

async function askThreadFields(manager: JobManager, root: JobRecord | undefined): Promise<{ askedBy: { id: string; name: string }; askedIn: { id: string; title: string } } | Record<string, never>> {
  if (root?.askChat === undefined || root.askedBy === undefined) return {}
  return {
    askedBy: { id: root.askedBy, name: await botName(root.askedBy) },
    askedIn: { id: root.askChat, title: redactAll(manager.getJob(root.askChat)?.label ?? 'a chat', await logSecrets()) },
  }
}

function terminalSessionIds(terminals: TerminalSessions | undefined): Map<string, string> {
  if (!terminals) return new Map()
  return new Map([...terminals.ended(), ...terminals.list()].flatMap((terminal) => (terminal.sessionId ? [[terminal.id, terminal.sessionId] as const] : [])))
}

const CHAT_WRITES = new Set(['PATCH /api/jobs/:id', 'POST /api/jobs/:id/read', 'POST /api/jobs/:id/reply', 'POST /api/jobs/:id/permission', 'POST /api/jobs/:id/undo', 'DELETE /api/jobs/:id/queue/:itemId'])
const MEMBER_REFUSED_KEYS = ['chat', 'reviewOf', 'workflowRunId', 'parentJobId', 'terminalId']
const MEMBER_IGNORED_KEYS = ['engine', 'edit', 'worktree', 'cwd', 'project', 'chatTurn', 'reason', 'owner', 'permissionMode']
const MEMBER_PATCH_KEYS = ['label', 'titleLocked', 'pinned', 'deleted']

const chatOwnership = (manager: JobManager, job: JobRecord): JobOwnership => jobOwnership(manager.getJob, job)

function unreadFailures(jobs: readonly JobRecord[], chatId: string): JobRecord[] {
  const agents = jobs.filter(job => job.chatId === chatId && job.purpose !== 'chat')
  return agents.filter(job => job.status === 'failed' && job.stoppedAt === undefined && !agents.some(other => other.label === job.label && other.startedAt > job.startedAt))
}

type AccessContext = { params?: Record<string, string | undefined>; request: Request; route: string; set: { status?: number | string }; body?: unknown }

const NOT_FOUND = 'job not found'
const KILL = 'POST /api/jobs/:id/kill'

function hidden(set: AccessContext['set']): { error: string } {
  set.status = 404
  return { error: NOT_FOUND }
}

async function groupAccess(principal: Principal, job: JobRecord, head: JobRecord, group: Group | null, key: string, body: unknown, set: AccessContext['set'], getJob: (id: string) => JobRecord | undefined): Promise<{ error: string } | undefined> {
  const writing = CHAT_WRITES.has(key)
  if (principal.via === 'open') {
    if (!openNow(principal)) return hidden(set)
    if ((group === null || group.deletedAt !== undefined) && writing) {
      set.status = 409
      return { error: GROUP_REMOVED }
    }
    return
  }
  if (group === null) return
  if (key === KILL && !canStopGroupChat(principal, group)) {
    set.status = 403
    return { error: GROUP_PEOPLE_ONLY }
  }
  if (key === 'POST /api/jobs/:id/permission') {
    const asker = groupAsker(job, head, getJob)
    if (canUseGroup(principal, group) && (asker === null || asker === principal.userId)) return
    set.status = 403
    return { error: asker === null ? GROUP_PEOPLE_ONLY : `Only ${await firstNameOf(asker) ?? 'the person who asked'} can answer this.` }
  }
  if (key === 'DELETE /api/jobs/:id/queue/:itemId') return
  if (key === 'PATCH /api/jobs/:id' && (body as { deleted?: unknown } | null)?.deleted === true) {
    if (canDeleteGroupChat(principal, group)) return
    set.status = 403
    return { error: await onlyOwnerChangesGroup(group) }
  }
  if (writing && !canWriteChat(principal, head, group)) {
    set.status = 403
    return { error: GROUP_PEOPLE_ONLY }
  }
}

const readsJobNow = (principal: Principal, job: JobRecord, getJob: (id: string) => JobRecord | undefined, groupOf: GroupOf): boolean =>
  principal.via === 'open' ? openNow(principal) : readsJob(principal, job, getJob, groupOf)

function staleOpenAnswer({ params, request, set }: AccessContext): { error: string } | undefined {
  if (params?.id !== undefined && staleOpen(request)) return hidden(set)
}

function chatAccess(manager: JobManager, groups: GroupStore) {
  return async ({ params, request, route, set, body }: AccessContext): Promise<{ error: string } | undefined> => {
    if (params?.id === undefined) return
    const job = manager.getJob(params.id)
    const principal = principalOf(request)
    const key = `${request.method} ${route}`
    if (key === KILL && stopsUnseen(principal)) return
    if (job === undefined) return openNow(principal) ? undefined : hidden(set)
    if (!readsJobNow(principal, job, manager.getJob, await groupLookup(groups))) return hidden(set)
    const head = groupRootOf(job, manager.getJob)
    if (head !== undefined) return groupAccess(principal, job, head, await groups.getAny(head.group!), key, body, set, manager.getJob)
    if (principal.via === 'open') return
    const { inChat, owner } = chatOwnership(manager, job)
    if (inChat && CHAT_WRITES.has(key) && !canWrite(principal, owner)) {
      set.status = 403
      return { error: await onlyOwnerCanReply(owner) }
    }
  }
}

async function memberChatPayload(payload: Record<string, unknown>): Promise<void> {
  for (const key of MEMBER_IGNORED_KEYS) delete payload[key]
  const botId = typeof payload.bot === 'string' ? payload.bot : SHIKIDAN_BOT_ID
  payload.bot = botId
  const bot = await resolveBot(createBotStore(), botId)
  const unavailable = 'unavailable' in bot
  if (unavailable || typeof payload.model !== 'string' || !bot.allowedModels.includes(payload.model)) delete payload.model
  if (!unavailable && botId === SHIKIDAN_BOT_ID) payload.engine = bot.engine
}

function queuedMode(body: unknown, principal: Principal): PromptingMode | undefined {
  return isMember(principal) ? undefined : promptingMode((body as { permissionMode?: unknown } | null)?.permissionMode)
}

function notOwnChat(principal: TurnPrincipal | 'invalid' | null, job: JobRecord | undefined, id: string): boolean {
  if (principal === null) return false
  return principal === 'invalid' || principal.chatId !== (job === undefined ? id : threadRootOf(job))
}

async function chatCards(approvals: Pick<SettingsApprovals, 'list'>, chatId: string) {
  const mine = (await approvals.list()).filter(approval => approval.chatId === chatId)
  return Promise.all(mine.map(async approval => {
    const { id, ...view } = await approvalView(approval)
    return { approvalId: id, ...view }
  }))
}

export function jobsRoutes(manager: JobManager, resolver: EngineResolver, options: JobsRoutesOptions = {}): Elysia {
  const queue = options.queue ?? createChatQueue(chatQueuePath())
  const readLogBytes = options.readLogBytes ?? readWholeLog
  const knownDirectories = options.knownDirectories ?? (() => [])
  const turnOfRequest = (request: Request) => turnPrincipal(request, manager.getJob)
  const groups = options.groups ?? createGroupStore()
  const bots = createBotStore()
  const reads = async (principal: Principal, job: JobRecord): Promise<boolean> => readsJobNow(principal, job, manager.getJob, await groupLookup(groups))
  function streamAccess(principal: Principal, id: string): StreamAccess {
    if (principal.via === 'open') return async () => openNow(principal)
    return async () => {
      const job = manager.getJob(id)
      return job !== undefined && (await reads(principal, job))
    }
  }
  async function referencesReadable(principal: Principal, payload: Record<string, unknown>): Promise<boolean> {
    if (principal.via === 'open') return openNow(principal)
    const named = [payload.chat, payload.chatTurn, payload.reviewOf].filter(value => value !== undefined)
    for (const id of named) {
      const job = typeof id === 'string' ? manager.getJob(id) : undefined
      if (job === undefined || !(await reads(principal, job))) return false
    }
    if (payload.terminalId === undefined) return true
    const terminal = typeof payload.terminalId === 'string' ? terminalLinkOf(payload.terminalId) : undefined
    return terminal !== undefined && (await readerFor(principal)).terminal(terminal)
  }
  async function stopTurn(id: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const job = manager.getJob(id)
    const root = job === undefined ? undefined : manager.getJob(threadRootOf(job))
    if (root?.group !== undefined && !threadIsRunning(threadChain(manager.listJobs(), root.id))) {
      await options.onRoundEnded?.(root.id)
      return { ok: true }
    }
    if (root?.group !== undefined && job?.status === 'running') {
      await manager.updateJob(root.id, { queueBots: [] })
      const together = threadChain(manager.listJobs(), root.id).filter(turn => turn.status === 'running' && turn.id !== job.id)
      await Promise.all(together.map(turn => manager.killJob(turn.id)))
    }
    const result = await manager.killJob(id)
    return result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error }
  }
  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(chatAccess(manager, groups))
    .onAfterHandle(staleOpenAnswer)
    .post('/api/jobs', async ({ body, set, request }) => {
      const payload = body as (Partial<CreateJobParams> & Record<string, unknown>) | null
      const isChat = payload?.purpose === 'chat'
      const principal = await turnOfRequest(request)
      if (principal !== null && principal !== 'invalid' && manager.getJob(principal.turn)?.askChat !== undefined) {
        set.status = 403
        return { error: ASKED_NO_JOBS }
      }
      if ((isChat || payload?.bot !== undefined) && principal !== null) {
        set.status = 403
        return { error: BOTS_ASK_ONLY }
      }
      if (principal !== null && payload?.chat !== undefined && (principal === 'invalid' || payload.chat !== principal.chatId)) {
        set.status = 403
        return { error: OWN_CHAT_ONLY }
      }
      if (principal === null && updateHeld()) {
        set.status = 503
        return { error: UPDATING }
      }
      if (isChat && payload.bot === SHIKI_ALIAS) payload.bot = SHIKIDAN_BOT_ID
      if (isMember(principalOf(request))) {
        if (!isChat || MEMBER_REFUSED_KEYS.some(key => payload[key] !== undefined)) {
          set.status = 403
          return { error: ADMINS_ONLY }
        }
        await memberChatPayload(payload)
      }
      if (!(await referencesReadable(principalOf(request), payload))) {
        set.status = 404
        return { error: NOT_FOUND }
      }
      if (isChat && payload.bot === SHIKIDAN_BOT_ID) {
        const start = await chatHomeStart(payload.cwd, knownDirectories, await realHome())
        if (isFailure(start)) {
          set.status = start.status
          return { error: start.error }
        }
        payload.cwd = start.cwd
      } else if (isChat && payload.bot !== undefined) {
        const botFields = await botChatFields(payload, knownDirectories, principalOf(request))
        if (isFailure(botFields)) {
          set.status = botFields.status
          return { error: botFields.error }
        }
        Object.assign(payload, botFields)
      }
      if (
        typeof payload?.engine !== 'string' ||
        typeof payload.cwd !== 'string' ||
        typeof payload.prompt !== 'string' ||
        (typeof payload.label !== 'string' && !isChat)
      ) {
        set.status = 400
        return { error: 'engine, cwd, prompt, and label are required' }
      }
      if (isChat) payload.engine = baseEngine(payload.engine)
      const secrets = await logSecrets()
      const label = typeof payload.label === 'string' && (payload.label !== '' || !isChat) && !holdsSecret(payload.prompt, secrets) ? payload.label : chatTitle(payload.prompt, secrets, typeof payload.label === 'string' && payload.label !== '')

      const chatRoot = await chatRootFields(payload)
      if (isFailure(chatRoot)) {
        set.status = chatRoot.status
        return { error: chatRoot.error }
      }
      const chatSpawn = chatSpawnFields(payload, manager)
      if (isFailure(chatSpawn)) {
        set.status = chatSpawn.status
        return { error: chatSpawn.error }
      }
      const spawnRoot = chatSpawn.chatId === undefined ? undefined : manager.getJob(chatSpawn.chatId)
      if (spawnRoot?.group !== undefined) {
        set.status = 409
        return { error: GROUP_NO_AGENTS }
      }
      if (spawnRoot !== undefined && !canWriteChat(principalOf(request), spawnRoot, null)) {
        set.status = 403
        return { error: CHAT_OWNER_ONLY }
      }

      const ai = isChat ? askedAi(payload) : undefined
      let images: BridgeImage[] = []
      let imageTokens: string[] = []
      let prompt = payload.prompt
      if (isChat && chatUsesBridge(ai === undefined ? payload.engine : baseEngine(ai), 'chat')) {
        const resolved = await resolveChatImages(payload, memberDropsFolder(request))
        if (isFailure(resolved)) {
          set.status = resolved.status
          return { error: resolved.error }
        }
        images = resolved.images
        imageTokens = resolved.tokens
        if (images.length > 0) prompt = stripImageTokens(payload.prompt, imageTokens)
      } else if (isChat) {
        const withPaths = await imagePathsAsText(payload.prompt, payload, memberDropsFolder(request))
        if (isFailure(withPaths)) {
          set.status = withPaths.status
          return { error: withPaths.error }
        }
        prompt = withPaths
      }

      const model = typeof payload?.model === 'string' && payload.model !== '' ? payload.model : undefined
      if (model !== undefined && model.length > MAX_MODEL_LENGTH) {
        set.status = 400
        return { error: 'model too long' }
      }

      if (!isChat && payload.engine === (await readRoles()).execute.engine) {
        const misses = lintSpec(payload.prompt)
        if (misses.length > 0) {
          set.status = 422
          return { error: 'spec lint failed: the execute engine only takes an execution plan', misses }
        }
      }

      const askedMode = isChat && chatUsesBridge(payload.engine, 'chat') && isChatPermissionMode(payload.permissionMode) ? payload.permissionMode : undefined

      const result = await manager.createJob(
        {
          engine: payload.engine,
          ...(ai === undefined ? {} : { ai }),
          cwd: payload.cwd,
          prompt,
          label,
          worktree: payload.worktree === true,
          ...(typeof payload.terminalId === 'string' ? { terminalId: payload.terminalId } : {}),
          ...(model === undefined ? {} : { model }),
          ...(images.length > 0 ? { images } : {}),
          ...(askedMode === undefined ? {} : { askedMode }),
          ...chatRoot,
          ...chatSpawn,
          ...(isChat && typeof payload.bot === 'string' ? { bot: payload.bot } : {}),
          ...(isChat && principalOf(request).userId !== null ? { owner: principalOf(request).userId! } : {}),
          ...(isChat ? admittedActor(principalOf(request).via !== 'open', principalOf(request).userId, firstAdminNow()) : {}),
          ...(chatRoot.purpose === 'chat' ? await chatMemory(manager, chatRoot.project, '', payload.bot ?? SHIKIDAN_BOT_ID, principalOf(request).userId ?? undefined) : {}),
        },
        resolver,
      )
      if (!result.ok) {
        set.status = result.status
        return { error: result.error }
      }
      return staleOpen(request) ? hidden(set) : publicJob(result.job, await logSecrets())
    })
    .get('/api/jobs', async ({ query, request }) => {
      const chat = typeof query.chat === 'string' && query.chat !== '' ? query.chat : null
      const principal = principalOf(request)
      const groupOf = await groupLookup(groups)
      const redact = await activityRedactor()
      const reader = await requestReader(request)
      const owned = manager.listJobs().map((job) => ({ job, ...chatOwnership(manager, job) }))
      const readable = owned.filter(({ job }) => readsJobNow(principal, job, manager.getJob, groupOf))
      const visible = readable.filter(({ job }) => !hiddenThread(job) || job.threadRoot === chat || job.chatId === chat)
      const listed = chat === null ? visible : visible.filter(({ job }) => job.chatId === chat || job.threadRoot === chat)
      const secrets = await logSecrets()
      const sessions = terminalSessionIds(options.terminals)
      const sessionOf = (terminalId: string | null): string | undefined => {
        if (terminalId === null) return undefined
        const terminal = reader === null ? undefined : terminalLinkOf(terminalId)
        return reader === null || (terminal !== undefined && reader.terminal(terminal)) ? sessions.get(terminalId) : undefined
      }
      return { jobs: listed.map(({ job, owner }) => { const terminalSessionId = sessionOf(job.terminalId); return { ...publicJob(job, secrets), ...(owner === null ? {} : { owner }), prompt: job.prompt.split('\n', 1)[0], currentActivity: redact(manager.currentActivity(job.id)), ...(terminalSessionId ? { terminalSessionId } : {}) } }) }
    })
    .patch('/api/jobs/:id', async ({ params, body, set, request }) => {
      const root = manager.getJob(params.id)
      if (notOwnChat(await turnOfRequest(request), root, params.id)) {
        set.status = 403
        return { error: OWN_CHAT_ONLY }
      }
      if (!isChatRoot(root)) {
        set.status = 404
        return { error: 'chat not found' }
      }
      const payload = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
      if (isMember(principalOf(request)) && Object.keys(payload).some(key => !MEMBER_PATCH_KEYS.includes(key))) {
        set.status = 403
        return { error: ADMINS_ONLY }
      }
      const patch = chatPatch(payload, root, await logSecrets())
      if (isFailure(patch)) {
        set.status = patch.status
        return { error: patch.error }
      }
      if (payload.deleted === true && threadIsRunning(threadChain(manager.listJobs(), root.id))) {
        set.status = 409
        return { error: 'Stop the reply first' }
      }
      if (payload.project === null) patch.project = null
      else if (payload.project !== undefined) {
        const project = typeof payload.project === 'string' ? await projectInChatHome(payload.project, root) : { status: 400, error: 'project must be a path' }
        if (isFailure(project)) {
          set.status = project.status
          return { error: project.error }
        }
        patch.project = project
      }
      const updated = await manager.updateJob(root.id, patch)
      return updated === undefined ? updated : publicJob(updated, await logSecrets())
    })
    .get('/api/jobs/:id/activity', async ({ params, set }) => {
      const job = manager.getJob(params.id)
      if (job === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      const events = (await parsedLogRedactor())(parseActivity(await readRedactedLog(manager.logPath(params.id), { ended: job.status !== 'running' }), ACTIVITY_FEED_MAX))
      return { status: job.status, currentActivity: (await activityRedactor())(manager.currentActivity(params.id)), events }
    })
    .get('/api/jobs/:id/log', async ({ params, set }) => {
      const job = manager.getJob(params.id)
      if (job === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      const content = await readRedactedLog(manager.logPath(params.id), { ended: job.status !== 'running' })
      return new Response(content, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
    })
    .get('/api/jobs/:id/stream', async ({ params, query, set, request }) => {
      const job = manager.getJob(params.id)
      if (job === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      const path = manager.logPath(params.id)
      const signal = liveSignal(request, groupRootOf(job, manager.getJob)?.group)
      const allowed = streamAccess(principalOf(request), job.id)
      const isRunning = () => manager.getJob(params.id)?.status === 'running'
      if (query.offset !== undefined) {
        const offset = Number(query.offset)
        const info = await stat(path).catch(() => null)
        if (!Number.isInteger(offset) || offset < 0 || info === null || offset > info.size) {
          set.status = 400
          return { error: 'offset must be an integer within the log' }
        }
        return createLogStreamResponse(path, signal, streamRedactor(await logSecrets()), await lineStartBefore(path, offset), isRunning, allowed)
      }
      return createLogStreamResponse(path, signal, streamRedactor(await logSecrets()), undefined, isRunning, allowed)
    })
    .get('/api/jobs/:id/live', async ({ params, query, set, request }) => {
      const head = manager.getJob(params.id)
      if (head === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      const turns = await liveTurns(manager, threadRootOf(head), typeof query.turns === 'string' ? query.turns : '')
      if (turns === null) {
        set.status = 400
        return { error: LIVE_TURNS_INVALID }
      }
      const secrets = await logSecrets()
      return createLiveStreamResponse(turns, liveSignal(request, groupRootOf(head, manager.getJob)?.group), () => streamRedactor(secrets), streamAccess(principalOf(request), head.id))
    })
    .get('/api/jobs/:id/thread', async ({ params, query, set, request }) => {
      const job = manager.getJob(params.id)
      if (job === undefined || job.deletedAt !== undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      const rootId = threadRootOf(job)
      const threadHead = manager.getJob(rootId)
      const isChat = job.purpose === 'chat' || threadHead?.purpose === 'chat'
      const tree = isChat ? buildTurnTree(rootId, manager.listJobs()) : null
      const leaf = tree === null ? null : activeLeaf(tree, query.leaf) ?? newestLeaf(tree)
      const chain = tree !== null && leaf !== null ? tree.pathToLeaf(leaf) : threadChain(manager.listJobs(), rootId)
      const logSize = (await stat(manager.logPath(job.id)).catch(() => null))?.size ?? 0
      const snapshots = isChat && chatUsesBridge(job.engine, 'chat') ? await liveSnapshots(chain, manager, readLogBytes) : []
      const snapshotLog = new Map(snapshots.map((snapshot) => [snapshot.live.jobId, snapshot.log]))
      const assembled = await assembleCachedThread(chain, { logPath: (jobId) => manager.logPath(jobId), liveLog: snapshotLog })
      const strictPreview = (jobId: string) => previewStrict(threadHead, manager.getJob(jobId))
      const approvers = [...new Set(assembled.flatMap(message => message.kind === 'approval' && message.approver !== null ? [message.approver] : []))]
      const approverNames = new Map(await Promise.all(approvers.map(async id => [id, await firstNameOf(id) ?? 'the person who asked'] as const)))
      const named = assembled.map(message => message.kind === 'approval' && message.approver !== null ? { ...message, approverName: approverNames.get(message.approver)! } : message)
      const redactMessage = await messageRedactor()
      const messages = named.map(message => {
        const clean = redactMessage(message)
        return isChat && clean.role === 'assistant' ? withStrictPreview(clean, strictPreview(clean.jobId)) : clean
      })
      const turns = threadTurns(chain, messages)
      const from = heldTurnCount(typeof query.have === 'string' ? query.have : undefined, turns)
      const group = isChat ? await threadGroup(threadHead, chain, { groups, bots, jobs: manager.listJobs(), people: groupPeople, name: async id => await firstNameOf(id) ?? id }) : null
      const pathSession = tree !== null && leaf !== null ? nearestSessionId(tree, leaf) : replySessionId(chain)
      const secrets = await logSecrets()
      return {
        rootId,
        engine: job.engine,
        running: threadIsRunning(chain),
        sessionId: pathSession !== null && redactAll(pathSession, secrets) !== pathSession ? null : pathSession,
        canReply: threadHead?.group !== undefined ? await groups.get(threadHead.group) !== null : !job.workflowRunId && !toolOnlyPurpose(job.purpose) && threadHead?.askChat === undefined && (job.resumeSupported ?? engineSupportsResume(job.engine)) && pathSession !== null,
        messages: messagesFrom(messages, turns, from),
        turns,
        from,
        logSize,
        ...(tree !== null ? { versions: tree.versions, branchPoints: tree.branchPoints, leaf: leaf === null ? null : leaf } : {}),
        ...(isChat && chatUsesBridge(job.engine, 'chat') ? { live: snapshots.at(-1)?.live ?? null, lives: snapshots.map((snapshot) => snapshot.live) } : {}),
        ...(isChat && !isMember(principalOf(request)) ? { usage: await chatUsage(chain, manager, threadHead?.engine ?? job.engine) } : {}),
        ...(isChat && options.asks !== undefined && threadHead !== undefined && !hiddenThread(threadHead) ? { asks: await options.asks.asksOfChat(rootId) } : {}),
        ...(isChat ? await askThreadFields(manager, threadHead) : {}),
        ...(isChat ? { group } : {}),
        ...(isChat && options.settingsApprovals !== undefined && !isMember(principalOf(request)) ? { settingsApprovals: await chatCards(options.settingsApprovals, rootId) } : {}),
      }
    })
    .post('/api/jobs/:id/reply', async ({ params, body, set, request }) => {
      const continued = continuedReply(manager, params.id, body)
      if (isFailure(continued)) {
        set.status = continued.status
        return { error: continued.error }
      }
      if (continued !== null) body = continued.body
      const cutOff = continued?.cutOff
      const payload = body as { message?: unknown; images?: unknown } | null
      const hasImages = Array.isArray(payload?.images) && payload.images.length > 0
      const message = typeof payload?.message === 'string' ? payload.message.trim() : ''
      if (message === '' && (!hasImages || typeof payload?.message !== 'string')) {
        set.status = 400
        return { error: 'message is required' }
      }

      const parent = manager.getJob(params.id)
      if (parent === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      if (parent.workflowRunId || toolOnlyPurpose(parent.purpose)) {
        set.status = 409
        return { error: 'Use Studio to retry this workflow step with its pinned instructions' }
      }
      const rootId = threadRootOf(parent)
      if (manager.getJob(rootId)?.group === undefined && !(parent.resumeSupported ?? engineSupportsResume(parent.engine))) {
        set.status = 400
        return { error: 'engine does not support conversation resume' }
      }

      const chain = threadChain(manager.listJobs(), rootId)

      const threadHead = manager.getJob(rootId)
      const isChat = parent.purpose === 'chat' || threadHead?.purpose === 'chat'
      if (!isChat && message === '') {
        set.status = 400
        return { error: 'message is required' }
      }
      if (isChat && (await turnOfRequest(request)) !== null) {
        set.status = 403
        return { error: BOTS_ASK_ONLY }
      }
      if (threadHead?.askChat !== undefined) {
        set.status = 409
        return { error: 'Only the bot that asked writes in this thread.' }
      }
      if (threadHead?.group !== undefined) {
        if (message.length > ITEM_MAX) {
          set.status = 400
          return { error: GROUP_MESSAGE_TOO_LONG }
        }
        const payload = body as { from?: unknown; images?: unknown } | null
        const refusal = payload?.from !== undefined ? GROUP_NO_EDITS : Array.isArray(payload?.images) && payload.images.length > 0 ? GROUP_NO_IMAGES : null
        const group = refusal === null ? await groups.get(threadHead.group) : null
        const speakers = group === null ? [] : speakersFor({ text: message, bots: await groupCast(group, bots), lead: group.lead, lastSpeaker: lastSpeaker(chain) }).speakers
        if (refusal !== null || group === null || speakers.length === 0) {
          set.status = 409
          return { error: refusal ?? (group === null ? GROUP_REMOVED : NO_BOT_AWAKE) }
        }
        const viewer = principalOf(request)
        const item = await queue.add(rootId, message, viewer.via === 'open' ? null : viewer.userId, queuedMode(body, viewer))
        options.onQueued?.(rootId)
        set.status = 202
        return { queued: true, item }
      }
      if (isChat && (threadIsRunning(chain) || updateHeld())) {
        const branching = (body as { from?: unknown } | null)?.from ?? cutOff
        if (branching !== undefined) {
          set.status = threadIsRunning(chain) ? 409 : 503
          return { error: threadIsRunning(chain) ? 'Wait for the reply to finish' : UPDATING }
        }
        const queuedText = await imagePathsAsText(message, payload, memberDropsFolder(request))
        if (isFailure(queuedText)) {
          set.status = queuedText.status
          return { error: queuedText.error }
        }
        if (queuedText === '') {
          set.status = 400
          return { error: 'message is required' }
        }
        const viewer = principalOf(request)
        const sender = viewer.via === 'open' ? null : viewer.userId
        const mode = queuedMode(body, viewer)
        const running = updateHeld() ? undefined : chain.findLast(job => job.status === 'running')
        const live = running !== undefined && slipsIn({ running, sender, mode, ai: askedAi(body) })
        const queued = await queue.add(rootId, queuedText, sender, mode, askedAi(body), live)
        const sent = live && manager.sendControl(running.id, { type: 'message', id: queued.id, text: queuedText })
        if (sent) for (const ask of await options.asks?.asksOfChat(rootId) ?? []) for (const { requestId } of ask.permissions) manager.sendControl(ask.turn, { type: 'permission', requestId, decision: 'deny' })
        const item = live && !sent ? (await queue.remove(rootId, queued.id), await queue.add(rootId, queuedText, sender, mode, askedAi(body))) : queued
        set.status = 202
        return { queued: true, item }
      }
      if (updateHeld()) {
        set.status = 503
        return { error: UPDATING }
      }
      const tree = isChat ? buildTurnTree(rootId, manager.listJobs()) : null
      const placement = tree === null ? { prevTurnId: undefined, versionOf: undefined, branchFrom: undefined, rootless: undefined } as Placement : placeReply(tree, body as Record<string, unknown>)
      if (isFailure(placement)) {
        set.status = placement.status
        return { error: placement.error }
      }
      const ai = isChat ? askedAi(body) : undefined
      const crossing = tree !== null && ai !== undefined && switchesFamily(tree, placement.prevTurnId, ai)
      const resume = tree === null ? { sessionId: replySessionId(chain) } : crossing ? { sessionId: nearestSessionId(tree, placement.prevTurnId!) } : await resumeForPlacement(manager, tree, placement)
      if (isFailure(resume)) {
        set.status = resume.status
        return { error: resume.error }
      }
      const sessionId = resume.sessionId
      if (sessionId === null && placement.rootless !== true && !crossing && cutOff === undefined) {
        set.status = 400
        return { error: 'job has no session id to resume yet' }
      }
      const chatRoot = isChat ? threadHead : undefined
      const replyEngine = ai === undefined ? parent.engine : baseEngine(ai)
      let replyImages: BridgeImage[] = []
      let replyTokens: string[] = []
      if (isChat && chatUsesBridge(replyEngine, 'chat')) {
        const resolved = await resolveChatImages(body as Record<string, unknown>, memberDropsFolder(request))
        if (isFailure(resolved)) {
          set.status = resolved.status
          return { error: resolved.error }
        }
        replyImages = resolved.images
        replyTokens = resolved.tokens
      }
      const replyText = isChat && !chatUsesBridge(replyEngine, 'chat') ? await imagePathsAsText(message, payload, memberDropsFolder(request)) : message
      if (isFailure(replyText)) {
        set.status = replyText.status
        return { error: replyText.error }
      }
      if (replyText === '' && replyImages.length === 0) {
        set.status = 400
        return { error: 'message is required' }
      }
      const newest = chain[chain.length - 1]
      const payloadModel = typeof (body as { model?: unknown } | null)?.model === 'string' ? String((body as { model: string }).model).trim() : ''
      if (payloadModel.length > MAX_MODEL_LENGTH) {
        set.status = 400
        return { error: 'model too long' }
      }
      const payloadMode = (body as { permissionMode?: unknown } | null)?.permissionMode
      if (payloadMode !== undefined && !CHAT_PERMISSION_MODES.includes(payloadMode as ChatPermissionMode)) {
        set.status = 400
        return { error: 'permissionMode must be one of settings, ask, acceptEdits, plan or bypass' }
      }
      const viewer = principalOf(request)
      const member = isMember(viewer)
      const sameFamily = ai === undefined || familyOf(ai) === familyOf(ranOnOf(newest ?? parent))
      const model = !sameFamily ? null : payloadModel !== '' && !member ? payloadModel : newest?.model ?? parent.model
      const askedMode = member ? undefined : payloadMode as ChatPermissionMode | undefined
      const permissionMode = isChat ? (askedMode ?? newest?.permissionMode ?? 'settings') : askedMode
      const memory = isChat ? await chatMemory(manager, chatRoot?.project, rootId, chatRoot?.bot ?? SHIKIDAN_BOT_ID, chatRoot?.owner) : {}
      const draftInput = (body as { draft?: unknown } | null)?.draft
      const draftRefused = isChat && draftInput !== undefined ? await personalBotRefusal(viewer, draftInput, createBotStore()) : null
      if (draftRefused !== null) {
        set.status = draftRefused.status
        return { error: draftRefused.error }
      }
      const draftBot = isChat && draftInput !== undefined ? await validateBotInput(draftInput, { id: 'draft', ownerId: viewer.userId ?? 'owner', role: viewer.role }, createBotStore()) : undefined
      if (draftBot !== undefined && botInputFailed(draftBot)) {
        set.status = draftBot.status
        return { error: draftBot.error }
      }
      const testRole = draftBot === undefined ? undefined : member ? viewer.role : testRoleOf((body as { role?: unknown } | null)?.role, draftBot)
      if (testRole === null) {
        set.status = 400
        return { error: NOT_SHARED_ROLE }
      }
      const earlier = isChat ? await queue.take(rootId) : []
      const queuedActor = queuedTextActor(earlier.length === 0 ? [] : [...earlier.map(item => item.by), viewer.via === 'open' ? null : viewer.userId], threadHead === undefined ? null : ownerOf(threadHead, firstAdminNow()))
      const sentMode = mostGuardedMode([...earlier.map(item => item.mode), askedMode])
      const prompt = [...earlier.map((item) => item.text), replyText].filter(Boolean).join('\n\n')
      const created = manager.createJob(
        {
          ...(draftBot === undefined ? {} : { draftBot }),
          ...(testRole === undefined ? {} : { testRole }),
          ...(isChat ? {
            purpose: 'chat' as const,
            edit: chatRoot?.edit ?? parent.edit ?? false,
            project: chatRoot?.project ?? null,
            ...memory,
          } : {}),
          engine: parent.engine,
          ...(ai === undefined ? {} : { ai }),
          ...(cutOff === undefined ? {} : { cutOff }),
          cwd: parent.cwd,
          prompt: replyImages.length > 0 ? stripImageTokens(prompt, replyTokens) : prompt,
          label: parent.label,
          parentJobId: parent.id,
          threadRoot: rootId,
          resumeSessionId: sessionId,
          ...(placement.prevTurnId === undefined ? {} : { prevTurnId: placement.prevTurnId }),
          ...(placement.versionOf === undefined ? {} : { versionOf: placement.versionOf }),
          ...(placement.branchFrom === undefined ? {} : { branchFrom: placement.branchFrom }),
          ...(resume.forkSession === true ? { forkSession: true } : {}),
          ...(resume.resumeSessionAt === undefined ? {} : { resumeSessionAt: resume.resumeSessionAt }),
          ...(parent.terminalId === null ? {} : { terminalId: parent.terminalId }),
          ...(model === null || model === undefined || model === '' ? {} : { model }),
          ...(permissionMode === undefined || permissionMode === null ? {} : { permissionMode }),
          ...(sentMode === undefined ? {} : { askedMode: sentMode }),
          ...(replyImages.length > 0 ? { images: replyImages } : {}),
          ...(parent.chatId ? { chatId: parent.chatId } : {}),
          ...(parent.chatTurn ? { chatTurn: parent.chatTurn } : {}),
          ...(parent.reason ? { reason: parent.reason } : {}),
          ...(isChat ? admittedActor(viewer.via !== 'open', threadHead?.owner, firstAdminNow(), queuedActor) : {}),
        },
        resolver,
      )
      const result = await created.catch(async (error: unknown) => {
        await queue.restore(rootId, earlier)
        throw error
      })
      if (!result.ok) {
        await queue.restore(rootId, earlier)
        set.status = result.status
        return { error: result.error }
      }
      return publicJob(result.job, await logSecrets())
    })
    .get('/api/jobs/:id/images/:n', async ({ params, set }) => {
      const job = manager.getJob(params.id)
      const index = Number(params.n)
      const image = job?.images?.[index]
      if (job === undefined || !Number.isInteger(index) || index < 0 || image === undefined) {
        set.status = 404
        return { error: 'image not found' }
      }
      const file = Bun.file(image.path)
      if (!(await file.exists())) {
        set.status = 404
        return { error: 'image not found' }
      }
      return new Response(file, { headers: { 'content-type': image.mediaType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
    })
    .get('/api/jobs/:id/commands', async ({ params, set }) => {
      const job = manager.getJob(params.id)
      if (job === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      for (const turn of threadChain(manager.listJobs(), threadRootOf(job)).reverse()) {
        const commands = await newestCommandsOfTurn(manager.logPath(turn.id), turn.status !== 'running')
        if (commands !== null) return { commands }
      }
      return { commands: [] }
    })
    .get('/api/jobs/:id/export.md', async ({ params, query, set }) => {
      const root = manager.getJob(params.id)
      if (!isChatRoot(root) || root.deletedAt !== undefined) {
        set.status = 404
        return { error: 'chat not found' }
      }
      const tree = buildTurnTree(root.id, manager.listJobs())
      const requested = typeof query.leaf === 'string' && query.leaf !== '' ? query.leaf : null
      const leaf = requested === null ? newestLeaf(tree) : activeLeaf(tree, requested)
      if (requested !== null && leaf === null) {
        set.status = 404
        return { error: 'turn not found' }
      }
      const title = redactAll(root.label, await logSecrets())
      const parts: string[] = [`# ${title}`, '']
      const redactParsed = await parsedLogRedactor()
      const asker = root.askedBy === undefined ? 'You' : await botName(root.askedBy)
      for (const turn of leaf === null ? [] : tree.pathToLeaf(leaf)) {
        if (turn.speaker === undefined) parts.push(`## ${asker}`, '', turn.prompt, '')
        else if (turn.said !== undefined) parts.push(`## ${turn.said.by === null ? 'Owner' : await firstNameOf(turn.said.by) ?? 'Someone'}`, '', turn.said.text, '')
        const log = await readRedactedLog(manager.logPath(turn.id), { ended: turn.status !== 'running' })
        const events = redactParsed(parseThread(log))
        const assistant: string[] = []
        for (const event of events) {
          if (event.kind === 'text' && event.detail.trim() !== '') assistant.push(event.detail.trim())
          else if (event.kind === 'tool') assistant.push(`- ${event.title} ${oneLine(event.detail, 160)}`)
        }
        if (assistant.length > 0) parts.push(`## ${turn.speaker === undefined ? 'Assistant' : await botName(turn.speaker)}`, '', assistant.join('\n\n'), '')
      }
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
      return new Response(`${parts.join('\n').trimEnd()}\n`, {
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `attachment; filename="${slug === '' ? 'chat' : slug}.md"`,
        },
      })
    })
    .post('/api/jobs/:id/undo', async ({ params, body, set, request }) => {
      if (notOwnChat(await turnOfRequest(request), manager.getJob(params.id), params.id)) {
        set.status = 403
        return { error: OWN_CHAT_ONLY }
      }
      const toolUseId = typeof (body as { toolUseId?: unknown } | null)?.toolUseId === 'string' ? String((body as { toolUseId: string }).toolUseId) : ''
      if (toolUseId === '') {
        set.status = 400
        return { error: 'toolUseId is required' }
      }
      const turn = manager.getJob(params.id)
      if (turn === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      const rootId = threadRootOf(turn)
      const root = manager.getJob(rootId)
      if (turn.purpose !== 'chat' && root?.purpose !== 'chat') {
        set.status = 409
        return { error: 'Only a chat edit can be undone' }
      }
      if (threadIsRunning(threadChain(manager.listJobs(), rootId))) {
        set.status = 409
        return { error: 'Wait for the reply to finish' }
      }
      return await serializeTurnUndo(turn.id, async () => {
        if ((manager.getJob(turn.id)?.undone ?? []).includes(toolUseId)) {
          set.status = 409
          return { error: UNDO_ALREADY }
        }
        const call = findEditCall(await readRedactedLog(manager.logPath(turn.id), { ended: manager.getJob(turn.id)?.status !== 'running' }), toolUseId)
        if (call === null || (call.name !== 'Edit' && call.name !== 'MultiEdit') || call.resultIsError) {
          set.status = 409
          return { error: 'Only a successful Edit or MultiEdit call can be undone' }
        }
        const filePath = typeof call.input.file_path === 'string' && call.input.file_path !== '' ? call.input.file_path : ''
        if (filePath === '') {
          set.status = 409
          return { error: UNDO_UNSUPPORTED }
        }
        const absolute = resolve(turn.cwd, filePath)
        let realFile: string
        let realCwd: string
        try {
          realFile = await realpath(absolute)
          realCwd = await realpath(turn.cwd)
        } catch {
          set.status = 409
          return { error: UNDO_CHANGED }
        }
        if (realFile !== realCwd && !realFile.startsWith(`${realCwd}/`)) {
          set.status = 403
          return { error: 'This edit is outside the chat folder' }
        }
        const outcome = undoEditContent(await readFile(realFile, 'utf8'), call.name, call.input)
        if ('error' in outcome) {
          set.status = outcome.status
          return { error: outcome.error }
        }
        await writeFile(realFile, outcome.content)
        await manager.updateJob(turn.id, { undone: [...(manager.getJob(turn.id)?.undone ?? []), toolUseId] })
        return { ok: true }
      })
    })
    .get('/api/jobs/:id/queue', ({ params, set }) => {
      const job = manager.getJob(params.id)
      if (job === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      return { items: queue.list(threadRootOf(job)) }
    })
    .delete('/api/jobs/:id/queue/:itemId', async ({ params, set, request }) => {
      const job = manager.getJob(params.id)
      if (notOwnChat(await turnOfRequest(request), job, params.id)) {
        set.status = 403
        return { error: OWN_CHAT_ONLY }
      }
      const root = job === undefined ? undefined : manager.getJob(threadRootOf(job))
      if (root?.group !== undefined) {
        const principal = principalOf(request)
        const item = queue.list(root.id).find(entry => entry.id === params.itemId)
        const group = await groups.get(root.group)
        if (staleOpen(request)) return hidden(set)
        const sender = item?.by === principal.userId && group !== null && canUseGroup(principal, group)
        if (item !== undefined && principal.via !== 'open' && (principal.via === 'turn' || (principal.role !== 'admin' && !sender))) {
          set.status = 403
          return { error: SENDER_ONLY }
        }
      }
      if (job === undefined || !(await queue.remove(threadRootOf(job), params.itemId))) {
        set.status = 404
        return { error: 'queued message not found' }
      }
      return { ok: true }
    })
    .post('/api/jobs/:id/land', async ({ params, set }) => {
      if (updateHeld()) {
        set.status = 503
        return { error: UPDATING }
      }
      const result = await manager.landJob(params.id)
      if (!result.ok) {
        set.status = result.status
        return { error: result.error, ...(result.files === undefined ? {} : { files: result.files }) }
      }
      const landed = await manager.updateJob(params.id, { landedAt: Date.now() })
      if (landed?.chatId) await options.attention?.resolve(attentionKey.needs(landed.chatId))
      return { landed: result.landed, base: result.base }
    })
    .post('/api/jobs/:id/reviewed', async ({ params, set }) => {
      const result = await manager.markReviewed(params.id)
      if (!result.ok) {
        set.status = result.status
        return { error: result.error }
      }
      return publicJob(result.job, await logSecrets())
    })
    .post('/api/jobs/:id/permission', async ({ params, body, set, request }) => {
      if ((await turnOfRequest(request)) !== null) {
        set.status = 403
        return { error: PEOPLE_ONLY }
      }
      const payload = body as { requestId?: unknown; decision?: unknown } | null
      const requestId = typeof payload?.requestId === 'string' ? payload.requestId : ''
      const decision = payload?.decision
      if (requestId === '' || (decision !== 'allow_once' && decision !== 'allow_always' && decision !== 'deny')) {
        set.status = 400
        return { error: 'requestId and a decision of allow_once, allow_always or deny are required' }
      }
      const job = manager.getJob(params.id)
      if (job === undefined) {
        set.status = 404
        return { error: 'job not found' }
      }
      const pending = job.status === 'running' ? pendingPermission(await readRedactedLog(manager.logPath(params.id), { ended: false }), requestId) : null
      if (pending === null) {
        set.status = 409
        return { error: 'This reply is no longer waiting' }
      }
      if (decision === 'allow_always' && pending.toolName.startsWith(APP_TOOL_PREFIX)) {
        set.status = 409
        return { error: 'Connector and MCP tools are allowed one use at a time.' }
      }
      if (!manager.sendControl(params.id, { type: 'permission', requestId, decision })) {
        set.status = 409
        return { error: 'This reply is no longer waiting' }
      }
      await options.attention?.resolve(attentionKey.permission(params.id, requestId))
      return { ok: true }
    })
    .post('/api/jobs/:id/read', async ({ params, set, request }) => {
      if ((await turnOfRequest(request)) !== null) {
        set.status = 403
        return { error: PEOPLE_ONLY }
      }
      const root = manager.getJob(params.id)
      if (!isChatRoot(root)) {
        set.status = 404
        return { error: 'chat not found' }
      }
      const unread = unreadFailures(manager.listJobs(), root.id)
      const at = Date.now()
      for (const job of unread) await manager.updateJob(job.id, { stoppedAt: at })
      await options.attention?.resolve(attentionKey.needs(root.id))
      return { read: unread.length }
    })
    .post('/api/jobs/:id/kill', async ({ params, set, request }) => {
      const principal = principalOf(request)
      const job = manager.getJob(params.id)
      if (stopsUnseen(principal) && (job === undefined || !(await reads(principal, job)))) {
        if (job?.status === 'running') await stopTurn(params.id)
        return { ok: true }
      }
      if (job?.status === 'failed' && job.purpose !== 'chat' && job.stoppedAt === undefined) {
        await manager.updateJob(job.id, { stoppedAt: Date.now() })
        return { ok: true }
      }
      const result = await stopTurn(params.id)
      if (!result.ok) {
        set.status = result.status
        return { error: result.error }
      }
      return { ok: true }
    })
}
