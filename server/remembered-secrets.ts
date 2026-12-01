import { resolve } from 'node:path'

const byDir = new Map<string, Set<string>>()
const revisions = new Map<string, number>()
const lastOrder = new Map<string, ReadonlyArray<string | null>>()

const bumpRevision = (dir: string): void => void revisions.set(resolve(dir), secretsRevision(dir) + 1)

export function rememberSecrets(dir: string, values: Iterable<string | null | undefined>): void {
  const kept = byDir.get(resolve(dir)) ?? new Set<string>()
  const before = kept.size
  for (const value of values) if (typeof value === 'string' && value !== '') kept.add(value)
  byDir.set(resolve(dir), kept)
  if (kept.size > before) bumpRevision(dir)
}

export function noteSecretOrder(dir: string, ordered: ReadonlyArray<string | null>): void {
  const last = lastOrder.get(resolve(dir))
  if (last?.length === ordered.length && last.every((value, at) => value === ordered[at])) return
  lastOrder.set(resolve(dir), [...ordered])
  bumpRevision(dir)
}

export const rememberedSecrets = (dir: string): string[] => [...(byDir.get(resolve(dir)) ?? [])]

export const secretsRevision = (dir: string): number => revisions.get(resolve(dir)) ?? 0
