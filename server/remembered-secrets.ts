import { resolve } from 'node:path'

const byDir = new Map<string, Set<string>>()
const revisions = new Map<string, number>()

export function rememberSecrets(dir: string, values: Iterable<string | null | undefined>): void {
  const kept = byDir.get(resolve(dir)) ?? new Set<string>()
  const before = kept.size
  for (const value of values) if (typeof value === 'string' && value !== '') kept.add(value)
  byDir.set(resolve(dir), kept)
  if (kept.size > before) revisions.set(resolve(dir), secretsRevision(dir) + 1)
}

export const rememberedSecrets = (dir: string): string[] => [...(byDir.get(resolve(dir)) ?? [])]

export const secretsRevision = (dir: string): number => revisions.get(resolve(dir)) ?? 0
