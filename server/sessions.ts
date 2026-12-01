import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'

import { accessEmailOf, proxied } from './local-access'
import { DIR_MODE, configDir } from './secrets'
import { atomicJson } from './workflows'

export const SESSION_COOKIE = 'skd_session'
export const TAILNET_SESSION_COOKIE = `__Host-${SESSION_COOKIE}`
export const SESSION_MS = 604_800_000
export const TOUCH_MS = 60_000
export const REPLACED_MS = 60_000
export const MAX_SESSIONS_PER_USER = 20
export const SESSIONS_FILE = 'sessions.json'

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const COOKIE_FLAGS = 'Path=/; HttpOnly; SameSite=Strict'

const sessionSchema = z.object({
  userId: z.string().min(1).max(200),
  epoch: z.number().int().nonnegative(),
  login: z.string().max(320).nullable(),
  createdAt: z.number(),
  expiresAt: z.number(),
  lastSeenAt: z.number(),
})
const fileSchema = z.object({
  sessions: z.record(z.string().regex(/^[0-9a-f]{64}$/), sessionSchema),
  lastActive: z.record(z.string(), z.number()),
})

export type Session = z.infer<typeof sessionSchema>

export type SessionStore = {
  create(userId: string, epoch: number, login: string | null): Promise<{ token: string; id: string; session: Session }>
  find(token: string): { id: string; session: Session; state: 'live' | 'expired' } | null
  replaced(token: string): boolean
  markReplaced(id: string): void
  touch(id: string): Promise<void>
  reissue(id: string, epoch: number): Promise<{ token: string; id: string; session: Session } | null>
  revoke(id: string): Promise<void>
  revokeUser(userId: string): Promise<number>
  revokeAll(): Promise<number>
  lastActive(): Record<string, number>
  count(): number
}

export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex')

type State = { sessions: ReadonlyMap<string, Session>; active: ReadonlyMap<string, number> }

const emptyState = (): State => ({ sessions: new Map(), active: new Map() })

async function readState(file: string): Promise<State> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
    throw error
  }
  try {
    const parsed = fileSchema.parse(JSON.parse(raw))
    return { sessions: new Map(Object.entries(parsed.sessions)), active: new Map(Object.entries(parsed.lastActive)) }
  } catch {
    console.warn(`${file} could not be read, so everyone signs in again`)
    return emptyState()
  }
}

const withoutStale = (sessions: ReadonlyMap<string, Session>, now: number): Map<string, Session> =>
  new Map([...sessions].filter(([, session]) => now - session.expiresAt <= SESSION_MS))

function cappedFor(sessions: Map<string, Session>, userId: string): Map<string, Session> {
  const own = [...sessions].filter(([, session]) => session.userId === userId).sort(([, a], [, b]) => a.createdAt - b.createdAt)
  const dropped = new Set(own.slice(0, Math.max(0, own.length - MAX_SESSIONS_PER_USER)).map(([id]) => id))
  return new Map([...sessions].filter(([id]) => !dropped.has(id)))
}

