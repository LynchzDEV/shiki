import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

import type {
  CanUseTool,
  HookCallback,
  Options,
  PermissionMode,
  PermissionUpdate,
  Query,
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKUserMessage,
  SpawnOptions,
  SpawnedProcess,
} from '@anthropic-ai/claude-agent-sdk'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { APPS_SERVER, APP_TOOL_PREFIX, appsServer, preAllowedApps, runAppTool, type BridgeApps } from './apps-proxy'
import { ASK_SERVER, ASK_TOOL, ASK_TOOL_NAME, ASK_TOOL_TIMEOUT_MS, askBotCall, askToolDescription, scheduleTaskCall, TASK_TOOL, TASK_TOOL_NAME, taskToolDescription, type BridgeAsk, type BridgeTools } from './ask-bot-tool'
import { logEvent } from './log-events'
import { readProcessIdentity } from './jobs'
import { decideTool, type ToolGuard } from './tool-guard'
import { createTailWithoutSplitRun, headWithoutSplitRun } from './text-delta-redaction'

export const CHAT_PERMISSION_MODES = ['settings', 'ask', 'acceptEdits', 'plan', 'bypass'] as const
export type ChatPermissionMode = typeof CHAT_PERMISSION_MODES[number]
export const isChatPermissionMode = (value: unknown): value is ChatPermissionMode => CHAT_PERMISSION_MODES.some(mode => mode === value)
const PROMPTING_MODES = ['plan', 'ask', 'acceptEdits'] as const
export type PromptingMode = typeof PROMPTING_MODES[number]
export const promptingMode = (value: unknown): PromptingMode | undefined => PROMPTING_MODES.find(mode => mode === value)
export const mostGuardedMode = (modes: readonly unknown[]): PromptingMode | undefined => PROMPTING_MODES.find(mode => modes.includes(mode))

export type BridgeImageMedia = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

export type BridgeImage = { path: string; mediaType: BridgeImageMedia }

export type BridgeLaunch = {
  prompt: string
  images: BridgeImage[]
  resumeSessionId: string | null
  forkSession: boolean
  resumeSessionAt: string | null
  model: string | null
  permissionMode: ChatPermissionMode
  appendSystemPrompt: string
  disallowedTools: string[]
  allowedTools: string[]
  claudePath: string
  toolGuard: ToolGuard | null
  botName: string | null
  ask: BridgeAsk | null
  apps: BridgeApps | null
  neverAlways?: boolean
  settingSources?: SettingSource[]
}

export type SettingSource = 'user' | 'project' | 'local'

export type BridgePermission = { type: 'permission'; requestId: string; decision: 'allow_once' | 'allow_always' | 'deny' }
export type BridgeMessage = { type: 'message'; id: string; text: string }
export type BridgeControl = BridgePermission | BridgeMessage

const DECISIONS: readonly string[] = ['allow_once', 'allow_always', 'deny']

export function parseControl(line: string): BridgeControl | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (parsed.type === 'permission' && typeof parsed.requestId === 'string' && DECISIONS.includes(String(parsed.decision))) return { type: 'permission', requestId: parsed.requestId, decision: parsed.decision as BridgePermission['decision'] }
  if (parsed.type === 'message' && typeof parsed.id === 'string' && parsed.id !== '' && typeof parsed.text === 'string' && parsed.text.trim() !== '') return { type: 'message', id: parsed.id, text: parsed.text }
  return null
}

export type BridgeQuery = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options; tools?: BridgeTools }) => AsyncIterable<SDKMessage> & Pick<Query, 'interrupt' | 'supportedCommands' | 'getContextUsage'>

export type BridgeDeps = {
  query: BridgeQuery
  write: (line: object) => void
  controls: AsyncIterable<BridgeControl>
  readFile: (path: string) => Promise<Uint8Array>
  signal: AbortSignal
  waitMs?: (ms: number) => Promise<void>
  tools?: BridgeTools
}

