import type { ApprovalView } from './approval-card'
import type { BotLook, BotsFeed, Power } from './bot-picker'
import { parseInput, readableTarget, toolCard, type ToolCard } from './tool-cards'
import { shownDropName } from '../server/drop-name'
import type { SettingsCardView } from './settings-card'

export type PermissionState = 'pending' | 'allow_once' | 'allow_always' | 'deny' | 'cancelled'

export type PermissionView = { requestId: string; toolName: string; title: string; description: string; command: string | null; target: string | null; plan: string | null; suppressAlways: boolean; state: PermissionState }

export type ChatPermissionChoice = 'settings' | 'ask' | 'acceptEdits' | 'plan' | 'bypass'

const CHAT_MODES: ChatPermissionChoice[] = ['settings', 'ask', 'acceptEdits', 'plan', 'bypass']

export function chatModeChoice(root: string, read: (key: string) => string | null): ChatPermissionChoice {
  const value = read(`skd.chat.mode.${root}`)
  return CHAT_MODES.find(mode => mode === value) ?? 'settings'
}

export type ChatCommand = { name: string; description: string; argumentHint: string }

export function slashQuery(value: string): string | null {
  return /^\/[\w-]*$/.test(value) ? value.slice(1).toLowerCase() : null
}

export function filterSlashCommands(commands: readonly ChatCommand[], query: string): ChatCommand[] {
  const prefix = query.toLowerCase()
  return commands.filter(command => command.name.toLowerCase().startsWith(prefix))
}

export function mentionToken(value: string, caret: number, names: readonly string[] = []): string | null {
  const before = value.slice(0, caret)
  const match = /(?:^|\s)@([\p{L}\p{M}\p{N}_./-]*)$/u.exec(before)
  if (match !== null) return match[1] ?? ''
  const spaced = /(?:^|\s)@([^\n@]+)$/u.exec(before)?.[1]
  return spaced !== undefined && names.some(name => name.toLowerCase().startsWith(spaced.toLowerCase())) ? spaced : null
}

export type ComposerPiece<M> = { text: string; mention?: M; command?: true }

export function composerPieces<M extends { insert: string }>(text: string, mentions: readonly M[], commands: readonly string[], typing = true): ComposerPiece<M>[] {
  const pieces: ComposerPiece<M>[] = []
  const lower = text.toLowerCase()
  const names = [...mentions].sort((left, right) => right.insert.length - left.insert.length)
  const command = /^\/([\w-]+)(?=\s|$)/.exec(text)
  let at = command !== null && commands.includes(command[1]!) ? command[0].length : 0
  if (at > 0) pieces.push({ text: text.slice(0, at), command: true })
  let plain = at
  for (; at < text.length; at += 1) {
    if (text[at] !== '@' || (at > 0 && !/[\s(]/.test(text[at - 1]!))) continue
    const mention = names.find(({ insert }) => lower.startsWith(insert.toLowerCase(), at + 1) && /^($|[\s.,:;!?)])/.test(text.slice(at + 1 + insert.length)))
    if (mention === undefined || typing && names.some(({ insert }) => insert.length > mention.insert.length && insert.toLowerCase().startsWith(lower.slice(at + 1)))) continue
    if (plain < at) pieces.push({ text: text.slice(plain, at) })
    plain = at + 1 + mention.insert.length
    pieces.push({ text: text.slice(at, plain), mention })
    at = plain - 1
  }
  if (plain < text.length) pieces.push({ text: text.slice(plain) })
  return pieces
}

export type GroupMention<B> = { insert: string; bot?: B }

const mentionFits = (name: string, query: string): boolean => {
  const typed = query.trimEnd().toLowerCase()
  return name.toLowerCase().startsWith(typed) || name.toLowerCase().split(/\s+/).some(word => word.startsWith(typed))
}

export function botMentions<B extends { name: string }>(bots: readonly B[], query: string): GroupMention<B>[] {
  return bots.map(bot => ({ insert: bot.name, bot })).filter(entry => mentionFits(entry.insert, query))
}

