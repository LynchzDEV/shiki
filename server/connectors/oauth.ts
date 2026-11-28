import { createHash, randomBytes } from 'node:crypto'

export type PendingSignIn = { verifier: string; clientId: string; clientSecret: string; by: string | null; via: string; roles: ('biz' | 'po' | 'dev')[]; expiresAt: number }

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
