import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'

import { proxied } from './local-access'
import { DIR_MODE, configDir } from './secrets'
import { atomicJson } from './workflows'

export const SESSION_COOKIE = 'skd_session'
export const SESSION_MS = 604_800_000
export const TOUCH_MS = 60_000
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
  touch(id: string): Promise<void>
  revoke(id: string): Promise<void>
  revokeUser(userId: string): Promise<number>
  revokeAll(): Promise<number>
  lastActive(): Record<string, number>
  count(): number
}

export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex')

async function load(file: string): Promise<z.infer<typeof fileSchema>> {
  const empty = { sessions: {}, lastActive: {} }
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`${file} could not be read, so everyone signs in again`)
    return empty
  }
  try {
    return fileSchema.parse(JSON.parse(raw))
  } catch {
    console.warn(`${file} could not be read, so everyone signs in again`)
    return empty
  }
}

export async function createSessionStore(options: { file?: string; clock?: () => number } = {}): Promise<SessionStore> {
  const file = options.file ?? join(configDir(), SESSIONS_FILE)
  const clock = options.clock ?? Date.now
  const loaded = await load(file)
  const sessions = new Map(Object.entries(loaded.sessions))
  const active = new Map(Object.entries(loaded.lastActive))
  let writes: Promise<unknown> = Promise.resolve()

  function persist(): Promise<void> {
    const snapshot = { sessions: Object.fromEntries(sessions), lastActive: Object.fromEntries(active) }
    const next = writes.then(async () => {
      await mkdir(dirname(file), { recursive: true, mode: DIR_MODE })
      await atomicJson(file, snapshot)
    })
    writes = next.catch(() => {})
    return next
  }

  function sweep(now: number): number {
    const stale = [...sessions].filter(([, session]) => now - session.expiresAt > SESSION_MS)
    for (const [id] of stale) sessions.delete(id)
    return stale.length
  }

  function capUser(userId: string): void {
    const own = [...sessions].filter(([, session]) => session.userId === userId).sort(([, a], [, b]) => a.createdAt - b.createdAt)
    for (const [id] of own.slice(0, Math.max(0, own.length - MAX_SESSIONS_PER_USER))) sessions.delete(id)
  }

  function revokeWhere(match: (session: Session) => boolean): Promise<number> {
    const doomed = [...sessions].filter(([, session]) => match(session))
    for (const [id] of doomed) sessions.delete(id)
    return doomed.length === 0 ? Promise.resolve(0) : persist().then(() => doomed.length)
  }

  if (sweep(clock()) > 0) await persist()

  return {
    async create(userId, epoch, login) {
      const now = clock()
      const token = randomBytes(32).toString('base64url')
      const id = sha256Hex(token)
      const session: Session = { userId, epoch, login, createdAt: now, expiresAt: now + SESSION_MS, lastSeenAt: now }
      sweep(now)
      sessions.set(id, session)
      active.set(userId, now)
      capUser(userId)
      await persist()
      return { token, id, session }
    },
    find(token) {
      if (!TOKEN_PATTERN.test(token)) return null
      const id = sha256Hex(token)
      const session = sessions.get(id)
      if (session === undefined) return null
      return { id, session, state: session.expiresAt > clock() ? 'live' : 'expired' }
    },
    async touch(id) {
      const now = clock()
      const session = sessions.get(id)
      if (session === undefined || session.expiresAt <= now || now - session.lastSeenAt < TOUCH_MS) return
      sessions.set(id, { ...session, lastSeenAt: now })
      active.set(session.userId, now)
      await persist()
    },
    async revoke(id) {
      if (sessions.delete(id)) await persist()
    },
    revokeUser: userId => revokeWhere(session => session.userId === userId),
    revokeAll: () => revokeWhere(() => true),
    lastActive: () => Object.fromEntries(active),
    count: () => sessions.size,
  }
}

const secureFlag = (request: Request): string => proxied(request) ? '; Secure' : ''

export function sessionCookie(token: string, request: Request): string {
  return `${SESSION_COOKIE}=${token}; ${COOKIE_FLAGS}; Max-Age=${SESSION_MS / 1000}${secureFlag(request)}`
}

export function clearedCookie(request: Request): string {
  return `${SESSION_COOKIE}=; ${COOKIE_FLAGS}; Max-Age=0${secureFlag(request)}`
}

export function cookieToken(request: Request): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at !== -1 && part.slice(0, at).trim() === SESSION_COOKIE) return part.slice(at + 1).trim() || null
  }
  return null
}

export function loginOf(request: Request): string | null {
  if (!proxied(request)) return null
  return request.headers.get('tailscale-user-login')?.trim().toLowerCase() || null
}