export function groupMentions<B extends { name: string }>(bots: readonly B[], query: string): GroupMention<B>[] {
  return [...(mentionFits('everyone', query) ? [{ insert: 'everyone' }] : []), ...botMentions(bots, query)]
}

export function mentionMarks(path: string, query: string): number[] {
  if (query === '') return []
  const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const contiguous = base.indexOf(query.toLowerCase())
  if (contiguous >= 0) {
    const start = path.length - base.length + contiguous
    return Array.from({ length: query.length }, (_, index) => start + index)
  }
  const inPath = path.toLowerCase().indexOf(query.toLowerCase())
  if (inPath >= 0) return Array.from({ length: query.length }, (_, index) => inPath + index)
  const marks: number[] = []
  let cursor = 0
  for (const character of query.toLowerCase()) {
    const found = path.toLowerCase().indexOf(character, cursor)
    if (found < 0) return []
    marks.push(found)
    cursor = found + 1
  }
  return marks
}

export type ThreadMessage =
  | { role: 'user'; kind: 'prompt'; jobId: string; ts: number; text: string; images?: string[]; web?: boolean; by?: string | null }
  | { role: 'user'; kind: 'slipped'; jobId: string; text: string }
  | { role: 'system'; kind: 'skipped'; jobId: string; bots: string[] }
  | { role: 'assistant'; kind: 'thinking' | 'text'; jobId: string; text: string; partial?: true; strictPreview?: boolean }
  | { role: 'assistant'; kind: 'permission'; jobId: string } & PermissionView
  | { role: 'assistant'; kind: 'approval'; strictPreview?: boolean } & ApprovalView
  | { role: 'assistant'; kind: 'tool'; jobId: string; title: string; detail: string; input: string; result: string; resultIsError: boolean; toolUseId?: string; undone?: boolean }
  | { role: 'result'; kind: 'result'; jobId: string; text: string; isError: boolean }

export type TaskMark = { id: string; name: string; late?: true }
export type TurnJob = { task?: TaskMark; id: string; engine?: string; ranOn?: string; limit?: { resetsAt?: number }; status: string; startedAt: number; endedAt: number | null; source?: 'user' | 'agent'; stoppedAt?: number | null; versionOf?: string | null; branchFrom?: string | null; images?: { path: string }[] }
export type AgentJob = { id: string; engine: string; model: string | null; label: string; reason?: string; status: string; startedAt: number; endedAt: number | null; chatTurn?: string; chatId?: string; reviewOf: string | null; reviewedAt: number | null; landedAt?: number | null; stoppedAt?: number | null; currentActivity?: string | null; diffStat: string | null }
export type SlipMark = { text: number; cards: number; edits: number; permissions: number; approvals: number }
export type Slip = { text: string; at: SlipMark }
export type Turn = { id: string; source: 'user' | 'agent'; prompt: string; slipped?: Slip[]; text: string; tools: number; edits: string[]; steps: string[]; cards: ToolCard[]; permissions: PermissionView[]; approvals: ApprovalView[]; settings?: SettingsCardView[]; images: string[]; imagePaths?: string[]; thinking: boolean; started: number; ended: number | null; running: boolean; failed: boolean; stopped: boolean; error: string; errorDetail: string; versionOf: string | null; branchFrom: string | null; web: boolean; ranOn?: string; limit?: { resetsAt?: number }; speaker?: string; by?: string | null; skipped?: string[]; strict?: true; promptless?: true; task?: TaskMark; tasks?: string[] }
export type TeamState = 'running' | 'reviewing' | 'done' | 'landed' | 'needs-you' | 'retried' | 'stopped'
export type TeamRow = { id: string; engine: string; model: string | null; label: string; reason: string; state: TeamState; activity: string; started: number; ended: number | null }

