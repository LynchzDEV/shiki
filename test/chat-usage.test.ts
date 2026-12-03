import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUsageCache, logUsage } from '../server/chat-usage'

const context = (percentage: number) => JSON.stringify({ type: 'skd_context', percentage })
const cost = (total: number) => JSON.stringify({ type: 'result', total_cost_usd: total })

describe('chat usage', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'chat-usage-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function logFile(name: string, lines: string[]): string {
    const path = join(dir, name)
    writeFileSync(path, lines.join('\n') + '\n')
    return path
  }

  test('logUsage takes the last context percentage and the last cost in a log', () => {
    const log = [context(12.5), cost(0.5), context(40), cost(1.25)].join('\n')
    expect(logUsage(log)).toEqual({ contextPercent: 40, costUsd: 1.25 })
  })

  test('logUsage ignores a torn line', () => {
    const log = [context(10), '{"type":"skd_context","percen', cost(2)].join('\n')
    expect(logUsage(log)).toEqual({ contextPercent: 10, costUsd: 2 })
  })

  test('usage takes each value from the last turn that reports it', async () => {
    const a = logFile('a.log', [context(30), cost(1)])
    const b = logFile('b.log', [context(50)])
    expect(await createUsageCache().usage([a, b], 'claude')).toEqual({ contextPercent: 50, costUsd: 1 })
  })

  test('usage reports no cost for engines other than claude', async () => {
    const a = logFile('a.log', [context(30), cost(1)])
    const b = logFile('b.log', [context(50)])
    expect(await createUsageCache().usage([a, b], 'codex')).toEqual({ contextPercent: 50, costUsd: null })
  })

  test('usage reads an unchanged log once', async () => {
    const a = logFile('a.log', [context(30)])
    const b = logFile('b.log', [context(50)])
    let reads = 0
    const cache = createUsageCache(async (path) => { reads += 1; return await Bun.file(path).text() })
    await cache.usage([a, b], 'claude')
    await cache.usage([a, b], 'claude')
    expect(reads).toBe(2)
    appendFileSync(b, context(60) + '\n')
    expect(await cache.usage([a, b], 'claude')).toEqual({ contextPercent: 60, costUsd: null })
    expect(reads).toBe(3)
  })

  test('a missing log contributes nothing', async () => {
    const a = logFile('a.log', [context(20)])
    expect(await createUsageCache().usage([a, join(dir, 'gone.log')], 'claude')).toEqual({ contextPercent: 20, costUsd: null })
  })
})