export const BRIDGE_ABORT_EXIT = 143
export const PERMISSION_WAIT_MS = 10 * 60_000
const ABORT_GRACE_MS = 800
const INFO_TIMEOUT_MS = 3_000
const STDERR_TAIL_BYTES = 4_096
const DENY_MESSAGES = {
  declined: 'The user declined this in Shikidan.',
  cancelled: 'Cancelled.',
  restart: 'Shikidan restarted; approvals are unavailable for this reply',
  timeout: 'No answer within 10 minutes.',
  message: 'The user sent a new message instead of answering. Read it before trying this again.',
} as const

const SESSION_STATE_ENV = { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDE_CODE_SDK_READS_SESSION_STATE: '1' }

const PERMISSION_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk', 'auto']

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function settingsPermissionMode(configDir = process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME || homedir(), '.claude')): PermissionMode {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))
  } catch {
    return 'default'
  }
  const mode = isRecord(parsed) && isRecord(parsed.permissions) ? parsed.permissions.defaultMode : undefined
  return PERMISSION_MODES.includes(mode as PermissionMode) ? (mode as PermissionMode) : 'default'
}

export function chatModeOptions(mode: ChatPermissionMode): Pick<Options, 'permissionMode' | 'allowDangerouslySkipPermissions'> {
  if (mode === 'ask') return { permissionMode: 'default' }
  if (mode === 'acceptEdits') return { permissionMode: 'acceptEdits' }
  if (mode === 'plan') return { permissionMode: 'plan' }
  if (mode === 'bypass') return { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true }
  const fromSettings = settingsPermissionMode()
  return fromSettings === 'bypassPermissions'
    ? { permissionMode: fromSettings, allowDangerouslySkipPermissions: true }
    : { permissionMode: fromSettings }
}

export function makeSpawner(write: (line: object) => void, onStderr: (text: string) => void): (options: SpawnOptions) => SpawnedProcess {
  return (options) => {
    const child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, signal: options.signal, stdio: ['pipe', 'pipe', 'pipe'] })
    child.stderr?.on('data', (chunk: Buffer) => onStderr(chunk.toString()))
    write({ type: logEvent('child'), skd: true, pid: child.pid, startedAt: Date.now(), ...(child.pid === undefined ? null : readProcessIdentity(child.pid)) })
    return child as unknown as SpawnedProcess
  }
}

