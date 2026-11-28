export const LOGIN_FAILS = 5
export const LOGIN_LOCK_MS = 60_000
export const LIMITER_MAX_KEYS = 1000
export const VERIFY_SLOTS = 2
export const VERIFY_QUEUE = 8

type Entry = { fails: number; lastFailAt: number; lockedUntil: number }

export type LoginLimiter = {
  waitMs(email: string, login: string | null): number
  fail(email: string, login: string | null): { locked: boolean }
  succeed(email: string, login: string | null): void
}

export function createLoginLimiter(clock: () => number = Date.now): LoginLimiter {
  const entries = new Map<string, Entry>()
  const keyOf = (email: string, login: string | null): string => JSON.stringify([email.trim().toLowerCase(), login])
  const droppable = (entry: Entry, now: number): boolean => entry.lockedUntil <= now && now - entry.lastFailAt >= LOGIN_LOCK_MS
  const hasRoom = (now: number): boolean => entries.size < LIMITER_MAX_KEYS || [...entries.values()].some(entry => droppable(entry, now))

  function makeRoom(now: number): boolean {
    if (entries.size < LIMITER_MAX_KEYS) return true
    for (const [key, entry] of entries) if (droppable(entry, now)) entries.delete(key)
    return entries.size < LIMITER_MAX_KEYS
  }

  return {
    waitMs(email, login) {
      const now = clock()
      const entry = entries.get(keyOf(email, login))
      if (entry === undefined) return hasRoom(now) ? 0 : LOGIN_LOCK_MS
      return Math.max(0, entry.lockedUntil - now)
    },
    fail(email, login) {
      const now = clock()
      const key = keyOf(email, login)
      const entry = entries.get(key)
      if (entry !== undefined && entry.lockedUntil > now) return { locked: true }
      if (entry === undefined && !makeRoom(now)) return { locked: true }
      const fails = (entry?.lockedUntil === 0 ? entry.fails : 0) + 1
      const lockedUntil = fails >= LOGIN_FAILS ? now + LOGIN_LOCK_MS : 0
      entries.set(key, { fails, lastFailAt: now, lockedUntil })
      return { locked: lockedUntil !== 0 }
    },
    succeed(email, login) {
      entries.delete(keyOf(email, login))
    },
  }
}

export class Busy extends Error {
  constructor() {
    super('too many sign-ins at once')
  }
}

export function createVerifySlots(max = VERIFY_SLOTS, queue = VERIFY_QUEUE): { run<T>(work: () => Promise<T>): Promise<T> } {
  let running = 0
  const waiting: Array<() => void> = []

  async function run<T>(work: () => Promise<T>): Promise<T> {
    if (running < max) running += 1
    else if (waiting.length >= queue) throw new Busy()
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next === undefined) running -= 1
      else next()
    }
  }

  return { run }
}
