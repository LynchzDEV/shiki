import { createHash } from 'node:crypto'

export const LOGIN_FAILS = 5
export const LOGIN_LOCK_MS = 60_000
export const LIMITER_MAX_KEYS = 1000
export const VERIFY_SLOTS = 2
export const VERIFY_QUEUE = 8

type Entry = { fails: number; pending: number; lastFailAt: number; lockedUntil: number }

export type LoginTry =
  | { ok: true; matched(): void; failed(): { locked: boolean }; cancel(): void }
  | { ok: false; waitMs: number }

export type LoginLimiter = { reserve(email: string, login: string | null): LoginTry; keys(): string[] }

export function createLoginLimiter(clock: () => number = Date.now): LoginLimiter {
  const entries = new Map<string, Entry>()
  const keyOf = (email: string, login: string | null): string => createHash('sha256').update(JSON.stringify([email.trim().toLowerCase(), login])).digest('hex')
  const droppable = (entry: Entry, now: number): boolean => entry.pending === 0 && entry.lockedUntil <= now && now - entry.lastFailAt >= LOGIN_LOCK_MS

  function makeRoom(now: number): boolean {
    if (entries.size < LIMITER_MAX_KEYS) return true
    for (const [key, entry] of entries) if (droppable(entry, now)) entries.delete(key)
    return entries.size < LIMITER_MAX_KEYS
  }

  function settle(key: string, change: (entry: Entry, now: number) => Entry): void {
    const entry = entries.get(key)
    if (entry === undefined) return
    const next = change(entry, clock())
    if (next.fails === 0 && next.pending === 0) entries.delete(key)
    else entries.set(key, next)
  }

  function reserve(email: string, login: string | null): LoginTry {
    const now = clock()
    const key = keyOf(email, login)
    const found = entries.get(key)
    if (found !== undefined && found.lockedUntil > now) return { ok: false, waitMs: found.lockedUntil - now }
    if (found === undefined && !makeRoom(now)) return { ok: false, waitMs: LOGIN_LOCK_MS }
    const entry = found === undefined ? { fails: 0, pending: 0, lastFailAt: 0, lockedUntil: 0 } : found.lockedUntil === 0 ? found : { ...found, fails: 0, lockedUntil: 0 }
    if (entry.fails + entry.pending >= LOGIN_FAILS) return { ok: false, waitMs: LOGIN_LOCK_MS }
    entries.set(key, { ...entry, pending: entry.pending + 1 })
    let settled = false
    const once = (change: (entry: Entry, now: number) => Entry): void => {
      if (settled) return
      settled = true
      settle(key, change)
    }
    return {
      ok: true,
      matched: () => { once(current => ({ ...current, pending: current.pending - 1, fails: 0, lockedUntil: 0 })) },
      cancel: () => { once(current => ({ ...current, pending: current.pending - 1 })) },
      failed: () => {
        let locked = false
        once((current, at) => {
          const fails = current.fails + 1
          locked = fails >= LOGIN_FAILS
          return { fails, pending: current.pending - 1, lastFailAt: at, lockedUntil: locked ? at + LOGIN_LOCK_MS : 0 }
        })
        return { locked }
      },
    }
  }

  return { reserve, keys: () => [...entries.keys()] }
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