const RULE_GLOB_CHARACTERS = /[*?[]/

const FILE_WRITING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

function ruleString(toolName: string, ruleContent: string | undefined): string {
  return ruleContent === undefined ? toolName : `${toolName}(${ruleContent})`
}

export function alwaysAllowRules(toolName: string, input: Record<string, unknown>, suggestions: PermissionUpdate[] | undefined): string[] {
  const addRules = (suggestions ?? []).filter((update): update is Extract<PermissionUpdate, { type: 'addRules' }> => update.type === 'addRules').flatMap((update) => update.rules)
  if (addRules.length > 0) return addRules.map((rule) => ruleString(rule.toolName, rule.ruleContent))
  if (toolName === 'Bash' && typeof input.command === 'string') return RULE_GLOB_CHARACTERS.test(input.command) ? [] : [`Bash(${input.command})`]
  if (FILE_WRITING_TOOLS.has(toolName)) {
    for (const key of ['file_path', 'notebook_path'] as const) {
      const path = input[key]
      if (typeof path === 'string' && isAbsolute(path)) return [`Edit(/${path})`]
    }
    return []
  }
  if (toolName === 'Read' && typeof input.file_path === 'string' && isAbsolute(input.file_path)) return [`Read(/${input.file_path})`]
  return []
}

type ControlOutcome = BridgePermission | 'eof' | 'aborted' | 'timeout' | 'message'

type ControlHub = { wait(requestId: string): Promise<ControlOutcome>; nextMessage(): Promise<BridgeMessage> }

function createControlHub(controls: AsyncIterable<BridgeControl>, signal: AbortSignal): ControlHub {
  const waiters = new Map<string, (outcome: ControlOutcome) => void>()
  const buffered: BridgePermission[] = []
  const inbox: BridgeMessage[] = []
  const messageWaiters: Array<(message: BridgeMessage) => void> = []
  let ended: 'eof' | 'aborted' | null = null
  const settleAll = (outcome: 'eof' | 'aborted'): void => {
    if (ended !== null) return
    ended = outcome
    for (const resolve of waiters.values()) resolve(outcome)
    waiters.clear()
  }
  void (async () => {
    try {
      for await (const control of controls) {
        if (ended !== null) break
        if (control.type === 'message') {
          for (const resolve of waiters.values()) resolve('message')
          waiters.clear()
          const waiter = messageWaiters.shift()
          if (waiter === undefined) inbox.push(control)
          else waiter(control)
          continue
        }
        const resolve = waiters.get(control.requestId)
        if (resolve === undefined) buffered.push(control)
        else {
          waiters.delete(control.requestId)
          resolve(control)
        }
      }
      settleAll('eof')
    } catch {
      settleAll('eof')
    }
  })()
  if (signal.aborted) settleAll('aborted')
  else signal.addEventListener('abort', () => settleAll('aborted'), { once: true })
  return {
    wait(requestId) {
      const index = buffered.findIndex((control) => control.requestId === requestId)
      if (index >= 0) return Promise.resolve(buffered.splice(index, 1)[0] as BridgePermission)
      if (ended !== null) return Promise.resolve(ended)
      return new Promise((resolve) => waiters.set(requestId, resolve))
    },
    nextMessage() {
      const queued = inbox.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      return new Promise((resolve) => { messageWaiters.push(resolve) })
    },
  }
}

const BOT_TOOL_WORDS: Record<string, string> = { WebSearch: 'search the web', WebFetch: 'open a web page' }

const APP_PREFIX = 'mcp__shiki_apps__'

function appWish(short: string, input: Record<string, unknown>): string {
  const text = (key: string) => String(input[key] ?? '')
  if (short === 'slack_read_channel' || short === 'slack_read_thread') return `read Slack #${text('channel').replace(/^#/, '')}`
  if (short.startsWith('slack_')) return 'read Slack'
  if (short === 'drive_search') return 'search Google Drive'
  if (short.startsWith('drive_')) return 'read Google Drive'
  if (short.startsWith('clickup_')) return `read ClickUp ${text('task')}`
  if (short === 'github_read') return `read GitHub ${text('repo')}#${text('number')}`
  if (short.startsWith('github_')) return 'search GitHub'
  const name = short.replace(/^m_/, '')
  const split = name.indexOf('__')
  return split < 0 ? `use ${name}` : `use ${name.slice(0, split)} · ${name.slice(split + 2)}`
}

export function permissionTitle(toolName: string, input: Record<string, unknown>, botName: string | null, offered?: string): string {
  if (toolName.startsWith(APP_PREFIX)) return `${botName ?? 'Claude'} wants to ${appWish(toolName.slice(APP_PREFIX.length), input)}`
  if (botName === null) return offered ?? `Claude wants to use ${toolName}`
  if (BOT_TOOL_WORDS[toolName] !== undefined) return `${botName} wants to ${BOT_TOOL_WORDS[toolName]}`
  if (offered === undefined) return `${botName} wants to use ${toolName}`
  return offered.startsWith('Claude ') ? `${botName}${offered.slice('Claude'.length)}` : offered
}

export function createPermissionHandler(write: (line: object) => void, hub: ControlHub, waitMs: (ms: number) => Promise<void>, neverAlways = false, botName: string | null = null): CanUseTool {
  const resolved = (requestId: string, decision: string, reason?: string, rules?: string[]): void => {
    write({ type: logEvent('permission_resolved'), skd: true, requestId, decision, at: Date.now(), ...(rules === undefined ? {} : { rules }), ...(reason === undefined ? {} : { reason }) })
  }
  return (toolName, input, options) => {
    const suppressAlways = neverAlways || options.suppressAlwaysAllowRule === true
    write({
      type: logEvent('permission_request'),
      skd: true,
      requestId: options.requestId,
      at: Date.now(),
      toolUseID: options.toolUseID,
      toolName,
      title: permissionTitle(toolName, input, botName, options.title),
      description: options.description ?? '',
      decisionReason: options.decisionReason ?? '',
      suppressAlways,
      input,
    })
    return Promise.race([hub.wait(options.requestId), waitMs(PERMISSION_WAIT_MS).then((): ControlOutcome => 'timeout')]).then((outcome) => {
      if (outcome === 'eof') {
        resolved(options.requestId, 'cancelled', 'restart')
        return { behavior: 'deny', message: DENY_MESSAGES.restart }
      }
      if (outcome === 'message') {
        resolved(options.requestId, 'cancelled', 'message')
        return { behavior: 'deny', message: DENY_MESSAGES.message }
      }
      if (outcome === 'timeout') {
        resolved(options.requestId, 'cancelled', 'timeout')
        return { behavior: 'deny', message: DENY_MESSAGES.timeout }
      }
      if (outcome === 'aborted') {
        resolved(options.requestId, 'cancelled')
        return { behavior: 'deny', message: DENY_MESSAGES.cancelled, interrupt: true }
      }
      if (outcome.decision === 'deny') {
        resolved(options.requestId, 'deny')
        return { behavior: 'deny', message: DENY_MESSAGES.declined }
      }
      if (outcome.decision === 'allow_once' || suppressAlways) {
        resolved(options.requestId, 'allow_once')
        return { behavior: 'allow', updatedInput: input }
      }
      const rules = alwaysAllowRules(toolName, input, options.suggestions)
      resolved(options.requestId, 'allow_always', rules.length === 0 ? 'no-rule' : undefined, rules)
      const updates = (options.suggestions ?? []).map((update) => ({ ...update, destination: 'session' as const }))
      return updates.length > 0
        ? { behavior: 'allow', updatedInput: input, updatedPermissions: updates }
        : { behavior: 'allow', updatedInput: input }
    })
  }
}

async function raceInfo<T>(value: Promise<T>, waitMs: (ms: number) => Promise<void>, onValue: (value: T) => void): Promise<void> {
  try {
    const outcome = await Promise.race([value.then((resolved) => ({ resolved })).catch(() => null), waitMs(INFO_TIMEOUT_MS).then(() => null)])
    if (outcome !== null) onValue(outcome.resolved)
  } catch {
    // a failed info probe skips its line
  }
}

export function guardHookFor(guard: ToolGuard): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {}
    const verdict = await decideTool(guard, input.tool_name, input.tool_input)
    if (verdict.decision === 'pass') return {}
    const reason = verdict.decision === 'deny' ? verdict.reason : verdict.decision === 'ask' ? `${guard.botName} asks first for this tool.` : `Allowed for ${guard.botName}.`
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: verdict.decision, permissionDecisionReason: reason } }
  }
}