export async function createSessionStore(options: { file?: string; clock?: () => number } = {}): Promise<SessionStore> {
  const file = options.file ?? join(configDir(), SESSIONS_FILE)
  const clock = options.clock ?? Date.now
  let state = await readState(file).catch(() => {
    console.warn(`${file} could not be read, so everyone signs in again`)
    return emptyState()
  })
  let writes: Promise<unknown> = Promise.resolve()
  const replacedUntil = new Map<string, number>()
  const markReplaced = (id: string): void => {
    const at = clock()
    for (const [replacedId, until] of replacedUntil) if (until <= at) replacedUntil.delete(replacedId)
    replacedUntil.set(id, at + REPLACED_MS)
  }

  function mutate<T>(change: (disk: State, now: number) => { next: State; result: T }): Promise<T> {
    const run = writes.then(async () => {
      const disk = await readState(file)
      const { next, result } = change(disk, clock())
      if (next !== disk) {
        await mkdir(dirname(file), { recursive: true, mode: DIR_MODE })
        await atomicJson(file, { sessions: Object.fromEntries(next.sessions), lastActive: Object.fromEntries(next.active) })
      }
      state = next
      return result
    })
    writes = run.catch(() => {})
    return run
  }

  function revokeWhere(match: (session: Session, id: string) => boolean): Promise<number> {
    return mutate(disk => {
      const kept = new Map([...disk.sessions].filter(([id, session]) => !match(session, id)))
      const count = disk.sessions.size - kept.size
      return { next: count === 0 ? disk : { ...disk, sessions: kept }, result: count }
    })
  }

  const now = clock()
  if ([...state.sessions.values()].some(session => now - session.expiresAt > SESSION_MS)) {
    await mutate(disk => ({ next: { ...disk, sessions: withoutStale(disk.sessions, now) }, result: undefined }))
  }

  return {
    create(userId, epoch, login) {
      const token = randomBytes(32).toString('base64url')
      const id = sha256Hex(token)
      return mutate((disk, at) => {
        const session: Session = { userId, epoch, login, createdAt: at, expiresAt: at + SESSION_MS, lastSeenAt: at }
        const sessions = cappedFor(new Map([...withoutStale(disk.sessions, at), [id, session]]), userId)
        return { next: { sessions, active: new Map([...disk.active, [userId, at]]) }, result: { token, id, session } }
      })
    },
    find(token) {
      if (!TOKEN_PATTERN.test(token)) return null
      const id = sha256Hex(token)
      const session = state.sessions.get(id)
      if (session === undefined) return null
      return { id, session, state: session.expiresAt > clock() ? 'live' : 'expired' }
    },
    replaced: token => (replacedUntil.get(sha256Hex(token)) ?? 0) > clock(),
    markReplaced,
    async touch(id) {
      const due = (session: Session | undefined, at: number): session is Session => session !== undefined && session.expiresAt > at && at - session.lastSeenAt >= TOUCH_MS
      if (!due(state.sessions.get(id), clock())) return
      await mutate((disk, at) => {
        const session = disk.sessions.get(id)
        if (!due(session, at)) return { next: disk, result: undefined }
        return { next: { sessions: new Map([...disk.sessions, [id, { ...session, lastSeenAt: at }]]), active: new Map([...disk.active, [session.userId, at]]) }, result: undefined }
      })
    },
    async reissue(id, epoch) {
      const token = randomBytes(32).toString('base64url')
      const nextId = sha256Hex(token)
      const reissued = await mutate((disk, at) => {
        const current = disk.sessions.get(id)
        if (current === undefined || current.expiresAt <= at) return { next: disk, result: null }
        const session: Session = { ...current, epoch, lastSeenAt: at }
        const sessions = new Map([...[...disk.sessions].filter(([, other]) => other.userId !== current.userId), [nextId, session]])
        return { next: { sessions, active: new Map([...disk.active, [current.userId, at]]) }, result: { token, id: nextId, session } }
      })
      if (reissued !== null) markReplaced(id)
      return reissued
    },
    async revoke(id) {
      await revokeWhere((_, candidate) => candidate === id)
    },
    revokeUser: userId => revokeWhere(session => session.userId === userId),
    revokeAll: () => revokeWhere(() => true),
    lastActive: () => Object.fromEntries(state.active),
    count: () => state.sessions.size,
  }
}

const cookieName = (request: Request): string => proxied(request) ? TAILNET_SESSION_COOKIE : SESSION_COOKIE
const secureFlag = (request: Request): string => proxied(request) ? '; Secure' : ''

export function sessionCookie(token: string, request: Request): string {
  return `${cookieName(request)}=${token}; ${COOKIE_FLAGS}; Max-Age=${SESSION_MS / 1000}${secureFlag(request)}`
}

export function clearedCookie(request: Request): string {
  return `${cookieName(request)}=; ${COOKIE_FLAGS}; Max-Age=0${secureFlag(request)}`
}

export function cookieToken(request: Request): string | null {
  const name = cookieName(request)
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim() || null
  }
  return null
}

export function loginOf(request: Request): string | null {
  if (!proxied(request)) return null
  return accessEmailOf(request) ?? (request.headers.get('tailscale-user-login')?.trim().toLowerCase() || null)
}
