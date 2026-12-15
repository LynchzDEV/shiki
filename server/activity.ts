import { showHiddenChars } from './hidden-chars'
import { isLogEvent } from './log-events'

export type ActivityKind = 'tool' | 'text' | 'thinking' | 'result' | 'error' | 'permission' | 'approval' | 'user'

export type ApprovalState = 'pending' | 'posted' | 'skipped' | 'failed' | 'unknown' | 'expired' | 'test'
export type ApprovalDetail = { approvalId: string; app: string; title: string; target: string; text: string; editable: boolean; editFields: string[]; fields: Record<string, string>; hasHidden: Record<string, true>; approver: string | null; tool: string; input: string; test: boolean; state: ApprovalState; error?: string }

export type PermissionState = 'pending' | 'allow_once' | 'allow_always' | 'deny' | 'cancelled'

export type ActivityEvent = {
  ts?: number
  kind: ActivityKind
  title: string
  detail: string
  toolUseId?: string
  input?: string
  result?: string
  resultIsError?: boolean
  replyResult?: true
  partial?: true
  requestId?: string
  toolName?: string
  description?: string
  command?: string | null
  target?: string | null
  plan?: string | null
  suppressAlways?: boolean
  state?: PermissionState
  approval?: ApprovalDetail
}

export const DEFAULT_ACTIVITY_MAX = 50
export const TEXT_PREVIEW_CHARS = 80
export const DETAIL_PREVIEW_CHARS = 60
export const ACTIVITY_THROTTLE_MS = 2_000
export const FULL_TEXT = -1

const TOOL_DETAIL_KEYS: Record<string, readonly string[]> = {
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  Write: ['file_path'],
  Read: ['file_path'],
  NotebookEdit: ['notebook_path', 'file_path'],
  Bash: ['description', 'command'],
  Grep: ['pattern'],
  Glob: ['pattern'],
  Task: ['description'],
  Agent: ['description'],
  WebFetch: ['url'],
  WebSearch: ['query'],
}

const GENERIC_DETAIL_KEYS: readonly string[] = [
  'description',
  'file_path',
  'notebook_path',
  'path',
  'command',
  'pattern',
  'url',
  'query',
]

type Limits = { text: number; result: number; full: boolean }

const TICKER_LIMITS: Limits = { text: TEXT_PREVIEW_CHARS, result: DETAIL_PREVIEW_CHARS, full: false }
const THREAD_LIMITS: Limits = { text: FULL_TEXT, result: FULL_TEXT, full: true }