// Native Claude Code hides Grep and Glob unless they are named in allowedTools; the guard hook still decides each call.
const SEARCH_TOOLS = ['Grep', 'Glob']

function allowedToolsFor(guard: ToolGuard | null, launchAllowed: string[], shiki: string[]): string[] {
  const ask = shiki
  if (guard === null || guard.webOnly) return [...launchAllowed, ...ask]
  return [...(guard.tools.read === 'off' ? [] : SEARCH_TOOLS), ...ask]
}

const TASK_ARGS = {
  name: z.string(),
  prompt: z.string(),
  repeat: z.enum(['once', 'daily', 'weekdays', 'weekly', 'monthly']),
  time: z.string(),
  days: z.array(z.number().int()).optional(),
  day: z.number().int().optional(),
  date: z.string().optional(),
}

const toolText = (result: { text: string; isError: boolean }) => ({ content: [{ type: 'text' as const, text: result.text }], isError: result.isError })

function shikiTools(ask: BridgeAsk, tools: BridgeTools) {
  return [
    ...(ask.bots.length === 0 || tools.ask_bot === undefined ? [] : [tool(ASK_TOOL_NAME, askToolDescription(ask.bots), { bot: z.string(), question: z.string() }, async (args) => toolText(await tools.ask_bot!(args)))]),
    ...(ask.tasks !== true || tools.schedule_task === undefined ? [] : [tool(TASK_TOOL_NAME, taskToolDescription(), TASK_ARGS, async (args) => toolText(await tools.schedule_task!(args)))]),
  ]
}