const TITLE_MAX = 60
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const STEP_VERBS: Record<string, string> = { Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Editing', Bash: 'Running', Grep: 'Searching', Glob: 'Searching' }

export function stepText(title: string, detail: string, input = ''): string {
  return `${STEP_VERBS[title] ?? title} ${readableTarget(title, detail, parseInput(input))}`.trimEnd()
}

const firstLine = (text: string): string => text.split('\n').find(line => line !== '') ?? ''
const ASK_TOOL = 'mcp__shiki__ask_bot'
const TASK_TOOL = 'mcp__shiki__schedule_task'
const TASK_MADE = 'Made task '
const askedAway = (message: ThreadMessage): boolean => message.kind === 'tool' && message.title === ASK_TOOL && !message.result.startsWith('Not asked: ')
const madeTask = (message: ThreadMessage): string | null => message.kind === 'tool' && message.title === TASK_TOOL && !message.resultIsError ? message.result.startsWith(TASK_MADE) ? message.result.slice(TASK_MADE.length).split(' ', 1)[0]! : null : null

function openTurn(jobId: string, jobs: readonly TurnJob[], speakers: Readonly<Record<string, string>>, ts: number): Turn {
  const job = jobs.find(item => item.id === jobId)
  const speaker = speakers[jobId]
  return { id: jobId, source: job?.source === 'agent' ? 'agent' : 'user', prompt: '', text: '', tools: 0, edits: [], steps: [], cards: [], permissions: [], approvals: [], images: [], imagePaths: job?.images?.map(image => image.path), ...(job?.task === undefined ? {} : { task: job.task }), thinking: false, started: job?.startedAt ?? ts, ended: job?.endedAt ?? null, running: job?.status === 'running', failed: false, stopped: false, error: '', errorDetail: '', versionOf: job?.versionOf ?? null, branchFrom: job?.branchFrom ?? null, web: false, ranOn: job?.ranOn ?? job?.engine, ...(job?.limit === undefined ? {} : { limit: job.limit }), ...(speaker === undefined ? {} : { speaker }) }
}

function cardedCalls(thread: readonly ThreadMessage[]): Set<ThreadMessage> {
  const carded = new Set<ThreadMessage>()
  thread.forEach((message, index) => {
    if (message.kind !== 'approval') return
    const call = thread.slice(0, index).findLast(row => row.kind === 'tool' && row.jobId === message.jobId && row.title === message.tool && row.input === message.input && !carded.has(row))
    if (call !== undefined) carded.add(call)
  })
  return carded
}

export function turnsFrom(thread: readonly ThreadMessage[], jobs: readonly TurnJob[], speakers: Readonly<Record<string, string>> = {}): Turn[] {
  const turns: Turn[] = []
  const lastResults: string[] = []
  const carded = cardedCalls(thread)
  const speakerTurn = (jobId: string): Turn => {
    const last = turns[turns.length - 1]
    if (last?.id === jobId) return last
    const asker = turns.findLast(turn => turn.by !== undefined)?.by
    turns.push({ ...openTurn(jobId, jobs, speakers, 0), promptless: true, ...(asker === undefined ? {} : { by: asker }) })
    lastResults.push('')
    return turns[turns.length - 1]!
  }
  for (const message of thread) {
    if (message.kind === 'prompt') {
      const last = turns[turns.length - 1]
      const turn = last?.id === message.jobId && last.promptless ? last : openTurn(message.jobId, jobs, speakers, message.ts)
      Object.assign(turn, { prompt: message.text, images: [...(message.images ?? [])], web: message.web === true, ...(message.by === undefined ? {} : { by: message.by }) })
      delete turn.promptless
      if (turn !== last) { turns.push(turn); lastResults.push('') }
      continue
    }
    if (message.kind === 'skipped') { speakerTurn(message.jobId).skipped = message.bots; continue }
    if (speakers[message.jobId] !== undefined && turns[turns.length - 1]?.id !== message.jobId && !askedAway(message)) speakerTurn(message.jobId)
    const turn = turns[turns.length - 1]
    if (!turn || turn.id !== message.jobId || askedAway(message)) continue
    if (message.role === 'assistant' && 'strictPreview' in message && message.strictPreview === true) turn.strict = true
    turn.thinking = turn.running && message.kind === 'thinking' && message.partial === true
    const taskId = madeTask(message)
    if (taskId !== null) (turn.tasks ??= []).push(taskId)
    else if (message.kind === 'slipped') (turn.slipped ??= []).push({ text: message.text, at: { text: turn.text.length, cards: turn.cards.length, edits: turn.edits.length, permissions: turn.permissions.length, approvals: turn.approvals.length } })
    else if (message.kind === 'permission') turn.permissions.push({ requestId: message.requestId, toolName: message.toolName, title: message.title, description: message.description, command: message.command, target: message.target, plan: message.plan, suppressAlways: message.suppressAlways, state: message.state })
    else if (message.kind === 'approval') turn.approvals.push(message)
    else if (message.kind === 'text') turn.text = turn.text ? `${turn.text}\n\n${message.text}` : message.text
    else if (message.kind === 'tool' && !carded.has(message)) { turn.tools += 1; turn.steps.push(stepText(message.title, message.detail, message.input)); turn.cards.push(toolCard({ title: message.title, detail: message.detail, input: message.input, result: message.result, resultIsError: message.resultIsError, ...(message.toolUseId === undefined ? {} : { toolUseId: message.toolUseId }), undone: message.undone === true }, turn.running, turn.cards.length)); if (EDIT_TOOLS.includes(message.title) && message.detail) turn.edits.push(message.detail) }
    else if (message.kind === 'result') {
      lastResults[turns.length - 1] = message.text
      if (message.isError) { turn.failed = true; turn.errorDetail = message.text; turn.error = firstLine(message.text) }
    }
  }
  for (const job of jobs.toSorted((left, right) => left.startedAt - right.startedAt)) if (job.status === 'running' && speakers[job.id] !== undefined && !turns.some(turn => turn.id === job.id)) speakerTurn(job.id)
  turns.forEach((turn, index) => {
    const job = jobs.find(item => item.id === turn.id)
    if (job?.stoppedAt != null) { turn.stopped = true; turn.failed = false; return }
    if (turn.failed || job?.status !== 'failed') return
    turn.failed = true
    turn.errorDetail = lastResults[index] ?? ''
    turn.error = firstLine(turn.errorDetail) || 'The reply ended unexpectedly'
  })
  return turns
}

export const RECENT_TURNS = 20
export const EARLIER_STEP = 20

export function drawnStart(turnCount: number, current: number | null, revealIndex: number): number {
  const newest = Math.max(0, turnCount - RECENT_TURNS)
  const start = current === null ? newest : Math.min(current, newest)
  return revealIndex >= 0 ? Math.min(start, revealIndex) : start
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function runningLabel(turn: Turn, now: number, asking?: string): string {
  if (asking !== undefined) return `Waiting for ${asking}`
  return `${turn.text ? 'Writing' : 'Thinking'} · ${duration(now - turn.started)}`
}

export function liveStep(turn: Turn, asking?: string): string {
  if (!turn.running || asking !== undefined) return ''
  return turn.steps.at(-1) ?? ''
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
const worked = (turn: Turn, now: number): string => duration((turn.ended ?? now) - turn.started)
const distinctTargets = (cards: readonly ToolCard[]): number => new Set(cards.map(card => card.target)).size

const WEB_VERBS = new Set(['WebSearch', 'WebFetch'])

function usedLine(ran: readonly ToolCard[]): string {
  if (ran.length === 0) return ''
  if (ran.every(card => card.kind === 'read')) return `read ${count(distinctTargets(ran), 'file')}`
  if (ran.every(card => WEB_VERBS.has(card.verb))) return `searched ${count(ran.length, 'page')}`
  return `used ${count(ran.length, 'tool')}`
}

export function settledLine(cards: readonly ToolCard[]): string {
  const blocked = cards.filter(card => card.blocked !== null).length
  return ['Answered', usedLine(cards.filter(card => card.blocked === null)), blocked > 0 ? `${count(blocked, 'action')} blocked` : ''].filter(part => part !== '').join(' · ')
}

const START: SlipMark = { text: 0, cards: 0, edits: 0, permissions: 0, approvals: 0 }

export function replyParts(turn: Turn): Turn[] {
  const slips = turn.slipped ?? []
  if (slips.length === 0) return [turn]
  return [START, ...slips.map(slip => slip.at)].map((from, index) => {
    const to: Partial<SlipMark> = slips[index]?.at ?? {}
    const cards = turn.cards.slice(from.cards, to.cards)
    const part: Turn = { ...turn, text: turn.text.slice(from.text, to.text).replace(/^\n\n/, ''), cards, steps: turn.steps.slice(from.cards, to.cards), tools: cards.length, edits: turn.edits.slice(from.edits, to.edits), permissions: turn.permissions.slice(from.permissions, to.permissions), approvals: turn.approvals.slice(from.approvals, to.approvals) }
    if (index === slips.length) return part
    const { limit: _limit, settings: _settings, tasks: _tasks, ...settled } = part
    return { ...settled, running: false, thinking: false, failed: false, stopped: false, error: '', errorDetail: '' }
  })
}

export function turnStatus(turn: Turn, now: number, asking?: string): string {
  if (turn.running) return runningLabel(turn, now, asking)
  if (turn.stopped) return `Stopped after ${worked(turn, now)}`
  if (turn.failed) return turn.tools > 0 ? `Failed after ${worked(turn, now)} · used ${count(turn.tools, 'tool')}` : `Failed after ${worked(turn, now)}`
  return settledLine(turn.cards)
}

export type HeadStatus = { text: string; tone: 'live' | 'waiting' | 'settled' }

export const WAITING_FOR_OK = 'Waiting for your OK'
export const waitsForOk = (turn: Turn): boolean => turn.running && (turn.permissions.some(permission => permission.state === 'pending') || turn.approvals.some(approval => approval.state === 'pending'))

export function headStatus(turns: readonly Turn[], now: number, asking?: string, askWaiting = false): HeadStatus {
  if (askWaiting || turns.some(waitsForOk)) return { text: WAITING_FOR_OK, tone: 'waiting' }
  if (turns.some(turn => turn.running)) return { text: asking === undefined ? 'Answering…' : `Asking ${asking}…`, tone: 'live' }
  const last = turns.at(-1)
  return { text: last === undefined ? '' : turnStatus(last, now), tone: 'settled' }
}

export const TOOLS_SHOWN_INLINE = 3

export function toolFold(turn: Turn): { folded: ToolCard[]; inline: ToolCard[]; blocked: ToolCard[] } {
  const ran = turn.cards.filter(card => card.blocked === null)
  const blocked = turn.cards.filter(card => card.blocked !== null)
  if (turn.running || ran.length <= TOOLS_SHOWN_INLINE) return { folded: [], inline: ran, blocked }
  return { folded: ran, inline: [], blocked }
}

export function foldLine(turn: Turn, tools: number, now: number): string {
  return `Worked ${worked(turn, now)} · used ${count(tools, 'tool')}`
}

export const SHIKIDAN_BOT_ID = 'shikidan'
export const BOT_GONE = 'This bot is no longer available'
export type ChatBot = { id: string; name: string; description: string; look: BotLook; power: Power | null; web: boolean; unavailable: string | null; notice: string | null; listed: boolean }

const READ_ONLY = 'You can read this chat but not continue it.'
const asleep = (look: BotLook): BotLook => ({ ...look, palette: 'paper' })
const onDay = (at: string | undefined): string => {
  const time = at === undefined ? Number.NaN : Date.parse(at)
  return Number.isNaN(time) ? '' : ` on ${monthDay(time)}`
}

export function chatBot(feed: BotsFeed | null, botId: string | null | undefined, refused = false): ChatBot | null {
  if (feed === null) return null
  const id = botId ?? SHIKIDAN_BOT_ID
  const bot = feed.bots.find(entry => entry.id === id)
  if (bot?.unavailable === null && !refused) return { id, name: bot.name, description: bot.description, look: bot.look, power: bot.power, web: bot.web, unavailable: null, notice: null, listed: true }
  const preset = bot?.presetId == null ? undefined : feed.removed.find(entry => entry.id === bot.presetId)
  const deleted = bot === undefined ? feed.removed.find(entry => entry.id === id) : undefined
  const gone = bot ?? deleted ?? { name: 'Removed bot', look: { kind: 'mochi', palette: 'paper' } }
  const reason = bot?.unavailable ?? BOT_GONE
  const description = preset ? `Preset removed${onDay(preset.removedAt)}.` : deleted ? `Removed${onDay(deleted.removedAt)}.` : reason
  const notice = preset ? `${gone.name}’s preset was removed. ${READ_ONLY}` : deleted ? `${gone.name} was removed. ${READ_ONLY}` : null
  return { id, name: gone.name, description, look: asleep(gone.look), power: null, web: false, unavailable: reason, notice, listed: bot !== undefined }
}

export type SignalJob = Pick<AgentJob, 'id' | 'label' | 'status' | 'chatId' | 'startedAt' | 'landedAt' | 'stoppedAt' | 'reviewOf'>

function superseded(job: SignalJob, all: readonly SignalJob[]): boolean {
  return all.some(other => other.id !== job.id && other.chatId === job.chatId && other.label === job.label && other.startedAt > job.startedAt)
}

function stateOf(job: SignalJob, all: readonly SignalJob[]): TeamState {
  if (job.status === 'running') return 'running'
  if (job.stoppedAt) return 'stopped'
  if (job.status === 'failed') return superseded(job, all) ? 'retried' : 'needs-you'
  if (job.landedAt) return 'landed'
  if (all.some(other => other.reviewOf === job.id && other.status === 'running')) return 'reviewing'
  return 'done'
}

export function teamRows(jobs: readonly AgentJob[], turnId: string): TeamRow[] {
  return jobs.filter(job => job.chatTurn === turnId).map(job => ({ id: job.id, engine: job.engine, model: job.model, label: job.label, reason: job.reason ?? '', state: stateOf(job, jobs), activity: job.status === 'running' ? job.currentActivity ?? '' : '', started: job.startedAt, ended: job.endedAt }))
}

export type ChatSignal = { state: 'running' | 'needs-you' | 'landed' | null; count: number }

export function chatSignal(turnsRunning: boolean, agents: readonly SignalJob[]): ChatSignal {
  const rows = agents.map(job => stateOf(job, agents))
  const running = rows.filter(state => state === 'running').length
  if (turnsRunning || running > 0 || rows.includes('reviewing')) return { state: 'running', count: running }
  const needsYou = rows.filter(state => state === 'needs-you').length
  if (needsYou > 0) return { state: 'needs-you', count: needsYou }
  const landed = rows.filter(state => state === 'landed').length
  if (landed > 0) return { state: 'landed', count: landed }
  return { state: null, count: 0 }
}

export type AgentReport = { label: string; engine: string; outcome: string; body: string }

export function parseAgentReport(prompt: string): AgentReport | null {
  const [first = '', ...rest] = prompt.split('\n')
  const flow = /^\[workflow (.+) · ([^\]·]+)\] ?(.*)$/.exec(first)
  if (flow) {
    const [, name, outcome, tail] = flow as unknown as [string, string, string, string]
    const step = /^(.+?) is In Session\./.exec(tail)?.[1]
    return { label: step ? `${step} · ${name}` : name, engine: 'workflow', outcome, body: [tail, ...rest].join('\n').trim() }
  }
  const match = /^\[agent (.+) · (\S+)\] (.+)$/.exec(first)
  if (!match) return null
  const [, label, engine, outcome] = match as unknown as [string, string, string, string]
  return { label, engine, outcome, body: rest.join('\n').trim() }
}

const TITLE_SOURCE_MAX = 2048
const DROP_PATH = /'((?:[^']|'\\'')*\/drops\/[^/']+\/(?:[^/']|'\\'')+)'|(\/\S*\/drops\/[^/\s]+\/[^/\s]+)/g
const dropName = (_: string, quoted: string | undefined, bare: string | undefined): string => shownDropName((quoted ?? bare ?? '').replaceAll("'\\''", "'"))