type ToolResult = { text: string; isError: boolean }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function oneLine(value: string, max: number): string {
  const flat = value.replace(/\s+/gu, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

// Full mode keeps newlines — a transcript row is prose, not a ticker line.
function clip(value: string, max: number): string {
  return max < 0 ? value.trim() : oneLine(value, max)
}

function readTimestamp(raw: Record<string, unknown>): number | undefined {
  const candidate = raw.ts ?? raw.timestamp
  if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate
  if (typeof candidate === 'string') {
    const parsed = Date.parse(candidate)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function withTs(event: ActivityEvent, ts: number | undefined): ActivityEvent {
  return ts === undefined ? event : { ...event, ts }
}

function firstStringValue(input: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return ''
}

export function toolDetail(name: string, input: unknown): string {
  if (!isRecord(input)) return ''
  const preferred = TOOL_DETAIL_KEYS[name]
  const chosen =
    (preferred === undefined ? '' : firstStringValue(input, preferred)) ||
    firstStringValue(input, GENERIC_DETAIL_KEYS) ||
    firstStringValue(input, Object.keys(input))
  return oneLine(chosen, DETAIL_PREVIEW_CHARS)
}

export function formatToolInput(input: unknown): string {
  if (input === undefined) return ''
  try {
    return JSON.stringify(input, null, 2) ?? ''
  } catch {
    return ''
  }
}

function toolEvent(block: Record<string, unknown>, limits: Limits): ActivityEvent | null {
  const name = asString(block.name)
  if (name === '') return null
  const base: ActivityEvent = { kind: 'tool', title: name, detail: toolDetail(name, block.input) }
  if (!limits.full) return base
  const toolUseId = asString(block.id)
  const input = formatToolInput(block.input)
  return {
    ...base,
    ...(toolUseId === '' ? {} : { toolUseId }),
    ...(input === '' ? {} : { input }),
  }
}

function assistantEvents(message: unknown, ts: number | undefined, limits: Limits): ActivityEvent[] {
  if (!isRecord(message)) return []
  const content = message.content
  if (!Array.isArray(content)) return []

  const events: ActivityEvent[] = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type === 'tool_use') {
      const event = toolEvent(block, limits)
      if (event !== null) events.push(withTs(event, ts))
      continue
    }
    if (block.type === 'thinking') {
      const detail = clip(asString(block.thinking), limits.text)
      if (detail === '') continue
      events.push(withTs({ kind: 'thinking', title: 'THINKING', detail }, ts))
      continue
    }
    if (block.type === 'text') {
      const detail = clip(asString(block.text), limits.text)
      if (detail === '') continue
      events.push(withTs({ kind: 'text', title: 'TEXT', detail }, ts))
    }
  }
  return events
}

function resultEvent(raw: Record<string, unknown>, ts: number | undefined, limits: Limits): ActivityEvent[] {
  const failed = raw.is_error === true || asString(raw.subtype).includes('error')
  const detail = clip(asString(raw.result) || asString(raw.subtype), limits.result)
  return [withTs({ kind: failed ? 'error' : 'result', title: failed ? 'ERROR' : 'RESULT', detail, ...(raw.replyResult === true && asString(raw.result).trim() !== '' ? { replyResult: true as const } : {}) }, ts)]
}

function codexEvents(msg: Record<string, unknown>, ts: number | undefined, limits: Limits): ActivityEvent[] {
  const type = asString(msg.type)
  if (type === 'agent_message' || type === 'agent_reasoning') {
    const detail = clip(asString(msg.message) || asString(msg.text), limits.text)
    return detail === '' ? [] : [withTs({ kind: 'text', title: 'TEXT', detail }, ts)]
  }
  if (type === 'exec_command_begin') {
    const command = Array.isArray(msg.command) ? msg.command.map(asString).join(' ') : asString(msg.command)
    return [withTs({ kind: 'tool', title: 'Bash', detail: oneLine(command, DETAIL_PREVIEW_CHARS) }, ts)]
  }
  if (type === 'error') {
    return [withTs({ kind: 'error', title: 'ERROR', detail: oneLine(asString(msg.message), DETAIL_PREVIEW_CHARS) }, ts)]
  }
  return []
}

function isCodexAssistantItem(item: unknown): boolean {
  return isRecord(item) && item.type === 'agent_message'
}

function codexItemEvents(item: unknown, ts: number | undefined, limits: Limits): ActivityEvent[] {
  if (!isRecord(item)) return []
  const type = asString(item.type)
  if (isCodexAssistantItem(item)) {
    const detail = clip(asString(item.text), limits.text)
    return detail === '' ? [] : [withTs({ kind: 'text', title: 'TEXT', detail }, ts)]
  }
  if (type === 'error') {
    const detail = clip(asString(item.message), limits.result)
    return [withTs({ kind: 'error', title: 'ERROR', detail }, ts)]
  }
  if (type === 'mcp_tool_call') return [withTs(codexToolEvent(item, limits), ts)]
  return []
}

function codexToolEvent(item: Record<string, unknown>, limits: Limits): ActivityEvent {
  const name = `mcp__${asString(item.server)}__${asString(item.tool)}`
  const base: ActivityEvent = { kind: 'tool', title: name, detail: toolDetail(name, item.arguments) }
  if (!limits.full) return base
  const failure = isRecord(item.error) ? asString(item.error.message) : asString(item.error)
  const textParts = isRecord(item.result) && Array.isArray(item.result.content) ? item.result.content.filter(block => isRecord(block) && block.type === 'text') : []
  const input = formatToolInput(item.arguments)
  return { ...base, toolUseId: asString(item.id), ...(input === '' ? {} : { input }), result: failure === '' ? toolResultText(textParts).trim() : failure, resultIsError: failure !== '' || item.status === 'failed' }
}

function eventsFrom(raw: Record<string, unknown>, limits: Limits): ActivityEvent[] {
  const ts = readTimestamp(raw)
  const type = asString(raw.type)
  if (type === 'assistant') return assistantEvents(raw.message, ts, limits)
  if (type === 'result') return resultEvent(raw, ts, limits)
  if (type === 'item.completed') return codexItemEvents(raw.item, ts, limits)
  if (isRecord(raw.msg)) return codexEvents(raw.msg, ts, limits)
  return []
}

const PERMISSION_STATES: readonly PermissionState[] = ['pending', 'allow_once', 'allow_always', 'deny', 'cancelled']

function permissionTarget(input: Record<string, unknown>): string | null {
  for (const key of ['file_path', 'notebook_path', 'path'] as const) {
    const value = input[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return null
}

export function permissionRequestEvent(raw: Record<string, unknown>): ActivityEvent | null {
  const requestId = asString(raw.requestId)
  if (requestId === '') return null
  const input = isRecord(raw.input) ? raw.input : {}
  const toolName = asString(raw.toolName)
  const command = typeof input.command === 'string' ? input.command : null
  const plan = toolName === 'ExitPlanMode' && typeof input.plan === 'string' ? input.plan : null
  return {
    kind: 'permission',
    title: asString(raw.title) || `Claude wants to use ${toolName}`,
    detail: asString(raw.description),
    requestId,
    ...(toolName === '' ? {} : { toolName }),
    command,
    target: command === null ? permissionTarget(input) : null,
    plan,
    suppressAlways: raw.suppressAlways === true,
    state: 'pending',
  }
}

const APPROVAL_STATES: ApprovalState[] = ['posted', 'skipped', 'failed', 'unknown', 'expired', 'test']
const stringMap = (value: unknown): Record<string, string> => isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {}

export function approvalEvent(raw: Record<string, unknown>): ActivityEvent | null {
  const approvalId = asString(raw.approvalId)
  if (approvalId === '') return null
  const title = asString(raw.title)
  const hasHidden = Object.fromEntries(Object.keys(isRecord(raw.hasHidden) ? raw.hasHidden : {}).map(key => [key, true as const]))
  const approval: ApprovalDetail = { approvalId, app: asString(raw.app), title, target: asString(raw.target), text: asString(raw.text), editable: raw.editable === true, editFields: Array.isArray(raw.editFields) ? raw.editFields.filter((field): field is string => typeof field === 'string') : [], fields: stringMap(raw.fields), hasHidden, approver: typeof raw.approver === 'string' ? raw.approver : null, tool: asString(raw.tool), input: isRecord(raw.input) ? formatToolInput(raw.input) : '', test: raw.test === true, state: 'pending' }
  return { kind: 'approval', title: showHiddenChars(title), detail: showHiddenChars(approval.text), approval }
}

export function resolveApprovalEvent(events: ActivityEvent[], raw: Record<string, unknown>): void {
  const approvalId = asString(raw.approvalId)
  const state = asString(raw.state) as ApprovalState
  if (approvalId === '' || !APPROVAL_STATES.includes(state)) return
  const index = events.findLastIndex(event => event.approval?.approvalId === approvalId)
  if (index < 0) return
  const before = events[index]!.approval!
  const fields = isRecord(raw.fields) ? stringMap(raw.fields) : before.fields
  const text = typeof raw.text === 'string' ? raw.text : before.text
  events[index] = { ...events[index]!, detail: showHiddenChars(text), approval: { ...before, state, text, fields, ...(typeof raw.error === 'string' ? { error: raw.error } : {}) } }
}

export function resolvePermissionEvent(events: ActivityEvent[], raw: Record<string, unknown>): void {
  const requestId = asString(raw.requestId)
  const decision = asString(raw.decision) as PermissionState
  if (requestId === '' || !PERMISSION_STATES.includes(decision) || decision === 'pending') return
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.kind !== 'permission' || event.requestId !== requestId) continue
    events[index] = { ...event, state: decision }
    return
  }
}

function withoutBase64(block: Record<string, unknown>): Record<string, unknown> {
  const { source } = block
  if (!isRecord(source) || typeof source.data !== 'string') return block
  const { data: _data, ...rest } = source
  return { ...block, source: rest }
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
      continue
    }
    if (!isRecord(block)) continue
    const text = asString(block.text)
    parts.push(text === '' ? (formatToolInput(withoutBase64(block)) || '') : text)
  }
  return parts.join('\n')
}

