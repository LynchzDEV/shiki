import { readFile, stat } from 'node:fs/promises'

import type { JobRecord } from './jobs'
import { logSecrets, redactLogText } from './log-redaction'
import { logMessages, turnMessages, type ThreadMessage } from './threads'

export const TURN_CACHE_MAX_CHARS = 32 * 1024 * 1024

export type ThreadLogSource = { logPath: (jobId: string) => string; liveLog: ReadonlyMap<string, string> }

export type TurnCache = { assemble(chain: readonly JobRecord[], source: ThreadLogSource): Promise<ThreadMessage[]> }

type Secrets = ReadonlyArray<string | null>

type KeptTurn = { size: number; mtimeMs: number; ended: boolean; secrets: Secrets; messages: readonly ThreadMessage[]; chars: number }

const sameSecrets = (kept: Secrets, current: Secrets): boolean => kept === current || (kept.length === current.length && kept.every((value, index) => value === current[index]))

export function createTurnCache(maxChars = TURN_CACHE_MAX_CHARS): TurnCache {
  const kept = new Map<string, KeptTurn>()
  let keptChars = 0

  function forget(path: string): void {
    const turn = kept.get(path)
    if (turn === undefined) return
    kept.delete(path)
    keptChars -= turn.chars
  }

  function keep(path: string, turn: KeptTurn): void {
    forget(path)
    if (turn.chars > maxChars) return
    kept.set(path, turn)
    keptChars += turn.chars
    for (const oldest of kept.keys()) {
      if (keptChars <= maxChars) break
      forget(oldest)
    }
  }

  async function messagesOf(job: JobRecord, path: string, secrets: Secrets): Promise<readonly ThreadMessage[]> {
    // stat before the read: a log that grows mid-read stays keyed by its older size, so the next load reads it again
    const info = await stat(path).catch(() => null)
    if (info === null) return []
    const ended = job.status !== 'running'
    const hit = kept.get(path)
    if (hit !== undefined && hit.size === info.size && hit.mtimeMs === info.mtimeMs && hit.ended === ended && sameSecrets(hit.secrets, secrets)) {
      kept.delete(path)
      kept.set(path, hit)
      return hit.messages
    }
    const log = await readFile(path, 'utf8').catch(() => null)
    if (log === null) return []
    const messages = logMessages(job.id, redactLogText(log, secrets, { ended }))
    keep(path, { size: info.size, mtimeMs: info.mtimeMs, ended, secrets, messages, chars: JSON.stringify(messages).length })
    return messages
  }

  return {
    async assemble(chain, source) {
      const secrets = await logSecrets()
      const messages: ThreadMessage[] = []
      for (const job of chain) {
        const live = source.liveLog.get(job.id)
        const fromLog = live !== undefined ? logMessages(job.id, live) : await messagesOf(job, source.logPath(job.id), secrets)
        messages.push(...turnMessages(job, fromLog))
      }
      return messages
    },
  }
}

const shared = createTurnCache()

export const assembleCachedThread = (chain: readonly JobRecord[], source: ThreadLogSource): Promise<ThreadMessage[]> => shared.assemble(chain, source)
