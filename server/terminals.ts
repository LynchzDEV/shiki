import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { spawn, type IPty } from 'bun-pty'

import { ensurePersonCodexHome } from './codex-person-home'
import { claudeTranscriptPath, findCodexRollout, transcriptPeers } from './session-transcript'
import { transcriptTitle } from './transcripts'

import {
  ENGINE_NAMES,
  pathWithFallbackDirs,
  PARENT_CLAUDE_SESSION_VARS,
  buildEnv,
  fakeEnginesEnabled,
  modelArgs,
  resolveBinary,
  resolveEngine,
  type EngineName,
} from './engines'
import { validateWorkspaceCwd } from './workspace'
import { ActiveAccountMissingError, accountTokenEnv, createClaudeAccounts } from './claude-accounts'
import { liveClaudeSession } from './claude-live-session'
import { connectionEnvironment, createConnectionStore, type AgentConnection } from './agent-connections'
import { modelDiscovery } from './model-discovery'
import { configDir, listenTarget } from './secrets'
import { createWorkflowStore } from './workflows'
import { listedPluginFlows } from './plugins/contributions'
import { flowDesignRules } from './flow-design'
import type { PastTerminal, TerminalLog } from './terminal-log'
import { exportEnv } from './env'

export const RING_BUFFER_BYTES = 64 * 1024
export const DEFAULT_COLS = 80
export const DEFAULT_ROWS = 24
export const MIN_DIMENSION = 1
export const MAX_DIMENSION = 1000
export const MAX_TITLE_LENGTH = 60

// SKD_FAKE_ENGINES swaps in an interactive shell; the shared FAKE_ENGINES map is /bin/echo, which exits instantly.
const FAKE_TERMINAL_CMD = '/bin/sh'

export type TerminalRecord = {
  id: string
  engine: string
  cwd: string
  pid: number
  createdAt: number
  title: string
  autoTitle?: true
  sessionId: string | null
  account?: string | null
  model?: string
  inSessionAware?: true
  firstMessageDropped?: true
  workflow?: { id: string; revision: string; name: string; selectedDefault: boolean; design?: boolean }
  owner?: string
  sourceChat?: string
}

export type CreateTerminalParams = {
  engine: string
  cwd: string
  cols?: unknown
  rows?: unknown
  model?: string
  resumeSessionId?: string
  initialPrompt?: string
  title?: string
  workflowId?: string
  revision?: string
  design?: boolean
  owner?: string
  codexPerson?: string
  sourceChat?: string
  claimant?: string
}

export const OPEN_ELSEWHERE = 'This chat is already open in another person’s terminal.'
export const CODEX_FOLDER_FAILED = 'Your Codex folder couldn’t be set up. Try again.'

export type CreateTerminalResult =
  | { ok: true; terminal: TerminalRecord }
  | { ok: false; status: number; error: string }

export const RESUME_FAILED_NOTICE = '\r\n[Shikidan] Couldn’t resume the conversation on this account, so this is a new one.\r\n'
export const CLAUDE_ONLY = 'Only Claude terminals can switch account.'
const RESUME_GRACE_MS = 5_000

export type SwitchAccountResult =
  | { ok: true; record: TerminalRecord }
  | { ok: false; status: number; error: string }

export type OutputListener = (chunk: string) => void
export type CloseListener = () => void

export type TerminalRegistry = {
  createTerminal(params: CreateTerminalParams): Promise<CreateTerminalResult>
  list(): TerminalRecord[]
  ended(): PastTerminal[]
  endedById(id: string): PastTerminal | undefined
  get(id: string): TerminalRecord | undefined
  write(id: string, data: string): boolean
  resize(id: string, cols: unknown, rows: unknown): boolean
  switchAccount(id: string, account: string | null): Promise<SwitchAccountResult>
  kill(id: string): boolean
  remove(id: string): boolean
  rename(id: string, title: string): boolean
  refreshTitles(): Promise<void>
  replay(id: string): string
  transcriptPath(id: string): Promise<string | null>
  subscribe(id: string, listener: OutputListener, onClose?: CloseListener): () => void
  shutdown(): void
}

type Subscriber = { data: OutputListener; close?: CloseListener }

type Session = {
  record: TerminalRecord
  pty: IPty
  buffer: RingBuffer
  listeners: Set<Subscriber>
  transcript: string | null
  codexSessions: string
  cols: number
  rows: number
  freshIfQuickExit?: { until: number; start: () => void }
}

