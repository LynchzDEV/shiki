import type { JobRecord } from './jobs'
import { ranOnOf } from './turn-engine'

export const SWITCH_GRACE_MS = 30_000

export function nextUntriedAi(allowed: string[], tried: string[], from: string): string | null {
  const start = allowed.indexOf(from) + 1
  for (let step = 0; step < allowed.length; step++) {
    const candidate = allowed[(start + step) % allowed.length]!
    if (!tried.includes(candidate)) return candidate
  }
  return null
}

export function triedAis(failed: JobRecord, getJob: (id: string) => JobRecord | undefined): string[] {
  const tried: string[] = []
  const seen = new Set<string>()
  for (let turn: JobRecord | undefined = failed; turn !== undefined && !seen.has(turn.id); turn = turn.cutOff === undefined ? undefined : getJob(turn.cutOff)) {
    seen.add(turn.id)
    tried.push(ranOnOf(turn))
  }
  return tried
}