function shikiToolNames(ask: BridgeAsk | null, tools: BridgeTools): string[] {
  if (ask === null) return []
  return [...(ask.bots.length === 0 || tools.ask_bot === undefined ? [] : [ASK_TOOL]), ...(ask.tasks !== true || tools.schedule_task === undefined ? [] : [TASK_TOOL])]
}

function askServer(ask: BridgeAsk, tools: BridgeTools) {
  return createSdkMcpServer({ name: ASK_SERVER, alwaysLoad: true, timeout: ASK_TOOL_TIMEOUT_MS, tools: shikiTools(ask, tools) })
}

type AppsMcp = ReturnType<typeof appsServer>

function launchOptions(launch: BridgeLaunch, abortController: AbortController, canUseTool: CanUseTool, spawnClaudeCodeProcess: (options: SpawnOptions) => SpawnedProcess, tools: BridgeTools, appsMcp: AppsMcp | null): Options {
  const shiki = shikiToolNames(launch.ask, tools)
  const server = launch.ask === null || shiki.length === 0 ? null : askServer(launch.ask, tools)
  const guarded = launch.toolGuard !== null && launch.toolGuard.webOnly !== true
  const servers = { ...(server === null ? {} : { [ASK_SERVER]: server }), ...(appsMcp === null ? {} : { [APPS_SERVER]: appsMcp }) }
  return {
    ...(Object.keys(servers).length === 0 ? {} : { mcpServers: servers }),
    ...(guarded ? { strictMcpConfig: true } : {}),
    ...(launch.resumeSessionId === null ? {} : { resume: launch.resumeSessionId }),
    forkSession: launch.forkSession,
    ...(launch.resumeSessionAt === null ? {} : { resumeSessionAt: launch.resumeSessionAt }),
    ...(launch.model === null ? {} : { model: launch.model }),
    ...(launch.settingSources === undefined ? {} : { settingSources: launch.settingSources }),
    ...chatModeOptions(launch.permissionMode),
    systemPrompt: { type: 'preset', preset: 'claude_code' as const, append: launch.appendSystemPrompt },
    disallowedTools: [...launch.disallowedTools, 'AskUserQuestion'],
    includePartialMessages: true,
    env: { ...process.env, ...SESSION_STATE_ENV },
    extraArgs: { 'replay-user-messages': null },
    pathToClaudeCodeExecutable: launch.claudePath,
    abortController,
    canUseTool,
    allowedTools: [...allowedToolsFor(launch.toolGuard, launch.allowedTools, shiki), ...(guarded ? [] : preAllowedApps(launch.apps))],
    ...(launch.toolGuard === null ? {} : { hooks: { PreToolUse: [{ hooks: [guardHookFor(launch.toolGuard)] }] } }),
    spawnClaudeCodeProcess,
  }
}

async function imageBlocks(launch: BridgeLaunch, readFile: (path: string) => Promise<Uint8Array>): Promise<Array<Record<string, unknown>>> {
  const blocks: Array<Record<string, unknown>> = []
  for (const image of launch.images) {
    const data = Buffer.from(await readFile(image.path)).toString('base64')
    blocks.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data } })
  }
  return blocks
}