function isEngineName(value: string): value is EngineName {
  return (ENGINE_NAMES as readonly string[]).includes(value)
}

export function terminalInstructions({ id, workflow, mcUrl, cwd }: { id: string; workflow: NonNullable<TerminalRecord['workflow']>; mcUrl: string; cwd: string }): string {
  return `This is a Shikidan terminal (id ${JSON.stringify(id)}). Its default workflow is ${JSON.stringify(workflow)}. Use a flow for work with more than one step that changes code, or that needs more than one agent; answer questions, run quick investigations and make small single-file edits yourself. ${workflow.design ? `Its ${flowDesignRules(mcUrl)} To run a saved workflow instead, POST` : `To start a flow: GET ${mcUrl}/api/studio/workflows, pick the saved workflow that fits (the default above when unsure), then POST`} ${mcUrl}/api/studio/runs with terminalId ${JSON.stringify(id)}, workflowId, revision, cwd ${JSON.stringify(cwd)}, a short label and the complete user request. Shikidan runs the other steps. The flow usually waits for approval in the Session flow drawer; tell the user which flow you picked. If the user says go here, POST ${mcUrl}/api/studio/runs/<id>/approve with {"terminalId":${JSON.stringify(id)}} (or /reject). Never approve without the user saying so. When no saved workflow fits, draft one: POST ${mcUrl}/api/studio/runs with "graph" instead of "workflowId" — the same shape as a saved workflow from GET ${mcUrl}/api/studio/workflows (id, name, entry, nodes with id/title/instructions/kind/agent, edges with source/target/outcome pass|fail|blocked). The server refuses a graph that skips plan verification before implementation or a different-family review after it. Keep drafts as small as the task allows. To change a running flow: POST ${mcUrl}/api/studio/runs/<id>/changes with {"graph","reason":"<one line why>","scopeGrew":true|false,"terminalId":${JSON.stringify(id)}}. Adding checks, tests or a fix loop applies at once; a new engine, a new implementation step, a dropped review, or scopeGrew true waits for the owner's approval in the drawer. Never mark scopeGrew false to avoid approval. To run steps side by side, give one step several pass edges and close all of them at one step of kind "join" (no agent, checks or skills on a join). Each path works in its own git worktree made from a snapshot of the workspace; give the splitting step "setup" commands if paths need dependencies installed (for example bun install). The join brings every path's changes back into the workspace without committing; a conflict takes the join's fail edge, so give the join a fail edge to an implement fix step followed by a review. Keep fail edges inside their own path. Steps whose agent is "In Session" are yours: the flow waits for you. When one is waiting, GET ${mcUrl}/api/studio/runs/<id>/steps/<nodeId> returns its assignment in "prompt" (404 when that step is not waiting for you); do the step here in the conversation where the user can see it (for a plan: write the plan in your reply and invite changes), then report it: POST ${mcUrl}/api/studio/runs/<id>/steps/<nodeId> with {"outcome":"pass|fail|blocked","summary","evidence":[...],"output":"<the full result, e.g. the whole plan>"} plus your terminalId or chat. A failed plan check sends the plan back to you with its findings; revise and report again. While a flow of yours runs, keep a background command that exits when a step waits for you, e.g. an until-loop on GET ${mcUrl}/api/studio/runs/<id>/steps/<nodeId> returning 200. Read the Bearer apiToken from secrets.json in SKD_CONFIG_DIR without printing it. Use SKD_URL for all cockpit calls, never a hardcoded port. Follow the skd-dispatch skill when available. Opening this terminal does not authorize starting any work; wait for the user. SKD_WORKFLOW_ID and SKD_WORKFLOW_REVISION identify the default workflow.`
}

export function clampDimension(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.round(value)
  if (rounded < MIN_DIMENSION) return MIN_DIMENSION
  if (rounded > MAX_DIMENSION) return MAX_DIMENSION
  return rounded
}

export function normalizeTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > MAX_TITLE_LENGTH) return null
  return trimmed
}

export function terminalArgs(
  engine: EngineName,
  model: string | undefined,
  resumeSessionId: string | undefined,
  sessionId?: string,
  instructions?: string,
  initialPrompt?: string,
): string[] {
  return [
    ...(engine === 'codex' ? ['--dangerously-bypass-approvals-and-sandbox'] : []),
    ...(resumeSessionId === undefined ? (engine === 'codex' || sessionId === undefined ? [] : ['--session-id', sessionId]) : ['--resume', resumeSessionId]),
    ...modelArgs(engine, model),
    ...(instructions ? engine === 'codex' ? ['-c', `developer_instructions=${JSON.stringify(instructions)}`] : ['--append-system-prompt', instructions] : []),
    ...(initialPrompt ? [initialPrompt] : []),
  ]
}

