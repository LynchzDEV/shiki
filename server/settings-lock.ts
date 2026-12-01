import { AsyncLocalStorage } from 'node:async_hooks'
import { resolve } from 'node:path'

import { Elysia } from 'elysia'

type Held = { applying: string | null }

const held = new AsyncLocalStorage<Held>()
const inRequest = new AsyncLocalStorage<true>()
const freezes = new Map<string, () => string | null>()
let chain: Promise<unknown> = Promise.resolve()

export const halfApplied = (approvalId: string): string => `A change is half-applied. Fix it with shiki approvals retry ${approvalId}`

export class SettingsFrozen extends Error {
  constructor(readonly approvalId: string) {
    super(halfApplied(approvalId))
  }
}

export class SettingsUnlocked extends Error {}

export function withSettingsLock<T>(work: () => Promise<T>, applying: string | null = null): Promise<T> {
  const current = held.getStore()
  if (current !== undefined) return applying === null || current.applying === applying ? work() : held.run({ applying }, work)
  const run = chain.then(() => held.run({ applying }, work))
  chain = run.catch(() => undefined)
  return run
}

export function freezeSettings(base: string, applyingNow: () => string | null): void {
  freezes.set(resolve(base), applyingNow)
}

export function frozenBy(base: string): string | null {
  return freezes.get(resolve(base))?.() ?? null
}

export async function settingsWrite<T>(base: string, write: () => Promise<T>): Promise<T> {
  const current = held.getStore()
  if (current === undefined) {
    if (inRequest.getStore() === true) throw new SettingsUnlocked('A settings write ran outside the settings lock.')
    return withSettingsLock(() => settingsWrite(base, write))
  }
  const frozen = frozenBy(base)
  if (frozen !== null && current.applying !== frozen) throw new SettingsFrozen(frozen)
  return write()
}

type Handler = (...args: unknown[]) => unknown

export const settingsScope = new Elysia({ name: 'settings-scope' })
  .wrap(fn => ((...args: unknown[]) => inRequest.run(true, () => (fn as Handler)(...args))) as never)
  .onError({ as: 'global' }, ({ error, set }) => {
    if (!(error instanceof SettingsFrozen)) return
    set.status = 503
    return { error: error.message }
  })
