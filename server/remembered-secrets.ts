import { resolve } from 'node:path'

const byDir = new Map<string, Set<string>>()

export function rememberSecrets(dir: string, values: Iterable<string | null | undefined>): void {
  const kept = byDir.get(resolve(dir)) ?? new Set<string>()
  for (const value of values) if (typeof value === 'string' && value !== '') kept.add(value)
  byDir.set(resolve(dir), kept)
}

export const rememberedSecrets = (dir: string): string[] => [...(byDir.get(resolve(dir)) ?? [])]