export type ConnectionArgVars = { model?: string; instructions?: string; prompt?: string }

export function connectionTerminalArgs(template: string[], vars: ConnectionArgVars): { args: string[]; promptUsed: boolean } {
  const hasSlot = template.some(arg => arg.includes('{{prompt}}'))
  const args = template
    .filter(arg => vars.prompt || arg !== '{{prompt}}')
    .map(arg => arg.replaceAll('{{model}}', vars.model ?? '').replaceAll('{{instructions}}', vars.instructions ?? '').replaceAll('{{prompt}}', vars.prompt ?? ''))
  return { args, promptUsed: hasSlot && Boolean(vars.prompt) }
}

export type RingBuffer = { chunks: Buffer[]; bytes: number }

export function createRingBuffer(): RingBuffer {
  return { chunks: [], bytes: 0 }
}

export function pushToRingBuffer(buffer: RingBuffer, chunk: string, limitBytes: number): void {
  const encoded = Buffer.from(chunk, 'utf-8')
  buffer.chunks.push(encoded)
  buffer.bytes += encoded.length
  while (buffer.chunks.length > 1 && buffer.bytes > limitBytes) {
    buffer.bytes -= (buffer.chunks.shift() as Buffer).length
  }
  if (buffer.bytes > limitBytes) {
    const kept = (buffer.chunks[0] as Buffer).subarray(buffer.bytes - limitBytes)
    buffer.chunks[0] = Buffer.from(kept)
    buffer.bytes = kept.length
  }
}

export function replayRingBuffer(buffer: RingBuffer): string {
  return Buffer.concat(buffer.chunks).toString('utf-8')
}

function terminalCommand(engine: EngineName): string {
  return fakeEnginesEnabled() ? FAKE_TERMINAL_CMD : resolveBinary(resolveEngine(engine).cmd)
}

export type TerminalRegistryOptions = {
  home?: string
  log?: TerminalLog
}

