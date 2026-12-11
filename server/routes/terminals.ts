import { join } from 'node:path'
import { Elysia } from 'elysia'
import { parseTranscript, readTranscriptTail, statTranscript, type TranscriptMessage } from '../session-transcript'
import { TERMINALS_PEOPLE_ONLY, sentTurnToken } from '../turn-tokens'

const transcriptCache = new Map<string, { key: string; messages: TranscriptMessage[] }>()

import type { GuardContext } from '../auth'
import { gate, gateSocket, openNow, principalOf, staleOpen } from '../gate'
import { codexPersonFor } from '../codex-person-home'
import { firstAdminNow, isMember, ownerOf, recentsKey, requestReader, sessionSource, sourceChatOf, type Reader } from '../ownership'
import { onOpenClosed, onSessionClosed, onTerminalRevoked, onUserClosed } from '../live-connections'
import { sameOrigin } from '../local-access'
import { checkDropSize, findOriginalFile, returnedOriginals, saveDroppedCopy, saveMemberDrop } from '../drops'
import { MAX_MODEL_LENGTH } from '../engines'
import type { Role } from '../bots'
import { mayOpenTerminal, readPolicy } from '../tool-policy'
import { MAX_TITLE_LENGTH, normalizeTitle, type TerminalRegistry } from '../terminals'
import { listSessions, transcriptExists } from '../transcripts'
import { configDir } from '../secrets'
import { validateWorkspaceCwd } from '../workspace'

export const CLOSE_TERMINAL_NOT_FOUND = 4404
export const CLOSE_TERMINAL_ENDED = 4410
export const CLOSE_SIGNED_OUT = 4401
export const MAX_INITIAL_PROMPT_LENGTH = 8000
const RESUME_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type ControlMessage =
  | { kind: 'resize'; cols: unknown; rows: unknown }
  | { kind: 'data'; data: string }
  | { kind: 'ignore' }

function decodeBinary(message: unknown): string | null {
  if (message instanceof ArrayBuffer) return new TextDecoder().decode(message)
  if (ArrayBuffer.isView(message)) {
    const view = message as ArrayBufferView
    return new TextDecoder().decode(
      new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
    )
  }
  return null
}

// Elysia coerces string frames (JSON, numerics, booleans) before any hook sees them, so keystrokes ride binary frames.
export function readSocketMessage(message: unknown): ControlMessage {
  const binary = decodeBinary(message)
  if (binary !== null) return { kind: 'data', data: binary }
  if (message === null || typeof message !== 'object') return { kind: 'ignore' }

  const payload = message as Record<string, unknown>
  if (payload.type === 'resize') return { kind: 'resize', cols: payload.cols, rows: payload.rows }
  if (payload.type === 'data' && typeof payload.data === 'string') {
    return { kind: 'data', data: payload.data }
  }
  return { kind: 'ignore' }
}

type TerminalHelpers = {
  find?: typeof findOriginalFile
  save?: typeof saveDroppedCopy
  listSessions?: typeof listSessions
  roleOf?: (request: Request) => Role
}

const defaultRoleOf = (request: Request): Role => principalOf(request).role
const NOT_FOUND = 'terminal not found'

function seesTerminal(request: Request, terminal: { owner?: string } | undefined): boolean {
  const principal = principalOf(request)
  return terminal !== undefined && (!isMember(principal) || ownerOf(terminal, firstAdminNow()) === principal.userId)
}
const SESSION_NOT_FOUND = 'session not found'

type TerminalLike = { id: string; owner?: string; engine: string; createdAt: number; sessionId: string | null; sourceChat?: string }

const readsContent = (reader: Reader | null, terminal: TerminalLike | undefined): boolean => terminal !== undefined && (reader === null || reader.terminal(terminal))

export function privateTerminal(terminal: TerminalLike): { id: string; owner?: string; engine: string; createdAt: number; private: true } {
  return { id: terminal.id, ...(terminal.owner === undefined ? {} : { owner: terminal.owner }), engine: terminal.engine, createdAt: terminal.createdAt, private: true }
}

