import type { JobRecord } from './jobs'
import { ranOnOf } from './turn-engine'

const UNDATED_LIMIT_MS = 60 * 60_000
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

export function limitedAis(jobs: Iterable<JobRecord>, now: number): Set<string> {
  const latest = new Map<string, JobRecord>()
  for (const job of jobs) {
    if (job.purpose !== 'chat' || job.status === 'running' || job.endedAt === undefined || job.endedAt === null) continue
    const ai = ranOnOf(job)
    if ((latest.get(ai)?.endedAt ?? 0) < job.endedAt) latest.set(ai, job)
  }
  const limited = new Set<string>()
  for (const [ai, job] of latest) {
    if (job.limit === undefined) continue
    if (job.limit.resetsAt === undefined ? job.endedAt! > now - UNDATED_LIMIT_MS : job.limit.resetsAt > now) limited.add(ai)
  }
  return limited
}
