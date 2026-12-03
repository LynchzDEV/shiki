import { createHash, randomBytes } from 'node:crypto'

export type PendingSignIn = { verifier: string; clientId: string; clientSecret: string; by: string | null; via: string; roles: ('biz' | 'po' | 'dev')[]; epoch: number; serviceEpoch: number; expiresAt: number }

const PENDING_MS = 10 * 60_000
const stateKey = (state: string) => createHash('sha256').update(state).digest('hex')

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export function createPendingSignIns(clock: () => number = Date.now) {
  const pending = new Map<string, PendingSignIn>()
  const sweep = () => { for (const [key, entry] of pending) if (entry.expiresAt <= clock()) pending.delete(key) }
  return {
    has(state: string): boolean {
      sweep()
      return pending.has(stateKey(state))
    },
    put(entry: Omit<PendingSignIn, 'expiresAt'>): string {
      sweep()
      const state = randomBytes(32).toString('base64url')
      pending.set(stateKey(state), { ...entry, expiresAt: clock() + PENDING_MS })
      return state
    },
    take(state: string): PendingSignIn | null {
      sweep()
      const key = stateKey(state)
      const entry = pending.get(key) ?? null
      pending.delete(key)
      return entry
    },
  }
}

export type PersonalSignIn = {
  service: 'slack' | 'drive'; slot: string; userId: string | null; sessionId: string | null; redirectUri: string; verifier: string; epoch: number; serviceEpoch: number
  code?: string; error?: string; expiresAt: number
}

export function createPersonalSignIns(clock: () => number = Date.now) {
  const pending = new Map<string, PersonalSignIn>()
  const sweep = () => { for (const [key, entry] of pending) if (entry.expiresAt <= clock()) pending.delete(key) }
  const found = (state: string): PersonalSignIn | null => {
    sweep()
    return pending.get(stateKey(state)) ?? null
  }
  return {
    put(entry: Omit<PersonalSignIn, 'expiresAt' | 'code' | 'error'>): string {
      sweep()
      const state = randomBytes(32).toString('base64url')
      pending.set(stateKey(state), { ...entry, expiresAt: clock() + PENDING_MS })
      return state
    },
    peek: found,
    answer(state: string, service: PersonalSignIn['service'], answer: { code: string } | { error: string }): PersonalSignIn | null {
      const entry = found(state)
      if (entry === null || entry.service !== service || entry.code !== undefined || entry.error !== undefined) return null
      const answered = { ...entry, ...answer }
      pending.set(stateKey(state), answered)
      return answered
    },
    take(state: string): PersonalSignIn | null {
      const entry = found(state)
      pending.delete(stateKey(state))
      return entry
    },
  }
}

export type PersonalSignIns = ReturnType<typeof createPersonalSignIns>