function collectToolResults(raw: Record<string, unknown>, into: Map<string, ToolResult>): void {
  const message = raw.message
  if (!isRecord(message)) return
  const content = message.content
  if (!Array.isArray(content)) return
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'tool_result') continue
    const id = asString(block.tool_use_id)
    if (id === '') continue
    into.set(id, { text: toolResultText(block.content).trim(), isError: block.is_error === true })
  }
}

function attachToolResult(event: ActivityEvent, results: Map<string, ToolResult>): ActivityEvent {
  if (event.kind !== 'tool' || event.toolUseId === undefined) return event
  const found = results.get(event.toolUseId)
  if (found === undefined) return event
  return { ...event, result: found.text, resultIsError: found.isError }
}

type PendingPartial = { text: string; thinking: boolean }

const NO_PENDING: PendingPartial = { text: '', thinking: false }

function applyStreamEvent(pending: PendingPartial, event: unknown): PendingPartial {
  if (!isRecord(event)) return pending
  const type = asString(event.type)
  if (type === 'content_block_start') {
    return isRecord(event.content_block) && event.content_block.type === 'thinking' ? { ...pending, thinking: true } : pending
  }
  if (type === 'content_block_stop') return { ...pending, thinking: false }
  if (type === 'content_block_delta' && isRecord(event.delta) && event.delta.type === 'text_delta') {
    return { ...pending, text: pending.text + asString(event.delta.text) }
  }
  return pending
}

