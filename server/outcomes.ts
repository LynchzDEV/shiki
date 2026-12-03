import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { logSecrets, redactAll } from './log-redaction'
import { emptyParseState, parseClaudeOutcomes, parseCodexExecOutcomes, parseCodexRolloutOutcomes, type Actor, type OutcomeDraft, type ParseContext, type ParseResult, type ParseState } from './outcome-sources'
import { configDir } from './secrets'

export type OutcomeOrigin = { main: true } | { job: string } | { run: string }
export type Outcome = OutcomeDraft & { seq: number; origin?: OutcomeOrigin }
export type OutcomeFilter = (origin: OutcomeOrigin) => boolean
export type OutcomeParser = 'claude' | 'codex-rollout' | 'codex-exec'
export type FileSource = { id: string; parser: OutcomeParser; path: string; actor: Actor; final?: boolean; subagents?: boolean }
export type SessionSources = { files: FileSource[]; records: OutcomeDraft[] }
export type SourceResolver = (key: string) => Promise<SessionSources | null>
export type OutcomePage = { items: Outcome[]; totals: { passed: number; failed: number }; last: number }
export type OutcomeLedger = {
  read(key: string, after: number, limit: number, visible?: OutcomeFilter): Promise<OutcomePage | null>
  prune(maxAgeMs: number): Promise<number>
}
export type LedgerDeps = {
  resolve: SourceResolver
  base?: string
  secrets?: () => Promise<Array<string | null>>
  now?: () => number
  throttleMs?: number
  readBytes?: number
  maxLineBytes?: number
}

type Cursor = { offset: number; state: ParseState; closed?: boolean }
type Session = {
  file: string
  stateFile: string
  recent: Outcome[]
  keys: Set<string>
  last: number
  passed: number
  failed: number
  cursors: Record<string, Cursor>
  syncing: Promise<void> | null
  syncedAt: number
  known: boolean
  writeFailed: boolean
}

export const RECENT_OUTCOMES = 500
export const SYNC_THROTTLE_MS = 2_000
export const READ_BYTES_PER_SYNC = 4 * 1024 * 1024
export const MAX_LINE_BYTES = 64 * 1024 * 1024
export const OUTCOME_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const NEWLINE = 10
const PARSERS: Record<OutcomeParser, (text: string, state: ParseState, context: ParseContext) => ParseResult> = {
  'claude': parseClaudeOutcomes,
  'codex-rollout': parseCodexRolloutOutcomes,
  'codex-exec': parseCodexExecOutcomes,
}

export function outcomesDir(base: string = configDir()): string {
  return join(base, 'outcomes')
}