export async function runBridge(launch: BridgeLaunch, deps: BridgeDeps): Promise<number> {
  const waitMs = deps.waitMs ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const write = deps.write
  const abortController = new AbortController()
  if (deps.signal.aborted) abortController.abort()
  else deps.signal.addEventListener('abort', () => abortController.abort(), { once: true })
  const stderrTail = createTailWithoutSplitRun(STDERR_TAIL_BYTES)
  const onStderr = (text: string): void => {
    stderrTail.add(text)
    write({ type: logEvent('stderr'), skd: true, text })
  }
  let child = null as SpawnedProcess | null
  const spawner = makeSpawner(write, onStderr)
  const hub = createControlHub(deps.controls, deps.signal)
  const canUseTool = createPermissionHandler(write, hub, waitMs, launch.neverAlways === true || (launch.toolGuard !== null && !launch.toolGuard.webOnly), launch.botName ?? null)
  const ask = launch.ask
  const apps = launch.apps
  const askPerson = async (name: string, input: Record<string, unknown>): Promise<string | null> => {
    const answer = await canUseTool(name, input, { signal: abortController.signal, toolUseID: '', requestId: crypto.randomUUID(), suppressAlwaysAllowRule: true, description: headWithoutSplitRun(JSON.stringify(input), 2000) })
    if (answer?.behavior === 'allow') return null
    return answer?.behavior === 'deny' ? answer.message : DENY_MESSAGES.declined
  }
  const appsDeps = { fetch, waitMs, emit: write, ask: askPerson }
  const tools: BridgeTools = deps.tools ?? {
    ...(ask === null ? {} : { ask_bot: (args) => askBotCall(ask, args, { fetch, waitMs }), schedule_task: (args) => scheduleTaskCall(ask, args, { fetch }) }),
    ...(apps === null ? {} : { apps: (short, input) => runAppTool(apps, short, input, appsDeps) }),
  }
  const appsMcp = apps === null ? null : appsServer(apps, appsDeps)
  let exitCode = 1

  const consume = async (): Promise<void> => {
    let over = false
    let released!: () => void
    const release = new Promise<void>((resolve) => { released = () => { over = true; resolve() } })
    const slipped = new Map<string, string>()
    let reportsState = false
    let working = false
    let cutting = false
    let interruptReply = (): void => undefined
    async function* promptStream(): AsyncIterable<SDKUserMessage> {
      const content: Array<Record<string, unknown>> = [...await imageBlocks(launch, deps.readFile), { type: 'text', text: launch.prompt }]
      yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null } as unknown as SDKUserMessage
      for (;;) {
        const next = await Promise.race([hub.nextMessage(), release.then(() => null)])
        if (next === null || over) return
        slipped.set(next.id, next.text)
        if (working) {
          cutting = true
          interruptReply()
        }
        yield { type: 'user', message: { role: 'user', content: next.text }, parent_tool_use_id: null, priority: 'now', uuid: next.id } as unknown as SDKUserMessage
      }
    }
    const options = launchOptions(launch, abortController, canUseTool, (spawnOptions) => {
      child = spawner(spawnOptions)
      return child
    }, tools, appsMcp)
    const q = deps.query({ prompt: promptStream(), options, tools })
    interruptReply = () => { void q.interrupt().catch(() => undefined) }
    const pendingInfo: Array<Promise<void>> = []
    let initSeen = false
    for await (const message of q) {
      if (message.type === 'user' && 'isReplay' in message && message.isReplay === true) {
        const text = slipped.get(asString(message.uuid))
        if (text !== undefined) write({ type: logEvent('user_message'), skd: true, id: message.uuid, text })
        slipped.delete(asString(message.uuid))
        continue
      }
      if (message.type === 'result') {
        working = false
        if (cutting && message.is_error === true) {
          cutting = false
          continue
        }
        cutting = false
      }
      if (message.type === 'assistant') working = true
      write(message as object)
      if (isRecord(message)) {
        if (message.type === 'system' && message.subtype === 'session_state_changed') {
          reportsState = true
          working = message.state === 'running'
          if (message.state === 'idle') released()
        }
        if (!initSeen && message.type === 'system' && message.subtype === 'init') {
          initSeen = true
          pendingInfo.push(raceInfo(q.supportedCommands(), waitMs, (commands) => write({
            type: logEvent('commands'),
            skd: true,
            commands: commands.map((command) => ({ name: command.name, description: command.description, argumentHint: command.argumentHint })),
          })))
        }
        if (message.type === 'result') {
          await raceInfo(q.getContextUsage({ detail: 'summary' }), waitMs, (usage) => write({
            type: logEvent('context'),
            skd: true,
            percentage: usage.percentage,
            totalTokens: usage.totalTokens,
            maxTokens: usage.maxTokens,
          }))
          if (!reportsState) released()
          exitCode = message.is_error === true ? 1 : 0
        }
      }
    }
    await Promise.allSettled(pendingInfo)
  }

  const run = consume().catch((error) => {
    exitCode = 1
    const message = error instanceof Error ? error.message : String(error)
    const tail = stderrTail.text().trimEnd()
    write({ type: 'result', subtype: 'error_during_execution', is_error: true, result: tail === '' ? message : `${message}\n${tail}` })
  })
  const stopped = new Promise<true>((resolve) => {
    if (deps.signal.aborted) resolve(true)
    else deps.signal.addEventListener('abort', () => resolve(true), { once: true })
  })
  if ((await Promise.race([run.then(() => false), stopped])) === false) return exitCode
  abortController.abort()
  child?.kill('SIGTERM')
  await Promise.race([run, waitMs(ABORT_GRACE_MS)])
  if (child !== null && child.exitCode === null) child.kill('SIGKILL')
  return BRIDGE_ABORT_EXIT
}

