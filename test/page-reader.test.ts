import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { readPages } from '../server/html-pages'
import { createPageReader, PageReadFailed, PageReadTimeout } from '../server/page-reader'

const PAGE = '```html\n<title>Sales board</title>\n```\n\n```html\n<p>x</p>\n```'
const SLOW = `- Results:\n${'row\n'.repeat(4000)}\n\`\`\`html\n<title>Lazy board</title><p>x</p>\n\`\`\`\n`
const CRASHING = join(import.meta.dir, 'fixtures', 'page-reader-crash-worker.ts')

async function watchLag<T>(work: Promise<T>): Promise<{ outcome: PromiseSettledResult<T>; worstLag: number; ticks: number }> {
  let worstLag = 0
  let ticks = 0
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    worstLag = Math.max(worstLag, now - last - 20)
    last = now
    ticks += 1
  }, 20)
  const [outcome] = await Promise.allSettled([work])
  clearInterval(timer)
  return { outcome: outcome!, worstLag, ticks }
}

describe('createPageReader', () => {
  test('reads pages in a worker exactly as readPages does', async () => {
    expect(await createPageReader().read(PAGE, true)).toEqual(readPages(PAGE, true))
  })

  test('text the caps refuse never reaches a worker', async () => {
    const reader = createPageReader({ workerUrl: join(import.meta.dir, 'fixtures', 'no-such-worker.ts') })
    expect(await reader.read('Just words.', true)).toEqual([])
    expect(await reader.read(`${PAGE}\n${'- '.repeat(20000)}x`, true)).toEqual([])
  })

  test('a turn too slow to read times out without holding the event loop, and the next turn still reads', async () => {
    const reader = createPageReader({ timeoutMs: 500 })
    const started = performance.now()
    const { outcome, worstLag, ticks } = await watchLag(reader.read(SLOW, true))
    expect(outcome.status === 'rejected' && outcome.reason).toBeInstanceOf(PageReadTimeout)
    expect(performance.now() - started).toBeLessThan(1500)
    expect(ticks).toBeGreaterThan(10)
    expect(worstLag).toBeLessThan(100)
    expect(await reader.read(PAGE, true)).toEqual(readPages(PAGE, true))
  }, 10000)

  test('reads wait their turn, so a slow turn delays the next one but never breaks it', async () => {
    const reader = createPageReader({ timeoutMs: 500 })
    const [slow, page] = await Promise.allSettled([reader.read(SLOW, true), reader.read(PAGE, true)])
    expect(slow.status === 'rejected' && slow.reason).toBeInstanceOf(PageReadTimeout)
    expect(page).toEqual({ status: 'fulfilled', value: readPages(PAGE, true) })
  }, 10000)

  test('a worker that throws or exits is replaced, and the next turn still reads', async () => {
    const reader = createPageReader({ workerUrl: CRASHING })
    await expect(reader.read(`${PAGE}\nTHROW`, true)).rejects.toThrow('the page reader stopped')
    await expect(reader.read(`${PAGE}\nEXIT`, true)).rejects.toThrow('the page reader stopped')
    expect(await reader.read(PAGE, true)).toEqual(readPages(PAGE, true))
  })

  test('a worker that exits between turns is replaced before the next turn', async () => {
    const reader = createPageReader({ workerUrl: CRASHING, timeoutMs: 500 })
    expect(await reader.read(`${PAGE}\nLATER`, true)).toHaveLength(2)
    await Bun.sleep(100)
    expect(await reader.read(PAGE, true)).toEqual(readPages(PAGE, true))
  })

  test('a reply of the wrong shape counts as a stopped worker, never a hang', async () => {
    const reader = createPageReader({ workerUrl: CRASHING, timeoutMs: 1000 })
    for (const odd of ['ODD', 'BENT']) {
      const read = reader.read(`${PAGE}\n${odd}`, true)
      await expect(read).rejects.toThrow('the page reader stopped')
      await expect(read).rejects.not.toBeInstanceOf(PageReadTimeout)
    }
    expect(await reader.read(PAGE, true)).toEqual(readPages(PAGE, true))
  })

  test('a turn the worker could not read fails alone and the worker keeps going', async () => {
    const reader = createPageReader({ workerUrl: CRASHING })
    const failed = reader.read(`${PAGE}\nFAIL`, true)
    await expect(failed).rejects.toBeInstanceOf(PageReadFailed)
    await expect(failed).rejects.toThrow('could not read')
    expect(await reader.read(PAGE, true)).toEqual(readPages(PAGE, true))
  })
})
