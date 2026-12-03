import { stat } from 'node:fs/promises'
import { isLogEvent, mentionsLogEvent } from './log-events'
import { readRedactedLog } from './log-redaction'

export type ChatUsage = { contextPercent: number | null; costUsd: number | null }

type Kept = { size: number; mtimeMs: number; usage: ChatUsage }

export function logUsage(log: string): ChatUsage {
  let contextPercent: number | null = null
  let costUsd: number | null = null
  for (const line of log.split('\n')) {
    if (!mentionsLogEvent(line, 'context') && !line.includes('"total_cost_usd"')) continue
    try {
      const parsed = JSON.parse(line) as { type?: string; percentage?: unknown; total_cost_usd?: unknown }
      if (isLogEvent(parsed.type, 'context') && typeof parsed.percentage === 'number' && Number.isFinite(parsed.percentage)) contextPercent = parsed.percentage
      if (parsed.type === 'result' && typeof parsed.total_cost_usd === 'number' && Number.isFinite(parsed.total_cost_usd)) costUsd = parsed.total_cost_usd
    } catch {
      // a torn line mid-write is skipped
    }
  }
  return { contextPercent, costUsd }
}

export function createUsageCache(read: (path: string) => Promise<string> = path => readRedactedLog(path, { ended: true })): { usage(paths: readonly string[], engine: string): Promise<ChatUsage> } {
  const kept = new Map<string, Kept>()

  async function usageOf(path: string): Promise<ChatUsage | null> {
    const info = await stat(path).catch(() => null)
    if (info === null) {
      kept.delete(path)
      return null
    }
    const held = kept.get(path)
    if (held !== undefined && held.size === info.size && held.mtimeMs === info.mtimeMs) return held.usage
    const usage = logUsage(await read(path))
    kept.set(path, { size: info.size, mtimeMs: info.mtimeMs, usage })
    return usage
  }

  return {
    async usage(paths, engine) {
      let contextPercent: number | null = null
      let costUsd: number | null = null
      for (const path of paths) {
        const turn = await usageOf(path)
        if (turn === null) continue
        contextPercent = turn.contextPercent ?? contextPercent
        costUsd = turn.costUsd ?? costUsd
      }
      return { contextPercent, costUsd: engine === 'claude' ? costUsd : null }
    },
  }
}

export const chatUsageOf = createUsageCache()