export function fakeQuery(dir: string): BridgeQuery {
  const fakeCommands = [
    { name: 'review', description: 'Review the current changes', argumentHint: '' },
    { name: 'compact', description: 'Summarise the conversation to free context', argumentHint: '' },
    { name: 'init', description: 'Write a CLAUDE.md for this project', argumentHint: '' },
  ]
  const fakeUsage = { percentage: 62, totalTokens: 124_000, maxTokens: 200_000 } as unknown as SDKControlGetContextUsageResponse
  return ({ prompt, options, tools }) => {
    const stream = {
      async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
        const text = await firstPromptText(prompt)
        const name = /fixture:([a-z][a-z0-9-]*)/.exec(text)?.[1] ?? 'tools'
        const lines = readFileSync(`${dir}/${name}.jsonl`, 'utf8').split('\n').filter((line) => line.trim() !== '')
        for (const line of lines) {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (parsed.fake === 'permission') {
            yield* fakePermission(parsed, options)
            continue
          }
          if (parsed.fake === 'ask') {
            yield* fakeAsk(parsed, options, tools ?? {})
            continue
          }
          if (parsed.fake === 'task') {
            yield* fakeTask(parsed, options, tools ?? {})
            continue
          }
          if (parsed.fake === 'app') {
            yield* fakeApp(parsed, options, tools ?? {})
            continue
          }
          if (parsed.fake === 'sleep') {
            await new Promise((resolve) => setTimeout(resolve, typeof parsed.ms === 'number' ? parsed.ms : 100))
            continue
          }
          if (parsed.fake === 'write') {
            const target = String(parsed.path)
            await mkdir(dirname(target), { recursive: true }).catch(() => undefined)
            await writeFile(target, String(parsed.content))
            continue
          }
          yield freshFakeLine(parsed)
        }
      },
      interrupt: async () => undefined,
      supportedCommands: async () => fakeCommands,
      getContextUsage: async () => fakeUsage,
    }
    return stream
  }
}

async function firstPromptText(prompt: AsyncIterable<SDKUserMessage>): Promise<string> {
  const first = await prompt[Symbol.asyncIterator]().next()
  const content = first.value?.message?.content
  if (!Array.isArray(content)) return ''
  return content.filter(isRecord).filter((block) => block.type === 'text').map((block) => asString(block.text)).join('')
}

function freshFakeLine(parsed: Record<string, unknown>): SDKMessage {
  if (parsed.type === 'system') return { ...parsed, session_id: crypto.randomUUID() } as unknown as SDKMessage
  if (parsed.type === 'assistant') return { ...parsed, uuid: crypto.randomUUID(), parent_tool_use_id: null } as unknown as SDKMessage
  if (parsed.type === 'result') return { ...parsed, total_cost_usd: 0.42 } as unknown as SDKMessage
  return parsed as SDKMessage
}

