import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CHAT = 'c-live'
const thread = { messages: [{ role: 'user', kind: 'prompt', jobId: CHAT, ts: 1000, text: 'Write a long story' }], versions: {}, branchPoints: [], running: true, live: { jobId: CHAT, offset: 0, partial: false } }
const jobs = { jobs: [{ id: CHAT, threadRoot: CHAT, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: 'story', status: 'running', startedAt: 1000, endedAt: null }] }
const sentence = 'It was a dark and stormy night, and the rain fell in torrents, except at occasional intervals. '
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

describe('the chat follows a fast stream only while the reader stays at the bottom (real Chromium)', () => {
  let dir = ''
  let server: { stop(): void; server?: { port?: number } | null } | null = null
  let base = ''
  let browser: Browser | null = null

  beforeAll(async () => {
    if (chromiumPath === undefined) return
    dir = await mkdtemp(join(tmpdir(), 'skd-chat-scroll-'))
    process.env.SKD_CONFIG_DIR = dir
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
  })
  afterAll(async () => {
    await browser?.close()
    server?.stop()
    delete process.env.SKD_CONFIG_DIR
    if (dir !== '') await rm(dir, { recursive: true, force: true })
  })

  async function streamingChat(deltaMs: number): Promise<Page> {
    const page = await browser!.newPage({ viewport: { width: 1000, height: 600 } })
    await page.addInitScript(() => {
      const sources: Array<{ onmessage: ((event: { data: string }) => void) | null }> = []
      Object.assign(window, {
        sources,
        EventSource: class { onmessage = null; onerror = null; constructor() { sources.push(this) } close(): void {} },
        push: (text: string) => sources.at(-1)?.onmessage?.({ data: JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }) }),
      })
    })
    await page.route(`**/api/jobs/${CHAT}/thread*`, route => route.fulfill({ json: thread }))
    await page.route(`**/api/jobs?chat=${CHAT}`, route => route.fulfill({ json: jobs }))
    await page.route(`**/api/jobs/${CHAT}/queue`, route => route.fulfill({ json: { items: [] } }))
    await page.goto(`${base}/?chat=${CHAT}`)
    await page.waitForFunction(() => (window as unknown as { sources: unknown[] }).sources.length > 0)
    await page.evaluate(text => (window as unknown as { push(text: string): void }).push(`${text.repeat(60)}\n\n`), sentence)
    await sleep(400)
    await page.evaluate(({ text, ms }) => { setInterval(() => (window as unknown as { push(text: string): void }).push(text), ms) }, { text: sentence, ms: deltaMs })
    await sleep(500)
    await page.mouse.move(500, 300)
    return page
  }

  const gap = (page: Page): Promise<number> => page.evaluate(() => { const stage = document.querySelector('.stage')!; return Math.round(stage.scrollHeight - stage.scrollTop - stage.clientHeight) })
  const top = (page: Page): Promise<number> => page.evaluate(() => Math.round(document.querySelector('.stage')!.scrollTop))
  const samples = async (page: Page, read: (page: Page) => Promise<number>, count = 6): Promise<number[]> => {
    const seen: number[] = []
    for (let index = 0; index < count; index++) { seen.push(await read(page)); await sleep(120) }
    return seen
  }

  test.skipIf(chromiumPath === undefined)('five small wheel steps up leave the reader where they stopped, and scrolling back down follows again', async () => {
    const page = await streamingChat(20)
    try {
      expect(await gap(page)).toBeLessThan(5)
      for (let step = 0; step < 5; step++) { await page.mouse.wheel(0, -30); await sleep(60) }
      await sleep(400)
      const kept = await samples(page, top)
      expect(new Set(kept).size).toBe(1)
      expect(await gap(page)).toBeGreaterThan(100)
      await page.mouse.wheel(0, 100_000)
      await sleep(400)
      expect(Math.max(...await samples(page, gap))).toBeLessThan(5)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('one big flick up leaves the reader where the flick landed', async () => {
    const page = await streamingChat(16)
    try {
      expect(await gap(page)).toBeLessThan(5)
      await page.mouse.wheel(0, -600)
      await sleep(400)
      const kept = await samples(page, top)
      expect(new Set(kept).size).toBe(1)
      expect(await gap(page)).toBeGreaterThan(400)
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('up keys that do not move the chat leave it following', async () => {
    const page = await streamingChat(250)
    try {
      for (const target of ['#new-chat', '#message', 'body']) {
        if (target === 'body') await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        else await page.focus(target)
        await page.keyboard.press(target === '#message' ? 'PageUp' : 'ArrowUp')
        await sleep(900)
        expect(Math.max(...await samples(page, gap)), target).toBeLessThan(5)
      }
    } finally {
      await page.close()
    }
  }, 20_000)

  test.skipIf(chromiumPath === undefined)('another screen on the shared stage never moves while a reply streams', async () => {
    const page = await streamingChat(20)
    try {
      await page.evaluate(() => dispatchEvent(new CustomEvent('quiet:show', { detail: 'tools-access' })))
      await sleep(200)
      await page.evaluate(() => { document.querySelector('.stage')!.scrollTop = 0 })
      expect(await samples(page, top, 8)).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    } finally {
      await page.close()
    }
  }, 20_000)
})