async function resumeSource(request: Request, cwd: string, sessionId: string): Promise<{ sourceChat?: string; claimant?: string } | null> {
  const principal = principalOf(request)
  const check = await validateWorkspaceCwd(cwd, undefined, { requireGit: false })
  const exists = check.ok && await transcriptExists(check.path, sessionId)
  const source = sessionSource(sessionId, exists)
  const reader = await requestReader(request)
  if (reader === null) return source === null ? {} : sourceChatOf(source)
  if (source === null || !reader.session(sessionId, exists)) return null
  return { ...sourceChatOf(source), ...(principal.userId === null ? {} : { claimant: principal.userId }) }
}

const contentRoutes = new Set(['GET /api/terminals/:id/thread', 'PATCH /api/terminals/:id'])
const socketReads = new WeakMap<Request, boolean>()
const TERMINALS_OFF = 'Terminals are off for your role.'
const terminalAllowed = async (roleOf: (request: Request) => Role, request: Request) => mayOpenTerminal(roleOf(request), await readPolicy())

function terminalApi(registry: TerminalRegistry, helpers: TerminalHelpers) {
  const find = helpers.find ?? findOriginalFile
  const save = helpers.save ?? saveDroppedCopy
  const sessionsFor = helpers.listSessions ?? listSessions
  const roleOf = helpers.roleOf ?? defaultRoleOf
  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(({ request, set }) => {
      if (!sentTurnToken(request)) return
      set.status = 403
      return { error: TERMINALS_PEOPLE_ONLY }
    })
    .onBeforeHandle(async ({ request, set }) => {
      if (await terminalAllowed(roleOf, request)) return
      set.status = 403
      return { error: TERMINALS_OFF }
    })
    .post('/api/terminals', async ({ body, request, set }) => {
      const payload = body as Record<string, unknown> | null
      if (typeof payload?.engine !== 'string' || typeof payload.cwd !== 'string') {
        set.status = 400
        return { error: 'engine and cwd are required' }
      }
      const model = typeof payload.model === 'string' && payload.model !== '' ? payload.model : undefined
      if (model !== undefined && model.length > MAX_MODEL_LENGTH) {
        set.status = 400
        return { error: 'model too long' }
      }
      const resumeSessionId =
        typeof payload.resumeSessionId === 'string' ? payload.resumeSessionId : undefined
      if (resumeSessionId !== undefined && !RESUME_ID_PATTERN.test(resumeSessionId)) {
        set.status = 400
        return { error: 'invalid session id' }
      }
      const initialPrompt = typeof payload.initialPrompt === 'string' && payload.initialPrompt.trim() !== '' ? payload.initialPrompt.trim() : undefined
      if (initialPrompt !== undefined && initialPrompt.length > MAX_INITIAL_PROMPT_LENGTH) {
        set.status = 400
        return { error: 'initialPrompt too long' }
      }
      if (initialPrompt !== undefined && resumeSessionId !== undefined) {
        set.status = 400
        return { error: 'initialPrompt cannot be used when resuming' }
      }
      const resumed = resumeSessionId === undefined ? {} : await resumeSource(request, payload.cwd, resumeSessionId)
      if (resumed === null) {
        set.status = 404
        return { error: SESSION_NOT_FOUND }
      }
      const title = typeof payload.title === 'string' ? payload.title : undefined
      if (['workflowId', 'revision'].some(key => payload[key] !== undefined && (typeof payload[key] !== 'string' || payload[key] === ''))) {
        set.status = 400
        return { error: 'Workflow and version must be nonempty identifiers' }
      }
      const result = await registry.createTerminal({
        engine: payload.engine,
        cwd: payload.cwd,
        cols: payload.cols,
        rows: payload.rows,
        workflowId: payload.workflowId as string | undefined,
        revision: payload.revision as string | undefined,
        ...(model === undefined ? {} : { model }),
        ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
        ...(initialPrompt === undefined ? {} : { initialPrompt }),
        ...(title === undefined ? {} : { title }),
        ...(principalOf(request).userId === null ? {} : { owner: principalOf(request).userId! }),
        ...(codexPersonFor(principalOf(request).userId, firstAdminNow()) === null ? {} : { codexPerson: principalOf(request).userId! }),
        ...resumed,
      })
      if (!result.ok) {
        set.status = result.status
        return { error: result.error }
      }
      if (!staleOpen(request)) return result.terminal
      set.status = 404
      return { error: NOT_FOUND }
    })
    .post('/api/terminals/drops', async ({ body, request, set }) => {
      const payload = body as Record<string, unknown> | null
      const file = payload?.file instanceof File ? payload.file : null
      if (file === null) {
        set.status = 400
        return { error: 'file is required' }
      }
      if (!checkDropSize(file.size)) {
        set.status = 413
        return { error: 'file too large' }
      }
      const rawModified = typeof payload?.lastModified === 'string' ? Number(payload.lastModified) : Number.NaN
      const lastModified = Number.isFinite(rawModified) ? rawModified : Date.now()
      const found = await find({ name: file.name, size: file.size, lastModified })
      if (found !== null) {
        returnedOriginals.add(found)
        return { path: found, original: true }
      }
      const principal = principalOf(request)
      if (!isMember(principal)) return { path: await save(file.name, await file.arrayBuffer()), original: false }
      return { path: await saveMemberDrop(file.name, new Uint8Array(await file.arrayBuffer()), join(configDir(), 'drops', recentsKey(principal.userId, firstAdminNow()))), original: false }
    })
    .get('/api/terminals/sessions', async ({ query, set, request }) => {
      const cwd = typeof query.cwd === 'string' ? query.cwd : ''
      if (cwd === '') {
        set.status = 400
        return { error: 'cwd is required' }
      }
      const check = await validateWorkspaceCwd(cwd, undefined, { requireGit: false })
      if (!check.ok) {
        set.status = 400
        return { error: check.error }
      }
      const sessions = await sessionsFor(check.path)
      const reader = await requestReader(request)
      if (reader === null) return { sessions }
      return { sessions: sessions.filter(session => reader.session(session.id, true)) }
    })
    .get('/api/terminals', async ({ request }) => {
      await registry.refreshTitles()
      const reader = await requestReader(request)
      return { sessions: registry.list().filter(terminal => seesTerminal(request, terminal)).map(terminal => readsContent(reader, terminal) ? terminal : privateTerminal(terminal)) }
    })
    .onBeforeHandle(async ({ params, request, set, route }) => {
      const id = (params as Record<string, string | undefined> | undefined)?.id
      if (id === undefined) return
      const terminal = registry.get(id) ?? registry.ended().find(entry => entry.id === id)
      const content = contentRoutes.has(`${request.method} ${route}`)
      if (content ? readsContent(await requestReader(request), terminal) : (!isMember(principalOf(request)) || seesTerminal(request, terminal))) return
      set.status = 404
      return { error: NOT_FOUND }
    })
    .get('/api/terminals/:id/thread', async ({ params, set, request }) => {
      const record = registry.get(params.id)
      if (record === undefined) {
        set.status = 404
        return { error: 'terminal not found' }
      }
      const path = await registry.transcriptPath(params.id)
      const info = path === null ? null : await statTranscript(path)
      const key = info === null ? '' : `${path}:${info.mtimeMs}:${info.size}`
      let messages: TranscriptMessage[] = []
      if (info !== null) {
        const cached = transcriptCache.get(params.id)
        if (cached?.key === key) messages = cached.messages
        else {
          const text = await readTranscriptTail(path!)
          messages = text === null ? [] : parseTranscript(record.engine, text)
          transcriptCache.set(params.id, { key, messages })
        }
      } else transcriptCache.delete(params.id)
      if (!readsContent(await requestReader(request), registry.get(params.id))) {
        set.status = 404
        return { error: NOT_FOUND }
      }
      return {
        engine: record.engine,
        sessionId: record.sessionId,
        running: true,
        canReply: false,
        bound: info !== null,
        messages,
      }
    })
    .patch('/api/terminals/:id', ({ params, body, set, request }) => {
      const title = normalizeTitle((body as Record<string, unknown> | null)?.title)
      if (title === null) {
        set.status = 400
        return { error: `title must be 1-${MAX_TITLE_LENGTH} characters` }
      }
      if (!registry.rename(params.id, title) || staleOpen(request)) {
        set.status = 404
        return { error: 'terminal not found' }
      }
      return registry.get(params.id)
    })
    .post('/api/terminals/:id/account', async ({ params, body, set, request }) => {
      const asked = (body as Record<string, unknown> | null)?.account
      if (asked !== null && typeof asked !== 'string') {
        set.status = 400
        return { error: 'account must be a Claude account name or "main"' }
      }
      if (registry.get(params.id) === undefined || staleOpen(request)) {
        set.status = 404
        return { error: 'terminal not found' }
      }
      const switched = await registry.switchAccount(params.id, asked === 'main' ? null : asked)
      if (!switched.ok) {
        set.status = switched.status
        return { error: switched.error }
      }
      return switched.record
    })
    .delete('/api/terminals/:id', ({ params, set }) => {
      if (!registry.remove(params.id)) {
        set.status = 404
        return { error: 'terminal not found' }
      }
      return { ok: true }
    })
}