function pendingEvents(pending: PendingPartial): ActivityEvent[] {
  const events: ActivityEvent[] = []
  if (pending.thinking) events.push({ kind: 'thinking', title: 'THINKING', detail: '', partial: true })
  if (pending.text !== '') events.push({ kind: 'text', title: 'TEXT', detail: pending.text, partial: true })
  return events
}

function parseStream(logText: string, max: number, limits: Limits): ActivityEvent[] {
  const events: ActivityEvent[] = []
  const results = new Map<string, ToolResult>()
  let pending = NO_PENDING
  for (const line of logText.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    if (limits.full && asString(parsed.type) === 'user') {
      collectToolResults(parsed, results)
      continue
    }
    if (limits.full && asString(parsed.type) === 'stream_event') {
      pending = applyStreamEvent(pending, parsed.event)
      continue
    }
    if (isLogEvent(asString(parsed.type), 'permission_request')) {
      const request = permissionRequestEvent(parsed)
      if (request !== null) events.push(withTs(request, readTimestamp(parsed)))
      continue
    }
    if (isLogEvent(asString(parsed.type), 'permission_resolved')) {
      resolvePermissionEvent(events, parsed)
      continue
    }
    if (isLogEvent(asString(parsed.type), 'user_message')) {
      if (limits.full) events.push(withTs({ kind: 'user', title: 'YOU', detail: asString(parsed.text) }, readTimestamp(parsed)))
      continue
    }
    if (isLogEvent(asString(parsed.type), 'app_approval')) {
      const approval = approvalEvent(parsed)
      if (approval !== null) events.push(withTs(approval, readTimestamp(parsed)))
      continue
    }
    if (isLogEvent(asString(parsed.type), 'app_approval_done')) {
      resolveApprovalEvent(events, parsed)
      continue
    }
    if (limits.full && asString(parsed.type) === 'assistant') pending = NO_PENDING
    events.push(...eventsFrom(parsed, limits))
  }
  events.push(...pendingEvents(pending))
  const resolved = limits.full ? events.map((event) => attachToolResult(event, results)) : events
  if (max < 0 || resolved.length <= max) return resolved
  return resolved.slice(resolved.length - max)
}