export function originOf(key: string): OutcomeOrigin | null {
  if (key.startsWith('main:') || key.startsWith('main/')) return { main: true }
  const job = /^job:([^:/#]+)/.exec(key)
  if (job !== null) return { job: job[1]! }
  const run = /^run:([^:/#]+)#/.exec(key)
  return run === null ? null : { run: run[1]! }
}

function visiblePage(stored: readonly Outcome[], after: number, limit: number, visible: OutcomeFilter): OutcomePage {
  const shown = stored.filter(item => {
    const origin = item.origin ?? originOf(item.key)
    return origin !== null && visible(origin)
  }).map((item, index) => ({ ...item, seq: index + 1 }))
  const items = after <= 0 ? shown.slice(-limit) : shown.filter(item => item.seq > after).slice(0, limit)
  const passed = shown.filter(item => item.ok).length
  return { items, totals: { passed, failed: shown.length - passed }, last: shown.length }
}

export function sessionFileStem(key: string): string {
  return key.replace(/[^A-Za-z0-9_-]/g, '_')
}

type Chunk = { text: string; next: number; size: number; modifiedAt: number }

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, position)
  return buffer.subarray(0, bytesRead)
}

async function nextNewline(handle: FileHandle, from: number, size: number, step: number): Promise<number> {
  for (let at = from; at < size; at += step) {
    const found = (await readAt(handle, at, Math.min(step, size - at))).indexOf(NEWLINE)
    if (found >= 0) return at + found
  }
  return -1
}

async function readNewLines(path: string, offset: number, maxBytes: number, maxLineBytes: number): Promise<Chunk | null> {
  let handle: FileHandle | undefined
  try {
    const { size, mtimeMs: modifiedAt } = await stat(path)
    const start = size < offset ? 0 : offset
    if (size === start) return { text: '', next: start, size, modifiedAt }
    handle = await open(path, 'r')
    const window = await readAt(handle, start, Math.min(size - start, maxBytes))
    const end = window.lastIndexOf(NEWLINE)
    if (end >= 0) return { text: window.subarray(0, end + 1).toString('utf8'), next: start + end + 1, size, modifiedAt }
    const newline = await nextNewline(handle, start + window.length, size, maxBytes)
    if (newline < 0) return { text: '', next: start, size, modifiedAt }
    if (newline + 1 - start > maxLineBytes) return { text: '', next: newline + 1, size, modifiedAt }
    return { text: (await readAt(handle, start, newline + 1 - start)).toString('utf8'), next: newline + 1, size, modifiedAt }
  } catch {
    return null
  } finally {
    await handle?.close()
  }
}

async function subagentSources(main: FileSource, agents: Record<string, string>): Promise<FileSource[]> {
  const dir = join(main.path.replace(/\.jsonl$/, ''), 'subagents')
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  return names.filter((name) => name.startsWith('agent-') && name.endsWith('.jsonl')).sort().map((name) => {
    const agentId = name.slice('agent-'.length, -'.jsonl'.length)
    const label = agents[agentId] ? `Sub-agent · ${agents[agentId]}` : 'Sub-agent'
    return { id: `${main.id}/agent-${agentId}`, parser: 'claude', path: join(dir, name), actor: { by: 'spawned', label, engine: 'claude' } }
  })
}

function parseJsonl<T>(text: string): T[] {
  return text.split('\n').flatMap((line) => {
    if (line.trim() === '') return []
    try {
      return [JSON.parse(line) as T]
    } catch {
      return []
    }
  })
}

export function createOutcomeLedger(deps: LedgerDeps): OutcomeLedger {
  const dir = deps.base ?? outcomesDir()
  const now = deps.now ?? Date.now
  const throttleMs = deps.throttleMs ?? SYNC_THROTTLE_MS
  const readBytes = deps.readBytes ?? READ_BYTES_PER_SYNC
  const maxLineBytes = deps.maxLineBytes ?? MAX_LINE_BYTES
  const secrets = deps.secrets ?? logSecrets
  const sessions = new Map<string, Promise<Session>>()

  function load(key: string): Promise<Session> {
    const pending = sessions.get(key) ?? loadFromDisk(key)
    sessions.set(key, pending)
    return pending
  }

  async function loadFromDisk(key: string): Promise<Session> {
    const stem = sessionFileStem(key)
    const session: Session = { file: join(dir, `${stem}.jsonl`), stateFile: join(dir, `${stem}.state.json`), recent: [], keys: new Set(), last: 0, passed: 0, failed: 0, cursors: {}, syncing: null, syncedAt: 0, known: false, writeFailed: false }
    const stored = parseJsonl<Outcome>(await readFile(session.file, 'utf8').catch(() => ''))
    for (const item of stored) {
      session.keys.add(item.key)
      session.last = Math.max(session.last, item.seq)
      if (item.ok) session.passed += 1
      else session.failed += 1
    }
    session.recent = stored.slice(-RECENT_OUTCOMES)
    try {
      session.cursors = (JSON.parse(await readFile(session.stateFile, 'utf8')) as { cursors: Record<string, Cursor> }).cursors ?? {}
    } catch {
      session.cursors = {}
    }
    return session
  }

  async function readFileSource(session: Session, source: FileSource, drafts: OutcomeDraft[]): Promise<ParseState | null> {
    const cursor = session.cursors[source.id] ?? { offset: 0, state: emptyParseState() }
    if (cursor.closed) return cursor.state
    const chunk = await readNewLines(source.path, cursor.offset, readBytes, maxLineBytes)
    if (chunk === null) return null
    const parsed = chunk.text === '' ? { outcomes: [], state: cursor.state } : PARSERS[source.parser](chunk.text, cursor.state, { source: source.id, actor: source.actor, now: Math.min(chunk.modifiedAt, now()) })
    drafts.push(...parsed.outcomes)
    session.cursors[source.id] = { offset: chunk.next, state: parsed.state, ...(source.final && chunk.next === chunk.size ? { closed: true } : {}) }
    return parsed.state
  }

  async function persist(session: Session, added: Outcome[]): Promise<void> {
    try {
      await mkdir(dir, { recursive: true })
      if (added.length > 0) await appendFile(session.file, added.map((item) => `${JSON.stringify(item)}\n`).join(''))
      const temporary = `${session.stateFile}.tmp`
      await writeFile(temporary, JSON.stringify({ cursors: session.cursors }))
      await rename(temporary, session.stateFile)
      session.writeFailed = false
    } catch (error) {
      if (!session.writeFailed) console.error(`outcomes: could not save ${basename(session.file)}`, error)
      session.writeFailed = true
    }
  }

  async function syncNow(session: Session, sources: SessionSources): Promise<void> {
    const drafts: OutcomeDraft[] = []
    for (const source of sources.files) {
      const state = await readFileSource(session, source, drafts)
      if (source.subagents && state) for (const agent of await subagentSources(source, state.agents)) await readFileSource(session, agent, drafts)
    }
    drafts.push(...sources.records)
    const seen = new Set(session.keys)
    const fresh: OutcomeDraft[] = []
    for (const item of drafts) {
      if (seen.has(item.key)) continue
      seen.add(item.key)
      fresh.push(item)
    }
    const known = await secrets()
    const added = fresh.sort((a, b) => a.at - b.at).map((item): Outcome => {
      session.last += 1
      const origin = originOf(item.key)
      return { ...item, target: redactAll(item.target, known), detail: redactAll(item.detail, known), actor: { ...item.actor, label: redactAll(item.actor.label, known) }, seq: session.last, ...(origin === null ? {} : { origin }) }
    })
    for (const item of added) {
      session.keys.add(item.key)
      if (item.ok) session.passed += 1
      else session.failed += 1
    }
    session.recent = [...session.recent, ...added].slice(-RECENT_OUTCOMES)
    await persist(session, added)
  }

  async function resolveAndSync(key: string, session: Session): Promise<void> {
    let sources: SessionSources | null
    try {
      sources = await deps.resolve(key)
    } catch (error) {
      console.error(`outcomes: could not resolve ${key}`, error)
      return
    }
    session.known = sources !== null
    if (sources) await syncNow(session, sources)
  }

  async function sync(key: string, session: Session): Promise<boolean> {
    if (session.syncing === null && (session.syncedAt === 0 || now() - session.syncedAt >= throttleMs)) {
      session.syncing = resolveAndSync(key, session).finally(() => { session.syncing = null; session.syncedAt = now() })
    }
    await session.syncing
    return session.known
  }

  async function redactedNow(items: Outcome[]): Promise<Outcome[]> {
    if (items.length === 0) return items
    const current = await secrets()
    return items.map(item => ({ ...item, target: redactAll(item.target, current), detail: redactAll(item.detail, current), actor: { ...item.actor, label: redactAll(item.actor.label, current) } }))
  }

  async function olderThanRecent(session: Session, after: number, limit: number): Promise<Outcome[]> {
    const stored = parseJsonl<Outcome>(await readFile(session.file, 'utf8').catch(() => ''))
    return stored.filter((item) => item.seq > after).slice(0, limit)
  }

  return {
    async read(key, after, limit, visible) {
      const session = await load(key)
      const known = await sync(key, session)
      if (!known && session.last === 0) return null
      if (visible !== undefined) return visiblePage(parseJsonl<Outcome>(await readFile(session.file, 'utf8').catch(() => '')), after, limit, visible)
      const first = session.recent[0]?.seq ?? 1
      const items = after <= 0 ? session.recent.slice(-limit) : after >= first - 1 ? session.recent.filter((item) => item.seq > after).slice(0, limit) : await olderThanRecent(session, after, limit)
      return { items: await redactedNow(items), totals: { passed: session.passed, failed: session.failed }, last: session.last }
    },
    async prune(maxAgeMs) {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        return 0
      }
      let removed = 0
      for (const name of names.filter((item) => item.endsWith('.jsonl'))) {
        const path = join(dir, name)
        const info = await stat(path).catch(() => null)
        if (info === null || now() - info.mtimeMs < maxAgeMs) continue
        const stem = name.slice(0, -'.jsonl'.length)
        await rm(path, { force: true })
        await rm(join(dir, `${stem}.state.json`), { force: true })
        for (const key of sessions.keys()) if (sessionFileStem(key) === stem) sessions.delete(key)
        removed += 1
      }
      return removed
    },
  }
}