function terminalSocket(registry: TerminalRegistry, roleOf: (request: Request) => Role) {
  const detachers = new Map<string, () => void>()

  function detach(key: string): void {
    detachers.get(key)?.()
    detachers.delete(key)
  }

  return new Elysia().ws('/ws/terminal/:id', {
    async beforeHandle(context) {
      const { request, set } = context
      const refused = await gateSocket(context as unknown as GuardContext)
      if (refused !== undefined) return refused
      if (sentTurnToken(request)) {
        set.status = 403
        return TERMINALS_PEOPLE_ONLY
      }
      if (!sameOrigin(request)) {
        set.status = 403
        return 'local access only'
      }
      if (!(await terminalAllowed(roleOf, request))) {
        set.status = 403
        return TERMINALS_OFF
      }
      const terminal = registry.get((context.params as { id: string }).id)
      socketReads.set(request, seesTerminal(request, terminal) && readsContent(await requestReader(request), terminal))
    },
    open(ws) {
      const id = ws.data.params.id
      if (socketReads.get(ws.data.request) !== true) {
        ws.close(CLOSE_TERMINAL_NOT_FOUND, NOT_FOUND)
        return
      }
      const principal = principalOf(ws.data.request)
      const { userId, via, sessionId } = principal
      const signedOut = () => ws.close(CLOSE_SIGNED_OUT, 'signed out')
      if (via === 'open' && !openNow(principal)) {
        signedOut()
        return
      }
      const stopUser = via === 'session' && userId !== null ? onUserClosed(userId, signedOut) : () => {}
      const stopSession = via === 'session' && sessionId !== null ? onSessionClosed(sessionId, signedOut) : () => {}
      const stopOpen = via === 'open' ? onOpenClosed(signedOut) : () => {}
      const stopTerminal = onTerminalRevoked(id, () => ws.close(CLOSE_SIGNED_OUT, 'access ended'))
      const stopWatching = (): void => { stopUser(); stopSession(); stopOpen(); stopTerminal() }
      const replay = registry.replay(id)
      if (replay !== '') ws.send(replay)
      detach(ws.id)
      detachers.set(
        ws.id,
        registry.subscribe(
          id,
          (chunk) => {
            ws.send(chunk)
          },
          () => {
            ws.close(CLOSE_TERMINAL_ENDED, 'terminal ended')
          },
        ),
      )
      const unsubscribe = detachers.get(ws.id)!
      detachers.set(ws.id, () => { unsubscribe(); stopWatching() })
    },
    message(ws, message) {
      if (socketReads.get(ws.data.request) !== true) return
      const id = ws.data.params.id
      const control = readSocketMessage(message)
      if (control.kind === 'resize') registry.resize(id, control.cols, control.rows)
      else if (control.kind === 'data') registry.write(id, control.data)
    },
    close(ws) {
      detach(ws.id)
    },
  })
}

export function terminalsRoutes(registry: TerminalRegistry, helpers: TerminalHelpers = {}): Elysia {
  return new Elysia().use(terminalApi(registry, helpers)).use(terminalSocket(registry, helpers.roleOf ?? defaultRoleOf)) as unknown as Elysia
}