export function createTerminalRegistry(options: TerminalRegistryOptions = {}): TerminalRegistry {
  const sessions = new Map<string, Session>()
  const home = options.home
  const log = options.log
  const remember = (record: TerminalRecord, endedAt: number | null): void => log?.record({ id: record.id, engine: record.engine, cwd: record.cwd, title: record.title, sessionId: record.sessionId, createdAt: record.createdAt, endedAt, ...(record.owner === undefined ? {} : { owner: record.owner }), ...(record.sourceChat === undefined ? {} : { sourceChat: record.sourceChat }) })

  function forget(id: string): void {
    const session = sessions.get(id)
    if (session === undefined) return
    sessions.delete(id)
    remember(session.record, Date.now())
    const subscribers = [...session.listeners]
    session.listeners.clear()
    for (const subscriber of subscribers) subscriber.close?.()
  }

  const resuming = new Map<string, { claimant?: string; pending: Promise<CreateTerminalResult> }>()
  const elsewhere = (claimant: string | undefined, holder: string | undefined): boolean => claimant !== undefined && claimant !== holder

  function createTerminal(params: CreateTerminalParams): Promise<CreateTerminalResult> {
    const resume = params.resumeSessionId
    if (typeof resume !== 'string') return spawnTerminal(params)
    const open = [...sessions.values()].find((session) => session.record.sessionId === resume)
    if (open) return Promise.resolve(elsewhere(params.claimant, open.record.owner) ? { ok: false, status: 409, error: OPEN_ELSEWHERE } : { ok: true, terminal: open.record })
    const inFlight = resuming.get(resume)
    if (inFlight !== undefined) return elsewhere(params.claimant, inFlight.claimant) ? Promise.resolve({ ok: false, status: 409, error: OPEN_ELSEWHERE }) : inFlight.pending
    const pending = spawnTerminal(params).finally(() => resuming.delete(resume))
    resuming.set(resume, { ...(params.claimant === undefined ? {} : { claimant: params.claimant }), pending })
    return pending
  }

  async function spawnTerminal(params: CreateTerminalParams): Promise<CreateTerminalResult> {
    if (typeof params.engine !== 'string') {
      return { ok: false, status: 400, error: 'unknown engine' }
    }
    const engine = params.engine
    let connection: AgentConnection | undefined
    if (!isEngineName(engine)) {
      try { connection = await modelDiscovery().effective(await createConnectionStore().get(engine)) }
      catch { return { ok: false, status: 400, error: 'unknown engine' } }
      if (!connection.terminalArgs) return { ok: false, status: 400, error: 'Configure interactive terminal arguments for this connection in Studio' }
      if (params.resumeSessionId) return { ok: false, status: 400, error: 'Interactive resume is not configured for this connection' }
      if (params.model && !connection.terminalArgs.some(arg => arg.includes('{{model}}'))) return { ok: false, status: 400, error: 'Interactive arguments need a {{model}} slot to select a model' }
    }
    if (params.resumeSessionId !== undefined && engine === 'codex') {
      return { ok: false, status: 400, error: 'resume is only supported for claude and glm' }
    }
    const cwdCheck = await validateWorkspaceCwd(params.cwd, home, { requireGit: false })
    if (!cwdCheck.ok) return { ok: false, status: 400, error: cwdCheck.error }

    let workflow: NonNullable<TerminalRecord['workflow']>
    try {
      if (params.revision && !params.workflowId) throw new Error('Choose a workflow for this version')
      if (params.design && params.workflowId) throw new Error('Choose either AI flow design or a saved workflow')
      const store = createWorkflowStore(undefined, { pluginFlows: listedPluginFlows })
      const design = params.design === true || (!params.workflowId && await store.design())
      const selected = params.workflowId ? await store.get(params.workflowId, params.revision) : design ? await store.get('default') : await store.selected()
      workflow = { id: selected.id, revision: selected.revision, name: selected.name, selectedDefault: !params.workflowId && !params.design, design }
    } catch (error) { return { ok: false, status: 400, error: (error as Error).message } }

    let accountToken: string | null = null
    let account: string | null = null
    if (!connection && engine === 'claude') {
      const accounts = createClaudeAccounts()
      account = await accounts.active()
      if (account !== null) {
        accountToken = await accounts.token(account)
        if (accountToken === null) return { ok: false, status: 409, error: new ActiveAccountMissingError(account).message }
      }
    }

    let env: Record<string, string>
    try {
      env = connection ? { ...process.env, ...connectionEnvironment(connection), PATH: pathWithFallbackDirs(process.env.PATH) } as Record<string, string> : await buildEnv(engine as EngineName)
      if (connection) for (const key of PARENT_CLAUDE_SESSION_VARS) delete env[key]
      if (accountToken !== null) env = accountTokenEnv(env, accountToken)
    } catch {
      return { ok: false, status: 400, error: 'engine environment is not configured' }
    }
    if (params.codexPerson !== undefined) {
      const codexHome = await ensurePersonCodexHome(params.codexPerson).catch(() => null)
      if (codexHome === null) return { ok: false, status: 500, error: CODEX_FOLDER_FAILED }
      env = { ...env, CODEX_HOME: codexHome, CODEX_SQLITE_HOME: codexHome }
    }

    const cols = clampDimension(params.cols, DEFAULT_COLS)
    const rows = clampDimension(params.rows, DEFAULT_ROWS)

    const id = crypto.randomUUID()
    const target = listenTarget()
    const mcUrl = `http://${target.hostname}:${target.port}`
    const instructions = terminalInstructions({ id, workflow, mcUrl, cwd: cwdCheck.path })
    const sessionId = connection || engine === 'codex' ? null : (params.resumeSessionId ?? crypto.randomUUID())
    let pty: IPty
    let createdAt = 0
    let firstMessageDropped = false
    try {
      const command = connection ? resolveBinary(connection.command) : terminalCommand(engine as EngineName)
      const fromConnection = connection ? connectionTerminalArgs(connection.terminalArgs!, { model: params.model, instructions, prompt: params.initialPrompt }) : null
      firstMessageDropped = Boolean(params.initialPrompt) && fromConnection !== null && !fromConnection.promptUsed
      const args = fromConnection ? fromConnection.args : fakeEnginesEnabled() ? [] : terminalArgs(engine as EngineName, params.model, params.resumeSessionId, sessionId ?? undefined, instructions, params.initialPrompt)
      createdAt = Date.now()
      pty = launchPty({ id, command, args, cwd: cwdCheck.path, cols, rows, env, mcUrl, workflow })
    } catch {
      return { ok: false, status: 500, error: 'failed to spawn terminal process' }
    }
    const record: TerminalRecord = {
      id,
      engine,
      cwd: cwdCheck.path,
      pid: pty.pid,
      createdAt,
      title: normalizeTitle(params.title) ?? `${engine.toUpperCase()} · ${basename(cwdCheck.path)}`,
      ...(normalizeTitle(params.title) === null ? { autoTitle: true as const } : {}),
      sessionId,
      ...(!connection && engine === 'claude' ? { account, ...(params.model ? { model: params.model } : {}) } : {}),
      inSessionAware: true,
      ...(firstMessageDropped ? { firstMessageDropped: true as const } : {}),
      workflow,
      ...(params.owner === undefined ? {} : { owner: params.owner }),
      ...(params.sourceChat === undefined ? {} : { sourceChat: params.sourceChat }),
    }
    const session: Session = { record, pty, buffer: createRingBuffer(), listeners: new Set(), transcript: sessionId === null ? null : claudeTranscriptPath(env.CLAUDE_CONFIG_DIR, cwdCheck.path, sessionId), codexSessions: join(env.CODEX_HOME || join(env.HOME || homedir(), '.codex'), 'sessions'), cols, rows }
    sessions.set(id, session)
    remember(record, null)

    attachPty(session, pty)

    return { ok: true, terminal: record }
  }

  type Launch = { id: string; command: string; args: string[]; cwd: string; cols: number; rows: number; env: Record<string, string>; mcUrl: string; workflow: NonNullable<TerminalRecord['workflow']> }

  function launchPty(launch: Launch): IPty {
    return spawn(launch.command, launch.args, {
      name: 'xterm-256color',
      cols: launch.cols,
      rows: launch.rows,
      cwd: launch.cwd,
      env: { ...launch.env, TERM: 'xterm-256color', ...exportEnv({ TERMINAL_ID: launch.id, URL: launch.mcUrl, CONFIG_DIR: configDir(), WORKFLOW_ID: launch.workflow.id, WORKFLOW_REVISION: launch.workflow.revision }) },
    })
  }

  function say(session: Session, text: string): void {
    pushToRingBuffer(session.buffer, text, RING_BUFFER_BYTES)
    for (const subscriber of session.listeners) subscriber.data(text)
  }

  function attachPty(session: Session, pty: IPty): void {
    session.pty = pty
    pty.onData((chunk) => { if (session.pty === pty) say(session, chunk) })
    pty.onExit(() => {
      if (session.pty !== pty) return
      const fallback = session.freshIfQuickExit
      session.freshIfQuickExit = undefined
      if (fallback !== undefined && Date.now() < fallback.until) fallback.start()
      else forget(session.record.id)
    })
  }

  async function switchAccount(id: string, account: string | null): Promise<SwitchAccountResult> {
    const session = sessions.get(id)
    if (session === undefined) return { ok: false, status: 404, error: 'terminal not found' }
    const { record } = session
    if (record.engine !== 'claude' || record.account === undefined) return { ok: false, status: 400, error: CLAUDE_ONLY }
    const token = account === null ? null : await createClaudeAccounts().token(account)
    if (account !== null && token === null) return { ok: false, status: 409, error: `Claude account ${account} was removed.` }
    let env: Record<string, string>
    try {
      env = await buildEnv('claude')
      if (token !== null) env = accountTokenEnv(env, token)
    } catch {
      return { ok: false, status: 400, error: 'engine environment is not configured' }
    }

    const taken = new Set([...sessions.values()].filter(other => other !== session && other.record.engine === 'claude' && other.record.cwd === record.cwd).map(other => other.record.sessionId).filter((held): held is string => held !== null))
    const live = (session.transcript === null ? null : await liveClaudeSession(dirname(session.transcript), record.createdAt, taken)) ?? record.sessionId
    if (sessions.get(id) !== session) return { ok: false, status: 404, error: 'terminal not found' }

    const target = listenTarget()
    const mcUrl = `http://${target.hostname}:${target.port}`
    const workflow = record.workflow!
    const instructions = terminalInstructions({ id, workflow, mcUrl, cwd: record.cwd })
    const launch = (args: string[]): IPty => launchPty({ id, command: terminalCommand('claude'), args: fakeEnginesEnabled() ? [] : args, cwd: record.cwd, cols: session.cols, rows: session.rows, env, mcUrl, workflow })
    const adopt = (pty: IPty, sessionId: string, fresh: boolean): void => {
      session.freshIfQuickExit = undefined
      attachPty(session, pty)
      session.record = { ...session.record, account, sessionId, pid: pty.pid }
      session.transcript = claudeTranscriptPath(env.CLAUDE_CONFIG_DIR, record.cwd, sessionId)
      remember(session.record, null)
      if (fresh) say(session, RESUME_FAILED_NOTICE)
    }
    const startFresh = (): void => {
      const sessionId = crypto.randomUUID()
      adopt(launch(terminalArgs('claude', record.model, undefined, sessionId, instructions)), sessionId, true)
    }
    let resumed: IPty | null = null
    if (live !== null) try { resumed = launch(terminalArgs('claude', record.model, live, live, instructions)) } catch { resumed = null }
    const old = session.pty
    if (resumed === null || live === null) {
      try { startFresh() } catch { return { ok: false, status: 500, error: 'failed to spawn terminal process' } }
    } else {
      adopt(resumed, live, false)
      session.freshIfQuickExit = { until: Date.now() + RESUME_GRACE_MS, start: () => { try { startFresh() } catch { forget(id) } } }
    }
    try { old.kill() } catch { /* already gone */ }
    return { ok: true, record: session.record }
  }

  function kill(id: string): boolean {
    const session = sessions.get(id)
    if (session === undefined) return false
    try {
      session.pty.kill()
    } catch {
      // pty already gone; forget() still drops it from the registry
    }
    forget(id)
    return true
  }

  function retitle(session: Session, title: string): void {
    const { autoTitle: _, ...record } = session.record
    session.record = { ...record, title }
    remember(session.record, null)
  }

  async function nameFromTranscript(session: Session): Promise<void> {
    if (session.transcript === null) return
    const found = await transcriptTitle(session.transcript)
    const title = found === null ? null : normalizeTitle(found.slice(0, MAX_TITLE_LENGTH))
    if (title !== null && session.record.autoTitle && sessions.get(session.record.id) === session) retitle(session, title)
  }

  return {
    createTerminal,
    switchAccount,
    kill,
    remove(id) {
      const ended = kill(id)
      const dismissed = log?.dismiss(id, Date.now()) ?? false
      return ended || dismissed
    },
    rename(id, title) {
      const session = sessions.get(id)
      const clean = normalizeTitle(title)
      if (session === undefined || clean === null) return false
      retitle(session, clean)
      return true
    },
    async refreshTitles() {
      await Promise.all([...sessions.values()].filter(session => session.record.autoTitle).map(nameFromTranscript))
    },
    list() {
      return [...sessions.values()]
        .map((session) => session.record)
        .sort((a, b) => a.createdAt - b.createdAt)
    },
    get(id) {
      return sessions.get(id)?.record
    },
    ended() {
      return (log?.list() ?? []).filter((entry) => !sessions.has(entry.id))
    },
    endedById(id) {
      return sessions.has(id) ? undefined : log?.get(id)
    },
    write(id, data) {
      const session = sessions.get(id)
      if (session === undefined) return false
      session.pty.write(data)
      return true
    },
    resize(id, cols, rows) {
      const session = sessions.get(id)
      if (session === undefined) return false
      session.cols = clampDimension(cols, DEFAULT_COLS)
      session.rows = clampDimension(rows, DEFAULT_ROWS)
      session.pty.resize(session.cols, session.rows)
      return true
    },
    async transcriptPath(id) {
      const session = sessions.get(id)
      if (session === undefined) return null
      if (session.transcript === null && session.record.engine === 'codex') {
        const self = session.record
        session.transcript = await findCodexRollout(self.cwd, self, transcriptPeers(self, [...sessions.values()].map(other => other.record), log?.list() ?? []), session.codexSessions)
      }
      return session.transcript
    },
    replay(id) {
      const session = sessions.get(id)
      return session === undefined ? '' : replayRingBuffer(session.buffer)
    },
    subscribe(id, listener, onClose) {
      const session = sessions.get(id)
      if (session === undefined) return () => {}
      const subscriber: Subscriber = { data: listener, close: onClose }
      session.listeners.add(subscriber)
      return () => session.listeners.delete(subscriber)
    },
    shutdown() {
      for (const id of [...sessions.keys()]) kill(id)
    },
  }
}
