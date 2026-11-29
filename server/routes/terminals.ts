import { join } from 'node:path'
import { Elysia } from 'elysia'
import { parseTranscript, readTranscriptTail, statTranscript, type TranscriptMessage } from '../session-transcript'
import { TERMINALS_PEOPLE_ONLY, sentTurnToken } from '../turn-tokens'

const transcriptCache = new Map<string, { key: string; messages: TranscriptMessage[] }>()

import type { GuardContext } from '../auth'
import { gate, gateSocket, principalOf } from '../gate'
import { firstAdminNow, isMember, ownerOf, recentsKey } from '../ownership'
import { onSessionClosed, onTerminalRevoked, onUserClosed } from '../live-connections'
import { sameOrigin } from '../local-access'
import { checkDropSize, findOriginalFile, returnedOriginals, saveDroppedCopy, saveMemberDrop } from '../drops'
import { MAX_MODEL_LENGTH } from '../engines'
import type { Role } from '../bots'
import { mayOpenTerminal, readPolicy } from '../tool-policy'
import { MAX_TITLE_LENGTH, normalizeTitle, type TerminalRegistry } from '../terminals'
import { listSessions } from '../transcripts'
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
      })
      if (!result.ok) {
        set.status = result.status
        return { error: result.error }
      }
      return result.terminal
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
    .get('/api/terminals/sessions', async ({ query, set }) => {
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
      return { sessions: await sessionsFor(check.path) }
    })
    .get('/api/terminals', async ({ request }) => {
      await registry.refreshTitles()
      return { sessions: registry.list().filter(terminal => seesTerminal(request, terminal)) }
    })
    .onBeforeHandle(({ params, request, set }) => {
      const id = (params as Record<string, string | undefined> | undefined)?.id
      if (id === undefined || !isMember(principalOf(request)) || seesTerminal(request, registry.get(id) ?? registry.ended().find(terminal => terminal.id === id))) return
      set.status = 404
      return { error: NOT_FOUND }
    })
    .get('/api/terminals/:id/thread', async ({ params, set }) => {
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
      return {
        engine: record.engine,
        sessionId: record.sessionId,
        running: true,
        canReply: false,
        bound: info !== null,
        messages,
      }
    })
    .patch('/api/terminals/:id', ({ params, body, set }) => {
      const title = normalizeTitle((body as Record<string, unknown> | null)?.title)
      if (title === null) {
        set.status = 400
        return { error: `title must be 1-${MAX_TITLE_LENGTH} characters` }
      }
      if (!registry.rename(params.id, title)) {
        set.status = 404
        return { error: 'terminal not found' }
      }
      return registry.get(params.id)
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
      if (await terminalAllowed(roleOf, request)) return
      set.status = 403
      return TERMINALS_OFF
    },
    open(ws) {
      const id = ws.data.params.id
      if (!seesTerminal(ws.data.request, registry.get(id))) {
        ws.close(CLOSE_TERMINAL_NOT_FOUND, NOT_FOUND)
        return
      }
      const { userId, via, sessionId } = principalOf(ws.data.request)
      const signedOut = () => ws.close(CLOSE_SIGNED_OUT, 'signed out')
      const stopUser = via === 'session' && userId !== null ? onUserClosed(userId, signedOut) : () => {}
      const stopSession = via === 'session' && sessionId !== null ? onSessionClosed(sessionId, signedOut) : () => {}
      const stopTerminal = onTerminalRevoked(id, () => ws.close(CLOSE_SIGNED_OUT, 'access ended'))
      const stopWatching = (): void => { stopUser(); stopSession(); stopTerminal() }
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