const SUB_AGENT_TOOLS = new Set(['Agent', 'Task'])

function subAgentCallIds(event: Record<string, unknown>): string[] {
  if (event.type !== 'assistant' || (event.parent_tool_use_id ?? null) !== null || !isRecord(event.message) || !Array.isArray(event.message.content)) return []
  return event.message.content.filter(isRecord)
    .filter(block => block.type === 'tool_use' && SUB_AGENT_TOOLS.has(asString(block.name)) && asString(block.id) !== '')
    .map(block => asString(block.id))
}

export function parseJobProgress(logText: string): { turns: number; lastTool: string | null; subAgentIds: string[] } {
  let turns = 0
  let lastTool: string | null = null
  const subAgentIds: string[] = []
  for (const line of logText.split('\n')) {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(raw)) continue
    const events = eventsFrom(raw, TICKER_LIMITS)
    if (raw.type === 'assistant' ||
        (raw.type === 'item.completed' && isCodexAssistantItem(raw.item)) ||
        (isRecord(raw.msg) && ['agent_message', 'agent_reasoning'].includes(asString(raw.msg.type)))) {
      turns += 1
    }
    for (const event of events) {
      if (event.kind === 'tool') lastTool = event.title
    }
    subAgentIds.push(...subAgentCallIds(raw))
  }
  return { turns, lastTool, subAgentIds }
}

export function parseActivity(logText: string, max: number = DEFAULT_ACTIVITY_MAX): ActivityEvent[] {
  return parseStream(logText, max, TICKER_LIMITS)
}

export function lastText(log: string, source: 'assistant' | 'reply-result' = 'assistant'): string {
  return parseThread(log).findLast(event => source === 'assistant' ? event.kind === 'text' : event.replyResult === true)?.detail.trim() ?? ''
}

export function parseThread(logText: string): ActivityEvent[] {
  return parseStream(logText, FULL_TEXT, THREAD_LIMITS)
}

export function reportedJobOutcome(logText: string): 'done' | 'failed' | null {
  let outcome: 'done' | 'failed' | null = null
  for (const line of logText.split('\n')) {
    let event: unknown
    try { event = JSON.parse(line) } catch { continue }
    if (!isRecord(event)) continue
    if (event.type === 'result') outcome = event.is_error === true || asString(event.subtype).startsWith('error') ? 'failed' : 'done'
    if (event.type === 'turn.completed') outcome = 'done'
    if (event.type === 'turn.failed' || event.type === 'error') outcome = 'failed'
  }
  return outcome
}

const SESSION_ID_HINTS = ['"session_id"', '"thread_id"'] as const

export function parseSessionId(logText: string): string | null {
  let found: string | null = null
  for (const line of logText.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    if (!SESSION_ID_HINTS.some((hint) => trimmed.includes(hint))) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const id = asString(parsed.session_id) || asString(parsed.thread_id)
    if (id !== '') found = id
  }
  return found
}

export function formatActivity(event: ActivityEvent): string {
  if (event.detail === '') return event.title
  if (event.kind === 'text') return event.detail
  return `${event.title} · ${event.detail}`
}

export function currentActivity(events: readonly ActivityEvent[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const line = formatActivity(events[index] as ActivityEvent)
    if (line !== '') return line
  }
  return null
}

export type ActivityThrottle = { ready(): boolean; remainingMs(): number }

export function createActivityThrottle(
  intervalMs: number = ACTIVITY_THROTTLE_MS,
  now: () => number = Date.now,
): ActivityThrottle {
  let last: number | null = null
  return {
    ready(): boolean {
      const at = now()
      if (last !== null && at - last < intervalMs) return false
      last = at
      return true
    },
    // How long until a throttled call would pass — the window a dropped chunk needs to be
    // revisited so a long tool pause never leaves currentActivity stuck on a stale line.
    remainingMs(): number {
      if (last === null) return 0
      return Math.max(0, intervalMs - (now() - last))
    },
  }
}