export function titleFrom(prompt: string): string {
  const line = (prompt.split('\n').map(part => part.trim()).find(Boolean) ?? '').slice(0, TITLE_SOURCE_MAX).replace(DROP_PATH, dropName).trim()
  return line === '' ? 'New chat' : line.slice(0, TITLE_MAX)
}

const monthDay = (at: number): string => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })
const localDay = (value: number): number => Math.floor((value - new Date(value).getTimezoneOffset() * 60_000) / 86_400_000)

export function turnTime(at: number, now: number): string {
  const clock = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return localDay(at) === localDay(now) ? clock : `${monthDay(at)}, ${clock}`
}

export function historyDay(at: number, now: number): string {
  const days = localDay(now) - localDay(at)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return monthDay(at)
}

export type HistoryGroup = { id: string; name: string; bots: string[]; people: string[]; answering: string | null; spoke: string | null; last: { from: string | null; text: string } | null }
export type HistoryItem =
  | { kind: 'chat'; id: string; title: string; reply?: string; updatedAt: number; project: string | null; bot?: string; waiting?: boolean; waitingFor?: string; asking?: string; running: boolean; agents: SignalJob[]; owner?: string; group?: HistoryGroup }
  | { kind: 'terminal'; id: string; title: string; updatedAt: number; cwd: string; engine: string; sessionId: string | null; live: boolean; owner?: string; private?: undefined }
  | { kind: 'terminal'; id: string; title?: undefined; updatedAt: number; cwd?: undefined; engine: string; sessionId?: undefined; live: boolean; owner?: string; private: true }
  | { kind: 'claude-history'; id: string; title: string; updatedAt: number; cwd: string; bytes: number }