async function* fakePermission(parsed: Record<string, unknown>, options: Options): AsyncGenerator<SDKMessage> {
  const toolName = asString(parsed.toolName) || 'Bash'
  const input = isRecord(parsed.input) ? parsed.input : {}
  const toolUseId = `toolu_fake_${crypto.randomUUID().slice(0, 8)}`
  const requestId = `req_${toolUseId}`
  yield freshFakeLine({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: toolName, input }] },
    uuid: '',
  }) as SDKMessage
  const hooked = await hookVerdict(options, toolName, input, toolUseId)
  if (hooked !== null) {
    yield fakeToolResult(toolUseId, hooked.decision === 'allow' ? 'ok' : hooked.reason, hooked.decision !== 'allow')
    return
  }
  const decision = await options.canUseTool?.(toolName, input, {
    signal: new AbortController().signal,
    toolUseID: toolUseId,
    requestId,
    title: asString(parsed.title) || undefined,
    description: asString(parsed.description) || undefined,
    suggestions: Array.isArray(parsed.suggestions) ? (parsed.suggestions as PermissionUpdate[]) : undefined,
  })
  const allowed = decision?.behavior === 'allow'
  yield fakeToolResult(toolUseId, allowed ? 'ok' : (decision?.behavior === 'deny' ? decision.message : 'Cancelled.'), !allowed)
}

async function* fakeTask(parsed: Record<string, unknown>, options: Options, tools: BridgeTools): AsyncGenerator<SDKMessage> {
  const input = parsed.input as Parameters<NonNullable<BridgeTools['schedule_task']>>[0]
  const toolUseId = `toolu_fake_${crypto.randomUUID().slice(0, 8)}`
  yield freshFakeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: TASK_TOOL, input }] }, uuid: '' }) as SDKMessage
  const offered = (options.allowedTools ?? []).includes(TASK_TOOL)
  const result = !offered || tools.schedule_task === undefined ? { text: `No such tool available: ${TASK_TOOL}`, isError: true } : await tools.schedule_task(input)
  yield fakeToolResult(toolUseId, result.text, result.isError)
}

async function* fakeAsk(parsed: Record<string, unknown>, options: Options, tools: BridgeTools): AsyncGenerator<SDKMessage> {
  const input = { bot: asString(parsed.bot), question: asString(parsed.question) }
  const toolUseId = `toolu_fake_${crypto.randomUUID().slice(0, 8)}`
  yield freshFakeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: ASK_TOOL, input }] }, uuid: '' }) as SDKMessage
  const hooked = await hookVerdict(options, ASK_TOOL, input, toolUseId)
  if (hooked?.decision === 'deny') {
    yield fakeToolResult(toolUseId, hooked.reason, true)
    return
  }
  const result = tools.ask_bot === undefined ? { text: `No such tool available: ${ASK_TOOL}`, isError: true } : await tools.ask_bot(input)
  yield fakeToolResult(toolUseId, result.text, result.isError)
}

async function* fakeApp(parsed: Record<string, unknown>, options: Options, tools: BridgeTools): AsyncGenerator<SDKMessage> {
  const short = asString(parsed.tool)
  const name = `${APP_TOOL_PREFIX}${short}`
  const input = isRecord(parsed.input) ? parsed.input : {}
  const toolUseId = `toolu_fake_${crypto.randomUUID().slice(0, 8)}`
  yield freshFakeLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name, input }] }, uuid: '' }) as SDKMessage
  const hooked = await hookVerdict(options, name, input, toolUseId)
  if (hooked?.decision === 'deny') {
    yield fakeToolResult(toolUseId, hooked.reason, true)
    return
  }
  const result = tools.apps === undefined ? { text: `No such tool available: ${name}`, isError: true } : await tools.apps(short, input)
  yield fakeToolResult(toolUseId, result.text, result.isError)
}

function fakeToolResult(toolUseId: string, content: string, isError: boolean): SDKMessage {
  return { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }] }, parent_tool_use_id: null } as SDKMessage
}

async function hookVerdict(options: Options, toolName: string, input: Record<string, unknown>, toolUseId: string): Promise<{ decision: 'allow' } | { decision: 'deny'; reason: string } | null> {
  const hookInput = { hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: input, tool_use_id: toolUseId, session_id: '', transcript_path: '', cwd: '' } as never
  for (const matcher of options.hooks?.PreToolUse ?? []) {
    for (const hook of matcher.hooks) {
      const output = (await hook(hookInput, toolUseId, { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }
      const { permissionDecision, permissionDecisionReason } = output.hookSpecificOutput ?? {}
      if (permissionDecision === 'deny') return { decision: 'deny', reason: permissionDecisionReason ?? 'Blocked.' }
      if (permissionDecision === 'allow') return { decision: 'allow' }
    }
  }
  return null
}