export type ResumeRequest = { sessionId: string; cwd: string; title: string; engine: string }
export type HistoryOpen = { chat: string } | { terminal: { id: string } | { resume: ResumeRequest } } | null

const folderName = (path: string | null): string => path ? path.replace(/\/+$/, '').split('/').pop() || path : ''
const RESUMABLE_ENGINES = new Set(['claude', 'glm'])

export function historyLabel(item: HistoryItem): string {
  if (item.kind === 'chat') return `Chat${item.project ? ` · ${folderName(item.project)}` : ''}`
  if (item.kind === 'terminal' && item.private) return `${PRIVATE_TERMINAL} · ${item.live ? 'live' : 'ended'} · ${item.engine}`
  if (item.kind === 'terminal') return `Terminal · ${item.live ? 'live' : 'ended'} · ${folderName(item.cwd)} · ${item.engine}`
  return `Claude Code · ${folderName(item.cwd)} · ${Math.max(1, Math.round(item.bytes / 1024))} KB`
}

export const PRIVATE_TERMINAL = 'Private terminal'

export function historyOpen(item: HistoryItem): HistoryOpen {
  if (item.kind === 'chat') return { chat: item.id }
  if (item.kind === 'terminal' && item.private) return null
  if (item.kind === 'claude-history') return { terminal: { resume: { sessionId: item.id, cwd: item.cwd, title: item.title, engine: 'claude' } } }
  if (item.live) return { terminal: { id: item.id } }
  if (item.sessionId === null || !RESUMABLE_ENGINES.has(item.engine)) return null
  return { terminal: { resume: { sessionId: item.sessionId, cwd: item.cwd, title: item.title, engine: item.engine } } }
}

export function historyAction(item: HistoryItem): string | null {
  if (item.kind === 'chat') return 'Continue chat'
  if (item.kind === 'terminal' && item.live) return 'Open terminal'
  return historyOpen(item) === null ? null : 'Resume in a terminal'
}

export function costText(percent: number | null, cost: number | null): string {
  if (cost === null) return ''
  return `${percent === null ? '' : ' · '}$${cost.toFixed(2)} so far`
}
